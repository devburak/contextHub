const crypto = require('node:crypto');
const ApiToken = require('@contexthub/common/src/models/ApiToken');
const { logSecurityEvent } = require('./auditService');

const DAY_MS = 24 * 60 * 60 * 1000;

function expiryFromDays(days) {
  return days ? new Date(Date.now() + days * DAY_MS) : null;
}

/** Stores only the hash. The returned `token` is the one time the value is available. */
async function createApiToken({
  tenantId, userId, name, role, scopes, permissions = [], canPublish = true, expiresInDays, request,
}) {
  const token = `ctx_${crypto.randomBytes(32).toString('hex')}`;
  const apiToken = await ApiToken.create({
    tenantId,
    name,
    hash: crypto.createHash('sha256').update(token).digest('hex'),
    role,
    scopes,
    permissions,
    canPublish,
    expiresAt: expiryFromDays(expiresInDays),
    createdBy: userId,
  });

  await logSecurityEvent({
    action: 'api_token.created',
    description: `API token oluşturuldu: ${name}`,
    userId,
    tenantId,
    metadata: {
      tokenId: apiToken._id.toString(),
      role: apiToken.role,
      scopes: apiToken.scopes,
      permissions: apiToken.permissions,
      canPublish: apiToken.canPublish,
      expiresAt: apiToken.expiresAt,
    },
    request,
  });
  return { apiToken, token };
}

module.exports = { createApiToken, expiryFromDays };
