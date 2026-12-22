const { Tenant, Membership, User, Account, BillingAccount, SubscriptionPlan, PlanPrice, rbac } = require('@contexthub/common');
const roleService = require('./roleService');
const tenantSubscriptionService = require('./tenantSubscriptionService');
const accountService = require('./accountService');
const edgeGatewaySyncService = require('./edgeGatewaySyncService');
const { invalidateTenantOriginPolicyCache } = require('./tenantOriginPolicy');
const { mailService } = require('./mailService');
const { hostedOperationsNotificationService } = require('./hostedOperationsNotificationService');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const { ROLE_KEYS } = rbac;
const { isAccountBillingEnabled, getEnabledBillingProviders } = require('../lib/billingConfig');

class TenantService {
  async #formatTenantSummary(tenantDoc) {
    if (!tenantDoc) {
      return null;
    }

    const plan = await tenantSubscriptionService.getPlanPayloadForTenant(tenantDoc);

    return {
      id: tenantDoc._id.toString(),
      name: tenantDoc.name,
      slug: tenantDoc.slug,
      plan: plan.slug,
      planName: plan.name,
      currentPlan: plan,
      features: plan.features || [],
      status: tenantDoc.status,
      createdAt: tenantDoc.createdAt
    };
  }

  #slugify(value) {
    return value
      .toString()
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  }

  async generateUniqueSlug(base) {
    const normalized = this.#slugify(base);
    let candidate = normalized;
    let suffix = 1;

    while (await Tenant.exists({ slug: candidate })) {
      candidate = `${normalized}-${suffix}`;
      suffix += 1;
    }

    return candidate;
  }

  async generateSlugSuggestions(base, limit = 3) {
    const normalized = this.#slugify(base) || 'tenant';
    const suggestions = [];
    let suffix = 1;

    while (suggestions.length < limit) {
      const candidate = `${normalized}-${suffix}`;
      if (!(await Tenant.exists({ slug: candidate }))) {
        suggestions.push(candidate);
      }
      suffix += 1;
    }

    return suggestions;
  }

  async hasOwnedFreeTenant(ownerId) {
    const ownedMemberships = await Membership.find({
      userId: ownerId,
      role: ROLE_KEYS.OWNER,
      status: 'active',
    }).select('tenantId');
    const ownedTenantIds = ownedMemberships.map((membership) => membership.tenantId).filter(Boolean);
    if (ownedTenantIds.length === 0) return false;

    const ownedTenants = await Tenant.find({
      _id: { $in: ownedTenantIds },
      status: { $nin: ['pending_payment', 'deletion_pending', 'deleted'] },
    }).select('plan currentPlan').populate('currentPlan', 'slug');
    return ownedTenants.some(
      (tenant) => tenantSubscriptionService.getEffectivePlanSlug(tenant) === 'free'
    );
  }

  async getCreationOptions(ownerId) {
    const [hasFreeTenant, plans, prices] = await Promise.all([
      this.hasOwnedFreeTenant(ownerId),
      SubscriptionPlan.find({ isActive: true }).sort({ sortOrder: 1, price: 1 }).lean(),
      isAccountBillingEnabled() ? PlanPrice.find({
        active: true,
        provider: { $in: getEnabledBillingProviders() },
        externalPriceId: { $nin: [null, ''] },
        amountMinor: { $gt: 0 },
      }).select('planId').lean() : [],
    ]);
    const paidIds = new Set(prices.map((price) => String(price.planId)));
    return {
      hasFreeTenant,
      plans: plans.map((plan) => ({
        slug: plan.slug,
        name: plan.name,
        description: plan.description || '',
        available: plan.slug === 'free' ? !hasFreeTenant
          : plan.slug !== 'enterprise' && paidIds.has(String(plan._id)),
      })),
    };
  }

  async createTenant({ name, slug, requestedPlanSlug = 'free' }, ownerId) {
    if (!name) {
      throw new Error('Tenant name is required');
    }

    const paid = requestedPlanSlug !== 'free';
    if (paid) {
      const options = await this.getCreationOptions(ownerId);
      if (!options.plans.some((plan) => plan.slug === requestedPlanSlug && plan.available)) {
        const error = new Error('Selected plan is not available for tenant creation');
        error.code = 'PlanUnavailable';
        throw error;
      }
    }

    if (!paid && await this.hasOwnedFreeTenant(ownerId)) {
      const error = new Error(
        'Free tenant sınırına ulaşıldı. Yeni varlığınız için ücretli bir paket seçebilirsiniz.'
      );
      error.code = 'FreeTenantLimit';
      throw error;
    }

    let finalSlug;
    if (slug?.trim()) {
      finalSlug = this.#slugify(slug);
      if (!finalSlug) {
        finalSlug = await this.generateUniqueSlug(name);
      }
      if (await Tenant.exists({ slug: finalSlug })) {
        const error = new Error('Tenant slug already exists');
        error.code = 'SlugConflict';
        error.suggestions = await this.generateSlugSuggestions(finalSlug);
        throw error;
      }
    } else {
      finalSlug = await this.generateUniqueSlug(name);
    }

    const tenant = new Tenant({
      name,
      slug: finalSlug,
      plan: 'free',
      status: paid ? 'pending_payment' : 'active',
      requestedPlanSlug: paid ? requestedPlanSlug : null,
      createdBy: ownerId,
      provisioningChannel: 'self_service',
    });
    await tenantSubscriptionService.applyPlanToTenant(tenant, 'free');
    await tenant.save();
    const owner = await User.findById(ownerId).select('email');
    await accountService.createForTenant(tenant, ownerId, { billingEmail: owner?.email || '' });
    invalidateTenantOriginPolicyCache();

    const ownerRole = await roleService.resolveRole({ tenantId: tenant._id, roleKey: ROLE_KEYS.OWNER })
      || await roleService.resolveRole({ tenantId: null, roleKey: ROLE_KEYS.OWNER });

    const membership = new Membership({
      tenantId: tenant._id,
      userId: ownerId,
      role: ownerRole?.key || ROLE_KEYS.OWNER,
      roleId: ownerRole?._id || null,
      status: 'active',
      createdBy: ownerId
    });
    await membership.save();

    try {
      await edgeGatewaySyncService.syncTenantBundle({ tenantId: tenant._id, tenant });
    } catch (error) {
      console.error('[TenantService] Edge gateway sync failed after tenant create:', error.message);
    }

    try {
      await hostedOperationsNotificationService.notifyTenantCreated({
        tenantName: tenant.name,
        tenantSlug: tenant.slug,
        ownerEmail: owner?.email || '',
        plan: tenant.plan || 'free',
      });
    } catch (error) {
      console.error('[TenantService] Hosted tenant notification failed:', error.message);
    }

    return { tenant, membership };
  }

  async listUserTenants(userId) {
    const memberships = await Membership.find({ userId, status: { $in: ['active', 'pending'] } })
      .populate({
        path: 'tenantId',
        select: 'name slug plan status createdAt currentPlan',
        match: { status: { $nin: ['deletion_pending', 'deleted'] } },
        populate: { path: 'currentPlan' }
      })
      .sort({ createdAt: -1 });

    const visibleMemberships = memberships.filter((membership) => Boolean(membership.tenantId));
    if (!visibleMemberships.length) return [];
    const resolvedRoles = await roleService.resolveMembershipRoles(visibleMemberships);
    const ownerCounts = await Membership.aggregate([
        { $match: { tenantId: { $in: visibleMemberships.map((item) => item.tenantId._id) }, role: 'owner', status: 'active' } },
        { $group: { _id: '$tenantId', count: { $sum: 1 } } },
      ]);
    const ownersByTenant = new Map(ownerCounts.map((item) => [String(item._id), item.count]));
    return Promise.all(visibleMemberships.map(async (membership, index) => {
      const tenantDoc = membership.tenantId;
      const tenantId = tenantDoc?._id?.toString() || membership.tenantId?.toString();
      const { role: roleDoc, permissions } = resolvedRoles[index];
      const ownerCount = ownersByTenant.get(tenantId) || 0;

      return {
        id: membership._id.toString(),
        tenantId,
        tenant: await this.#formatTenantSummary(tenantDoc),
        role: roleDoc?.key || membership.role,
        roleMeta: roleService.formatRole(roleDoc),
        permissions,
        status: membership.status,
        ownerCount // Toplam owner sayısı
      };
    }));
  }

  async acceptMembershipInvitation(userId, tenantId) {
    if (!userId || !tenantId) {
      throw new Error('User and tenant identifiers are required');
    }

    const membership = await Membership.findOne({
      userId,
      tenantId,
      status: { $in: ['pending', 'inactive'] }
    });

    if (!membership) {
      throw new Error('Invitation not found');
    }

    membership.status = 'active';
    membership.acceptedAt = new Date();
    membership.inviteTokenHash = null;
    membership.inviteTokenExpiresAt = null;
    await membership.save();
    await membership.populate('tenantId', 'name slug plan status createdAt');

    const user = await User.findById(userId);
    if (user) {
      if (user.status !== 'active') {
        user.status = 'active';
      }
      user.isEmailVerified = true;
      user.emailVerifiedAt = new Date();
      await user.save();
    }

    return membership;
  }

  async requestOwnershipTransfer(tenantId, currentOwnerId, newOwnerEmail, password) {
    // Şifre doğrulama
    const currentOwner = await User.findById(currentOwnerId);
    if (!currentOwner) {
      throw new Error('Kullanıcı bulunamadı');
    }

    const isPasswordValid = await bcrypt.compare(password, currentOwner.password);
    if (!isPasswordValid) {
      throw new Error('Şifre hatalı');
    }

    // Mevcut kullanıcının owner olduğunu kontrol et
    const currentOwnerMembership = await Membership.findOne({
      userId: currentOwnerId,
      tenantId,
      role: 'owner',
      status: 'active'
    });

    if (!currentOwnerMembership) {
      throw new Error('Bu varlığın sahibi değilsiniz');
    }

    // Tek sahip kontrolü
    const otherOwners = await Membership.countDocuments({
      tenantId,
      role: 'owner',
      status: 'active',
      userId: { $ne: currentOwnerId }
    });

    if (otherOwners > 0) {
      throw new Error('Bu varlığın başka sahipleri var. Direkt olarak görevi bırakabilirsiniz.');
    }

    // Yeni sahibin var olup olmadığını kontrol et
    let newOwner = await User.findOne({ email: newOwnerEmail });
    
    // Yeni sahip yoksa veya üye değilse davet oluştur
    const transferToken = crypto.randomBytes(32).toString('hex');
    const transferTokenHash = await bcrypt.hash(transferToken, 10);
    const transferTokenExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 gün

    if (!newOwner) {
      // Yeni kullanıcı oluştur (pending durumda)
      newOwner = new User({
        email: newOwnerEmail,
        password: crypto.randomBytes(16).toString('hex'), // Geçici şifre
        passwordSet: false,
        firstName: newOwnerEmail.split('@')[0],
        lastName: '',
        status: 'pending'
      });
      await newOwner.save();
    }

    // Yeni sahip için membership kontrolü
    let newOwnerMembership = await Membership.findOne({
      userId: newOwner._id,
      tenantId
    });

    if (!newOwnerMembership) {
      // Yeni membership oluştur
      const ownerRole = await roleService.resolveRole({ tenantId, roleKey: ROLE_KEYS.OWNER });
      
      newOwnerMembership = new Membership({
        tenantId,
        userId: newOwner._id,
        role: 'owner',
        roleId: ownerRole?._id || null,
        status: 'pending',
        inviteTokenHash: transferTokenHash,
        inviteTokenExpiresAt: transferTokenExpiresAt,
        invitedBy: currentOwnerId
      });
      await newOwnerMembership.save();
    } else {
      // Mevcut membership'i güncelle
      newOwnerMembership.role = 'owner';
      newOwnerMembership.status = 'pending';
      newOwnerMembership.inviteTokenHash = transferTokenHash;
      newOwnerMembership.inviteTokenExpiresAt = transferTokenExpiresAt;
      newOwnerMembership.invitedBy = currentOwnerId;
      await newOwnerMembership.save();
    }

    // Tenant bilgilerini al
    const tenant = await Tenant.findById(tenantId);
    const currentOwnerUser = await User.findById(currentOwnerId);
    const currentOwnerName = `${currentOwnerUser.firstName} ${currentOwnerUser.lastName}`.trim();

    // E-posta gönder
    try {
      await mailService.sendOwnershipTransferEmail(
        newOwnerEmail, 
        transferToken, 
        {
          id: tenant._id.toString(),
          name: tenant.name,
          slug: tenant.slug
        },
        currentOwnerName
      );
    } catch (emailError) {
      console.error('Failed to send ownership transfer email:', emailError);
      // E-posta gönderilemese bile devam et
    }

    return {
      message: 'Sahiplik devri talebi gönderildi',
      transferToken, // SADECE TEST İÇİN - Production'da kaldırılmalı
      email: newOwnerEmail,
      expiresAt: transferTokenExpiresAt
    };
  }

  async acceptOwnershipTransfer(tenantId, newOwnerId, token) {
    // Yeni sahibin membership'ini bul
    const newOwnerMembership = await Membership.findOne({
      userId: newOwnerId,
      tenantId,
      role: 'owner',
      status: 'pending'
    });

    if (!newOwnerMembership) {
      throw new Error('Sahiplik devri talebi bulunamadı');
    }

    // Token doğrulama
    if (!newOwnerMembership.inviteTokenHash) {
      throw new Error('Geçersiz devir talebi');
    }

    const isTokenValid = await bcrypt.compare(token, newOwnerMembership.inviteTokenHash);
    if (!isTokenValid) {
      throw new Error('Geçersiz token');
    }

    // Token süresini kontrol et
    if (newOwnerMembership.inviteTokenExpiresAt < new Date()) {
      throw new Error('Token süresi dolmuş');
    }

    // Yeni sahibi aktif et
    newOwnerMembership.status = 'active';
    newOwnerMembership.acceptedAt = new Date();
    newOwnerMembership.inviteTokenHash = null;
    newOwnerMembership.inviteTokenExpiresAt = null;
    await newOwnerMembership.save();

    // Kullanıcıyı aktif et
    const newOwner = await User.findById(newOwnerId);
    if (newOwner && newOwner.status === 'pending') {
      newOwner.status = 'active';
      newOwner.isEmailVerified = true;
      newOwner.emailVerifiedAt = new Date();
      await newOwner.save();
    }

    // Transfer isteğini gönderen owner'ı bul ve admin yap
    // invitedBy field'ı transfer isteğini gönderen user'ı gösterir
    if (newOwnerMembership.invitedBy) {
      const oldOwnerMembership = await Membership.findOne({
        userId: newOwnerMembership.invitedBy,
        tenantId,
        role: 'owner',
        status: 'active'
      });

      if (oldOwnerMembership) {
        // Admin rolüne düşür
        const adminRole = await roleService.resolveRole({ tenantId, roleKey: ROLE_KEYS.ADMIN });
        oldOwnerMembership.role = 'admin';
        oldOwnerMembership.roleId = adminRole?._id || null;
        await oldOwnerMembership.save();
      }
    }

    const tenant = await Tenant.findById(tenantId).select('accountId');
    if (tenant?.accountId) {
      await Account.updateOne(
        { _id: tenant.accountId },
        { $set: { ownerUserId: newOwnerId } }
      );
      if (newOwner?.email) {
        await BillingAccount.updateOne(
          { accountId: tenant.accountId },
          { $set: { billingEmail: newOwner.email } }
        );
      }
    }

    return newOwnerMembership;
  }
}

module.exports = new TenantService();
