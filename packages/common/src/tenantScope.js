const { getStore } = require('./tenantContext');

const LOG_INTERVAL_MS = 10 * 60 * 1000;
const lastLogged = new Map();

class TenantScopeError extends Error {
  constructor(model, operation) {
    super('The requested data is outside the current tenant');
    this.name = 'TenantScopeError';
    this.code = 'TenantScopeConflict';
    this.statusCode = 403;
    this.model = model;
    this.operation = operation;
  }
}

// "observe" keeps the earlier behavior and only logs what "enforce" would change.
function isEnforced() {
  return String(process.env.TENANT_SCOPE_MODE || '').trim().toLowerCase() === 'enforce';
}

// Once per place and interval, so a busy route cannot flood the log.
function report(finding, { model, operation, tenantId, fields = [] }) {
  const route = getStore()?.route || null;
  const key = [finding, model, operation, route, ...fields].join('|');
  const now = Date.now();
  if (now - (lastLogged.get(key) || 0) < LOG_INTERVAL_MS) return;
  if (lastLogged.size >= 5000) lastLogged.clear();
  lastLogged.set(key, now);
  console.warn('[tenantScope]', JSON.stringify({
    finding, mode: isEnforced() ? 'enforce' : 'observe', model, operation, route, tenantId: String(tenantId), fields,
  }));
}

function normalizeId(value) {
  return String(value?._id ?? value ?? '').toLowerCase();
}

function isOperatorObject(value) {
  return Boolean(value) && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).some((key) => key.startsWith('$'));
}

// True when the condition can only match the given tenant.
function isLimitedTo(condition, tenantId) {
  if (!isOperatorObject(condition)) return normalizeId(condition) === normalizeId(tenantId);
  if ('$eq' in condition) return isLimitedTo(condition.$eq, tenantId);
  return Array.isArray(condition.$in) && condition.$in.length > 0
    && condition.$in.every((item) => normalizeId(item) === normalizeId(tenantId));
}

function tenantConditions(filter) {
  if (!filter || typeof filter !== 'object') return [];
  return [
    ...(filter.tenantId === undefined ? [] : [filter.tenantId]),
    ...(Array.isArray(filter.$and) ? filter.$and.flatMap(tenantConditions) : []),
  ];
}

/**
 * @returns {'scoped'|'missing'|'conflict'} whether the filter stays within the tenant
 */
function classifyFilter(filter, tenantId) {
  const conditions = tenantConditions(filter);
  if (!conditions.length) return 'missing';
  return conditions.some((condition) => isLimitedTo(condition, tenantId)) ? 'scoped' : 'conflict';
}

module.exports = {
  TenantScopeError,
  classifyFilter,
  isEnforced,
  normalizeId,
  report,
  __resetReports: () => lastLogged.clear(),
};
