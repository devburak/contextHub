const { rbac } = require('@contexthub/common');

const { ROLE_KEYS, expandPermissions, getRoleLevel } = rbac;

/** What the authenticated member or token of this request may do in the tenant. */
function operatorOf(request) {
  return {
    role: request.userRole,
    level: request.roleLevel ?? getRoleLevel(request.userRole),
    permissions: request.userPermissions || [],
  };
}

/**
 * Nobody can hand out a permission or a role level that they do not have. Owners
 * have everything. `current` is what was granted before and may stay as it is.
 */
function assertCanGrant(operator, { permissions = [], level = 0 }, current = {}) {
  if (operator?.role === ROLE_KEYS.OWNER) return;

  const allowed = new Set([
    ...expandPermissions(operator?.permissions || []),
    ...expandPermissions(current.permissions || []),
  ]);
  const allowedLevel = Math.max(operator?.level ?? 0, current.level ?? 0);
  if (level <= allowedLevel && expandPermissions(permissions).every((permission) => allowed.has(permission))) return;

  const error = new Error('You cannot grant a permission that you do not have');
  error.code = 'PermissionGrantDenied';
  error.statusCode = 403;
  throw error;
}

module.exports = { assertCanGrant, operatorOf };
