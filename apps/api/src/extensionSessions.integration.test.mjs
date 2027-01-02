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
      { id: String(tenants[1]._id), name: 'beta', slug: 'beta', plan: { slug: 'free', name: 'Free' }, permissions: ['studio.view', 'studio.publish', 'studio.search'], writable: true },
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
      permissions: [{ key: 'studio.view', label: 'View the studio' }, { key: 'studio.publish', label: 'Publish from the studio' }, { key: 'studio.search', label: 'Search from the studio' }],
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
  describe('references to API tokens', () => {
    async function tokenOf(user, { tenant = tenants[0], ...input } = {}) {
      const { apiToken, token } = await require('./services/apiTokenService').createApiToken({
        tenantId: tenant._id, userId: user._id, name: 'Assistant', role: 'editor', scopes: ['read', 'write'], canPublish: false, expiresInDays: 90, ...input,
      });
      const openToken = async () => {
        const response = await app.inject({ url: '/api/plugins/studio/open-token', headers: { authorization: `Bearer ${token}` } });
        return { status: response.statusCode, opened: response.json().opened };
      };
      return { apiToken, openToken };
    }

    it('carries only what was given by name, in the tenant of the token', async () => {
      const { user } = await signIn('owner', 'owner');
      const given = await tokenOf(user, { role: 'author', scopes: ['read'], permissions: ['studio.view'] });
      const { opened } = await given.openToken();
      expect(opened.tenantId).toBe(String(tenants[0]._id));
      const session = await read(opened.reference);
      expect(session.user.id).toBe(String(user._id));
      expect(session.tenants.map(({ slug, permissions }) => [slug, permissions])).toEqual([['alpha', ['studio.view']]]);
      expect((await read(opened.reference, String(tenants[1]._id))).tenants).toEqual([]);

      // The role of the token holds studio.view too, but nobody gave it to this token.
      expect(await (await tokenOf(user)).openToken()).toEqual({ status: 200, opened: null });
    });

    it('ends with the token, and follows the rights of the person who made it', async () => {
      const { user } = await signIn('admin');
      const { apiToken, openToken } = await tokenOf(user, { permissions: ['studio.view', 'studio.publish'] });
      const { reference } = (await openToken()).opened;
      const membership = { userId: user._id, tenantId: tenants[0]._id };
      expect(await permissionsIn(reference, tenants[0])).toEqual(['studio.view', 'studio.publish']);
      await common.Membership.updateOne(membership, { $set: { role: 'editor', roleId: null } });
      expect(await permissionsIn(reference, tenants[0])).toEqual(['studio.view']);
      await common.Membership.updateOne(membership, { $set: { status: 'inactive' } });
      expect((await read(reference)).tenants).toEqual([]);

      await common.ApiToken.updateOne({ _id: apiToken._id }, { $set: { expiresAt: new Date(0) } });
      expect(await read(reference)).toBeNull();
      await common.ApiToken.updateOne({ _id: apiToken._id }, { $set: { expiresAt: new Date(Date.now() + 60_000) } });
      expect(await read(reference)).not.toBeNull();
      await common.ApiToken.deleteOne({ _id: apiToken._id });
      expect(await read(reference)).toBeNull();
      expect((await openToken()).status).toBe(401);
    });

    it('is no panel session: it issues no site token, and a session opens no token reference', async () => {
      const person = await signIn('owner');
      const { opened } = await (await tokenOf(person.user, { permissions: ['studio.publish'] })).openToken();
      const response = await app.inject({
        method: 'POST', url: '/api/plugins/studio/site-tokens/issue',
        payload: { session: opened.reference, tenantId: String(tenants[0]._id), reference: 'site-1', name: 'Site' },
      });
      expect(response.json().result ?? null).toBeNull();
      expect(await common.ApiToken.countDocuments({ 'managedBy.reference': 'site-1' })).toBe(0);
      expect((await person.call('GET', '/plugins/studio/open-token')).body).toEqual({ opened: null });
    });
  });

  describe('tokens of a website', () => {
    const REFERENCE = 'site-1';
    const site = async (action, body) => {
      const response = await app.inject({ method: 'POST', url: `/api/plugins/studio/site-tokens/${action}`, payload: { tenantId: String(tenants[0]._id), reference: REFERENCE, name: 'Site', ...body } });
      return response.json();
    };
    const get = (token, url, options = {}) => app.inject({ url: `/api${url}`, headers: { authorization: `Bearer ${token}` }, ...options });

    async function items() {
      const tenantId = tenants[0]._id;
      const make = (Model, slug, status, extra = {}) => Model.create({ tenantId, title: slug, slug, status, version: 1, items: [], ...extra });
      return {
        live: await make(common.Content, 'live', 'published', { publishedAt: new Date() }),
        draft: await make(common.Content, 'draft', 'draft'),
        liveGallery: await make(common.Gallery, 'g-live', 'published'),
        draftGallery: await make(common.Gallery, 'g-draft', 'draft'),
      };
    }

    it('reads published items only, whatever is asked for', async () => {
      const { live, draft, liveGallery, draftGallery } = await items();
      const { reference: session } = await open(await signIn('admin'));
      const { result } = await site('issue', { session });
      expect(result).toEqual({ id: expect.any(String), token: expect.stringMatching(/^ctx_/), uses: ['published:read'] });
      const { token } = result;

      for (const url of ['/contents', '/contents?status=draft', '/contents?status=published,draft']) {
        const response = await get(token, url);
        expect(response.statusCode).toBe(200);
        expect(response.json().items.map(({ slug }) => slug)).toEqual(['live']);
      }
      const statuses = async (...urls) => Promise.all(urls.map(async (url) => (await get(token, url)).statusCode));
      expect(await statuses(`/contents/${live._id}`, '/contents/slug/live', `/galleries/${liveGallery._id}`)).toEqual([200, 200, 200]);
      expect(await statuses(`/contents/${draft._id}`, '/contents/slug/draft', '/contents/slug/draft?status=draft', `/galleries/${draftGallery._id}`)).toEqual([404, 404, 404, 404]);
      expect((await get(token, '/galleries')).json().items.map(({ id }) => id)).toEqual([String(liveGallery._id)]);
      expect(await statuses('/categories', '/tags', '/tenant/info', '/tenant/brand')).toEqual([200, 200, 200, 200]);
    });

    it('lists active collections only', async () => {
      const make = (key, status, tenant = tenants[0]) => common.CollectionType.create({
        tenantId: tenant._id, key, status, name: { en: key }, fields: [{ key: 'title', type: 'string', label: { en: 'Title' } }],
      });
      await Promise.all([make('rooms', 'active'), make('old-rooms', 'archived'), make('others', 'active', tenants[1])]);
      const { reference: session } = await open(await signIn('admin'));
      const { token } = (await site('issue', { session })).result;
      for (const url of ['/collections', '/collections?status=archived']) {
        const response = await get(token, url);
        expect(response.statusCode).toBe(200);
        expect(response.json().collections.map(({ key, fields }) => [key, fields[0].key])).toEqual([['rooms', 'title']]);
      }
      expect((await get(token, '/collections/rooms/entries')).statusCode).toBe(403);
      expect((await get(token, '/collections', { method: 'POST', payload: { key: 'x' } })).statusCode).toBe(403);
    });

    it('is closed to every route that has not opted in', async () => {
      const { live } = await items();
      const { reference: session } = await open(await signIn('owner'));
      const { token } = (await site('issue', { session, uses: ['forms:submit', 'studio.search'] })).result;
      // Not even the highest role and scopes would open more.
      await common.ApiToken.updateOne({ tenantId: tenants[0]._id }, { $set: { role: 'owner', scopes: ['read', 'write', 'delete'], canPublish: true } });
      for (const url of [`/forms/${live._id}`, `/users?tenantId=${tenants[0]._id}`, `/placements/${live._id}`, '/media', `/menus/${live._id}`, '/menus/stats', '/tenant/brand-voice', '/api-tokens', '/tenant-settings', `/contents/${live._id}/versions`]) {
        expect([url, (await get(token, url)).statusCode]).toEqual([url, 403]);
      }
      const write = { payload: { title: 'x' } };
      expect((await get(token, '/contents', { method: 'POST', ...write })).statusCode).toBe(403);
      expect((await get(token, `/contents/${live._id}`, { method: 'PUT', ...write })).statusCode).toBe(403);
      expect((await get(token, `/contents/${live._id}`, { method: 'DELETE' })).statusCode).toBe(403);
      expect((await get(token, '/plugins/studio/closed', { method: 'POST' })).statusCode).toBe(403);
    });

    it('tells beforehand which permissions a person could pass on', async () => {
      const grantable = async (role) => {
        const { reference } = await open(await signIn(role));
        const payload = { reference, grantable: ['studio.search', 'missing.permission', 'users:manage'] };
        const response = await app.inject({ method: 'POST', url: '/api/plugins/studio/read', payload });
        return response.json().session.tenants[0].grantable;
      };
      expect(await grantable('owner')).toEqual(['studio.search']);
      expect(await grantable('admin')).toEqual([]);
    });

    it('lists public images only, and only with that use', async () => {
      const { reference: session } = await open(await signIn('owner'));
      const { token } = (await site('issue', { session })).result;
      const list = async (query = '') => {
        const response = await get(token, `/media${query}`);
        return { status: response.statusCode, body: response.json() };
      };
      const make = (name, extra = {}, tenant = tenants[0]) => common.Media.create({
        tenantId: tenant._id, tenantSlug: tenant.slug, key: `k/${name}`, bucket: 'b', folder: 'k', url: `https://media.example.test/${name}`,
        fileName: name, originalName: name, mimeType: 'image/png', checksum: 'c', createdBy: tenants[0]._id, ...extra,
      });
      await make('sea.png', { altText: 'Mavi deniz', width: 10, height: 5, variants: [{ name: 'small', key: 'k/s', url: 'https://media.example.test/s', width: 2, height: 1, checksum: 'c' }] });
      await make('hill.png');
      await make('hidden.png', { isPublic: false });
      await make('old.png', { status: 'archived' });
      await make('report.pdf', { mimeType: 'application/pdf' });
      await make('foreign.png', {}, tenants[1]);

      expect((await list()).status).toBe(403);
      await site('setUses', { session, uses: ['media:list'] });
      const names = async (query) => (await list(query)).body.items.map(({ originalName }) => originalName).sort();
      expect(await names()).toEqual(['hill.png', 'sea.png']);
      expect(await names('?status=archived&mimeType=application/pdf')).toEqual(['hill.png', 'sea.png']);
      const { items: [found], pagination } = (await list('?search=deniz&limit=1')).body;
      expect(found).toEqual({
        _id: expect.any(String), url: 'https://media.example.test/sea.png', originalName: 'sea.png', altText: 'Mavi deniz', width: 10, height: 5, mimeType: 'image/png',
        variants: [{ name: 'small', url: 'https://media.example.test/s', width: 2, height: 1 }],
      });
      expect(pagination).toEqual({ page: 1, limit: 1, hasMore: false });
      expect((await get(token, `/media/${found._id}`, { method: 'PATCH', payload: { altText: 'x' } })).statusCode).toBe(403);
    });

    it('lets nobody without access to the library open it for a website', async () => {
      const { permissions } = await common.Role.findOne({ tenantId: null, key: 'admin' });
      await common.Role.create({ tenantId: tenants[0]._id, key: 'no-media', name: 'No media', level: 30, permissions: [...permissions.filter((name) => !name.startsWith('media:')), 'studio.publish'] });
      const { reference: session } = await open(await signIn('no-media'));
      expect(await site('issue', { session, uses: ['media:list'] })).toEqual({ code: 'EXTENSION_SITE_TOKEN_USE_NOT_HELD' });
      expect((await site('issue', { session })).result.uses).toEqual(['published:read']);
    });

    it('limits forms by the visitor that a website names, and believes no other token', async () => {
      const { reference: session } = await open(await signIn('owner'));
      const { token } = (await site('issue', { session, uses: ['forms:submit'] })).result;
      const other = await require('./services/apiTokenService').createApiToken({
        tenantId: tenants[0]._id, userId: (await common.User.findOne())._id, name: 'Other', role: 'editor', scopes: ['read', 'write'],
      });
      const makeForm = (slug) => common.FormDefinition.create({
        tenantId: tenants[0]._id, title: { en: slug }, slug, status: 'published', createdBy: other.apiToken.createdBy,
        fields: [{ id: 'name', type: 'text', name: 'name', label: { en: 'Name' }, order: 0 }],
      });
      const submit = async (form, key, visitor, name) => (await get(key, `/public/forms/${form._id}/submit`, {
        method: 'POST', payload: { data: { name } }, headers: { authorization: `Bearer ${key}`, ...(visitor ? { 'x-visitor-ip': visitor } : {}) },
      })).statusCode;

      const siteForm = await makeForm('site');
      expect(await submit(siteForm, token, '203.0.113.1', 'a')).toBe(201);
      expect(await submit(siteForm, token, '203.0.113.1', 'b')).toBe(429);
      expect(await submit(siteForm, token, '2001:db8::2', 'c')).toBe(201);
      expect((await common.FormResponse.find().select('+ipRaw').sort({ _id: 1 }).lean()).map(({ ipRaw }) => ipRaw)).toEqual(['203.0.113.1', '2001:db8::2']);
      // Without a usable address all share the one of the server.
      expect(await submit(siteForm, token, 'not-an-address', 'd')).toBe(201);
      expect(await submit(siteForm, token, undefined, 'e')).toBe(429);

      const otherForm = await makeForm('other');
      expect(await submit(otherForm, other.token, '203.0.113.1', 'a')).toBe(201);
      expect(await submit(otherForm, other.token, '203.0.113.2', 'b')).toBe(429);
    });

    it('names the forms anybody may fill in and hands out their texts, but not their settings', async () => {
      const { reference: session } = await open(await signIn('owner'));
      const { token } = (await site('issue', { session })).result;
      const field = {
        id: 'topic', type: 'select', name: 'topic', label: { tr: 'Konu' }, order: 0, required: true, options: [{ value: 'a', label: { tr: 'A' } }],
        validation: { errorMessage: { tr: 'Konu seçin' } }, conditionalLogic: { field: 'other', operator: 'equals', value: 'x' },
      };
      const make = (slug, more) => common.FormDefinition.create({
        tenantId: tenants[0]._id, title: { tr: slug }, slug, status: 'published', fields: [field],
        settings: { emailNotifications: { enabled: true, recipients: ['secret@example.test'] } }, ...more,
      });
      const form = await make('contact', { description: 'Plain text' });
      await make('draft', { status: 'draft' });
      await make('members', { visibility: 'authenticated' });
      await make('signed-in', { settings: { requireAuth: true } });
      await make('foreign', { tenantId: tenants[1]._id });

      const list = await get(token, '/forms?status=draft');
      expect(list.json().items).toEqual([{ id: String(form._id), slug: 'contact', title: { tr: 'contact' }, description: 'Plain text' }]);

      const shown = await app.inject({ url: '/api/public/forms/contact', headers: { 'x-tenant-id': String(tenants[0]._id) } });
      expect(shown.json().form).toMatchObject({
        title: { tr: 'contact' }, description: 'Plain text', visibility: 'public', fields: [field],
        settings: { submitButtonText: { tr: 'Gönder' }, successMessage: { tr: 'Gönderiminiz için teşekkürler!' } },
      });
      expect(shown.body).not.toContain('secret@');
    });

    it('names the active placements and how they appear, but not their rules', async () => {
      const { reference: session } = await open(await signIn('owner'));
      const { token } = (await site('issue', { session })).result;
      const experience = (variant, status = 'active') => ({
        name: 'A', status, contentType: 'text', payload: { title: 'secret' }, rules: { roles: ['secret'] }, ui: { variant },
      });
      const make = (slug, more) => common.PlacementDefinition.create({
        tenantId: tenants[0]._id, slug, name: { tr: slug }, status: 'active', category: 'popup', experiences: [experience('modal')], ...more,
      });
      const winter = await make('winter', { experiences: [experience('modal'), experience('modal'), experience('inline'), experience('toast', 'draft')] });
      await make('paused', { status: 'paused' });
      await make('foreign', { tenantId: tenants[1]._id });

      const list = await get(token, '/placements?status=paused');
      expect(list.json().placements).toEqual([{ id: String(winter._id), slug: 'winter', name: { tr: 'winter' }, variants: ['modal', 'inline'] }]);
      expect(list.body).not.toContain('secret');
    });

    it('names the active menus, but not their items', async () => {
      const { reference: session } = await open(await signIn('owner'));
      const { token } = (await site('issue', { session })).result;
      const make = (slug, more) => common.Menu.create({
        tenantId: tenants[0]._id, slug, name: slug, status: 'active', location: 'footer', items: [{ title: 'secret' }], ...more,
      });
      const main = await make('main');
      await make('draft', { status: 'draft' });
      await make('foreign', { tenantId: tenants[1]._id });

      const list = await get(token, '/menus?status=draft');
      expect(list.json().menus).toEqual([expect.objectContaining({ _id: String(main._id), name: 'main', slug: 'main', location: 'footer' })]);
      expect(list.body).not.toContain('secret');
      expect((await get(token, '/menus', { method: 'POST', payload: { name: 'x', slug: 'x' } })).statusCode).toBe(403);
    });

    it('sends forms and uses a plugin only while it has that use', async () => {
      const { reference: session } = await open(await signIn('owner'));
      const { token } = (await site('issue', { session })).result;
      const submit = async () => (await get(token, `/public/forms/${tenants[0]._id}/submit`, { method: 'POST', payload: { data: { a: 1 } } })).statusCode;
      const search = async () => (await get(token, '/plugins/studio/search', { method: 'POST' })).statusCode;
      expect([await submit(), await search()]).toEqual([403, 403]);

      expect((await site('setUses', { session, uses: ['forms:submit', 'studio.search'] })).result.uses).toEqual(['published:read', 'forms:submit', 'studio.search']);
      expect(await submit()).not.toBe(403);
      expect(await search()).toBe(200);

      expect((await site('setUses', { session, uses: [] })).result.uses).toEqual(['published:read']);
      expect([await submit(), await search()]).toEqual([403, 403]);
    });

    it('passes on only what the person may do', async () => {
      const { reference: owner } = await open(await signIn('owner'));
      const { reference: admin } = await open(await signIn('admin'));
      const { reference: editor } = await open(await signIn('editor'));
      expect(await site('issue', { session: editor })).toEqual({ code: 'EXTENSION_SITE_TOKEN_FORBIDDEN' });
      expect(await site('issue', { session: admin, uses: ['studio.search'] })).toEqual({ code: 'EXTENSION_SITE_TOKEN_USE_NOT_HELD' });
      expect(await site('issue', { session: owner, uses: ['unknown.use'] })).toEqual({ code: 'EXTENSION_SITE_TOKEN_USE_UNAVAILABLE' });
      expect(await site('issue', { session: owner, tenantId: String(tenants[1]._id) })).toEqual({ code: 'EXTENSION_SITE_TOKEN_FORBIDDEN' });
      expect(await site('issue', { session: owner, permission: 'users:manage' })).toEqual({ code: 'EXTENSION_SITE_TOKEN_INVALID' });
      expect(await site('issue', { session: 'none' })).toEqual({ result: null });
      expect(await site('setUses', { session: owner, uses: [] })).toEqual({ code: 'EXTENSION_SITE_TOKEN_NOT_FOUND' });

      await site('issue', { session: owner, uses: ['studio.search'] });
      expect((await site('setUses', { session: admin, uses: ['studio.search', 'forms:submit'] })).result.uses).toContain('studio.search');
      expect((await site('setUses', { session: admin, uses: ['forms:submit'] })).result.uses).not.toContain('studio.search');
      expect(await site('setUses', { session: admin, uses: ['studio.search'] })).toEqual({ code: 'EXTENSION_SITE_TOKEN_USE_NOT_HELD' });
    });

    it('outlives the person, is replaced by the next one and ends when it is revoked', async () => {
      const person = await signIn('owner');
      const { reference: session } = await open(person);
      const works = async (token) => (await get(token, '/contents')).statusCode;
      const first = (await site('issue', { session })).result.token;
      const other = (await site('issue', { session, reference: 'site-2' })).result.token;
      const second = (await site('issue', { session })).result.token;
      expect([await works(first), await works(second), await works(other)]).toEqual([401, 200, 200]);

      const { body } = await person.call('GET', '/api-tokens');
      expect(body.tokens).toEqual([]);
      const { _id } = await common.ApiToken.findOne({ tenantId: tenants[0]._id });
      expect((await person.call('PUT', `/api-tokens/${_id}`, { role: 'owner' })).status).toBe(404);

      await common.User.updateOne({ _id: person.user._id }, { $set: { status: 'inactive' } });
      expect(await works(second)).toBe(200);
      expect(await site('issue', { session })).toEqual({ result: null });
      expect(await site('revoke', { tenantId: String(tenants[1]._id) })).toEqual({ result: { revoked: 0 } });
      expect(await site('revoke', {})).toEqual({ result: { revoked: 1 } });
      expect(await site('revoke', {})).toEqual({ result: { revoked: 0 } });
      expect([await works(second), await works(other)]).toEqual([401, 200]);
    });
  });
});
