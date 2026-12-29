const mongoose = require('mongoose');
const { CollectionEntry, Media, Content } = require('@contexthub/common');
const {
  getCollectionType
} = require('./collectionTypeService');
const { emitDomainEvent } = require('../lib/domainEvents');
const { triggerWebhooksForTenant } = require('../lib/webhookTrigger');
const { sanitizeHtmlContent } = require('../utils/htmlSanitizer');
const { assertDraftWrite } = require('../lib/publishPermission');

const ObjectId = mongoose.Types.ObjectId;

const TURKISH_CHAR_MAP = {
  ç: 'c', Ç: 'c', ğ: 'g', Ğ: 'g', ı: 'i', I: 'i', İ: 'i', ö: 'o', Ö: 'o', ş: 's', Ş: 's', ü: 'u', Ü: 'u', â: 'a', Â: 'a'
};

function transliterate(value = '') {
  return value
    .split('')
    .map((char) => TURKISH_CHAR_MAP[char] ?? char)
    .join('');
}

function slugify(value) {
  return transliterate(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

function toObjectId(id) {
  if (!id) return undefined;
  if (id instanceof ObjectId) return id;
  return ObjectId.isValid(id) ? new ObjectId(id) : undefined;
}

function toObjectIdList(values = []) {
  if (!Array.isArray(values)) {
    const id = toObjectId(values);
    return id ? [id] : [];
  }
  return values.map(toObjectId).filter(Boolean);
}

function normaliseBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

function normaliseDate(value) {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function normaliseNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
}

function ensureEnumValue(field, value) {
  const options = (field.options || []).map((option) => option.value);
  if (!options.length) {
    return value;
  }
  if (Array.isArray(value)) {
    const valid = value.filter((v) => options.includes(v));
    return valid;
  }
  return options.includes(value) ? value : undefined;
}

function resolveOptionLabel(option) {
  if (!option) return undefined;
  const rawLabel = option.label;

  if (!rawLabel) return undefined;
  if (typeof rawLabel === 'string') return rawLabel;

  let label = rawLabel;
  if (typeof label?.toObject === 'function') {
    label = label.toObject();
  } else if (label instanceof Map) {
    label = Object.fromEntries(label.entries());
  }

  if (!label || typeof label !== 'object') return undefined;
  return Object.keys(label).length ? label : undefined;
}

function buildEnumLabelIndex(collectionType) {
  if (!collectionType) return new Map();
  const source = typeof collectionType.toObject === 'function' ? collectionType.toObject() : collectionType;
  const fields = source?.fields || [];
  const enumIndex = new Map();

  fields.forEach((field) => {
    if (!field || field.type !== 'enum' || !field.key) return;
    const optionIndex = new Map();
    (field.options || []).forEach((option) => {
      if (!option || option.value === undefined || option.value === null) return;
      const label = resolveOptionLabel(option);
      if (label !== undefined && label !== null) {
        optionIndex.set(option.value, label);
      }
    });
    if (optionIndex.size) {
      enumIndex.set(field.key, optionIndex);
    }
  });

  return enumIndex;
}

function buildEnumLabels(data, enumIndex) {
  if (!data || typeof data !== 'object' || !enumIndex?.size) return undefined;
  const labels = {};

  enumIndex.forEach((optionIndex, fieldKey) => {
    if (!Object.prototype.hasOwnProperty.call(data, fieldKey)) return;
    const value = data[fieldKey];
    if (value === undefined || value === null || value === '') return;

    if (Array.isArray(value)) {
      const mapped = value.map((item) => (optionIndex.has(item) ? optionIndex.get(item) : null));
      const hasLabel = mapped.some((item) => item !== null && item !== undefined);
      if (hasLabel) {
        labels[fieldKey] = mapped;
      }
      return;
    }

    if (optionIndex.has(value)) {
      labels[fieldKey] = optionIndex.get(value);
    }
  });

  return Object.keys(labels).length ? labels : undefined;
}

function attachEnumLabels({ items, collectionType }) {
  if (!items) return items;
  const list = Array.isArray(items) ? items : [items];
  if (!list.length) return items;

  const enumIndex = buildEnumLabelIndex(collectionType);
  if (!enumIndex.size) return items;

  list.forEach((item) => {
    const dataLabels = buildEnumLabels(item?.data, enumIndex);
    if (dataLabels) {
      item.dataLabels = dataLabels;
    }
  });

  return Array.isArray(items) ? list : list[0];
}

function ensureGeoJson(value) {
  if (!value || typeof value !== 'object') return undefined;
  const { type, coordinates } = value;
  if (!type || !Array.isArray(coordinates)) return undefined;
  return { type, coordinates };
}

// richText değeri Lexical editör çıktısı olarak { json, html } şeklinde saklanır.
// json: Lexical editorState.toJSON() nesnesi (root içeren), html: render edilmiş HTML.
function ensureRichText(value) {
  if (!value) return undefined;

  let json;
  let html = '';

  if (typeof value === 'string') {
    // Sadece ham JSON string gönderildiyse parse etmeyi dene.
    try {
      const parsed = JSON.parse(value);
      json = parsed?.root ? parsed : undefined;
    } catch (err) {
      return undefined;
    }
  } else if (typeof value === 'object' && !Array.isArray(value)) {
    json = value.json ?? value.state ?? (value.root ? value : undefined);
    if (typeof value.html === 'string') {
      html = value.html;
    }
  }

  // Geçerli bir Lexical state'i en azından bir root düğümü içermeli.
  if (!json || typeof json !== 'object' || !json.root) {
    return undefined;
  }

  return { json, html: sanitizeHtmlContent(html) || '' };
}

function normaliseFieldValue(field, value) {
  switch (field.type) {
    case 'string':
    case 'text':
      return typeof value === 'string' ? value : value != null ? String(value) : undefined;
    case 'number':
      return normaliseNumber(value);
    case 'boolean':
      return normaliseBoolean(value);
    case 'date':
    case 'datetime':
      return normaliseDate(value);
    case 'enum': {
      const normalised = ensureEnumValue(field, value);
      if (field.settings?.multiple) {
        return Array.isArray(normalised) ? normalised : normalised !== undefined ? [normalised] : undefined;
      }
      if (Array.isArray(normalised)) {
        return normalised[0];
      }
      return normalised;
    }
    case 'ref': {
      if (field.settings?.multiple) {
        const ids = toObjectIdList(value);
        return ids.length ? ids : undefined;
      }
      const id = toObjectId(Array.isArray(value) ? value[0] : value);
      return id || undefined;
    }
    case 'media': {
      if (field.settings?.multiple) {
        const ids = toObjectIdList(value);
        return ids.length ? ids : undefined;
      }
      const id = toObjectId(Array.isArray(value) ? value[0] : value);
      return id || undefined;
    }
    case 'geojson':
      return ensureGeoJson(value);
    case 'richText':
      return ensureRichText(value);
    default:
      return value;
  }
}

function normaliseRelations(relations = {}) {
  return {
    contents: toObjectIdList(relations.contents),
    media: toObjectIdList(relations.media),
    refs: Array.isArray(relations.refs)
      ? relations.refs
          .map((ref) => ({
            collectionKey: ref.collectionKey,
            entryId: toObjectId(ref.entryId),
            relationType: ref.relationType
          }))
          .filter((ref) => Boolean(ref.collectionKey) && Boolean(ref.entryId))
      : []
  };
}

function mergeRelations(existing = {}, incoming = {}) {
  return {
    contents: Object.prototype.hasOwnProperty.call(incoming, 'contents') ? incoming.contents : existing.contents,
    media: Object.prototype.hasOwnProperty.call(incoming, 'media') ? incoming.media : existing.media,
    refs: Object.prototype.hasOwnProperty.call(incoming, 'refs') ? incoming.refs : existing.refs
  };
}

function buildIndexedSnapshot(collectionType, data) {
  const snapshot = {};
  const fields = collectionType.fields || [];

  const titleField = fields.find((field) => field.indexed && ['string', 'text'].includes(field.type));
  if (titleField && data[titleField.key]) {
    snapshot.title = data[titleField.key];
  }

  if (!snapshot.title) {
    const slugField = collectionType.settings?.slugField;
    if (slugField && data[slugField]) {
      snapshot.title = data[slugField];
    }
  }

  const dateField = fields.find((field) => field.indexed && (field.type === 'date' || field.type === 'datetime'));
  if (dateField && data[dateField.key]) {
    snapshot.date = data[dateField.key];
  }

  const tagFields = fields.filter((field) => field.indexed && field.type === 'enum');
  if (tagFields.length) {
    const tagSet = new Set();
    for (const field of tagFields) {
      const value = data[field.key];
      if (Array.isArray(value)) {
        value.forEach((v) => tagSet.add(String(v)));
      } else if (value !== undefined && value !== null) {
        tagSet.add(String(value));
      }
    }
    if (tagSet.size) {
      snapshot.tags = Array.from(tagSet);
    }
  }

  const geoField = fields.find((field) => field.indexed && field.type === 'geojson');
  if (geoField && data[geoField.key]) {
    snapshot.geo = data[geoField.key];
  }

  return snapshot;
}

function buildCollectionEntryEventPayload(entryDoc) {
  if (!entryDoc) return null;
  const doc = typeof entryDoc.toObject === 'function'
    ? entryDoc.toObject({ depopulate: true })
    : entryDoc;

  const payload = {
    entryId: doc._id ? doc._id.toString() : null,
    collectionKey: doc.collectionKey,
    slug: doc.slug,
    status: doc.status,
    data: doc.data,
    relations: doc.relations,
    indexed: doc.indexed,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : undefined,
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : new Date().toISOString()
  };

  Object.keys(payload).forEach((key) => {
    if (payload[key] === undefined || payload[key] === null) {
      delete payload[key];
    }
  });

  return payload;
}

async function emitCollectionEntryEvent({ tenantId, type, entry, userId }) {
  if (!tenantId || !type || !entry) return;

  const normalizedUserId = userId ? userId.toString() : null;
  const metadata = {
    triggeredBy: normalizedUserId ? 'user' : 'system',
    source: 'admin-ui'
  };

  if (normalizedUserId) {
    metadata.userId = normalizedUserId;
  }

  try {
    const payload = buildCollectionEntryEventPayload(entry) || {};
    const eventId = await emitDomainEvent(tenantId, type, payload, metadata);
    if (eventId) {
      triggerWebhooksForTenant(tenantId);
    }
  } catch (error) {
    console.error('[collectionEntryService] Failed to emit domain event', { tenantId, type, error });
  }
}

async function slugExists({ tenantId, collectionKey, slug, excludeId }) {
  const query = { tenantId, collectionKey, slug };
  if (excludeId) {
    query._id = { $ne: excludeId };
  }
  const exists = await CollectionEntry.exists(query);
  return Boolean(exists);
}

async function generateUniqueSlug({ tenantId, collectionKey, baseSlug, excludeId }) {
  if (!baseSlug) return undefined;
  let candidate = baseSlug;
  let counter = 1;
  while (await slugExists({ tenantId, collectionKey, slug: candidate, excludeId })) {
    candidate = `${baseSlug}-${counter}`;
    counter += 1;
  }
  return candidate;
}

async function validateDataReferenceOwnership({ tenantId, collectionType, data }) {
  const errors = [];
  const refFields = (collectionType.fields || []).filter((field) => field.type === 'ref');
  const mediaFields = (collectionType.fields || []).filter((field) => field.type === 'media');
  const refIds = new Set();
  const mediaIds = new Set();

  refFields.forEach((field) => {
    ensureArrayValue(data[field.key]).forEach((id) => refIds.add(id.toString()));
  });
  mediaFields.forEach((field) => {
    ensureArrayValue(data[field.key]).forEach((id) => mediaIds.add(id.toString()));
  });

  const [refDocs, mediaDocs] = await Promise.all([
    refIds.size
      ? CollectionEntry.find({ tenantId, _id: { $in: Array.from(refIds) } })
          .select('_id collectionKey')
          .lean()
      : [],
    mediaIds.size
      ? Media.find({ tenantId, _id: { $in: Array.from(mediaIds) } })
          .select('_id')
          .lean()
      : [],
  ]);

  const ownedRefs = new Map(refDocs.map((doc) => [doc._id.toString(), doc.collectionKey]));
  const ownedMedia = new Set(mediaDocs.map((doc) => doc._id.toString()));

  refFields.forEach((field) => {
    const invalid = ensureArrayValue(data[field.key]).some((id) => (
      ownedRefs.get(id.toString()) !== field.ref
    ));
    if (invalid) {
      errors.push({
        field: field.key,
        message: `Referenced entries must belong to this tenant and collection '${field.ref}'`,
      });
    }
  });

  mediaFields.forEach((field) => {
    const invalid = ensureArrayValue(data[field.key]).some((id) => !ownedMedia.has(id.toString()));
    if (invalid) {
      errors.push({
        field: field.key,
        message: 'Referenced media must belong to this tenant',
      });
    }
  });

  return errors;
}

async function normaliseAndValidateData({ tenantId, collectionType, data }) {
  const output = {};
  const errors = [];
  const fields = collectionType.fields || [];

  for (const field of fields) {
    const rawValue = data?.[field.key];
    const hasValue = rawValue !== undefined && rawValue !== null && rawValue !== '';

    if (!hasValue) {
      if (field.required) {
        errors.push({ field: field.key, message: 'Field is required' });
      }
      continue;
    }

    const normalisedValue = normaliseFieldValue(field, rawValue);

    if (normalisedValue === undefined || normalisedValue === null || (Array.isArray(normalisedValue) && !normalisedValue.length)) {
      errors.push({ field: field.key, message: `Invalid value for type ${field.type}` });
      continue;
    }

    output[field.key] = normalisedValue;
  }

  if (data && typeof data === 'object') {
    for (const key of Object.keys(data)) {
      if (output[key] !== undefined) continue;
      const fieldExists = fields.some((field) => field.key === key);
      if (!fieldExists) {
        output[key] = data[key];
      }
    }
  }

  errors.push(...await validateDataReferenceOwnership({
    tenantId,
    collectionType,
    data: output,
  }));

  return { data: output, errors };
}

async function validateRelationsOwnership({ tenantId, relations }) {
  const contentIds = (relations.contents || []).map((id) => id.toString());
  const mediaIds = (relations.media || []).map((id) => id.toString());
  const refIds = (relations.refs || []).map((ref) => ref.entryId.toString());

  const [contentDocs, mediaDocs, refDocs] = await Promise.all([
    contentIds.length
      ? Content.find({ tenantId, _id: { $in: contentIds } }).select('_id').lean()
      : [],
    mediaIds.length
      ? Media.find({ tenantId, _id: { $in: mediaIds } }).select('_id').lean()
      : [],
    refIds.length
      ? CollectionEntry.find({ tenantId, _id: { $in: refIds } })
          .select('_id collectionKey')
          .lean()
      : [],
  ]);

  const ownedContents = new Set(contentDocs.map((doc) => doc._id.toString()));
  const ownedMedia = new Set(mediaDocs.map((doc) => doc._id.toString()));
  const ownedRefs = new Map(refDocs.map((doc) => [doc._id.toString(), doc.collectionKey]));
  const errors = [];

  if (contentIds.some((id) => !ownedContents.has(id))) {
    errors.push({ field: 'relations.contents', message: 'Related content must belong to this tenant' });
  }
  if (mediaIds.some((id) => !ownedMedia.has(id))) {
    errors.push({ field: 'relations.media', message: 'Related media must belong to this tenant' });
  }
  if ((relations.refs || []).some((ref) => (
    ownedRefs.get(ref.entryId.toString()) !== ref.collectionKey
  ))) {
    errors.push({
      field: 'relations.refs',
      message: 'Related entries must belong to this tenant and the declared collection',
    });
  }

  return errors;
}

function throwEntryValidationError(details) {
  const error = new Error('Entry validation failed');
  error.code = 'EntryValidationFailed';
  error.details = details;
  throw error;
}

async function ensureUniqueFields({ tenantId, collectionKey, fields, data, excludeId }) {
  const uniqueFields = fields.filter((field) => field.unique);
  for (const field of uniqueFields) {
    const value = data[field.key];
    if (value === undefined || value === null) continue;
    const query = {
      tenantId,
      collectionKey,
      [`data.${field.key}`]: value
    };
    if (excludeId) {
      query._id = { $ne: excludeId };
    }
    const exists = await CollectionEntry.exists(query);
    if (exists) {
      const error = new Error(`Field '${field.key}' must be unique`);
      error.code = 'UniqueFieldViolation';
      error.field = field.key;
      throw error;
    }
  }
}

async function resolveSlug({ collectionType, tenantId, collectionKey, payload, data, excludeId }) {
  const slugField = collectionType.settings?.slugField;
  const providedSlug = payload.slug ? slugify(payload.slug) : undefined;
  const baseSlug = providedSlug || (slugField && data[slugField] ? slugify(String(data[slugField])) : undefined);
  if (!baseSlug) return undefined;
  const uniqueSlug = await generateUniqueSlug({ tenantId, collectionKey, baseSlug, excludeId });
  return uniqueSlug;
}

function resolveSort(sortParam, collectionType) {
  let primarySort;
  if (!sortParam || typeof sortParam !== 'string') {
    const { defaultSort } = collectionType.settings || {};
    if (defaultSort?.key) {
      primarySort = {
        [resolveSortKey(defaultSort.key, collectionType)]: defaultSort.dir === 'asc' ? 1 : -1
      };
    } else {
      primarySort = { createdAt: -1 };
    }
  } else {
    let direction = 1;
    let key = sortParam;

    if (sortParam.startsWith('-')) {
      direction = -1;
      key = sortParam.slice(1);
    } else if (sortParam.includes(':')) {
      const [providedKey, providedDir] = sortParam.split(':');
      key = providedKey;
      direction = providedDir === 'asc' ? 1 : -1;
    }

    primarySort = { [resolveSortKey(key, collectionType)]: direction };
  }

  return {
    ...primarySort,
    _id: primarySort._id ? primarySort._id : 1
  };
}

function resolveSortKey(key, collectionType) {
  if (!key) return 'createdAt';

  if (['createdAt', 'updatedAt', 'slug', 'status', '_id'].includes(key)) {
    return key;
  }

  if (key === 'title' || key === 'indexed.title') {
    return 'indexed.title';
  }
  if (key === 'date' || key === 'indexed.date') {
    return 'indexed.date';
  }

  if (key.startsWith('data.')) {
    const fieldKey = key.slice('data.'.length);
    const fieldExists = (collectionType.fields || []).some((field) => field.key === fieldKey);
    if (fieldExists) {
      return key;
    }
  }

  const fieldExists = (collectionType.fields || []).some((field) => field.key === key);
  if (fieldExists) {
    return `data.${key}`;
  }

  return 'createdAt';
}

function normalizeFilterValue(value, { objectId = false } = {}) {
  const normalizeSingle = (item) => {
    if (item === undefined || item === null || item === '') return undefined;
    return objectId ? toObjectId(item) : item;
  };

  if (Array.isArray(value)) {
    return { $in: value.map(normalizeSingle).filter(Boolean) };
  }

  if (value && typeof value === 'object' && Array.isArray(value.$in)) {
    return { $in: value.$in.map(normalizeSingle).filter(Boolean) };
  }

  return normalizeSingle(value);
}

const PUBLIC_MEDIA_FIELDS = '_id url mimeType altText width height externalUrl thumbnailUrl variants.name variants.url variants.width variants.height variants.mimeType';

async function attachPublicMedia({ tenantId, items, collectionType }) {
  const fields = (collectionType.fields || []).filter(({ type }) => type === 'media');
  const ids = new Set();
  for (const item of items) {
    for (const { key } of fields) {
      for (const id of toObjectIdList(item.data?.[key])) {
        ids.add(id.toString());
      }
    }
  }

  const docs = ids.size
    ? await Media.find({
        tenantId,
        status: 'active',
        isPublic: { $ne: false },
        _id: { $in: [...ids] }
      }).select(PUBLIC_MEDIA_FIELDS).lean()
    : [];
  const byId = new Map(docs.map((doc) => [doc._id.toString(), doc]));

  return items.map((item) => ({
    ...item,
    media: Object.fromEntries(fields.map(({ key, settings }) => {
      const matches = toObjectIdList(item.data?.[key])
        .map((id) => byId.get(id.toString()))
        .filter(Boolean);
      return [key, settings?.multiple ? matches : matches[0] ?? null];
    }))
  }));
}

async function listEntries({ tenantId, collectionKey, query, populateMedia = false }) {
  const collectionType = await getCollectionType({ tenantId, key: collectionKey });

  const { page = 1, limit = 20, status, q, filter = {}, sort } = query;
  const criteria = { tenantId, collectionKey };

  if (status) {
    criteria.status = status;
  }

  if (q) {
    // indexed.title varsa onu kullan, yoksa tüm string/text field'larında ara
    const stringFields = (collectionType.fields || [])
      .filter(f => ['string', 'text'].includes(f.type))
      .map(f => f.key);
    
    if (stringFields.length > 0) {
      const searchConditions = [
        { 'indexed.title': { $regex: q, $options: 'i' } }
      ];
      
      // Her string field için de arama yap
      stringFields.forEach(fieldKey => {
        searchConditions.push({ [`data.${fieldKey}`]: { $regex: q, $options: 'i' } });
      });
      
      criteria.$or = searchConditions;
    } else {
      // String field yoksa sadece indexed.title'da ara
      criteria['indexed.title'] = { $regex: q, $options: 'i' };
    }
  }

  if (filter && typeof filter === 'object') {
    for (const [fieldKey, value] of Object.entries(filter)) {
      if (value === undefined || value === null || value === '') continue;

      if (fieldKey === '_id') {
        const normalizedIdFilter = normalizeFilterValue(value, { objectId: true });
        if (normalizedIdFilter !== undefined && (!normalizedIdFilter.$in || normalizedIdFilter.$in.length)) {
          criteria._id = normalizedIdFilter;
        }
        continue;
      }

      const normalizedValue = normalizeFilterValue(value);
      if (normalizedValue !== undefined && (!normalizedValue.$in || normalizedValue.$in.length)) {
        criteria[`data.${fieldKey}`] = normalizedValue;
      }
    }
  }

  const total = await CollectionEntry.countDocuments(criteria);
  const items = await CollectionEntry.find(criteria)
    .sort(resolveSort(sort, collectionType))
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();

  attachEnumLabels({ items, collectionType });

  return {
    items: populateMedia ? await attachPublicMedia({ tenantId, items, collectionType }) : items,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    }
  };
}

async function createEntry({ tenantId, collectionKey, payload, userId, draftsOnly = false }) {
  const status = payload.status || 'draft';
  assertDraftWrite(draftsOnly, status);
  const collectionType = await getCollectionType({ tenantId, key: collectionKey });

  const { data, errors } = await normaliseAndValidateData({
    tenantId,
    collectionType,
    data: payload.data,
  });
  if (errors.length) {
    throwEntryValidationError(errors);
  }

  await ensureUniqueFields({ tenantId, collectionKey, fields: collectionType.fields || [], data });

  const relations = normaliseRelations(payload.relations || {});
  const relationErrors = await validateRelationsOwnership({ tenantId, relations });
  if (relationErrors.length) {
    throwEntryValidationError(relationErrors);
  }
  const slug = await resolveSlug({ collectionType, tenantId, collectionKey, payload, data });

  const doc = await CollectionEntry.create({
    tenantId,
    collectionKey,
    slug,
    data,
    relations,
    indexed: buildIndexedSnapshot(collectionType, data),
    status,
    createdBy: toObjectId(userId),
    updatedBy: toObjectId(userId)
  });

  await emitCollectionEntryEvent({
    tenantId,
    type: 'collection.entry.created',
    entry: doc,
    userId
  });

  return doc.toObject();
}

async function getEntry({ tenantId, collectionKey, entryId }) {
  if (!ObjectId.isValid(entryId)) {
    const error = new Error('Invalid entry id');
    error.code = 'InvalidEntryId';
    throw error;
  }
  const doc = await CollectionEntry.findOne({ tenantId, collectionKey, _id: entryId });
  if (!doc) {
    const error = new Error('Entry not found');
    error.code = 'EntryNotFound';
    throw error;
  }
  return doc;
}

async function updateEntry({ tenantId, collectionKey, entryId, payload, userId, draftsOnly = false }) {
  const collectionType = await getCollectionType({ tenantId, key: collectionKey });
  const existing = await getEntry({ tenantId, collectionKey, entryId });
  const status = payload.status || existing.status;
  assertDraftWrite(draftsOnly, existing.status, status);
  // Saving fails if somebody publishes the entry in the meantime.
  if (draftsOnly) existing.$where = { status: existing.status };

  const mergedData = {
    ...(existing.data || {}),
    ...(payload.data || {})
  };

  const { data, errors } = await normaliseAndValidateData({
    tenantId,
    collectionType,
    data: mergedData,
  });
  if (errors.length) {
    throwEntryValidationError(errors);
  }

  await ensureUniqueFields({ tenantId, collectionKey, fields: collectionType.fields || [], data, excludeId: existing._id });

  const relations = normaliseRelations(mergeRelations(existing.relations || {}, payload.relations || {}));
  const relationErrors = await validateRelationsOwnership({ tenantId, relations });
  if (relationErrors.length) {
    throwEntryValidationError(relationErrors);
  }

  const slug = await resolveSlug({
    collectionType,
    tenantId,
    collectionKey,
    payload,
    data,
    excludeId: existing._id
  });

  if (slug !== undefined) {
    existing.slug = slug;
  }
  existing.data = data;
  existing.relations = relations;
  existing.indexed = buildIndexedSnapshot(collectionType, data);
  existing.status = status;
  existing.updatedBy = toObjectId(userId) || existing.updatedBy;

  await existing.save();
  await emitCollectionEntryEvent({
    tenantId,
    type: 'collection.entry.updated',
    entry: existing,
    userId
  });
  return existing.toObject();
}

async function deleteEntry({ tenantId, collectionKey, entryId, userId }) {
  const entry = await getEntry({ tenantId, collectionKey, entryId });

  const result = await CollectionEntry.deleteOne({ tenantId, collectionKey, _id: entryId });
  if (!result.deletedCount) {
    const error = new Error('Entry not found');
    error.code = 'EntryNotFound';
    throw error;
  }

  await emitCollectionEntryEvent({
    tenantId,
    type: 'collection.entry.deleted',
    entry,
    userId
  });
}

async function findEntryBySlug({ tenantId, collectionKey, slug, status = 'published' }) {
  if (!slug) return null;
  const query = { tenantId, collectionKey, slug };
  if (status) {
    query.status = status;
  }

  const doc = await CollectionEntry.findOne(query).lean();
  return doc;
}

function serializeEntry(doc) {
  if (!doc) return null;
  return {
    id: doc._id?.toString?.() || doc._id,
    collectionKey: doc.collectionKey,
    slug: doc.slug,
    status: doc.status,
    data: doc.data,
    dataLabels: doc.dataLabels,
    relations: doc.relations,
    indexed: doc.indexed,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt
  };
}

const escapeRegExp = (value = '') => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function normaliseComparisonValue(field, operator, rawValue) {
  if (rawValue === undefined || rawValue === null) {
    return rawValue;
  }

  if (Array.isArray(rawValue) && !['IN', 'NIN'].includes(operator)) {
    return rawValue[0];
  }

  switch (field?.type) {
    case 'number':
      if (Array.isArray(rawValue)) {
        const mapped = rawValue
          .map((item) => Number(item))
          .filter((item) => Number.isFinite(item));
        if (!mapped.length) {
          throw new Error(`${field.key} için geçerli sayı değeri gerekli`);
        }
        return mapped;
      }
      if (!Number.isFinite(Number(rawValue))) {
        throw new Error(`${field?.key || 'alan'} için geçerli sayı değeri gerekli`);
      }
      return Number(rawValue);
    case 'boolean':
      if (Array.isArray(rawValue)) {
        return rawValue.map((item) => item === true || item === 'true');
      }
      return rawValue === true || rawValue === 'true';
    case 'date':
    case 'datetime':
      if (Array.isArray(rawValue)) {
        const mapped = rawValue
          .map((item) => new Date(item))
          .filter((item) => !Number.isNaN(item.getTime()));
        if (!mapped.length) {
          throw new Error(`${field?.key || 'alan'} için geçerli tarih değeri gerekli`);
        }
        return mapped;
      }
      {
        const date = new Date(rawValue);
        if (Number.isNaN(date.getTime())) {
          throw new Error(`${field?.key || 'alan'} için geçerli tarih değeri gerekli`);
        }
        return date;
      }
    case 'ref':
    case 'media':
      if (Array.isArray(rawValue)) {
        return rawValue.map((item) => mongoose.Types.ObjectId.isValid(item) ? new mongoose.Types.ObjectId(item) : item);
      }
      return mongoose.Types.ObjectId.isValid(rawValue) ? new mongoose.Types.ObjectId(rawValue) : rawValue;
    default:
      return rawValue;
  }
}

function buildMongoCondition(fieldMeta, operator, rawValue) {
  const value = normaliseComparisonValue(fieldMeta, operator, rawValue);

  switch (operator) {
    case '=':
      return value;
    case '!=':
      return { $ne: value };
    case 'IN':
      return { $in: Array.isArray(value) ? value : [value] };
    case 'NIN':
      return { $nin: Array.isArray(value) ? value : [value] };
    case '>':
      return { $gt: value };
    case '>=':
      return { $gte: value };
    case '<':
      return { $lt: value };
    case '<=':
      return { $lte: value };
    case 'LIKE': {
      if (typeof rawValue !== 'string') {
        throw new Error('LIKE operatörü için metin değeri gerekli');
      }
      return { $regex: new RegExp(escapeRegExp(rawValue), 'i') };
    }
    default:
      throw new Error(`Desteklenmeyen operatör: ${operator}`);
  }
}

function resolveSortFromOrder(collectionType, orderBy = []) {
  if (!Array.isArray(orderBy) || !orderBy.length) {
    return { createdAt: -1 };
  }

  const sort = {};
  orderBy.forEach(([field, direction]) => {
    const key = resolveSortKey(field, collectionType);
    sort[key] = direction === 'asc' ? 1 : -1;
  });
  return Object.keys(sort).length ? sort : { createdAt: -1 };
}

function ensureArrayValue(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean);
  return [value].filter(Boolean);
}

function resolveEntryValue(entryDoc, segments = []) {
  if (!entryDoc) return null;
  if (!segments.length) {
    return serializeEntry(entryDoc);
  }

  const [current, ...rest] = segments;
  switch (current) {
    case 'id':
      return entryDoc._id?.toString?.() || entryDoc._id;
    case '_id':
      return entryDoc._id;
    case 'slug':
      return rest.length ? resolveEntryValue({ slug: entryDoc.slug }, rest) : entryDoc.slug;
    case 'status':
      return rest.length ? resolveEntryValue({ status: entryDoc.status }, rest) : entryDoc.status;
    case 'indexed':
      return rest.length ? resolveEntryValue({ indexed: entryDoc.indexed }, rest) : entryDoc.indexed;
    case 'data':
      if (!rest.length) return entryDoc.data;
      return rest.reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), entryDoc.data);
    case 'title':
      if (!rest.length) {
        return entryDoc.indexed?.title || entryDoc.data?.title;
      }
      break;
    case 'date':
      if (!rest.length) {
        return entryDoc.indexed?.date || entryDoc.data?.date;
      }
      break;
    default: {
      if (rest.length === 0) {
        if (entryDoc.data && entryDoc.data[current] !== undefined) {
          return entryDoc.data[current];
        }
        if (entryDoc.indexed && entryDoc.indexed[current] !== undefined) {
          return entryDoc.indexed[current];
        }
      }
      const nextSource = entryDoc.data?.[current] ?? entryDoc.indexed?.[current];
      if (nextSource && typeof nextSource === 'object') {
        return rest.reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), nextSource);
      }
      break;
    }
  }

  return undefined;
}

function resolveMediaValue(mediaDoc, segments = []) {
  if (!mediaDoc) return null;
  if (!segments.length) return mediaDoc;
  return segments.reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), mediaDoc);
}

async function runCollectionQuery({ tenantId, payload }) {
  const collectionTypeDoc = await getCollectionType({ tenantId, key: payload.collection });
  const collectionType = collectionTypeDoc.toObject ? collectionTypeDoc.toObject() : collectionTypeDoc;

  const fieldMap = new Map((collectionType.fields || []).map((field) => [field.key, field]));

  const baseQuery = {
    tenantId,
    collectionKey: payload.collection,
    status: 'published',
  };

  const whereClauses = [];

  if (Array.isArray(payload.where)) {
    payload.where.forEach(([fieldRef, operator, rawValue]) => {
      const trimmedField = String(fieldRef || '').trim();
      if (!trimmedField) {
        throw new Error('Where koşulundaki alan boş olamaz');
      }

      let mongoPath;
      let fieldMeta = null;

      if (['id', '_id'].includes(trimmedField)) {
        mongoPath = '_id';
      } else if (['slug', 'status', 'createdAt', 'updatedAt'].includes(trimmedField)) {
        mongoPath = trimmedField;
      } else if (trimmedField.startsWith('indexed.')) {
        mongoPath = trimmedField;
      } else if (fieldMap.has(trimmedField)) {
        fieldMeta = fieldMap.get(trimmedField);
        mongoPath = `data.${fieldMeta.key}`;
      } else {
        throw new Error(`'${trimmedField}' alanı filtre için izinli değil`);
      }

      const condition = buildMongoCondition(fieldMeta, operator, rawValue);

      if (mongoPath === '_id' && typeof condition === 'string' && mongoose.Types.ObjectId.isValid(condition)) {
        whereClauses.push({ [mongoPath]: new mongoose.Types.ObjectId(condition) });
      } else {
        whereClauses.push({ [mongoPath]: condition });
      }
    });
  }

  if (whereClauses.length) {
    baseQuery.$and = whereClauses;
  }

  const limit = payload.limit || 50;
  const offset = typeof payload.offset === 'number'
    ? payload.offset
    : ((payload.page || 1) - 1) * limit;

  const sort = resolveSortFromOrder(collectionType, payload.orderBy);

  const [items, total] = await Promise.all([
    CollectionEntry.find(baseQuery)
      .sort(sort)
      .skip(offset)
      .limit(limit)
      .lean(),
    CollectionEntry.countDocuments(baseQuery)
  ]);

  const selectList = Array.isArray(payload.select) && payload.select.length ? payload.select : null;

  if (!selectList) {
    const itemsWithLabels = attachEnumLabels({ items, collectionType });
    return {
      items: itemsWithLabels.map(serializeEntry),
      pagination: {
        total,
        limit,
        offset,
        page: payload.page || Math.floor(offset / limit) + 1,
        pages: Math.ceil(total / limit)
      }
    };
  }

  const descriptorList = selectList.map((raw) => {
    const path = String(raw).trim();
    if (!path) {
      throw new Error('Seçim alanı boş olamaz');
    }

    const segments = path.split('.');
    const head = segments[0];

    if (['id', '_id', 'slug', 'status', 'createdAt', 'updatedAt'].includes(head)) {
      return { type: 'builtin', key: path, segments };
    }

    if (head === 'indexed') {
      return { type: 'indexed', key: path, segments: segments.slice(1) };
    }

    if (head === 'relations') {
      const relationKey = segments[1];
      if (!['media', 'contents', 'refs'].includes(relationKey)) {
        throw new Error(`'${relationKey}' ilişkisi desteklenmiyor`);
      }
      return {
        type: 'relation',
        relationKey,
        key: path,
        segments: segments.slice(2)
      };
    }

    if (fieldMap.has(head)) {
      return {
        type: 'field',
        field: fieldMap.get(head),
        key: path,
        segments: segments.slice(1)
      };
    }

    throw new Error(`'${path}' alanı select içinde kullanılamaz`);
  });

  const requiredRefFields = descriptorList.filter((descriptor) => descriptor.type === 'field' && descriptor.field.type === 'ref' && descriptor.segments.length);
  const requiredMediaFields = descriptorList.filter((descriptor) => descriptor.type === 'field' && descriptor.field.type === 'media' && descriptor.segments.length);
  const relationMediaRequested = descriptorList.some((descriptor) => descriptor.type === 'relation' && descriptor.relationKey === 'media' && descriptor.segments.length);
  const relationContentsRequested = descriptorList.some((descriptor) => descriptor.type === 'relation' && descriptor.relationKey === 'contents' && descriptor.segments.length);

  const refIdSet = new Set();
  const mediaIdSet = new Set();
  const contentIdSet = new Set();

  if (requiredRefFields.length || relationMediaRequested || relationContentsRequested || requiredMediaFields.length) {
    items.forEach((item) => {
      requiredRefFields.forEach((descriptor) => {
        const rawValue = item.data?.[descriptor.field.key];
        ensureArrayValue(rawValue).forEach((id) => {
          if (mongoose.Types.ObjectId.isValid(id)) {
            refIdSet.add(id.toString());
          }
        });
      });

      requiredMediaFields.forEach((descriptor) => {
        const rawValue = item.data?.[descriptor.field.key];
        ensureArrayValue(rawValue).forEach((id) => {
          if (mongoose.Types.ObjectId.isValid(id)) {
            mediaIdSet.add(id.toString());
          }
        });
      });

      if (relationMediaRequested && Array.isArray(item.relations?.media)) {
        item.relations.media.forEach((id) => {
          if (mongoose.Types.ObjectId.isValid(id)) {
            mediaIdSet.add(id.toString());
          }
        });
      }

      if (relationContentsRequested && Array.isArray(item.relations?.contents)) {
        item.relations.contents.forEach((id) => {
          if (mongoose.Types.ObjectId.isValid(id)) {
            contentIdSet.add(id.toString());
          }
        });
      }
    });
  }

  const [refDocs, mediaDocs, contentDocs] = await Promise.all([
    refIdSet.size
      ? CollectionEntry.find({
          tenantId,
          status: 'published',
          _id: { $in: Array.from(refIdSet) },
        }).lean()
      : [],
    mediaIdSet.size
      ? Media.find({
          tenantId,
          status: 'active',
          isPublic: { $ne: false },
          _id: { $in: Array.from(mediaIdSet) },
        }).lean()
      : [],
    contentIdSet.size
      ? Content.find({
          tenantId,
          status: 'published',
          _id: { $in: Array.from(contentIdSet) },
        }).lean()
      : []
  ]);

  const refCache = new Map(refDocs.map((doc) => [doc._id.toString(), doc]));
  const mediaCache = new Map(mediaDocs.map((doc) => [doc._id.toString(), doc]));
  const contentCache = new Map(contentDocs.map((doc) => [doc._id.toString(), doc]));

  const results = items.map((item) => {
    const row = {};
    descriptorList.forEach((descriptor) => {
      switch (descriptor.type) {
        case 'builtin': {
          if (descriptor.segments[0] === 'id' || descriptor.segments[0] === '_id') {
            row[descriptor.key] = item._id?.toString?.() || item._id;
          } else {
            row[descriptor.key] = item[descriptor.segments[0]];
          }
          break;
        }
        case 'indexed': {
          row[descriptor.key] = descriptor.segments.reduce((acc, segment) => (acc && acc[segment] !== undefined ? acc[segment] : undefined), item.indexed);
          break;
        }
        case 'field': {
          const fieldValue = item.data?.[descriptor.field.key];
          if (descriptor.field.type === 'ref' && descriptor.segments.length) {
            const values = ensureArrayValue(fieldValue).map((id) => {
              const refDoc = refCache.get(id?.toString?.() || id);
              return resolveEntryValue(refDoc, descriptor.segments);
            }).filter((entry) => entry !== undefined);
            row[descriptor.key] = descriptor.field.settings?.multiple ? values : values[0] ?? null;
          } else if (descriptor.field.type === 'media' && descriptor.segments.length) {
            const values = ensureArrayValue(fieldValue).map((id) => {
              const mediaDoc = mediaCache.get(id?.toString?.() || id);
              return resolveMediaValue(mediaDoc, descriptor.segments);
            }).filter((entry) => entry !== undefined);
            row[descriptor.key] = descriptor.field.settings?.multiple ? values : values[0] ?? null;
          } else if (!descriptor.segments.length) {
            row[descriptor.key] = fieldValue;
          } else {
            const nested = descriptor.segments.reduce((acc, segment) => (acc && acc[segment] !== undefined ? acc[segment] : undefined), fieldValue);
            row[descriptor.key] = nested;
          }
          break;
        }
        case 'relation': {
          const values = item.relations?.[descriptor.relationKey];
          if (!descriptor.segments.length) {
            row[descriptor.key] = values;
            break;
          }
          if (descriptor.relationKey === 'media') {
            const resolved = ensureArrayValue(values).map((id) => resolveMediaValue(mediaCache.get(id?.toString?.() || id), descriptor.segments)).filter((entry) => entry !== undefined);
            row[descriptor.key] = resolved;
          } else if (descriptor.relationKey === 'contents') {
            const resolved = ensureArrayValue(values).map((id) => {
              const contentDoc = contentCache.get(id?.toString?.() || id);
              if (!contentDoc) return null;
              return descriptor.segments.reduce((acc, segment) => (acc && acc[segment] !== undefined ? acc[segment] : undefined), contentDoc);
            }).filter((entry) => entry !== undefined && entry !== null);
            row[descriptor.key] = resolved;
          } else {
            row[descriptor.key] = values;
          }
          break;
        }
        default:
          row[descriptor.key] = undefined;
      }
    });
    return row;
  });

  return {
    items: results,
    pagination: {
      total,
      limit,
      offset,
      page: payload.page || Math.floor(offset / limit) + 1,
      pages: Math.ceil(total / limit)
    }
  };
}

module.exports = {
  listEntries,
  createEntry,
  updateEntry,
  deleteEntry,
  getEntry,
  findEntryBySlug,
  runCollectionQuery,
  attachEnumLabels,
  attachPublicMedia
};
