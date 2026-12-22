import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bcrypt = require('bcryptjs');
const { User, AuthMfaChallenge, ActivityLog } = require('@contexthub/common');
const localRedisClient = require('../lib/localRedis');
const authEmailThrottle = require('./authEmailThrottle');
const { mailService } = require('./mailService');
const emailChange = require('./emailChangeService');

const OLD = 'old@example.test';
const NEW = 'new@example.test';

describe('verified e-mail change', () => {
  let user, rows, passwordOk;
  const lastMail = () => mailService.sendMail.mock.calls.at(-1)[0];
  const code = () => lastMail().text.match(/\d{6}/)[0];
  const start = (newEmail = NEW) => emailChange.requestChange(user._id, { newEmail, currentPassword: 'secret' });

  beforeEach(() => {
    user = { _id: '507f1f77bcf86cd799439013', email: OLD, status: 'active', password: 'hash', passwordSet: true, tokenVersion: 3 };
    rows = [];
    passwordOk = true;
    authEmailThrottle.__resetMemoryStore();
    vi.spyOn(localRedisClient, 'isEnabled').mockReturnValue(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(bcrypt, 'compare').mockImplementation(async () => passwordOk);
    vi.spyOn(mailService, 'sendMail').mockResolvedValue({ messageId: '1' });
    vi.spyOn(ActivityLog, 'create').mockImplementation(async (fields) => {
      const entry = new ActivityLog(fields);
      await entry.validate();
      return entry;
    });
    vi.spyOn(User, 'findById').mockImplementation(async () => user);
    vi.spyOn(User, 'exists').mockResolvedValue(null);
    vi.spyOn(User, 'findOneAndUpdate').mockImplementation(async (_q, u) => ({ ...user, ...u.$set }));
    const c = AuthMfaChallenge.collection;
    const find = (q) => rows.find((row) => row._id === q._id && row.purpose === q.purpose && row.targetId === q.targetId
      && row.tokenVersion === q.tokenVersion && row.userId === q.userId);
    vi.spyOn(c, 'findOne').mockResolvedValue(null);
    vi.spyOn(c, 'insertOne').mockImplementation(async (row) => { rows.push(row); });
    vi.spyOn(c, 'deleteOne').mockImplementation(async (q) => { rows = rows.filter((row) => row._id !== q._id); });
    vi.spyOn(c, 'deleteMany').mockResolvedValue({});
    vi.spyOn(c, 'findOneAndUpdate').mockImplementation(async (q) => find(q) || null);
    vi.spyOn(c, 'findOneAndDelete').mockImplementation(async (q) => { const row = find(q); rows = rows.filter((x) => x !== row); return row || null; });
  });
  afterEach(() => vi.restoreAllMocks());

  it('sends the code to the new address without changing anything yet', async () => {
    await start(' NEW@example.test ');
    expect(lastMail().to).toBe(NEW);
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('requires reauthentication before any e-mail is sent', async () => {
    passwordOk = false;
    await expect(start()).rejects.toMatchObject({ code: 'InvalidPassword' });
    expect(mailService.sendMail).not.toHaveBeenCalled();
  });

  it('rejects the current address and one that is already used', async () => {
    await expect(start('OLD@example.test')).rejects.toMatchObject({ code: 'EmailChangeSameAddress' });
    User.exists.mockResolvedValue({ _id: 'x' });
    await expect(start()).rejects.toMatchObject({ code: 'EmailAlreadyInUse', statusCode: 409 });
  });

  it('caps codes per user even when every address is different', async () => {
    for (let i = 0; i < authEmailThrottle.MAX_PER_WINDOW; i += 1) await start(`n${i}@example.test`);
    await expect(start('another@example.test')).rejects.toMatchObject({ code: 'AccountProofResendLimited', statusCode: 429 });
  });

  it('changes the address once, ends sessions, voids reset links and warns the old address', async () => {
    const { challengeToken } = await start();
    const payload = { newEmail: NEW, challengeToken, code: code() };
    await expect(emailChange.confirmChange(user._id, payload)).resolves.toMatchObject({ email: NEW });
    const [query, update] = User.findOneAndUpdate.mock.calls[0];
    expect(query).toMatchObject({ email: OLD, tokenVersion: 3, status: 'active' });
    expect(update.$set).toMatchObject({ email: NEW, isEmailVerified: true, resetPasswordToken: null, emailVerificationToken: null });
    expect(update.$inc).toEqual({ tokenVersion: 1 });
    expect(lastMail().to).toBe(OLD);
    expect(ActivityLog.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.email.change' }));
    expect(console.error).not.toHaveBeenCalled();
    await expect(emailChange.confirmChange(user._id, payload)).rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
  });

  it('does not accept the code for a different address or a wrong code', async () => {
    const { challengeToken } = await start();
    const right = code();
    await expect(emailChange.confirmChange(user._id, { newEmail: 'evil@example.test', challengeToken, code: right }))
      .rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
    await expect(emailChange.confirmChange(user._id, { newEmail: NEW, challengeToken, code: right === '000000' ? '000001' : '000000' }))
      .rejects.toMatchObject({ code: 'AccountProofCodeInvalid' });
    expect(User.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('reports an address taken between the two steps', async () => {
    const { challengeToken } = await start();
    User.findOneAndUpdate.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));
    await expect(emailChange.confirmChange(user._id, { newEmail: NEW, challengeToken, code: code() }))
      .rejects.toMatchObject({ code: 'EmailAlreadyInUse' });
  });
});
