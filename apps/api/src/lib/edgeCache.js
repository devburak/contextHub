const edgeCachePurgeService = require('../services/edgeCachePurgeService');

const EDGE_CACHE_HEADER = 'X-Edge-Cache';

// Changing one of these can change what a public or token read returns.
const CONTENT_ROUTE_PATTERN =
  /^\/api\/(contents|categories|tags|galleries|media|menus|placements|collections|forms|custom-field-definitions|tenant-settings|text-files)(\/|$)/;
const UNRELATED_ROUTE_PATTERN = /^\/api\/(forms\/:id\/responses|media\/presign$|placements\/debug-decision$)/;
const PURGE_DELAY_MS = 100;

const scheduledPurges = new Map();

// Marks an answer to an API token as reusable. Call it only when the body holds
// nothing but published data; panel sessions are never marked.
function allowEdgeCache(request, reply, items = []) {
  if (request.authType !== 'api_token') return;
  if (!items.every((item) => item?.status === 'published')) return;
  reply.header(EDGE_CACHE_HEADER, 'public');
}

// Keeps the cache when a content save touched nothing that is published. Both the
// old and the new status are needed: taking an item offline must still purge.
function skipPurgeForUnpublishedSave(request, statuses) {
  request.skipEdgeCachePurge = statuses.every(edgeCachePurgeService.isUnpublishedStatus);
}

function schedulePurge(tenantId, log) {
  if (scheduledPurges.has(tenantId)) return;
  scheduledPurges.set(tenantId, setTimeout(() => {
    scheduledPurges.delete(tenantId);
    edgeCachePurgeService.purgeTenantCache(tenantId).catch((error) => {
      log.error({ err: error, tenantId }, 'Edge cache purge failed');
    });
  }, PURGE_DELAY_MS));
}

// Domain events purge too, but they are delivered later and do not cover
// categories, tags, galleries, media details or custom field definitions.
async function purgeAfterContentChange(request, reply) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || reply.statusCode >= 400) return;
  const route = request.routeOptions?.url || '';
  if (!CONTENT_ROUTE_PATTERN.test(route) || UNRELATED_ROUTE_PATTERN.test(route)) return;
  if (request.skipEdgeCachePurge) return;
  if (!request.tenantId || !edgeCachePurgeService.isEnabled()) return;
  schedulePurge(String(request.tenantId), request.log);
}

module.exports = { EDGE_CACHE_HEADER, allowEdgeCache, purgeAfterContentChange, skipPurgeForUnpublishedSave };
