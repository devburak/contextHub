import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  User, Membership, Tenant, Account, BillingAccount, ActivityLog, AuthMfaChallenge, mongoose,
} = require('@contexthub/common');
const bcrypt = require('bcryptjs');
const userService = require('./userService');
const accountProofService = require('./accountProofService');
const { mailService } = require('./mailService');
const { accountDeletionRegistry } = require('../lib/extensionAccountDeletion');

const id = () => new mongoose.Types.ObjectId();
const DAY = 86400000;

describe('account deletion safety', () => {
  let user, successor, userUpdate;
  const query = (value) => ({ select: vi.fn().mockReturnValue(Object.assign(Promise.resolve(value), {
    sort: vi.fn().mockResolvedValue(value),
  })) });

  function owns(tenant, { otherOwner = false } = {}) {
    const doc = { _id: id(), name: 'Acme', slug: 'acme', status: 'active', ...tenant };
    vi.spyOn(Membership, 'countDocuments').mockResolvedValue(otherOwner ? 2 : 1);
    vi.spyOn(Membership, 'find').mockImplementation((filter) => (filter.tenantId
      ? query([{ userId: successor._id }])
      : { populate: vi.fn().mockResolvedValue([{ role: 'owner', status: 'active', tenantId: doc }]) }));
    vi.spyOn(User, 'find').mockReturnValue({ select: vi.fn().mockResolvedValue([successor]) });
    return doc;
  }
  const remove = (extra = {}) => userService.deleteOwnAccount(user._id, {
    currentPassword: 'valid', confirmation: 'owner@example.test', ...extra,
  });

  beforeEach(() => {
    user = User.hydrate({ _id: id(), email: 'owner@example.test', password: 'hash', status: 'active',
      googleSubject: 'google-1', tokenVersion: 4, isEmailVerified: true,
      mfa: { methods: ['totp'], totpSecret: 'secret', totpLastStep: 9, recoveryCodeHashes: ['r1'], enrolledAt: new Date() } });
    successor = { _id: id(), email: 'next@example.test', status: 'active' };
    vi.spyOn(User, 'findById').mockReturnValue(query(user));
    userUpdate = vi.spyOn(User.collection, 'updateOne').mockResolvedValue({ acknowledged: true, matchedCount: 1, modifiedCount: 1 });
    vi.spyOn(AuthMfaChallenge.collection, 'deleteMany').mockResolvedValue({});
    vi.spyOn(Membership, 'updateMany').mockResolvedValue({});
    vi.spyOn(BillingAccount, 'find').mockResolvedValue([]);
    vi.spyOn(BillingAccount, 'updateOne').mockResolvedValue({});
    vi.spyOn(Account, 'updateOne').mockResolvedValue({});
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});
    vi.spyOn(mailService, 'sendMail').mockResolvedValue({ messageId: 'test' });
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  it('removes the Google link and every MFA secret from the stored record', async () => {
    vi.spyOn(Membership, 'find').mockReturnValue({ populate: vi.fn().mockResolvedValue([]) });
    await remove();
    const [, update] = userUpdate.mock.calls[0];
    expect(update.$set).toMatchObject({ status: 'deleted', tokenVersion: 5, 'mfa.methods': [] });
    expect(Object.keys(update.$unset)).toEqual(expect.arrayContaining([
      'googleSubject', 'mfa.totpSecret', 'mfa.totpLastStep', 'mfa.recoveryCodeHashes', 'mfa.enrolledAt',
    ]));
    expect(AuthMfaChallenge.collection.deleteMany).toHaveBeenCalledWith({ userId: user._id });
  });

  it.each(['active', 'suspended', 'inactive', 'pending_payment'])(
    'blocks the sole owner of a tenant that is %s', async (status) => {
      owns({ status });
      await expect(remove()).rejects.toMatchObject({ code: 'LastOwnerRestriction', statusCode: 409 });
      expect(userUpdate).not.toHaveBeenCalled();
    }
  );

  it('requires an explicit acknowledgement before losing the restore right', async () => {
    const tenant = owns({ status: 'deleted', purgeAfter: new Date(Date.now() + DAY) });
    await expect(remove()).rejects.toMatchObject({
      code: 'RestoreLossNotAcknowledged',
      details: { restorableTenants: [expect.objectContaining({ tenantId: tenant._id.toString(), name: 'Acme' })] },
    });
    expect(userUpdate).not.toHaveBeenCalled();
    await expect(remove({ acknowledgeRestoreLoss: true })).resolves.toMatchObject({ success: true });
  });

  it('deletes only after the notices of plugins were accepted as they are now', async () => {
    vi.spyOn(Membership, 'find').mockReturnValue({ populate: vi.fn().mockResolvedValue([]) });
    const text = (amount) => ({ title: 'T', paragraphs: [`${amount}`], acknowledgement: 'A' });
    let amount = 10;
    const review = vi.fn(async () => amount && { tr: text(amount), en: text(amount) });
    accountDeletionRegistry.facade('wallet').register(review);
    try {
      const { pluginNotices: [seen] } = await userService.getAccountDeletionPreflight(user._id);
      expect(review).toHaveBeenCalledWith({ userId: user._id.toString() });
      amount = 5;
      await expect(remove({ acknowledgedNotices: [seen.revision] })).rejects.toMatchObject({
        code: 'AccountDeletionNoticeNotAcknowledged', statusCode: 409,
        details: { pluginNotices: [expect.objectContaining({ plugin: 'wallet' })] },
      });
      review.mockRejectedValueOnce(new Error('down'));
      await expect(remove()).rejects.toMatchObject({ statusCode: 503 });
      expect(userUpdate).not.toHaveBeenCalled();
      const { pluginNotices: [current] } = await userService.getAccountDeletionPreflight(user._id);
      await expect(remove({ acknowledgedNotices: [current.revision] })).resolves.toMatchObject({ success: true });
    } finally {
      amount = 0;
    }
  });

  it.each([
    ['is purged', { purgedAt: new Date() }, {}],
    ['has an expired restore window', { purgeAfter: new Date(Date.now() - DAY) }, {}],
    ['has another active owner', { purgeAfter: new Date(Date.now() + DAY) }, { otherOwner: true }],
  ])('does not warn when the deleted tenant %s', async (_label, fields, options) => {
    owns({ status: 'deleted', ...fields }, options);
    vi.spyOn(Tenant, 'findById').mockReturnValue(query({ accountId: null }));
    await expect(userService.getAccountDeletionPreflight(user._id))
      .resolves.toMatchObject({ canDelete: true, restorableTenants: [] });
  });

  it('only replaces the billing address when it belongs to the deleted user', async () => {
    owns({}, { otherOwner: true });
    const accountId = id();
    vi.spyOn(Tenant, 'findById').mockReturnValue(query({ accountId }));
    await remove();
    expect(BillingAccount.updateOne).toHaveBeenCalledWith(
      { accountId, billingEmail: 'owner@example.test' },
      { $set: { billingEmail: 'next@example.test' } }
    );
  });

  it('uses up an e-mail code only after every other check has passed', async () => {
    const consume = vi.fn().mockResolvedValue();
    vi.spyOn(accountProofService, 'verify').mockResolvedValue({ method: 'email_code', consume });
    owns({ status: 'suspended' });
    await expect(remove()).rejects.toMatchObject({ code: 'LastOwnerRestriction' });
    await expect(remove({ confirmation: 'typo' })).rejects.toMatchObject({ code: 'AccountDeletionConfirmationMismatch' });
    expect(consume).not.toHaveBeenCalled();

    Membership.find.mockImplementation(() => ({ populate: vi.fn().mockResolvedValue([]) }));
    consume.mockRejectedValueOnce(Object.assign(new Error('used'), { code: 'AccountProofCodeExpired' }));
    await expect(remove()).rejects.toMatchObject({ code: 'AccountProofCodeExpired' });
    expect(Membership.updateMany).not.toHaveBeenCalled();
    await expect(remove()).resolves.toMatchObject({ success: true });
  });
});
