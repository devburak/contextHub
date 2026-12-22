import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Fastify = require('fastify');
const { User } = require('@contexthub/common');
const AuthService = require('../services/authService');
const emailChangeService = require('../services/emailChangeService');
const userRoutes = require('./users');

const ID = '507f1f77bcf86cd799439013';
const TENANT = '507f1f77bcf86cd799439011';

describe('self-service profile routes', () => {
  let app, update, user;
  beforeEach(async () => {
    app = Fastify();
    // Yetkilendirme bu testin konusu değil; gerçek şema, handler ve servis çalışır.
    app.addHook('onRoute', (route) => {
      route.preHandler = async (request) => { request.user = user; request.tenantId = TENANT; };
    });
    user = User.hydrate({ _id: ID, email: 'me@example.test', firstName: 'Me', status: 'active' });
    update = vi.spyOn(User, 'findOneAndUpdate').mockReturnValue({ select: async () => ({ _id: ID }) });
    vi.spyOn(User, 'findById').mockResolvedValue(user);
    vi.spyOn(user, 'save').mockResolvedValue(user);
    await app.register(userRoutes);
  });
  afterEach(async () => { await app.close(); vi.restoreAllMocks(); });

  it('never writes fields outside the profile through PUT /users/:id', async () => {
    await app.inject({ method: 'PUT', url: `/users/${ID}?tenantId=${TENANT}`,
      payload: { firstName: 'New', platformRole: 'admin', isEmailVerified: true, googleSubject: 'x', $inc: { a: 1 } } });
    expect(Object.keys(update.mock.calls[0][1].$set).sort()).toEqual(['firstName', 'updatedAt']);
  });

  it.each([`/users/${ID}?tenantId=${TENANT}`, '/users/me'])('refuses a new address through PUT %s', async (url) => {
    const response = await app.inject({ method: 'PUT', url, payload: { firstName: 'New', email: 'attacker@example.test' } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('EmailChangeVerificationRequired');
    expect(update).not.toHaveBeenCalled();
    expect(user.save).not.toHaveBeenCalled();
  });

  it('still accepts the unchanged address from older clients', async () => {
    const response = await app.inject({ method: 'PUT', url: '/users/me', payload: { firstName: 'New', email: 'ME@example.test' } });
    expect(response.statusCode).toBe(200);
    expect(response.json().user).toMatchObject({ firstName: 'New', email: 'me@example.test' });
  });

  it.each([
    ['renews this session', async () => ({ token: 'fresh' }), false],
    ['reports a sign-out when renewal fails', async () => { throw new Error('no access'); }, true],
  ])('confirming a new address %s', async (_label, completeLogin, signedOut) => {
    vi.spyOn(emailChangeService, 'confirmChange').mockResolvedValue({ email: 'new@example.test' });
    vi.spyOn(AuthService.prototype, 'completeLogin').mockImplementation(completeLogin);
    const response = await app.inject({ method: 'POST', url: '/users/me/email-change/confirm',
      payload: { newEmail: 'new@example.test', challengeToken: 'a'.repeat(43), code: '123456' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ email: 'new@example.test', signedOut });
    expect(Boolean(response.headers['set-cookie']?.includes('fresh'))).toBe(!signedOut);
  });
});
