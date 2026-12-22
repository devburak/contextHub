import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Fastify = require('fastify');
const bcrypt = require('bcryptjs');
const { User, AuthMfaChallenge } = require('@contexthub/common');
const { AccountProofService, methodsFor, proofBodyAnyOf, proofBodyProperties } = require('./accountProofService');

const TENANT = '507f1f77bcf86cd799439011';
const OTHER_TENANT = '507f1f77bcf86cd799439022';

// Servisin kullandığı sorgu operatörlerini gerçekten değerlendiren küçük koleksiyon.
function memoryCollection() {
  const rows = [];
  const same = (a, b) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : String(a) === String(b));
  const matches = (row, query) => Object.entries(query).every(([key, want]) => {
    if (want && typeof want === 'object' && ('$gt' in want || '$lt' in want)) {
      return '$gt' in want ? row[key] > want.$gt : row[key] < want.$lt;
    }
    return same(row[key], want);
  });
  const take = (query) => { const i = rows.findIndex((row) => matches(row, query)); return i < 0 ? null : rows.splice(i, 1)[0]; };
  return {
    rows,
    findOne: async (query) => rows.find((row) => matches(row, query)) || null,
    insertOne: async (row) => { rows.push(row); },
    deleteOne: async (query) => { take(query); },
    deleteMany: async (query) => { while (take(query)); },
    findOneAndDelete: async (query) => take(query),
    findOneAndUpdate: async (query, update) => {
      const row = rows.find((item) => matches(item, query));
      if (!row) return null;
      for (const [key, by] of Object.entries(update.$inc)) row[key] += by;
      return { ...row };
    },
  };
}

function googleUser(overrides = {}) {
  return { _id: '507f1f77bcf86cd799439013', email: 'owner@example.test', status: 'active', password: 'hash',
    googleSubject: 'google-1', passwordSet: false, isEmailVerified: true,
    emailVerifiedAt: new Date('2026-01-01'), tokenVersion: 2, ...overrides };
}

describe('account proof methods', () => {
  it.each([
    ['a Google account that never set a password', {}, ['email_code']],
    ['a Google account that later set a password', { passwordSet: true }, ['password']],
    ['a legacy Google account with unknown password state', { passwordSet: undefined }, ['password', 'email_code']],
    ['a password account', { googleSubject: undefined, passwordSet: undefined }, ['password']],
    ['an unverified address', { isEmailVerified: false }, ['password']],
    ['an address changed after it was verified', { emailChangedAt: new Date('2026-02-01') }, ['password']],
    ['a changed address that was verified again',
      { emailChangedAt: new Date('2026-02-01'), emailVerifiedAt: new Date('2026-02-02') }, ['email_code']],
  ])('%s', (_label, overrides, expected) => {
    expect(methodsFor(googleUser(overrides))).toEqual(expected);
  });
});

describe('account proof by e-mail code', () => {
  let user, clock, collection, mailer, throttle, service;
  const sentCode = () => mailer.sendMail.mock.calls.at(-1)[0].text.match(/\d{6}/)[0];
  const wrong = (code) => (code === '000000' ? '000001' : '000000');
  const scope = { action: 'account-delete' };

  beforeEach(() => {
    user = googleUser();
    clock = Date.parse('2026-12-22T10:00:00Z');
    collection = memoryCollection();
    mailer = { sendMail: vi.fn().mockResolvedValue({ messageId: '1' }) };
    throttle = { consume: vi.fn().mockResolvedValue({ allowed: true }) };
    service = new AccountProofService({ userModel: { findById: async () => user }, collection: () => collection,
      mailer, throttle, now: () => clock });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('stores neither the code nor the token and accepts the code exactly once', async () => {
    const { challengeToken, maskedEmail } = await service.sendCode(user._id, scope);
    const code = sentCode();
    expect(maskedEmail).toBe('o***@example.test');
    expect(mailer.sendMail.mock.calls[0][0].to).toBe(user.email);
    expect(mailer.sendMail.mock.calls[0][0].subject).not.toContain(code);
    expect(JSON.stringify(collection.rows)).not.toContain(challengeToken);
    expect(JSON.stringify(collection.rows)).not.toContain(`"${code}"`);

    const first = await service.verify(user, { challengeToken, code }, scope);
    const second = await service.verify(user, { challengeToken, code }, scope);
    await first.consume();
    await expect(second.consume()).rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
    await expect(service.verify(user, { challengeToken, code }, scope))
      .rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
  });

  it('refuses the correct code after five wrong attempts', async () => {
    const { challengeToken } = await service.sendCode(user._id, scope);
    const code = sentCode();
    for (let i = 0; i < 5; i += 1) {
      await expect(service.verify(user, { challengeToken, code: wrong(code) }, scope))
        .rejects.toMatchObject({ code: 'AccountProofCodeInvalid' });
    }
    await expect(service.verify(user, { challengeToken, code }, scope))
      .rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
  });

  it('expires the code after ten minutes', async () => {
    const { challengeToken } = await service.sendCode(user._id, scope);
    clock += 10 * 60 * 1000;
    await expect(service.verify(user, { challengeToken, code: sentCode() }, scope))
      .rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
  });

  it('binds the code to its action, tenant, user, session version and address', async () => {
    const tenantScope = { action: 'tenant-delete', tenantId: TENANT };
    const { challengeToken } = await service.sendCode(user._id, tenantScope);
    const proof = { challengeToken, code: sentCode() };
    for (const other of [scope, { action: 'tenant-restore', tenantId: TENANT }, { action: 'tenant-delete', tenantId: OTHER_TENANT }]) {
      await expect(service.verify(user, proof, other)).rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
    }
    await expect(service.verify(googleUser({ _id: 'someone-else' }), proof, tenantScope)).rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
    await expect(service.verify(googleUser({ tokenVersion: 3 }), proof, tenantScope)).rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
    await expect(service.verify(googleUser({ email: 'new@example.test' }), proof, tenantScope)).rejects.toMatchObject({ code: 'AccountProofCodeInvalid' });
    await expect(service.verify(user, proof, tenantScope)).resolves.toMatchObject({ method: 'email_code' });
  });

  it('enforces the resend wait and invalidates the previous code', async () => {
    const first = await service.sendCode(user._id, scope);
    const firstCode = sentCode();
    clock += 20 * 1000;
    await expect(service.sendCode(user._id, scope))
      .rejects.toMatchObject({ code: 'AccountProofResendLimited', statusCode: 429, retryAfterSeconds: 40 });
    clock += 41 * 1000;
    await service.sendCode(user._id, scope);
    await expect(service.verify(user, { challengeToken: first.challengeToken, code: firstCode }, scope))
      .rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
  });

  it('respects the inbox throttle and lets the user retry after a mail failure', async () => {
    throttle.consume.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 300 });
    await expect(service.sendCode(user._id, scope)).rejects.toMatchObject({ statusCode: 429, retryAfterSeconds: 300 });
    expect(mailer.sendMail).not.toHaveBeenCalled();
    mailer.sendMail.mockRejectedValueOnce(new Error('smtp'));
    await expect(service.sendCode(user._id, scope)).rejects.toMatchObject({ code: 'AccountProofEmailUnavailable' });
    expect(collection.rows).toHaveLength(0);
    await expect(service.sendCode(user._id, scope)).resolves.toMatchObject({ retryAfterSeconds: 60 });
  });

  it('never lets a code replace a known password', async () => {
    const { challengeToken } = await service.sendCode(user._id, scope);
    const code = sentCode();
    user = googleUser({ passwordSet: true });
    await expect(service.sendCode(user._id, scope)).rejects.toMatchObject({ code: 'AccountProofMethodUnavailable' });
    await expect(service.verify(user, { challengeToken, code }, scope)).rejects.toMatchObject({ code: 'AccountProofMethodUnavailable' });
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(false);
    await expect(service.verify(user, { currentPassword: 'x' }, scope)).rejects.toMatchObject({ code: 'InvalidPassword' });
    await expect(service.verify(user, {}, scope)).rejects.toMatchObject({ code: 'InvalidPassword' });
  });
});

describe('password-set marker', () => {
  afterEach(() => vi.restoreAllMocks());

  async function saved(user) {
    vi.spyOn(User.collection, 'insertOne').mockResolvedValue({ acknowledged: true });
    vi.spyOn(User.collection, 'updateOne').mockResolvedValue({ acknowledged: true, matchedCount: 1, modifiedCount: 1 });
    vi.spyOn(User.collection, 'findOne').mockResolvedValue({ _id: user._id });
    await user.save();
    return user;
  }

  it('keeps an explicit false on creation and flips when the user sets a password', async () => {
    expect((await saved(new User({ email: 'a@example.test', password: 'typed' }))).passwordSet).toBe(true);
    const google = await saved(new User({ email: 'b@example.test', password: 'random', passwordSet: false }));
    expect(google.passwordSet).toBe(false);
    google.firstName = 'Only a name';
    expect((await saved(google)).passwordSet).toBe(false);
    google.password = 'typed-by-user';
    expect((await saved(google)).passwordSet).toBe(true);
  });

  it('accepts every proof purpose in the shared challenge model', () => {
    expect(AuthMfaChallenge.schema.path('purpose').options.enum)
      .toEqual(expect.arrayContaining(['account-delete', 'tenant-delete', 'tenant-restore']));
  });
});

describe('destructive request body', () => {
  it.each([
    [{ confirmation: 'abc', currentPassword: 'p' }, 200],
    [{ confirmation: 'abc', challengeToken: 'a'.repeat(43), code: '123456' }, 200],
    [{ confirmation: 'abc' }, 400],
    [{ confirmation: 'abc', code: '123456' }, 400],
    [{ confirmation: 'abc', challengeToken: 'a'.repeat(43), code: '12345' }, 400],
    [{ currentPassword: 'p' }, 400],
  ])('%j -> %i', async (payload, status) => {
    const app = Fastify();
    app.delete('/x', { schema: { body: { type: 'object', additionalProperties: false, required: ['confirmation'],
      anyOf: proofBodyAnyOf, properties: { ...proofBodyProperties, confirmation: { type: 'string' } } } } }, async (r) => r.body);
    const response = await app.inject({ method: 'DELETE', url: '/x', payload });
    expect(response.statusCode).toBe(status);
    if (status === 200) expect(response.json()).toEqual(payload);
    await app.close();
  });
});
