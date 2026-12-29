import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { BillingAccount, BillingCheckoutSession, BillingPlanChange, BillingSubscription, PlanPrice, Tenant } = require('@contexthub/common');
const provider = require('./iyzicoProvider');
const entitlements = require('../tenantSubscriptionService');
const cancellation = require('./billingCancellationService');
const lifecycle = require('./billingLifecycleService');
const billing = require('./billingService');
const webhook = require('./billingWebhookService');
const planChange = require('./planChangeService');
const { accessEnd, addInterval, readAgreement } = require('./iyzicoAgreement');

const NOW = new Date('2026-12-22T12:00:00Z');
const PERIOD_START = new Date('2026-12-10T00:00:00Z');
const PERIOD_END = new Date('2027-01-10T00:00:00Z');
const paidOrder = (start = PERIOD_START, end = PERIOD_END) => ({
  referenceCode: 'order', orderStatus: 'SUCCESS', currencyCode: 'TRY', price: 499,
  startPeriod: start.getTime(), endPeriod: end.getTime(),
});

describe('iyzico subscription cancellation', () => {
  let subscription, tenant, agreements;
  beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    vi.stubEnv('BILLING_ENABLED_PROVIDERS', 'iyzico');
    subscription = {
      _id: 'sub-1', tenantId: 'tenant-1', accountId: 'account-1', provider: 'iyzico', status: 'active',
      externalSubscriptionId: 'ref-1', previousExternalSubscriptionId: null, planChangeId: null,
      currency: 'TRY', interval: 'month', currentPeriodStart: PERIOD_START, currentPeriodEnd: null,
      cancelAtPeriodEnd: false, cancellationRequestedAt: null, cancellationEffectiveFrom: null,
      save: vi.fn(async () => {}),
    };
    tenant = { _id: 'tenant-1', plan: 'pro', status: 'active', save: vi.fn(async () => {}) };
    // The far away agreement endDate must never be mistaken for the paid period.
    agreements = { 'ref-1': { referenceCode: 'ref-1', subscriptionStatus: 'ACTIVE', endDate: Date.UTC(2036, 0, 1),
      orders: [{ orderStatus: 'WAITING', currencyCode: 'TRY', startPeriod: PERIOD_END.getTime(), endPeriod: Date.UTC(2027, 1, 10) }, paidOrder()] } };
    vi.spyOn(BillingSubscription, 'findOne').mockImplementation(async () => subscription);
    vi.spyOn(BillingSubscription, 'findById').mockImplementation(async () => subscription);
    vi.spyOn(BillingPlanChange, 'exists').mockResolvedValue(null);
    vi.spyOn(Tenant, 'findById').mockImplementation(async () => tenant);
    vi.spyOn(provider, 'retrieveSubscription').mockImplementation(async (reference) => ({ data: agreements[reference] }));
    vi.spyOn(provider, 'cancelSubscription').mockImplementation(async ({ externalSubscriptionId }) => {
      agreements[externalSubscriptionId].subscriptionStatus = 'CANCELED';
      return { status: 'canceled' };
    });
    vi.spyOn(entitlements, 'applyPlanToTenant').mockImplementation(async (target, slug) => { target.plan = slug; });
    vi.spyOn(entitlements, 'syncEntitlementState').mockResolvedValue({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

  it('stops renewals now, keeps paid access, then moves the tenant to Free', async () => {
    const result = await cancellation.cancelForCustomer('tenant-1');
    expect(result).toEqual({ status: 'scheduled', effectiveAt: PERIOD_END });
    expect(provider.cancelSubscription).toHaveBeenCalledExactlyOnceWith({ externalSubscriptionId: 'ref-1' });
    expect(subscription).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    expect(tenant.plan).toBe('pro');

    expect(await cancellation.finalizeCancellation('sub-1', new Date(PERIOD_END.getTime() - 1))).toBe(false);
    expect(await cancellation.finalizeCancellation('sub-1', PERIOD_END)).toBe(true);
    expect(subscription.status).toBe('canceled');
    expect(tenant.plan).toBe('free');
    expect(entitlements.syncEntitlementState).toHaveBeenCalledOnce();
  });

  it('does not call the provider again when the customer cancels twice', async () => {
    await cancellation.cancelForCustomer('tenant-1');
    await cancellation.cancelForCustomer('tenant-1');
    expect(provider.cancelSubscription).toHaveBeenCalledOnce();
  });

  it('retries as an end-of-period cancellation after a provider outage', async () => {
    provider.cancelSubscription.mockRejectedValueOnce(new Error('timeout'));
    expect(await cancellation.cancelForCustomer('tenant-1')).toEqual({ status: 'pending', effectiveAt: null });
    expect(subscription.cancelAtPeriodEnd).toBe(false);
    await cancellation.requestTenantCancellation('tenant-1');
    expect(subscription).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, currentPeriodEnd: PERIOD_END });
  });

  it('accepts a cancellation that already succeeded before a timeout', async () => {
    agreements['ref-1'].subscriptionStatus = 'CANCELED';
    expect((await cancellation.cancelForCustomer('tenant-1')).status).toBe('scheduled');
    expect(provider.cancelSubscription).not.toHaveBeenCalled();
  });

  it('ends at once when the last paid period is already over', async () => {
    subscription.status = 'past_due';
    agreements['ref-1'].orders = [paidOrder(new Date('2026-11-10Z'), new Date('2026-12-10Z'))];
    expect((await cancellation.cancelForCustomer('tenant-1')).status).toBe('canceled');
    expect(tenant.plan).toBe('free');
  });

  it('keeps a renewal that was captured just before the cancellation', async () => {
    await cancellation.cancelForCustomer('tenant-1');
    const next = new Date('2027-02-10T00:00:00Z');
    agreements['ref-1'].orders.push(paidOrder(PERIOD_END, next));
    expect(await cancellation.finalizeCancellation('sub-1', PERIOD_END)).toBe(false);
    expect(subscription.currentPeriodEnd).toEqual(next);
    expect(tenant.plan).toBe('pro');
  });

  it('waits out a short provider outage but does not keep access for ever', async () => {
    await cancellation.cancelForCustomer('tenant-1');
    provider.retrieveSubscription.mockRejectedValue(new Error('down'));
    expect(await cancellation.finalizeCancellation('sub-1', PERIOD_END)).toBe(false);
    expect(await cancellation.finalizeCancellation('sub-1', new Date(PERIOD_END.getTime() + 3 * 86400000))).toBe(true);
  });

  it('never downgrades a tenant that signed an Enterprise contract meanwhile', async () => {
    await cancellation.cancelForCustomer('tenant-1');
    tenant.plan = 'enterprise';
    await cancellation.finalizeCancellation('sub-1', PERIOD_END);
    expect(subscription.status).toBe('canceled');
    expect(tenant.plan).toBe('enterprise');
  });

  it('cancels both agreements of an upgraded subscription and uses the paid one', async () => {
    Object.assign(subscription, { externalSubscriptionId: 'ref-2', previousExternalSubscriptionId: 'ref-1', planChangeId: 'change-1' });
    agreements['ref-2'] = { referenceCode: 'ref-2', subscriptionStatus: 'PENDING', orders: [] };
    expect((await cancellation.cancelForCustomer('tenant-1')).effectiveAt).toEqual(PERIOD_END);
    expect(provider.cancelSubscription).toHaveBeenCalledTimes(2);
  });

  it('still cancels immediately for a deleted tenant', async () => {
    expect((await cancellation.requestTenantCancellation('tenant-1', { effectiveFrom: 'immediately' })).status).toBe('canceled');
  });

  it('refuses contract and ended subscriptions', async () => {
    subscription.provider = 'manual';
    await expect(cancellation.cancelForCustomer('tenant-1')).rejects.toMatchObject({ code: 'SubscriptionNotCancelable', statusCode: 409 });
    Object.assign(subscription, { provider: 'iyzico', status: 'canceled' });
    await expect(cancellation.cancelForCustomer('tenant-1')).rejects.toMatchObject({ code: 'SubscriptionNotCancelable' });
  });

  it('rejects data that belongs to another agreement and reads paged details', async () => {
    provider.retrieveSubscription.mockResolvedValueOnce({ data: { referenceCode: 'other' } });
    await expect(readAgreement('ref-1')).rejects.toThrow('mismatch');
    provider.retrieveSubscription.mockResolvedValueOnce({ data: { items: [agreements['ref-1']] } });
    expect((await readAgreement('ref-1')).subscriptionStatus).toBe('ACTIVE');
  });

  it('falls back to one interval only while an order is not listed', () => {
    expect(accessEnd([{ orders: [] }], subscription, NOW)).toEqual(PERIOD_END);
    expect(accessEnd([{ orders: [] }], { ...subscription, status: 'past_due' }, NOW)).toEqual(NOW);
    expect(addInterval(new Date('2027-01-31T00:00:00Z'), 'month')).toEqual(new Date('2027-02-28T00:00:00Z'));
    expect(addInterval(new Date('2028-02-29T00:00:00Z'), 'year')).toEqual(new Date('2029-02-28T00:00:00Z'));
  });

  describe('provider status check', () => {
    beforeEach(() => {
      vi.spyOn(BillingSubscription, 'find').mockImplementation((filter) => {
        const rows = filter.$or && !subscription.cancellationRequestedAt ? [subscription] : [];
        const chain = { sort: () => chain, limit: () => chain, select: async () => rows };
        return chain;
      });
      vi.spyOn(BillingSubscription, 'findOneAndUpdate').mockImplementation(async (_filter, update) => Object.assign(subscription, update.$set));
      vi.spyOn(BillingSubscription, 'updateOne').mockImplementation(async (_filter, update) => { Object.assign(subscription, update.$set); return { matchedCount: 1 }; });
    });

    it('finds a cancellation made in the iyzico panel and keeps only the paid period', async () => {
      agreements['ref-1'].subscriptionStatus = 'CANCELED';
      expect(await lifecycle.syncIyzicoSubscriptions(NOW)).toEqual({ checked: 1, ended: 1 });
      expect(subscription).toMatchObject({ cancelAtPeriodEnd: true, cancellationRequestedAt: NOW, currentPeriodEnd: PERIOD_END });
      expect(await cancellation.finalizeCancellation('sub-1', PERIOD_END)).toBe(true);
      expect(tenant.plan).toBe('free');
    });

    it('asks iyzico about a subscription once in 24 hours', async () => {
      await lifecycle.syncIyzicoSubscriptions(NOW);
      const dayAgo = new Date(NOW.getTime() - 24 * 60 * 60 * 1000);
      const due = [{ providerCheckedAt: null }, { providerCheckedAt: { $lte: dayAgo } }];
      expect(BillingSubscription.find.mock.calls[0][0].$or).toEqual(due);
      expect(BillingSubscription.findOneAndUpdate.mock.calls[0][0].$or).toEqual(due);
      expect(subscription.providerCheckedAt).toEqual(NOW);
    });

    it('only corrects the period of a healthy subscription', async () => {
      expect(await lifecycle.syncIyzicoSubscriptions(NOW)).toEqual({ checked: 1, ended: 0 });
      expect(subscription).toMatchObject({ cancelAtPeriodEnd: false, cancellationRequestedAt: null, currentPeriodEnd: PERIOD_END });
    });

    it('changes nothing when iyzico cannot be read or an upgrade is in progress', async () => {
      provider.retrieveSubscription.mockRejectedValueOnce(new Error('down'));
      expect((await lifecycle.syncIyzicoSubscriptions(NOW)).ended).toBe(0);
      BillingPlanChange.exists.mockResolvedValue({ _id: 'change-1' });
      agreements['ref-1'].subscriptionStatus = 'CANCELED';
      expect((await lifecycle.syncIyzicoSubscriptions(NOW)).ended).toBe(0);
      expect(subscription.cancellationRequestedAt).toBeNull();
    });
  });

  describe('unpaid subscription at the end of the grace and expiration period', () => {
    const expiredAt = (days) => new Date(NOW.getTime() - (14 + days) * 86400000);
    beforeEach(() => {
      Object.assign(subscription, { status: 'past_due', gracePeriodEndsAt: expiredAt(1) });
      agreements['ref-1'].subscriptionStatus = 'UNPAID';
      agreements['ref-1'].orders = [paidOrder(new Date('2026-10-30Z'), new Date('2026-11-30Z'))];
      vi.spyOn(BillingSubscription, 'updateOne').mockImplementation(async (_filter, update) => { Object.assign(subscription, update.$set); return { matchedCount: 1 }; });
      vi.spyOn(BillingSubscription, 'find').mockImplementation((filter) => {
        const live = !['canceled', 'expired'].includes(subscription.status);
        let rows = [];
        if (filter.status === 'past_due') rows = subscription.status === 'past_due' ? [subscription] : [];
        else if (filter.cancelAtPeriodEnd === false) rows = live && subscription.cancellationRequestedAt && !subscription.cancelAtPeriodEnd ? [subscription] : [];
        const chain = { sort: () => chain, limit: () => chain, select: async () => rows, then: (resolve) => resolve(rows) };
        return chain;
      });
    });

    it('stops iyzico from charging and moves the tenant to Free', async () => {
      expect((await lifecycle.reconcile(NOW)).expired).toBe(1);
      expect(provider.cancelSubscription).toHaveBeenCalledExactlyOnceWith({ externalSubscriptionId: 'ref-1' });
      expect(subscription.status).toBe('canceled');
      expect(tenant.plan).toBe('free');
    });

    it('does nothing before the expiration period is over', async () => {
      subscription.gracePeriodEndsAt = expiredAt(-1);
      subscription.save = vi.fn(async () => {});
      await lifecycle.reconcile(NOW);
      expect(provider.cancelSubscription).not.toHaveBeenCalled();
      expect(tenant.plan).toBe('pro');
    });

    it('keeps a customer who paid while the notification was lost', async () => {
      agreements['ref-1'].subscriptionStatus = 'ACTIVE';
      agreements['ref-1'].orders.push(paidOrder());
      await lifecycle.reconcile(NOW);
      expect(provider.cancelSubscription).not.toHaveBeenCalled();
      expect(subscription).toMatchObject({ status: 'active', gracePeriodEndsAt: null, currentPeriodEnd: PERIOD_END });
      expect(tenant.plan).toBe('pro');
    });

    it('retries after a failed cancellation and only then ends the plan', async () => {
      provider.cancelSubscription.mockRejectedValue(new Error('down'));
      expect((await lifecycle.reconcile(NOW)).expired).toBe(0);
      expect(subscription.status).toBe('past_due');
      expect(tenant.plan).toBe('pro');
      provider.cancelSubscription.mockImplementation(async () => ({ status: 'canceled' }));
      expect((await lifecycle.reconcile(NOW)).expired).toBe(1);
      expect(tenant.plan).toBe('free');
    });

    it('ends an unpaid plan after a long outage but keeps retrying the cancellation', async () => {
      subscription.gracePeriodEndsAt = expiredAt(3);
      provider.retrieveSubscription.mockRejectedValue(new Error('down'));
      await lifecycle.reconcile(NOW);
      expect(tenant.plan).toBe('free');
      expect(subscription.status).toBe('past_due');
      provider.retrieveSubscription.mockImplementation(async (reference) => ({ data: agreements[reference] }));
      await lifecycle.reconcile(NOW);
      expect(provider.cancelSubscription).toHaveBeenCalled();
      expect(subscription.status).toBe('canceled');
    });
  });

  it('clears the earlier cancellation when the tenant buys again', async () => {
    Object.assign(subscription, { status: 'canceled', cancellationRequestedAt: new Date('2026-10-01Z'), planChangeId: 'old-change' });
    const session = { tenantId: 'tenant-1', accountId: 'account-1', expiresAt: new Date(NOW.getTime() + 60000), status: 'initialized',
      planPriceId: { _id: 'price', planId: 'plan', externalPriceId: 'plan-ref', interval: 'month', currency: 'TRY', amountMinor: 49900 }, save: vi.fn() };
    vi.spyOn(planChange, 'completeByToken').mockResolvedValue(null);
    vi.spyOn(BillingCheckoutSession, 'findOne').mockReturnValue({ select: () => ({ populate: async () => session }) });
    vi.spyOn(provider, 'retrieveCheckout').mockResolvedValue({ data: { referenceCode: 'ref-new', pricingPlanReferenceCode: 'plan-ref', subscriptionStatus: 'ACTIVE' } });
    vi.spyOn(BillingAccount, 'findOne').mockResolvedValue({ _id: 'billing', save: vi.fn() });
    vi.spyOn(PlanPrice, 'findById').mockReturnValue({ populate: async () => ({ planId: { slug: 'pro' } }) });
    vi.spyOn(BillingSubscription, 'findOneAndUpdate').mockImplementation(async (_filter, update) => Object.assign(subscription, update.$set));
    const event = vi.spyOn(require('@contexthub/common').BillingEvent, 'create').mockResolvedValue({ _id: 'event' });
    vi.spyOn(require('@contexthub/common').BillingEvent, 'findOneAndUpdate').mockResolvedValue(null);
    vi.spyOn(require('@contexthub/common').BillingEvent, 'findById').mockResolvedValue(null);

    await billing.completeIyzicoCheckout('token');
    expect(event).toHaveBeenCalled();
    expect(subscription).toMatchObject({
      externalSubscriptionId: 'ref-new', previousExternalSubscriptionId: 'ref-1', status: 'active', planChangeId: null,
      cancelAtPeriodEnd: false, cancellationRequestedAt: null, cancellationEffectiveFrom: null, canceledAt: null,
    });
  });

  it('does not reopen a cancelled subscription as past due on a late failure event', async () => {
    await cancellation.cancelForCustomer('tenant-1');
    await webhook.processIyzicoEvent({ eventType: 'subscription.order.failure', externalSubscriptionId: 'ref-1', occurredAt: NOW, payload: {}, save: vi.fn() });
    expect(subscription.status).toBe('active');
    expect(subscription.cancelAtPeriodEnd).toBe(true);
  });
});
