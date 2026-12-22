import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Fastify = require('fastify');
const { User } = require('@contexthub/common');
const userRoutes = require('./users');
const userService = require('../services/userService');

const ID = '507f1f77bcf86cd799439013';
const TENANT = '507f1f77bcf86cd799439011';

describe('PUT /users/:id', () => {
  let app, update;
  beforeEach(async () => {
    app = Fastify();
    app.addHook('onRoute', (route) => {
      route.preHandler = async (request) => { request.user = { _id: ID }; request.tenantId = TENANT; };
    });
    update = vi.spyOn(User, 'findOneAndUpdate').mockReturnValue({ select: async () => ({ _id: ID }) });
    await app.register(userRoutes);
  });
  afterEach(async () => { await app.close(); vi.restoreAllMocks(); });

  const body = { firstName: 'New', lastName: 'Name', email: 'me@example.test', platformRole: 'admin', isEmailVerified: true };
  const expected = { firstName: 'New', lastName: 'Name', email: 'me@example.test', updatedAt: expect.any(Date) };

  it('updates only profile fields', async () => {
    const response = await app.inject({ method: 'PUT', url: `/users/${ID}?tenantId=${TENANT}`, payload: body });
    expect(response.statusCode).toBe(200);
    expect(update.mock.calls[0][1]).toEqual({ $set: expected });
  });

  it('enforces the same fields when the service is called directly', async () => {
    await userService.updateUser(ID, TENANT, body);
    expect(update.mock.calls[0][1]).toEqual({ $set: expected });
  });
});
