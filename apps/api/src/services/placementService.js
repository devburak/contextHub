const { PlacementDefinition, PlacementEvent } = require('@contexthub/common');
const { emitDomainEvent } = require('../lib/domainEvents');
const { triggerWebhooksForTenant } = require('../lib/webhookTrigger');
const { containsText } = require('../lib/searchPattern');

/**
 * Placement CRUD Service
 */

function formatId(value) {
  return value?.toString?.() || value || null;
}

function buildPlacementEventPayload(placementDoc) {
  if (!placementDoc) return null;
  const doc = typeof placementDoc.toObject === 'function'
    ? placementDoc.toObject({ depopulate: true })
    : placementDoc;

  return {
    placementId: formatId(doc._id),
    slug: doc.slug,
    name: doc.name,
    description: doc.description,
    category: doc.category,
    status: doc.status,
    tags: doc.tags || [],
    defaultRules: doc.defaultRules || {},
    settings: doc.settings || {},
    experiences: Array.isArray(doc.experiences)
      ? doc.experiences.map((experience) => ({
        experienceId: formatId(experience._id),
        name: experience.name,
        status: experience.status,
        priority: experience.priority,
        weight: experience.weight,
        contentType: experience.contentType,
        payload: experience.payload,
        ui: experience.ui,
        trigger: experience.trigger || experience.rules?.trigger,
        rules: experience.rules,
        conversions: experience.conversions,
        tags: experience.tags || []
      }))
      : [],
    endpoints: {
      details: `/api/public/placements/${doc.slug}`,
      decide: '/api/public/placements/decide',
      event: '/api/public/placements/event'
    },
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : doc.createdAt,
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : doc.updatedAt
  };
}

async function emitPlacementEvent({ tenantId, type, placement, userId }) {
  if (!tenantId || !type || !placement) return;

  const normalizedUserId = userId ? userId.toString() : null;
  const metadata = {
    triggeredBy: normalizedUserId ? 'user' : 'system',
    source: 'admin-ui'
  };

  if (normalizedUserId) {
    metadata.userId = normalizedUserId;
  }

  try {
    const eventId = await emitDomainEvent(tenantId, type, buildPlacementEventPayload(placement) || {}, metadata);
    if (eventId) {
      triggerWebhooksForTenant(tenantId);
    }
  } catch (error) {
    console.error('[placementService] Failed to emit domain event', { tenantId, type, error });
  }
}

/**
 * Create new placement
 */
async function createPlacement({ tenantId, data, userId }) {
  // Generate slug if not provided
  if (!data.slug) {
    data.slug = await generateSlug(data.name, tenantId);
  } else {
    // Check slug uniqueness
    const existing = await PlacementDefinition.findOne({ tenantId, slug: data.slug });
    if (existing) {
      throw new Error('Bu slug zaten kullanımda');
    }
  }

  const placement = new PlacementDefinition({
    ...data,
    experiences: mergeExperiences([], data.experiences, userId),
    tenantId,
    createdBy: userId,
    updatedBy: userId
  });

  await placement.save();
  await emitPlacementEvent({
    tenantId,
    type: 'placement.created',
    placement,
    userId
  });
  return placement;
}

/**
 * Collected events point at the id of an experience, so a saved experience must
 * keep its id. An id that is not in this placement is dropped and replaced.
 */
function mergeExperiences(current, incoming = [], userId) {
  const saved = new Map(
    current.map((experience) => {
      const value = typeof experience.toObject === 'function' ? experience.toObject() : experience;
      return [formatId(value._id), value];
    })
  );

  return incoming.map(({ _id, ...data }) => {
    const previous = saved.get(_id);
    if (!previous) {
      return { ...data, createdBy: userId, updatedBy: userId };
    }
    saved.delete(_id); // a copied row must not share the id
    return {
      ...data,
      _id: previous._id,
      stats: previous.stats,
      createdAt: previous.createdAt,
      createdBy: previous.createdBy,
      updatedAt: new Date(),
      updatedBy: userId
    };
  });
}

/**
 * Update placement
 */
async function updatePlacement({ tenantId, placementId, data, userId }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  // If slug is changing, check uniqueness
  if (data.slug && data.slug !== placement.slug) {
    const existing = await PlacementDefinition.findOne({ 
      tenantId, 
      slug: data.slug,
      _id: { $ne: placementId }
    });
    if (existing) {
      throw new Error('Bu slug zaten kullanımda');
    }
  }

  if (data.experiences) {
    data = { ...data, experiences: mergeExperiences(placement.experiences, data.experiences, userId) };
  }

  Object.assign(placement, {
    ...data,
    updatedBy: userId,
    updatedAt: new Date()
  });

  await placement.save();
  await emitPlacementEvent({
    tenantId,
    type: 'placement.updated',
    placement,
    userId
  });
  return placement;
}

/**
 * Get placement by ID
 */
async function getPlacementById({ tenantId, placementId }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  return placement;
}

/**
 * Get placement by slug
 */
async function getPlacementBySlug({ tenantId, slug }) {
  const placement = await PlacementDefinition.findOne({ tenantId, slug });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  return placement;
}

/**
 * List placements with filters
 */
async function listPlacements({ 
  tenantId, 
  status, 
  category, 
  search, 
  tags,
  page = 1, 
  limit = 20,
  sortBy = 'updatedAt',
  sortOrder = 'desc'
}) {
  const query = { tenantId };

  if (status) {
    query.status = status;
  }

  if (category) {
    query.category = category;
  }

  if (search) {
    const searchPattern = containsText(search);
    query.$or = [
      { name: searchPattern },
      { slug: searchPattern },
      { description: searchPattern }
    ];
  }

  if (tags?.length) {
    query.tags = { $in: tags };
  }

  const skip = (page - 1) * limit;
  const sort = { [sortBy]: sortOrder === 'desc' ? -1 : 1 };

  const [placements, total] = await Promise.all([
    PlacementDefinition.find(query)
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    PlacementDefinition.countDocuments(query)
  ]);

  return {
    placements,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    }
  };
}

/**
 * Archive placement (soft delete)
 */
async function archivePlacement({ tenantId, placementId, userId }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  placement.status = 'archived';
  placement.updatedBy = userId;
  placement.updatedAt = new Date();

  await placement.save();
  await emitPlacementEvent({
    tenantId,
    type: 'placement.updated',
    placement,
    userId
  });
  return placement;
}

/**
 * Delete placement permanently
 */
async function deletePlacement({ tenantId, placementId }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  // Delete associated events (optional - depends on data retention policy)
  // await PlacementEvent.deleteMany({ placementId });

  const payloadSource = placement.toObject();
  await placement.deleteOne();
  await emitPlacementEvent({
    tenantId,
    type: 'placement.deleted',
    placement: payloadSource
  });
  return { success: true };
}

/**
 * Duplicate placement
 */
async function duplicatePlacement({ tenantId, placementId, userId, newName }) {
  const original = await PlacementDefinition.findOne({ _id: placementId, tenantId }).lean();
  
  if (!original) {
    throw new Error('Placement bulunamadı');
  }

  const name = newName || `${original.name} (Kopya)`;
  const slug = await generateSlug(name, tenantId);

  const duplicated = new PlacementDefinition({
    ...original,
    _id: undefined,
    name,
    slug,
    status: 'paused',
    tenantId,
    createdBy: userId,
    updatedBy: userId,
    createdAt: undefined,
    updatedAt: undefined
  });

  await duplicated.save();
  await emitPlacementEvent({
    tenantId,
    type: 'placement.created',
    placement: duplicated,
    userId
  });
  return duplicated;
}

/**
 * Add experience to placement
 */
async function addExperience({ tenantId, placementId, experience, userId }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  placement.experiences.push({ ...experience, _id: undefined });
  placement.updatedBy = userId;
  placement.updatedAt = new Date();

  await placement.save();
  await emitPlacementEvent({
    tenantId,
    type: 'placement.updated',
    placement,
    userId
  });
  
  // Return the newly added experience
  const newExperience = placement.experiences[placement.experiences.length - 1];
  return newExperience;
}

/**
 * Update experience
 */
async function updateExperience({ tenantId, placementId, experienceId, data, userId }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  const experience = placement.experiences.id(experienceId);
  if (!experience) {
    throw new Error('Experience bulunamadı');
  }

  Object.assign(experience, { ...data, _id: experience._id });
  placement.updatedBy = userId;
  placement.updatedAt = new Date();

  await placement.save();
  await emitPlacementEvent({
    tenantId,
    type: 'placement.updated',
    placement,
    userId
  });
  return experience;
}

/**
 * Delete experience
 */
async function deleteExperience({ tenantId, placementId, experienceId, userId }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  // Check if it's the last experience
  if (placement.experiences.length === 1) {
    throw new Error('Son experience silinemez');
  }

  // Remove experience
  placement.experiences.pull(experienceId);
  placement.updatedBy = userId;
  placement.updatedAt = new Date();

  await placement.save();
  await emitPlacementEvent({
    tenantId,
    type: 'placement.updated',
    placement,
    userId
  });
  return { success: true };
}

/**
 * Generate unique slug
 */
async function generateSlug(name, tenantId) {
  // Turkish character mapping
  const turkishMap = {
    'ç': 'c', 'Ç': 'C',
    'ğ': 'g', 'Ğ': 'G',
    'ı': 'i', 'İ': 'I',
    'ö': 'o', 'Ö': 'O',
    'ş': 's', 'Ş': 'S',
    'ü': 'u', 'Ü': 'U'
  };

  let slug = name.toLowerCase();
  
  // Replace Turkish characters
  Object.entries(turkishMap).forEach(([turkish, english]) => {
    slug = slug.replace(new RegExp(turkish, 'g'), english);
  });

  // Replace non-alphanumeric with dash
  slug = slug.replace(/[^a-z0-9]+/g, '-');
  
  // Remove leading/trailing dashes
  slug = slug.replace(/^-+|-+$/g, '');

  // Check uniqueness
  let uniqueSlug = slug;
  let counter = 1;

  for (;;) {
    const existing = await PlacementDefinition.findOne({ tenantId, slug: uniqueSlug });
    if (!existing) break;
    uniqueSlug = `${slug}-${counter}`;
    counter++;
  }

  return uniqueSlug;
}

/**
 * Get placement stats
 */
async function getPlacementStats({ tenantId, placementId, dateRange, groupBy = 'day' }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  const stats = await PlacementEvent.getPlacementStats({
    tenantId,
    placementId,
    dateRange,
    groupBy
  });

  return stats;
}

/**
 * Get experience stats
 */
async function getExperienceStats({ tenantId, placementId, experienceId, dateRange }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  const experience = placement.experiences.id(experienceId);
  if (!experience) {
    throw new Error('Experience bulunamadı');
  }

  const stats = await PlacementEvent.getPlacementStats({
    tenantId,
    placementId,
    experienceId,
    dateRange,
    groupBy: 'day'
  });

  return stats;
}

/**
 * Get conversion funnel
 */
async function getConversionFunnel({ tenantId, placementId, experienceId, dateRange, goalType }) {
  const placement = await PlacementDefinition.findOne({ _id: placementId, tenantId });
  
  if (!placement) {
    throw new Error('Placement bulunamadı');
  }

  const funnel = await PlacementEvent.getConversionFunnel({
    tenantId,
    placementId,
    experienceId,
    dateRange,
    goalType
  });

  return funnel;
}

module.exports = {
  createPlacement,
  updatePlacement,
  mergeExperiences,
  getPlacementById,
  getPlacementBySlug,
  listPlacements,
  archivePlacement,
  deletePlacement,
  duplicatePlacement,
  addExperience,
  updateExperience,
  deleteExperience,
  generateSlug,
  getPlacementStats,
  getExperienceStats,
  getConversionFunnel
};
