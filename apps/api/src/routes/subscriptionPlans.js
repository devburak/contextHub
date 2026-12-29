const SubscriptionPlan = require('@contexthub/common/src/models/SubscriptionPlan');
const apiUsageService = require('../services/apiUsageService');
const tenantSubscriptionService = require('../services/tenantSubscriptionService');
const {
  tenantContext,
  authenticateWithoutTenant,
  requirePlatformRole,
} = require('../middleware/auth');

const LIMIT_USAGE_KEY_MAP = {
  userLimit: 'userCount',
  ownerLimit: 'ownerCount',
  storageLimit: 'storageBytes',
  monthlyRequestLimit: 'monthlyRequests',
};

function isUnlimitedLimit(limit) {
  return limit === null || limit === -1;
}

function buildUsageMetric(current, limit) {
  const numericCurrent = Number.isFinite(Number(current)) ? Number(current) : 0;

  if (isUnlimitedLimit(limit)) {
    return {
      current: numericCurrent,
      limit,
      percentage: 0,
      remaining: Infinity,
      isUnlimited: true,
    };
  }

  const numericLimit = Number.isFinite(Number(limit)) ? Number(limit) : 0;

  return {
    current: numericCurrent,
    limit: numericLimit,
    percentage: numericLimit > 0 ? Math.min(100, (numericCurrent / numericLimit) * 100) : 0,
    remaining: numericLimit > 0 ? Math.max(0, numericLimit - numericCurrent) : 0,
    isUnlimited: false,
  };
}

function getRemainingFromStoredUsage(tenant, limitType, limit) {
  if (isUnlimitedLimit(limit)) {
    return Infinity;
  }

  const usageKey = LIMIT_USAGE_KEY_MAP[limitType];
  const currentValue = usageKey ? (tenant.currentUsage?.[usageKey] || 0) : 0;
  return Math.max(0, limit - currentValue);
}

/**
 * Subscription Plan Management Routes
 * Admin-only endpoints for managing subscription plans
 */
async function subscriptionPlanRoutes(fastify) {

  // Add tenant context to specific routes that need it
  // We'll manually add tenantContext to routes that require tenant
  // The /subscription-plans GET endpoint is excluded as it needs to work without tenant

  /**
   * GET /subscription-plans
   * List all subscription plans
   * PUBLIC: This endpoint is accessible to all authenticated users
   * (including those without a tenant) so they can review the catalog before
   * completing billing setup on their Free bootstrap tenant.
   */
  fastify.get('/subscription-plans', {
    preHandler: [authenticateWithoutTenant],
  }, async function listPlansHandler(request, reply) {
    try {
      // This endpoint is now public to all authenticated users
      // No role check required; this is a read-only catalog.

      const plans = await SubscriptionPlan.getActivePlans();
      
      return reply.send({
        plans: plans.map(plan => ({
          id: plan._id,
          slug: plan.slug,
          name: plan.name,
          description: plan.description,
          price: plan.price,
          billingType: plan.billingType,
          marketing: plan.marketing || {},
          capabilities: plan.capabilities || [],
          features: plan.features || [],
          limits: {
            users: plan.userLimit,
            owners: plan.ownerLimit,
            storage: plan.storageLimit,
            requests: plan.monthlyRequestLimit,
          },
          formattedLimits: {
            storage: plan.formatStorageLimit(),
            requests: plan.formatRequestLimit(),
          },
          isActive: plan.isActive,
        })),
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to list subscription plans');
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to list subscription plans',
      });
    }
  });

  /**
   * GET /subscription-plans/:slug
   * Get a single plan by slug
   */
  fastify.get('/subscription-plans/:slug', {
    preHandler: [tenantContext, fastify.authenticate],
  }, async function getPlanHandler(request, reply) {
    try {
      const { slug } = request.params;
      
      const plan = await SubscriptionPlan.getPlanBySlug(slug);
      
      if (!plan) {
        return reply.code(404).send({
          error: 'NotFound',
          message: 'Subscription plan not found',
        });
      }

      return reply.send({
        plan: {
          id: plan._id,
          slug: plan.slug,
          name: plan.name,
          description: plan.description,
          price: plan.price,
          billingType: plan.billingType,
          features: plan.features || [],
          limits: {
            users: plan.userLimit,
            owners: plan.ownerLimit,
            storage: plan.storageLimit,
            requests: plan.monthlyRequestLimit,
          },
          enterprisePricing: {
            perGBStorage: plan.pricePerGBStorage,
            perThousandRequests: plan.pricePerThousandRequests,
          },
          isActive: plan.isActive,
          sortOrder: plan.sortOrder,
        },
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to get subscription plan');
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to get subscription plan',
      });
    }
  });

  /**
   * PUT /subscription-plans/:slug
   * Update a subscription plan (owner only)
   */
  fastify.put('/subscription-plans/:slug', {
    preHandler: [authenticateWithoutTenant, requirePlatformRole(['admin'])],
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          price: { type: 'number' },
          userLimit: { type: ['number', 'null'] },
          ownerLimit: { type: ['number', 'null'] },
          storageLimit: { type: 'number' },
          monthlyRequestLimit: { type: 'number' },
          features: {
            type: 'array',
            items: { type: 'string', pattern: '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$' },
            uniqueItems: true,
          },
          pricePerGBStorage: { type: 'number' },
          pricePerThousandRequests: { type: 'number' },
          isActive: { type: 'boolean' },
          sortOrder: { type: 'number' },
        },
      },
    },
  }, async function updatePlanHandler(request, reply) {
    try {
      const { slug } = request.params;
      const plan = await SubscriptionPlan.findOne({ slug });
      
      if (!plan) {
        return reply.code(404).send({
          error: 'NotFound',
          message: 'Subscription plan not found',
        });
      }

      // Update fields
      const allowedFields = [
        'name', 'description', 'price', 
        'userLimit', 'ownerLimit', 'storageLimit', 'monthlyRequestLimit',
        'pricePerGBStorage', 'pricePerThousandRequests',
        'features',
        'isActive', 'sortOrder',
      ];

      allowedFields.forEach(field => {
        if (request.body[field] !== undefined) {
          plan[field] = request.body[field];
        }
      });

      await plan.save();

      console.log(`[SubscriptionPlan] Updated plan: ${slug}`);

      return reply.send({
        message: 'Subscription plan updated successfully',
        plan: {
          id: plan._id,
          slug: plan.slug,
          name: plan.name,
          price: plan.price,
          features: plan.features || [],
          limits: {
            users: plan.userLimit,
            owners: plan.ownerLimit,
            storage: plan.storageLimit,
            requests: plan.monthlyRequestLimit,
          },
        },
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to update subscription plan');
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to update subscription plan',
      });
    }
  });

  /**
   * PUT /tenants/:tenantId/subscription
   * Update contract-defined custom limits. Plan entitlement is intentionally
   * absent: paid plans are activated only by verified billing/contract flows.
   */
  fastify.put('/tenants/:tenantId/subscription', {
    preHandler: [authenticateWithoutTenant, requirePlatformRole(['admin'])],
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['customLimits'],
        properties: {
          customLimits: {
            type: 'object',
            properties: {
              userLimit: { type: ['number', 'null'] },
              ownerLimit: { type: ['number', 'null'] },
              storageLimit: { type: ['number', 'null'] },
              monthlyRequestLimit: { type: ['number', 'null'] },
            },
          },
        },
      },
    },
  }, async function updateTenantSubscriptionHandler(request, reply) {
    try {
      const { tenantId } = request.params;
      const { customLimits } = request.body;
      const Tenant = require('@contexthub/common/src/models/Tenant');
      const tenant = await Tenant.findById(tenantId);
      
      if (!tenant) {
        return reply.code(404).send({
          error: 'NotFound',
          message: 'Tenant not found',
        });
      }

      // Update custom limits
      if (customLimits) {
        tenant.customLimits = {
          ...tenant.customLimits,
          ...customLimits,
        };
        
        console.log(`[Tenant] Updated custom limits for ${tenantId}:`, customLimits);
      }

      await tenant.save();

      // Yetki degisimi tek noktadan yayilir: cache invalidation + kota bayragi
      // + edge KV. Gecikmesiz olmali, bu yuzden senkron beklenir.
      await tenantSubscriptionService.syncEntitlementState(tenantId, {
        reason: 'subscription_updated',
      });

      const plan = await tenantSubscriptionService.getPlanPayloadForTenant(tenant);

      return reply.send({
        message: 'Tenant subscription updated successfully',
        tenant: {
          id: tenant._id,
          name: tenant.name,
          plan: tenant.plan,
          currentPlan: tenant.currentPlan,
          planName: plan.name,
          effectivePlan: plan,
          customLimits: tenant.customLimits,
        },
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to update tenant subscription');
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to update tenant subscription',
      });
    }
  });

  /**
   * GET /tenants/:tenantId/limits
   * Get a tenant's current limits (effective limits after custom overrides)
   */
  fastify.get('/tenants/:tenantId/limits', {
    preHandler: [tenantContext, fastify.authenticate],
  }, async function getTenantLimitsHandler(request, reply) {
    try {
      const { tenantId } = request.params;
      
      const Tenant = require('@contexthub/common/src/models/Tenant');
      const tenant = await Tenant.findById(tenantId).populate('currentPlan');
      
      if (!tenant) {
        return reply.code(404).send({
          error: 'NotFound',
          message: 'Tenant not found',
        });
      }

      const userTenantId = request.tenantId;
      
      if (String(userTenantId) !== String(tenantId)) {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'You can only view limits for your own tenant',
        });
      }

      // Get effective limits
      const limits = await tenantSubscriptionService.getEffectiveLimits(tenant);
      const plan = await tenantSubscriptionService.getPlanPayloadForTenant(tenant);

      // Get remaining quotas
      const remaining = {
        users: getRemainingFromStoredUsage(tenant, 'userLimit', limits.userLimit),
        owners: getRemainingFromStoredUsage(tenant, 'ownerLimit', limits.ownerLimit),
        storage: getRemainingFromStoredUsage(tenant, 'storageLimit', limits.storageLimit),
        requests: getRemainingFromStoredUsage(tenant, 'monthlyRequestLimit', limits.monthlyRequestLimit),
      };

      return reply.send({
        tenant: {
          id: tenant._id,
          name: tenant.name,
        },
        plan: {
          slug: plan.slug,
          name: plan.name,
          price: plan.price,
          billingType: plan.billingType,
        },
        limits,
        currentUsage: tenant.currentUsage,
        remaining,
        customLimits: tenant.customLimits,
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to get tenant limits');
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to get tenant limits',
      });
    }
  });

  /**
   * GET /tenants/current/limits
   * Get current tenant's limits (shortcut endpoint)
   */
  fastify.get('/tenants/current/limits', {
    preHandler: [tenantContext, fastify.authenticate],
  }, async function getCurrentTenantLimitsHandler(request, reply) {
    try {
      const userTenantId = request.tenantId;
      
      if (!userTenantId) {
        return reply.code(400).send({
          error: 'BadRequest',
          message: 'No active tenant found',
        });
      }

      const Tenant = require('@contexthub/common/src/models/Tenant');
      const Membership = require('@contexthub/common/src/models/Membership');
      
      const tenant = await Tenant.findById(userTenantId).populate('currentPlan');
      
      if (!tenant) {
        return reply.code(404).send({
          error: 'NotFound',
          message: 'Tenant not found',
        });
      }

      // Get effective limits
      const limits = await tenantSubscriptionService.getEffectiveLimits(tenant);
      const plan = await tenantSubscriptionService.getPlanPayloadForTenant(tenant);

      // Get actual usage counts from database
      const membershipCount = await Membership.countDocuments({ 
        tenantId: userTenantId,
        status: 'active',
      });
      
      const ownerCount = await Membership.countDocuments({ 
        tenantId: userTenantId,
        role: 'owner',
        status: 'active',
      });

      // Get storage usage from Media collection (exclude deleted files)
      const Media = require('@contexthub/common/src/models/Media');
      const mediaAgg = await Media.aggregate([
        { $match: { tenantId: tenant._id, status: { $ne: 'deleted' } } },
        { $project: { totalSize: { $add: [
          { $ifNull: ['$size', 0] },
          { $sum: { $map: { input: { $ifNull: ['$variants', []] }, as: 'variant', in: { $ifNull: ['$$variant.size', 0] } } } },
        ] } } },
        { $group: { _id: null, totalSize: { $sum: '$totalSize' } } },
      ]);
      const mediaStorage = mediaAgg.length > 0 ? mediaAgg[0].totalSize : 0;
      // Files submitted through forms count toward the same quota.
      const FormUpload = require('@contexthub/common/src/models/FormUpload');
      const formUploadStorage = await FormUpload.sumActiveStorage(tenant._id);
      const markdownStorage = await require('../services/contentMarkdown/queue').getStorageBytes(tenant._id);
      const storageUsed = mediaStorage + formUploadStorage + markdownStorage;

      // Get monthly requests from MongoDB + pending 4-hour deltas
      let monthlyRequests = 0;

      try {
        monthlyRequests = await apiUsageService.getMonthlyUsage(userTenantId);
      } catch (error) {
        console.warn('[TenantLimits] Failed to get request stats:', error.message);
      }

      // Calculate usage percentages and remaining
      const usage = {
        users: buildUsageMetric(membershipCount, limits.userLimit),
        owners: buildUsageMetric(ownerCount, limits.ownerLimit),
        storage: {
          ...buildUsageMetric(storageUsed, limits.storageLimit),
          breakdown: { media: mediaStorage, formUploads: formUploadStorage, markdown: markdownStorage },
        },
        requests: buildUsageMetric(monthlyRequests, limits.monthlyRequestLimit),
      };

      return reply.send({
        tenant: {
          id: tenant._id,
          name: tenant.name,
          slug: tenant.slug,
        },
        plan: {
          slug: plan.slug,
          name: plan.name,
          price: plan.price,
          billingType: plan.billingType,
        },
        usage,
        limits,
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to get current tenant limits');
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to get tenant limits',
      });
    }
  });
}

module.exports = subscriptionPlanRoutes;
