const { Types } = require('mongoose');
const { rbac, Menu } = require('@contexthub/common');
const tenantContext = require('@contexthub/common/src/tenantContext');
const { isBillingWriteRestricted } = require('../middleware/auth');
const menuService = require('../services/menuService');

const { MENUS_VIEW, MENUS_CREATE, MENUS_UPDATE } = rbac.PERMISSIONS;
const MAX_MENUS = 100;
const MAX_ITEMS = 200;
const MAX_DEPTH = 3;
const MAX_TITLE = 120;
const MAX_BADGE = 24;
const MAX_URL = 2048;
// A site shows these as links, so nothing that could run a script gets in.
const SAFE_URL = /^(?:\/(?!\/)|#|https?:\/\/|mailto:|tel:)[^\s<>"]*$/i;
const REFERENCES = { category: 'Category', content: 'Content', entry: 'CollectionEntry' };

class ExtensionMenuError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ExtensionMenuError';
    this.code = `EXTENSION_MENU_${code}`;
  }
}

const invalid = (message) => new ExtensionMenuError(message, 'INVALID');
const isId = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);

function text(value, name, max, { required = false } = {}) {
  if (value !== undefined && typeof value !== 'string') throw invalid(`${name} must be text`);
  const trimmed = (value ?? '').replace(/\s+/g, ' ').trim();
  if (trimmed.length > max || (required && !trimmed)) throw invalid(`${name} must hold ${required ? '1' : '0'} to ${max} characters`);
  return trimmed;
}

function readLink(link) {
  if (link === null || typeof link !== 'object') throw invalid('link is not valid');
  if (link.type === 'custom') {
    const url = text(link.url, 'link.url', MAX_URL);
    if (url && !SAFE_URL.test(url)) throw invalid('link.url is not valid');
    return { type: 'custom', url, reference: undefined, target: link.newTab === true ? '_blank' : '_self' };
  }
  if (!Object.hasOwn(REFERENCES, link.type) || !isId(link.id)) throw invalid('link is not valid');
  return {
    type: link.type, url: undefined, reference: { model: REFERENCES[link.type], id: link.id },
    target: link.newTab === true ? '_blank' : '_self',
  };
}

/**
 * Turns the nested items into the flat list a menu stores. An item with an `id` keeps
 * everything that is not given here, such as its icon.
 */
function flatten(tree, known, { copy = false } = {}) {
  const items = [];
  const used = new Set();
  const walk = (nodes, parentId, depth) => {
    if (!Array.isArray(nodes)) throw invalid('items must be a list');
    if (nodes.length && depth > MAX_DEPTH) throw invalid(`items can be nested ${MAX_DEPTH} levels deep`);
    nodes.forEach((node, order) => {
      if (node === null || typeof node !== 'object') throw invalid('items must hold objects');
      const before = node.id === undefined ? undefined : known.get(String(node.id));
      if (node.id !== undefined && (!before || used.has(node.id))) throw invalid('an item is not in this menu, or is there twice');
      if (before) used.add(node.id);
      if (!before && node.link === undefined) throw invalid('a new item needs a link');
      const _id = before && !copy ? before._id : new Types.ObjectId();
      items.push({
        ...before, _id, parentId, order,
        title: text(node.title, 'title', MAX_TITLE, { required: true }),
        ...(node.badge === undefined ? {} : { badge: text(node.badge, 'badge', MAX_BADGE) || undefined }),
        ...(node.link === undefined ? {} : readLink(node.link)),
      });
      if (items.length > MAX_ITEMS) throw invalid(`a menu holds up to ${MAX_ITEMS} items`);
      walk(node.children ?? [], _id, depth + 1);
    });
  };
  walk(tree, null, 1);
  return items;
}

const itemsOf = (menu) => new Map(menu.items.map((item) => {
  const fields = typeof item.toObject === 'function' ? item.toObject() : item;
  return [String(fields._id), fields];
}));

function present(menu) {
  const fields = [...itemsOf(menu).values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const childrenOf = (parent) => fields.filter(({ parentId }) => (parentId ? String(parentId) : null) === parent).map((item) => ({
    id: String(item._id),
    title: item.title,
    badge: item.badge || '',
    type: item.type,
    url: item.url || '',
    referenceId: item.reference?.id ? String(item.reference.id) : null,
    newTab: item.target === '_blank',
    visible: item.isVisible !== false,
    children: childrenOf(String(item._id)),
  }));
  return {
    id: String(menu._id), name: menu.name, slug: menu.slug, location: menu.location, status: menu.status,
    version: versionOf(menu), items: childrenOf(null),
  };
}

const versionOf = ({ updatedAt }) => (updatedAt ? new Date(updatedAt).toISOString() : '');

/**
 * Lets the server of a plugin edit menus for a person. Every call needs the session of
 * that person, a permission of the plugin and the menu permission the panel asks for.
 */
function createExtensionMenuFacade(manifest, {
  resolver,
  menus = menuService,
  isRestricted = isBillingWriteRestricted,
  findMenus = (tenantId) => Menu.find({ tenantId }).sort({ _id: 1 }).limit(MAX_MENUS),
}) {
  async function authorize({ session, tenantId, permission }) {
    if (!isId(tenantId)) throw invalid('tenantId is not valid');
    if (!manifest.permissions.includes(permission)) throw invalid('permission must be declared by the plugin');
    const resolved = await resolver.resolve(session, { tenantId });
    if (!resolved) return null;
    const [membership] = resolved.memberships;
    const holds = (name) => membership?.role === 'owner' || Boolean(membership?.permissions.includes(name));
    return { userId: resolved.user._id, holds };
  }

  function need({ holds }, ...permissions) {
    const missing = permissions.filter((permission) => !holds(permission));
    if (missing.length) throw new ExtensionMenuError(`required: ${missing.join(', ')}`, 'FORBIDDEN');
  }

  const inTenant = (tenantId, work) => tenantContext.run({ tenantId }, async () => await work());

  async function assertWritable(tenantId) {
    if (await isRestricted(tenantId)) throw new ExtensionMenuError('payment is overdue', 'READ_ONLY');
  }

  async function find(tenantId, menuId) {
    if (!isId(menuId)) throw invalid('menuId is not valid');
    try {
      return await menus.getMenu(tenantId, menuId);
    } catch (error) {
      if (error.message === 'Menu not found') throw new ExtensionMenuError('there is no such menu', 'NOT_FOUND');
      throw error;
    }
  }

  return Object.freeze({
    /** Menus with their items, oldest first. Null once the session has ended. */
    async list({ session, tenantId, permission }) {
      const person = await authorize({ session, tenantId, permission });
      if (!person) return null;
      need(person, permission, MENUS_VIEW);
      return inTenant(tenantId, async () => ({
        canCreate: person.holds(MENUS_CREATE),
        canUpdate: person.holds(MENUS_UPDATE),
        menus: (await findMenus(tenantId)).map(present),
      }));
    },

    /** Replaces the items of a menu. `version` is the one that was edited. */
    async save({ session, tenantId, permission, menuId, version, items }) {
      const person = await authorize({ session, tenantId, permission });
      if (!person) return null;
      need(person, permission, MENUS_UPDATE);
      return inTenant(tenantId, async () => {
        await assertWritable(tenantId);
        const menu = await find(tenantId, menuId);
        const changed = () => new ExtensionMenuError('the menu was changed meanwhile', 'CHANGED');
        if (versionOf(menu) !== version) throw changed();
        const next = flatten(items, itemsOf(menu));
        try {
          return present(await menus.replaceMenuItems(menu, next, person.userId));
        } catch (error) {
          if (error.name === 'VersionError' || error.name === 'DocumentNotFoundError') throw changed();
          throw error;
        }
      });
    },

    /** Creates an active menu. With `copyOf` the ids in `items` are those of that menu. */
    async create({ session, tenantId, permission, name, location = 'custom', items, copyOf }) {
      const person = await authorize({ session, tenantId, permission });
      if (!person) return null;
      need(person, permission, MENUS_CREATE);
      const title = text(name, 'name', MAX_TITLE, { required: true });
      if (!Menu.schema.path('location').enumValues.includes(location)) throw invalid('location is not valid');
      return inTenant(tenantId, async () => {
        await assertWritable(tenantId);
        const source = copyOf === undefined ? new Map() : itemsOf(await find(tenantId, copyOf));
        return present(await menus.createMenuWithFreeSlug(tenantId, {
          name: title, location, status: 'active', items: flatten(items, source, { copy: true }),
        }, person.userId));
      });
    },
  });
}

module.exports = { ExtensionMenuError, createExtensionMenuFacade };
