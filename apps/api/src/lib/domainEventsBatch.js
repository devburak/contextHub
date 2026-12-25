const { mongoose } = require('@contexthub/common');
const { buildWebhookOutboxJobs } = require('./webhooks');
const {
  isEnabled: isEdgeCachePurgeEnabled,
  purgeTenantCachesForDomainEvents,
  shouldPurgeForEvent
} = require('../services/edgeCachePurgeService');

const DEFAULT_BATCH_LIMIT = 50;
// Events locked to 'processing' for longer than this are considered orphaned
// (the worker crashed/restarted mid-batch) and are reclaimed for reprocessing.
const STALE_PROCESSING_MS = (() => {
  const parsed = Number.parseInt(process.env.DOMAIN_EVENT_STALE_PROCESSING_MS, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2 * 60 * 1000;
})();

const ObjectId = mongoose.Types.ObjectId;
const { tenantKey } = require('./webhookTenant');

function now() {
  return new Date();
}

function ensureDbConnection() {
  const connection = mongoose.connection;
  if (!connection || !connection.db) {
    throw new Error('[domainEventsBatch] MongoDB connection is not ready');
  }
  return connection.db;
}

function resolveCollections() {
  const db = ensureDbConnection();
  return {
    events: db.collection('DomainEvents'),
    webhooks: db.collection('webhooks'),
    outbox: db.collection('WebhookOutbox')
  };
}

async function buildTenantMatchValues(tenantId) {
  const normalized = tenantKey(tenantId);
  if (normalized === null) return [];
  return ObjectId.isValid(normalized) ? [normalized, new ObjectId(normalized)] : [normalized];
}

// Compare-and-swap on the state that was read, so concurrent workers cannot hold
// the same event, while stale 'processing' locks can still be reclaimed.
async function lockEvent(events, event) {
  const lockedAt = now();
  const lock = await events.updateOne(
    { _id: event._id, status: event.status, updatedAt: event.updatedAt },
    { $set: { status: 'processing', updatedAt: lockedAt, lastError: null } }
  );
  return lock.modifiedCount ? { ...event, status: 'processing', updatedAt: lockedAt } : null;
}

// A long batch must not let the locks of its last events go stale. Once half the
// lock time has passed, the lock is renewed, which fails if another worker took it.
async function keepLock(events, event) {
  if (Date.now() - event.updatedAt.getTime() < STALE_PROCESSING_MS / 2) return true;
  return Boolean(await lockEvent(events, event));
}

async function findOwnedPurgeEvents(events, locked) {
  // Webhook retries have already had their chance to invalidate the cache.
  const candidates = locked.filter((event) =>
    !event.retryCount && event.tenantId && shouldPurgeForEvent(event.type)
  );
  if (!candidates.length) return [];

  // Earlier locks can expire while the rest of the batch is being claimed.
  // Match the timestamp as well as the status to detect a reclaimed event.
  const currentLocks = await events.find({
    status: 'processing',
    $or: candidates.map(({ _id, updatedAt }) => ({ _id, updatedAt }))
  }, { projection: { _id: 1 } }).toArray();
  const ownedIds = new Set(currentLocks.map(({ _id }) => String(_id)));
  const staleBefore = Date.now() - STALE_PROCESSING_MS;
  return candidates.filter(({ _id, updatedAt }) =>
    updatedAt.getTime() > staleBefore && ownedIds.has(String(_id))
  );
}

/**
 * Move pending DomainEvents into the webhook outbox.
 *
 * @param {Object} [options]
 * @param {number} [options.limit=50]
 * @param {string} [options.tenantId]
 */
async function processDomainEventsBatch(options = {}) {
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : DEFAULT_BATCH_LIMIT;
  const tenantId = options.tenantId || null;

  const { events, webhooks, outbox } = resolveCollections();

  const staleProcessingBefore = new Date(Date.now() - STALE_PROCESSING_MS);
  const query = {
    $or: [
      { status: 'pending' },
      // Reclaim events orphaned in 'processing' by a crashed/restarted worker.
      { status: 'processing', updatedAt: { $lt: staleProcessingBefore } }
    ]
  };
  if (tenantId) {
    query.tenantId = tenantId;
  }

  const docs = await events
    .find(query)
    .sort({ createdAt: 1 })
    .limit(limit)
    .toArray();

  if (!docs.length) {
    return { processed: 0, queued: 0, skipped: 0, failed: 0 };
  }

  const locked = [];
  for (const event of docs) {
    const lock = await lockEvent(events, event);
    if (lock) locked.push(lock);
  }

  try {
    if (isEdgeCachePurgeEnabled()) {
      const owned = await findOwnedPurgeEvents(events, locked);
      await purgeTenantCachesForDomainEvents(owned);
    }
  } catch (error) {
    // Cache entries also have a short TTL, so purge failures must not block
    // tenant webhooks or leave the domain events unprocessed.
    console.error('[domainEventsBatch] Edge cache purge failed', {
      eventCount: locked.length,
      errorName: error?.name || 'Error',
      errorMessage: error?.message
    });
  }

  let queued = 0;
  let skipped = docs.length - locked.length;
  let failed = 0;

  for (const event of locked) {
    if (!await keepLock(events, event)) {
      skipped += 1;
      continue;
    }

    try {
      const tenantMatchValues = await buildTenantMatchValues(event.tenantId);
      const hookQuery = {
        tenantId: { $in: tenantMatchValues },
        isActive: true
      };

      const hooks = await webhooks.find(hookQuery).toArray();

      if (!hooks.length) {
        skipped += 1;
        const candidateHooks = await webhooks
          .find({ tenantId: { $in: tenantMatchValues } })
          .project({ _id: 1, tenantId: 1, isActive: 1, events: 1 })
          .limit(5)
          .toArray();

        console.warn('[domainEventsBatch] No active webhooks found for tenant', {
          tenantId: event.tenantId,
          eventId: event.id,
          identifiersTried: tenantMatchValues,
          candidatesFound: candidateHooks.length,
          candidateSample: candidateHooks
        });
        await events.updateOne(
          { _id: event._id },
          { $set: { status: 'skipped', updatedAt: now(), lastError: 'No active webhooks' } }
        );
        continue;
      }

      const jobs = buildWebhookOutboxJobs(event, hooks);
      if (!jobs.length) {
        skipped += 1;
        await events.updateOne(
          { _id: event._id },
          { $set: { status: 'skipped', updatedAt: now(), lastError: 'No subscribed webhooks' } }
        );
        continue;
      }

      // Reprocessing an event after a crash must not create duplicate deliveries.
      await outbox.bulkWrite(jobs.map((job) => ({ updateOne: {
        filter: { tenantId: job.tenantId, webhookId: job.webhookId, eventId: job.eventId },
        update: { $setOnInsert: job }, upsert: true
      } })), { ordered: false });
      queued += jobs.length;
      await events.updateOne(
        { _id: event._id },
        { $set: { status: 'queued', updatedAt: now(), lastError: null } }
      );
    } catch (error) {
      failed += 1;
      console.error('[domainEventsBatch] Failed to process event', {
        tenantId: event.tenantId,
        eventId: event.id,
        error
      });
      await events.updateOne(
        { _id: event._id },
        {
          $set: {
            status: 'pending',
            updatedAt: now(),
            lastError: error?.message || 'Failed to queue webhooks'
          },
          $inc: { retryCount: 1 }
        }
      );
    }
  }

  return {
    processed: docs.length,
    queued,
    skipped,
    failed
  };
}

module.exports = {
  DEFAULT_BATCH_LIMIT,
  processDomainEventsBatch,
  __testables: {
    buildTenantMatchValues
  }
};
