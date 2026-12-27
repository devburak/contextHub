const {
  tenantContext,
  authenticate,
  requireEditor,
} = require('../middleware/auth')
const contentService = require('../services/contentService')
const tenantSettingsService = require('../services/tenantSettingsService')
const contentMarkdown = require('../services/contentMarkdown/queue')
const { allowEdgeCache, skipPurgeForUnpublishedSave } = require('../lib/edgeCache')
const { PUBLISHED_READ, assertPublished, readsPublishedOnly } = require('../lib/tokenUses')
const { DRAFT_WRITE, PUBLISH_PERMISSION_REQUIRED, sendPublishPermissionRequired } = require('../lib/publishPermission')

// Adds the address of the public Markdown file, so a front end can announce it.
// Reading content must keep working even if this lookup fails.
async function withMarkdownUrls(request, items) {
  if (!items?.length) return items
  try {
    const urls = await contentMarkdown.getUrls(request.tenantId, items.map((item) => item._id))
    return items.map((item) => (urls.has(String(item._id)) ? { ...item, markdownUrl: urls.get(String(item._id)) } : item))
  } catch (error) {
    request.log.warn({ err: error }, 'Markdown addresses could not be read')
    return items
  }
}

async function withMarkdownUrl(request, content) {
  return content ? (await withMarkdownUrls(request, [content]))[0] : content
}

function parseCustomFieldFilters(query = {}) {
  const filters = {}

  Object.entries(query || {}).forEach(([key, value]) => {
    if (key.startsWith('custom.') || key.startsWith('field.')) {
      const fieldKey = key.slice(key.indexOf('.') + 1).trim()
      if (fieldKey) {
        filters[fieldKey] = value
      }
    }
  })

  if (query.custom && typeof query.custom === 'object') {
    Object.assign(filters, query.custom)
  }

  if (query.field && typeof query.field === 'object') {
    Object.assign(filters, query.field)
  }

  return filters
}

async function contentRoutes(fastify) {
  fastify.addHook('preHandler', tenantContext)

  fastify.get('/contents', {
    config: PUBLISHED_READ,
    preHandler: [authenticate],
    schema: {
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'Filter by content status (draft, published, scheduled, archived). Use published for anything shown to visitors: without it, drafts are included and the list is not cached.' },
          search: { type: 'string', description: 'Search in title and summary fields (partial match), plus exact match on slug' },
          category: { type: 'string', description: 'Filter by category ID (single)' },
          categories: { type: 'string', description: 'Filter by category IDs (comma-separated: id1,id2,id3)' },
          categoryName: { type: 'string', minLength: 1, maxLength: 200, description: 'Search categories by literal name' },
          tag: { type: 'string', description: 'Filter by tag ID (single or comma-separated)' },
          tagName: { type: 'string', minLength: 1, maxLength: 200, description: 'Search tags by literal name/title' },
          publishedFrom: { type: 'string', description: 'Filter contents published after or on this ISO date' },
          publishedTo: { type: 'string', description: 'Filter contents published before or on this ISO date' },
          page: { type: 'integer', minimum: 1, description: 'Page number (default: 1)' },
          limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Items per page (default: 20, max: 100)' },
          view: { type: 'string', enum: ['summary', 'full'], default: 'full', description: 'Summary omits html and lexical; full includes content bodies' },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const { search, category, categories, categoryName, tag, tagName, publishedFrom, publishedTo, page, limit, view } = request.query
      const status = readsPublishedOnly(request) ? 'published' : request.query.status
      const result = await contentService.listContents({
        tenantId: request.tenantId,
        filters: {
          status,
          search,
          category,
          categories,
          categoryName,
          tag,
          tagName,
          publishedFrom,
          publishedTo,
          customFilters: parseCustomFieldFilters(request.query)
        },
        pagination: { page, limit },
        view,
      })
      result.items = await withMarkdownUrls(request, result.items)
      if (request.authType === 'api_token') {
        const publicResult = await contentService.filterPublicCustomFieldsInList({
          tenantId: request.tenantId,
          result
        })
        // Any other filter can match drafts, whose saves do not refresh the cache.
        if (status === 'published') allowEdgeCache(request, reply, result.items)
        return reply.send(publicResult)
      }
      return reply.send(result)
    } catch (error) {
      request.log.error({ err: error }, 'Failed to list contents')
      return reply.code(400).send({ error: 'ContentListFailed', message: error.message })
    }
  })

  fastify.post('/contents', {
    config: DRAFT_WRITE,
    preHandler: [authenticate, requireEditor],
    schema: {
      body: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          slug: { type: 'string', maxLength: 240 },
          summary: { type: 'string' },
          lexical: { type: 'object' },
          html: { type: 'string' },
          categories: { type: 'array', items: { type: 'string' } },
          tags: { type: 'array', items: { type: 'string' } },
          customFields: { type: 'object', additionalProperties: true },
          featuredMediaId: { type: 'string', nullable: true },
          status: { type: 'string' },
          publishAt: { type: ['string', 'null'] },
          authorName: { type: 'string' },
          markdownExcluded: { type: 'boolean', description: 'Keep this content out of the public Markdown files' },
        },
        required: ['title'],
      },
    },
  }, async (request, reply) => {
    try {
      const settings = await tenantSettingsService.getSettings(request.tenantId)
      const featureFlags = settings.features || {}

      const content = await contentService.createContent({
        tenantId: request.tenantId,
        userId: request.user?._id?.toString(),
        payload: request.body,
        featureFlags,
        draftsOnly: request.draftsOnly,
      })
      skipPurgeForUnpublishedSave(request, [content.status])
      return reply.code(201).send({ content })
    } catch (error) {
      if (error.code === PUBLISH_PERMISSION_REQUIRED) return sendPublishPermissionRequired(reply)
      if (error.code === contentService.CONTENT_SCHEDULING_DISABLED_CODE) {
        request.log.warn({ err: error }, 'Attempted to schedule content while feature disabled')
        return reply.code(403).send({ error: 'FeatureDisabled', message: error.message })
      }
      request.log.error({ err: error }, 'Failed to create content')
      return reply.code(400).send({ error: 'ContentCreateFailed', message: error.message })
    }
  })

  fastify.get('/contents/check-slug', {
    preHandler: [authenticate],
    schema: {
      querystring: {
        type: 'object',
        properties: {
          slug: { type: 'string' },
          contentId: { type: 'string', nullable: true },
        },
        required: ['slug'],
      },
    },
  }, async (request, reply) => {
    try {
      const result = await contentService.checkSlugAvailability({
        tenantId: request.tenantId,
        slug: request.query.slug,
        excludeId: request.query.contentId,
      })
      return reply.send(result)
    } catch (error) {
      request.log.error({ err: error }, 'Failed to check slug availability')
      return reply.code(400).send({ error: 'ContentSlugCheckFailed', message: error.message })
    }
  })

  fastify.get('/contents/slug/:slug', {
    config: PUBLISHED_READ,
    preHandler: [authenticate],
    schema: {
      params: {
        type: 'object',
        properties: {
          slug: { type: 'string' },
        },
        required: ['slug'],
      },
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'Optional content status filter (single or comma-separated)' },
          publishedFrom: { type: 'string', description: 'Inclusive ISO timestamp to filter publishedAt' },
          publishedTo: { type: 'string', description: 'Inclusive ISO timestamp to filter publishedAt' }
        }
      }
    },
  }, async (request, reply) => {
    try {
      const content = await withMarkdownUrl(request, await contentService.getContentBySlug({
        tenantId: request.tenantId,
        slug: request.params.slug,
        status: readsPublishedOnly(request) ? 'published' : request.query?.status,
        publishedFrom: request.query?.publishedFrom,
        publishedTo: request.query?.publishedTo
      }))
      if (request.authType === 'api_token') {
        const publicContent = await contentService.filterPublicCustomFields({
          tenantId: request.tenantId,
          content
        })
        allowEdgeCache(request, reply, [content])
        return reply.send({ content: publicContent })
      }
      return reply.send({ content })
    } catch (error) {
      request.log.error({ err: error }, 'Failed to fetch content by slug')
      return reply.code(404).send({ error: 'ContentNotFound', message: error.message })
    }
  })

  fastify.get('/contents/:id', {
    config: PUBLISHED_READ,
    preHandler: [authenticate],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        required: ['id'],
      },
    },
  }, async (request, reply) => {
    try {
      const content = await withMarkdownUrl(request, assertPublished(request, await contentService.getContent({
        tenantId: request.tenantId,
        contentId: request.params.id,
      })))
      if (request.authType === 'api_token') {
        const publicContent = await contentService.filterPublicCustomFields({
          tenantId: request.tenantId,
          content
        })
        allowEdgeCache(request, reply, [content])
        return reply.send({ content: publicContent })
      }
      return reply.send({ content })
    } catch (error) {
      request.log.error({ err: error }, 'Failed to fetch content')
      return reply.code(404).send({ error: 'ContentNotFound', message: error.message })
    }
  })

  fastify.put('/contents/:id', {
    config: DRAFT_WRITE,
    preHandler: [authenticate, requireEditor],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        required: ['id'],
      },
      body: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          slug: { type: 'string', maxLength: 240 },
          summary: { type: 'string' },
          lexical: { type: 'object' },
          html: { type: 'string' },
          categories: { type: 'array', items: { type: 'string' } },
          tags: { type: 'array', items: { type: 'string' } },
          customFields: { type: 'object', additionalProperties: true },
          featuredMediaId: { type: 'string', nullable: true },
          status: { type: 'string' },
          publishAt: { type: ['string', 'null'] },
          authorName: { type: 'string' },
          markdownExcluded: { type: 'boolean', description: 'Keep this content out of the public Markdown files' },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const settings = await tenantSettingsService.getSettings(request.tenantId)
      const featureFlags = settings.features || {}

      const content = await contentService.updateContent({
        tenantId: request.tenantId,
        contentId: request.params.id,
        userId: request.user?._id?.toString(),
        payload: request.body || {},
        featureFlags,
        draftsOnly: request.draftsOnly,
        onSaved: ({ previousStatus, status }) => skipPurgeForUnpublishedSave(request, [previousStatus, status]),
      })
      return reply.send({ content })
    } catch (error) {
      if (error.code === PUBLISH_PERMISSION_REQUIRED) return sendPublishPermissionRequired(reply)
      if (error.code === contentService.CONTENT_SCHEDULING_DISABLED_CODE) {
        request.log.warn({ err: error }, 'Attempted to schedule content while feature disabled')
        return reply.code(403).send({ error: 'FeatureDisabled', message: error.message })
      }
      request.log.error({ err: error }, 'Failed to update content')
      return reply.code(400).send({ error: 'ContentUpdateFailed', message: error.message })
    }
  })

  fastify.delete('/contents/:id', {
    preHandler: [authenticate, requireEditor],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        required: ['id'],
      },
    },
  }, async (request, reply) => {
    try {
      const result = await contentService.deleteContent({
        tenantId: request.tenantId,
        contentId: request.params.id,
        userId: request.user?._id?.toString() || request.user?.id || null
      })
      if (!result.deleted) {
        return reply.code(404).send({ error: 'ContentNotFound', message: 'Content not found' })
      }
      return reply.send({ success: true })
    } catch (error) {
      request.log.error({ err: error }, 'Failed to delete content')
      return reply.code(400).send({ error: 'ContentDeleteFailed', message: error.message })
    }
  })

  fastify.get('/contents/:id/versions', {
    preHandler: [authenticate],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        required: ['id'],
      },
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'integer', minimum: 1, default: 1 },
          deletedPage: { type: 'integer', minimum: 1, default: 1 },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const versionsPayload = await contentService.listVersions({
        tenantId: request.tenantId,
        contentId: request.params.id,
        pagination: {
          page: request.query.page,
          deletedPage: request.query.deletedPage,
          limit: request.query.limit,
        },
      })
      return reply.send(versionsPayload)
    } catch (error) {
      request.log.error({ err: error }, 'Failed to list versions')
      return reply.code(400).send({ error: 'ContentVersionListFailed', message: error.message })
    }
  })

  fastify.get('/contents/:id/versions/:versionId', {
    preHandler: [authenticate],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' },
          versionId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' },
        },
        required: ['id', 'versionId'],
      },
    },
  }, async (request, reply) => {
    try {
      const version = await contentService.getContentVersion({
        tenantId: request.tenantId,
        contentId: request.params.id,
        versionId: request.params.versionId,
      })
      const result = request.authType === 'api_token'
        ? await contentService.filterPublicCustomFields({ tenantId: request.tenantId, content: version })
        : version
      return reply.send({ version: result })
    } catch (error) {
      request.log.error({ err: error }, 'Failed to fetch content version')
      return reply.code(404).send({ error: 'ContentVersionNotFound', message: error.message })
    }
  })

  fastify.post('/contents/:id/versions/delete', {
    preHandler: [authenticate, requireEditor],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        required: ['id'],
      },
      body: {
        type: 'object',
        properties: {
          versionIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        },
        required: ['versionIds'],
      },
    },
  }, async (request, reply) => {
    try {
      const result = await contentService.deleteVersions({
        tenantId: request.tenantId,
        contentId: request.params.id,
        versionIds: request.body.versionIds,
        user: request.user,
      })
      return reply.send({ success: true, ...result })
    } catch (error) {
      request.log.error({ err: error }, 'Failed to delete content versions')
      return reply.code(400).send({ error: 'ContentVersionDeleteFailed', message: error.message })
    }
  })

  fastify.put('/contents/:id/galleries', {
    preHandler: [authenticate, requireEditor],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      body: {
        type: 'object',
        properties: {
          galleryIds: {
            type: 'array',
            items: { type: 'string' }
          }
        },
        required: ['galleryIds']
      }
    }
  }, async (request, reply) => {
    try {
      const galleries = await contentService.setContentGalleries({
        tenantId: request.tenantId,
        contentId: request.params.id,
        galleryIds: request.body.galleryIds
      })
      return reply.send({ galleries })
    } catch (error) {
      request.log.error({ err: error }, 'Failed to update content galleries')
      return reply.code(400).send({ error: 'ContentGalleryUpdateFailed', message: error.message })
    }
  })

  fastify.get('/contents/archive/statistics', {
    preHandler: [authenticate],
    schema: {
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'Filter by content status (default: published)', enum: ['draft', 'published', 'scheduled', 'archived'] },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const { status = 'published' } = request.query
      const result = await contentService.getArchiveStatistics({
        tenantId: request.tenantId,
        status
      })
      allowEdgeCache(request, reply, [{ status }])
      return reply.send(result)
    } catch (error) {
      request.log.error({ err: error }, 'Failed to get archive statistics')
      return reply.code(400).send({ error: 'ArchiveStatisticsFailed', message: error.message })
    }
  })
}

module.exports = contentRoutes
