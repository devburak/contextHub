const { BillingPlanChange, BillingSubscription, Tenant } = require('@contexthub/common');
const tenantSubscriptionService = require('../tenantSubscriptionService');
const billingCancellationService = require('./billingCancellationService');
const { isBillingProviderEnabled } = require('../../lib/billingConfig');
const { ENDED_STATUSES, accessEnd, agreementReferences, latestPaidPeriod, readAgreement } = require('./iyzicoAgreement');

const PROVIDER_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const PROVIDER_OUTAGE_PATIENCE_MS = 3 * 86400000;

// iyzico only notifies us about orders. An agreement cancelled or expired on its
// side is found here; without this the tenant would keep the plan unpaid.
async function syncIyzicoSubscriptions(now = new Date(), { limit = 50 } = {}) {
  if (!isBillingProviderEnabled('iyzico')) return { checked: 0, ended: 0 };
  const due = {
    provider: 'iyzico',
    externalSubscriptionId: { $ne: null },
    status: { $in: ['active', 'past_due'] },
    cancellationRequestedAt: null,
    cancelAtPeriodEnd: { $ne: true },
    $or: [{ providerCheckedAt: null }, { providerCheckedAt: { $lte: new Date(now.getTime() - PROVIDER_CHECK_INTERVAL_MS) } }],
  };
  const candidates = await BillingSubscription.find(due).sort({ providerCheckedAt: 1 }).limit(limit).select('_id');
  const results = { checked: 0, ended: 0 };
  for (const { _id } of candidates) {
    // Claim first: every API worker runs this job.
    const subscription = await BillingSubscription.findOneAndUpdate(
      { ...due, _id }, { $set: { providerCheckedAt: now } }, { new: true }
    );
    if (!subscription) continue;
    try {
      if (await BillingPlanChange.exists({ tenantId: subscription.tenantId, active: true, paidAt: { $ne: null } })) continue;
      const agreements = [];
      for (const reference of agreementReferences(subscription)) agreements.push(await readAgreement(reference));
      results.checked += 1;
      // The first entry is the current agreement, a possible second its predecessor.
      const ended = ENDED_STATUSES.has(agreements[0].subscriptionStatus);
      const paid = latestPaidPeriod(agreements, subscription.currency);
      const update = ended ? {
        cancelAtPeriodEnd: true,
        cancellationRequestedAt: now,
        cancellationEffectiveFrom: 'next_billing_period',
        currentPeriodEnd: accessEnd(agreements, subscription, now),
      } : paid ? { currentPeriodStart: paid.start, currentPeriodEnd: paid.end } : null;
      if (!update) continue;
      const written = await BillingSubscription.updateOne({
        _id, externalSubscriptionId: subscription.externalSubscriptionId, cancellationRequestedAt: null,
      }, { $set: update });
      if (ended && written.matchedCount) results.ended += 1;
    } catch (error) {
      console.error('[Billing] iyzico subscription check failed:', error.message);
    }
  }
  return results;
}

// An unpaid iyzico agreement keeps retrying the card. Close it together with the
// plan, otherwise a late charge would be taken from a tenant already on Free.
async function expireIyzicoSubscription(subscription, tenant, { now, expirationAt }) {
  const outageTooLong = now - expirationAt >= PROVIDER_OUTAGE_PATIENCE_MS;
  try {
    const agreements = [];
    for (const reference of agreementReferences(subscription)) agreements.push(await readAgreement(reference));
    const paid = latestPaidPeriod(agreements, subscription.currency);
    if (paid?.end > now && agreements[0].subscriptionStatus === 'ACTIVE' && !subscription.cancellationRequestedAt) {
      // The success notification was missed: the customer did pay.
      await BillingSubscription.updateOne({
        _id: subscription._id, externalSubscriptionId: subscription.externalSubscriptionId,
        status: 'past_due', cancellationRequestedAt: null,
      }, { $set: { status: 'active', gracePeriodEndsAt: null, currentPeriodStart: paid.start, currentPeriodEnd: paid.end } });
      return 'recovered';
    }
    const result = await billingCancellationService.requestTenantCancellation(subscription.tenantId, {
      effectiveFrom: 'next_billing_period',
    });
    if (result.error) throw new Error(result.error);
    // Moves the tenant to Free unless a payment captured meanwhile covers it.
    return await billingCancellationService.finalizeCancellation(subscription._id) ? 'expired' : 'pending';
  } catch (error) {
    console.error('[Billing] Expired iyzico subscription could not be closed yet:', error.message);
    if (!outageTooLong) return 'pending';
    // Do not keep an unpaid plan open for ever; the cancellation is still retried.
    if (!['free', 'enterprise'].includes(tenant.plan)) {
      await tenantSubscriptionService.applyPlanToTenant(tenant, 'free');
      await tenant.save();
      await tenantSubscriptionService.syncEntitlementState(tenant._id, { reason: 'billing_lifecycle_reconcile' });
    }
    return 'pending';
  }
}

async function reconcile(now = new Date()) {
  const overdue = await BillingSubscription.find({
    status: 'past_due',
    gracePeriodEndsAt: { $ne: null, $lte: now },
  });
  const expirationDays = Math.max(1, Number(process.env.BILLING_EXPIRATION_DAYS || 14));
  const results = { restricted: 0, expired: 0, cancellationRetried: 0, ended: 0 };

  for (const subscription of overdue) {
    const tenant = await Tenant.findById(subscription.tenantId);
    if (!tenant) continue;
    results.restricted += 1;
    const expirationAt = new Date(subscription.gracePeriodEndsAt.getTime() + expirationDays * 86400000);
    if (expirationAt <= now && subscription.provider === 'iyzico' && subscription.externalSubscriptionId) {
      if (await expireIyzicoSubscription(subscription, tenant, { now, expirationAt }) === 'expired') results.expired += 1;
      continue;
    }
    if (expirationAt <= now) {
      subscription.status = 'expired';
      await tenantSubscriptionService.applyPlanToTenant(tenant, 'free');
      results.expired += 1;
    }
    await Promise.all([tenant.save(), subscription.save()]);
    await tenantSubscriptionService.syncEntitlementState(tenant._id, { reason: 'billing_lifecycle_reconcile' });
  }
  const pendingCancellations = await BillingSubscription.find({
    cancellationRequestedAt: { $ne: null },
    status: { $nin: ['canceled', 'expired'] },
    cancelAtPeriodEnd: false,
  }).select('tenantId');
  for (const subscription of pendingCancellations) {
    await billingCancellationService.requestTenantCancellation(subscription.tenantId);
    results.cancellationRetried += 1;
  }
  results.provider = await syncIyzicoSubscriptions(now);
  // Paddle reports the end of its own period through a webhook.
  const ending = await BillingSubscription.find({
    provider: { $ne: 'paddle' },
    cancelAtPeriodEnd: true,
    status: { $nin: ['canceled', 'expired'] },
    currentPeriodEnd: { $ne: null, $lte: now },
  }).select('_id');
  for (const { _id } of ending) {
    try {
      if (await billingCancellationService.finalizeCancellation(_id, now)) results.ended += 1;
    } catch (error) {
      console.error('[Billing] Ending a cancelled subscription failed:', error.message);
    }
  }
  return results;
}

module.exports = { reconcile, syncIyzicoSubscriptions };
