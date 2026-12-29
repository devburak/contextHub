const { ActivityLog, rbac } = require('@contexthub/common')
const { tenantContext, authenticate, requireEditor, requirePermission } = require('../middleware/auth')
const textFiles = require('../services/tenantTextFiles')

const params = { type: 'object', required: ['name'], properties: { name: { type: 'string', enum: textFiles.NAMES } } }
const ERRORS = {
  VERSION_REQUIRED: [400, 'Send the version you edited'],
  VERSION_CONFLICT: [409, 'The text has changed since that version. Read it again before writing.'],
  EDITED_IN_PANEL: [409, 'The text was edited in the panel. Send its current version to replace it.'],
  TOO_LARGE: [413, 'The text is larger than 1 MB'],
}

async function tenantTextFileRoutes(fastify) {
  fastify.addHook('preHandler', tenantContext)

  const log = (request, action, description, name) => ActivityLog.create({
    user: request.user?._id, tenant: request.tenantId, action, description, metadata: { name, requestIp: request.ip },
  }).catch((error) => request.log.error({ err: error }, 'Text file change could not be logged'))

  fastify.get('/text-files', { preHandler: [authenticate] }, async (request) => ({ files: await textFiles.list(request.tenantId) }))

  fastify.get('/text-files/:name', {
    preHandler: [authenticate], schema: { params },
  }, async (request) => ({ file: await textFiles.get({ tenantId: request.tenantId, name: request.params.name }) }))

  fastify.put('/text-files/:name', {
    preHandler: [authenticate, requireEditor],
    schema: {
      params,
      body: {
        type: 'object', additionalProperties: false, required: ['content'],
        properties: { content: { type: 'string' }, version: { type: 'integer', minimum: 0 } },
      },
    },
  }, async (request, reply) => {
    const { name } = request.params
    const source = request.authType === 'api_token' ? 'api' : 'panel'
    try {
      const file = await textFiles.save({
        tenantId: request.tenantId, name, ...request.body, source, userId: source === 'panel' ? request.user?._id : null,
      })
      if (source === 'panel') await log(request, 'text_file.update', `${name} edited`, name)
      return { file }
    } catch (error) {
      if (!ERRORS[error.textFileCode]) throw error
      const [status, message] = ERRORS[error.textFileCode]
      return reply.code(status).send({ error: 'TextFileNotSaved', code: error.textFileCode, message, version: error.version })
    }
  })

  // Making a text public is a tenant setting, so an editor's token cannot do it.
  fastify.put('/text-files/:name/published', {
    preHandler: [authenticate, requirePermission(rbac.PERMISSIONS.TENANTS_MANAGE)],
    schema: { params, body: { type: 'object', additionalProperties: false, required: ['published'], properties: { published: { type: 'boolean' } } } },
  }, async (request) => {
    const { name } = request.params
    const { published } = request.body
    const before = await textFiles.get({ tenantId: request.tenantId, name })
    const file = await textFiles.setPublished({ tenantId: request.tenantId, name, published })
    if (before.published !== published) {
      await log(request, published ? 'text_file.publish' : 'text_file.unpublish', `${name} ${published ? 'made public' : 'withdrawn'}`, name)
    }
    return { file }
  })
}

module.exports = tenantTextFileRoutes
