import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

// Once a guard rejects a request, nothing else may run for it and the status code
// the guard chose must reach the client. This walks every registered route.

const require = createRequire(import.meta.url);
const common = require('@contexthub/common');
const localRedis = require('./lib/localRedis');
const tokenBlacklist = require('./services/tokenBlacklist');
const AuthService = require('./services/authService');
const roleService = require('./services/roleService');
const formService = require('./services/formService');
const googleIdentity = require('./services/googleOAuth');

const TENANT_ID = '64b000000000000000000001';
const USER_ID = '64b0000000000000000000aa';
const ORIGIN = 'https://admin.example.test';
const TEST_ENV = {
  R2_BUCKET: 'test-media-bucket',
  R2_PUBLIC_DOMAIN: 'https://media.example.test',
  R2_S3_ENDPOINT: 'https://r2.example.test',
  R2_ACCESS_KEY: 'test-access-key',
  R2_SECRET_KEY: 'test-secret-key',
  JWT_SECRET: 'rejected-requests-test-secret-0123456789',
  ADMIN_URL: ORIGIN,
  ACCOUNT_BILLING_ENABLED: 'true',
};

const rateLimitStore = class {
  incr(_key, callback) { callback(null, { current: 1, ttl: 1000 }); }
  child() { return this; }
};

const routes = [];
let trace;
let stubHandlers = true;
let state;

// Records each preHandler and handler call that starts after the first send.
function watch(label, fn) {
  const enter = () => { if (trace?.sent) trace.ranAfterSend.push(label); };
  return fn.length >= 3
    ? function watched(request, reply, done) { enter(); return fn.call(this, request, reply, done); }
    : function watched(request, reply) { enter(); return fn.call(this, request, reply); };
}

function instrument(app) {
  app.addHook('onRoute', (route) => {
    route.preHandler = [route.preHandler].flat().filter(Boolean)
      .map((fn, index) => watch(`preHandler ${index}`, fn));
    const { handler } = route;
    route.handler = watch('handler', function routeHandler(request, reply) {
      return stubHandlers ? Promise.resolve({ ok: true }) : handler.call(this, request, reply);
    });
    // Schema errors are answered before the guards; they are not under test here.
    route.schema = undefined;
    for (const method of [route.method].flat()) {
      if (method !== 'HEAD' && method !== 'OPTIONS' && route.url.startsWith('/api/')) {
        routes.push({ method, url: route.url });
      }
    }
  });
  app.addHook('onSend', async (_request, reply, payload) => {
    if (trace && !trace.sent) trace.sent = { status: reply.statusCode, body: String(payload ?? '') };
    return payload;
  });
  return app;
}

const chain = (value) => {
  const query = {
    select: () => query,
    lean: () => query,
    then: (...args) => Promise.resolve(value()).then(...args),
  };
  return query;
};

let app;
let cookie;
let csrf;

async function send({ method, url }, headers = {}, payload = {}) {
  trace = { sent: null, ranAfterSend: [] };
  const path = url.replace(/:[A-Za-z]+/g, USER_ID).replace('*', 'x');
  const response = await app.inject({
    method,
    url: path,
    headers,
    ...(method === 'GET' ? {} : { payload }),
  });
  // Leave room for anything that would still run after the response.
  await new Promise((resolve) => setImmediate(resolve));
  const result = { ...trace, status: response.statusCode, body: response.body, setCookie: response.headers['set-cookie'] };
  trace = null;
  return result;
}

const session = () => ({ cookie, origin: ORIGIN, 'x-csrf-token': csrf });
const apiToken = () => ({ authorization: 'Bearer ctx_test' });

beforeAll(async () => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  common.mongoose.set('bufferCommands', false);

  // Route hooks only see routes registered after them, so join in at app creation.
  const originalFastify = require('fastify');
  const fastifyModule = require.cache[require.resolve('fastify')];
  fastifyModule.exports = Object.assign((options) => instrument(originalFastify({ ...options, logger: false })), originalFastify);
  try {
    app = await require('./server')({ pluginEntries: [], rateLimitStore });
  } finally {
    fastifyModule.exports = originalFastify;
  }
  await app.ready();

  const { getSessionCookieName } = require('./services/sessionSecurity');
  csrf = 'csrf-value';
  const token = app.jwt.sign({ sub: USER_ID, tenantId: TENANT_ID, tokenVersion: 0, jti: 'session', csrf });
  cookie = `${getSessionCookieName()}=${token}`;
});

beforeEach(() => {
  stubHandlers = true;
  state = {
    user: { _id: USER_ID, status: 'active', isEmailVerified: true, emailVerifiedAt: new Date(), tokenVersion: 0 },
    tenant: { _id: TENANT_ID, status: 'active' },
    pastDue: null,
    scopes: ['read', 'write', 'delete'],
    quota: null,
  };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(common.User, 'findOne').mockImplementation(() => chain(() => state.user));
  vi.spyOn(common.User, 'findById').mockImplementation(() => chain(() => state.user));
  vi.spyOn(common.Tenant, 'findById').mockImplementation(() => chain(() => state.tenant));
  vi.spyOn(common.Membership, 'findOne').mockImplementation(() => chain(() => ({ role: 'owner', status: 'active' })));
  vi.spyOn(common.BillingSubscription, 'findOne').mockImplementation(() => chain(() => state.pastDue));
  vi.spyOn(common.ApiToken, 'findOne').mockImplementation(() => chain(() => ({
    _id: 'token', tenantId: TENANT_ID, role: 'owner', scopes: state.scopes, canPublish: state.canPublish, createdBy: USER_ID, lastAuditAt: new Date(),
  })));
  vi.spyOn(roleService, 'resolveRole').mockResolvedValue(null);
  vi.spyOn(tokenBlacklist, 'isJtiRevoked').mockImplementation(async () => Boolean(state.revoked));
  vi.spyOn(localRedis, 'isEnabled').mockReturnValue(true);
  vi.spyOn(localRedis, 'getRequestLimitFlag').mockImplementation(async () => state.quota);
  vi.spyOn(AuthService.prototype, 'getInvitationPreview').mockResolvedValue({ requiresAuthentication: true });
});

afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await app?.close();
  vi.unstubAllEnvs();
});

const exceeded = { exceeded: true, limit: 1, usage: 2, periodKey: '2026-12' };
const SCENARIOS = [
  { name: 'no session', status: 401, error: 'Authentication required', headers: () => ({ 'x-tenant-id': TENANT_ID }), atLeast: 150 },
  { name: 'an invalid session', status: 401, error: 'Authentication failed', headers: () => ({ cookie: cookie.replace(/=.*/, '=invalid') }), atLeast: 150 },
  { name: 'a revoked session', status: 401, error: 'Session expired', headers: session, set: { revoked: true }, atLeast: 150 },
  { name: 'a missing CSRF token', status: 403, error: 'InvalidCsrfToken', headers: () => ({ cookie, origin: ORIGIN }), atLeast: 80 },
  { name: 'a disabled account', status: 403, error: 'AccountDisabled', headers: session, user: { status: 'inactive' }, atLeast: 150 },
  { name: 'an unverified email', status: 403, error: 'EmailVerificationRequired', headers: session, user: { isEmailVerified: false }, atLeast: 150 },
  { name: 'a suspended tenant', status: 403, error: 'TenantUnavailable', headers: session, set: { tenant: { _id: TENANT_ID, status: 'suspended' } }, atLeast: 100 },
  { name: 'an unknown tenant', status: 404, error: 'TenantNotFound', headers: session, set: { tenant: null }, atLeast: 100 },
  { name: 'overdue billing', status: 402, error: 'BillingWriteRestricted', headers: session, set: { pastDue: { _id: 'subscription' } }, atLeast: 60 },
  { name: 'a suspended tenant (API token)', status: 403, error: 'TenantUnavailable', headers: apiToken, set: { tenant: { _id: TENANT_ID, status: 'suspended' } }, atLeast: 100 },
  { name: 'an exhausted quota (API token)', status: 429, error: 'RequestLimitExceeded', headers: apiToken, set: { quota: exceeded }, atLeast: 100 },
  { name: 'a disabled token owner (API token)', status: 403, error: 'AccountDisabled', headers: apiToken, user: { status: 'inactive' }, atLeast: 100 },
  { name: 'overdue billing (API token)', status: 402, error: 'BillingWriteRestricted', headers: apiToken, set: { pastDue: { _id: 'subscription' } }, atLeast: 60 },
  { name: 'an exhausted quota (public routes)', status: 429, error: 'RequestLimitExceeded', headers: () => ({ 'x-tenant-id': TENANT_ID }), set: { quota: exceeded }, atLeast: 5 },
];

describe('rejected requests', () => {
  it.each(SCENARIOS)('stops every route after $name', async ({ status, error, headers, set, user, atLeast }) => {
    Object.assign(state, set);
    Object.assign(state.user, user);
    const problems = [];
    let rejected = 0;
    for (const route of routes) {
      const result = await send(route, headers());
      const expected = result.sent?.body.includes(`"error":"${error}"`);
      if (expected) rejected += 1;
      if (result.ranAfterSend.length
        || result.status !== result.sent?.status
        || (expected && result.status !== status)) {
        problems.push({ ...route, status: result.status, sent: result.sent?.status, ran: result.ranAfterSend });
      }
    }
    expect(problems).toEqual([]);
    // Guards against the walk silently testing nothing.
    expect(rejected).toBeGreaterThanOrEqual(atLeast);
  }, 30000);
});

describe('an API token without the publish permission', () => {
  const isWrite = ({ method }) => !['GET', 'HEAD', 'OPTIONS'].includes(method);
  const reached = async (canPublish) => {
    state.canPublish = canPublish;
    const urls = [];
    for (const route of routes.filter(isWrite)) {
      const result = await send(route, apiToken());
      if (result.status === 200) urls.push(`${route.method} ${route.url}`);
      expect(result.ranAfterSend).toEqual([]);
    }
    return urls;
  };

  it('reaches only the writes that check for drafts themselves', async () => {
    const withPermission = await reached(true);
    const withoutPermission = await reached(false);
    // Public and internal endpoints do not look at the token at all.
    const withoutToken = (url) => /^\w+ \/api\/(public|auth|cron|edge|billing|api-usage-sync)\//.test(url);

    expect(withoutPermission.filter((url) => !withoutToken(url)).sort()).toEqual([
      'POST /api/collections/:key/entries',
      'POST /api/contents',
      'PUT /api/collections/:key/entries/:id',
      'PUT /api/contents/:id',
    ]);
    expect(withPermission.length).toBeGreaterThan(withoutPermission.length + 30);
  }, 30000);

  it('keeps the permission for tokens created before it existed', async () => {
    state.canPublish = undefined;
    expect((await send({ method: 'DELETE', url: '/api/contents/:id' }, apiToken())).status).toBe(200);
  });
});

describe('handlers that authenticate on their own', () => {
  beforeEach(() => { stubHandlers = false; });

  it.each([
    ['GET', '/api/public/forms/:slug', 'getBySlug'],
    ['POST', '/api/public/forms/:formId/submit', 'getById'],
  ])('%s %s does not touch the form once the quota is exhausted', async (method, url, lookup) => {
    expect(routes).toContainEqual({ method, url });
    const read = vi.spyOn(formService, lookup).mockResolvedValue({ status: 'published' });
    const write = vi.spyOn(formService, 'submitResponse').mockResolvedValue({});
    state.quota = exceeded;
    const result = await send({ method, url }, apiToken(), { data: { name: 'x' } });
    expect(result.status).toBe(429);
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('does not start linking a Google account without a session', async () => {
    const begin = vi.spyOn(googleIdentity, 'begin').mockResolvedValue('https://accounts.example.test');
    const result = await send({ method: 'GET', url: '/api/auth/google/start?mode=link' });
    expect(result.status).toBe(401);
    expect(begin).not.toHaveBeenCalled();
  });

  it.each([
    ['an active account', {}],
    ['a disabled account', { status: 'inactive' }],
    ['an unverified email', { isEmailVerified: false }],
  ])('signs out %s and revokes its session', async (_name, user) => {
    Object.assign(state.user, user);
    const revoke = vi.spyOn(AuthService.prototype, 'revokeToken').mockResolvedValue({ success: true });
    vi.spyOn(AuthService.prototype, 'logActivity').mockResolvedValue();
    const result = await send({ method: 'POST', url: '/api/auth/logout' }, session());
    expect(result.status).toBe(200);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('rejects sign-out with an older token version without changing session state', async () => {
    state.user.tokenVersion = 1;
    const revoke = vi.spyOn(AuthService.prototype, 'revokeToken').mockResolvedValue({ success: true });
    const logActivity = vi.spyOn(AuthService.prototype, 'logActivity').mockResolvedValue();

    const result = await send({ method: 'POST', url: '/api/auth/logout' }, session());

    expect(result.status).toBe(401);
    expect(JSON.parse(result.body).error).toBe('Session expired');
    expect(revoke).not.toHaveBeenCalled();
    expect(logActivity).not.toHaveBeenCalled();
    expect(result.setCookie).toBeUndefined();
  });

  it('does not revoke a session when the sign-out request is rejected', async () => {
    const revoke = vi.spyOn(AuthService.prototype, 'revokeToken').mockResolvedValue({ success: true });
    const result = await send({ method: 'POST', url: '/api/auth/logout' }, { cookie, origin: ORIGIN });
    expect(result.status).toBe(403);
    expect(revoke).not.toHaveBeenCalled();
  });
});
