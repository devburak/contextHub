const mongoose = require('mongoose');
const { getStore, getTenantId } = require('../tenantContext');
const { TenantScopeError, classifyFilter, isEnforced, normalizeId, report } = require('../tenantScope');

const RESULT_METHODS = [
  'find',
  'findOne',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'findOneAndRemove'
];

const QUERY_METHODS = [
  ...RESULT_METHODS,
  'count',
  'countDocuments',
  'distinct',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany'
];

// Observing still limits these, in requests that name their tenant.
const BASELINE_METHODS = new Set([
  'find',
  'findOne',
  'count',
  'countDocuments',
  'findOneAndUpdate',
  'updateOne',
  'updateMany'
]);

// MongoDB only accepts these as the first stage of a pipeline.
const LEADING_STAGES = ['$geoNear', '$search', '$searchMeta', '$vectorSearch'];

const UNCHECKED_RESULT = Symbol('uncheckedTenantResult');

/**
 * Global tenant enforcement plugin.
 * - Adds tenantId field when missing.
 * - Limits queries and aggregations to the tenant from AsyncLocalStorage context or query options.
 * - Auto-fills tenantId on save/insert when context exists.
 *
 * Without a tenant in the context (cron jobs, sign-in, platform routes) nothing is limited.
 * Work inside a tenant request that needs other tenants uses tenantContext.runUnscoped.
 * Model.bulkWrite and native collection access always need their own tenant filter.
 */
function tenantPlugin(schema) {
  if (schema?.options?.skipTenantEnforcement) {
    return;
  }

  const hasTenantField = !!schema.path('tenantId');

  // If schema has no tenantId and is not explicitly opting in, skip
  if (!hasTenantField && !schema?.options?.enforceTenantEnforcement) {
    return;
  }

  // Add tenantId if not declared but enforcement is explicitly requested
  if (!hasTenantField && schema?.options?.enforceTenantEnforcement) {
    schema.add({
      tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
      }
    });
  } else if (hasTenantField) {
    // Ensure tenantId is indexed if already present
    const hasTenantIndex = schema.indexes().some(([fields]) => Object.prototype.hasOwnProperty.call(fields, 'tenantId'));
    if (!hasTenantIndex) {
      schema.index({ tenantId: 1 });
    }
  }

  const resolveTenantId = (queryOptions) => queryOptions?.tenantId || getTenantId();
  // Cursors and aggregations are not cast after this point, so the type must be right here.
  const castTenantId = (tenantId) => schema.path('tenantId').cast(tenantId);

  QUERY_METHODS.forEach((method) => {
    // deleteOne and updateOne also exist on documents, which were loaded through a query.
    schema.pre(method, { query: true, document: false }, function() {
      const tenantId = resolveTenantId(this.getOptions());
      if (!tenantId) return;

      const filter = this.getFilter();
      const state = classifyFilter(filter, tenantId);
      if (state === 'scoped') return;

      const details = { model: this.model.modelName, operation: method, tenantId, fields: Object.keys(filter) };
      if (isEnforced()) {
        if (state === 'conflict') {
          report('conflict', details);
          throw new TenantScopeError(details.model, method);
        }
        this.where({ tenantId: castTenantId(tenantId) });
        return;
      }

      if (state === 'conflict') report('conflict', details);
      const baseline = this.getOptions().tenantId || getStore()?.tenantNamed;
      if (baseline && BASELINE_METHODS.has(method)) {
        this.where({ tenantId: castTenantId(tenantId) });
      } else if (state === 'missing') {
        if (RESULT_METHODS.includes(method)) this[UNCHECKED_RESULT] = details;
        else report('missing', details);
      }
    });
  });

  // Observing only: tells a harmless short filter from one that reached another tenant.
  schema.post(RESULT_METHODS, { query: true, document: false }, function(result) {
    const details = this[UNCHECKED_RESULT];
    if (!details) return;
    const documents = (Array.isArray(result) ? result : [result])
      .filter((item) => item && typeof item === 'object');
    if (documents.some((item) => item.tenantId && normalizeId(item.tenantId) !== normalizeId(details.tenantId))) {
      report('foreign_result', details);
    } else if (documents.some((item) => !item.tenantId)) {
      report('missing', details);
    }
  });

  schema.pre('aggregate', function() {
    const tenantId = resolveTenantId(this.options);
    if (!tenantId) return;

    const pipeline = this.pipeline();
    const firstOther = pipeline.findIndex((stage) => !stage.$match);
    const matches = (firstOther === -1 ? pipeline : pipeline.slice(0, firstOther)).map((stage) => stage.$match);
    const state = classifyFilter({ $and: matches }, tenantId);
    if (state === 'scoped') return;

    const details = {
      model: this.model().modelName,
      operation: 'aggregate',
      tenantId,
      fields: matches.flatMap((match) => Object.keys(match))
    };
    if (state === 'conflict' || !isEnforced()) report(state, details);
    if (!isEnforced()) return;
    if (state === 'conflict') throw new TenantScopeError(details.model, 'aggregate');
    const position = LEADING_STAGES.some((stage) => pipeline[0]?.[stage]) ? 1 : 0;
    pipeline.splice(position, 0, { $match: { tenantId: castTenantId(tenantId) } });
  });

  // Fills a missing tenant and stops a document that names another one.
  function assignTenant(document, model, operation) {
    const tenantId = resolveTenantId();
    if (!tenantId || !document) return;
    if (!document.tenantId) {
      document.tenantId = tenantId;
    } else if (normalizeId(document.tenantId) !== normalizeId(tenantId)) {
      report('conflict', { model, operation, tenantId });
      if (isEnforced()) throw new TenantScopeError(model, operation);
    }
  }

  schema.pre('save', function() {
    assignTenant(this, this.constructor.modelName, 'save');
  });

  schema.pre('insertMany', function(next, docs) {
    try {
      (Array.isArray(docs) ? docs : [docs]).forEach((doc) => assignTenant(doc, this.modelName, 'insertMany'));
      next();
    } catch (error) {
      next(error);
    }
  });
}

module.exports = tenantPlugin;
