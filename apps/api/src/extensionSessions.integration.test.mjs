// A plugin that carries panel sessions over to its own server and adds a role.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const uri = process.env.MONGODB_TEST_URI;
const ORIGIN = 'http://localhost:3100';
const PASSWORD = 'valid-passphrase-1';
const TEST_ENV = {
  R2_BUCKET: 'test-media-bucket', R2_PUBLIC_DOMAIN: 'https://media.example.test', R2_S3_ENDPOINT: 'https://r2.example.test',
  R2_ACCESS_KEY: 'test-access-key', R2_SECRET_KEY: 'test-secret-key', JWT_SECRET: 'integration-secret-integration-secret',
  ALLOWED_HOSTS: 'localhost', STRICT_HOST_CHECK: 'false', REQUIRE_HTTPS: 'false', ORIGIN_PROTECTION_ENABLED: 'false',
  TENANT_SCOPE_MODE: 'enforce',
};
const MANIFEST = fileURLToPath(new URL('./lib/__fixtures__/session-plugin/plugin.manifest.json', import.meta.url));

describe.skipIf(!uri)('plugin sessions and roles with isolated real MongoDB', () => {
  let common, app, tenants;
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    const parsed = new URL(uri);
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || !parsed.pathname.startsWith('/ctxhub_test_')) throw new Error('Integration DB must be disposable and local');
    Object.assign(process.env, TEST_ENV);
    common = require('@contexthub/common');
    await common.mongoose.connect(uri, { serverSelectionTimeoutMS: 3000 });
    app = await require('./server')({ pluginEntries: [MANIFEST], rateLimitStore: class { incr(key, callback) { callback(null, { current: 1, ttl: 1000 }); } child() { return this; } } });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (common?.mongoose.connection.readyState === 1) await common.mongoose.connection.dropDatabase();
    await common?.mongoose.disconnect();
    process.env = originalEnv;
  });

  beforeEach(async () => {
    const { mongoose, Tenant } = common;
    await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
    await require('./services/roleService').ensureSystemRoles();
    tenants = [];
    for (const slug of ['alpha', 'beta']) tenants.push(await Tenant.create({ name: slug, slug, status: 'active', plan: 'free' }));
  });

  /** Signs a new member in, with one role for each tenant, and opens the first one. */
  async function signIn(...roles) {
    const user = await common.User.create({
      email: `${roles.join('-')}@example.test`, firstName: 'Ada', lastName: 'Lovelace', password: PASSWORD, status: 'active', isEmailVerified: true, emailVerifiedAt: new Date(),
    });
    for (const [index, role] of roles.entries()) {
      await common.Membership.create({ userId: user._id, tenantId: tenants[index]._id, role, status: 'active' });
    }
    const state = {};
    const call = async (method, url, payload) => {
      const response = await app.inject({
        method, url: `/api${url}`, payload,
        headers: { origin: ORIGIN, ...(state.cookie ? { cookie: state.cookie, 'x-csrf-token': state.csrf } : {}) },
      });
      const cookie = [response.headers['set-cookie']].flat().find((value) => value?.startsWith('ctx_session='));
      if (cookie) [state.cookie] = cookie.split(';');
      const body = response.json();
      if (body.csrfToken) state.csrf = body.csrfToken;
      return { status: response.statusCode, body };
    };
    expect((await call('POST', '/auth/login', { email: user.email, password: PASSWORD, tenantId: String(tenants[0]._id) })).status).toBe(200);
    return { user, call, state };
  }

  const open = async ({ call }) => {
    const { status, body } = await call('POST', '/plugins/studio/open');
    expect(status).toBe(200);
    return body;
  };
  const read = async (reference, tenantId) => {
    const response = await app.inject({ method: 'POST', url: '/api/plugins/studio/read', payload: { reference, tenantId } });
    expect(response.statusCode).toBe(200);
    return response.json().session;
  };
  const permissionsIn = async (reference, tenant) => (await read(reference, String(tenant._id))).tenants[0]?.permissions;

  it('tells who the person is and what they may do in each tenant', async () => {
    const person = await signIn('editor', 'owner');
    const { reference, tenantId } = await open(person);
    expect(tenantId).toBe(String(tenants[0]._id));

    const session = await read(reference);
    expect(session.user).toEqual({ id: String(person.user._id), name: 'Ada Lovelace', email: person.user.email });
    expect(session.expiresAt).toBeGreaterThan(Date.now() / 1000);
    expect(session.tenants).toHaveLength(2);
    expect(session.tenants).toEqual(expect.arrayContaining([
      { id: String(tenants[0]._id), name: 'alpha', slug: 'alpha', plan: { slug: 'free', name: 'Free' }, permissions: ['studio.view'], writable: true },
      { id: String(tenants[1]._id), name: 'beta', slug: 'beta', plan: { slug: 'free', name: 'Free' }, permissions: ['studio.view', 'studio.publish'], writable: true },
    ]));
    expect((await read(reference, String(tenants[1]._id))).tenants.map(({ slug }) => slug)).toEqual(['beta']);
    expect((await read(reference, 'not-an-id')).tenants).toEqual([]);
  });

  it('follows role, membership and tenant changes at once', async () => {
    const person = await signIn('admin');
    const { reference } = await open(person);
    const membership = { userId: person.user._id, tenantId: tenants[0]._id };
    expect(await permissionsIn(reference, tenants[0])).toEqual(['studio.view', 'studio.publish']);

    await common.Membership.updateOne(membership, { $set: { role: 'author', roleId: null } });
    expect(await permissionsIn(reference, tenants[0])).toEqual([]);
    await common.Tenant.updateOne({ _id: tenants[0]._id }, { $set: { status: 'suspended' } });
    expect((await read(reference)).tenants).toEqual([]);
    await common.Tenant.updateOne({ _id: tenants[0]._id }, { $set: { status: 'active' } });
    await common.Membership.updateOne(membership, { $set: { status: 'inactive' } });
    expect((await read(reference)).tenants).toEqual([]);
  });

  it('outlives a tenant switch and a refresh, and ends when the person signs out', async () => {
    const person = await signIn('admin', 'viewer');
    const { reference } = await open(person);
    expect((await person.call('POST', '/auth/switch-tenant', { tenantId: String(tenants[1]._id) })).status).toBe(200);
    expect(await read(reference)).not.toBeNull();
    expect((await person.call('POST', '/auth/refresh', {})).status).toBe(200);
    expect(await read(reference)).not.toBeNull();

    expect((await person.call('POST', '/auth/logout')).status).toBe(200);
    expect(await read(reference)).toBeNull();
  });

  it.each([
    ['all sessions are ended', { $inc: { tokenVersion: 1 } }],
    ['the account is disabled', { $set: { status: 'inactive' } }],
    ['the e-mail address is not verified', { $set: { isEmailVerified: false } }],
  ])('ends when %s', async (_label, change) => {
    const person = await signIn('admin');
    const { reference } = await open(person);
    await common.User.updateOne({ _id: person.user._id }, change);
    expect(await read(reference)).toBeNull();
  });

  it('accepts only its own references, and the panel API does not accept them', async () => {
    const person = await signIn('admin');
    const { reference } = await open(person);
    const [body, signature] = reference.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), sub: String(tenants[0]._id) })).toString('base64url');
    const panelToken = decodeURIComponent(person.state.cookie.split('=')[1]);
    for (const value of [undefined, '', body, `${forged}.${signature}`, `${reference}.x`, panelToken]) expect(await read(value)).toBeNull();

    const response = await app.inject({ url: '/api/auth/session', headers: { cookie: `ctx_session=${reference}` } });
    expect(response.statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/plugins/studio/open' })).statusCode).toBe(401);
  });

  it('offers the role of the plugin and lists its permissions', async () => {
    const admin = await signIn('admin');
    const { body } = await admin.call('GET', '/roles');
    const role = (key) => body.roles.find((item) => item.key === key);
    expect(role('studio-designer')).toMatchObject({ name: 'Studio designer', isSystem: true, level: role('viewer').level });
    expect(role('studio-designer').permissions).toEqual([...role('viewer').permissions, 'studio.view']);
    expect(role('editor').permissions).toContain('studio.view');
    expect(body.extensionPermissions).toEqual([{
      plugin: 'studio', label: 'Studio',
      permissions: [{ key: 'studio.view', label: 'View the studio' }, { key: 'studio.publish', label: 'Publish from the studio' }],
    }]);

    const designer = await signIn('viewer', 'viewer');
    const assigned = await admin.call('PUT', `/users/${designer.user._id}/role?tenantId=${tenants[0]._id}`, { role: 'studio-designer' });
    expect(assigned.status).toBe(200);
    expect(await permissionsIn((await open(designer)).reference, tenants[0])).toEqual(['studio.view']);
    expect((await designer.call('POST', '/contents', { title: 'No' })).status).toBe(403);
  });

  it('lets nobody hand out a permission of the plugin that they do not have', async () => {
    const custom = await common.Role.create({
      tenantId: tenants[0]._id, key: 'people', name: 'People', level: 30,
      permissions: [...(await common.Role.findOne({ tenantId: null, key: 'editor' })).permissions, 'users:manage', 'users:assign-role', 'roles:manage'],
    });
    const person = await signIn('people');
    const member = await signIn('viewer', 'viewer');
    const assign = (role) => person.call('PUT', `/users/${member.user._id}/role?tenantId=${tenants[0]._id}`, { role });

    expect((await assign('author')).status).toBe(200);
    expect(await assign('editor')).toMatchObject({ status: 403, body: { error: 'PermissionGrantDenied' } });
    expect(await assign('studio-designer')).toMatchObject({ status: 403, body: { error: 'PermissionGrantDenied' } });
    expect((await person.call('POST', '/roles', { name: 'Copy', baseRoleKey: 'editor', level: 10 })).status).toBe(403);

    await common.Role.updateOne({ _id: custom._id }, { $push: { permissions: 'studio.view' } });
    expect((await assign('editor')).status).toBe(200);
  });
});
