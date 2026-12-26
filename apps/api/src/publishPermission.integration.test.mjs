import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const uri = process.env.MONGODB_TEST_URI;
const TEST_ENV = {
  R2_BUCKET: 'test-media-bucket', R2_PUBLIC_DOMAIN: 'https://media.example.test', R2_S3_ENDPOINT: 'https://r2.example.test',
  R2_ACCESS_KEY: 'test-access-key', R2_SECRET_KEY: 'test-secret-key', JWT_SECRET: 'integration-secret-integration-secret',
  ALLOWED_HOSTS: 'localhost', STRICT_HOST_CHECK: 'false', REQUIRE_HTTPS: 'false', ORIGIN_PROTECTION_ENABLED: 'false',
};

describe.skipIf(!uri)('publish permission of API tokens with a real database', () => {
  const originalEnv = { ...process.env };
  let app;
  let common;

  beforeAll(async () => {
    const target = new URL(uri);
    if (!['127.0.0.1', 'localhost'].includes(target.hostname) || !target.pathname.startsWith('/ctxhub_test_')) throw new Error('Integration DB must be disposable and local');
    // Test files run in parallel, so this one has its own database.
    target.pathname += '_publish_permission';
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
    await ApiToken.create({ ...base, name: 'drafts', hash: hash('ctx_drafts'), canPublish: false });
    // As stored before the field existed.
    await ApiToken.collection.insertOne({ ...base, name: 'old', hash: hash('ctx_old'), revokedAt: null, createdAt: new Date() });
  });

  const call = async (token, method, url, payload) => {
    const response = await app.inject({ method, url: `/api${url}`, headers: { authorization: `Bearer ctx_${token}` }, payload });
    return { status: response.statusCode, ...(response.body ? response.json() : {}) };
  };
  const refused = { status: 403, error: 'PublishPermissionRequired' };

  it('lets a drafts-only token write drafts and nothing visitors see', async () => {
    const { content: draft } = await call('drafts', 'POST', '/contents', { title: 'Draft' });
    expect(draft.status).toBe('draft');
    expect((await call('drafts', 'PUT', `/contents/${draft._id}`, { title: 'Draft 2' })).content).toMatchObject({ title: 'Draft 2', status: 'draft' });

    for (const status of ['published', 'scheduled']) {
      const publishAt = '2030-01-01T00:00:00Z';
      expect((await call('drafts', 'POST', '/contents', { title: status, status, publishAt })).status).toBe(403);
      expect((await call('drafts', 'PUT', `/contents/${draft._id}`, { status, publishAt })).status).toBe(403);
    }
    expect(await common.Content.countDocuments({})).toBe(1);
    expect((await common.Content.findById(draft._id)).status).toBe('draft');
  });

  it('keeps live content out of reach, also when it goes live during the request', async () => {
    const { content: live } = await call('old', 'POST', '/contents', { title: 'Live', status: 'published' });
    for (const payload of [{ title: 'Changed' }, { status: 'draft' }, { status: 'archived' }]) {
      expect(await call('drafts', 'PUT', `/contents/${live._id}`, payload)).toMatchObject(refused);
    }
    expect(await call('drafts', 'DELETE', `/contents/${live._id}`)).toMatchObject({ status: 403 });

    const { content: draft } = await call('old', 'POST', '/contents', { title: 'Soon' });
    const update = common.Content.findOneAndUpdate.bind(common.Content);
    vi.spyOn(common.Content, 'findOneAndUpdate').mockImplementationOnce(async (...args) => {
      await common.Content.collection.updateOne({ _id: args[0]._id }, { $set: { status: 'published' } });
      return update(...args);
    });
    expect(await call('drafts', 'PUT', `/contents/${draft._id}`, { title: 'Too late' })).toMatchObject(refused);
    expect(await common.Content.findById(draft._id)).toMatchObject({ title: 'Soon', status: 'published' });
  });

  it('applies the same rule to collection entries', async () => {
    const fields = [{ key: 'title', type: 'string', required: true }];
    expect((await call('old', 'POST', '/collections', { key: 'items', name: { en: 'Items' }, fields })).status).toBe(201);
    const url = '/collections/items/entries';

    const { entry } = await call('drafts', 'POST', url, { data: { title: 'a' } });
    expect(entry.status).toBe('draft');
    expect((await call('drafts', 'PUT', `${url}/${entry._id}`, { data: { title: 'b' } })).entry.data.title).toBe('b');
    expect(await call('drafts', 'POST', url, { data: { title: 'c' }, status: 'published' })).toMatchObject(refused);
    expect(await call('drafts', 'PUT', `${url}/${entry._id}`, { data: { title: 'b' }, status: 'published' })).toMatchObject(refused);

    expect((await call('old', 'PUT', `${url}/${entry._id}`, { data: { title: 'b' }, status: 'published' })).entry.status).toBe('published');
    expect(await call('drafts', 'PUT', `${url}/${entry._id}`, { data: { title: 'd' } })).toMatchObject(refused);
  });
});
