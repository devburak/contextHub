const { User, Membership, Tenant, rbac, ApiToken } = require('@contexthub/common');
const roleService = require('../services/roleService');
const crypto = require('crypto');
const { mediaTenantFields, canonicalizeMediaInput } = require('../services/mediaPresentation');
const tenantContextStore = require('@contexthub/common/src/tenantContext');
const { checkRequestLimit } = require('./requestLimitGuard');
const tokenBlacklist = require('../services/tokenBlacklist');
const {
  getSessionToken,
  enforceCookieCsrf,
} = require('../services/sessionSecurity');
const { logSecurityEvent } = require('../services/auditService');
const { isAccountBillingEnabled } = require('../lib/billingConfig');
const { sendPublishPermissionRequired } = require('../lib/publishPermission');
const { allowsUse, isLimitedToken, pluginPermissions } = require('../lib/tokenUses');

const {
  getRoleLevel,
  ROLE_KEYS,
  DEFAULT_ROLES,
  expandPermissions,
  filterPermissionsByScopes,
  normalizeScopes
} = rbac;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH']);

// API tokens are always presented as `Authorization: Bearer ctx_...`. Dispatch on this
// exact prefix (not a substring match) so a JWT that merely contains "ctx_" cannot be
// misrouted into the API-token path, and vice-versa.
const API_TOKEN_AUTH_PREFIX = 'Bearer ctx_';
const isApiTokenHeader = (authHeader) =>
  typeof authHeader === 'string' && authHeader.startsWith(API_TOKEN_AUTH_PREFIX);

// A guard that has answered the request must return `reply`. Fastify then waits for
// the response to finish and skips the remaining guards and the route handler.
// Returning nothing lets them continue, because sending is asynchronous.

const DELETED_TENANT_STATUSES = new Set(['deletion_pending', 'deleted']);

async function ensureTenantAvailable(tenantId, request, reply, { apiToken = false } = {}) {
  const tenant = await Tenant.findById(tenantId).select(mediaTenantFields).lean();
  if (!tenant) {
    reply.code(404).send({ error: 'TenantNotFound', message: 'Tenant does not exist' });
    return false;
  }

  const isBillingRecoveryRoute = String(request.url || '').startsWith('/api/billing/');
  const unavailable = DELETED_TENANT_STATUSES.has(tenant.status)
    || (apiToken && tenant.status !== 'active')
    || (!apiToken && tenant.status !== 'active' && !isBillingRecoveryRoute);
  if (unavailable) {
    reply.code(403).send({
      error: 'TenantUnavailable',
      message: 'This tenant is inactive, suspended, or deleted',
    });
    return false;
  }
  request.tenant = tenant;
  canonicalizeMediaInput(request, tenant);
  return true;
}

async function isBillingWriteRestricted(tenantId) {
  if (!isAccountBillingEnabled()) return false;
  const { BillingSubscription } = require('@contexthub/common');
  return Boolean(await BillingSubscription.findOne({
    tenantId,
    status: 'past_due',
    gracePeriodEndsAt: { $ne: null, $lte: new Date() },
  }).select('_id'));
}

async function enforceBillingWriteAccess(request, reply) {
  if (SAFE_METHODS.has(request.method)) return true;
  if (String(request.url || '').startsWith('/api/billing/')) return true;
  if (!request.tenantId || !await isBillingWriteRestricted(request.tenantId)) return true;
  reply.code(402).send({
    error: 'BillingWriteRestricted',
    message: 'Payment is overdue. Read access remains available; update payment details in Billing to continue writes.',
  });
  return false;
}

const resolveTokenScopes = (scopes) => {
  const normalized = normalizeScopes(scopes);
  return normalized.length ? normalized : ['read'];
};

const scopeAllowsMethod = (method, scopeSet) => {
  if (SAFE_METHODS.has(method)) {
    return scopeSet.has('read') || scopeSet.has('write') || scopeSet.has('delete');
  }
  if (WRITE_METHODS.has(method)) {
    return scopeSet.has('write');
  }
  if (method === 'DELETE') {
    return scopeSet.has('delete');
  }
  return scopeSet.has('write');
};

// Tenant context middleware - URL'den veya header'dan tenant bilgisini alır
async function tenantContext(request, reply) {
  let tenantId = null;

  // Authorization header kontrolü - Bearer ctx_ ile mi başlıyor?
  const authHeader = request.headers.authorization;
  if (isApiTokenHeader(authHeader)) {
    // API token kullanılıyor - tenant ID'yi token'dan alacağız
    // Bu durumda tenantId kontrolünü atlayalım, authenticate veya validateApiKey set edecek
    return;
  }

  // Query parameter'dan
  if (request.query.tenantId) {
    tenantId = request.query.tenantId;
  }

  // Header'dan
  else if (request.headers['x-tenant-id']) {
    tenantId = request.headers['x-tenant-id'];
  }

  // Subdomain'den (gelecekte)
  // else if (request.headers.host) {
  //   const subdomain = request.headers.host.split('.')[0];
  //   // Subdomain'e göre tenant bulma logic'i
  // }

  if (!tenantId) {
    // Browser sessions derive the tenant from the HttpOnly session cookie.
    if (request.headers.authorization || getSessionToken(request).token) {
      return;
    }

    return reply.code(400).send({
      error: 'Tenant ID required',
      message: 'Please provide tenantId in query params or X-Tenant-ID header'
    });
  }

  request.tenantId = tenantId;
  tenantContextStore.setContext({ tenantId });
}

// API Token Authentication - token'dan tenant ID'yi otomatik alır
async function authenticateApiToken(request, reply) {
  try {
    const authHeader = request.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.code(401).send({
        error: 'Authentication required',
        message: 'Authorization header with Bearer token is required'
      });
    }

    const token = authHeader.substring(7); // Remove 'Bearer ' prefix

    // Token ctx_ ile başlamalı
    if (!token.startsWith('ctx_')) {
      return reply.code(401).send({
        error: 'Invalid token',
        message: 'API token must start with ctx_ prefix'
      });
    }

    // Token'ı hash'le
    const hash = crypto.createHash('sha256').update(token).digest('hex');

    // Token'ı veritabanında ara
    const apiToken = await ApiToken.findOne({ hash, revokedAt: null });

    if (!apiToken) {
      return reply.code(401).send({
        error: 'Invalid token',
        message: 'API token not found or invalid'
      });
    }

    // Token süresini kontrol et
    if (apiToken.expiresAt && new Date(apiToken.expiresAt) < new Date()) {
      return reply.code(401).send({
        error: 'Token expired',
        message: 'API token has expired'
      });
    }

    // Usage timestamps are recorded after the response and flushed from Redis
    // in batches. Claim audit intervals independently so concurrent requests
    // cannot all create the same security event.
    const now = new Date();
    const shouldAuditUsage = !apiToken.lastAuditAt
      || now.getTime() - new Date(apiToken.lastAuditAt).getTime() >= 15 * 60 * 1000;

    // Request'e tenant ve token bilgilerini ekle
    request.tenantId = apiToken.tenantId.toString();
    request.apiToken = apiToken;
    request.authType = 'api_token';
    const effectiveScopes = resolveTokenScopes(apiToken.scopes || []);
    request.tokenScopes = effectiveScopes;

    if (!await ensureTenantAvailable(request.tenantId, request, reply, { apiToken: true })) return reply;

    if (await checkRequestLimit(request, reply)) {
      return reply;
    }

    // API token'ın role'ünü ve level'ını set et
    const tokenRole = apiToken.role || 'viewer';
    request.userRole = tokenRole;
    request.roleLevel = getRoleLevel(tokenRole);

    const limited = isLimitedToken(apiToken);
    if (!allowsUse(apiToken, request.routeOptions?.config?.tokenUse)) {
      return reply.code(403).send({
        error: 'InsufficientPermissions',
        message: 'API token is not meant for this action'
      });
    }

    // The route has agreed to the use of a limited token, so its method does not matter.
    const scopeSet = new Set(effectiveScopes);
    if (!limited && !scopeAllowsMethod(request.method, scopeSet)) {
      return reply.code(403).send({
        error: 'InsufficientPermissions',
        message: 'API token scope does not allow this action'
      });
    }

    request.draftsOnly = apiToken.canPublish === false;
    if (request.draftsOnly && !limited && !SAFE_METHODS.has(request.method)
      && !request.routeOptions?.config?.allowsDraftWrites) {
      return sendPublishPermissionRequired(reply);
    }

    const roleDoc = await roleService.resolveRole({ tenantId: request.tenantId, roleKey: tokenRole });
    const fallbackRole = DEFAULT_ROLES.find((role) => role.key === tokenRole);
    const rolePermissions = roleDoc?.permissions || fallbackRole?.permissions || [];
    const expandedPermissions = expandPermissions([
      ...rolePermissions,
      ...(Array.isArray(apiToken.permissions) ? apiToken.permissions : []),
    ]);
    const scopedPermissions = filterPermissionsByScopes(expandedPermissions, effectiveScopes);
    const normalizedPermissions = expandPermissions([
      ...scopedPermissions,
      ...(limited ? pluginPermissions(apiToken.uses) : []),
    ]);
    request.userPermissions = normalizedPermissions;
    request.userPermissionSet = new Set(normalizedPermissions);

    // API token için user context'i oluştur
    // Token'ı oluşturan user varsa onu kullan, yoksa minimal context oluştur
    if (apiToken.createdBy) {
      const user = await User.findById(apiToken.createdBy).select('-password');
      if (user) {
        // How long the token works is its own setting. The creator's e-mail
        // verification only concerns signing in.
        if (!ensureEnabledAccount(user, reply)) return reply;
        request.user = user;
      }
    }

    // User bulunamazsa, minimal user context oluştur (API token için)
    // createdBy/updatedBy field'ları optional olduğu için bu yeterli
    if (!request.user) {
      request.user = {
        _id: apiToken._id, // Token'ın kendi ID'si userId olarak kullanılır
        name: apiToken.name,
        isApiToken: true
      };
    }

    tenantContextStore.setContext({
      tenantId: request.tenantId,
      userId: request.user?._id?.toString?.()
    });

    if (!await enforceBillingWriteAccess(request, reply)) return reply;

    request.apiTokenUsageAuthorized = true;
    if (shouldAuditUsage) {
      setImmediate(() => {
        ApiToken.updateOne({
          _id: apiToken._id,
          revokedAt: null,
          $or: [
            { lastAuditAt: null },
            { lastAuditAt: { $lte: new Date(now.getTime() - 15 * 60 * 1000) } },
          ],
        }, { $set: { lastAuditAt: now } }).then((result) => {
          if (!result.modifiedCount) return;
          return logSecurityEvent({
            action: 'api_token.used',
            description: `API token kullanıldı: ${apiToken.name}`,
            userId: apiToken.createdBy || null,
            tenantId: apiToken.tenantId,
            metadata: {
              tokenId: apiToken._id.toString(),
              name: apiToken.name,
              scopes: effectiveScopes,
              role: tokenRole,
              method: request.method,
              path: request.url,
            },
            request,
          });
        }).catch((error) => {
          request.log?.error?.({ err: error }, 'Failed to audit API token use');
        });
      });
    }

  } catch (err) {
    return reply.code(401).send({
      error: 'Authentication failed',
      message: err.message
    });
  }
}

async function verifyJwtSession(request, reply) {
  const { token, source } = getSessionToken(request);
  if (!token) {
    reply.code(401).send({
      error: 'Authentication required',
      message: 'A valid session is required',
    });
    return null;
  }

  let decoded;
  try {
    decoded = request.server.jwt.verify(token);
  } catch (error) {
    reply.code(401).send({ error: 'Authentication failed', message: 'Invalid or expired session' });
    return null;
  }

  request.authToken = token;
  request.authSource = source;
  request.authPayload = decoded;

  if (!enforceCookieCsrf(request, reply, decoded)) {
    return null;
  }

  if (decoded.jti && await tokenBlacklist.isJtiRevoked(decoded.jti)) {
    reply.code(401).send({ error: 'Session expired', message: 'Please login again' });
    return null;
  }

  return decoded;
}

const ACCOUNT_DISABLED = Object.freeze({
  error: 'AccountDisabled',
  message: 'This account is inactive or suspended',
});

function ensureEnabledAccount(user, reply) {
  if (user.status === 'active') return true;
  reply.code(403).send(ACCOUNT_DISABLED);
  return false;
}

/** Why this account cannot use a session, or null. */
function accountProblem(user) {
  if (user.status !== 'active') return ACCOUNT_DISABLED;

  const reverificationDays = Number(process.env.EMAIL_REVERIFICATION_DAYS) || 90;
  const verificationReference = user.emailVerifiedAt || user.createdAt;
  const verificationExpired = Boolean(
    user.isEmailVerified
    && verificationReference
    && Date.now() - new Date(verificationReference).getTime()
      >= reverificationDays * 24 * 60 * 60 * 1000
  );

  if (!user.isEmailVerified || verificationExpired) {
    return {
      error: 'EmailVerificationRequired',
      message: 'Email verification is required before continuing',
    };
  }

  return null;
}

function ensureActiveUser(user, reply) {
  const problem = accountProblem(user);
  if (!problem) return true;
  reply.code(403).send(problem);
  return false;
}

// Browser session authentication plus separate ctx_ API token support.
async function authenticate(request, reply) {
  const authHeader = request.headers.authorization;

  // API token kontrolü - Bearer ctx_ ile başlıyorsa
  if (isApiTokenHeader(authHeader)) {
    return await authenticateApiToken(request, reply);
  }

  try {
    const decoded = await verifyJwtSession(request, reply);
    if (!decoded) return reply;
    // Set before the checks below so rejected panel requests stay unmetered too.
    request.authType = 'jwt';

    // Token'dan user bilgisini al
    const userId = decoded.sub;
    // Prefer explicit tenantId from header/query; fallback to token claim if missing
    const providedTenantId = request.tenantId || request.headers['x-tenant-id'] || request.query?.tenantId;
    const tokenTenantId = decoded.tenantId || decoded.tenant_id || decoded.tenant;
    if (providedTenantId) {
      if (!tokenTenantId || tokenTenantId.toString() !== providedTenantId.toString()) {
        return reply.code(403).send({
          error: 'SessionTenantMismatch',
          message: 'Switch tenant through the session endpoint before accessing this tenant'
        });
      }
      request.tenantId = providedTenantId;
    } else if (tokenTenantId) {
      request.tenantId = tokenTenantId;
    } else {
      return reply.code(400).send({
        error: 'Tenant ID required',
        message: 'Please provide tenantId in query params, X-Tenant-ID header, or include tenantId in the JWT'
      });
    }

    if (!userId) {
      return reply.code(401).send({ error: 'Invalid token', message: 'User ID not found in token' });
    }

    // User'ı veritabanından getir
    const user = await User.findOne({ _id: userId }).select('-password');
    if (!user) {
      return reply.code(401).send({ error: 'User not found', message: 'User does not exist' });
    }
    if (!ensureActiveUser(user, reply)) return reply;

    const payloadTokenVersion = decoded.tokenVersion ?? 0;
    const currentTokenVersion = user.tokenVersion ?? 0;

    if (payloadTokenVersion !== currentTokenVersion) {
      return reply.code(401).send({ error: 'Session expired', message: 'Please login again' });
    }

    const tenantId = request.tenantId;

    if (!await ensureTenantAvailable(tenantId, request, reply)) return reply;

    // User'ın bu tenant'taki membership'ini kontrol et
    const membership = await Membership.findOne({
      userId,
      tenantId,
      status: 'active'
    });

    if (!membership) {
      return reply.code(403).send({
        error: 'Access denied',
        message: 'User does not have access to this tenant'
      });
    }

    if (!await enforceBillingWriteAccess(request, reply)) return reply;

    // Panel sessions are exempt from the monthly request quota (see apiLogger),
    // so an exhausted tenant can still manage content and upgrade its plan.

    const { role: roleDoc, permissions } = await roleService.ensureRoleReference(membership, tenantId);

    const roleKey = roleDoc?.key || membership.role || ROLE_KEYS.VIEWER;
    const roleLevel = roleDoc?.level ?? getRoleLevel(roleKey);

    // Request'e user ve membership bilgilerini ekle
    request.user = user;
    request.membership = membership;
    request.userRole = roleKey;
    request.role = roleDoc ? roleService.formatRole(roleDoc) : null;
    request.roleLevel = roleLevel;
    request.userPermissions = permissions;
    request.userPermissionSet = new Set(expandPermissions(permissions));
    tenantContextStore.setContext({
      tenantId,
      userId: user._id?.toString?.()
    });

  } catch (err) {
    return reply.code(401).send({ error: 'Authentication failed', message: err.message });
  }
}

// JWT Authentication without tenant check - for listing all user's tenants
async function authenticateWithoutTenant(request, reply) {
  return authenticateUserSession(request, reply, { requireActiveUser: true });
}

// A valid session can sign out even when the account cannot use other routes.
async function authenticateSessionOnly(request, reply) {
  return authenticateUserSession(request, reply, { requireActiveUser: false });
}

async function authenticateUserSession(request, reply, { requireActiveUser }) {
  try {
    const decoded = await verifyJwtSession(request, reply);
    if (!decoded) return reply;

    // Token'dan user bilgisini al
    const userId = decoded.sub;

    if (!userId) {
      return reply.code(401).send({ error: 'Invalid token', message: 'User ID not found in token' });
    }

    // User'ı veritabanından getir
    const user = await User.findOne({ _id: userId }).select('-password');
    if (!user) {
      return reply.code(401).send({ error: 'User not found', message: 'User does not exist' });
    }
    if (requireActiveUser && !ensureActiveUser(user, reply)) return reply;

    const payloadTokenVersion = decoded.tokenVersion ?? 0;
    const currentTokenVersion = user.tokenVersion ?? 0;

    if (payloadTokenVersion !== currentTokenVersion) {
      return reply.code(401).send({ error: 'Session expired', message: 'Please login again' });
    }

    // Request'e user bilgisini ekle (tenant kontrolü yapma)
    request.user = user;
    tenantContextStore.setContext({ userId: user._id?.toString?.() });

  } catch (err) {
    return reply.code(401).send({ error: 'Authentication failed', message: err.message });
  }
}

// Role-based authorization middleware
function requireRole(allowedRoles) {
  return async function(request, reply) {
    if (!request.userRole) {
      return reply.code(401).send({ error: 'Authentication required' });
    }

    const userLevel = request.roleLevel ?? getRoleLevel(request.userRole);
    const requiredLevels = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];

    const hasPermission = requiredLevels.some((roleKey) => {
      const requiredLevel = getRoleLevel(roleKey);
      return userLevel >= requiredLevel;
    });

    if (!hasPermission) {
      return reply.code(403).send({ 
        error: 'Insufficient permissions',
        message: `Required roles: ${allowedRoles.join(', ')}. Current role: ${request.userRole}` 
      });
    }
  };
}

function requirePermission(requiredPermissions, options = {}) {
  const { mode = 'all' } = options;
  const requiredList = Array.isArray(requiredPermissions)
    ? requiredPermissions.filter(Boolean)
    : [requiredPermissions].filter(Boolean);

  return async function(request, reply) {
    // Owners bypass permission checks
    if (request.userRole === 'owner') {
      return;
    }

    if (!request.userPermissionSet) {
      request.userPermissionSet = new Set(expandPermissions(request.userPermissions || []));
    }

    const userPermissions = request.userPermissionSet;

    const check = mode === 'any'
      ? requiredList.some((permission) => userPermissions.has(permission))
      : requiredList.every((permission) => userPermissions.has(permission));

    if (!check) {
      return reply.code(403).send({
        error: 'Insufficient permissions',
        message: `Required permissions: ${requiredList.join(', ')}`
      });
    }
  };
}

const PLATFORM_ROLE_LEVELS = Object.freeze({
  none: 0,
  support: 10,
  admin: 20,
});

function requirePlatformRole(allowedRoles = ['admin']) {
  const roles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  const minimumLevel = Math.min(...roles.map((role) => PLATFORM_ROLE_LEVELS[role] ?? Infinity));

  return async function(request, reply) {
    const platformRole = request.user?.platformRole || 'none';
    const level = PLATFORM_ROLE_LEVELS[platformRole] ?? 0;

    if (!Number.isFinite(minimumLevel) || level < minimumLevel) {
      return reply.code(403).send({
        error: 'PlatformAccessRequired',
        message: 'This operation requires a platform administrator role',
      });
    }
  };
}

// Owner-only middleware
const requireOwner = requireRole(['owner']);

// Admin+ middleware  
const requireAdmin = requireRole(['admin', 'owner']);

// Editor+ middleware
const requireEditor = requireRole(['editor', 'admin', 'owner']);

// Author+ middleware  
const requireAuthor = requireRole(['author', 'editor', 'admin', 'owner']);

module.exports = {
  accountProblem,
  isBillingWriteRestricted,
  isApiTokenHeader,
  tenantContext,
  authenticate,
  authenticateWithoutTenant,
  authenticateSessionOnly,
  requireRole,
  requireOwner,
  requireAdmin,
  requireEditor,
  requireAuthor,
  requirePermission,
  requirePlatformRole
};
