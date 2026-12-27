const crypto = require('node:crypto');
const { Types } = require('mongoose');
const { User } = require('@contexthub/common');
const tenantContext = require('@contexthub/common/src/tenantContext');
const { authenticateWithoutTenant, accountProblem, isBillingWriteRestricted } = require('../middleware/auth');
const { getActiveMembershipDetails } = require('../services/authService');
const tokenBlacklist = require('../services/tokenBlacklist');

class ExtensionSessionFacadeError extends Error {
  constructor(message, code = 'EXTENSION_SESSION_INVALID') {
    super(message);
    this.name = 'ExtensionSessionFacadeError';
    this.code = code;
  }
}

/**
 * Lets a plugin carry a panel session over to its own server. The plugin gets a
 * signed reference that is of no use to the panel's API, and asks here what the
 * person may do now. The reference ends with the panel session it came from.
 */
function createExtensionSessionFacade(manifest, {
  signingKey,
  findUser = (id) => User.findById(id).select('-password'),
  isRevoked = tokenBlacklist.isJtiRevoked,
  listMemberships = (userId, tenantId) => tenantContext.runUnscoped(
    () => getActiveMembershipDetails(userId, { tenantId })
  ),
  isWriteRestricted = isBillingWriteRestricted,
}) {
  const declared = manifest.permissions;

  const sign = (body) => crypto.createHmac('sha256', signingKey).update(body).digest();

  function decode(reference) {
    const [body, signature, ...rest] = String(reference ?? '').split('.');
    if (!body || !signature || rest.length) return null;
    const provided = Buffer.from(signature, 'base64url');
    const expected = sign(body);
    if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return null;
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  }

  function permissionsIn(membership) {
    if (membership.role === 'owner') return [...declared];
    const held = new Set(membership.permissions);
    return declared.filter((permission) => held.has(permission));
  }

  return Object.freeze({
    /** Guards of a route for every signed-in person, whichever tenant is active. */
    guard: Object.freeze([authenticateWithoutTenant]),

    open(request) {
      const claims = request?.authPayload;
      if (!claims || !request.user) {
        throw new ExtensionSessionFacadeError('a signed-in panel session is required');
      }
      const body = Buffer.from(JSON.stringify({
        sid: claims.sid ?? claims.jti,
        sub: claims.sub,
        ver: claims.tokenVersion ?? 0,
        exp: claims.exp,
      })).toString('base64url');
      return Object.freeze({
        reference: `${body}.${sign(body).toString('base64url')}`,
        tenantId: claims.tenantId || null,
      });
    },

    /** Null once the session has ended. With `tenantId` only that tenant is looked up. */
    async read(reference, { tenantId } = {}) {
      const session = decode(reference);
      if (!session || !(session.exp * 1000 > Date.now())) return null;
      if (await isRevoked(session.sid)) return null;

      const user = await findUser(session.sub);
      if (!user || accountProblem(user) || (user.tokenVersion ?? 0) !== session.ver) return null;

      const known = tenantId === undefined || Types.ObjectId.isValid(tenantId);
      const memberships = known ? await listMemberships(session.sub, tenantId) : [];
      const tenants = await Promise.all(
        memberships
          .filter(({ tenant }) => tenant?.status === 'active')
          .map(async (membership) => ({
            id: membership.tenantId,
            name: membership.tenant.name,
            slug: membership.tenant.slug,
            plan: { slug: membership.tenant.plan, name: membership.tenant.planName },
            permissions: permissionsIn(membership),
            writable: !await isWriteRestricted(membership.tenantId),
          }))
      );
      return {
        user: {
          id: String(user._id),
          name: [user.firstName, user.lastName].filter(Boolean).join(' '),
          email: user.email,
        },
        expiresAt: session.exp,
        tenants,
      };
    },
  });
}

module.exports = { ExtensionSessionFacadeError, createExtensionSessionFacade };
