const {
  tenantContext,
  authenticate,
  requireEditor
} = require('../middleware/auth');
const {
  listCollectionTypes,
  createCollectionType,
  updateCollectionType,
  deleteCollectionType
} = require('../services/collectionTypeService');
const {
  listEntries,
  createEntry,
  updateEntry,
  deleteEntry
} = require('../services/collectionEntryService');
const {
  createCollectionSchema,
  updateCollectionSchema,
  entryPayloadSchema,
  entryListQuerySchema
} = require('../services/collectionValidation');

const { PUBLISHED_READ, readsPublishedOnly } = require('../lib/tokenUses');
const { DRAFT_WRITE, PUBLISH_PERMISSION_REQUIRED, sendPublishPermissionRequired } = require('../lib/publishPermission');

const dataLabelsSchema = {
  type: 'object',
  description: 'Enum labels per field key. Values are locale maps or arrays for multi-select enums.',
  additionalProperties: true
};

const collectionEntrySchema = {
  type: 'object',
  additionalProperties: true,
  properties: {
    _id: { type: 'string' },
    collectionKey: { type: 'string' },
    slug: { type: 'string' },
    status: { type: 'string', enum: ['draft', 'published', 'archived'] },
    data: { type: 'object', additionalProperties: true },
    dataLabels: dataLabelsSchema,
    media: { type: 'object', additionalProperties: true, description: 'Populated public assets by media field key.' },
    relations: { type: 'object', additionalProperties: true },
    indexed: { type: 'object', additionalProperties: true },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' }
  }
};

const collectionEntryListResponseSchema = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: collectionEntrySchema
    },
    pagination: {
      type: 'object',
      properties: {
        page: { type: 'number' },
        limit: { type: 'number' },
        total: { type: 'number' },
        pages: { type: 'number' }
      }
    }
  }
};

function parseValidationError(validation) {
  return (validation.error?.issues || []).map((issue) => ({
    path: issue.path,
    message: issue.message
  }));
}

function handleServiceError(reply, error) {
  switch (error.code) {
    case PUBLISH_PERMISSION_REQUIRED:
      return sendPublishPermissionRequired(reply);
    case 'DuplicateCollectionKey':
      return reply.code(409).send({ error: error.code, message: error.message });
    case 'DuplicateFieldKey':
    case 'EntryValidationFailed':
    case 'UniqueFieldViolation':
    case 'InvalidEntryId':
      return reply.code(400).send({
        error: error.code || 'ValidationFailed',
        message: error.message,
        details: error.details
      });
    case 'ActiveCollectionCannotBeDeleted':
      return reply.code(409).send({ error: error.code, message: error.message });
    case 'CollectionTypeNotFound':
    case 'EntryNotFound':
      return reply.code(404).send({ error: error.code, message: error.message });
    default:
      return reply.code(500).send({ error: 'InternalServerError', message: error.message });
  }
}

async function collectionRoutes(fastify) {
  fastify.addHook('preHandler', tenantContext);

  fastify.get('/collections', {
    config: PUBLISHED_READ,
    preHandler: [authenticate],
    schema: {
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['active', 'archived'] }
        }
      }
    }
  }, async (request, reply) => {
    try {
      const collections = await listCollectionTypes({
        tenantId: request.tenantId,
        status: readsPublishedOnly(request) ? 'active' : request.query.status
      });
      return reply.send({ collections });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to list collection types');
      return handleServiceError(reply, error);
    }
  });

  fastify.post('/collections', {
    preHandler: [authenticate, requireEditor]
  }, async (request, reply) => {
    const validation = createCollectionSchema.safeParse(request.body);
    if (!validation.success) {
      return reply.code(400).send({
        error: 'ValidationFailed',
        message: 'Invalid collection definition',
        details: parseValidationError(validation)
      });
    }

    try {
      const created = await createCollectionType({
        tenantId: request.tenantId,
        payload: validation.data,
        userId: request.user?._id?.toString()
      });
      return reply.code(201).send({ collection: created });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to create collection type');
      return handleServiceError(reply, error);
    }
  });

  fastify.put('/collections/:key', {
    preHandler: [authenticate, requireEditor]
  }, async (request, reply) => {
    const validation = updateCollectionSchema.safeParse(request.body);
    if (!validation.success) {
      return reply.code(400).send({
        error: 'ValidationFailed',
        message: 'Invalid collection definition',
        details: parseValidationError(validation)
      });
    }

    try {
      const updated = await updateCollectionType({
        tenantId: request.tenantId,
        key: request.params.key,
        payload: validation.data,
        userId: request.user?._id?.toString()
      });
      return reply.send({ collection: updated });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to update collection type');
      return handleServiceError(reply, error);
    }
  });

  fastify.delete('/collections/:key', {
    preHandler: [authenticate, requireEditor]
  }, async (request, reply) => {
    try {
      await deleteCollectionType({
        tenantId: request.tenantId,
        key: request.params.key,
        userId: request.user?._id?.toString()
      });
      return reply.code(204).send();
    } catch (error) {
      request.log.error({ err: error }, 'Failed to delete collection type');
      return handleServiceError(reply, error);
    }
  });

  fastify.get('/collections/:key/entries', {
    preHandler: [authenticate],
    schema: {
      tags: ['collections'],
      summary: 'List collection entries',
      description: 'Enum fields include dataLabels with locale maps when available.',
      params: {
        type: 'object',
        properties: {
          key: { type: 'string' }
        },
        required: ['key']
      },
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'number' },
          limit: { type: 'number' },
          status: { type: 'string', enum: ['draft', 'published', 'archived'] },
          q: { type: 'string' },
          sort: { type: 'string' },
          populate: { type: 'string', enum: ['media'] },
          filter: {
            anyOf: [
              { type: 'string' },
              { type: 'object', additionalProperties: true }
            ]
          }
        }
      },
      response: {
        200: collectionEntryListResponseSchema
      }
    }
  }, async (request, reply) => {
    const validation = entryListQuerySchema.safeParse(request.query);
    if (!validation.success) {
      return reply.code(400).send({
        error: 'ValidationFailed',
        message: 'Invalid query parameters',
        details: parseValidationError(validation)
      });
    }

    try {
      const result = await listEntries({
        tenantId: request.tenantId,
        collectionKey: request.params.key,
        query: validation.data,
        populateMedia: validation.data.populate === 'media'
      });
      return reply.send(result);
    } catch (error) {
      request.log.error({ err: error }, 'Failed to list collection entries');
      return handleServiceError(reply, error);
    }
  });

  fastify.post('/collections/:key/entries', {
    config: DRAFT_WRITE,
    preHandler: [authenticate, requireEditor]
  }, async (request, reply) => {
    const validation = entryPayloadSchema.safeParse(request.body);
    if (!validation.success) {
      return reply.code(400).send({
        error: 'ValidationFailed',
        message: 'Invalid entry payload',
        details: parseValidationError(validation)
      });
    }

    try {
      const entry = await createEntry({
        draftsOnly: request.draftsOnly,
        tenantId: request.tenantId,
        collectionKey: request.params.key,
        payload: validation.data,
        userId: request.user?._id?.toString()
      });
      return reply.code(201).send({ entry });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to create collection entry');
      return handleServiceError(reply, error);
    }
  });

  fastify.put('/collections/:key/entries/:id', {
    config: DRAFT_WRITE,
    preHandler: [authenticate, requireEditor]
  }, async (request, reply) => {
    const validation = entryPayloadSchema.safeParse(request.body);
    if (!validation.success) {
      return reply.code(400).send({
        error: 'ValidationFailed',
        message: 'Invalid entry payload',
        details: parseValidationError(validation)
      });
    }

    try {
      const entry = await updateEntry({
        draftsOnly: request.draftsOnly,
        tenantId: request.tenantId,
        collectionKey: request.params.key,
        entryId: request.params.id,
        payload: validation.data,
        userId: request.user?._id?.toString()
      });
      return reply.send({ entry });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to update collection entry');
      return handleServiceError(reply, error);
    }
  });

  fastify.delete('/collections/:key/entries/:id', {
    preHandler: [authenticate, requireEditor]
  }, async (request, reply) => {
    try {
      await deleteEntry({
        tenantId: request.tenantId,
        collectionKey: request.params.key,
        entryId: request.params.id,
        userId: request.user?._id?.toString()
      });
      return reply.code(204).send();
    } catch (error) {
      request.log.error({ err: error }, 'Failed to delete collection entry');
      return handleServiceError(reply, error);
    }
  });
}

module.exports = collectionRoutes;
