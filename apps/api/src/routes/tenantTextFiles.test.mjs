import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Fastify = require('fastify')
const auth = require('../middleware/auth')
const { ActivityLog, rbac } = require('@contexthub/common')
const textFiles = require('../services/tenantTextFiles')
const tenantId = '64b000000000000000000001'
const file = { name: 'llms.txt', content: 'a', version: 2, published: false }
let app, role, authType

beforeEach(async () => {
  role = 'admin'
  authType = 'jwt'
  vi.spyOn(auth, 'tenantContext').mockImplementation(async (request) => { request.tenantId = tenantId })
  vi.spyOn(auth, 'authenticate').mockImplementation(async (request) => {
    Object.assign(request, {
      authType, user: { _id: 'u1' }, userRole: role,
      userPermissions: rbac.DEFAULT_ROLES.find((item) => item.key === role).permissions,
    })
  })
  vi.spyOn(ActivityLog, 'create').mockResolvedValue({})
  vi.spyOn(textFiles, 'get').mockResolvedValue(file)
  vi.spyOn(textFiles, 'save').mockResolvedValue(file)
  vi.spyOn(textFiles, 'setPublished').mockResolvedValue({ ...file, published: true })
  delete require.cache[require.resolve('./tenantTextFiles')]
  app = Fastify()
  await app.register(require('./tenantTextFiles'))
})
afterEach(async () => { await app.close(); vi.restoreAllMocks(); delete require.cache[require.resolve('./tenantTextFiles')] })

const put = (payload, url = '/text-files/llms.txt') => app.inject({ method: 'PUT', url, payload })

describe('text file endpoints', () => {
  it('writes as the panel or as the front end, in the active tenant', async () => {
    expect((await put({ content: 'b', version: 1 })).json()).toEqual({ file })
    expect(textFiles.save).toHaveBeenLastCalledWith({ tenantId, name: 'llms.txt', content: 'b', version: 1, source: 'panel', userId: 'u1' })
    authType = 'api_token'
    role = 'editor'
    await put({ content: 'c' })
    expect(textFiles.save).toHaveBeenLastCalledWith({ tenantId, name: 'llms.txt', content: 'c', source: 'api', userId: null })
    expect(ActivityLog.create).toHaveBeenCalledTimes(1)
  })

  it('separates writing from making public', async () => {
    role = 'viewer'
    expect((await put({ content: 'b' })).statusCode).toBe(403)
    role = 'editor'
    expect((await put({ published: true }, '/text-files/llms.txt/published')).statusCode).toBe(403)
    expect(textFiles.setPublished).not.toHaveBeenCalled()
    role = 'admin'
    expect((await put({ published: true }, '/text-files/llms.txt/published')).json().file.published).toBe(true)
  })

  it('accepts only known names and explains conflicts', async () => {
    expect((await put({ content: 'x' }, '/text-files/robots.txt')).statusCode).toBe(400)
    textFiles.save.mockRejectedValue(Object.assign(new Error('x'), { textFileCode: 'EDITED_IN_PANEL', version: 7 }))
    const response = await put({ content: 'x' })
    expect([response.statusCode, response.json().code, response.json().version]).toEqual([409, 'EDITED_IN_PANEL', 7])
  })
})
