import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Fastify = require('fastify');
const ApiToken = require('@contexthub/common/src/models/ApiToken');
const auth = require('../middleware/auth');
const audit = require('../services/auditService');
const sync = require('../services/edgeGatewaySyncService');

const tenantId = '64b000000000000000000001';
const fresh = ['./apiTokens', '../services/apiTokenService'].map((path) => require.resolve(path));

describe('API tokens become active before the answer', () => {
  let app;

  beforeEach(async () => {
    vi.spyOn(auth, 'tenantContext').mockImplementation(async () => {});
    vi.spyOn(auth, 'authenticate').mockImplementation(async (request) => {
      Object.assign(request, { tenantId, userRole: 'owner', user: { _id: '64b000000000000000000002' } });
    });
    vi.spyOn(audit, 'logSecurityEvent').mockResolvedValue();
    vi.spyOn(ApiToken, 'create').mockImplementation(async (input) => new ApiToken(input));
    vi.spyOn(ApiToken, 'deleteOne').mockResolvedValue({ deletedCount: 1 });
    fresh.forEach((path) => delete require.cache[path]);
    app = Fastify();
    await app.register(require('./apiTokens'));
  });

  afterEach(async () => {
    await app.close();
    fresh.forEach((path) => delete require.cache[path]);
    vi.restoreAllMocks();
  });

  const create = () => app.inject({ method: 'POST', url: '/api-tokens', payload: { name: 'Site' } });

  it('returns a new token once it is active', async () => {
    vi.spyOn(sync, 'syncApiTokenConfig').mockResolvedValue({ skipped: false });
    const response = await create();
    expect(response.statusCode).toBe(201);
    expect(response.json().token.token).toMatch(/^ctx_/);
    expect(ApiToken.deleteOne).not.toHaveBeenCalled();
  });

  it('removes a token that could not be activated and never shows it', async () => {
    vi.spyOn(sync, 'syncApiTokenConfig').mockRejectedValue(new Error('down'));
    const response = await create();
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toBe('ApiTokenNotActivated');
    expect(response.body).not.toContain('ctx_');
    expect(ApiToken.deleteOne).toHaveBeenCalledWith({ _id: expect.anything(), tenantId });
  });

  it('says so when a saved change is not active yet', async () => {
    const token = new ApiToken({ tenantId, name: 'Site', hash: 'hash' });
    vi.spyOn(token, 'save').mockResolvedValue(token);
    vi.spyOn(ApiToken, 'findOne').mockResolvedValue(token);
    const update = vi.spyOn(sync, 'syncApiTokenConfig').mockRejectedValueOnce(new Error('down')).mockResolvedValue({});
    const save = () => app.inject({ method: 'PUT', url: `/api-tokens/${token._id}`, payload: { expiresInDays: 30 } });

    const failed = await save();
    expect(failed.statusCode).toBe(503);
    expect(failed.json().error).toBe('ApiTokenUpdateNotActive');
    expect((await save()).statusCode).toBe(200);
    expect(update).toHaveBeenCalledTimes(2);
  });
});
