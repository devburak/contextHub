const crypto = require('node:crypto');
const ApiToken = require('@contexthub/common/src/models/ApiToken');
const { logSecurityEvent } = require('./auditService');
const edgeGatewaySyncService = require('./edgeGatewaySyncService');

const DAY_MS = 24 * 60 * 60 * 1000;

function expiryFromDays(days) {
  return days ? new Date(Date.now() + days * DAY_MS) : null;
}

/** Stores only the hash. The returned `token` is the one time the value is available. */
async function createApiToken({
  tenantId, userId, name, role, scopes, permissions = [], canPublish = true, uses, managedBy, expiresInDays, request,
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
    uses,
    managedBy,
    expiresAt: expiryFromDays(expiresInDays),
    // A managed token must keep working when the person who started it leaves.
    createdBy: managedBy ? undefined : userId,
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
      ...(managedBy ? { uses, managedBy } : {}),
      expiresAt: apiToken.expiresAt,
    },
    request,
  });
  return { apiToken, token };
}

async function updateTokenUses({ apiToken, uses, userId }) {
  const previous = [...apiToken.uses];
  apiToken.uses = uses;
  await apiToken.save();
  await logSecurityEvent({
    action: 'api_token.updated',
    description: `API token güncellendi: ${apiToken.name}`,
    userId,
    tenantId: apiToken.tenantId,
    metadata: { tokenId: apiToken._id.toString(), previousUses: previous, uses },
  });
}

/** Deletes the tokens a plugin looks after under one reference, and returns how many there were. */
async function deleteManagedTokens({ tenantId, managedBy, only, except, userId = null }) {
  const tokens = await ApiToken.find({
    tenantId,
    'managedBy.plugin': managedBy.plugin,
    'managedBy.reference': managedBy.reference,
    ...(only ? { _id: only } : {}),
    ...(except ? { _id: { $ne: except } } : {}),
  });
  for (const token of tokens) {
    await ApiToken.deleteOne({ _id: token._id, tenantId });
    // The API refuses the token from here on, also if the gateway still lets it pass.
    await edgeGatewaySyncService.deleteApiTokenConfig({ hash: token.hash }).catch((error) => {
      console.error('[ApiToken] Failed to delete a managed token from the Edge gateway', error);
    });
    await logSecurityEvent({
      action: 'api_token.deleted',
      description: `API token silindi: ${token.name}`,
      userId,
      tenantId,
      metadata: { tokenId: token._id.toString(), managedBy },
    });
  }
  return tokens.length;
}

module.exports = { createApiToken, deleteManagedTokens, expiryFromDays, updateTokenUses };
