import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const Fastify = require('fastify');
const { Membership, Tenant, User } = require('@contexthub/common');
const localRedisClient = require('../lib/localRedis');
const roleService = require('../services/roleService');
const tokenBlacklist = require('../services/tokenBlacklist');
const { DEFAULT_SUBSCRIPTION_PLANS } = require('../lib/defaultSubscriptionPlans');
const { authenticate } = require('./auth');
const { getSessionCookieName } = require('../services/sessionSecurity');
const apiLogger = require('./apiLogger');

describe('request unit metering', () => {
  let app;
  let increment;

  beforeEach(() => {
    vi.spyOn(localRedisClient, 'isEnabled').mockReturnValue(true);
    increment = vi.spyOn(localRedisClient, 'incrementUsageCounter').mockResolvedValue(1);
    app = Fastify();
    app.addHook('onResponse', apiLogger);
  });

  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  async function chargedUnits(path, headers = {}) {
    await app.inject({ url: path, headers });
    await new Promise((resolve) => setImmediate(resolve));
    return increment.mock.calls.map((call) => call[4]);
  }

  function route(path, { config, statusCode = 200, authType } = {}) {
    app.get(path, { config }, async (request, reply) => {
      request.tenantId = 'tenant-1';
      if (authType) request.authType = authType;
      return reply.code(statusCode).send({});
    });
  }

  it('charges one unit by default and the declared cost for weighted routes', async () => {
    route('/plain', { authType: 'api_token' });
    route('/weighted', { authType: 'api_token', config: { usageUnits: 5 } });
    await chargedUnits('/plain');
    expect(await chargedUnits('/weighted')).toEqual([1, 5]);
  });

  it.each([0, -5, 1.5, 101, '5', null])('ignores the invalid cost %s', async (usageUnits) => {
    route('/invalid', { config: { usageUnits } });
    expect(await chargedUnits('/invalid')).toEqual([1]);
  });

  it('charges a failed weighted request as a plain request', async () => {
    route('/failed', { config: { usageUnits: 5 }, statusCode: 502 });
    expect(await chargedUnits('/failed')).toEqual([1]);
  });

  it('does not charge panel sessions or unauthenticated rejections', async () => {
    route('/panel', { authType: 'jwt', config: { usageUnits: 5 } });
    route('/rejected', { statusCode: 401 });
    await chargedUnits('/panel');
    expect(await chargedUnits('/rejected')).toEqual([]);
  });

  it('writes the unit cost to the tenant counter', async () => {
    increment.mockRestore();
    const previousClient = localRedisClient.client;
    const transaction = {
      hIncrBy: vi.fn().mockReturnThis(),
      hSet: vi.fn().mockReturnThis(),
      expire: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValue([5]),
    };
    localRedisClient.client = { multi: () => transaction };
    try {
      await localRedisClient.incrementUsageCounter('tenant-1', 'period-1', 60, null, 5);
      expect(transaction.hIncrBy).toHaveBeenCalledWith(expect.any(String), 'count', 5);
    } finally {
      localRedisClient.client = previousClient;
    }
  });

  it('keeps the panel available and unmetered when the quota is exhausted', async () => {
    const userId = '507f1f77bcf86cd799439011';
    vi.spyOn(tokenBlacklist, 'isJtiRevoked').mockResolvedValue(false);
    vi.spyOn(User, 'findOne').mockReturnValue({
      select: () => Promise.resolve({
        _id: userId, status: 'active', tokenVersion: 0, isEmailVerified: true, emailVerifiedAt: new Date(),
      }),
    });
    vi.spyOn(Tenant, 'findById').mockReturnValue({
      select: () => ({ lean: () => Promise.resolve({ status: 'active' }) }),
    });
    vi.spyOn(Membership, 'findOne').mockResolvedValue({ role: 'owner' });
    vi.spyOn(roleService, 'ensureRoleReference').mockResolvedValue({ role: null, permissions: [] });
    vi.spyOn(localRedisClient, 'getRequestLimitFlag').mockResolvedValue({
      exceeded: true, limit: 10, usage: 10, periodKey: '2026-12',
    });
    await app.register(require('@fastify/jwt'), { secret: 'test-only-secret-with-enough-length' });
    app.get('/api/contents', { preHandler: authenticate }, async (request) => ({ authType: request.authType }));
    await app.ready();
    const now = Math.floor(Date.now() / 1000);
    const token = app.jwt.sign({ sub: userId, tenantId: 'tenant-1', tokenVersion: 0, jti: 'jti-1', sessionStartedAt: now, authTime: now });

    const response = await app.inject({ url: '/api/contents', headers: { cookie: `${getSessionCookieName()}=${token}` } });
    await new Promise((resolve) => setImmediate(resolve));

    expect(response.json()).toEqual({ authType: 'jwt' });
    expect(response.statusCode).toBe(200);
    expect(increment).not.toHaveBeenCalled();
  });
});

describe('published plan limits', () => {
  it('matches the agreed quotas', () => {
    const GB = 1024 ** 3;
    const limits = Object.fromEntries(DEFAULT_SUBSCRIPTION_PLANS.map((plan) => [
      plan.slug, [plan.monthlyRequestLimit, plan.storageLimit],
    ]));
    expect(limits).toEqual({
      free: [10000, 500 * 1024 ** 2],
      pro: [150000, 5 * GB],
      promax: [500000, 50 * GB],
      enterprise: [null, null],
    });
  });
});
