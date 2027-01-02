const {
  User,
  Membership,
  Tenant,
  Account,
  BillingAccount,
  rbac,
  mongoose,
  ActivityLog,
  AuthMfaChallenge,
} = require('@contexthub/common');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const accountProofService = require('./accountProofService');
const roleService = require('./roleService');
const { accountDeletionRegistry } = require('../lib/extensionAccountDeletion');
const { assertCanGrant } = require('../lib/permissionGrants');
const { mailService } = require('./mailService');
const { hostedOperationsNotificationService } = require('./hostedOperationsNotificationService');

// Arayüz dili tercihi için desteklenen değerler. packages/common User şemasındaki
// enum ile aynı kümedir; ikisi birlikte güncellenmelidir.
const SUPPORTED_UI_LANGUAGES = ['tr', 'en'];

const { ROLE_KEYS } = rbac;
const SOFT_DELETED_TENANT_STATUSES = new Set(['deletion_pending', 'deleted']);

// Eski istemciler profili adresle birlikte gönderir; aynı adres sorun değildir.
// Değişiklik yalnızca emailChangeService üzerinden, doğrulanarak yapılır.
function assertSameEmail(user, email) {
  if (String(email || '').trim().toLowerCase() === user.email) return;
  const error = new Error('E-posta adresi yalnızca doğrulanarak değiştirilebilir');
  error.code = 'EmailChangeVerificationRequired';
  error.statusCode = 400;
  throw error;
}

// Only an owner may grant the owner role or change the membership of an owner.
function assertOwnerOperator(operator) {
  if (operator?.role === ROLE_KEYS.OWNER) return;
  const error = new Error('Only an owner can assign the owner role or change another owner');
  error.code = 'OWNER_REQUIRED';
  throw error;
}

async function assertOtherActiveOwner(userId, tenantId) {
  const otherOwnerExists = await Membership.exists({
    tenantId,
    role: ROLE_KEYS.OWNER,
    status: 'active',
    userId: { $ne: userId }
  });
  if (otherOwnerExists) return;
  const error = new Error('The last active owner cannot be changed');
  error.code = 'LAST_OWNER';
  throw error;
}

class UserService {
  async getUserById(userId, tenantId) {
    return await User.findOne({ _id: userId, tenantId }).select('-password');
  }

  async getUserByEmail(email, tenantId) {
    return await User.findOne({ email, tenantId });
  }

  async getUsersByTenant(tenantId, options = {}) {
    const {
      page = 1,
      limit = 10,
      search = '',
      status,
      role
    } = options;

    const pageNumber = Math.max(1, Number.isFinite(Number(page)) ? Number(page) : 1);
    const limitNumber = Math.max(1, Number.isFinite(Number(limit)) ? Number(limit) : 10);
    const skip = (pageNumber - 1) * limitNumber;

    let tenantObjectId;
    try {
      tenantObjectId = new mongoose.Types.ObjectId(tenantId);
    } catch (error) {
      throw new Error('Invalid tenant identifier');
    }

    const membershipMatch = { tenantId: tenantObjectId };

    if (status && status !== 'all') {
      membershipMatch.status = status;
    }

    if (role && role !== 'all') {
      membershipMatch.role = role;
    }

    const pipeline = [
      { $match: membershipMatch },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          as: 'user'
        }
      },
      { $unwind: '$user' }
    ];

    if (search) {
      const regex = new RegExp(search, 'i');
      pipeline.push({
        $match: {
          $or: [
            { 'user.firstName': regex },
            { 'user.lastName': regex },
            { 'user.email': regex }
          ]
        }
      });
    }

    pipeline.push(
      { $sort: { 'user.createdAt': -1 } },
      {
        $facet: {
          data: [
            { $skip: skip },
            { $limit: limitNumber },
            {
              $project: {
                _id: 0,
                id: { $toString: '$user._id' },
                email: '$user.email',
                firstName: '$user.firstName',
                lastName: '$user.lastName',
                username: '$user.username',
                status: '$status',
                role: '$role',
                createdAt: '$user.createdAt',
                lastLoginAt: '$user.lastLoginAt',
                lastInvitedAt: '$lastInvitedAt',
                inviteTokenExpiresAt: '$inviteTokenExpiresAt'
              }
            }
          ],
          totalCount: [
            { $count: 'count' }
          ]
        }
      },
      {
        $addFields: {
          total: {
            $ifNull: [{ $arrayElemAt: ['$totalCount.count', 0] }, 0]
          }
        }
      },
      {
        $project: {
          data: 1,
          total: 1
        }
      }
    );

    const [aggregateResult = {}] = await Membership.aggregate(pipeline);
    const users = Array.isArray(aggregateResult.data) ? aggregateResult.data : [];
    const total = aggregateResult.total || 0;

    const totalPages = limitNumber ? Math.ceil(total / limitNumber) : 0;
    const offset = total === 0 ? 0 : Math.min(skip, Math.max(total - 1, 0));

    return {
      users,
      pagination: {
        page: pageNumber,
        limit: limitNumber,
        total,
        pages: totalPages,
        offset,
        hasPrevPage: pageNumber > 1,
        hasNextPage: pageNumber < totalPages
      }
    };
  }

  async updateUser(userId, tenantId, updates) {
    if (Object.prototype.hasOwnProperty.call(updates, 'password')) {
      const error = new Error('Password can only be changed by the user');
      error.code = 'PASSWORD_UPDATE_NOT_ALLOWED';
      throw error;
    }

    // Yalnızca profil alanları; istek gövdesi olduğu gibi yazılırsa platformRole
    // gibi yetki alanları da değiştirilebilir.
    const $set = { updatedAt: new Date() };
    for (const field of ['firstName', 'lastName']) {
      if (typeof updates[field] === 'string') $set[field] = updates[field].trim();
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'email')) {
      const current = await User.findById(userId);
      if (current) assertSameEmail(current, updates.email);
    }
    const updatePayload = { $set };

    const user = await User.findOneAndUpdate(
      { _id: userId, tenantId },
      updatePayload,
      { new: true, runValidators: true }
    ).select('-password');

    return user;
  }

  async detachUserFromTenant(userId, tenantId, options = {}) {
    const membership = await Membership.findOne({ userId, tenantId });

    if (!membership) {
      return null;
    }

    if (membership.role === ROLE_KEYS.OWNER) {
      const error = new Error('Sahip rolündeki kullanıcıların varlık ilişkisi yalnızca kendi profillerinden kaldırılabilir.');
      error.code = 'OWNER_DETACH_NOT_ALLOWED';
      throw error;
    }

    const removedAt = new Date();

    membership.status = 'revoked';
    membership.removedAt = removedAt;
    membership.removedBy = options?.removedBy?._id || options?.removedBy || null;
    membership.removalReason = 'removed_by_tenant_admin';
    membership.inviteTokenHash = null;
    membership.inviteTokenExpiresAt = null;
    await membership.save();

    const sendEmail = options?.sendEmail !== false;
    if (sendEmail) {
      try {
        const [user, tenant] = await Promise.all([
          User.findById(membership.userId).select('email firstName lastName'),
          tenantId ? Tenant.findById(tenantId).select('name slug') : null
        ]);

        if (user?.email) {
          const removedBy = options?.removedBy;
          const removedByName = removedBy
            ? [removedBy.firstName, removedBy.lastName].filter(Boolean).join(' ') || removedBy.email
            : null;

          const tenantData = tenant
            ? {
                id: tenant._id.toString(),
                name: tenant.name,
                slug: tenant.slug
              }
            : null;

          await mailService.sendTenantAccessRemovedEmail(
            user.email,
            tenantData,
            removedByName,
            removedAt
          );
        }
      } catch (error) {
        console.error('Failed to send tenant access removed email:', error);
      }
    }

    return {
      status: membership.status,
      removedAt
    };
  }

  async updateOwnProfile(userId, updates = {}) {
    const user = await User.findById(userId);

    if (!user) {
      return null;
    }

    const allowedFields = ['firstName', 'lastName'];
    if (Object.prototype.hasOwnProperty.call(updates, 'email')) assertSameEmail(user, updates.email);
    let hasChanges = false;

    // Dil tercihi ayrı ele alınıyor: serbest metin değil, kapalı bir kümedir.
    if (Object.prototype.hasOwnProperty.call(updates, 'language')) {
      const nextLanguage = updates.language;
      if (nextLanguage === null || nextLanguage === '') {
        user.language = null;
        hasChanges = true;
      } else if (SUPPORTED_UI_LANGUAGES.includes(nextLanguage)) {
        user.language = nextLanguage;
        hasChanges = true;
      } else {
        throw new Error(`Unsupported language: ${nextLanguage}`);
      }
    }

    for (const field of allowedFields) {
      if (Object.prototype.hasOwnProperty.call(updates, field)) {
        const nextValue = updates[field];
        if (typeof nextValue === 'string') {
          user[field] = nextValue.trim();
        } else if (nextValue === null) {
          user[field] = undefined;
        }
        hasChanges = true;
      }
    }

    if (!hasChanges) {
      return user.toObject({ versionKey: false });
    }

    await user.save();

    return user.toObject({ versionKey: false });
  }

  async updateUserRole(userId, tenantId, roleKey, operator) {
    const resolvedRole = await roleService.resolveRole({ tenantId, roleKey });

    if (!resolvedRole) {
      throw new Error('Role not found');
    }

    const membership = await Membership.findOne({ userId, tenantId });
    if (!membership) {
      return null;
    }

    if (String(membership.roleId) !== String(resolvedRole._id)) {
      assertCanGrant(operator, {
        permissions: roleService.permissionsOf(resolvedRole),
        level: resolvedRole.level,
      });
    }

    const isOwner = membership.role === ROLE_KEYS.OWNER;
    const becomesOwner = resolvedRole.key === ROLE_KEYS.OWNER;
    if (isOwner || becomesOwner) {
      assertOwnerOperator(operator);
    }
    if (isOwner && !becomesOwner && membership.status === 'active') {
      await assertOtherActiveOwner(userId, tenantId);
    }

    membership.role = resolvedRole.key;
    membership.roleId = resolvedRole._id;
    membership.permissions = [];
    await membership.save();

    return membership;
  }

  async toggleUserStatus(userId, tenantId, operator) {
    const membership = await Membership.findOne({ userId, tenantId });

    if (!membership) {
      return null;
    }

    const nextStatus = membership.status === 'active' ? 'inactive' : 'active';

    if (membership.role === ROLE_KEYS.OWNER) {
      assertOwnerOperator(operator);
      if (nextStatus !== 'active') {
        await assertOtherActiveOwner(userId, tenantId);
      }
    }

    if (nextStatus === 'active') {
      const { role, permissions } = await roleService.ensureRoleReference(membership, tenantId);
      assertCanGrant(operator, { permissions, level: role?.level });
    }

    membership.status = nextStatus;
    membership.updatedAt = new Date();
    await membership.save();

    return membership;
  }

  async getUserMemberships(userId) {
    const memberships = await Membership.find({ userId, status: 'active' })
      .populate('tenantId', 'name slug')
      .sort({ createdAt: -1 });

    return Promise.all(memberships.map(async (membership) => {
      const tenantDoc = membership.tenantId;
      const tenantId = tenantDoc?._id?.toString() || membership.tenantId?.toString();
      const { role: roleDoc, permissions } = await roleService.ensureRoleReference(
        membership,
        tenantId
      );

      // Bu tenant'taki toplam owner sayısını hesapla
      const ownerCount = await Membership.countDocuments({
        tenantId: tenantId,
        role: 'owner',
        status: 'active'
      });

      // Debug log
      console.log(`[DEBUG] Tenant ${tenantDoc?.name} (${tenantId}) - ownerCount: ${ownerCount}, userRole: ${membership.role}`);

      return {
        id: membership._id.toString(),
        tenantId,
        tenant: tenantDoc
          ? {
              id: tenantDoc._id.toString(),
              name: tenantDoc.name,
              slug: tenantDoc.slug
            }
          : null,
        role: roleDoc?.key || membership.role,
        roleMeta: roleService.formatRole(roleDoc),
        permissions,
        status: membership.status,
        ownerCount, // Toplam owner sayısı
        createdAt: membership.createdAt,
        updatedAt: membership.updatedAt
      };
    }));
  }

  async validatePassword(user, password) {
    return await bcrypt.compare(password, user.password);
  }

  async changePassword(userId, tenantId, currentPassword, newPassword, request = null) {
    // tenantId artık opsiyonel, sadece userId ile bul
    const user = await User.findOne({ _id: userId });

    if (!user) {
      throw new Error('User not found');
    }

    const isValid = await this.validatePassword(user, currentPassword);
    if (!isValid) {
      throw new Error('Current password is incorrect');
    }

    user.password = newPassword; // Model'de pre-save ile hash'lenecek
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    user.mustChangePassword = false;
    await user.save();

    // Activity log kaydı
    try {
      const logData = {
        user: userId,
        action: 'user.password.change',
        description: 'User changed their password'
      };

      if (tenantId) {
        logData.tenant = tenantId;
      }

      if (request) {
        logData.ipAddress = request.ip || request.headers?.['x-forwarded-for'] || request.socket?.remoteAddress;
        logData.userAgent = request.headers?.['user-agent'];
      }

      await ActivityLog.create(logData);
    } catch (logError) {
      console.error('[UserService] Failed to log password change activity:', logError.message);
    }

    // E-posta bildirimi (hata olsa bile şifre değişikliği başarılı)
    try {
      const emailSent = await mailService.sendPasswordChangeEmail(user.email, user.name || user.firstName, {
        ipAddress: request?.ip || request?.headers?.['x-forwarded-for'],
        userAgent: request?.headers?.['user-agent'],
        timestamp: new Date()
      });

      if (!emailSent) {
        console.warn('[UserService] Password change email could not be sent:', {
          userId: user._id.toString(),
          email: user.email,
          reason: 'SMTP error or invalid email configuration'
        });
      }
    } catch (emailError) {
      // E-posta hatası loga yazılır ama işlem başarılı sayılır
      console.warn('[UserService] Password change email failed:', {
        userId: user._id.toString(),
        email: user.email,
        error: emailError.message,
        reason: 'SMTP error or invalid/unverified email'
      });
    }

    return { success: true };
  }

  async getUserWithMembership(userId, tenantId) {
    const membership = await Membership.findOne({ userId, tenantId });

    if (!membership) {
      return null;
    }

    const user = await User.findById(userId).select('-password');

    if (!user) {
      return null;
    }

    const { role: roleDoc, permissions } = await roleService.ensureRoleReference(membership, tenantId);
    const membershipPayload = membership.toObject({ versionKey: false });
    delete membershipPayload.inviteTokenHash;

    const userPayload = user.toObject({ versionKey: false });
    if (membershipPayload.status) {
      userPayload.status = membershipPayload.status;
    }

    return {
      ...userPayload,
      membership: {
        ...membershipPayload,
        permissions,
        roleMeta: roleService.formatRole(roleDoc)
      }
    };
  }

  async getAccountDeletionPreflight(userId) {
    const user = await User.findById(userId).select('email status');
    if (!user) {
      const error = new Error('Kullanıcı bulunamadı');
      error.code = 'UserNotFound';
      error.statusCode = 404;
      throw error;
    }

    const memberships = await Membership.find({
      userId,
      status: { $in: ['active', 'inactive', 'pending'] },
    }).populate('tenantId', 'name slug status accountId purgeAfter purgedAt');

    const ownerships = memberships.filter((membership) =>
      membership.role === ROLE_KEYS.OWNER
      && membership.status === 'active'
      && membership.tenantId
    );
    const now = new Date();
    // Askıya alınmış, pasif ve ödemesi bekleyen varlıklar da sahipsiz kalmamalı.
    // Silinmiş varlık engel değildir, ama tek sahibi giderse geri alınamaz.
    const relevantOwnerships = ownerships.filter(({ tenantId: tenant }) =>
      !SOFT_DELETED_TENANT_STATUSES.has(tenant.status)
      || (!tenant.purgedAt && (!tenant.purgeAfter || tenant.purgeAfter > now))
    );

    const ownershipDetails = await Promise.all(relevantOwnerships.map(async (membership) => {
      const tenant = membership.tenantId;
      const ownerCount = await Membership.countDocuments({
        tenantId: tenant._id,
        role: ROLE_KEYS.OWNER,
        status: 'active',
      });
      const transferTargetMemberships = ownerCount > 1
        ? await Membership.find({
            tenantId: tenant._id,
            userId: { $ne: userId },
            role: ROLE_KEYS.OWNER,
            status: 'active',
          }).select('userId createdAt').sort({ createdAt: 1 })
        : [];
      const transferCandidates = transferTargetMemberships.length
        ? await User.find({
            _id: { $in: transferTargetMemberships.map((item) => item.userId) },
            status: 'active',
          }).select('email firstName lastName status')
        : [];
      const candidateById = new Map(transferCandidates.map((candidate) => [
        candidate._id.toString(),
        candidate,
      ]));
      const transferTarget = transferTargetMemberships
        .map((candidateMembership) => candidateById.get(candidateMembership.userId.toString()))
        .find(Boolean) || null;
      return {
        tenantId: tenant._id.toString(),
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
        purgeAfter: tenant.purgeAfter || null,
        ownerCount,
        blocking: ownerCount <= 1,
        transferTarget: transferTarget && transferTarget.status === 'active'
          ? {
              userId: transferTarget._id.toString(),
              email: transferTarget.email,
              name: [transferTarget.firstName, transferTarget.lastName].filter(Boolean).join(' '),
            }
          : null,
      };
    }));

    const withoutSuccessor = ownershipDetails.filter((item) => item.blocking || !item.transferTarget);
    const blockingTenants = withoutSuccessor
      .filter((item) => !SOFT_DELETED_TENANT_STATUSES.has(item.status));
    const restorableTenants = withoutSuccessor
      .filter((item) => SOFT_DELETED_TENANT_STATUSES.has(item.status))
      .map(({ tenantId, name, slug, purgeAfter }) => ({ tenantId, name, slug, purgeAfter }));
    const accountTransfers = ownershipDetails
      .filter((item) => !item.blocking && item.transferTarget)
      .map((item) => ({
        tenantId: item.tenantId,
        tenantName: item.name,
        targetUserId: item.transferTarget.userId,
        targetEmail: item.transferTarget.email,
      }));

    const pluginNotices = await accountDeletionRegistry.notices(userId);

    return {
      canDelete: blockingTenants.length === 0,
      confirmation: user.email,
      blockingTenants,
      restorableTenants,
      accountTransfers,
      pluginNotices,
      membershipsToRevoke: memberships.length,
    };
  }

  async deleteOwnAccount(userId, payload = {}, request = null) {
    const { confirmation, acknowledgeRestoreLoss, acknowledgedNotices = [] } = payload;
    // MFA sırları select:false; temizlenebilmeleri için açıkça yüklenir.
    const user = await User.findById(userId)
      .select('+mfa.totpSecret +mfa.totpLastStep +mfa.recoveryCodeHashes');
    if (!user) {
      const error = new Error('Kullanıcı bulunamadı');
      error.code = 'UserNotFound';
      error.statusCode = 404;
      throw error;
    }
    const proof = await accountProofService.verify(user, payload, { action: 'account-delete' });
    if (String(confirmation || '').trim().toLowerCase() !== user.email.toLowerCase()) {
      const error = new Error('Hesap silme onayı e-posta adresinizle eşleşmiyor');
      error.code = 'AccountDeletionConfirmationMismatch';
      error.statusCode = 400;
      throw error;
    }

    const preflight = await this.getAccountDeletionPreflight(userId);
    if (!preflight.canDelete) {
      const error = new Error(
        `Aktif varlıkların tek sahibi olduğunuz için hesabınız silinemez: ${preflight.blockingTenants.map((item) => item.name).join(', ')}`
      );
      error.code = 'LastOwnerRestriction';
      error.statusCode = 409;
      error.details = { blockingTenants: preflight.blockingTenants };
      throw error;
    }
    if (preflight.restorableTenants?.length && acknowledgeRestoreLoss !== true) {
      const error = new Error(
        `Hesabınız silinirse şu silinmiş varlıklar geri alınamaz: ${preflight.restorableTenants.map((item) => item.name).join(', ')}`
      );
      error.code = 'RestoreLossNotAcknowledged';
      error.statusCode = 409;
      error.details = { restorableTenants: preflight.restorableTenants };
      throw error;
    }
    if (preflight.pluginNotices?.some(({ revision }) => !acknowledgedNotices.includes(revision))) {
      const error = new Error('Hesabınızla birlikte kaybedeceklerinizi onaylamanız gerekir');
      error.code = 'AccountDeletionNoticeNotAcknowledged';
      error.statusCode = 409;
      error.details = { pluginNotices: preflight.pluginNotices };
      throw error;
    }
    await proof.consume();

    const now = new Date();
    const deletionRequestId = crypto.randomUUID();

    for (const transfer of preflight.accountTransfers) {
      const tenant = await Tenant.findById(transfer.tenantId).select('accountId');
      if (!tenant?.accountId) continue;
      await Account.updateOne(
        { _id: tenant.accountId, ownerUserId: userId },
        { $set: { ownerUserId: transfer.targetUserId } }
      );
      // Yalnızca silinen kullanıcının adresi değişir; başka sahibin veya muhasebenin
      // adresine dokunulmaz.
      await BillingAccount.updateOne(
        { accountId: tenant.accountId, billingEmail: user.email.toLowerCase() },
        { $set: { billingEmail: transfer.targetEmail } }
      );
    }

    const displayName = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.name || '';
    const acceptanceActor = {
      userId: user._id,
      emailHash: crypto.createHash('sha256').update(user.email.toLowerCase()).digest('hex'),
      displayName,
      capturedAt: now,
    };
    const billingAccounts = await BillingAccount.find({
      $or: [
        { declarationAcceptedBy: userId },
        { serviceAgreementAcceptedBy: userId },
      ],
    });
    for (const billingAccount of billingAccounts) {
      if (String(billingAccount.declarationAcceptedBy || '') === String(userId)
          && !billingAccount.declarationAcceptanceActor) {
        billingAccount.declarationAcceptanceActor = acceptanceActor;
      }
      if (String(billingAccount.serviceAgreementAcceptedBy || '') === String(userId)
          && !billingAccount.serviceAgreementAcceptanceActor) {
        billingAccount.serviceAgreementAcceptanceActor = acceptanceActor;
      }
      await billingAccount.save();
    }

    await Membership.updateMany(
      { userId, status: { $ne: 'revoked' } },
      {
        $set: {
          status: 'revoked',
          removedAt: now,
          removedBy: userId,
          removalReason: 'account_deleted',
          inviteTokenHash: null,
          inviteTokenExpiresAt: null,
        },
      }
    );

    const deletedUserEmail = user.email;
    user.email = `deleted+${user._id.toString()}@users.invalid`;
    user.firstName = 'Deleted';
    user.lastName = 'User';
    user.name = 'Deleted User';
    user.password = crypto.randomBytes(48).toString('hex');
    user.status = 'deleted';
    user.deletionRequestedAt = now;
    user.deletionRequestId = deletionRequestId;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    user.platformRole = 'none';
    // Google bağı kalırsa aynı Google hesabıyla yeniden kayıt olunamaz.
    user.googleSubject = undefined;
    user.set({
      'mfa.methods': [],
      'mfa.totpSecret': undefined,
      'mfa.totpLastStep': undefined,
      'mfa.recoveryCodeHashes': undefined,
      'mfa.enrolledAt': undefined,
      'mfa.reminderAfter': undefined,
    });
    user.isEmailVerified = false;
    user.emailVerifiedAt = null;
    user.emailVerificationToken = null;
    user.emailVerificationTokenExpiresAt = null;
    user.resetPasswordToken = null;
    user.resetPasswordExpiresAt = null;
    user.mustChangePassword = false;
    user.language = null;
    user.deletedAt = now;
    await user.save();

    try {
      await AuthMfaChallenge.collection.deleteMany({ userId: user._id });
    } catch (error) {
      // Kayıtlar tokenVersion ile zaten geçersiz ve TTL ile silinir.
      console.error('[UserService] Challenge cleanup failed:', error.message);
    }

    await ActivityLog.create({
      user: user._id,
      action: 'user.delete',
      description: 'User account anonymized and memberships revoked',
      metadata: {
        deletionRequestId,
        proofMethod: proof.method,
        membershipsRevoked: preflight.membershipsToRevoke,
        billingOwnershipTransfers: preflight.accountTransfers.length,
        ipAddress: request?.ip || null,
      },
    });

    try {
      await hostedOperationsNotificationService.notifyUserDeleted({
        userId: user._id,
        userEmail: deletedUserEmail,
        deletionRequestId,
        occurredAt: now,
      });
    } catch (error) {
      console.error('[UserService] User deletion notification failed:', error.message);
    }

    return { success: true, deletionRequestId };
  }

  async leaveMembership(userId, membershipId, password) {
    // Üyeliği bul
    const membership = await Membership.findById(membershipId).populate('tenantId');
    
    if (!membership) {
      throw new Error('Üyelik bulunamadı');
    }

    // Üyeliğin kullanıcıya ait olduğunu kontrol et
    if (membership.userId.toString() !== userId.toString()) {
      throw new Error('Bu üyelik size ait değil');
    }

    // Kullanıcıyı bul ve şifreyi doğrula
    const user = await User.findById(userId);
    if (!user) {
      throw new Error('Kullanıcı bulunamadı');
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      throw new Error('Şifre hatalı');
    }

    // Eğer sahipse ve başka sahip yoksa engelle
    if (membership.role === 'owner') {
      const otherOwners = await Membership.countDocuments({
        tenantId: membership.tenantId,
        role: 'owner',
        status: 'active',
        _id: { $ne: membershipId }
      });

      if (otherOwners === 0) {
        throw new Error(
          'Bu varlığın tek sahibisiniz. Görevi bırakmadan önce sahipliği başka bir kullanıcıya devretmeniz gerekmektedir.'
        );
      }
    }

    membership.status = 'revoked';
    membership.removedAt = new Date();
    membership.removedBy = userId;
    membership.removalReason = 'membership_left';
    membership.inviteTokenHash = null;
    membership.inviteTokenExpiresAt = null;
    await membership.save();

    return { success: true };
  }

}

module.exports = new UserService();
