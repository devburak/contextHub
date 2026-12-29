const { ApiToken, ApiUsage, Tenant } = require('@contexthub/common');
const { runUnscoped } = require('@contexthub/common/src/tenantContext');
const apiUsageService = require('./apiUsageService');

const PERIOD_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}T(00|04|08|12|16|20)$/;

function parsePeriod(periodKey) {
  if (!PERIOD_KEY_PATTERN.test(periodKey)) return null;
  const startDate = new Date(`${periodKey}:00:00.000Z`);
  if (Number.isNaN(startDate.getTime())) return null;
  const period = apiUsageService.getFourHourPeriod(startDate);
  // Rejects dates that JavaScript rolls over, such as 30 February.
  return period.periodKey === periodKey ? period : null;
}

// `calls` is the running total of the period, so adding what grew since the last
// report keeps a repeated or late report from being counted twice.
async function saveTotal(tenantId, { period, calls }) {
  const reported = { $ifNull: ['$edgeCalls', 0] };
  const now = new Date();
  await ApiUsage.updateOne(
    { tenantId, period: apiUsageService.FOUR_HOUR_PERIOD, periodKey: period.periodKey },
    [{
      $set: {
        totalCalls: {
          $add: [{ $ifNull: ['$totalCalls', 0] }, { $max: [0, { $subtract: [calls, reported] }] }],
        },
        edgeCalls: { $max: [reported, calls] },
        startDate: period.startDate,
        endDate: period.endDate,
        syncedAt: now,
        createdAt: { $ifNull: ['$createdAt', now] },
        updatedAt: now,
      },
    }],
    { upsert: true }
  );
}

async function saveTotalWithRetry(tenantId, total) {
  try {
    await saveTotal(tenantId, total);
  } catch (error) {
    // The usage sync created the same period at the same moment.
    if (error?.code !== 11000) throw error;
    await saveTotal(tenantId, total);
  }
}

// Adds requests that were answered before they reached this API to the tenant's
// usage, and returns the quota those answers must respect.
async function recordEdgeUsage({ tenantId, periods, tokens = [] }, now = new Date()) {
  return runUnscoped(async () => {
    if (!await Tenant.exists({ _id: tenantId })) return { quota: null };

    for (const total of periods) await saveTotalWithRetry(tenantId, total);

    if (tokens.length) {
      await ApiToken.bulkWrite(tokens.map(({ id, lastUsedAt }) => ({
        updateOne: {
          filter: { _id: id, tenantId },
          update: { $max: { lastUsedAt: new Date(Math.min(lastUsedAt, now.getTime())) } },
        },
      })), { ordered: false });
    }

    const state = await apiUsageService.refreshMonthlyLimitFlag(tenantId, now);
    if (state.skipped || state.isUnlimited || !Number.isFinite(state.limit)) return { quota: null };
    return {
      quota: {
        limit: state.limit,
        usage: state.usage,
        exceeded: state.exceeded,
        periodKey: state.periodKey,
        resetAt: state.resetAt.toISOString(),
      },
    };
  });
}

module.exports = { parsePeriod, recordEdgeUsage };
