import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const uri = process.env.MONGODB_TEST_URI;
const SECRET = 'edge-cache-integration-secret-0123456789';
const FREE_LIMIT = 10000;
const TEST_ENV = {
  R2_BUCKET: 'test-media-bucket', R2_PUBLIC_DOMAIN: 'https://media.example.test', R2_S3_ENDPOINT: 'https://r2.example.test',
  R2_ACCESS_KEY: 'test-access-key', R2_SECRET_KEY: 'test-secret-key', JWT_SECRET: 'integration-secret-integration-secret',
  ALLOWED_HOSTS: 'localhost', STRICT_HOST_CHECK: 'false', REQUIRE_HTTPS: 'false', ORIGIN_PROTECTION_ENABLED: 'false',
  CF_EDGE_CACHE_PURGE_SECRET: SECRET,
};

describe.skipIf(!uri)('edge cache and usage with a real database', () => {
  const originalEnv = { ...process.env };
  let app;
  let common;
  let apiUsageService;
  let tenant;
  let token;

  beforeAll(async () => {
    const target = new URL(uri);
    if (!['127.0.0.1', 'localhost'].includes(target.hostname) || !target.pathname.startsWith('/ctxhub_test_')) throw new Error('Integration DB must be disposable and local');
    // Test files run in parallel, so this one has its own database.
    target.pathname += '_edge_cache';
    Object.assign(process.env, TEST_ENV);
    common = require('@contexthub/common');
    apiUsageService = require('./services/apiUsageService');
    await common.mongoose.connect(target.toString(), { serverSelectionTimeoutMS: 3000 });
    await common.ApiUsage.init();
    app = await require('./server')({
      pluginEntries: [],
      rateLimitStore: class { incr(key, callback) { callback(null, { current: 1, ttl: 1000 }); } child() { return this; } },
    });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (common?.mongoose.connection.readyState === 1) await common.mongoose.connection.dropDatabase();
    await common?.mongoose.disconnect();
    process.env = originalEnv;
  });

  beforeEach(async () => {
    const { mongoose, Tenant, ApiToken, SubscriptionPlan } = common;
    await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
    await SubscriptionPlan.create({ slug: 'free', name: 'Free', price: 0, billingType: 'fixed', userLimit: 5, ownerLimit: 5 });
    await require('./services/roleService').ensureSystemRoles();
    tenant = await Tenant.create({ name: 'alpha', slug: 'alpha', status: 'active', plan: 'free', createdAt: new Date('2020-01-01') });
    token = await ApiToken.create({
      tenantId: tenant._id, name: 'alpha', role: 'owner', scopes: ['read', 'write', 'delete'],
      hash: crypto.createHash('sha256').update('ctx_alpha').digest('hex'),
    });
  });

  afterEach(() => vi.restoreAllMocks());

  const report = (payload, authorization = `Bearer ${SECRET}`) =>
    app.inject({ method: 'POST', url: '/api/edge/usage', headers: { authorization }, payload });
  const call = (method, url, payload) =>
    app.inject({ method, url: `/api${url}`, headers: { authorization: 'Bearer ctx_alpha' }, payload });
  const usage = () => common.ApiUsage.find({ tenantId: tenant._id }).sort({ periodKey: 1 }).lean();

  it('adds reported totals once, next to the usage the API counted itself', async () => {
    const period = apiUsageService.getFourHourPeriod(new Date());
    const body = (calls) => ({ tenantId: String(tenant._id), periods: [{ periodKey: period.periodKey, calls }] });

    expect((await report(body(5))).json().quota).toMatchObject({ limit: FREE_LIMIT, usage: 5, exceeded: false });
    await common.ApiUsage.updateOne({ tenantId: tenant._id, periodKey: period.periodKey }, { $inc: { totalCalls: 10 } });
    await report(body(5));
    expect((await report(body(8))).json().quota.usage).toBe(18);
    // A late report must not take anything back.
    await report(body(6));

    const [row] = await usage();
    expect(row).toMatchObject({ totalCalls: 18, edgeCalls: 8, period: '4hour' });
    expect(row.startDate).toEqual(period.startDate);
    expect(row.endDate).toEqual(period.endDate);
  });

  it('keeps every call when reports and the usage sync write at the same time', async () => {
    const { periodKey, startDate, endDate } = apiUsageService.getFourHourPeriod(new Date());
    const sync = () => common.ApiUsage.findOneAndUpdate(
      { tenantId: tenant._id, period: '4hour', periodKey },
      { $inc: { totalCalls: 1 }, $set: { startDate, endDate } },
      { upsert: true }
    );
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => (index % 2
      ? sync().catch((error) => { if (error.code !== 11000) throw error; return sync(); })
      : report({ tenantId: String(tenant._id), periods: [{ periodKey, calls: index + 1 }] }))));
    results.filter((item) => item?.statusCode).forEach((item) => expect(item.statusCode).toBe(200));
    expect((await usage()).map(({ totalCalls, edgeCalls }) => ({ totalCalls, edgeCalls }))).toEqual([{ totalCalls: 29, edgeCalls: 19 }]);
  });

  it('reports a used up quota and records when a token was used', async () => {
    const { periodKey } = apiUsageService.getFourHourPeriod(new Date());
    const lastUsedAt = Date.now() - 1000;
    const response = await report({
      tenantId: String(tenant._id), periods: [{ periodKey, calls: FREE_LIMIT }], tokens: [{ id: String(token._id), lastUsedAt }],
    });
    expect(response.json().quota).toMatchObject({ usage: FREE_LIMIT, exceeded: true });
    expect((await common.ApiToken.findById(token._id)).lastUsedAt.getTime()).toBe(lastUsedAt);
  });

  it('rejects callers without the secret, bad input and unknown tenants', async () => {
    const valid = { tenantId: String(tenant._id), periods: [] };
    expect((await report(valid, 'Bearer wrong')).statusCode).toBe(401);
    expect((await report(valid, 'Bearer ctx_alpha')).statusCode).toBe(401);
    expect((await report({ ...valid, periods: [{ periodKey: '2026-02-30T00', calls: 1 }] })).statusCode).toBe(400);
    expect((await report({ ...valid, periods: [{ periodKey: '2026-02-03T01', calls: 1 }] })).statusCode).toBe(400);
    expect((await report({ ...valid, tenantId: 'x' })).statusCode).toBe(400);

    const unknown = await report({ tenantId: '64b0000000000000000000ff', periods: [{ periodKey: '2026-02-03T00', calls: 1 }] });
    expect(unknown.json()).toEqual({ quota: null });
    expect(await common.ApiUsage.countDocuments({})).toBe(0);

    process.env.CF_EDGE_CACHE_PURGE_SECRET = '';
    expect((await report(valid, 'Bearer ')).statusCode).toBe(404);
    process.env.CF_EDGE_CACHE_PURGE_SECRET = SECRET;
  });

  it('marks published reads and never drafts', async () => {
    const mark = async (url) => {
      const response = await call('GET', url);
      expect(response.statusCode, url).toBe(200);
      return response.headers['x-edge-cache'];
    };
    const create = async (slug, status) => (await call('POST', '/contents', { title: slug, slug, status })).json().content._id;
    const publishedId = await create('live', 'published');
    const draftId = await create('hidden', 'draft');
    const { category } = (await call('POST', '/categories', { name: 'News' })).json();

    for (const url of ['/contents?status=published', `/contents/${publishedId}`, '/contents/slug/live',
      '/contents/archive/statistics', '/categories', `/categories/${category._id}`, '/tags', '/tenant/info']) {
      expect(await mark(url), url).toBe('public');
    }
    for (const url of ['/contents', '/contents?limit=1', '/contents?status=draft', '/contents?status=archived', '/contents?status=published,draft', `/contents/${draftId}`, '/contents/slug/hidden',
      '/contents/archive/statistics?status=draft', '/media']) {
      expect(await mark(url), url).toBeUndefined();
    }
    expect((await call('GET', '/contents/slug/missing')).headers['x-edge-cache']).toBeUndefined();
  });

  it('keeps the cache for drafts but purges whenever published content is involved', async () => {
    const purgeService = require('./services/edgeCachePurgeService');
    vi.spyOn(purgeService, 'isEnabled').mockReturnValue(true);
    const purge = vi.spyOn(purgeService, 'purgeTenantCache').mockResolvedValue({});
    const purges = async (method, url, payload) => {
      purge.mockClear();
      const response = await call(method, url, payload);
      expect(response.statusCode, `${method} ${url}`).toBeLessThan(300);
      await new Promise((resolve) => { setTimeout(resolve, 150); });
      return [purge.mock.calls.length, response.json().content?._id];
    };
    const [created, id] = await purges('POST', '/contents', { title: 'One', slug: 'one' });
    expect(created).toBe(0);
    for (const [payload, expected] of [
      [{ title: 'One again' }, 0], [{ status: 'published' }, 1], [{ title: 'Live edit' }, 1],
      [{ status: 'draft' }, 1], [{ slug: 'two' }, 0], [{ status: 'published' }, 1], [{ status: 'archived' }, 1],
    ]) {
      expect((await purges('PUT', `/contents/${id}`, payload))[0], JSON.stringify(payload)).toBe(expected);
    }
    expect((await purges('DELETE', `/contents/${id}`))[0]).toBe(1);
    expect((await purges('POST', '/contents', { title: 'Now', slug: 'now', status: 'published' }))[0]).toBe(1);
  });

  it('asks for a purge after categories, tags, galleries and contents change', async () => {
    const purgeService = require('./services/edgeCachePurgeService');
    vi.spyOn(purgeService, 'isEnabled').mockReturnValue(true);
    const purge = vi.spyOn(purgeService, 'purgeTenantCache').mockResolvedValue({});
    for (const [url, payload] of [
      ['/categories', { name: 'News' }], ['/tags', { title: 'Tag' }], ['/galleries', { title: 'Gallery' }],
      ['/contents', { title: 'One', slug: 'one', status: 'published' }],
    ]) {
      purge.mockClear();
      expect((await call('POST', url, payload)).statusCode).toBe(201);
      await vi.waitFor(() => expect(purge).toHaveBeenCalledWith(String(tenant._id)));
    }
  });
});
