const CACHE_INVALIDATING_EVENT_TYPES = new Set([
  'content.created',
  'content.updated',
  'content.published',
  'content.unpublished',
  'content.deleted',
  'form.created',
  'form.updated',
  'placement.created',
  'placement.updated',
  'placement.deleted',
  'menu.created',
  'menu.updated',
  'menu.deleted',
  'tenantSettings.updated',
  'media.updated',
  'collection.created',
  'collection.updated',
  'collection.deleted',
  'collection.entry.created',
  'collection.entry.updated',
  'collection.entry.deleted',
  'gallery.created',
  'gallery.updated',
  'gallery.deleted',
]);

const UNPUBLISHED_STATUSES = new Set(['draft', 'scheduled', 'archived']);
const MAX_TENANTS_PER_PURGE = 100;
const PURGE_TIMEOUT_MS = 5000;

function envFlag(name, fallback = false) {
  const value = process.env[name];
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function getApiToken() {
  return process.env.CF_CACHE_PURGE_API_TOKEN || process.env.CF_API_TOKEN;
}

// The Edge Gateway keeps its responses in the Workers cache, which only the
// Worker itself can purge; the zone API does not reach it.
function getGateway() {
  const url = process.env.CF_EDGE_CACHE_PURGE_URL;
  const secret = process.env.CF_EDGE_CACHE_PURGE_SECRET;
  return url && secret ? { url, secret } : null;
}

function isEnabled() {
  return envFlag('CF_EDGE_CACHE_PURGE_ENABLED', false)
    && Boolean(getGateway() || (process.env.CF_ZONE_ID && getApiToken()));
}

function getTenantCacheTag(tenantId) {
  return `ctxhub-tenant-${String(tenantId)}`;
}

function shouldPurgeForEvent(type) {
  return CACHE_INVALIDATING_EVENT_TYPES.has(type);
}

function isUnpublishedStatus(status) {
  return UNPUBLISHED_STATUSES.has(status);
}

// Taking a published item offline has its own event type, so these two with an
// unpublished status never concern published content. Without a status we purge.
function isUnpublishedContentSave(event) {
  return (event.type === 'content.created' || event.type === 'content.updated')
    && isUnpublishedStatus(event.payload?.status);
}

async function sendPurge(tenantIds) {
  const gateway = getGateway();
  const url = gateway?.url
    || `https://api.cloudflare.com/client/v4/zones/${process.env.CF_ZONE_ID}/purge_cache`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${gateway ? gateway.secret : getApiToken()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(gateway ? { tenantIds } : { tags: tenantIds.map(getTenantCacheTag) }),
    signal: AbortSignal.timeout(PURGE_TIMEOUT_MS),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Cloudflare cache purge failed (${response.status}): ${body.slice(0, 500)}`);
  }
}

async function purgeTenantCache(tenantId) {
  if (!isEnabled()) {
    return { skipped: true, reason: 'edge_cache_purge_disabled' };
  }

  if (!tenantId) {
    return { skipped: true, reason: 'tenant_id_missing' };
  }

  await sendPurge([String(tenantId)]);

  return {
    skipped: false,
    tenantId: String(tenantId),
    tag: getTenantCacheTag(tenantId),
  };
}

// Cloudflare limits how many purge calls an account can make, so a batch of
// events purges each affected tenant once.
async function purgeTenantCachesForDomainEvents(events, findOwnedEvents) {
  if (!isEnabled()) {
    return { skipped: true, reason: 'edge_cache_purge_disabled' };
  }

  const eventsByTenant = new Map();
  for (const event of events) {
    if (!event?.tenantId || !shouldPurgeForEvent(event.type) || isUnpublishedContentSave(event)) continue;
    const tenantId = String(event.tenantId);
    const tenantEvents = eventsByTenant.get(tenantId) || [];
    tenantEvents.push(event);
    eventsByTenant.set(tenantId, tenantEvents);
  }
  if (!eventsByTenant.size) {
    return { skipped: true, reason: 'events_do_not_invalidate_cache' };
  }

  const groups = [...eventsByTenant.values()];
  const tenantIds = [];
  for (let start = 0; start < groups.length; start += MAX_TENANTS_PER_PURGE) {
    const candidates = groups.slice(start, start + MAX_TENANTS_PER_PURGE).flat();
    const owned = findOwnedEvents ? await findOwnedEvents(candidates) : candidates;
    const chunk = [...new Set(owned.map((event) => String(event.tenantId)))];
    if (!chunk.length) continue;
    await sendPurge(chunk);
    tenantIds.push(...chunk);
  }

  if (!tenantIds.length) return { skipped: true, reason: 'no_owned_events' };
  return { skipped: false, tenantIds };
}

module.exports = {
  isEnabled,
  getTenantCacheTag,
  shouldPurgeForEvent,
  isUnpublishedStatus,
  purgeTenantCache,
  purgeTenantCachesForDomainEvents,
};
