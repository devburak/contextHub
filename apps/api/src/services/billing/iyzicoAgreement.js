const iyzicoProvider = require('./iyzicoProvider');

const ENDED_STATUSES = new Set(['CANCELED', 'EXPIRED']);
const CANCELABLE_STATUSES = new Set(['ACTIVE', 'PENDING', 'UNPAID']);

// The detail endpoint is documented as a paged list but also answers with the
// agreement itself. Accept both, and never use a different agreement's data.
async function readAgreement(reference) {
  const result = await iyzicoProvider.retrieveSubscription(reference);
  const candidates = Array.isArray(result?.data?.items) ? result.data.items : [result?.data];
  const agreement = candidates.find((item) => item?.referenceCode === reference);
  if (!agreement) throw new Error('iyzico subscription reference mismatch');
  return agreement;
}

// After an upgrade the paid period can still live on the previous reference.
function agreementReferences(subscription) {
  return [...new Set([
    subscription.externalSubscriptionId,
    subscription.planChangeId ? subscription.previousExternalSubscriptionId : null,
  ].filter(Boolean))];
}

// Only a captured order buys access. The agreement-level endDate does not.
function latestPaidPeriod(agreements, currency) {
  const periods = agreements
    .flatMap((agreement) => agreement?.orders || [])
    .filter((order) => order.orderStatus === 'SUCCESS'
      && (!currency || order.currencyCode === currency)
      && Number(order.startPeriod) > 0
      && Number(order.endPeriod) > Number(order.startPeriod))
    .sort((a, b) => Number(b.endPeriod) - Number(a.endPeriod));
  if (!periods.length) return null;
  return { start: new Date(Number(periods[0].startPeriod)), end: new Date(Number(periods[0].endPeriod)) };
}

function addInterval(start, interval) {
  const end = new Date(start);
  const day = end.getUTCDate();
  end.setUTCMonth(end.getUTCMonth() + (interval === 'year' ? 12 : 1));
  // 31 January + 1 month is the last day of February, not 3 March.
  if (end.getUTCDate() !== day) end.setUTCDate(0);
  return end;
}

// When may access end? Fall back to one interval from the known start only while
// the provider has not listed the captured order yet.
function accessEnd(agreements, subscription, now = new Date()) {
  const paid = latestPaidPeriod(agreements, subscription.currency);
  if (paid) return paid.end;
  if (subscription.status === 'active' && subscription.currentPeriodStart) {
    return addInterval(new Date(subscription.currentPeriodStart), subscription.interval);
  }
  return now;
}

module.exports = {
  CANCELABLE_STATUSES,
  ENDED_STATUSES,
  accessEnd,
  addInterval,
  agreementReferences,
  latestPaidPeriod,
  readAgreement,
};
