const { timingSafeSecretEqual } = require('../middleware/originProtection');
const { parsePeriod, recordEdgeUsage } = require('../services/edgeUsageService');

const MIN_SECRET_BYTES = 32;
const ID_SCHEMA = { type: 'string', pattern: '^[0-9a-fA-F]{24}$' };

async function requireEdgeSecret(request, reply) {
  const secret = process.env.CF_EDGE_CACHE_PURGE_SECRET || '';
  if (Buffer.byteLength(secret, 'utf8') < MIN_SECRET_BYTES) {
    return reply.code(404).send({ error: 'NotFound' });
  }
  const [scheme, token] = String(request.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !timingSafeSecretEqual(token, secret)) {
    return reply.code(401).send({ error: 'Unauthorized' });
  }
}

async function edgeUsageRoutes(fastify) {
  fastify.post('/edge/usage', {
    // Every report comes from the same few addresses.
    config: { rateLimit: false },
    onRequest: requireEdgeSecret,
    schema: {
      hide: true,
      body: {
        type: 'object',
        required: ['tenantId', 'periods'],
        properties: {
          tenantId: ID_SCHEMA,
          periods: {
            type: 'array',
            maxItems: 50,
            items: {
              type: 'object',
              required: ['periodKey', 'calls'],
              properties: {
                periodKey: { type: 'string' },
                calls: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
              },
            },
          },
          tokens: {
            type: 'array',
            maxItems: 100,
            items: {
              type: 'object',
              required: ['id', 'lastUsedAt'],
              properties: { id: ID_SCHEMA, lastUsedAt: { type: 'integer', minimum: 0 } },
            },
          },
        },
      },
    },
  }, async (request, reply) => {
    const { tenantId, tokens } = request.body;
    const periods = request.body.periods.map(({ periodKey, calls }) => ({ period: parsePeriod(periodKey), calls }));
    if (periods.some(({ period }) => !period)) {
      return reply.code(400).send({ error: 'InvalidPeriod', message: 'Unknown usage period' });
    }
    return reply.send(await recordEdgeUsage({ tenantId, periods, tokens }));
  });
}

module.exports = edgeUsageRoutes;
