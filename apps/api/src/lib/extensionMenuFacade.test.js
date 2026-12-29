import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Menu, mongoose } from '@contexthub/common'
import { createExtensionMenuFacade } from './extensionMenuFacade'

const tenantId = 'a'.repeat(24)
const category = 'c'.repeat(24)
const VERSION = '2026-12-29T10:00:00.000Z'
const all = ['sites.design', 'menus:view', 'menus:update', 'menus:create']

describe('extension menu facade', () => {
  let menu
  let permissions
  let ended
  let restricted
  let menus
  let facade
  const at = { session: 'reference', tenantId, permission: 'sites.design' }

  beforeEach(() => {
    const [news, sub] = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()]
    menu = new Menu({
      name: 'Ana menü', slug: 'ana-menu', location: 'header', status: 'active', tenantId,
      items: [
        { _id: sub, title: 'Alt', type: 'custom', url: '/alt', parentId: news, order: 0 },
        { _id: news, title: 'Haberler', type: 'category', reference: { model: 'Category', id: category }, icon: 'news', isVisible: false, order: 0 },
      ],
    })
    menu.updatedAt = new Date(VERSION)
    permissions = all
    ended = false
    restricted = false
    menus = {
      getMenu: vi.fn(async (_tenant, id) => {
        if (id !== String(menu._id)) throw new Error('Menu not found')
        return menu
      }),
      replaceMenuItems: vi.fn(async (snapshot, items) => { snapshot.items = items; return snapshot }),
      createMenuWithFreeSlug: vi.fn(async (_tenant, data) => new Menu({ ...data, slug: 'yeni', tenantId })),
    }
    facade = createExtensionMenuFacade({ permissions: ['sites.design'] }, {
      resolver: { resolve: async () => (ended ? null : { user: { _id: 'user-1' }, memberships: [{ role: 'editor', permissions }] }) },
      menus, isRestricted: async () => restricted, findMenus: async () => [menu],
    })
  })

  const listed = async () => (await facade.list(at)).menus[0]
  const save = (items, more = {}) => facade.save({ ...at, menuId: String(menu._id), version: VERSION, items, ...more })

  it('lists nested items with what the person may do', async () => {
    permissions = ['sites.design', 'menus:view']
    expect(await facade.list(at)).toMatchObject({ canCreate: false, canUpdate: false })
    expect(await listed()).toMatchObject({
      name: 'Ana menü', version: VERSION,
      items: [{ title: 'Haberler', type: 'category', referenceId: category, visible: false, children: [{ title: 'Alt', url: '/alt', children: [] }] }],
    })
  })

  it('keeps what is not sent, orders the items and drops the missing ones', async () => {
    const [news] = (await listed()).items
    const saved = await save([
      { title: ' Yeni\n sayfa ', badge: 'Yeni', link: { type: 'custom', url: '/yeni', newTab: true } },
      { id: news.id, title: 'Duyurular' },
    ])
    expect(saved.items).toMatchObject([
      { title: 'Yeni sayfa', badge: 'Yeni', url: '/yeni', newTab: true }, { id: news.id, title: 'Duyurular', visible: false, children: [] },
    ])
    expect(menu.items).toHaveLength(2)
    expect(menu.items[1]).toMatchObject({ icon: 'news', order: 1 })
    expect(menus.replaceMenuItems).toHaveBeenCalledWith(menu, expect.any(Array), 'user-1')
    expect(menu.validateSync()).toBeUndefined()
  })

  it('changes a link and moves an item under another one', async () => {
    const [news] = (await listed()).items
    const [sub] = news.children
    const saved = await save([{ id: sub.id, title: 'Alt', children: [{ id: news.id, title: 'Haberler', link: { type: 'custom', url: '/haberler' } }] }])
    expect(saved.items).toMatchObject([{ id: sub.id, children: [{ id: news.id, type: 'custom', url: '/haberler', referenceId: null }] }])
  })

  it('refuses what a site must not show', async () => {
    const [news] = (await listed()).items
    const link = { type: 'custom', url: '/a' }
    const nested = (depth) => [{ title: 'A', link, ...(depth > 1 ? { children: nested(depth - 1) } : {}) }]
    for (const items of [
      'x', [null], [{ title: '', link }], [{ title: 'A' }], [{ id: 'f'.repeat(24), title: 'A' }], [{ id: news.id, title: 'A' }, { id: news.id, title: 'A' }],
      [{ title: 'A', link: { type: 'category', id: 'x' } }], [{ title: 'A', link: { type: 'form', id: category } }], [{ title: 'A', badge: 'a'.repeat(25), link }],
      ...['javascript:alert(1)', '//evil.example', 'data:text/html,a'].map((url) => [{ title: 'A', link: { type: 'custom', url } }]),
      nested(4), Array.from({ length: 201 }, () => ({ title: 'A', link })),
    ]) await expect(save(items), JSON.stringify(items).slice(0, 80)).rejects.toMatchObject({ code: 'EXTENSION_MENU_INVALID' })
    expect(menus.replaceMenuItems).not.toHaveBeenCalled()
    expect((await save(nested(3))).items).toHaveLength(1)
  })

  it('does not overwrite a newer version', async () => {
    await expect(save([], { version: '2026-12-29T09:00:00.000Z' })).rejects.toMatchObject({ code: 'EXTENSION_MENU_CHANGED' })
    for (const name of ['VersionError', 'DocumentNotFoundError']) {
      menus.replaceMenuItems.mockRejectedValueOnce(Object.assign(new Error('x'), { name }))
      await expect(save([])).rejects.toMatchObject({ code: 'EXTENSION_MENU_CHANGED' })
    }
  })

  it('copies a menu with everything its items carry, under new ids', async () => {
    const [news] = (await listed()).items
    await facade.create({ ...at, name: 'Yaz okulu menüsü', copyOf: String(menu._id), items: [{ id: news.id, title: 'Haberler' }] })
    const [, data] = menus.createMenuWithFreeSlug.mock.calls[0]
    expect(data).toMatchObject({ name: 'Yaz okulu menüsü', location: 'custom', status: 'active', items: [{ title: 'Haberler', icon: 'news', parentId: null }] })
    expect(String(data.items[0]._id)).not.toBe(news.id)
  })

  it('asks for the session, both permissions and a paid account', async () => {
    const create = () => facade.create({ ...at, name: 'A', items: [] })
    for (const [held, work] of [[['menus:view'], () => facade.list(at)], [['sites.design'], () => facade.list(at)], [['sites.design', 'menus:view'], () => save([])], [['sites.design', 'menus:update'], create]]) {
      permissions = held
      await expect(work()).rejects.toMatchObject({ code: 'EXTENSION_MENU_FORBIDDEN' })
    }
    permissions = all
    restricted = true
    await expect(save([])).rejects.toMatchObject({ code: 'EXTENSION_MENU_READ_ONLY' })
    await expect(create()).rejects.toMatchObject({ code: 'EXTENSION_MENU_READ_ONLY' })
    restricted = false
    await expect(save([], { menuId: 'b'.repeat(24) })).rejects.toMatchObject({ code: 'EXTENSION_MENU_NOT_FOUND' })
    await expect(facade.list({ ...at, permission: 'menus:view' })).rejects.toMatchObject({ code: 'EXTENSION_MENU_INVALID' })
    ended = true
    expect([await facade.list(at), await save([]), await create()]).toEqual([null, null, null])
  })
})
