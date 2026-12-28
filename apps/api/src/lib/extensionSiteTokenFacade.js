const { Types } = require('mongoose');
const ApiToken = require('@contexthub/common/src/models/ApiToken');
const tenantContext = require('@contexthub/common/src/tenantContext');
const { createApiToken, deleteManagedTokens, updateTokenUses } = require('../services/apiTokenService');
const edgeGatewaySyncService = require('../services/edgeGatewaySyncService');
const roleService = require('../services/roleService');
const { rbac } = require('@contexthub/common');
const { CORE_USES, LIST_IMAGES, READ_PUBLISHED, pluginPermissions } = require('./tokenUses');

const REFERENCE_PATTERN = /^[\w-]{1,64}$/;

class ExtensionSiteTokenError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ExtensionSiteTokenError';
    this.code = code;
  }
}

const invalid = (message) => new ExtensionSiteTokenError(message, 'EXTENSION_SITE_TOKEN_INVALID');

/**
 * Tokens that belong to a website and not to a person: they do not expire, do not
 * depend on an account, and read published items only. A person starts or widens one,
 * and can only pass on what they may do themselves.
 */
function createExtensionSiteTokenFacade(manifest, {
  resolver,
  create = createApiToken,
  sync = edgeGatewaySyncService.syncApiTokenConfig,
  update = updateTokenUses,
  removeAll = deleteManagedTokens,
  findCurrent = ({ tenantId, managedBy }) => ApiToken.findOne({
    tenantId, 'managedBy.plugin': managedBy.plugin, 'managedBy.reference': managedBy.reference, revokedAt: null,
  }).sort({ _id: -1 }),
  knownPermissions = () => roleService.listExtensionPermissions().flatMap(({ permissions }) => [...permissions]),
}) {
  function target({ tenantId, reference }) {
    if (typeof tenantId !== 'string' || !Types.ObjectId.isValid(tenantId)) throw invalid('tenantId is not valid');
    if (typeof reference !== 'string' || !REFERENCE_PATTERN.test(reference)) throw invalid('reference is not valid');
    return { tenantId, managedBy: { plugin: manifest.name, reference } };
  }

  function normalizeUses(uses) {
    if (!Array.isArray(uses) || uses.some((use) => typeof use !== 'string')) throw invalid('uses must be a list');
    const requested = [...new Set([READ_PUBLISHED, ...uses])];
    const known = new Set([...CORE_USES, ...knownPermissions()]);
    const unknown = requested.filter((use) => !known.has(use));
    if (unknown.length) {
      throw new ExtensionSiteTokenError(`not available: ${unknown.join(', ')}`, 'EXTENSION_SITE_TOKEN_USE_UNAVAILABLE');
    }
    return requested;
  }

  /** The person behind the session, or null once it has ended. */
  async function authorize({ session, tenantId, permission }) {
    if (!manifest.permissions.includes(permission)) throw invalid('permission must be declared by the plugin');
    const resolved = await resolver.resolve(session, { tenantId });
    if (!resolved) return null;
    const [membership] = resolved.memberships;
    const holds = (name) => membership?.role === 'owner' || Boolean(membership?.permissions.includes(name));
    if (!holds(permission)) {
      throw new ExtensionSiteTokenError(`${permission} is required`, 'EXTENSION_SITE_TOKEN_FORBIDDEN');
    }
    return { userId: resolved.user._id, holds };
  }

  // Visitors may read and send forms anyway, so nobody needs a permission to pass that on.
  function assertHeld(uses, { holds }) {
    const needed = [
      ...pluginPermissions(uses),
      ...(uses.includes(LIST_IMAGES) ? [rbac.PERMISSIONS.MEDIA_VIEW] : []),
    ];
    const missing = needed.filter((permission) => !holds(permission));
    if (missing.length) {
      throw new ExtensionSiteTokenError(`the person does not have: ${missing.join(', ')}`, 'EXTENSION_SITE_TOKEN_USE_NOT_HELD');
    }
  }

  const inTenant = (tenantId, work) => tenantContext.run({ tenantId }, async () => await work());

  return Object.freeze({
    /**
     * Issues the token of `reference` and ends the one before. Null once the session has
     * ended. The value is returned only here.
     */
    async issue({ session, tenantId, reference, permission, uses = [], name }) {
      const where = target({ tenantId, reference });
      const allowed = normalizeUses(uses);
      const person = await authorize({ session, tenantId, permission });
      if (!person) return null;
      assertHeld(allowed, person);
      return inTenant(tenantId, async () => {
        const { apiToken, token } = await create({
          ...where, userId: person.userId, name, role: 'viewer', scopes: ['read'], canPublish: false, uses: allowed,
        });
        try {
          // The caller uses the token at once, so wait until it is known everywhere.
          await sync({ apiToken });
        } catch (error) {
          await removeAll({ ...where, only: apiToken._id });
          throw error;
        }
        await removeAll({ ...where, except: apiToken._id, userId: person.userId });
        return Object.freeze({ id: apiToken._id.toString(), token, uses: allowed });
      });
    },

    /** Changes what the token may do without changing its value. Null once the session has ended. */
    async setUses({ session, tenantId, reference, permission, uses }) {
      const where = target({ tenantId, reference });
      const allowed = normalizeUses(uses);
      const person = await authorize({ session, tenantId, permission });
      if (!person) return null;
      return inTenant(tenantId, async () => {
        const apiToken = await findCurrent(where);
        if (!apiToken) throw new ExtensionSiteTokenError('there is no token', 'EXTENSION_SITE_TOKEN_NOT_FOUND');
        // What it already has stays, also when somebody with fewer permissions changes the rest.
        assertHeld(allowed.filter((use) => !apiToken.uses.includes(use)), person);
        await update({ apiToken, uses: allowed, userId: person.userId });
        return Object.freeze({ uses: allowed });
      });
    },

    /** Ends every token of `reference`. Needs no person, so that clean-up can run on its own. */
    async revoke({ tenantId, reference }) {
      const where = target({ tenantId, reference });
      return inTenant(tenantId, async () => Object.freeze({ revoked: await removeAll(where) }));
    },
  });
}

module.exports = { ExtensionSiteTokenError, createExtensionSiteTokenFacade };
