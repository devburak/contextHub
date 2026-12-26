import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Fastify = require('fastify');
const { Membership, Role, User, rbac } = require('@contexthub/common');
const AuthService = require('../services/authService');
const invitationPolicyService = require('../services/invitationPolicyService');

const TENANT = '507f1f77bcf86cd799439011';
const OPERATOR = '507f1f77bcf86cd799439012';
const TARGET = '507f1f77bcf86cd799439013';
const DENIED = { status: 403, error: 'PermissionGrantDenied' };

describe('granting permissions to others', () => {
  let app, operatorRole, membership, roles;
  const roleOf = (key) => roles.find((role) => role.key === key);
  const hydrate = (role) => Role.hydrate({ _id: new Role()._id, tenantId: null, ...role });
  const custom = (key, permissions, level = 30) => hydrate({ key, name: key, permissions, level, tenantId: TENANT });
  const use = (role, status = 'active') => {
    membership = Membership.hydrate({ _id: new Membership()._id, userId: TARGET, tenantId: TENANT, role, status, roleId: roleOf(role)._id });
    vi.spyOn(membership, 'save').mockResolvedValue(membership);
  };
  const call = async (method, url, payload) => {
    const response = await app.inject({ method, url: `${url}?tenantId=${TENANT}`, payload });
    const { error } = response.json();
    return { status: response.statusCode, ...(error ? { error } : {}) };
  };

  beforeEach(async () => {
    roles = [
      ...rbac.DEFAULT_ROLES.map(hydrate),
      custom('billing-team', ['content:view', 'billing:view']),
      custom('role-manager', ['roles:manage', 'users:manage', 'content:view']),
    ];
    operatorRole = 'admin';
    use('editor');
    app = Fastify();
    // Sign-in is not the subject here; the real schema, handler and services run.
    app.addHook('onRoute', (route) => {
      route.preHandler = async (request) => {
        const role = roleOf(operatorRole);
        Object.assign(request, { user: { _id: OPERATOR }, tenantId: TENANT, userRole: role.key, roleLevel: role.level, userPermissions: role.permissions });
      };
    });
    vi.spyOn(Role, 'findById').mockImplementation(async (id) => roles.find((role) => String(role._id) === String(id)) ?? null);
    vi.spyOn(Role, 'findOne').mockImplementation(async ({ tenantId, key }) => roles.find((role) => role.key === key && String(role.tenantId) === String(tenantId)) ?? null);
    vi.spyOn(Role, 'findByIdAndUpdate').mockImplementation(async (id, next) => hydrate({ ...(await Role.findById(id)).toObject(), ...next }));
    vi.spyOn(Role.prototype, 'save').mockImplementation(async function save() { return this; });
    vi.spyOn(Membership, 'findOne').mockImplementation(async () => membership);
    vi.spyOn(Membership, 'exists').mockResolvedValue({ _id: OPERATOR });
    vi.spyOn(invitationPolicyService, 'assertInvitationsAllowed').mockResolvedValue();
    vi.spyOn(AuthService.prototype, 'issueInvitation').mockResolvedValue({});
    vi.spyOn(User, 'findOne').mockResolvedValue({ _id: TARGET, status: 'suspended' });
    vi.spyOn(Membership, 'findOne').mockImplementation(() => Object.assign(Promise.resolve(membership), { select: async () => membership }));
    await app.register(require('./roles'));
    await app.register(require('./users'));
  });
  afterEach(async () => { await app.close(); vi.restoreAllMocks(); });

  it('limits new roles to the permissions and the level of the operator', async () => {
    expect(await call('POST', '/roles', { name: 'Helper', level: 30, permissions: ['content:manage', 'users:invite'] })).toEqual({ status: 201 });
    expect(await call('POST', '/roles', { name: 'Payer', level: 30, permissions: ['billing:view'] })).toEqual(DENIED);
    expect(await call('POST', '/roles', { name: 'Copy', baseRoleKey: 'owner' })).toEqual(DENIED);
    expect(await call('POST', '/roles', { name: 'High', level: 50, permissions: ['content:view'] })).toEqual(DENIED);

    operatorRole = 'role-manager';
    expect(await call('POST', '/roles', { name: 'Writer', level: 10, permissions: ['content:manage'] })).toEqual(DENIED);

    operatorRole = 'owner';
    expect(await call('POST', '/roles', { name: 'Payer', level: 50, permissions: ['billing:manage'] })).toEqual({ status: 201 });
  });

  it('keeps an existing role editable without extending it', async () => {
    const url = `/roles/${roleOf('billing-team')._id}`;
    expect(await call('PUT', url, { name: 'Billing', permissions: ['content:view', 'billing:view', 'media:view'] })).toEqual({ status: 200 });
    expect(await call('PUT', url, { permissions: ['content:view'] })).toEqual({ status: 200 });
    expect(await call('PUT', url, { level: 50 })).toEqual(DENIED);

    operatorRole = 'role-manager';
    expect(await call('PUT', url, { permissions: ['content:view', 'billing:view', 'media:view'] })).toEqual(DENIED);
  });

  it('limits role assignment, but accepts the role that the member already has', async () => {
    const url = `/users/${TARGET}/role`;
    expect(await call('PUT', url, { role: 'author' })).toEqual({ status: 200 });
    expect(await call('PUT', url, { role: 'billing-team' })).toEqual(DENIED);
    use('billing-team');
    expect(await call('PUT', url, { role: 'billing-team' })).toEqual({ status: 200 });
    operatorRole = 'owner';
    expect(await call('PUT', url, { role: 'admin' })).toEqual({ status: 200 });
  });

  it('limits invitations', async () => {
    for (const url of ['/users', '/users/invite']) {
      expect(await call('POST', url, { email: 'new@example.test', role: 'billing-team' })).toEqual(DENIED);
      expect(await call('POST', url, { email: 'new@example.test', role: 'editor' })).toEqual({ status: 202 });
    }
    use('billing-team', 'pending');
    expect(await call('POST', `/users/${TARGET}/reinvite`)).toEqual(DENIED);
    use('editor', 'pending');
    expect(await call('POST', `/users/${TARGET}/reinvite`)).toEqual({ status: 202 });
  });

  it('limits reactivation, not deactivation', async () => {
    const url = `/users/${TARGET}/toggle-status`;
    use('billing-team');
    expect(await call('PATCH', url)).toEqual({ status: 200 });
    expect(await call('PATCH', url)).toEqual(DENIED);
    expect(membership.status).toBe('inactive');
  });
});
