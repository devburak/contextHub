import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = {
  emitDomainEvent: vi.fn(),
  triggerWebhooksForTenant: vi.fn(),
};

let Menu, Content, CollectionEntry, mongoose;
let menuService;
let setMenuEventDeps;

beforeAll(async () => {
  ({ Menu, Content, CollectionEntry, mongoose } = (await import('@contexthub/common')).default);
  menuService = (await import('./menuService')).default;
  setMenuEventDeps = menuService.__setMenuEventDeps;
});

afterAll(() => {
  setMenuEventDeps();
});

function createMenuDoc() {
  const item = { _id: 'item-1', parentId: null, order: 0 };
  return {
    _id: 'menu-1',
    slug: 'main-menu',
    name: 'Main menu',
    location: 'header',
    status: 'active',
    meta: { totalItems: 1 },
    updatedAt: new Date('2026-07-27T10:00:00.000Z'),
    addItem: vi.fn().mockResolvedValue(undefined),
    updateItem: vi.fn().mockResolvedValue(undefined),
    deleteItem: vi.fn().mockResolvedValue(undefined),
    reorderItems: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue(undefined),
    getItem: vi.fn(() => item),
    toObject: vi.fn(function toObject() {
      return {
        _id: this._id,
        slug: this.slug,
        name: this.name,
        location: this.location,
        status: this.status,
        meta: this.meta,
        updatedAt: this.updatedAt,
      };
    }),
  };
}

describe('menuService webhook producers', () => {
  let menu;

  beforeEach(() => {
    vi.restoreAllMocks();
    mocks.emitDomainEvent.mockReset().mockResolvedValue('event-id');
    mocks.triggerWebhooksForTenant.mockReset();
    setMenuEventDeps(mocks);
    menu = createMenuDoc();
    vi.spyOn(Menu, 'findOne').mockResolvedValue(menu);
  });

  it.each([
    ['add item', () => menuService.addMenuItem('tenant-1', 'menu-1', { title: 'News' }, 'user-1')],
    ['update item', () => menuService.updateMenuItem('tenant-1', 'menu-1', 'item-1', { title: 'Updates' }, 'user-1')],
    ['delete item', () => menuService.deleteMenuItem('tenant-1', 'menu-1', 'item-1', 'user-1')],
    ['reorder items', () => menuService.reorderMenuItems('tenant-1', 'menu-1', [{ id: 'item-1', order: 1 }], 'user-1')],
    ['move item', () => menuService.moveMenuItem('tenant-1', 'menu-1', 'item-1', null, 2, 'user-1')],
  ])('emits menu.updated and schedules delivery after %s', async (_label, mutate) => {
    await mutate();

    expect(mocks.emitDomainEvent).toHaveBeenCalledTimes(1);
    expect(mocks.emitDomainEvent).toHaveBeenCalledWith(
      'tenant-1',
      'menu.updated',
      expect.objectContaining({
        menuId: 'menu-1',
        slug: 'main-menu',
        location: 'header',
      }),
      {
        triggeredBy: 'user',
        source: 'admin-ui',
        userId: 'user-1',
      }
    );
    expect(mocks.triggerWebhooksForTenant).toHaveBeenCalledWith('tenant-1');
  });
});

describe('public menu references', () => {
  it('loads published targets in batches and expands flat and nested items', async () => {
    const contentId = new mongoose.Types.ObjectId();
    const entryId = new mongoose.Types.ObjectId();
    const unavailable = new mongoose.Types.ObjectId();
    const menu = new Menu({ tenantId: new mongoose.Types.ObjectId(), name: 'Links', slug: 'links', status: 'active' });
    const post = menu.items.create({ title: 'Article', type: 'content', reference: { model: 'Content', id: contentId } });
    menu.items.push(
      post,
      { title: 'Record', type: 'entry', parentId: post._id, reference: { model: 'CollectionEntry', id: entryId } },
      { title: 'Draft', type: 'content', reference: { model: 'Content', id: unavailable } }
    );
    const find = (rows) => ({ select: () => ({ lean: async () => rows }) });
    const menuFind = vi.spyOn(Menu, 'findOne').mockResolvedValue(menu);
    const contentFind = vi.spyOn(Content, 'find').mockReturnValue(find([{ _id: contentId, slug: 'article' }]));
    const entryFind = vi.spyOn(CollectionEntry, 'find').mockReturnValue(find([{ _id: entryId, collectionKey: 'rooms', slug: 'one' }]));

    try {
      const tenantId = String(menu.tenantId);
      const result = await menuService.getMenuBySlug(tenantId, 'links');
      expect(menuFind).toHaveBeenCalledWith({ tenantId, slug: 'links', status: 'active' });
      expect(contentFind).toHaveBeenCalledExactlyOnceWith({
        tenantId, status: 'published', _id: { $in: [String(contentId), String(unavailable)] }
      });
      expect(entryFind).toHaveBeenCalledExactlyOnceWith({
        tenantId, status: 'published', _id: { $in: [String(entryId)] }
      });
      expect(result.items[0].reference).toMatchObject({ slug: 'article' });
      expect(result.tree[0].children[0]).toMatchObject({
        type: 'entry', reference: { collectionKey: 'rooms', slug: 'one' }
      });
      expect(result.items[2].reference).not.toHaveProperty('slug');
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('createMenuWithFreeSlug', () => {
  it('derives the slug from the name and skips the taken ones', async () => {
    vi.restoreAllMocks();
    const create = vi.spyOn(menuService, 'createMenu').mockResolvedValue({});
    const find = vi.spyOn(Menu, 'find').mockReturnValue({ select: async () => [{ slug: 'ust-menu' }, { slug: 'ust-menu-2' }] });
    await menuService.createMenuWithFreeSlug('tenant-1', { name: 'Üst Menü' }, 'user-1');
    expect(create).toHaveBeenCalledWith('tenant-1', { name: 'Üst Menü', slug: 'ust-menu-3' }, 'user-1');
    find.mockReturnValue({ select: async () => [] });
    await menuService.createMenuWithFreeSlug('tenant-1', { name: '★' }, 'user-1');
    expect(create).toHaveBeenLastCalledWith('tenant-1', { name: '★', slug: 'menu' }, 'user-1');
  });
});
