const localRedisClient = require('../lib/localRedis');
const { getFourHourPeriod, USAGE_KEY_TTL_SECONDS } = require('../services/apiUsageService');
const { ApiToken } = require('@contexthub/common');

const fallbackLastUsed = new Map();
const FALLBACK_INTERVAL_MS = 5 * 60 * 1000;

function recordWithoutRedis(tokenId, now) {
  if (!tokenId) return;
  const lastAttempt = fallbackLastUsed.get(tokenId) || 0;
  if (now.getTime() - lastAttempt < FALLBACK_INTERVAL_MS) return;
  fallbackLastUsed.set(tokenId, now.getTime());
  if (fallbackLastUsed.size > 10000) {
    for (const [id, timestamp] of fallbackLastUsed) {
      if (now.getTime() - timestamp >= FALLBACK_INTERVAL_MS) fallbackLastUsed.delete(id);
    }
  }
  ApiToken.updateOne({ _id: tokenId }, { $max: { lastUsedAt: now } }).catch((error) => {
    fallbackLastUsed.delete(tokenId);
    console.error('[ApiLogger] Failed to record token use without Redis:', error.message);
  });
}

const MAX_USAGE_UNITS = 100;

// Routes declare their quota cost with `config: { usageUnits: n }`. The extra
// cost applies only to successful responses; anything else is a plain request.
function resolveUsageUnits(request, reply) {
  const units = request.routeOptions?.config?.usageUnits;
  if (!Number.isInteger(units) || units < 1 || units > MAX_USAGE_UNITS) return 1;
  return (reply?.statusCode ?? 200) < 400 ? units : 1;
}

async function apiLogger(request, reply) {
  const skipPaths = ['/health', '/favicon.ico', '/robots.txt'];
  if (skipPaths.some(path => request.url.startsWith(path))) {
    return;
  }

  if (request.requestLimitExceeded) {
    return;
  }

  // Signed-in panel use is not metered. Neither are unauthenticated rejections,
  // which carry a caller-supplied tenant ID that nobody has verified.
  if (request.authType === 'jwt' || reply?.statusCode === 401) {
    return;
  }

  try {
    const tenantId = request.tenantId || request.user?.tenantId || null;
    if (!tenantId) {
      return;
    }

    const now = new Date();
    const { periodKey } = getFourHourPeriod(now);
    const tokenId = request.apiTokenUsageAuthorized ? request.apiToken?._id?.toString?.() : null;

    const units = resolveUsageUnits(request, reply);

    setImmediate(() => {
      if (!localRedisClient.isEnabled()) {
        recordWithoutRedis(tokenId, now);
        return;
      }
      localRedisClient.incrementUsageCounter(tenantId, periodKey, USAGE_KEY_TTL_SECONDS, tokenId, units).then((count) => {
        if (count === null) recordWithoutRedis(tokenId, now);
      }).catch((error) => {
        console.error('[ApiLogger] Failed to increment usage counter:', error.message);
        recordWithoutRedis(tokenId, now);
      });
    });
  } catch (error) {
    console.error('[ApiLogger] Error:', error.message);
  }
}

module.exports = apiLogger;
module.exports.resolveUsageUnits = resolveUsageUnits;
