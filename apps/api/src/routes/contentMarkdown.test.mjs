import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Fastify = require('fastify')
const auth = require('../middleware/auth')
const common = require('@contexthub/common')
const queue = require('../services/contentMarkdown/queue')
const documents = require('../services/contentMarkdown/document')
const contentService = require('../services/contentService')
const tenantId = '64b000000000000000000001'
const contentId = '64b000000000000000000002'
const settings = '/tenant-settings/content-markdown'
let app, build

beforeEach(async () => {
  vi.spyOn(auth, 'tenantContext').mockImplementation(async (request) => { request.tenantId = tenantId })
  vi.spyOn(auth, 'authenticate').mockImplementation(async (request) => { request.authType = request.headers['x-auth'] || 'jwt' })
  vi.spyOn(auth, 'requireEditor').mockImplementation(async (request, reply) => { if (request.headers['x-role'] === 'viewer') return reply.code(403).send({}) })
  vi.spyOn(auth, 'requirePermission').mockImplementation((permission) => async (request, reply) => {
    if (request.headers['x-role']) return reply.code(403).send({ permission })
  })
  vi.spyOn(common.ActivityLog, 'create').mockResolvedValue({})
  vi.spyOn(queue, 'getOverview').mockResolvedValue({ enabled: true })
  vi.spyOn(queue, 'getUrls').mockResolvedValue(new Map([[contentId, 'https://media.example/s/md/a.md']]))
  build = vi.spyOn(documents, 'buildDocument').mockResolvedValue({ markdown: '# Başlık\n', unknownTypes: [] })
  for (const route of ['./contentMarkdown', './contents']) delete require.cache[require.resolve(route)]
  app = Fastify()
  await app.register(require('./contents'))
  await app.register(require('./contentMarkdown'))
})
afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  for (const route of ['./contentMarkdown', './contents']) delete require.cache[require.resolve(route)]
})

describe('content Markdown endpoints', () => {
  it('lets only tenant managers change publishing, and logs real changes once', async () => {
    const enable = vi.spyOn(queue, 'enable').mockResolvedValue()
    const isEnabled = vi.spyOn(queue, 'isEnabled').mockResolvedValue(false)
    const put = (headers = {}) => app.inject({ method: 'PUT', url: settings, headers, payload: { enabled: true } })
    expect((await put({ 'x-role': 'editor' })).statusCode).toBe(403)
    expect((await app.inject({ url: settings, headers: { 'x-role': 'editor' } })).statusCode).toBe(403)
    expect(enable).not.toHaveBeenCalled()
    expect((await put()).statusCode).toBe(200)
    isEnabled.mockResolvedValue(true)
    await put()
    expect(enable).toHaveBeenCalledTimes(1)
    expect(common.ActivityLog.create).toHaveBeenCalledTimes(1)
  })

  it('queues missing files instead of creating them in the request', async () => {
    const request = vi.spyOn(queue, 'requestMissing').mockResolvedValue(true)
    expect((await app.inject({ method: 'POST', url: `${settings}/generate` })).statusCode).toBe(202)
    expect(build).not.toHaveBeenCalled()
    request.mockResolvedValue(false)
    expect((await app.inject({ method: 'POST', url: `${settings}/generate` })).statusCode).toBe(409)
  })

  it('returns the text to content readers by id or slug, within the tenant', async () => {
    const byId = await app.inject({ url: `/contents/${contentId}/markdown`, headers: { 'x-auth': 'api_token' } })
    expect(byId.headers['content-type']).toBe('text/markdown; charset=utf-8')
    expect(byId.body).toBe('# Başlık\n')
    expect(build).toHaveBeenLastCalledWith({ tenantId, contentId })
    vi.spyOn(contentService, 'getContentBySlug').mockResolvedValue({ _id: contentId })
    expect((await app.inject('/contents/slug/yazi/markdown?status=published')).statusCode).toBe(200)
    expect(contentService.getContentBySlug).toHaveBeenCalledWith({ tenantId, slug: 'yazi', status: 'published' })
  })

  it('explains missing contents and texts that cannot be converted', async () => {
    build.mockRejectedValueOnce(Object.assign(new Error('x'), { markdownCode: 'CONTENT_NOT_FOUND' }))
    expect((await app.inject(`/contents/${contentId}/markdown`)).statusCode).toBe(404)
    build.mockRejectedValueOnce(Object.assign(new Error('x'), { markdownCode: 'NO_LEXICAL' }))
    const response = await app.inject(`/contents/${contentId}/markdown`)
    expect([response.statusCode, response.json().code]).toEqual([422, 'NO_LEXICAL'])
  })

  it('announces the file address in content responses and survives a failed lookup', async () => {
    vi.spyOn(contentService, 'getContent').mockResolvedValue({ _id: contentId, title: 'Yazı' })
    expect((await app.inject(`/contents/${contentId}`)).json().content.markdownUrl).toBe('https://media.example/s/md/a.md')
    queue.getUrls.mockRejectedValue(new Error('down'))
    expect((await app.inject(`/contents/${contentId}`)).json().content).toEqual({ _id: contentId, title: 'Yazı' })
  })
})
