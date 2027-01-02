const { Menu, Content, CollectionEntry } = require('@contexthub/common/src/models');
const { emitDomainEvent } = require('../lib/domainEvents');
const { triggerWebhooksForTenant } = require('../lib/webhookTrigger');
const { containsText } = require('../lib/searchPattern');
const { slugify } = require('./categoryService');

const menuEventDeps = {
  emitDomainEvent,
  triggerWebhooksForTenant
};

function setMenuEventDeps(overrides = null) {
  menuEventDeps.emitDomainEvent = overrides?.emitDomainEvent || emitDomainEvent;
  menuEventDeps.triggerWebhooksForTenant = overrides?.triggerWebhooksForTenant || triggerWebhooksForTenant;
}

/**
 * Menu Service - WordPress benzeri menu yönetimi
 */

function buildMenuEventPayload(menuDoc) {
  if (!menuDoc) {
    return null;
  }

  const doc = typeof menuDoc.toObject === 'function'
    ? menuDoc.toObject({ depopulate: true })
    : menuDoc;

  return {
    menuId: doc._id ? doc._id.toString() : null,
    slug: doc.slug,
    name: doc.name,
    location: doc.location,
    status: doc.status,
    totalItems: doc.meta?.totalItems ?? null,
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : new Date().toISOString()
  };
}

async function emitMenuEvent({ tenantId, type, menu, userId }) {
  if (!tenantId || !type || !menu) {
    return;
  }

  const payload = buildMenuEventPayload(menu) || {};
  const normalizedUserId = userId ? userId.toString() : null;
  const metadata = {
    triggeredBy: normalizedUserId ? 'user' : 'system',
    source: 'admin-ui'
  };

  if (normalizedUserId) {
    metadata.userId = normalizedUserId;
  }

  try {
    const eventId = await menuEventDeps.emitDomainEvent(tenantId, type, payload, metadata);
    if (eventId) {
      menuEventDeps.triggerWebhooksForTenant(tenantId);
    }
  } catch (error) {
    console.error('[menuService] Failed to emit domain event', { tenantId, type, error });
  }
}

const MENU_FIELDS = ['name', 'slug', 'description', 'location', 'status', 'items'];
const MENU_ITEM_FIELDS = [
  'title', 'type', 'url', 'reference', 'target', 'cssClasses', 'icon',
  'iconSvg', 'iconKeepColors', 'badge', 'highlight', 'description', 'parentId', 'order', 'isVisible'
];

// Request bodies also carry server-owned fields (the panel sends the whole menu
// back). Writing them as they are would let a caller change e.g. `tenantId`.
function pickFields(source, fields) {
  const picked = {};
  for (const field of fields) {
    if (source && Object.hasOwn(source, field) && source[field] !== undefined) {
      picked[field] = source[field];
    }
  }
  return picked;
}

async function serializeMenuWithReferences(menu, tenantId) {
  if (!menu) return null;

  const result = menu.toObject();
  const idsFor = (type) => [...new Set(result.items
    .filter((item) => item.type === type && item.reference?.id)
    .map((item) => String(item.reference.id)))];
  const contentIds = idsFor('content');
  const entryIds = idsFor('entry');
  const [contents, entries] = await Promise.all([
    contentIds.length
      ? Content.find({ tenantId, status: 'published', _id: { $in: contentIds } }).select('slug').lean()
      : [],
    entryIds.length
      ? CollectionEntry.find({ tenantId, status: 'published', _id: { $in: entryIds } }).select('slug collectionKey').lean()
      : []
  ]);
  const targets = new Map([
    ['content', new Map(contents.map(({ _id, slug }) => [String(_id), { slug }]))],
    ['entry', new Map(entries.map(({ _id, slug, collectionKey }) => [String(_id), { slug, collectionKey }]))]
  ]);

  const resolveItem = (item) => {
    const resolved = targets.get(item.type)?.get(String(item.reference?.id));
    return resolved ? { ...item, reference: { ...item.reference, ...resolved } } : item;
  };
  const resolveTree = (nodes) => nodes.map((item) => ({
    ...resolveItem(item),
    children: resolveTree(item.children)
  }));

  return { ...result, items: result.items.map(resolveItem), tree: resolveTree(menu.getTree()) };
}

class MenuService {
  /**
   * Tüm menüleri listele
   */
  async listMenus(tenantId, filters = {}) {
    const query = { tenantId };
    
    if (filters.status) {
      query.status = filters.status;
    }
    
    if (filters.location) {
      query.location = filters.location;
    }
    
    if (filters.search) {
      const searchPattern = containsText(filters.search);
      query.$or = [
        { name: searchPattern },
        { slug: searchPattern }
      ];
    }
    
    const menus = await Menu.find(query)
      .sort({ createdAt: -1 })
      .select('-items'); // Don't include items in list view
    
    return menus;
  }
  
  /**
   * Menu detayını getir
   */
  async getMenu(tenantId, menuId) {
    const menu = await Menu.findOne({
      _id: menuId,
      tenantId
    });
    
    if (!menu) {
      throw new Error('Menu not found');
    }
    
    return menu;
  }
  
  /**
   * Menu'yu tree yapısıyla getir
   */
  async getMenuTree(tenantId, menuId) {
    const menu = await this.getMenu(tenantId, menuId);
    return (await serializeMenuWithReferences(menu, tenantId)).tree;
  }
  
  /**
   * Location'a göre menu getir (public endpoint için)
   */
  async getMenuByLocation(tenantId, location) {
    const menu = await Menu.getByLocation(tenantId, location);
    return serializeMenuWithReferences(menu, tenantId);
  }
  
  /**
   * Slug'a göre menu getir (public endpoint için)
   */
  async getMenuBySlug(tenantId, slug) {
    const menu = await Menu.findOne({
      tenantId,
      slug,
      status: 'active'
    });
    
    return serializeMenuWithReferences(menu, tenantId);
  }
  
  /**
   * Yeni menu oluştur
   */
  async createMenu(tenantId, menuData, userId) {
    // Slug unique olmalı
    const existing = await Menu.findOne({
      tenantId,
      slug: menuData.slug
    });
    
    if (existing) {
      throw new Error('Menu slug already exists');
    }
    
    const menu = new Menu({
      ...pickFields(menuData, MENU_FIELDS),
      tenantId,
      meta: {
        ...pickFields(menuData.meta, ['maxDepth']),
        lastModifiedBy: userId
      }
    });
    
    await menu.save();
    await emitMenuEvent({ tenantId, type: 'menu.created', menu, userId });
    return menu;
  }
  
  /**
   * Slug vermeden menü oluştur: adından türetilir, doluysa sayı eklenir
   */
  async createMenuWithFreeSlug(tenantId, menuData, userId) {
    const base = slugify(menuData.name) || 'menu';
    const taken = new Set((await Menu.find({ tenantId, slug: new RegExp(`^${base}(-\\d+)?$`) }).select('slug')).map(({ slug }) => slug));
    let slug = base;
    for (let number = 2; taken.has(slug); number++) slug = `${base}-${number}`;
    return this.createMenu(tenantId, { ...menuData, slug }, userId);
  }

  /**
   * Menu'yu güncelle
   */
  async updateMenu(tenantId, menuId, updates, userId) {
    const menu = await this.getMenu(tenantId, menuId);
    
    // Slug değiştiriliyorsa unique kontrolü yap
    if (updates.slug && updates.slug !== menu.slug) {
      const existing = await Menu.findOne({
        tenantId,
        slug: updates.slug,
        _id: { $ne: menuId }
      });
      
      if (existing) {
        throw new Error('Menu slug already exists');
      }
    }
    
    // Update fields
    Object.assign(menu, pickFields(updates, MENU_FIELDS));
    Object.assign(menu.meta, pickFields(updates.meta, ['maxDepth']));
    menu.meta.lastModifiedBy = userId;
    
    await menu.save();
    await emitMenuEvent({ tenantId, type: 'menu.updated', menu, userId });
    return menu;
  }
  
  /** Save the same menu snapshot whose version the editor checked. */
  async replaceMenuItems(menu, items, userId) {
    const { tenantId, updatedAt } = menu;
    menu.$where = { tenantId, updatedAt: updatedAt ?? null };
    menu.items = items;
    menu.meta.lastModifiedBy = userId;
    // Even two requests in the same millisecond must have different versions.
    menu.updatedAt = new Date(Math.max(Date.now(), (updatedAt?.getTime() ?? 0) + 1));
    await menu.save({ timestamps: { updatedAt: false } });
    await emitMenuEvent({ tenantId: String(tenantId), type: 'menu.updated', menu, userId });
    return menu;
  }

  /**
   * Menu'yu sil
   */
  async deleteMenu(tenantId, menuId, userId) {
    const menu = await this.getMenu(tenantId, menuId);
    await menu.deleteOne();
    await emitMenuEvent({ tenantId, type: 'menu.deleted', menu, userId });
    return { success: true };
  }
  
  /**
   * Menu'yu kopyala
   */
  async duplicateMenu(tenantId, menuId, newName, userId) {
    const original = await this.getMenu(tenantId, menuId);
    
    // Generate unique slug
    let slug = newName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    let counter = 1;
    while (await Menu.findOne({ tenantId, slug })) {
      slug = `${newName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${counter}`;
      counter++;
    }
    
    const duplicated = new Menu({
      ...original.toObject(),
      _id: undefined,
      name: newName,
      slug,
      status: 'draft',
      createdAt: undefined,
      updatedAt: undefined,
      meta: {
        ...original.meta,
        lastModifiedBy: userId
      }
    });
    
    await duplicated.save();
    await emitMenuEvent({ tenantId, type: 'menu.created', menu: duplicated, userId });
    return duplicated;
  }
  
  // ==================== MENU ITEMS ====================
  
  /**
   * Menu item ekle
   */
  async addMenuItem(tenantId, menuId, itemData, userId) {
    const menu = await this.getMenu(tenantId, menuId);
    
    // Validate parentId if exists
    if (itemData.parentId) {
      const parent = menu.getItem(itemData.parentId);
      if (!parent) {
        throw new Error('Parent menu item not found');
      }
    }
    
    await menu.addItem(pickFields(itemData, MENU_ITEM_FIELDS));
    await emitMenuEvent({ tenantId, type: 'menu.updated', menu, userId });
    return menu;
  }
  
  /**
   * Menu item güncelle
   */
  async updateMenuItem(tenantId, menuId, itemId, updates, userId) {
    const menu = await this.getMenu(tenantId, menuId);
    await menu.updateItem(itemId, pickFields(updates, MENU_ITEM_FIELDS));
    await emitMenuEvent({ tenantId, type: 'menu.updated', menu, userId });
    return menu;
  }
  
  /**
   * Menu item sil
   */
  async deleteMenuItem(tenantId, menuId, itemId, userId) {
    const menu = await this.getMenu(tenantId, menuId);
    await menu.deleteItem(itemId);
    await emitMenuEvent({ tenantId, type: 'menu.updated', menu, userId });
    return menu;
  }
  
  /**
   * Menu items'ı yeniden sırala
   */
  async reorderMenuItems(tenantId, menuId, itemOrders, userId) {
    const menu = await this.getMenu(tenantId, menuId);
    
    // Validate all item IDs exist
    const invalidIds = itemOrders.filter(({ id }) => !menu.getItem(id));
    if (invalidIds.length > 0) {
      throw new Error('Some menu items not found');
    }
    
    await menu.reorderItems(itemOrders);
    await emitMenuEvent({ tenantId, type: 'menu.updated', menu, userId });
    return menu;
  }
  
  /**
   * Menu item'ı taşı (parent değiştir)
   */
  async moveMenuItem(tenantId, menuId, itemId, newParentId, newOrder, userId) {
    const menu = await this.getMenu(tenantId, menuId);
    
    const item = menu.getItem(itemId);
    if (!item) {
      throw new Error('Menu item not found');
    }
    
    // Validate new parent if exists
    if (newParentId) {
      const parent = menu.getItem(newParentId);
      if (!parent) {
        throw new Error('Parent menu item not found');
      }
      
      // Check if parent is not a child of the item being moved
      const isChildOfItem = (parentId, childId) => {
        const parent = menu.getItem(parentId);
        if (!parent) return false;
        if (parent._id.toString() === childId.toString()) return true;
        if (parent.parentId) {
          return isChildOfItem(parent.parentId, childId);
        }
        return false;
      };
      
      if (isChildOfItem(newParentId, itemId)) {
        throw new Error('Cannot move item to its own child');
      }
    }
    
    // Update item
    item.parentId = newParentId || null;
    item.order = newOrder || 0;
    
    await menu.save();
    await emitMenuEvent({ tenantId, type: 'menu.updated', menu, userId });
    return menu;
  }
  
  /**
   * Menu statistics
   */
  async getMenuStats(tenantId) {
    const menus = await Menu.find({ tenantId });
    
    return {
      total: menus.length,
      byStatus: {
        active: menus.filter(m => m.status === 'active').length,
        draft: menus.filter(m => m.status === 'draft').length,
        archived: menus.filter(m => m.status === 'archived').length
      },
      byLocation: {
        header: menus.filter(m => m.location === 'header').length,
        footer: menus.filter(m => m.location === 'footer').length,
        sidebar: menus.filter(m => m.location === 'sidebar').length,
        mobile: menus.filter(m => m.location === 'mobile').length,
        custom: menus.filter(m => m.location === 'custom').length
      },
      totalItems: menus.reduce((sum, m) => sum + m.meta.totalItems, 0)
    };
  }
}

module.exports = new MenuService();
module.exports.__setMenuEventDeps = setMenuEventDeps;
