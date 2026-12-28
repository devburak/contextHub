const crypto = require('node:crypto');
const { Types } = require('mongoose');
const { User } = require('@contexthub/common');
const tenantContext = require('@contexthub/common/src/tenantContext');
const { authenticateWithoutTenant, accountProblem, isBillingWriteRestricted } = require('../middleware/auth');
const { getActiveMembershipDetails } = require('../services/authService');
const roleService = require('../services/roleService');
const tokenBlacklist = require('../services/tokenBlacklist');

class ExtensionSessionFacadeError extends Error {
  constructor(message, code = 'EXTENSION_SESSION_INVALID') {
    super(message);
    this.name = 'ExtensionSessionFacadeError';
    this.code = code;
  }
}

/** Signs references to panel sessions, and finds the person and memberships behind one. */
function createSessionResolver({ signingKey }) {
  const sign = (body) => crypto.createHmac('sha256', signingKey).update(body).digest();

  function decode(reference) {
    const [body, signature, ...rest] = String(reference ?? '').split('.');
    if (!body || !signature || rest.length) return null;
    const provided = Buffer.from(signature, 'base64url');
    const expected = sign(body);
    if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return null;
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  }

  return Object.freeze({
    encode(claims) {
      const body = Buffer.from(JSON.stringify({
        sid: claims.sid ?? claims.jti,
        sub: claims.sub,
        ver: claims.tokenVersion ?? 0,
        exp: claims.exp,
      })).toString('base64url');
      return `${body}.${sign(body).toString('base64url')}`;
    },

    /** Null once the session has ended. With `tenantId` only that tenant is looked up. */
    async resolve(reference, { tenantId } = {}) {
      const session = decode(reference);
      if (!session || !(session.exp * 1000 > Date.now())) return null;
      if (await tokenBlacklist.isJtiRevoked(session.sid)) return null;

      const user = await User.findById(session.sub).select('-password');
      if (!user || accountProblem(user) || (user.tokenVersion ?? 0) !== session.ver) return null;

      const known = tenantId === undefined || Types.ObjectId.isValid(tenantId);
      const memberships = known
        ? await tenantContext.runUnscoped(() => getActiveMembershipDetails(session.sub, { tenantId }))
        : [];
      return {
        user,
        expiresAt: session.exp,
        memberships: memberships.filter(({ tenant }) => tenant?.status === 'active'),
      };
    },
  });
}

/**
 * Lets a plugin carry a panel session over to its own server. The plugin gets a
 * signed reference that is of no use to the panel's API, and asks here what the
 * person may do now. The reference ends with the panel session it came from.
 */
function createExtensionSessionFacade(manifest, {
  resolver,
  knownPermissions = () => roleService.listExtensionPermissions().flatMap(({ permissions }) => [...permissions]),
}) {
  function heldIn(membership, permissions) {
    if (membership.role === 'owner') return [...permissions];
    const held = new Set(membership.permissions);
    return permissions.filter((permission) => held.has(permission));
  }

  /** The permissions of installed plugins among `requested`, which site tokens can carry. */
  function grantablePermissions(requested) {
    if (!manifest.capabilities.includes('tenant.site-tokens.manage')) {
      throw new ExtensionSessionFacadeError('grantable requires tenant.site-tokens.manage');
    }
    if (!Array.isArray(requested)) throw new ExtensionSessionFacadeError('grantable must be a list');
    const known = new Set(knownPermissions());
    return requested.filter((permission) => known.has(permission));
  }

  return Object.freeze({
    /** Guards of a route for every signed-in person, whichever tenant is active. */
    guard: Object.freeze([authenticateWithoutTenant]),

    open(request) {
      const claims = request?.authPayload;
      if (!claims || !request.user) {
        throw new ExtensionSessionFacadeError('a signed-in panel session is required');
      }
      return Object.freeze({ reference: resolver.encode(claims), tenantId: claims.tenantId || null });
    },

    /**
     * Null once the session has ended. With `tenantId` only that tenant is looked up. With
     * `grantable`, each tenant tells which of these permissions the person could pass on.
     */
    async read(reference, { tenantId, grantable } = {}) {
      const passable = grantable === undefined ? null : grantablePermissions(grantable);
      const session = await resolver.resolve(reference, { tenantId });
      if (!session) return null;
      const { user, expiresAt, memberships } = session;
      const tenants = await Promise.all(memberships.map(async (membership) => ({
        id: membership.tenantId,
        name: membership.tenant.name,
        slug: membership.tenant.slug,
        plan: { slug: membership.tenant.plan, name: membership.tenant.planName },
        permissions: heldIn(membership, manifest.permissions),
        ...(passable && { grantable: heldIn(membership, passable) }),
        writable: !await isBillingWriteRestricted(membership.tenantId),
      })));
      return {
        user: {
          id: String(user._id),
          name: [user.firstName, user.lastName].filter(Boolean).join(' '),
          email: user.email,
        },
        expiresAt,
        tenants,
      };
    },
  });
}

module.exports = { ExtensionSessionFacadeError, createExtensionSessionFacade, createSessionResolver };
