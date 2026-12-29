import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ApiToken, Tenant, User } = require('@contexthub/common');
const localRedisClient = require('../lib/localRedis');
const roleService = require('../services/roleService');
const { authenticate } = require('./auth');

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days) => new Date(Date.now() + days * DAY_MS);

describe('how long an API token works', () => {
  let token, creator;
  const use = async () => {
    const reply = { code: vi.fn().mockReturnThis(), send: vi.fn().mockReturnThis() };
    const request = { headers: { authorization: 'Bearer ctx_test' }, url: '/api/contents', method: 'GET', query: {} };
    await authenticate(request, reply);
    return reply.code.mock.calls[0]?.[0] ?? (request.apiTokenUsageAuthorized ? 200 : null);
  };

  beforeEach(() => {
    creator = { _id: 'user-1', status: 'active', isEmailVerified: true, emailVerifiedAt: daysFromNow(-400) };
    token = { _id: 'token-1', tenantId: 'tenant-1', name: 'site', scopes: ['read'], role: 'viewer', createdBy: 'user-1', lastAuditAt: new Date() };
    vi.spyOn(ApiToken, 'findOne').mockImplementation(async () => token);
    vi.spyOn(User, 'findById').mockImplementation(() => ({ select: async () => creator }));
    vi.spyOn(Tenant, 'findById').mockReturnValue({ select: () => ({ lean: async () => ({ status: 'active' }) }) });
    vi.spyOn(roleService, 'resolveRole').mockResolvedValue(null);
    vi.spyOn(localRedisClient, 'isEnabled').mockReturnValue(false);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([['30 days', 30], ['90 days', 90], ['no end', null]])('follows its own setting: %s', async (_label, days) => {
    token.expiresAt = days && daysFromNow(days);
    expect(await use()).toBe(200);
    creator.isEmailVerified = false;
    expect(await use()).toBe(200);
  });

  it('ends when its own time is over', async () => {
    creator.emailVerifiedAt = new Date();
    token.expiresAt = daysFromNow(-1);
    expect(await use()).toBe(401);
  });

  it('stops when the account of its creator is closed or suspended', async () => {
    creator.status = 'suspended';
    expect(await use()).toBe(403);
  });
});
