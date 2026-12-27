import { AxiosError } from 'axios'
import { beforeEach, describe, expect, it } from 'vitest'
import '../i18n.js'
import { apiClient, authAPI, checkSession, setActiveTenantId, setCsrfToken } from './api.js'
import { getSessionConflict, getSessionIdentity, setSessionIdentity } from './sessionGuard.js'

// A minimal API: one shared session, like the cookie that all tabs use.
let session
let requests
const sessionOf = (userId, tenantId, csrfToken) => ({
  user: { id: userId }, activeMembership: tenantId ? { tenantId } : null, csrfToken,
})

apiClient.defaults.adapter = async (config) => {
  const method = config.method.toLowerCase()
  const respond = (status, data) => {
    const response = { status, data, headers: {}, config }
    if (status < 400) return response
    throw new AxiosError('refused', 'ERR', config, {}, response)
  }
  if (!config.__sessionCheck) requests.push(`${method} ${config.url}`)
  if (!session) return respond(401, { error: 'Authentication required' })
  if (config.url === '/auth/session') return respond(200, session)
  if (method !== 'get' && config.headers['X-CSRF-Token'] !== session.csrfToken) {
    return respond(403, { error: 'InvalidCsrfToken', message: 'CSRF token is missing or invalid' })
  }
  if (config.url === '/auth/switch-tenant') {
    session = sessionOf(session.user.id, JSON.parse(config.data).tenantId, 'switched')
    return respond(200, session)
  }
  if (config.url === '/auth/logout') {
    session = null
    return respond(200, {})
  }
  if (config.headers['X-Tenant-ID'] !== session.activeMembership?.tenantId) {
    return respond(403, { error: 'SessionTenantMismatch' })
  }
  return respond(200, { savedTo: session.activeMembership.tenantId, body: config.data })
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 0) })

beforeEach(() => {
  setSessionIdentity(null)
  requests = []
  session = sessionOf('user-1', 'tenant-a', 'first')
  setCsrfToken('first')
  setActiveTenantId('tenant-a')
  setSessionIdentity({ userId: 'user-1', tenantId: 'tenant-a' })
})

describe('a tab whose session was changed by another tab', () => {
  it('never repeats a write for another tenant', async () => {
    session = sessionOf('user-1', 'tenant-b', 'second')
    await expect(apiClient.post('/contents', { title: 'A' })).rejects.toMatchObject({
      response: { data: { error: 'InvalidCsrfToken', message: expect.not.stringContaining('CSRF') } },
    })
    await expect(apiClient.post('/contents', { title: 'A' })).rejects.toThrow()
    expect(requests).toEqual(['post /contents', 'post /contents'])
    expect(getSessionConflict()).toMatchObject({ type: 'tenant' })
  })

  it('never repeats a write for another user on the same tenant', async () => {
    session = sessionOf('user-2', 'tenant-a', 'second')
    await expect(apiClient.post('/contents', {})).rejects.toThrow()
    expect(requests).toHaveLength(1)
    expect(getSessionConflict()).toMatchObject({ type: 'account' })
  })

  it('repeats a write once when the user and tenant are the same', async () => {
    session = sessionOf('user-1', 'tenant-a', 'second')
    const { data } = await apiClient.post('/contents', { title: 'A' })
    expect(data).toEqual({ savedTo: 'tenant-a', body: '{"title":"A"}' })
    expect(requests).toHaveLength(2)
    expect(getSessionConflict()).toBeNull()
  })

  it('does not take over the token of another tenant from a session refresh', async () => {
    session = sessionOf('user-1', 'tenant-b', 'second')
    await authAPI.session()
    expect(getSessionConflict()).toMatchObject({ type: 'tenant' })
    await expect(apiClient.post('/tenants', {})).rejects.toThrow()
    expect(requests).toEqual(['get /auth/session', 'post /tenants'])
  })

  it('holds reads until the person returns to the tenant', async () => {
    session = sessionOf('user-1', 'tenant-b', 'second')
    let result
    apiClient.get('/contents').then((response) => { result = response.data })
    await settle()
    expect(result).toBeUndefined()
    expect(getSessionConflict()).toMatchObject({ type: 'tenant' })

    await authAPI.switchTenant('tenant-a')
    setSessionIdentity({ userId: 'user-1', tenantId: 'tenant-a' })
    await settle()
    expect(result.savedTo).toBe('tenant-a')
    expect(getSessionConflict()).toBeNull()
  })

  it('rejects held reads when the tab moves on', async () => {
    session = null
    const read = expect(apiClient.get('/contents')).rejects.toThrow()
    await settle()
    setSessionIdentity(null)
    await read
  })

  it('keeps the page after a sign-out and continues after signing in again', async () => {
    session = null
    await expect(apiClient.post('/contents', {})).rejects.toThrow()
    expect(getSessionConflict()).toEqual({ type: 'ended', session: null })
    expect(getSessionIdentity()).not.toBeNull()

    session = sessionOf('user-1', 'tenant-a', 'third')
    await checkSession()
    expect(getSessionConflict()).toBeNull()
    await expect(apiClient.post('/contents', {})).resolves.toMatchObject({ status: 200 })
  })

  it('signs out the current session', async () => {
    session = sessionOf('user-1', 'tenant-b', 'second')
    await authAPI.logout()
    expect(session).toBeNull()
    expect(getSessionConflict()).toBeNull()
  })

  it('does not switch the tenant of another user', async () => {
    session = sessionOf('user-2', 'tenant-b', 'second')
    await expect(authAPI.switchTenant('tenant-a')).rejects.toThrow()
    expect(session.csrfToken).toBe('second')
    expect(getSessionConflict()).toMatchObject({ type: 'account' })
  })
})
