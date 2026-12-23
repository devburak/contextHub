const { ActivityLog, rbac } = require('@contexthub/common')
const { tenantContext, authenticate, requireEditor, requirePermission } = require('../middleware/auth')
const queue = require('../services/contentMarkdown/queue')
const { buildDocument } = require('../services/contentMarkdown/document')
const contentService = require('../services/contentService')

const idParams = {
  type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' } },
}
const slugParams = { type: 'object', required: ['slug'], properties: { slug: { type: 'string', maxLength: 240 } } }

async function contentMarkdownRoutes(fastify) {
  fastify.addHook('preHandler', tenantContext)
  const settingsPath = '/tenant-settings/content-markdown'
  const manage = [authenticate, requirePermission(rbac.PERMISSIONS.TENANTS_MANAGE)]

  fastify.get(settingsPath, { preHandler: manage }, async (request) => queue.getOverview(request.tenantId))

  fastify.put(settingsPath, {
    preHandler: manage,
    schema: { body: { type: 'object', additionalProperties: false, required: ['enabled'], properties: { enabled: { type: 'boolean' } } } },
  }, async (request) => {
    const { enabled } = request.body
    if (enabled !== await queue.isEnabled(request.tenantId)) {
      await (enabled ? queue.enable(request.tenantId) : queue.disable(request.tenantId))
      await ActivityLog.create({
        user: request.user?._id,
        tenant: request.tenantId,
        action: enabled ? 'content.markdown.enable' : 'content.markdown.disable',
        description: enabled ? 'Public Markdown files turned on' : 'Public Markdown files turned off',
        metadata: { requestIp: request.ip },
      }).catch((error) => request.log.error({ err: error }, 'Markdown setting change could not be logged'))
    }
    return queue.getOverview(request.tenantId)
  })

  fastify.post(`${settingsPath}/generate`, { preHandler: manage }, async (request, reply) => {
    if (!await queue.requestMissing(request.tenantId)) {
      return reply.code(409).send({ error: 'MarkdownDisabled', message: 'Markdown files are turned off for this tenant' })
    }
    return reply.code(202).send(await queue.getOverview(request.tenantId))
  })

  fastify.get('/contents/:id/markdown/status', {
    preHandler: [authenticate], schema: { params: idParams },
  }, async (request, reply) => {
    const status = await queue.getContentStatus({ tenantId: request.tenantId, contentId: request.params.id })
    return status || reply.code(404).send({ error: 'ContentNotFound', message: 'Content not found' })
  })

  fastify.post('/contents/:id/markdown/retry', {
    preHandler: [authenticate, requireEditor], schema: { params: idParams },
  }, async (request, reply) => {
    const target = { tenantId: request.tenantId, contentId: request.params.id }
    await queue.enqueueContent(target)
    const status = await queue.getContentStatus(target)
    return status ? reply.code(202).send(status) : reply.code(404).send({ error: 'ContentNotFound', message: 'Content not found' })
  })

  // The text itself is available to whoever may read the content, whether or not
  // the tenant publishes files, so a front end can keep its own copies.
  async function sendDocument(request, reply, load) {
    try {
      const { markdown } = await buildDocument({ tenantId: request.tenantId, ...await load() })
      return reply.type('text/markdown; charset=utf-8').send(markdown)
    } catch (error) {
      if (error.markdownCode === 'CONTENT_NOT_FOUND' || error.message === 'Content not found') {
        return reply.code(404).send({ error: 'ContentNotFound', message: 'Content not found' })
      }
      if (error.markdownCode) {
        return reply.code(422).send({ error: 'MarkdownUnavailable', code: error.markdownCode, message: 'This content has no editor data to convert. Save it once in the panel.' })
      }
      request.log.error({ err: error }, 'Failed to build content Markdown')
      return reply.code(500).send({ error: 'MarkdownFailed', message: 'Markdown could not be created' })
    }
  }

  fastify.get('/contents/:id/markdown', {
    preHandler: [authenticate], schema: { params: idParams },
  }, (request, reply) => sendDocument(request, reply, async () => ({ contentId: request.params.id })))

  fastify.get('/contents/slug/:slug/markdown', {
    preHandler: [authenticate],
    schema: { params: slugParams, querystring: { type: 'object', properties: { status: { type: 'string' } } } },
  }, (request, reply) => sendDocument(request, reply, async () => {
    const content = await contentService.getContentBySlug({
      tenantId: request.tenantId, slug: request.params.slug, status: request.query.status,
    })
    return { contentId: content._id }
  }))
}

module.exports = contentMarkdownRoutes
