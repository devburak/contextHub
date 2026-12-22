const crypto = require('node:crypto');
const { BillingSubscription, BillingPlanChange, Tenant } = require('@contexthub/common');
const { isBillingProviderEnabled } = require('../../lib/billingConfig');
const paddleProvider = require('./paddleProvider');
const iyzicoProvider = require('./iyzicoProvider');
const tenantSubscriptionService = require('../tenantSubscriptionService');
const {
  CANCELABLE_STATUSES, ENDED_STATUSES, accessEnd, agreementReferences, readAgreement,
} = require('./iyzicoAgreement');

const TERMINAL_STATUSES = new Set(['canceled', 'expired']);
const PROVIDER_CHECK_PATIENCE_MS = 3 * 86400000;

function providerFor(name) {
  if (name === 'paddle') return paddleProvider;
  if (name === 'iyzico') return iyzicoProvider;
  return null;
}

async function requestTenantCancellation(tenantId, options = {}) {
  const subscription = await BillingSubscription.findOne({ tenantId });
  if (!subscription) return { status: 'not_subscribed', requested: false };
  if (TERMINAL_STATUSES.has(subscription.status)) {
    return { status: subscription.status, requested: false, terminal: true };
  }

  // A retry without an explicit choice keeps what was originally requested.
  const effectiveFrom = (options.effectiveFrom || subscription.cancellationEffectiveFrom) === 'next_billing_period'
    ? 'next_billing_period'
    : 'immediately';
  const cancellationRequestId = subscription.cancellationRequestId || crypto.randomUUID();
  subscription.cancellationRequestId = cancellationRequestId;
  subscription.cancellationRequestedAt = subscription.cancellationRequestedAt || new Date();
  subscription.cancellationEffectiveFrom = effectiveFrom;
  subscription.cancellationAttempts = (subscription.cancellationAttempts || 0) + 1;
  subscription.cancellationLastError = '';
  await subscription.save();

  // Do not cancel the old reference while a NEXT_PERIOD replacement is being
  // created. The existing cancellation retry loop will cancel the new one.
  const pendingChange = await BillingPlanChange.exists({ tenantId, active: true,
    status: { $in: ['payment_confirmed', 'upgrade_requested', 'scheduled', 'needs_review'] },
    paidAt: { $ne: null },
  });
  if (pendingChange) return { status: 'pending', requested: true, retryable: true, cancellationRequestId, error: 'Plan change reconciliation required before cancellation' };

  if (subscription.provider === 'manual' || !subscription.externalSubscriptionId) {
    subscription.status = 'canceled';
    subscription.cancelAtPeriodEnd = false;
    subscription.canceledAt = new Date();
    await subscription.save();
    return { status: 'canceled', requested: true, cancellationRequestId };
  }

  const provider = providerFor(subscription.provider);
  if (!provider || !isBillingProviderEnabled(subscription.provider)) {
    subscription.cancellationLastError = `Billing provider is unavailable: ${subscription.provider}`;
    await subscription.save();
    return {
      status: 'pending',
      requested: true,
      retryable: true,
      cancellationRequestId,
      error: subscription.cancellationLastError,
    };
  }

  try {
    if (subscription.provider === 'iyzico') {
      // iyzico has no end-of-period option and sends no cancellation webhook:
      // stop the agreement now and keep already paid access on our side.
      // Read first, so a retry never replays a cancellation that succeeded. An
      // upgraded subscription can have an old parent and a pending child.
      const agreements = [];
      for (const reference of agreementReferences(subscription)) agreements.push(await readAgreement(reference));
      for (const agreement of agreements) {
        if (ENDED_STATUSES.has(agreement.subscriptionStatus)) continue;
        // An upgraded predecessor is done; an upgraded current agreement means a
        // successor we do not know about would keep charging.
        if (agreement.subscriptionStatus === 'UPGRADED' && agreement !== agreements[0]) continue;
        if (!CANCELABLE_STATUSES.has(agreement.subscriptionStatus)) throw new Error('Cancellation provider status needs reconciliation');
        await provider.cancelSubscription({ externalSubscriptionId: agreement.referenceCode });
      }
      subscription.cancellationLastError = '';
      if (effectiveFrom === 'next_billing_period') {
        const now = new Date();
        const endsAt = accessEnd(agreements, subscription, now);
        subscription.cancelAtPeriodEnd = true;
        subscription.currentPeriodEnd = endsAt;
        await subscription.save();
        return {
          status: subscription.status, requested: true, cancelAtPeriodEnd: true,
          effectiveAt: endsAt, cancellationRequestId,
        };
      }
      subscription.status = 'canceled';
      subscription.cancelAtPeriodEnd = false;
      subscription.canceledAt = new Date();
      await subscription.save();
      return { status: 'canceled', requested: true, cancellationRequestId };
    }
    const result = await provider.cancelSubscription({
      externalSubscriptionId: subscription.externalSubscriptionId,
      effectiveFrom,
    });
    subscription.cancelAtPeriodEnd = Boolean(result.cancelAtPeriodEnd);
    if (result.status === 'canceled') {
      subscription.status = 'canceled';
      subscription.canceledAt = result.canceledAt ? new Date(result.canceledAt) : new Date();
    }
    subscription.cancellationLastError = '';
    await subscription.save();
    return {
      status: subscription.status,
      requested: true,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      effectiveAt: result.effectiveAt || null,
      cancellationRequestId,
    };
  } catch (error) {
    subscription.cancellationLastError = String(error.message || error).slice(0, 2000);
    await subscription.save();
    return {
      status: 'pending',
      requested: true,
      retryable: true,
      cancellationRequestId,
      error: subscription.cancellationLastError,
    };
  }
}

// Ends a cancelled subscription whose paid period is over. Safe to repeat.
async function finalizeCancellation(subscriptionId, now = new Date()) {
  const subscription = await BillingSubscription.findById(subscriptionId);
  if (!subscription || TERMINAL_STATUSES.has(subscription.status) || !subscription.cancelAtPeriodEnd
      || !subscription.currentPeriodEnd || subscription.currentPeriodEnd > now) return false;

  if (subscription.provider === 'iyzico') {
    // A renewal captured just before the cancellation still buys its period.
    try {
      const agreements = [];
      for (const reference of agreementReferences(subscription)) agreements.push(await readAgreement(reference));
      const endsAt = accessEnd(agreements, subscription, now);
      if (endsAt > now) {
        subscription.currentPeriodEnd = endsAt;
        await subscription.save();
        return false;
      }
    } catch (error) {
      // Do not end access on a short outage, nor keep it open for ever.
      if (now - subscription.currentPeriodEnd < PROVIDER_CHECK_PATIENCE_MS) return false;
    }
  }

  const tenant = await Tenant.findById(subscription.tenantId);
  // An Enterprise contract signed in the meantime is not part of this subscription.
  if (tenant && tenant.plan !== 'enterprise') {
    await tenantSubscriptionService.applyPlanToTenant(tenant, 'free');
    await tenant.save();
  }
  subscription.status = 'canceled';
  subscription.cancelAtPeriodEnd = false;
  subscription.canceledAt = now;
  await subscription.save();
  if (tenant) await tenantSubscriptionService.syncEntitlementState(tenant._id, { reason: 'subscription_period_ended' });
  return true;
}

function cancellationError(code, message, statusCode = 409) {
  return Object.assign(new Error(message), { code, statusCode });
}

// Self-service: stop renewals and keep access until the paid period ends.
async function cancelForCustomer(tenantId) {
  const subscription = await BillingSubscription.findOne({ tenantId });
  if (!subscription || TERMINAL_STATUSES.has(subscription.status)
      || subscription.provider === 'manual' || !subscription.externalSubscriptionId) {
    throw cancellationError('SubscriptionNotCancelable', 'İptal edilebilecek etkin bir abonelik bulunamadı.');
  }
  if (!subscription.cancelAtPeriodEnd) {
    const result = await requestTenantCancellation(tenantId, { effectiveFrom: 'next_billing_period' });
    if (result.error) {
      console.error('[Billing] Customer cancellation queued for retry');
      return { status: 'pending', effectiveAt: null };
    }
  }
  const ended = await finalizeCancellation(subscription._id);
  const current = await BillingSubscription.findOne({ tenantId });
  if (ended || TERMINAL_STATUSES.has(current.status)) return { status: 'canceled', effectiveAt: current.canceledAt };
  return { status: 'scheduled', effectiveAt: current.currentPeriodEnd };
}

module.exports = { cancelForCustomer, finalizeCancellation, requestTenantCancellation };
