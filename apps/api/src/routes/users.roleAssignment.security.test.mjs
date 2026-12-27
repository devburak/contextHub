import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Fastify = require('fastify');
const { Membership, Role, rbac } = require('@contexthub/common');
const roleService = require('../services/roleService');
const userRoutes = require('./users');

const TENANT = '507f1f77bcf86cd799439011';
const OPERATOR = '507f1f77bcf86cd799439012';
const TARGET = '507f1f77bcf86cd799439013';

describe('changing the membership of another user', () => {
  let app, operatorRole, membership, otherOwner;
  const roles = rbac.DEFAULT_ROLES.map((role) => Role.hydrate({ ...role, _id: new Role()._id, tenantId: null }));
  const use = (role, status = 'active') => {
    membership = Membership.hydrate({ _id: new Membership()._id, userId: TARGET, tenantId: TENANT, role, status,
      roleId: roles.find(({ key }) => key === role)?._id ?? null });
    vi.spyOn(membership, 'save').mockResolvedValue(membership);
  };
  const setRole = (role) => app.inject({ method: 'PUT', url: `/users/${TARGET}/role?tenantId=${TENANT}`, payload: { role } });
  const toggle = () => app.inject({ method: 'PATCH', url: `/users/${TARGET}/toggle-status?tenantId=${TENANT}` });

  beforeEach(async () => {
    app = Fastify();
    // Sign-in is not the subject here; the real schema, handler and services run.
    app.addHook('onRoute', (route) => {
      route.preHandler = async (request) => {
        const { level, permissions } = roles.find(({ key }) => key === operatorRole);
        Object.assign(request, {
          user: { _id: OPERATOR }, tenantId: TENANT, userRole: operatorRole, roleLevel: level, userPermissions: permissions,
        });
      };
    });
    operatorRole = 'admin';
    otherOwner = true;
    use('editor');
    vi.spyOn(Membership, 'findOne').mockImplementation(async () => membership);
    vi.spyOn(Membership, 'exists').mockImplementation(async () => (otherOwner ? { _id: OPERATOR } : null));
    vi.spyOn(Role, 'findById').mockImplementation(async (id) => roles.find((role) => String(role._id) === String(id)) ?? null);
    vi.spyOn(Role, 'findOne').mockImplementation(async ({ tenantId, key }) => (tenantId ? null : roles.find((role) => role.key === key) ?? null));
    await app.register(userRoutes);
  });
  afterEach(async () => { await app.close(); vi.restoreAllMocks(); });

  it.each(['owner', 'Owner', ' OWNER ', '-owner-'])('does not let an admin grant the owner role as %j', async (role) => {
    const response = await setRole(role);
    expect(response.statusCode).toBe(403);
    expect(membership.save).not.toHaveBeenCalled();
    expect(membership.role).toBe('editor');
  });

  it('does not let an admin change or deactivate an owner', async () => {
    use('owner');
    expect((await setRole('viewer')).statusCode).toBe(403);
    expect((await toggle()).statusCode).toBe(403);
    expect(membership.save).not.toHaveBeenCalled();
  });

  it('keeps the last active owner', async () => {
    operatorRole = 'owner';
    otherOwner = false;
    use('owner');
    for (const response of [await setRole('admin'), await toggle()]) {
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('LastOwnerRestriction');
    }
    expect(membership.save).not.toHaveBeenCalled();
  });

  it('still allows the ordinary changes', async () => {
    expect((await setRole('Author')).json().membership).toMatchObject({ role: 'author' });
    expect((await toggle()).json().membership).toMatchObject({ status: 'inactive' });

    operatorRole = 'owner';
    expect((await setRole('owner')).json().membership).toMatchObject({ role: 'owner' });
    expect((await setRole('admin')).json().membership).toMatchObject({ role: 'admin' });
  });

  it('gives no permissions for a role that does not exist', async () => {
    use('removed-role');
    expect(await roleService.ensureRoleReference(membership, TENANT)).toEqual({ role: null, permissions: [] });
    expect(membership.save).not.toHaveBeenCalled();
    expect(membership.role).toBe('removed-role');
  });
});
