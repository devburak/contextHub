import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createExtensionApiTokenFacade } from './extensionApiTokenFacade'

const ownerRequest = { authType: 'jwt', userRole: 'owner', tenantId: 'tenant-1', user: { _id: 'user-1' } }
const input = { name: ' Assistant ', role: 'editor', scopes: ['read', 'write'], canPublish: false, expiresInDays: 90 }

describe('extension API token facade', () => {
  let create
  let sync
  let remove
  let facade

  beforeEach(() => {
    create = vi.fn(async () => ({ apiToken: { _id: 'token-1', expiresAt: new Date(0) }, token: 'ctx_value' }))
    sync = vi.fn(async () => {})
    remove = vi.fn(async () => {})
    facade = createExtensionApiTokenFacade({ create, sync, remove })
  })

  it('issues a token for the tenant and user of the session', async () => {
    await expect(facade.issue(ownerRequest, { ...input, tenantId: 'other', userId: 'other' }))
      .resolves.toEqual({ id: 'token-1', token: 'ctx_value', expiresAt: new Date(0) })
    expect(create).toHaveBeenCalledWith({
      ...input, name: 'Assistant', tenantId: 'tenant-1', userId: 'user-1', request: ownerRequest,
    })
  })

  it.each([
    ['an editor session', { ...ownerRequest, userRole: 'editor' }],
    ['an owner API token', { ...ownerRequest, authType: 'api_token' }],
    ['no session', undefined],
  ])('refuses %s', async (_label, request) => {
    await expect(facade.issue(request, input)).rejects.toMatchObject({ code: 'EXTENSION_API_TOKEN_OWNER_REQUIRED' })
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    { role: 'admin' }, { scopes: ['delete'] }, { scopes: [] }, { canPublish: undefined },
    { expiresInDays: 0 }, { expiresInDays: 366 }, { name: '' },
  ])('refuses %o', async (change) => {
    await expect(facade.issue(ownerRequest, { ...input, ...change })).rejects.toMatchObject({ code: 'EXTENSION_API_TOKEN_INVALID' })
    expect(create).not.toHaveBeenCalled()
  })

  it('leaves no token behind when it could not be made usable', async () => {
    sync.mockRejectedValue(new Error('unavailable'))
    await expect(facade.issue(ownerRequest, input)).rejects.toThrow('unavailable')
    expect(remove).toHaveBeenCalledWith('token-1', 'tenant-1')
  })
})
