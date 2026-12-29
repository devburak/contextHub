import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const uri = process.env.MONGODB_TEST_URI;
const TEST_ENV = {
  R2_BUCKET: 'test-media-bucket', R2_PUBLIC_DOMAIN: 'https://media.example.test', R2_S3_ENDPOINT: 'https://r2.example.test',
  R2_ACCESS_KEY: 'test-access-key', R2_SECRET_KEY: 'test-secret-key', JWT_SECRET: 'integration-secret-integration-secret',
  ALLOWED_HOSTS: 'localhost', STRICT_HOST_CHECK: 'false', REQUIRE_HTTPS: 'false', ORIGIN_PROTECTION_ENABLED: 'false',
  TENANT_SCOPE_MODE: 'enforce', SMTP_SECRET_KEY: 'integration-smtp-secret-0123456789',
};

describe.skipIf(!uri)('brand profile with a real database', () => {
  const originalEnv = { ...process.env };
  let app;
  let common;
  let tenant;

  beforeAll(async () => {
    const target = new URL(uri);
    if (!['127.0.0.1', 'localhost'].includes(target.hostname) || !target.pathname.startsWith('/ctxhub_test_')) throw new Error('Integration DB must be disposable and local');
    target.pathname += '_brand';
    Object.assign(process.env, TEST_ENV);
    common = require('@contexthub/common');
    await common.mongoose.connect(target.toString(), { serverSelectionTimeoutMS: 3000 });
    vi.spyOn(require('@aws-sdk/client-s3').S3Client.prototype, 'send').mockResolvedValue({});
    app = await require('./server')({
      pluginEntries: [],
      rateLimitStore: class { incr(key, callback) { callback(null, { current: 1, ttl: 1000 }); } child() { return this; } },
    });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
    if (common?.mongoose.connection.readyState === 1) await common.mongoose.connection.dropDatabase();
    await common?.mongoose.disconnect();
    process.env = originalEnv;
  });

  beforeEach(async () => {
    const { mongoose, Tenant, ApiToken, SubscriptionPlan } = common;
    const collections = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray();
    await Promise.all(collections.map(({ name }) => mongoose.connection.db.collection(name).deleteMany({})));
    await SubscriptionPlan.create({ slug: 'free', name: 'Free', price: 0, billingType: 'fixed', userLimit: 5, ownerLimit: 5 });
    await require('./services/roleService').ensureSystemRoles();
    tenant = await Tenant.create({ name: 'alpha', slug: 'alpha', status: 'active', plan: 'free' });
    for (const [role, scopes] of [['owner', ['read', 'write', 'delete']], ['viewer', ['read']]]) {
      await ApiToken.create({
        tenantId: tenant._id, name: role, role, scopes, hash: crypto.createHash('sha256').update(`ctx_${role}`).digest('hex'),
      });
    }
  });

  const call = (method, url, payload, role = 'owner') =>
    app.inject({ method, url: `/api${url}`, headers: { authorization: `Bearer ctx_${role}` }, payload });
  const save = (branding, role) => call('PUT', '/tenant-settings', { branding }, role);
  const events = () => common.mongoose.connection.db.collection('DomainEvents').find({ type: 'tenantSettings.updated' }).sort({ sequence: 1 }).toArray();
  const addImage = async (name) => (await call('POST', '/media/external', { url: `https://images.example.test/${name}.png`, title: name })).json();

  it('answers exactly as before for a tenant that only has the old fields', async () => {
    await common.mongoose.connection.db.collection('tenantsettings').insertOne({
      tenantId: tenant._id, branding: { siteName: 'Old', logoUrl: '/logo.png', primaryColor: 'navy' }, metadata: { a: 1 },
    });
    const body = (await call('GET', '/tenant/info', undefined, 'viewer')).json();
    expect(body.metadata).toEqual({ a: 1 });
    expect(body.branding).toMatchObject({
      name: 'alpha', siteName: 'Old', logo: null, logoUrl: '/logo.png', favicon: null, faviconUrl: null,
      primaryColor: 'navy', secondaryColor: null, description: null,
    });
    // A client that sends back what it read must keep working.
    const { settings } = (await call('GET', '/tenant-settings')).json();
    expect((await call('PUT', '/tenant-settings', settings)).statusCode).toBe(200);
    expect((await call('GET', '/tenant-settings')).json().settings.branding).toEqual(settings.branding);
  });

  it('links images, reports the change once and survives their deletion', async () => {
    const created = await addImage('logo');
    const id = String((created.media || created)._id);
    await common.Media.updateOne({ _id: id }, { $set: { mimeType: 'image/png' } });
    const saved = await save({ siteName: 'Alpha', voice: 'Friendly', images: { logo: id, favicon: id }, organization: { address: { country: 'TR' } } });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().settings.branding.images).toMatchObject({ logo: id, icon: null });
    expect(saved.json().settings.brandImages.logo.url).toContain('logo.png');

    const info = await call('GET', '/tenant/info', undefined, 'viewer');
    expect(info.headers['x-edge-cache']).toBe('public');
    expect(info.body).not.toContain('Friendly');
    expect(info.json().branding).toMatchObject({ siteName: 'Alpha', organization: { address: { country: 'TR' } } });
    expect(info.json().branding.logoUrl).toBe(info.json().branding.images.logo.url);
    expect(info.json().branding.faviconUrl).toContain('logo.png');
    const voice = await call('GET', '/tenant/brand-voice', undefined, 'viewer');
    expect(voice.json()).toEqual({ voice: 'Friendly' });
    expect(voice.headers['x-edge-cache']).toBeUndefined();

    await save({ siteName: 'Alpha' });
    expect((await events()).map(({ payload }) => payload.changed)).toEqual([['branding']]);

    expect((await call('DELETE', `/media/${id}`)).statusCode).toBeLessThan(300);
    await vi.waitFor(async () => expect(await events()).toHaveLength(2));
    expect((await call('GET', '/tenant/info')).json().branding).toMatchObject({ logoUrl: null, images: { logo: null } });
    expect((await save({ siteName: 'Alpha 2', images: { logo: id } })).statusCode).toBe(200);
  });

  it('serves the same public branding separately without tenant metadata or voice', async () => {
    await save({ siteName: 'Example brand', voice: 'Private writing guidance' });
    const info = await call('GET', '/tenant/info', undefined, 'viewer');
    const brand = await call('GET', '/tenant/brand', undefined, 'viewer');
    expect(brand.statusCode).toBe(200);
    expect(brand.json()).toEqual({ branding: info.json().branding });
    expect(brand.json().branding).toMatchObject({ siteName: 'Example brand' });
    expect(brand.body).not.toContain('Private writing guidance');
    const anonymous = await app.inject({
      method: 'GET', url: '/api/tenant/brand', headers: { 'x-tenant-id': String(tenant._id) },
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it('restores only the brand profile, keeps existing settings, and ignores unavailable media', async () => {
    const { mongoose } = common;
    const facade = require('./lib/extensionRestoreFacade').createExtensionRestoreFacade();
    const settings = mongoose.connection.db.collection('tenantsettings');
    await settings.insertOne({
      tenantId: tenant._id,
      smtp: { host: 'smtp.example.test', password: 'unchanged-test-value' },
      metadata: { local: true },
    });
    const image = await addImage('restored-logo');
    const logo = new mongoose.Types.ObjectId((image.media || image)._id);
    await common.Media.updateOne({ _id: logo }, { $set: { mimeType: 'image/png' } });
    const foreign = new mongoose.Types.ObjectId();
    await common.Media.collection.insertOne({
      _id: foreign, tenantId: new mongoose.Types.ObjectId(), status: 'active', mimeType: 'image/png',
      url: 'https://images.example.test/foreign.png',
    });
    const branding = {
      siteName: 'Restored', primaryColor: 'navy', logoUrl: '/old-logo.png', voice: 'Friendly',
      images: { logo: { $oid: String(logo) }, favicon: { $oid: String(foreign) } },
    };
    const target = { tenantId: String(tenant._id), branding };
    expect(await facade.inspectTenantBranding(target)).toEqual({ available: true, exists: false });
    expect(await settings.findOne({ tenantId: tenant._id })).not.toHaveProperty('branding');
    expect(await facade.restoreTenantBranding(target)).toEqual({ restored: true, omittedImages: 1 });
    expect(await settings.findOne({ tenantId: tenant._id })).toMatchObject({
      branding: { siteName: 'Restored', primaryColor: 'navy', logoUrl: '/old-logo.png', voice: 'Friendly', images: { logo } },
      smtp: { host: 'smtp.example.test', password: 'unchanged-test-value' },
      metadata: { local: true },
    });
    expect(await facade.restoreTenantBranding({ ...target, branding: { siteName: 'Second backup' } }))
      .toEqual({ restored: false, reason: 'existing' });
    expect((await call('GET', '/tenant/brand', undefined, 'viewer')).json().branding).toMatchObject({
      siteName: 'Restored', images: { favicon: null },
    });
    expect((await events()).map(({ payload }) => payload.changed)).toEqual([['branding']]);
  });

  it('names the changed sections without their values', async () => {
    await call('PUT', '/tenant-settings', { smtp: { host: 'mail.example.test', password: 'hidden-value' }, metadata: { a: 1 } });
    const [event] = await events();
    expect(event.payload.changed).toEqual(['smtp', 'metadata']);
    expect(JSON.stringify(event)).not.toMatch(/hidden-value|mail\.example/);
  });

  it('rejects bad values, images of other tenants and callers without permission', async () => {
    const bad = await save({ siteName: 'New', primaryColor: 'red' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'InvalidBranding', field: 'primaryColor', reason: 'color' });
    expect((await call('GET', '/tenant-settings')).json().settings.branding.siteName).toBe('');

    const { mongoose } = common;
    const { insertedId } = await mongoose.connection.db.collection('media').insertOne({
      tenantId: new mongoose.Types.ObjectId(), status: 'active', mimeType: 'image/png', url: 'https://images.example.test/other.png', key: 'other',
    });
    expect((await save({ images: { logo: String(insertedId) } })).json()).toMatchObject({ field: 'images.logo', reason: 'media' });
    expect((await save({ siteName: 'X' }, 'viewer')).statusCode).toBe(403);
    expect(await events()).toEqual([]);
  });
});
