const { Tenant } = require('@contexthub/common');

const subscriptions = require('./tenantSubscriptionService');

const mediaOrigins = [...new Set([
  process.env.R2_PUBLIC_DOMAIN, 'https://media.ctxhub.net',
  'https://storage.ctxhub.net', 'https://contextstore.ikon-x.com.tr',
].filter(Boolean).map(url => url.replace(/\/+$/, '')))];
const mediaRoutes = /^\/api\/(?:media|contents|galleries|collections|collection-types|public|menus|placements|tenant\/info|tenant-settings|categories|tags|forms|search)(?:\/|$)/;
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const origins = mediaOrigins.map(escapeRegex).join('|');

const mediaTenantFields = 'status slug plan +mediaHostname mediaDomain.prefix mediaDomain.reservedPrefixes';

function publicPrefix(tenant) {
  return 'https://' + tenant.mediaHostname + '/' + (tenant.mediaDomain?.prefix ? tenant.mediaDomain.prefix + '/' : '');
}

// A delegated path belongs to another tenant even though the hostname is shared.
function excludeDelegatedPaths(tenant) {
  const prefixes = tenant.mediaDomain?.reservedPrefixes || [];
  return prefixes.length ? '(?!(?:' + prefixes.map(escapeRegex).join('|') + ')/)' : '';
}

function eligible(tenant) {
  return tenant?.status === 'active' && subscriptions.getEffectivePlanSlug(tenant) !== 'free';
}

function rewriteMedia(payload, tenant) {
  if (!eligible(tenant) || !tenant.mediaHostname || !tenant.slug) return payload;
  const pattern = new RegExp('(^|[\\s"\'(<>\\\\])(?:' + origins + ')/' + escapeRegex(tenant.slug) + '/' + excludeDelegatedPaths(tenant), 'g');
  return payload.replace(pattern, (_, delimiter) => delimiter + publicPrefix(tenant));
}

// Editors can submit URLs from a previous API response. Store the canonical
// bucket path so a later disconnect or hostname change also covers those edits.
function canonicalizeMediaInput(request, tenant) {
  if (!request.body || !tenant.mediaHostname || !eligible(tenant) || !mediaRoutes.test(request.routeOptions.url)) return;
  const branded = publicPrefix(tenant);
  const origin = process.env.R2_PUBLIC_DOMAIN?.replace(/\/+$/, '');
  if (!origin) return;
  const payload = JSON.stringify(request.body);
  if (!payload.includes(branded)) return;
  const pattern = new RegExp('(^|[\\s"\'(<>\\\\])' + escapeRegex(branded) + excludeDelegatedPaths(tenant), 'g');
  request.body = JSON.parse(payload.replace(pattern, (_, delimiter) => delimiter + origin + '/' + tenant.slug + '/'));
}

async function presentMediaUrls(request, reply, payload) {
  if (reply.statusCode >= 300 || !request.tenantId || typeof payload !== 'string'
    || !String(reply.getHeader('content-type')).includes('application/json')
    || !mediaRoutes.test(request.routeOptions.url) || !mediaOrigins.some(url => payload.includes(url))) return payload;
  const tenant = request.tenant || await Tenant.findById(request.tenantId).select(mediaTenantFields).lean();
  const result = rewriteMedia(payload, tenant);
  if (result !== payload) {
    reply.header('content-length', Buffer.byteLength(result));
    reply.removeHeader('etag');
  }
  return result;
}

module.exports = { mediaTenantFields, eligible, rewriteMedia, presentMediaUrls, canonicalizeMediaInput };
