const { Gallery, Media } = require('@contexthub/common');
const mongoose = require('mongoose');
const contentMarkdown = require('./contentMarkdown/queue');
const { emitDomainEvent } = require('../lib/domainEvents');
const { triggerWebhooksForTenant } = require('../lib/webhookTrigger');
const { containsText } = require('../lib/searchPattern');

const ObjectId = mongoose.Types.ObjectId;

function linkedContentsChanged(tenantId, ...galleries) {
  const ids = galleries.flatMap((gallery) => gallery?.linkedContentIds || []);
  if (ids.length) contentMarkdown.relatedChanged(tenantId, { _id: { $in: ids } });
}

async function emitGalleryEvent(tenantId, type, gallery, userId) {
  const metadata = {
    triggeredBy: userId ? 'user' : 'system',
    source: 'admin-ui',
    ...(userId ? { userId: userId.toString() } : {})
  };
  const payload = { galleryId: gallery._id.toString(), title: gallery.title, status: gallery.status };

  try {
    const eventId = await emitDomainEvent(tenantId, type, payload, metadata);
    if (eventId) triggerWebhooksForTenant(tenantId);
  } catch (error) {
    console.error('[galleryService] Failed to emit domain event', { tenantId, type, error });
  }
}

function normaliseObjectId(value) {
  if (!value) return null;
  if (value instanceof ObjectId) return value;
  return ObjectId.isValid(value) ? new ObjectId(value) : null;
}

function normaliseItems(items = []) {
  if (!Array.isArray(items)) return [];
  return items
    .map((item, index) => {
      const mediaId = normaliseObjectId(item?.mediaId || item?.media?.id || item?.media?._id);
      if (!mediaId) return null;
      return {
        mediaId,
        title: item?.title?.trim() || '',
        caption: item?.caption?.trim() || '',
        order: typeof item?.order === 'number' ? item.order : index
      };
    })
    .filter(Boolean);
}

function normaliseContentIds(values = []) {
  if (!Array.isArray(values)) return [];
  return values
    .map(normaliseObjectId)
    .filter(Boolean);
}

function serializeGallery(gallery, items = []) {
  if (!gallery) return gallery;

  return {
    ...gallery,
    id: gallery._id?.toString?.() || gallery.id,
    items,
    linkedContentIds: (gallery.linkedContentIds || []).map((id) => id.toString()),
    tenantId: gallery.tenantId?.toString?.() || gallery.tenantId,
    createdBy: gallery.createdBy?.toString?.() || gallery.createdBy,
    updatedBy: gallery.updatedBy?.toString?.() || gallery.updatedBy,
  };
}

function serializeMedia(mediaDoc) {
  if (!mediaDoc) return null;

  return {
    id: mediaDoc._id.toString(),
    originalName: mediaDoc.originalName,
    fileName: mediaDoc.fileName,
    mimeType: mediaDoc.mimeType,
    size: mediaDoc.size,
    width: mediaDoc.width,
    height: mediaDoc.height,
    url: mediaDoc.url,
    publicUrl: mediaDoc.publicUrl || mediaDoc.url,
    variants: mediaDoc.variants || [],
    sourceType: mediaDoc.sourceType,
    provider: mediaDoc.provider,
    providerId: mediaDoc.providerId,
    externalUrl: mediaDoc.externalUrl,
    thumbnailUrl: mediaDoc.thumbnailUrl,
    duration: mediaDoc.duration,
    altText: mediaDoc.altText,
    createdAt: mediaDoc.createdAt,
  };
}

async function attachMediaDataToGalleries(galleries, tenantId) {
  const sortedItems = galleries.map((gallery) => Array.isArray(gallery.items)
    ? [...gallery.items].sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
    : []);
  const mediaIds = sortedItems.flatMap((items) => items.map((item) => item.mediaId)).filter(Boolean);
  const uniqueIds = [...new Set(mediaIds.map((id) => id.toString()))].map((id) => new ObjectId(id));
  const mediaDocs = uniqueIds.length ? await Media.find({
    tenantId,
    _id: { $in: uniqueIds }
  }).lean() : [];
  const mediaMap = new Map(mediaDocs.map((doc) => [doc._id.toString(), doc]));

  return galleries.map((gallery, index) => serializeGallery(gallery, sortedItems[index].map((item) => {
    return {
      mediaId: item.mediaId.toString(),
      title: item.title,
      caption: item.caption,
      order: item.order ?? 0,
      media: serializeMedia(mediaMap.get(item.mediaId.toString())),
    };
  })));
}

async function attachMediaData(gallery) {
  if (!gallery) return gallery;
  const [result] = await attachMediaDataToGalleries([gallery], gallery.tenantId);
  return result;
}

class GalleryService {
  async listGalleries({ tenantId, search, contentId, status, page = 1, limit = 20 }) {
    const query = { tenantId };

    if (status) query.status = status;

    if (search) {
      query.title = containsText(search.trim());
    }

    if (contentId && ObjectId.isValid(contentId)) {
      query.linkedContentIds = new ObjectId(contentId);
    }

    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const safePage = Math.max(Number(page) || 1, 1);
    const skip = (safePage - 1) * safeLimit;

    const [docs, total] = await Promise.all([
      Gallery.find(query)
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean(),
      Gallery.countDocuments(query)
    ]);

    const galleries = await attachMediaDataToGalleries(docs, tenantId);

    return {
      items: galleries,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        pages: Math.ceil(total / safeLimit) || 1,
      }
    };
  }

  async getGallery({ tenantId, galleryId }) {
    if (!ObjectId.isValid(galleryId)) {
      throw new Error('Invalid gallery id');
    }

    const doc = await Gallery.findOne({ _id: galleryId, tenantId }).lean();
    if (!doc) {
      throw new Error('Gallery not found');
    }

    return attachMediaData(doc);
  }

  async createGallery({ tenantId, userId, payload }) {
    const title = payload?.title?.trim();
    if (!title) {
      throw new Error('Gallery title is required');
    }

    const items = normaliseItems(payload.items);
    const linkedContentIds = normaliseContentIds(payload.linkedContentIds);
    const description = payload?.description?.trim() || '';
    const status = payload?.status === 'published' ? 'published' : 'draft';

    const doc = await Gallery.create({
      tenantId,
      title,
      description,
      items,
      linkedContentIds,
      status,
      createdBy: normaliseObjectId(userId),
      updatedBy: normaliseObjectId(userId)
    });
    linkedContentsChanged(tenantId, doc);
    await emitGalleryEvent(tenantId, 'gallery.created', doc, userId);

    return this.getGallery({ tenantId, galleryId: doc._id });
  }

  async updateGallery({ tenantId, galleryId, userId, payload }) {
    if (!ObjectId.isValid(galleryId)) {
      throw new Error('Invalid gallery id');
    }

    const update = {};

    if (payload.title !== undefined) {
      const title = payload.title?.trim();
      if (!title) {
        throw new Error('Gallery title cannot be empty');
      }
      update.title = title;
    }

    if (payload.description !== undefined) {
      update.description = payload.description?.trim() || '';
    }

    if (payload.items !== undefined) {
      update.items = normaliseItems(payload.items);
    }

    if (payload.linkedContentIds !== undefined) {
      update.linkedContentIds = normaliseContentIds(payload.linkedContentIds);
    }

    if (payload.status !== undefined) {
      update.status = payload.status === 'published' ? 'published' : 'draft';
    }

    if (userId) {
      update.updatedBy = normaliseObjectId(userId);
    }

    const previous = await Gallery.findOneAndUpdate(
      { _id: galleryId, tenantId },
      { $set: update },
      { new: false }
    ).lean();

    if (!previous) {
      throw new Error('Gallery not found');
    }

    const result = await Gallery.findOne({ _id: galleryId, tenantId }).lean();
    linkedContentsChanged(tenantId, previous, result);
    if (result) await emitGalleryEvent(tenantId, 'gallery.updated', result, userId);
    return attachMediaData(result);
  }

  async deleteGallery({ tenantId, galleryId, userId }) {
    if (!ObjectId.isValid(galleryId)) {
      throw new Error('Invalid gallery id');
    }

    const gallery = await Gallery.findOne({ _id: galleryId, tenantId })
      .select({ status: 1, title: 1 })
      .lean();

    if (!gallery) {
      const error = new Error('Gallery not found');
      error.statusCode = 404;
      error.code = 'GALLERY_NOT_FOUND';
      throw error;
    }

    if (gallery.status !== 'draft') {
      const error = new Error('Only draft galleries can be deleted. Move the gallery to draft first.');
      error.statusCode = 409;
      error.code = 'GALLERY_MUST_BE_DRAFT';
      throw error;
    }

    await Gallery.deleteOne({ _id: galleryId, tenantId, status: 'draft' });
    await emitGalleryEvent(tenantId, 'gallery.deleted', gallery, userId);
    return { success: true };
  }

  async listByContent({ tenantId, contentId }) {
    if (!ObjectId.isValid(contentId)) {
      throw new Error('Invalid content id');
    }
    const docs = await Gallery.find({ tenantId, linkedContentIds: new ObjectId(contentId) })
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();
    return attachMediaDataToGalleries(docs, tenantId);
  }

  async setGalleriesForContent({ tenantId, contentId, galleryIds }) {
    if (!ObjectId.isValid(contentId)) {
      throw new Error('Invalid content id');
    }

    const contentObjectId = new ObjectId(contentId);
    const targetIds = (Array.isArray(galleryIds) ? galleryIds : [])
      .map(normaliseObjectId)
      .filter(Boolean);

    await Gallery.updateMany(
      { tenantId, linkedContentIds: contentObjectId },
      { $pull: { linkedContentIds: contentObjectId } }
    );

    if (targetIds.length) {
      await Gallery.updateMany(
        { tenantId, _id: { $in: targetIds } },
        { $addToSet: { linkedContentIds: contentObjectId } }
      );
    }

    return this.listByContent({ tenantId, contentId });
  }
}

module.exports = new GalleryService();
