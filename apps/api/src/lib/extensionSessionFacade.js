const crypto = require('node:crypto');
const { Types } = require('mongoose');
const { User } = require('@contexthub/common');
const tenantContext = require('@contexthub/common/src/tenantContext');
const ApiToken = require('@contexthub/common/src/models/ApiToken');
const {
  authenticate, authenticateWithoutTenant, accountProblem, isBillingWriteRestricted, tenantContext: requestTenant,
} = require('../middleware/auth');
const { getActiveMembershipDetails } = require('../services/authService');
const roleService = require('../services/roleService');
const tokenBlacklist = require('../services/tokenBlacklist');

// A reference to a token is asked for again at every use, so it need not last.
const TOKEN_REFERENCE_SECONDS = 5 * 60;

class ExtensionSessionFacadeError extends Error {
  constructor(message, code = 'EXTENSION_SESSION_INVALID') {
    super(message);
    this.name = 'ExtensionSessionFacadeError';
    this.code = code;
  }
}

/** What a member holds of `permissions`. The owner holds all of them. */
function heldIn(membership, permissions) {
  if (membership.role === 'owner') return [...permissions];
  const held = new Set(membership.permissions);
  return permissions.filter((permission) => held.has(permission));
}

/** Signs references to panel sessions and API tokens, and finds the person and memberships behind one. */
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

  function encodeClaims(claims) {
    const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${body}.${sign(body).toString('base64url')}`;
  }

  /**
   * The creator of an API token, with only the permissions that were given to the token
   * by name and that the creator still has. What the role of the token allows does not count.
   */
  async function resolveToken({ tok, sub, exp }, tenantId) {
    const token = await tenantContext.runUnscoped(() => ApiToken.findOne({ _id: tok, createdBy: sub, revokedAt: null }).lean());
    if (!token || (token.expiresAt && !(token.expiresAt.getTime() > Date.now()))) return null;
    const user = await User.findById(sub).select('-password');
    // As for every API token, the e-mail verification of its creator only concerns signing in.
    if (user?.status !== 'active') return null;

    const ownTenant = String(token.tenantId);
    const memberships = tenantId === undefined || String(tenantId) === ownTenant
      ? await tenantContext.runUnscoped(() => getActiveMembershipDetails(sub, { tenantId: ownTenant }))
      : [];
    return {
      user,
      expiresAt: exp,
      memberships: memberships
        .filter(({ tenant }) => tenant?.status === 'active')
        .map((membership) => ({ ...membership, role: null, permissions: heldIn(membership, token.permissions ?? []) })),
    };
  }

  return Object.freeze({
    encode(claims) {
      return encodeClaims({
        sid: claims.sid ?? claims.jti,
        sub: claims.sub,
        ver: claims.tokenVersion ?? 0,
        exp: claims.exp,
      });
    },

    encodeToken(apiToken) {
      return encodeClaims({
        tok: String(apiToken._id),
        sub: String(apiToken.createdBy),
        exp: Math.floor(Date.now() / 1000) + TOKEN_REFERENCE_SECONDS,
      });
    },

    /**
     * Null once the session has ended. With `tenantId` only that tenant is looked up.
     * References to API tokens count only for a caller that asks for them with `tokens`.
     */
    async resolve(reference, { tenantId, tokens = false } = {}) {
      const session = decode(reference);
      if (!session || !(session.exp * 1000 > Date.now())) return null;
      if (session.tok) return tokens ? resolveToken(session, tenantId) : null;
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

    /** Guards of a GET route for API tokens, which `openToken` then looks at. */
    tokenGuard: Object.freeze([requestTenant, authenticate]),

    /**
     * A reference to the API token of the request. `read` accepts it for a few minutes, and only
     * while the token exists. Null if no permission of the plugin was given to the token by name.
     */
    openToken(request) {
      const { apiToken } = request ?? {};
      if (request?.authType !== 'api_token' || !apiToken?.createdBy || apiToken.uses) return null;
      if (!manifest.permissions.some((permission) => apiToken.permissions?.includes(permission))) return null;
      return Object.freeze({ reference: resolver.encodeToken(apiToken), tenantId: String(apiToken.tenantId) });
    },

    /**
     * Null once the session has ended. With `tenantId` only that tenant is looked up. With
     * `grantable`, each tenant tells which of these permissions the person could pass on.
     */
    async read(reference, { tenantId, grantable } = {}) {
      const passable = grantable === undefined ? null : grantablePermissions(grantable);
      const session = await resolver.resolve(reference, { tenantId, tokens: true });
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
