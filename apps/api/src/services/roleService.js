const { Role, Membership, rbac } = require('@contexthub/common');

const { DEFAULT_ROLES, ROLE_KEYS, getRoleLevel } = rbac;
const { PERMISSIONS } = rbac;
const { assertCanGrant } = require('../lib/permissionGrants');

class RoleService {
  constructor() {
    this.validPermissions = new Set(Object.values(PERMISSIONS));
    this.extensionPermissions = new Map();
    this.extensionPermissionGroups = [];
    this.extensionRoles = [];
    // System role key -> permissions that plugins add to it.
    this.extensionGrants = new Map();
  }

  registerExtensionPermissions(pluginName, permissions = []) {
    const name = String(pluginName || '').trim();
    if (!name) {
      throw new Error('Plugin name is required to register extension permissions');
    }

    const normalized = Array.from(new Set(
      permissions.map((permission) => String(permission || '').trim()).filter(Boolean)
    ));
    const existing = this.extensionPermissions.get(name);
    if (existing) {
      const unchanged = existing.length === normalized.length
        && existing.every((permission) => normalized.includes(permission));
      if (!unchanged) {
        throw new Error(`Extension permission registration changed during runtime: ${name}`);
      }
      return existing;
    }

    for (const permission of normalized) {
      if (this.validPermissions.has(permission)) {
        throw new Error(`Extension permission collision with core: ${permission} (${name})`);
      }
      const owner = Array.from(this.extensionPermissions.entries())
        .find(([, values]) => values.includes(permission))?.[0];
      if (owner) {
        throw new Error(`Extension permission collision: ${permission} (${owner}/${name})`);
      }
    }
    for (const permission of normalized) this.validPermissions.add(permission);
    const frozen = Object.freeze(normalized);
    this.extensionPermissions.set(name, frozen);
    return frozen;
  }

  listExtensionPermissions() {
    return Object.freeze(Array.from(this.extensionPermissions.entries()).map(
      ([plugin, permissions]) => Object.freeze({ plugin, permissions })
    ));
  }

  /** Roles that a plugin adds, and what it adds to the system roles. Its permissions must be registered first. */
  registerExtensionRoles({ name, permissionGroup, roles, rolePermissions }) {
    if (permissionGroup) this.extensionPermissionGroups.push({ plugin: name, ...permissionGroup });
    for (const role of roles) {
      if (this.systemRoleDefinitions().some(({ key }) => key === role.key)) {
        throw new Error(`Extension role collision: ${role.key} (${name})`);
      }
      const base = DEFAULT_ROLES.find(({ key }) => key === role.baseRole);
      this.extensionRoles.push({
        key: role.key,
        name: role.name,
        description: role.description,
        level: base.level,
        permissions: [...base.permissions, ...role.permissions],
      });
    }
    for (const [key, permissions] of Object.entries(rolePermissions)) {
      this.extensionGrants.set(key, [...(this.extensionGrants.get(key) || []), ...permissions]);
    }
  }

  listExtensionPermissionGroups() {
    return this.extensionPermissionGroups;
  }

  systemRoleDefinitions() {
    return [...DEFAULT_ROLES, ...this.extensionRoles];
  }

  /** Permissions of a role, with those that plugins add to a system role. */
  permissionsOf(role) {
    const own = Array.isArray(role?.permissions) ? role.permissions : [];
    if (!role || role.tenantId) return own;
    return Array.from(new Set([...own, ...(this.extensionGrants.get(role.key) || [])]));
  }

  permissionsOfMembership(membership, role) {
    return Array.from(new Set([...membership.getEffectivePermissions(role), ...this.permissionsOf(role)]));
  }

  normalizeKey(input) {
    if (!input) return '';
    return String(input)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-{2,}/g, '-');
  }

  async ensureSystemRoles() {
    if (!Role?.db || Role.db.readyState !== 1) {
      return;
    }

    for (const roleDef of this.systemRoleDefinitions()) {
      try {
        await Role.findOneAndUpdate(
          { tenantId: null, key: roleDef.key },
          {
            ...roleDef,
            tenantId: null,
            isSystem: true,
            isDefault: true
          },
          { upsert: true, new: true, setDefaultsOnInsert: true }
        );
      } catch (error) {
        if (error?.code === 11000) {
          await Role.updateOne(
            { tenantId: null, key: roleDef.key },
            {
              ...roleDef,
              tenantId: null,
              isSystem: true,
              isDefault: true
            }
          );
          continue;
        }
        throw error;
      }
    }
  }

  async getSystemRoles() {
    return Role.find({ tenantId: null }).sort({ level: -1, key: 1 });
  }

  async listRoles(tenantId) {
    await this.ensureSystemRoles();
    const [systemRoles, tenantRoles] = await Promise.all([
      this.getSystemRoles(),
      tenantId ? Role.find({ tenantId }).sort({ level: -1, key: 1 }) : []
    ]);

    const combined = [...systemRoles, ...tenantRoles];
    return combined.map((role) => this.formatRole(role));
  }

  async resolveRole({ tenantId, roleId, roleKey }) {
    if (!roleId && !roleKey) {
      return null;
    }

    if (roleId) {
      const role = await Role.findById(roleId);
      if (role) {
        return role;
      }
    }

    if (!roleKey) {
      return null;
    }

    const normalizedKey = this.normalizeKey(roleKey);

    if (tenantId) {
      const tenantRole = await Role.findOne({ tenantId, key: normalizedKey });
      if (tenantRole) {
        return tenantRole;
      }
    }

    // Fallback to system role
    const systemRole = await Role.findOne({ tenantId: null, key: normalizedKey });
    if (systemRole) {
      return systemRole;
    }

    const defaultRole = this.systemRoleDefinitions().find((role) => role.key === normalizedKey);
    if (defaultRole && Role?.db && Role.db.readyState === 1) {
      try {
        return await Role.findOneAndUpdate(
          { tenantId: null, key: normalizedKey },
          {
            ...defaultRole,
            tenantId: null,
            isSystem: true,
            isDefault: true
          },
          { upsert: true, new: true, setDefaultsOnInsert: true }
        );
      } catch (error) {
        if (error?.code === 11000) {
          return await Role.findOne({ tenantId: null, key: normalizedKey });
        }
        throw error;
      }
    }

    return null;
  }

  validatePermissions(permissionList = []) {
    const unique = new Set();
    for (const permission of permissionList) {
      if (this.validPermissions.has(permission)) {
        unique.add(permission);
      }
    }
    return Array.from(unique);
  }

  async createRole(tenantId, payload, operatorId, operator) {
    if (!tenantId) {
      throw new Error('Tenant ID is required to create custom roles');
    }

    const {
      name,
      description = '',
      key: providedKey,
      level: providedLevel,
      permissions: providedPermissions,
      baseRoleKey
    } = payload;

    if (!name || !name.trim()) {
      throw new Error('Role name is required');
    }

    const key = this.normalizeKey(providedKey || name);
    if (!key) {
      throw new Error('Role key cannot be empty');
    }

    const existingRole = await Role.findOne({ tenantId, key });
    if (existingRole) {
      throw new Error('A role with this key already exists for the tenant');
    }

    if (this.systemRoleDefinitions().some((role) => role.key === key)) {
      throw new Error('Cannot override a system role key');
    }

    let baseRole = null;

    if (baseRoleKey) {
      baseRole = await this.resolveRole({ tenantId, roleKey: baseRoleKey });
      if (!baseRole) {
        throw new Error('Base role not found');
      }
    }

    const level = Number.isFinite(providedLevel)
      ? providedLevel
      : baseRole?.level ?? getRoleLevel(ROLE_KEYS.VIEWER);

    if (level < 0 || level > getRoleLevel(ROLE_KEYS.OWNER)) {
      throw new Error('Invalid role level provided');
    }

    const permissions = this.validatePermissions(
      Array.isArray(providedPermissions) && providedPermissions.length
        ? providedPermissions
        : this.permissionsOf(baseRole)
    );

    assertCanGrant(operator, { permissions, level });

    const role = new Role({
      tenantId,
      key,
      name: name.trim(),
      description: description.trim(),
      level,
      permissions,
      isDefault: false,
      isSystem: false,
      createdBy: operatorId || null,
      updatedBy: operatorId || null
    });

    await role.save();

    return this.formatRole(role);
  }

  async updateRole(roleId, tenantId, updates = {}, operatorId, operator) {
    if (!roleId) {
      throw new Error('Role ID is required');
    }

    const role = await Role.findById(roleId);

    if (!role) {
      throw new Error('Role not found');
    }

    if (role.isSystem || role.tenantId === null) {
      throw new Error('System roles cannot be modified');
    }

    if (tenantId && String(role.tenantId) !== String(tenantId)) {
      throw new Error('Cannot modify roles outside of the tenant scope');
    }

    const next = {};

    if (updates.name) {
      next.name = updates.name.trim();
    }

    if (Object.prototype.hasOwnProperty.call(updates, 'description')) {
      next.description = (updates.description || '').trim();
    }

    if (Object.prototype.hasOwnProperty.call(updates, 'level')) {
      const level = Number(updates.level);
      if (!Number.isFinite(level) || level < 0 || level > getRoleLevel(ROLE_KEYS.OWNER)) {
        throw new Error('Invalid role level provided');
      }
      next.level = level;
    }

    if (Array.isArray(updates.permissions)) {
      next.permissions = this.validatePermissions(updates.permissions);
    }

    if (Object.keys(next).length === 0) {
      return this.formatRole(role);
    }

    assertCanGrant(operator, {
      permissions: next.permissions ?? role.permissions,
      level: next.level ?? role.level,
    }, role);

    next.updatedBy = operatorId || null;

    const updatedRole = await Role.findByIdAndUpdate(roleId, next, { new: true });

    return this.formatRole(updatedRole);
  }

  async deleteRole(roleId, tenantId) {
    const role = await Role.findById(roleId);
    if (!role) {
      throw new Error('Role not found');
    }

    if (role.isSystem || role.tenantId === null) {
      throw new Error('System roles cannot be removed');
    }

    if (tenantId && String(role.tenantId) !== String(tenantId)) {
      throw new Error('Cannot delete roles outside of the tenant scope');
    }

    const membershipCount = await Membership.countDocuments({ tenantId: role.tenantId, role: role.key });
    if (membershipCount > 0) {
      throw new Error('Role is assigned to users and cannot be deleted');
    }

    await Role.findByIdAndDelete(roleId);

    return { success: true };
  }

  async resolveMembershipRoles(memberships) {
    if (!memberships.length) return [];
    const tenantIdOf = (membership) => membership.tenantId?._id || membership.tenantId;
    const roleIds = memberships.map((item) => item.roleId).filter(Boolean);
    const keys = [...new Set(memberships.map((item) => this.normalizeKey(item.role)).filter(Boolean))];
    const tenantIds = memberships.map(tenantIdOf).filter(Boolean);
    const roles = await Role.find({ $or: [
      { _id: { $in: roleIds } },
      { tenantId: { $in: [...tenantIds, null] }, key: { $in: keys } },
    ] });
    const byId = new Map(roles.map((role) => [String(role._id), role]));
    const byKey = new Map(roles.map((role) => [`${role.tenantId || ''}:${role.key}`, role]));
    return Promise.all(memberships.map(async (membership) => {
      const tenantId = tenantIdOf(membership);
      const key = this.normalizeKey(membership.role);
      const role = byId.get(String(membership.roleId))
        || byKey.get(`${tenantId}:${key}`) || byKey.get(`:${key}`);
      // Preserve legacy role repair and default-role provisioning for exceptional records.
      if (!role) return this.ensureRoleReference(membership, tenantId);
      if (!membership.roleId || String(membership.roleId) !== String(role._id)) {
        membership.roleId = role._id;
        membership.role = role.key;
        await membership.save();
      }
      return { role, permissions: this.permissionsOfMembership(membership, role) };
    }));
  }

  async ensureRoleReference(membership, tenantId) {
    if (!membership) {
      return { role: null, permissions: [] };
    }

    const roleDoc = await this.resolveRole({
      tenantId,
      roleId: membership.roleId,
      roleKey: membership.role
    });

    // A role that no longer exists grants nothing until a new one is assigned.
    if (!roleDoc) {
      return { role: null, permissions: [] };
    }

    if (!membership.roleId || String(membership.roleId) !== String(roleDoc._id)) {
      membership.roleId = roleDoc._id;
      membership.role = roleDoc.key;
      await membership.save();
    }

    const permissions = this.permissionsOfMembership(membership, roleDoc);

    return { role: roleDoc, permissions };
  }

  formatRole(roleDoc) {
    if (!roleDoc) {
      return null;
    }

    return {
      id: roleDoc._id.toString(),
      key: roleDoc.key,
      name: roleDoc.name,
      description: roleDoc.description,
      level: roleDoc.level,
      permissions: this.permissionsOf(roleDoc),
      tenantId: roleDoc.tenantId ? roleDoc.tenantId.toString() : null,
      isDefault: Boolean(roleDoc.isDefault),
      isSystem: Boolean(roleDoc.isSystem)
    };
  }
}

module.exports = new RoleService();
module.exports.RoleService = RoleService;
