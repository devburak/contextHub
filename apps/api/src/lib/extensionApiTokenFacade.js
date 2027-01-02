const { createApiToken } = require('../services/apiTokenService');
const edgeGatewaySyncService = require('../services/edgeGatewaySyncService');
const roleService = require('../services/roleService');
const ApiToken = require('@contexthub/common/src/models/ApiToken');

const ISSUABLE_ROLES = new Set(['viewer', 'author', 'editor']);
const ISSUABLE_SCOPES = new Set(['read', 'write']);
const MAX_EXPIRY_DAYS = 365;

class ExtensionApiTokenFacadeError extends Error {
  constructor(message, code = 'EXTENSION_API_TOKEN_INVALID') {
    super(message);
    this.name = 'ExtensionApiTokenFacadeError';
    this.code = code;
  }
}

function validate({ name, role, scopes, canPublish, expiresInDays, permissions } = {}, grantable) {
  const normalizedName = typeof name === 'string' ? name.trim() : '';
  if (!normalizedName || normalizedName.length > 200) {
    throw new ExtensionApiTokenFacadeError('token name must have 1-200 characters');
  }
  if (!ISSUABLE_ROLES.has(role)) {
    throw new ExtensionApiTokenFacadeError('token role must be viewer, author or editor');
  }
  if (!Array.isArray(scopes) || !scopes.length || scopes.some((scope) => !ISSUABLE_SCOPES.has(scope))) {
    throw new ExtensionApiTokenFacadeError('token scopes must be read and/or write');
  }
  if (typeof canPublish !== 'boolean') {
    throw new ExtensionApiTokenFacadeError('canPublish must be stated');
  }
  if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > MAX_EXPIRY_DAYS) {
    throw new ExtensionApiTokenFacadeError(`expiresInDays must be between 1 and ${MAX_EXPIRY_DAYS}`);
  }
  if (permissions !== undefined && (!Array.isArray(permissions) || grantable(permissions).length !== permissions.length)) {
    throw new ExtensionApiTokenFacadeError('token permissions must be permissions of installed plugins');
  }
  return {
    name: normalizedName, role, scopes: [...new Set(scopes)], canPublish, expiresInDays,
    ...(permissions?.length ? { permissions: [...new Set(permissions)] } : {}),
  };
}

function createExtensionApiTokenFacade({
  create = createApiToken,
  sync = edgeGatewaySyncService.syncApiTokenConfig,
  remove = (id, tenantId) => ApiToken.deleteOne({ _id: id, tenantId }),
  knownPermissions = () => roleService.listExtensionPermissions().flatMap(({ permissions }) => [...permissions]),
} = {}) {
  /** The permissions of installed plugins among `requested`, which a token can be given by name. */
  function grantable(requested) {
    const known = new Set(knownPermissions());
    return requested.filter((permission) => known.has(permission));
  }

  return Object.freeze({
    grantable,

    /**
     * Issues a token for the tenant of an authenticated owner session, which is
     * also who may create tokens in the panel. The value is returned only here.
     */
    async issue(request, input) {
      const userId = request?.user?._id;
      if (request?.authType !== 'jwt' || request.userRole !== 'owner' || !request.tenantId || !userId) {
        throw new ExtensionApiTokenFacadeError(
          'only an owner session can issue API tokens',
          'EXTENSION_API_TOKEN_OWNER_REQUIRED'
        );
      }
      const { apiToken, token } = await create({
        ...validate(input, grantable), tenantId: request.tenantId, userId, request,
      });
      try {
        // The caller uses the token at once, so wait until it is known everywhere.
        await sync({ apiToken });
      } catch (error) {
        await remove(apiToken._id, request.tenantId);
        throw error;
      }
      return Object.freeze({ id: apiToken._id.toString(), token, expiresAt: apiToken.expiresAt });
    },
  });
}

module.exports = { ExtensionApiTokenFacadeError, createExtensionApiTokenFacade };
