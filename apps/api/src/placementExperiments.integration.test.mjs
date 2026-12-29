import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const uri = process.env.MONGODB_TEST_URI;
const TEST_ENV = {
  R2_BUCKET: 'test-media-bucket', R2_PUBLIC_DOMAIN: 'https://media.example.test', R2_S3_ENDPOINT: 'https://r2.example.test',
  R2_ACCESS_KEY: 'test-access-key', R2_SECRET_KEY: 'test-secret-key', JWT_SECRET: 'integration-secret-integration-secret',
  ALLOWED_HOSTS: 'localhost', STRICT_HOST_CHECK: 'false', REQUIRE_HTTPS: 'false', ORIGIN_PROTECTION_ENABLED: 'false',
};

describe.skipIf(!uri)('campaign experiments with a real database', () => {
  const originalEnv = { ...process.env };
  let app;
  let common;
  let tenantId;

  beforeAll(async () => {
    const target = new URL(uri);
    if (!['127.0.0.1', 'localhost'].includes(target.hostname) || !target.pathname.startsWith('/ctxhub_test_')) throw new Error('Integration DB must be disposable and local');
    // Test files run in parallel, so this one has its own database.
    target.pathname += '_placement_experiments';
    Object.assign(process.env, TEST_ENV);
    common = require('@contexthub/common');
    await common.mongoose.connect(target.toString(), { serverSelectionTimeoutMS: 3000 });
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
    const tenant = await Tenant.create({ name: 'alpha', slug: 'alpha', status: 'active', plan: 'free', createdAt: new Date('2020-01-01') });
    const base = { tenantId: tenant._id, role: 'editor', scopes: ['read', 'write'] };
    const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
    await ApiToken.create({ ...base, name: 'editor', hash: hash('ctx_editor') });
    tenantId = tenant._id.toString();
  });

  const call = async (method, url, payload, headers = { authorization: 'Bearer ctx_editor' }) => {
    const response = await app.inject({ method, url: `/api${url}`, headers, payload });
    return { code: response.statusCode, body: response.json() };
  };
  const variant = (name, fields) => ({ name, status: 'active', contentType: 'text', payload: { title: name }, ...fields });

  it('keeps variant ids, goals and results when the campaign is saved again', async () => {
    const goals = [{ name: 'Kayıt', type: 'ctaClick', value: 1 }];
    const created = await call('POST', '/placements', {
      slug: 'popup', name: 'Popup', experiences: [variant('A', { conversions: { enabled: true, goals } }), variant('B')],
    });
    expect(created.code).toBe(201);
    const ids = created.body.experiences.map(({ _id }) => _id);
    const event = { placementId: created.body._id, experienceId: ids[1], type: 'impression', sessionId: 's', path: '/' };
    expect((await call('POST', '/public/placements/events/batch', { events: [event] }, { 'x-tenant-id': tenantId })).code).toBe(200);

    // The panel sends back the whole record it has read
    const saved = await call('PUT', `/placements/${created.body._id}`, { ...created.body, name: 'Popup 2' });
    expect(saved.code).toBe(200);
    expect(saved.body.experiences.map(({ _id }) => _id)).toEqual(ids);
    expect(saved.body.experiences[0].conversions.goals).toMatchObject(goals);

    const paused = await call('PUT', `/placements/${created.body._id}/experiences/${ids[0]}`, { weight: 0 });
    expect(paused.body).toMatchObject({ _id: ids[0], weight: 0, status: 'active', name: 'A' });

    const report = await call('GET', `/placements/${created.body._id}/ab-test`);
    expect(report.body).toMatchObject({ winner: null, result: { status: 'single_variant' }, totalImpressions: 1 });

    const decided = await call('POST', '/public/placements/decide', { placement: 'popup', context: { path: '/', sessionId: 's' } }, { 'x-tenant-id': tenantId });
    expect(decided.body.experienceId).toBe(ids[1]);

    const stored = await common.PlacementEvent.collection.findOne({});
    expect(stored.expiresAt - stored.timestamp).toBeGreaterThan(89 * 24 * 60 * 60 * 1000);
  });
});
