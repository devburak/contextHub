const mongoose = require('mongoose');
const { Schema } = mongoose;

const tenantSchema = new Schema({
  name: { type: String, required: true },
  slug: { type: String, required: true, unique: true },
  accountId: { type: Schema.Types.ObjectId, ref: 'Account', default: null, index: true },
  plan: { type: String, default: 'free' },
  status: {
    type: String,
    default: 'active',
    enum: ['active', 'pending_payment', 'inactive', 'suspended', 'deletion_pending', 'deleted'],
    index: true,
  },
  requestedPlanSlug: { type: String, default: null },
  deletedAt: { type: Date, default: null, index: true },
  deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  statusBeforeDeletion: { type: String, default: null },
  deletionReason: { type: String, default: '', trim: true, maxlength: 1000 },
  deletionRequestId: { type: String, default: null, trim: true },
  purgeAfter: { type: Date, default: null, index: true },
  legalHold: { type: Boolean, default: false, index: true },
  restoredAt: { type: Date, default: null },
  restoredBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  purgedAt: { type: Date, default: null, index: true },
  lifecycleError: { type: String, default: '', trim: true, maxlength: 2000 },
  
  // === SUBSCRIPTION INFO ===
  
  // Current subscription plan reference
  mediaHostname: { type: String, select: false },
  mediaDomain: { type: Schema.Types.Mixed, select: false },

  currentPlan: {
    type: Schema.Types.ObjectId,
    ref: 'SubscriptionPlan',
    default: null, // null = free plan
  },
  
  // Subscription start date
  subscriptionStartDate: {
    type: Date,
    default: null,
  },
  
  // Billing cycle start (for usage tracking)
  billingCycleStart: {
    type: Date,
    default: null,
  },
  
  // Custom limits (overrides plan limits for special cases)
  customLimits: {
    userLimit: { type: Number, default: null },
    ownerLimit: { type: Number, default: null },
    storageLimit: { type: Number, default: null },
    monthlyRequestLimit: { type: Number, default: null },
  },
  
  // Current usage (for quick access, synced daily)
  currentUsage: {
    storageBytes: { type: Number, default: 0 },
    userCount: { type: Number, default: 0 },
    ownerCount: { type: Number, default: 0 },
    monthlyRequests: { type: Number, default: 0 }, // Current month
    lastUpdated: { type: Date, default: null },
  },
  
  // === END SUBSCRIPTION INFO ===
  
  createdAt: { type: Date, default: Date.now },
  provisioningChannel: {
    type: String,
    enum: ['legacy', 'self_service', 'platform', 'enterprise_contract'],
    default: 'legacy',
    index: true,
  },
  updatedAt: { type: Date },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' }
});

// Pre-save middleware to update updatedAt field
tenantSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Pre-findOneAndUpdate middleware to update updatedAt field
tenantSchema.pre('findOneAndUpdate', function(next) {
  this.set({ updatedAt: new Date() });
  next();
});

// Index
tenantSchema.index({ slug: 1 }, { unique: true });
tenantSchema.index({ currentPlan: 1 });
tenantSchema.index({ status: 1 });
tenantSchema.index({ status: 1, purgeAfter: 1, legalHold: 1 });
tenantSchema.index(
  { deletionRequestId: 1 },
  {
    unique: true,
    partialFilterExpression: { deletionRequestId: { $type: 'string' } },
  }
);
// === INSTANCE METHODS ===

const LIMIT_USAGE_KEY_MAP = {
  userLimit: 'userCount',
  ownerLimit: 'ownerCount',
  storageLimit: 'storageBytes',
  monthlyRequestLimit: 'monthlyRequests',
};

/**
 * Get effective limit for a specific metric
 * Priority: customLimits > plan limits > default
 */
tenantSchema.methods.getLimit = async function(limitType) {
  // Check custom limits first
  if (this.customLimits && this.customLimits[limitType] !== null && this.customLimits[limitType] !== undefined) {
    return this.customLimits[limitType];
  }
  
  // Get from plan
  if (this.currentPlan) {
    await this.populate('currentPlan');
    if (this.currentPlan && this.currentPlan[limitType] !== undefined) {
      return this.currentPlan[limitType];
    }
  }
  
  // Default free tier limits
  const defaultLimits = {
    userLimit: 1,
    ownerLimit: 1,
    storageLimit: 500 * 1024 * 1024, // 500 MB
    monthlyRequestLimit: 10000,
  };
  
  return Object.prototype.hasOwnProperty.call(defaultLimits, limitType)
    ? defaultLimits[limitType]
    : 0;
};

/**
 * Check if tenant has reached a specific limit
 */
tenantSchema.methods.hasReachedLimit = async function(limitType) {
  const limit = await this.getLimit(limitType);
  
  // null or -1 means unlimited
  if (limit === null || limit === -1) {
    return false;
  }
  
  const usageKey = LIMIT_USAGE_KEY_MAP[limitType];
  const currentValue = usageKey ? (this.currentUsage?.[usageKey] || 0) : 0;
  
  return currentValue >= limit;
};

/**
 * Check if adding a value would exceed limit
 */
tenantSchema.methods.wouldExceedLimit = async function(limitType, additionalValue = 1) {
  const limit = await this.getLimit(limitType);
  
  // null or -1 means unlimited
  if (limit === null || limit === -1) {
    return false;
  }
  
  const usageKey = LIMIT_USAGE_KEY_MAP[limitType];
  const currentValue = usageKey ? (this.currentUsage?.[usageKey] || 0) : 0;
  
  return (currentValue + additionalValue) > limit;
};

/**
 * Get remaining quota for a limit
 */
tenantSchema.methods.getRemainingQuota = async function(limitType) {
  const limit = await this.getLimit(limitType);
  
  // null or -1 means unlimited
  if (limit === null || limit === -1) {
    return Infinity;
  }
  
  const usageKey = LIMIT_USAGE_KEY_MAP[limitType];
  const currentValue = usageKey ? (this.currentUsage?.[usageKey] || 0) : 0;
  
  return Math.max(0, limit - currentValue);
};

const Tenant = mongoose.model('Tenant', tenantSchema);

module.exports = Tenant;
