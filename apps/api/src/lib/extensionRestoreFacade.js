const { Tenant, mongoose } = require('@contexthub/common');
const { hasStoredBranding, prepareRestoredBranding } = require('../services/brandProfile');
const tenantSettingsService = require('../services/tenantSettingsService');

const TENANT_ID_PATTERN = /^[a-f0-9]{24}$/i;
const RESTORABLE_COLLECTIONS = Object.freeze([
  'categories',
  'collectionentries',
  'collectiontypes',
  'contents',
  'contenttypes',
  'contentversions',
  'customfielddefinitions',
  'entries',
  'entryrevisions',
  'formdefinitions',
  'formresponses',
  'formversions',
  'galleries',
  'media',
  'menus',
  'placementdefinitions',
  'products',
  'tags',
  'taxonomies',
  'templates',
  'tenanttextfiles',
  'terms'
]);
const USER_REFERENCE_FIELDS = new Set([
  'createdBy',
  'deletedBy',
  'invitedBy',
  'lastModifiedBy',
  'publishedBy',
  'submittedBy',
  'updatedBy',
  'userEmail',
  'userId',
  'userName'
]);

class ExtensionRestoreFacadeError extends Error {
  constructor(message, code = 'EXTENSION_RESTORE_INVALID') {
    super(message);
    this.name = 'ExtensionRestoreFacadeError';
    this.code = code;
  }
}

function createExtensionRestoreFacade(options = {}) {
  const connection = options.connection || mongoose.connection;
  const tenantModel = options.tenantModel || Tenant;
  const media = options.media || (() => require('../services/mediaService'));

  function database() {
    if (!connection?.db) {
      throw new ExtensionRestoreFacadeError(
        'Mongo connection is not ready',
        'EXTENSION_RESTORE_DATABASE_UNAVAILABLE'
      );
    }
    return connection.db;
  }

  async function findTenant(tenantId) {
    const normalizedTenantId = normalizeTenantId(tenantId);
    const tenant = await tenantModel.findById(normalizedTenantId)
      .select('_id slug status')
      .lean();
    if (!tenant) return null;
    return Object.freeze({
      id: String(tenant._id),
      slug: String(tenant.slug || ''),
      status: String(tenant.status || '')
    });
  }

  function brandingRecord(tenantId) {
    return database().collection('tenantsettings').findOne({ tenantId }, { projection: { branding: 1 } });
  }

  return Object.freeze({
    async inspectTenantBranding({ tenantId, branding } = {}) {
      const targetTenantId = new mongoose.Types.ObjectId(normalizeTenantId(tenantId));
      const previous = await brandingRecord(targetTenantId);
      const exists = hasStoredBranding(previous?.branding);
      const value = mongoose.mongo.BSON.EJSON.deserialize(branding);
      const available = exists ? hasStoredBranding(value) : Boolean(await prepareRestoredBranding(targetTenantId, value));
      return Object.freeze({ available, exists });
    },

    async restoreTenantBranding({ tenantId, branding } = {}) {
      const normalizedTenantId = normalizeTenantId(tenantId);
      const targetTenantId = new mongoose.Types.ObjectId(normalizedTenantId);
      const previous = await brandingRecord(targetTenantId);
      if (hasStoredBranding(previous?.branding)) return Object.freeze({ restored: false, reason: 'existing' });
      const prepared = await prepareRestoredBranding(
        targetTenantId, mongoose.mongo.BSON.EJSON.deserialize(branding), { resolveMedia: true }
      );
      if (!prepared || !hasStoredBranding(prepared.branding)) {
        return Object.freeze({ restored: false, reason: 'empty', omittedImages: prepared?.omittedImages ?? 0 });
      }

      const collection = database().collection('tenantsettings');
      const updatedAt = new Date();
      const values = { branding: prepared.branding, updatedAt };
      const result = previous
        ? await collection.updateOne({
          _id: previous._id,
          tenantId: targetTenantId,
          branding: Object.hasOwn(previous, 'branding') ? previous.branding : { $exists: false }
        }, { $set: values })
        : await collection.updateOne({ tenantId: targetTenantId }, {
          $setOnInsert: { ...values, createdAt: updatedAt }
        }, { upsert: true });
      const restored = Boolean(result.modifiedCount || result.upsertedCount);
      if (restored) await tenantSettingsService.notifyBrandingRestored(normalizedTenantId, updatedAt);
      return Object.freeze({
        restored,
        ...(restored ? {} : { reason: 'existing' }),
        omittedImages: prepared.omittedImages
      });
    },

    async getTenant({ tenantId } = {}) {
      return findTenant(tenantId);
    },

    async findPopulatedCollections({ tenantId, collections } = {}) {
      const targetTenantId = new mongoose.Types.ObjectId(normalizeTenantId(tenantId));
      const names = normalizeCollections(collections);
      const populated = [];
      for (const collection of names) {
        const count = await database().collection(collection)
          .countDocuments({ tenantId: targetTenantId }, { limit: 1 });
        if (count > 0) populated.push(collection);
      }
      return Object.freeze(populated);
    },

    async checkIdentity({ collection, id, tenantId, keyField } = {}) {
      const name = normalizeCollection(collection);
      const normalizedTenantId = normalizeTenantId(tenantId);
      if (keyField !== undefined) {
        if (!['collectiontypes', 'customfielddefinitions'].includes(name) || keyField !== 'key' || typeof id !== 'string' || !id || id.length > 200) {
          throw new ExtensionRestoreFacadeError('restore reference lookup is invalid');
        }
        const existing = await database().collection(name).findOne(
          { key: id, tenantId: new mongoose.Types.ObjectId(normalizedTenantId) },
          { projection: { _id: 1, key: 1, fields: 1, type: 1, referenceCollectionKey: 1 } }
        );
        return Object.freeze({ conflict: false, exists: Boolean(existing), definition: existing ? mongoose.mongo.BSON.EJSON.serialize(existing, { relaxed: false }) : null });
      }
      const documentId = normalizeObjectId(id, 'id');
      const existing = await database().collection(name).findOne(
        { _id: documentId },
        { projection: { tenantId: 1 } }
      );
      if (existing && String(existing.tenantId) !== normalizedTenantId) {
        throw new ExtensionRestoreFacadeError(
          `document id belongs to another tenant: ${name}/${id}`,
          'EXTENSION_RESTORE_ID_CONFLICT'
        );
      }
      return Object.freeze({ conflict: false, exists: Boolean(existing) });
    },

    async upsert({ collection, id, tenantId, document, onlyMissing = false } = {}) {
      const name = normalizeCollection(collection);
      const documentId = normalizeObjectId(id, 'id');
      const normalizedTenantId = normalizeTenantId(tenantId);
      const targetTenantId = new mongoose.Types.ObjectId(normalizedTenantId);
      const decoded = mongoose.mongo.BSON.EJSON.deserialize(document);
      if (String(decoded?._id || '') !== String(documentId)
        || String(decoded?.tenantId || '') !== normalizedTenantId) {
        throw new ExtensionRestoreFacadeError(
          'restore document identity is invalid',
          'EXTENSION_RESTORE_DOCUMENT_IDENTITY_INVALID'
        );
      }
      // Validate metadata; form answers may legitimately have fields named userName.
      assertNoUserReferences(name === 'formresponses' ? { ...decoded, data: undefined } : decoded);
      const existing = await database().collection(name).findOne(
        { _id: documentId },
        { projection: { tenantId: 1 } }
      );
      if (existing && String(existing.tenantId) !== normalizedTenantId) {
        throw new ExtensionRestoreFacadeError(
          `document id belongs to another tenant: ${name}/${id}`,
          'EXTENSION_RESTORE_ID_CONFLICT'
        );
      }
      decoded.tenantId = targetTenantId;
      if (name === 'tenanttextfiles') return upsertTextFile(database().collection(name), decoded, onlyMissing);
      if (onlyMissing) {
        const result = await database().collection(name).updateOne(
          { _id: documentId, tenantId: targetTenantId },
          { $setOnInsert: decoded },
          { upsert: true }
        );
        return Object.freeze({ upserted: result.upsertedCount || 0, skipped: result.upsertedCount ? 0 : 1 });
      }
      await database().collection(name).replaceOne({ _id: documentId }, decoded, { upsert: true });
      return Object.freeze({ upserted: 1 });
    },

    async delete({ collection, id, tenantId } = {}) {
      const result = await database().collection(normalizeCollection(collection)).deleteOne({
        _id: normalizeObjectId(id, 'id'),
        tenantId: new mongoose.Types.ObjectId(normalizeTenantId(tenantId))
      });
      return Object.freeze({ deleted: result.deletedCount || 0 });
    },

    async getMediaTarget({ tenantId } = {}) {
      const tenant = await findTenant(tenantId);
      if (!tenant) return null;
      const target = media().getTenantRestoreTarget();
      return Object.freeze({ ...target, tenantSlug: tenant.slug });
    },

    async putFile({ tenantId, key, body, contentType, contentLength, onlyMissing = false } = {}) {
      return media().putTenantRestoreFile({
        tenantId: normalizeTenantId(tenantId),
        key,
        body,
        contentType,
        contentLength,
        onlyMissing
      });
    },

    async deleteFile({ tenantId, key } = {}) {
      return media().deleteTenantRestoreFile({
        tenantId: normalizeTenantId(tenantId),
        key
      });
    }
  });
}

// A tenant has one row per text name, so the name decides which row is written,
// not the id from the backup. The text worker then writes the public copy again.
async function upsertTextFile(collection, decoded, onlyMissing) {
  const { _id, ...document } = decoded;
  const identity = { tenantId: decoded.tenantId, name: decoded.name };
  const existing = await collection.findOne(identity, { projection: { version: 1, revision: 1, key: 1 } });
  if (existing && onlyMissing) return Object.freeze({ upserted: 0, skipped: 1 });
  const next = (field) => Math.max(Number(document[field]) || 0, existing ? (Number(existing[field]) || 0) + 1 : 0);
  Object.assign(document, {
    // Writers send the version back, so a text they have not seen must raise it.
    version: next('version'),
    revision: next('revision'),
    key: existing?.key || '',
    syncPending: true,
    nextSyncAt: new Date(),
    syncAttempts: 0
  });
  if (onlyMissing) {
    const result = await collection.updateOne(identity, { $setOnInsert: { _id, ...document } }, { upsert: true });
    return Object.freeze({ upserted: result.upsertedCount || 0, skipped: result.upsertedCount ? 0 : 1 });
  }
  await collection.replaceOne(identity, existing ? document : { _id, ...document }, { upsert: true });
  return Object.freeze({ upserted: 1 });
}

function normalizeTenantId(value) {
  const tenantId = String(value || '').trim();
  if (!TENANT_ID_PATTERN.test(tenantId)) {
    throw new ExtensionRestoreFacadeError('tenantId must be a 24-character hexadecimal id');
  }
  return tenantId.toLowerCase();
}

function normalizeObjectId(value, label) {
  const normalized = String(value || '').trim();
  if (!mongoose.Types.ObjectId.isValid(normalized)) {
    throw new ExtensionRestoreFacadeError(`${label} must be a valid ObjectId`);
  }
  return new mongoose.Types.ObjectId(normalized);
}

function normalizeCollection(value) {
  const name = String(value || '').trim();
  if (!RESTORABLE_COLLECTIONS.includes(name)) {
    throw new ExtensionRestoreFacadeError(
      `collection is not restorable: ${name || 'missing'}`,
      'EXTENSION_RESTORE_COLLECTION_FORBIDDEN'
    );
  }
  return name;
}

function normalizeCollections(value) {
  if (!Array.isArray(value)) throw new ExtensionRestoreFacadeError('collections must be an array');
  return Object.freeze([...new Set(value.map(normalizeCollection))]);
}

function assertNoUserReferences(value) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoUserReferences(item);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (USER_REFERENCE_FIELDS.has(key)) {
      throw new ExtensionRestoreFacadeError(
        `restore document contains a forbidden user reference: ${key}`,
        'EXTENSION_RESTORE_USER_REFERENCE_FORBIDDEN'
      );
    }
    assertNoUserReferences(item);
  }
}

module.exports = {
  ExtensionRestoreFacadeError,
  RESTORABLE_COLLECTIONS,
  createExtensionRestoreFacade,
  __testables: {
    USER_REFERENCE_FIELDS,
    assertNoUserReferences,
    normalizeCollection,
    normalizeCollections,
    normalizeObjectId,
    normalizeTenantId
  }
};
