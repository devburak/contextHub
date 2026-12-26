// Replays the same requests with tenant scoping observed and enforced. Both must
// answer alike, so a query that needs more than the current tenant shows up here.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const uri = process.env.MONGODB_TEST_URI;
const ADMIN_ORIGIN = 'http://localhost:3100';
const PASSWORD = 'valid-passphrase-1';
const TEST_ENV = {
  R2_BUCKET: 'test-media-bucket', R2_PUBLIC_DOMAIN: 'https://media.example.test', R2_S3_ENDPOINT: 'https://r2.example.test',
  R2_ACCESS_KEY: 'test-access-key', R2_SECRET_KEY: 'test-secret-key', JWT_SECRET: 'integration-secret-integration-secret',
  ALLOWED_HOSTS: 'localhost', STRICT_HOST_CHECK: 'false', REQUIRE_HTTPS: 'false', ORIGIN_PROTECTION_ENABLED: 'false',
};

const READS = [
  '/activities', '/activities/recent?tenantId=:tenant', '/api-tokens', '/categories', '/categories/:category', '/collections', '/collections/items/entries',
  '/contents', '/contents?search=one', '/contents/:content', '/contents/:content/versions', '/contents/:content/markdown/status',
  '/contents/archive/statistics', '/contents/check-slug?slug=one', '/contents/slug/one', '/custom-field-definitions',
  '/dashboard/activities', '/dashboard/api-stats', '/dashboard/summary', '/feature-flags?tenantId=:tenant', '/forms', '/forms/:form', '/forms/:form/responses',
  '/forms/:form/versions', '/forms/check-slug?slug=contact', '/galleries', '/galleries/:gallery', '/media', '/menus', '/menus/:menu',
  '/menus/:menu/tree', '/menus/stats', '/placements', '/placements/:placement', '/placements/:placement/stats',
  '/placements/:placement/stats/browsers', '/placements/:placement/stats/devices', '/placements/:placement/stats/realtime',
  '/placements/:placement/stats/top-pages', '/placements/:placement/stats/totals', '/placements/:placement/ab-test',
  '/public/collections/items', '/public/collections/items/first', '/public/forms/contact', '/public/menus/slug/main',
  '/public/menus/location/header', '/public/placements/welcome', '/roles', '/tags', '/tenant-settings', '/tenant/info', '/text-files',
  '/tenants/current/limits', '/tenants/:tenant/limits', '/users?tenantId=:tenant', '/users/:user?tenantId=:tenant', '/users/me', '/tenants', '/tenants/creation-options',
  '/tenants/deleted', '/users/me/deletion-preflight', '/tenants/:tenant/deletion-preflight', '/billing/overview',
  '/admin/tenants/:tenant/webhooks', '/admin/tenants/:tenant/webhooks/queue', '/admin/tenants/:tenant/webhooks/deliveries', '/auth/session',
];

// [method, path, body, name to keep the created id under]
const WRITES = [
  ['POST', '/categories', { name: 'Parent' }, 'category'],
  ['POST', '/categories', { name: 'Child', parentId: ':category' }, 'child'],
  ['PUT', '/categories/:child', { name: 'Child 2' }],
  ['POST', '/tags', { title: 'Tag' }, 'tag'],
  ['POST', '/custom-field-definitions', { key: 'color', label: 'Color', type: 'text', filterable: true }, 'field'],
  ['POST', '/contents', { title: 'One', slug: 'one', status: 'published', categories: [':category'], customFields: { color: 'red' } }, 'content'],
  ['PUT', '/contents/:content', { title: 'One again', categories: [':child'] }],
  ['POST', '/categories/merge', { sourceId: ':child', targetId: ':category' }],
  ['POST', '/galleries', { title: 'Gallery' }, 'gallery'],
  ['PUT', '/contents/:content/galleries', { galleryIds: [':gallery'] }],
  ['POST', '/media/external', { url: 'https://images.example.test/a.png', title: 'A' }, 'media'],
  ['POST', '/collections', { key: 'items', name: { en: 'Items' }, fields: [{ key: 'title', type: 'string', required: true, unique: true }], settings: { slugField: 'title' } }],
  ['POST', '/collections/items/entries', { data: { title: 'first' }, slug: 'first', status: 'published' }, 'entry'],
  ['PUT', '/collections/items/entries/:entry', { data: { title: 'first' }, status: 'published' }],
  ['POST', '/menus', { name: 'Main', slug: 'main', location: 'header', status: 'active' }, 'menu'],
  ['POST', '/menus/:menu/items', { title: 'Home', type: 'external', url: 'https://example.test' }],
  ['POST', '/menus/:menu/duplicate', { name: 'Copy' }, 'menuCopy'],
  ['DELETE', '/menus/:menuCopy'],
  ['POST', '/forms', { title: { en: 'Contact' }, slug: 'contact', fields: [{ id: 'name', name: 'name', type: 'text', label: { en: 'Name' } }] }, 'form'],
  ['POST', '/forms/:form/publish'],
  ['POST', '/forms/:form/duplicate', {}, 'formCopy'],
  ['POST', '/public/forms/:form/submit', { data: { name: 'Visitor' } }],
  ['POST', '/placements', { slug: 'welcome', name: 'Welcome', status: 'active', experiences: [{ name: 'E', status: 'active', contentType: 'html', payload: { html: '<p>x</p>' }, ui: { variant: 'modal' } }] }, 'placement'],
  ['POST', '/public/placements/decide', { placement: 'welcome', context: { path: '/', sessionId: 's1' } }],
  ['POST', '/roles', { name: 'Reviewer', permissions: ['content.view'] }, 'role'],
  ['PUT', '/roles/:role', { name: 'Reviewer 2' }],
  ['DELETE', '/roles/:role'],
  ['POST', '/public/queries/run', { collection: 'items' }],
  ['PUT', '/tenant-settings', { branding: { siteName: 'Site' } }],
];
const REMOVALS = [
  ['DELETE', '/forms/:formCopy'], ['DELETE', '/placements/:placement'], ['DELETE', '/collections/items/entries/:entry'],
  ['DELETE', '/galleries/:gallery'], ['DELETE', '/custom-field-definitions/:field'], ['DELETE', '/categories/:category'],
  ['DELETE', '/contents/:content'], ['DELETE', '/media/:media'],
];

describe.skipIf(!uri)('tenant scope across the API with isolated real MongoDB', () => {
  let common, app, base, tenantContext, issueSessionToken;
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    const parsed = new URL(uri);
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || !parsed.pathname.startsWith('/ctxhub_test_')) throw new Error('Integration DB must be disposable and local');
    Object.assign(process.env, TEST_ENV);
    common = require('@contexthub/common');
    tenantContext = require('@contexthub/common/src/tenantContext');
    ({ issueSessionToken } = require('./services/sessionSecurity'));
    await common.mongoose.connect(uri, { serverSelectionTimeoutMS: 3000 });
    const auth = require('./middleware/auth');
    app = await require('./server')({ pluginEntries: [], rateLimitStore: class { incr(key, callback) { callback(null, { current: 1, ttl: 1000 }); } child() { return this; } } });
    // Handlers that forgot their tenant filter: the case this protection is for.
    const { Content } = common;
    const preHandler = [auth.tenantContext, auth.authenticate];
    app.get('/api/careless/find', { preHandler }, async () => (await Content.find({}).lean()).map((row) => String(row.tenantId)));
    app.get('/api/careless/aggregate', { preHandler }, async () => (await Content.aggregate([{ $group: { _id: '$tenantId' } }])).map((row) => String(row._id)));
    app.post('/api/careless/delete', { preHandler }, async () => Content.deleteMany({}));
    app.post('/api/careless/other', { preHandler }, async (request) => ({ count: await Content.countDocuments({ tenantId: request.body.tenantId }) }));
    base = `${await app.listen({ port: 0, host: '127.0.0.1' })}/api`.replace('127.0.0.1', 'localhost');
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (common?.mongoose.connection.readyState === 1) await common.mongoose.connection.dropDatabase();
    await common?.mongoose.disconnect();
    process.env = originalEnv;
  });

  async function seed() {
    const { mongoose, Tenant, User, Membership, ApiToken, Content, SubscriptionPlan } = common;
    await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
    await SubscriptionPlan.create({ slug: 'free', name: 'Free', price: 0, billingType: 'fixed', userLimit: 5, ownerLimit: 5 });
    await require('./services/roleService').ensureSystemRoles();
    const user = await User.create({
      email: 'owner@example.test', firstName: 'O', lastName: 'W', password: PASSWORD, status: 'active', isEmailVerified: true, emailVerifiedAt: new Date(),
    });
    const tenants = [];
    for (const slug of ['alpha', 'beta']) {
      const tenant = await Tenant.create({ name: slug, slug, status: 'active', plan: 'free' });
      const membership = await Membership.create({ userId: user._id, tenantId: tenant._id, role: 'owner', status: 'active' });
      const token = `ctx_${slug}`;
      await ApiToken.create({ tenantId: tenant._id, name: slug, hash: crypto.createHash('sha256').update(token).digest('hex'), role: 'owner', scopes: ['read', 'write', 'delete'] });
      await Content.create({ tenantId: tenant._id, title: `Seed ${slug}`, slug: 'seed', status: 'published', publishedAt: new Date() });
      tenants.push({ id: String(tenant._id), membershipId: String(membership._id), token });
    }
    return { user, tenants };
  }

  function clientFor(kind, { user, tenants: [tenant] }) {
    const session = issueSessionToken(app, { user, tenantId: tenant.id, role: 'owner' });
    const headers = kind === 'token'
      ? { authorization: `Bearer ${tenant.token}` }
      : { cookie: `ctx_session=${session.token}`, 'x-csrf-token': session.csrfToken, origin: ADMIN_ORIGIN, ...(kind === 'panel' ? { 'x-tenant-id': tenant.id } : {}) };
    return async (method, path, body) => {
      const response = await fetch(base + path, {
        method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body),
      });
      const text = await response.text();
      let data = text;
      try { data = JSON.parse(text); } catch { /* not every answer is JSON */ }
      return { status: response.status, data };
    };
  }

  // Ids, dates and measured times differ between runs; their order does not.
  function comparable(value) {
    const ids = new Map();
    return JSON.stringify(value)
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{24}/g, (id) => ids.get(id) || ids.set(id, `#${ids.size}`).get(id))
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z|\b\d{13}\b/g, 'DATE')
      .replace(/"csrfToken":"[^"]+"/g, '"csrfToken":""')
      .replace(/(\\?"(?:uptime|duration\w*|timestamp)\\?":)[\d.]+/g, '$10');
  }

  async function replay(mode, kind) {
    process.env.TENANT_SCOPE_MODE = mode;
    require('@contexthub/common/src/tenantScope').__resetReports();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seeded = await seed();
    const call = clientFor(kind, seeded);
    const ids = { tenant: seeded.tenants[0].id, user: String(seeded.user._id) };
    const fill = (value) => JSON.parse(JSON.stringify(value).replace(/:([a-zA-Z]+)(?=["/?])/g, (match, name) => ids[name] || match));
    const log = [];
    const step = async ([method, path, body, name]) => {
      const result = await call(method, fill(path), body && fill(body));
      if (name) {
        const created = result.data?.[name] || Object.values(result.data || {}).find((item) => item?._id || item?.id) || result.data;
        ids[name] = String(created?._id || created?.id || result.data?.id || '');
      }
      log.push([method, path, result.status, result.data]);
    };
    for (const write of WRITES) await step(write);
    for (const path of READS) await step(['GET', path]);
    for (const removal of REMOVALS) await step(removal);
    const findings = warn.mock.calls.filter(([label]) => label === '[tenantScope]').map(([, json]) => JSON.parse(json));
    warn.mockRestore();
    const untouched = await common.Content.countDocuments({ tenantId: seeded.tenants[1].id });
    return { log, findings, untouched };
  }

  it.each(['token', 'session', 'panel'])('answers %s requests alike whether observed or enforced', async (kind) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const observed = await replay('observe', kind);
    const enforced = await replay('enforce', kind);
    enforced.log.forEach((entry, index) => expect(comparable(entry)).toBe(comparable(observed.log[index])));
    expect([...observed.findings, ...enforced.findings].filter((item) => item.finding !== 'missing')).toEqual([]);
    // The scenario must really run: most steps succeed, whatever the kind of sign-in.
    expect(enforced.log.filter(([, , status]) => status < 300).length).toBeGreaterThan(enforced.log.length * 0.8);
    expect(enforced.untouched).toBe(1);
  }, 120_000);

  it.each(['token', 'session', 'panel'])('retains the existing read scope for %s requests in observe mode', async (kind) => {
    process.env.TENANT_SCOPE_MODE = 'observe';
    const seeded = await seed();
    const call = clientFor(kind, seeded);

    expect(await call('GET', '/careless/find')).toEqual({ status: 200, data: [seeded.tenants[0].id] });
  });

  it.each(['token', 'session', 'panel'])('keeps careless handlers of %s requests inside the tenant', async (kind) => {
    process.env.TENANT_SCOPE_MODE = 'enforce';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seeded = await seed();
    const [own, other] = seeded.tenants;
    const call = clientFor(kind, seeded);
    expect((await call('GET', '/careless/find')).data).toEqual([own.id]);
    expect((await call('GET', '/careless/aggregate')).data).toEqual([own.id]);
    expect((await call('POST', '/careless/other', { tenantId: other.id })).status).toBe(403);
    expect((await call('POST', '/careless/other', { tenantId: own.id })).data).toEqual({ count: 1 });
    expect((await call('POST', '/careless/delete', { any: 1 })).data.deletedCount).toBe(1);
    expect(await common.Content.countDocuments({ tenantId: other.id })).toBe(1);
  });

  it('lets a user leave a tenant that is not the open one', async () => {
    process.env.TENANT_SCOPE_MODE = 'enforce';
    const seeded = await seed();
    const [own, other] = seeded.tenants;
    await common.Membership.create({ userId: new common.mongoose.Types.ObjectId(), tenantId: other.id, role: 'owner', status: 'active' });
    const call = clientFor('panel', seeded);
    expect((await call('POST', `/memberships/${other.membershipId}/leave`, { password: PASSWORD })).status).toBe(200);
    expect((await call('POST', `/memberships/${own.membershipId}/leave`, { password: PASSWORD })).status).toBe(400);
    const statuses = await common.Membership.find({ userId: seeded.user._id }).sort({ createdAt: 1 }).lean();
    expect(statuses.map((item) => item.status)).toEqual(['active', 'revoked']);
  });

  it('exports and restores through the extension facades inside a tenant request', async () => {
    process.env.TENANT_SCOPE_MODE = 'enforce';
    const { tenants: [own, other] } = await seed();
    const source = require('./lib/extensionSourceFacade').createExtensionSourceFacade();
    const restore = require('./lib/extensionRestoreFacade').createExtensionRestoreFacade();
    await tenantContext.run({ tenantId: own.id }, async () => {
      const contents = [];
      for await (const record of source.streamTenantBackupRecords({ tenantId: own.id })) if (record.collection === 'contents') contents.push(record.tenantId);
      expect(contents).toEqual([own.id]);
      expect(await restore.getTenant({ tenantId: other.id })).toMatchObject({ slug: 'beta' });
      expect(await restore.findPopulatedCollections({ tenantId: other.id, collections: ['contents'] })).toEqual(['contents']);
    });
  });

  it('keeps requests apart on a shared connection and in parallel', async () => {
    process.env.TENANT_SCOPE_MODE = 'enforce';
    const seeded = await seed();
    const [own, other] = seeded.tenants;
    const first = clientFor('token', seeded);
    const second = clientFor('token', { ...seeded, tenants: [other] });
    const results = await Promise.all(Array.from({ length: 60 }, (_, index) => (index % 2 ? second : first)('GET', '/careless/find')));
    results.forEach(({ data }, index) => expect(data).toEqual([index % 2 ? other.id : own.id]));
    expect(tenantContext.getTenantId()).toBe(null);
  });
});
