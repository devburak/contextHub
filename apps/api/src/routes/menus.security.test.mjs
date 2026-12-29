import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Fastify = require('fastify')
const auth = require('../middleware/auth')
const { Menu } = require('@contexthub/common/src/models')
const { rbac } = require('@contexthub/common')
const menuService = require('../services/menuService')

const TENANT = '64b000000000000000000001'
const OTHER = '64b000000000000000000009'
const MENU = '64b000000000000000000002'
const ITEM = '64b000000000000000000003'
let app, menu, role, saved, apiToken

beforeEach(async () => {
  role = 'editor'
  apiToken = undefined
  saved = []
  vi.spyOn(auth, 'tenantContext').mockImplementation(async (request) => { request.tenantId = TENANT })
  vi.spyOn(auth, 'authenticate').mockImplementation(async (request) => {
    request.user = { id: '64b000000000000000000005' }
    request.userRole = role
    request.apiToken = apiToken
    request.userPermissions = rbac.DEFAULT_ROLES.find((item) => item.key === role).permissions
  })
  menuService.__setMenuEventDeps({ emitDomainEvent: async () => null, triggerWebhooksForTenant: () => {} })
  menu = new Menu({ _id: MENU, tenantId: TENANT, name: 'Main', slug: 'main', items: [{ _id: ITEM, title: 'Home' }] })
  vi.spyOn(Menu, 'findOne').mockImplementation(async (query) => (query._id === MENU && query.tenantId === TENANT ? menu : null))
  vi.spyOn(Menu.prototype, 'save').mockImplementation(async function save() { await this.validate(); saved.push(this); return this })
  vi.spyOn(Menu.prototype, 'deleteOne').mockResolvedValue({})
  delete require.cache[require.resolve('./menus')]
  app = Fastify()
  await app.register(require('./menus'))
})
afterEach(async () => {
  await app.close()
  menuService.__setMenuEventDeps()
  vi.restoreAllMocks()
  delete require.cache[require.resolve('./menus')]
})

const foreign = { _id: OTHER, tenantId: OTHER, createdAt: '2001-01-01T00:00:00.000Z', __v: 99 }

describe('menu writes', () => {
  it('keeps a menu in its tenant while saving what the panel edits', async () => {
    const response = await app.inject({
      method: 'PUT', url: `/menus/${MENU}`,
      payload: {
        ...menu.toJSON(), ...foreign, success: true, name: 'Yeni', slug: 'yeni', location: 'footer', status: 'active',
        items: [{ _id: ITEM, title: 'Ana sayfa' }], meta: { maxDepth: 5, lastModifiedBy: OTHER },
      },
    })
    expect(response.statusCode).toBe(200)
    expect(String(menu.tenantId)).toBe(TENANT)
    expect(String(menu._id)).toBe(MENU)
    expect(menu).toMatchObject({ name: 'Yeni', slug: 'yeni', location: 'footer', status: 'active' })
    expect([String(menu.items[0]._id), menu.items[0].title]).toEqual([ITEM, 'Ana sayfa'])
    expect(menu.meta.maxDepth).toBe(5)
    expect(String(menu.meta.lastModifiedBy)).toBe('64b000000000000000000005')
  })

  it('creates a menu in the active tenant with its own id', async () => {
    const response = await app.inject({ method: 'POST', url: '/menus', payload: { ...foreign, name: 'Alt', slug: 'alt', items: [], meta: { maxDepth: 2 } } })
    expect(response.statusCode).toBe(201)
    expect(String(saved[0].tenantId)).toBe(TENANT)
    expect(String(saved[0]._id)).not.toBe(OTHER)
    expect(saved[0].meta.maxDepth).toBe(2)
  })

  it('updates item fields but not the item id', async () => {
    const response = await app.inject({ method: 'PUT', url: `/menus/${MENU}/items/${ITEM}`, payload: { _id: OTHER, title: 'Haber', url: '/haber' } })
    expect(response.statusCode).toBe(200)
    expect([String(menu.items[0]._id), menu.items[0].title, menu.items[0].url]).toEqual([ITEM, 'Haber', '/haber'])
  })

  const writes = [
    ['POST', '/menus', { name: 'A', slug: 'a' }],
    ['PUT', `/menus/${MENU}`, { name: 'A' }],
    ['DELETE', `/menus/${MENU}`],
    ['POST', `/menus/${MENU}/duplicate`, { name: 'A' }],
    ['POST', `/menus/${MENU}/items`, { title: 'A' }],
    ['PUT', `/menus/${MENU}/items/${ITEM}`, { title: 'A' }],
    ['DELETE', `/menus/${MENU}/items/${ITEM}`],
    ['POST', `/menus/${MENU}/reorder`, { items: [{ id: ITEM, order: 1 }] }],
    ['POST', `/menus/${MENU}/items/${ITEM}/move`, { parentId: null, order: 0 }],
  ]
  it.each(writes)('%s %s needs a menu permission', async (method, url, payload) => {
    for (role of ['viewer', 'author']) expect((await app.inject({ method, url, payload })).statusCode).toBe(403)
    expect(saved).toHaveLength(0)
    expect(Menu.prototype.deleteOne).not.toHaveBeenCalled()
    role = 'editor'
    expect((await app.inject({ method, url, payload })).statusCode).toBeLessThan(300)
  })
})

describe('menu discovery', () => {
  it('allows the published-read use and restricts managed site tokens to active menus', async () => {
    apiToken = { uses: ['published:read'] }
    const list = vi.spyOn(menuService, 'listMenus').mockResolvedValue([{ slug: 'main', status: 'active' }])

    const response = await app.inject({ url: '/menus?status=draft' })

    expect(response.statusCode).toBe(200)
    expect(response.json().menus).toEqual([{ slug: 'main', status: 'active' }])
    expect(list).toHaveBeenCalledWith(TENANT, expect.objectContaining({ status: 'active' }))
  })
})
