const { User, Tenant, Membership } = require('@contexthub/common');
const ActivityLog = require('@contexthub/common/src/models/ActivityLog');
const roleService = require('./roleService');
const { assertCanGrant } = require('../lib/permissionGrants');
const tenantService = require('./tenantService');
const tenantSubscriptionService = require('./tenantSubscriptionService');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { mailService } = require('./mailService');
const { hostedOperationsNotificationService } = require('./hostedOperationsNotificationService');
const loginRateLimiter = require('./loginRateLimiter');
const tokenBlacklist = require('./tokenBlacklist');
const mfaService = require('./mfaService');
const { issueSessionToken } = require('./sessionSecurity');
const { hashIdentifier, logSecurityEvent } = require('./auditService');
const { extractTrustedClientIp } = require('./clientIp');
const limitCheckerService = require('./limitCheckerService');
const quotaAlertService = require('./quotaAlertService');
const invitationPolicyService = require('./invitationPolicyService');

// Session token lifetime and absolute session cap. A JWT lives for TOKEN_TTL and can
// be refreshed, but refresh cannot keep a session alive past MAX_SESSION_AGE_SECONDS
// from the original login — this bounds the blast radius of a leaked-then-refreshed token.
const MAX_SESSION_AGE_SECONDS = Number(process.env.MAX_SESSION_AGE_SECONDS) || 7 * 24 * 60 * 60;
const EMAIL_REVERIFICATION_DAYS = Number(process.env.EMAIL_REVERIFICATION_DAYS) || 90;

function nowInSeconds() {
  return Math.floor(Date.now() / 1000);
}

// Precomputed bcrypt hash (cost 12, matching the User model) used to run a dummy
// comparison when the email is unknown, so login response timing does not reveal
// whether an account exists (account-enumeration defense).
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('contexthub-nonexistent-account-placeholder', 12);

// Password reset and e-mail verification tokens are 256-bit random values, so a
// fast hash is sufficient at rest and lets the token be found with one indexed
// equality query. They were previously stored with bcrypt, which forced a
// compare against every outstanding token on each request.
const OPAQUE_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

function hashOpaqueToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createOpaqueToken() {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, tokenHash: hashOpaqueToken(token) };
}

function isOpaqueToken(token) {
  return typeof token === 'string' && OPAQUE_TOKEN_PATTERN.test(token);
}

async function getActiveMembershipDetails(userId, { tenantId } = {}) {
  const memberships = await Membership.find({
    userId,
    status: 'active',
    ...(tenantId ? { tenantId } : {})
  }).populate({
    path: 'tenantId',
    select: 'name slug plan currentPlan status createdAt',
    match: { status: { $nin: ['deletion_pending', 'deleted'] } },
    populate: { path: 'currentPlan' }
  });

  const visibleMemberships = memberships.filter((membershipDoc) => Boolean(membershipDoc.tenantId));
  const resolvedRoles = await roleService.resolveMembershipRoles(visibleMemberships);
  return Promise.all(
    visibleMemberships.map(async (membershipDoc, index) => {
      const tenant = membershipDoc.tenantId;
      const tenantId = tenant?._id?.toString() || membershipDoc.tenantId?.toString();
      const { role: roleDoc, permissions } = resolvedRoles[index];
      const roleMeta = roleService.formatRole(roleDoc);
      const plan = tenant
        ? await tenantSubscriptionService.getPlanPayloadForTenant(tenant)
        : null;

      return {
        id: membershipDoc._id.toString(),
        tenantId,
        tenant: tenant
          ? {
              id: tenant._id.toString(),
              name: tenant.name,
              slug: tenant.slug,
              plan: plan?.slug || tenant.plan,
              planName: plan?.name || tenant.plan,
              currentPlan: plan,
              features: plan?.features || [],
              status: tenant.status,
              createdAt: tenant.createdAt,
            }
          : null,
        role: roleMeta?.key || membershipDoc.role,
        roleMeta,
        status: membershipDoc.status,
        permissions,
      };
    })
  );
}

class AuthService {
  constructor(fastifyInstance) {
    this.fastify = fastifyInstance;
  }

  generateInvitationToken(hours = 12) {
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
    return { token, tokenHash, expiresAt };
  }

  buildInvitationLink(token, tenantId) {
    const baseUrl = process.env.ADMIN_URL || process.env.FRONTEND_URL || 'http://localhost:3100';
    const url = new URL('/accept-invite', baseUrl);
    url.searchParams.set('token', token);
    if (tenantId) {
      url.searchParams.set('tenantId', tenantId.toString());
    }
    return url.toString();
  }

  async sendInvitationEmail({ user, tenant, inviter, inviteLink, expiresAt, tenantId }) {
    const inviterName = inviter
      ? [inviter.firstName, inviter.lastName].filter(Boolean).join(' ') || inviter.email
      : 'ContextHub';

    const tenantName = tenant?.name || 'ContextHub';
    const requiresAccountSetup = Boolean(user.mustChangePassword);
    const actionText = requiresAccountSetup ? 'Hesabını Oluştur' : 'Daveti Kabul Et';
    const actionDescription = requiresAccountSetup
      ? `${tenantName} organizasyonuna katılmak için hesabını oluşturman ve kendi şifreni belirlemen gerekiyor.`
      : `${tenantName} organizasyonuna katılman için bir davet aldın. Daveti kabul etmek için aşağıdaki bağlantıyı kullanabilirsin.`;

    const subject = `${tenantName} daveti`; // Turkish default - we can use bilingual message

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; color: #1f2937;">
        <h1 style="font-size: 22px; font-weight: 600;">${tenantName} daveti</h1>
        <p>Merhaba ${user.firstName || user.email},</p>
        <p>${actionDescription}</p>
        <p style="margin: 24px 0; text-align: center;">
          <a href="${inviteLink}" style="background-color:#2563eb; color:#fff; padding:12px 24px; border-radius:8px; text-decoration:none; display:inline-block;">${actionText}</a>
        </p>
        <p style="margin-bottom: 12px;">Bağlantı <strong>${expiresAt.toLocaleString()}</strong> tarihine kadar geçerlidir (12 saat).</p>
        <p style="margin-bottom: 12px;">Bağlantı çalışmazsa aşağıdaki adresi tarayıcına yapıştırabilirsin:</p>
        <p style="word-break: break-all; background:#f3f4f6; padding:12px; border-radius:8px;">${inviteLink}</p>
        <p style="margin-top:24px;">Bu daveti <strong>${inviterName}</strong> gönderdi.</p>
        <p style="margin-top:32px; font-size: 13px; color:#6b7280;">Eğer bu daveti beklemiyorsan bu e-postayı görmezden gelebilirsin.</p>
      </div>
    `;

    const text = `Merhaba ${user.firstName || user.email},\n\n${actionDescription}\n\n${actionText}: ${inviteLink}\n\nBağlantı ${expiresAt.toLocaleString()} tarihine kadar geçerli olacaktır (12 saat).\n\nBu daveti ${inviterName} gönderdi. Eğer bu daveti beklemiyorsan bu e-postayı görmezden gelebilirsin.`;

    await mailService.sendMail({
      to: user.email,
      subject,
      html,
      text
    }, tenantId);
  }

  async issueInvitation({ membership, tenantId, invitedBy }) {
    const user = await User.findById(membership.userId);

    if (!user) {
      throw new Error('User not found');
    }
    if (user.status === 'suspended') {
      throw new Error('Suspended accounts cannot accept invitations');
    }

    const { token, tokenHash, expiresAt } = this.generateInvitationToken();

    membership.status = 'pending';
    membership.inviteTokenHash = tokenHash;
    membership.inviteTokenExpiresAt = expiresAt;
    membership.lastInvitedAt = new Date();
    if (invitedBy) {
      membership.invitedBy = invitedBy;
    }
    if (!membership.invitedAt) {
      membership.invitedAt = new Date();
    }

    await membership.save();

    const tenant = await Tenant.findById(tenantId).select('name slug');
    const inviter = invitedBy ? await User.findById(invitedBy).select('firstName lastName email') : null;
    const inviteLink = this.buildInvitationLink(token, tenantId);

    await this.sendInvitationEmail({
      user,
      tenant,
      inviter,
      inviteLink,
      expiresAt,
      tenantId
    });

    return {
      membershipId: membership._id,
      userId: user._id,
      status: membership.status,
      expiresAt
    };
  }

  async logActivity({ userId, tenantId, action, description, metadata = {}, request = null }) {
    try {
      const logData = {
        user: userId,
        action,
        description,
        metadata
      };

      if (tenantId) {
        logData.tenant = tenantId;
      }

      if (request) {
        logData.ipAddress = request.ip || request.headers['x-forwarded-for'] || request.socket?.remoteAddress;
        logData.userAgent = request.headers['user-agent'];
      }

      await ActivityLog.create(logData);
    } catch (error) {
      console.error('Failed to log activity:', error);
      // Don't throw - logging should not break the main flow
    }
  }

  async login(email, password, tenantId, request = null) {
    const clientIp = extractTrustedClientIp(request);
    const userAgent = request?.headers?.['user-agent'] || 'unknown';

    const blockStatus = await loginRateLimiter.isBlocked(email, clientIp);
    if (blockStatus.blocked) {
      const shouldNotify = !blockStatus.retryAfterSeconds || blockStatus.retryAfterSeconds >= (loginRateLimiter.BLOCK_TTL_SECONDS - 5);
      const existingUser = await User.findOne({ email }).select('_id email firstName lastName');

      // Attempt to notify user if account exists
      if (shouldNotify && existingUser) {
        try {
          await mailService.sendLoginLimitExceededEmail(existingUser.email, { ip: clientIp, userAgent });
        } catch (notifyError) {
          console.error('Failed to notify user about login block:', notifyError);
        }
      }

      await logSecurityEvent({
        action: 'user.login.blocked',
        description: 'Giriş denemesi geçici olarak engellendi',
        userId: existingUser?._id || null,
        metadata: {
          emailHash: hashIdentifier(email),
          retryAfterSeconds: blockStatus.retryAfterSeconds,
        },
        request,
      });

      const err = new Error('Çok fazla hatalı deneme yapıldı. Lütfen 1 saat sonra tekrar deneyin.');
      err.statusCode = 429;
      err.retryAfterSeconds = blockStatus.retryAfterSeconds || loginRateLimiter.BLOCK_TTL_SECONDS;
      err.blocked = true;
      err.clientIp = clientIp;
      throw err;
    }

    // Kullanıcıyı email'e göre bul
    const user = await User.findOne({ email });

    if (!user) {
      // Run a throwaway bcrypt comparison so the "unknown email" path costs the same
      // as the "wrong password" path; otherwise response timing leaks account existence.
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      await loginRateLimiter.recordFailedAttempt(email, clientIp);
      await logSecurityEvent({
        action: 'user.login.failed',
        description: 'Geçersiz kimlik bilgileriyle giriş denemesi',
        metadata: {
          emailHash: hashIdentifier(email),
          reason: 'invalid_credentials',
        },
        request,
      });
      throw new Error('Invalid credentials');
    }

    // Şifre kontrolü
    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) {
      const attemptResult = await loginRateLimiter.recordFailedAttempt(email, clientIp);
      await logSecurityEvent({
        action: attemptResult.blocked ? 'user.login.blocked' : 'user.login.failed',
        description: attemptResult.blocked
          ? 'Hatalı giriş denemeleri nedeniyle hesap geçici olarak engellendi'
          : 'Geçersiz kimlik bilgileriyle giriş denemesi',
        userId: user._id,
        metadata: {
          emailHash: hashIdentifier(email),
          reason: 'invalid_credentials',
          attempts: attemptResult.attempts,
        },
        request,
      });
      if (attemptResult.blocked) {
        try {
          await mailService.sendLoginLimitExceededEmail(user.email, { ip: clientIp, userAgent });
        } catch (mailError) {
          console.error('Failed to send login limit email:', mailError);
        }
        const err = new Error('Çok fazla hatalı deneme yapıldı. Lütfen 1 saat sonra tekrar deneyin.');
        err.statusCode = 429;
        err.retryAfterSeconds = loginRateLimiter.BLOCK_TTL_SECONDS;
        err.blocked = true;
        throw err;
      }
      throw new Error('Invalid credentials');
    }

    // Başarılı girişte limit sıfırla
    await loginRateLimiter.reset(email, clientIp);

    if (user.status !== 'active') {
      await logSecurityEvent({
        action: 'user.login.failed',
        description: 'Pasif veya askıya alınmış hesapla giriş denemesi',
        userId: user._id,
        metadata: {
          emailHash: hashIdentifier(email),
          reason: 'account_disabled',
          status: user.status,
        },
        request,
      });
      const err = new Error('Hesabınız aktif değil. Lütfen yöneticinizle iletişime geçin.');
      err.statusCode = 403;
      err.code = 'ACCOUNT_DISABLED';
      throw err;
    }

    const verificationReference = user.emailVerifiedAt || user.createdAt;
    const verificationExpired = Boolean(
      user.isEmailVerified
      && verificationReference
      && Date.now() - new Date(verificationReference).getTime()
        >= EMAIL_REVERIFICATION_DAYS * 24 * 60 * 60 * 1000
    );

    if (verificationExpired) {
      user.isEmailVerified = false;
      await user.save();
      await this.resendVerificationEmail(user.email, request);
      const err = new Error('E-posta adresinizi yeniden doğrulamanız gerekiyor. Yeni doğrulama bağlantısı gönderildi.');
      err.statusCode = 403;
      err.code = 'EMAIL_REVERIFICATION_REQUIRED';
      err.email = user.email;
      throw err;
    }

    // E-posta doğrulama kontrolü
    if (!user.isEmailVerified) {
      const err = new Error('Lütfen önce e-posta adresinizi doğrulayın. Doğrulama e-postası gelen kutunuzda olmalı.');
      err.statusCode = 403;
      err.code = 'EMAIL_NOT_VERIFIED';
      err.email = user.email;
      throw err;
    }

    return this.completeLogin(user, tenantId, request);
  }

  async completeLogin(user, tenantId, request = null, options = {}) {
    if (user.status !== 'active') throw new Error('ACCOUNT_DISABLED');
    if (mfaService.methods(user).length && !options.mfaVerified) {
      const challenge = await mfaService.loginChallenge(user, tenantId, options.primaryAuth || 'password');
      return { mfaRequired: true, challengeToken: challenge.token, ...challenge.public };
    }
    const memberships = await getActiveMembershipDetails(user._id);
    let activeMembership = null;
    if (tenantId) {
      activeMembership = memberships.find((item) => item.tenantId === tenantId.toString()) || null;
      if (!activeMembership) {
        throw new Error('User does not have access to this tenant');
      }
    } else if (memberships.length === 1) {
      [activeMembership] = memberships;
    }

    const session = issueSessionToken(this.fastify, {
      user,
      tenantId: activeMembership?.tenantId || null,
      role: activeMembership?.role || null,
      roleId: activeMembership?.roleMeta?.id || null,
      permissions: activeMembership?.permissions || [],
      primaryAuth: options.primaryAuth || 'password',
      ...(options.authAt ? { authAt: options.authAt } : {}),
      ...(options.mfaAt ? { mfaAt: options.mfaAt } : {}),
    });

    user.lastLoginAt = new Date();
    await user.save();

    await this.logActivity({
      userId: user._id,
      tenantId: activeMembership?.tenantId || null,
      action: 'user.login',
      description: activeMembership
        ? `${user.firstName} ${user.lastName} giriş yaptı`
        : `${user.firstName} ${user.lastName} giriş yaptı (tenant seçimi bekleniyor)`,
      metadata: {
        email: user.email,
        tenantName: activeMembership?.tenant?.name || null,
      },
      request,
    });
    await logSecurityEvent({
      action: 'session.created',
      description: 'Yeni kullanıcı oturumu oluşturuldu',
      userId: user._id,
      tenantId: activeMembership?.tenantId || null,
      metadata: {
        jti: session.jti,
        tenantSelectionRequired: !activeMembership,
      },
      request,
    });

    return {
      token: session.token,
      csrfToken: session.csrfToken,
      user: {
        id: user._id.toString(),
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: activeMembership?.role || null,
        permissions: activeMembership?.permissions || [],
        mustChangePassword: Boolean(user.mustChangePassword),
      },
      memberships,
      activeMembership,
      requiresTenantSelection: !activeMembership,
      message: memberships.length
        ? undefined
        : 'Lütfen bir varlık oluşturun veya mevcut bir varlığa katılın',
    };
  }

  async register(userData, request = null) {
    const { email, password, firstName, lastName } = userData;

    // Email'in daha önce kullanılıp kullanılmadığını kontrol et
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      throw new Error('Email already exists');
    }

    // E-posta doğrulama token'ı oluştur (6 saat geçerli)
    const { token: verificationToken, tokenHash: verificationTokenHash } = createOpaqueToken();
    const verificationTokenExpiresAt = new Date(Date.now() + 6 * 60 * 60 * 1000); // 6 saat

    // Kullanıcı oluştur (tenant olmadan da olabilir)
    const user = new User({
      email,
      password, // Model'de hash'lenecek
      firstName,
      lastName,
      isEmailVerified: false,
      emailVerificationToken: verificationTokenHash,
      emailVerificationTokenExpiresAt: verificationTokenExpiresAt
    });
    await user.save();

    // Log registration activity
    await this.logActivity({
      userId: user._id,
      tenantId: null,
      action: 'user.register',
      description: `${user.firstName} ${user.lastName} kayıt oldu`,
      metadata: {
        email: user.email,
        withTenant: false
      },
      request
    });

    try {
      await hostedOperationsNotificationService.notifyUserCreated({
        userId: user._id,
        userEmail: user.email,
        displayName: [user.firstName, user.lastName].filter(Boolean).join(' '),
        source: 'registration',
      });
    } catch (error) {
      console.error('[AuthService] User creation notification failed:', error.message);
    }

    // E-posta doğrulama e-postası gönder
    try {
      const emailSent = await mailService.sendEmailVerificationEmail(
        user.email,
        `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
        verificationToken
      );

      if (!emailSent) {
        console.warn('[AuthService] Email verification email could not be sent:', {
          userId: user._id.toString(),
          email: user.email
        });
      }
    } catch (error) {
      console.error('Failed to send email verification email:', error);
      // Email hatası kayıt işlemini durdurmaz
    }

    return {
      user: {
        id: user._id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName
      },
      tenant: null,
      emailVerificationRequired: true
    };
  }

  async refreshToken(oldToken, request = null) {
    let decoded;
    try {
      decoded = this.fastify.jwt.verify(oldToken);
    } catch (err) {
      throw new Error('Invalid or expired token');
    }

    // A logged-out (revoked) token must not be refreshable back into a live session.
    if (decoded.jti && await tokenBlacklist.isJtiRevoked(decoded.jti)) {
      throw new Error('Session has been revoked, please login again');
    }

    // Absolute session cap: refresh cannot extend a session past MAX_SESSION_AGE_SECONDS
    // from the original login, regardless of how often it is refreshed.
    const sessionStart = decoded.authAt ?? decoded.iat ?? nowInSeconds();
    if (nowInSeconds() - sessionStart > MAX_SESSION_AGE_SECONDS) {
      throw new Error('Session expired, please login again');
    }

    // Kullanıcı ve membership kontrolü
    const user = await User.findById(decoded.sub);
    if (!user) {
      throw new Error('User not found');
    }
    if (user.status !== 'active') {
      throw new Error('Account is inactive or suspended');
    }

    const currentTokenVersion = user.tokenVersion ?? 0;
    const payloadTokenVersion = decoded.tokenVersion ?? 0;

    if (payloadTokenVersion !== currentTokenVersion) {
      throw new Error('Session is no longer valid, please login again');
    }

    let role = null;
    let roleId = null;
    let permissions = [];

    if (decoded.tenantId) {
      const membership = await Membership.findOne({
        userId: decoded.sub,
        tenantId: decoded.tenantId,
        status: 'active'
      });

      if (!membership) {
        throw new Error('Membership not found or inactive');
      }

      const roleResult = await roleService.ensureRoleReference(membership, decoded.tenantId);
      role = roleResult.role?.key || membership.role;
      roleId = roleResult.role?._id?.toString() ?? null;
      permissions = roleResult.permissions;
    }

    const session = issueSessionToken(this.fastify, {
      user,
      tenantId: decoded.tenantId || null,
      role,
      roleId,
      permissions,
      sid: decoded.sid,
      authAt: sessionStart,
      primaryAuth: decoded.primaryAuth,
      mfaAt: decoded.mfaAt,
    });

    const remainingTtl = (decoded.exp ?? nowInSeconds()) - nowInSeconds();
    if (decoded.jti && remainingTtl > 0) {
      const persisted = await tokenBlacklist.revokeJti(decoded.jti, remainingTtl, {
        userId: user._id,
        reason: 'refresh_rotation',
      });
      if (!persisted) {
        throw new Error('Previous session could not be revoked');
      }
    }

    await logSecurityEvent({
      action: 'session.refreshed',
      description: 'Kullanıcı oturumu yenilendi',
      userId: user._id,
      tenantId: decoded.tenantId || null,
      metadata: {
        previousJti: decoded.jti || null,
        jti: session.jti,
      },
      request,
    });

    return {
      token: session.token,
      csrfToken: session.csrfToken,
      permissions,
      role,
    };
  }

  // Logout: blacklist the token's jti until its natural expiry so it cannot be
  // reused or refreshed. Idempotent — an already-invalid token is a no-op.
  async revokeToken(token, options = {}) {
    if (!token) {
      return { success: true };
    }

    let decoded;
    try {
      decoded = this.fastify.jwt.verify(token);
    } catch (err) {
      return { success: true };
    }

    const remainingTtl = (decoded.exp ?? nowInSeconds()) - nowInSeconds();
    if (decoded.jti && remainingTtl > 0) {
      // The session id also ends what plugins opened from this session.
      const persisted = await Promise.all([decoded.jti, decoded.sid].filter(Boolean).map(
        (id) => tokenBlacklist.revokeJti(id, remainingTtl, {
          userId: decoded.sub || null,
          reason: options.reason || 'logout',
        })
      ));
      if (persisted.includes(false)) {
        const fallbackUser = await User.findByIdAndUpdate(
          decoded.sub,
          { $inc: { tokenVersion: 1 } },
          { new: true }
        );
        if (!fallbackUser) {
          throw new Error('Session revocation could not be persisted');
        }
      }
    }

    await logSecurityEvent({
      action: 'session.revoked',
      description: 'Kullanıcı oturumu sunucu tarafında iptal edildi',
      userId: decoded.sub || null,
      tenantId: decoded.tenantId || null,
      metadata: {
        jti: decoded.jti || null,
        reason: options.reason || 'logout',
      },
      request: options.request || null,
    });

    return { success: true };
  }

  async revokeAllSessions(userId, request = null) {
    const user = await User.findByIdAndUpdate(
      userId,
      { $inc: { tokenVersion: 1 }, $set: { updatedAt: new Date() } },
      { new: true }
    );

    if (!user) {
      throw new Error('User not found');
    }

    await logSecurityEvent({
      action: 'session.revoked.all',
      description: 'Kullanıcının tüm cihazlardaki oturumları iptal edildi',
      userId: user._id,
      metadata: { tokenVersion: user.tokenVersion },
      request,
    });

    return { success: true };
  }

  async getSessionState(userId, decoded) {
    const user = await User.findById(userId).select('-password');
    if (!user || user.status !== 'active') {
      throw new Error('Session is no longer valid');
    }

    const memberships = await getActiveMembershipDetails(user._id);
    const activeMembership = decoded?.tenantId
      ? memberships.find((item) => item.tenantId === decoded.tenantId.toString()) || null
      : null;

    return {
      user: {
        id: user._id.toString(),
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: activeMembership?.role || null,
        permissions: activeMembership?.permissions || [],
        mustChangePassword: Boolean(user.mustChangePassword),
      },
      memberships,
      activeMembership,
      requiresTenantSelection: !activeMembership,
      csrfToken: decoded?.csrf || null,
    };
  }

  async switchTenant(userId, tenantId, decoded, request = null) {
    const user = await User.findById(userId).select('-password');
    if (!user || user.status !== 'active') {
      throw new Error('Session is no longer valid');
    }

    const memberships = await getActiveMembershipDetails(user._id);
    const activeMembership = memberships.find((item) => item.tenantId === tenantId?.toString());
    if (!activeMembership) {
      throw new Error('User does not have access to this tenant');
    }

    const session = issueSessionToken(this.fastify, {
      user,
      tenantId: activeMembership.tenantId,
      role: activeMembership.role,
      roleId: activeMembership.roleMeta?.id || null,
      permissions: activeMembership.permissions,
      sid: decoded?.sid,
      authAt: decoded?.authAt ?? decoded?.iat ?? nowInSeconds(),
      primaryAuth: decoded?.primaryAuth,
      mfaAt: decoded?.mfaAt,
    });

    const remainingTtl = (decoded?.exp ?? nowInSeconds()) - nowInSeconds();
    if (decoded?.jti && remainingTtl > 0) {
      const persisted = await tokenBlacklist.revokeJti(decoded.jti, remainingTtl, {
        userId: user._id,
        reason: 'tenant_switch',
      });
      if (!persisted) {
        throw new Error('Previous tenant session could not be revoked');
      }
    }

    await logSecurityEvent({
      action: 'session.tenant.switched',
      description: 'Aktif tenant oturumu değiştirildi',
      userId: user._id,
      tenantId: activeMembership.tenantId,
      metadata: {
        previousTenantId: decoded?.tenantId || null,
        previousJti: decoded?.jti || null,
        jti: session.jti,
      },
      request,
    });

    return {
      token: session.token,
      csrfToken: session.csrfToken,
      user: {
        id: user._id.toString(),
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: activeMembership.role,
        permissions: activeMembership.permissions,
        mustChangePassword: Boolean(user.mustChangePassword),
      },
      memberships,
      activeMembership,
      requiresTenantSelection: false,
    };
  }

  async changePassword(userId, tenantId, currentPassword, newPassword) {
    const user = await User.findOne({ _id: userId, tenantId });
    
    if (!user) {
      throw new Error('User not found');
    }

    // Mevcut şifre kontrolü
    const isValidPassword = await bcrypt.compare(currentPassword, user.password);
    if (!isValidPassword) {
      throw new Error('Current password is incorrect');
    }

    // Yeni şifre kaydet (model'de hash'lenecek)
    user.password = newPassword;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    return { success: true };
  }

  async inviteUser(email, tenantId, role, invitedBy, operator) {
    await invitationPolicyService.assertInvitationsAllowed(tenantId);

    // Global hesap varlığı davet edene açıklanmaz; bu ayrım yalnızca servis içinde kalır.
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const existingUser = await User.findOne({ email: normalizedEmail });

    let resolvedRole = await roleService.resolveRole({ tenantId, roleKey: role });

    if (!resolvedRole) {
      await roleService.ensureSystemRoles();
      resolvedRole = await roleService.resolveRole({ tenantId, roleKey: role });
    }

    if (!resolvedRole) {
      throw new Error('Role not found');
    }

    assertCanGrant(operator, {
      permissions: roleService.permissionsOf(resolvedRole),
      level: resolvedRole.level,
    });

    const existingMembershipForQuota = existingUser
      ? await Membership.findOne({ userId: existingUser._id, tenantId }).select('status role')
      : null;
    if (existingMembershipForQuota?.status === 'active') {
      return { type: 'existing_member', status: 'active' };
    }
    if (existingUser?.status === 'suspended' || (existingUser?.status === 'inactive' && !existingUser.mustChangePassword)) {
      // Hesap durumu davet edene açıklanmaz. Yanıt katmanı bunu diğer başarılı
      // davet istekleriyle aynı şekilde 202 olarak döndürür.
      return { type: 'suppressed' };
    }
    const addsSeat = !existingMembershipForQuota || !['active', 'pending'].includes(existingMembershipForQuota.status);
    const addsOwnerSeat = resolvedRole.key === 'owner'
      && (!existingMembershipForQuota || existingMembershipForQuota.role !== 'owner');
    for (const quotaRole of [addsSeat ? 'member' : null, addsOwnerSeat ? 'owner' : null].filter(Boolean)) {
      const quota = await limitCheckerService.checkUserLimit(tenantId, quotaRole);
      if (!quota.allowed) {
        const isOwnerQuota = quotaRole === 'owner';
        const error = new Error(`${isOwnerQuota ? 'Owner' : 'User'} limit reached`);
        error.code = isOwnerQuota ? 'OwnerLimitExceeded' : 'UserLimitExceeded';
        error.statusCode = 409;
        error.quota = quota;
        throw error;
      }
      quotaAlertService.recordThresholds({
        tenantId,
        metric: quota.metric,
        usage: (quota.currentCount || 0) + 1,
        limit: quota.limit,
      }).catch((error) => console.error('[AuthService] Quota alert failed:', error.message));
    }
    
    if (existingUser) {
      // Kullanıcı varsa sadece membership ekle
      const existingMembership = await Membership.findOne({ 
        userId: existingUser._id, 
        tenantId 
      });

      if (existingMembership) {
        // Aktif üyelik davet üzerinden rol değiştirmez. Rol değişikliği ayrı,
        // yetkili endpoint üzerinden yapılmalıdır.
        // Pending/inactive membership: re-issue invitation with updated role
        existingMembership.role = resolvedRole.key;
        existingMembership.roleId = resolvedRole._id;
        existingMembership.invitedBy = invitedBy || existingMembership.invitedBy;
        await existingMembership.save();

        const invitation = await this.issueInvitation({ membership: existingMembership, tenantId, invitedBy });

        return {
          type: 'existing_user_reinvited',
          userId: existingUser._id,
          membershipId: existingMembership._id,
          invitation,
        };
      }

      const membership = new Membership({
        tenantId,
        userId: existingUser._id,
        role: resolvedRole.key,
        roleId: resolvedRole._id,
        status: 'pending',
        invitedBy
      });
      await membership.save();

      const invitation = await this.issueInvitation({ membership, tenantId, invitedBy });

      return { 
        type: 'existing_user',
        userId: existingUser._id,
        membershipId: membership._id,
        invitation
      };
    } else {
      // User şeması password gerektiriyor; bu değer yalnızca iç placeholder'dır.
      // Admin'e veya e-postaya verilmez, kullanıcı davet bağlantısında kendi
      // şifresini belirlediğinde üzerine yazılır.
      const setupPlaceholder = crypto.randomBytes(32).toString('base64url');

      const user = new User({
        email: normalizedEmail,
        password: setupPlaceholder,
        passwordSet: false,
        tenantId,
        status: 'inactive',
        isEmailVerified: false,
        mustChangePassword: true
      });
      await user.save();

      try {
        await hostedOperationsNotificationService.notifyUserCreated({
          userId: user._id,
          userEmail: user.email,
          tenantId,
          source: 'invitation',
        });
      } catch (error) {
        console.error('[AuthService] User creation notification failed:', error.message);
      }

      const membership = new Membership({
        tenantId,
        userId: user._id,
        role: resolvedRole.key,
        roleId: resolvedRole._id,
        status: 'pending',
        invitedBy
      });
      await membership.save();

      const invitation = await this.issueInvitation({ membership, tenantId, invitedBy });

      return { 
        type: 'new_user',
        userId: user._id,
        membershipId: membership._id,
        invitation
      };
    }
  }

  async resendInvitation(userId, tenantId, invitedBy, operator) {
    await invitationPolicyService.assertInvitationsAllowed(tenantId);
    const membership = await Membership.findOne({ userId, tenantId });

    if (!membership) {
      throw new Error('User membership not found');
    }

    if (membership.status === 'active') {
      throw new Error('User already active');
    }

    const { role, permissions } = await roleService.ensureRoleReference(membership, tenantId);
    assertCanGrant(operator, { permissions, level: role?.level });

    return this.issueInvitation({ membership, tenantId, invitedBy });
  }

  async getInvitationPreview(inviteToken) {
    if (!inviteToken) {
      throw new Error('Invitation token is required');
    }

    const tokenHash = crypto.createHash('sha256').update(inviteToken).digest('hex');
    const membership = await Membership.findOne({ inviteTokenHash: tokenHash })
      .populate('tenantId', 'name slug plan status')
      .populate('userId', 'email firstName lastName status isEmailVerified mustChangePassword');

    if (!membership) {
      throw new Error('Invitation not found or already used');
    }

    if (!membership.inviteTokenExpiresAt || membership.inviteTokenExpiresAt < new Date()) {
      throw new Error('Invitation token has expired');
    }

    await invitationPolicyService.assertInvitationsAllowed(membership.tenantId?._id || membership.tenantId);

    const user = membership.userId;
    const tenant = membership.tenantId;

    return {
      email: user?.email || null,
      firstName: user?.firstName || '',
      lastName: user?.lastName || '',
      role: membership.role,
      status: membership.status,
      expiresAt: membership.inviteTokenExpiresAt,
      requiresPasswordSetup: Boolean(user?.mustChangePassword),
      requiresProfileSetup: Boolean(user?.mustChangePassword),
      requiresAuthentication: Boolean(user && !user.mustChangePassword),
      tenant: tenant
        ? {
            id: tenant._id.toString(),
            name: tenant.name,
            slug: tenant.slug,
            plan: tenant.plan,
            status: tenant.status
          }
        : null
    };
  }

  async acceptInvitation(inviteToken, { password, firstName, lastName } = {}, request = null) {
    if (!inviteToken) {
      throw new Error('Invitation token is required');
    }

    const tokenHash = crypto.createHash('sha256').update(inviteToken).digest('hex');

    const membership = await Membership.findOne({ inviteTokenHash: tokenHash });

    if (!membership) {
      throw new Error('Invitation not found or already used');
    }

    if (!membership.inviteTokenExpiresAt || membership.inviteTokenExpiresAt < new Date()) {
      throw new Error('Invitation token has expired');
    }

    await invitationPolicyService.assertInvitationsAllowed(membership.tenantId);

    const user = await User.findById(membership.userId);

    if (!user) {
      throw new Error('User not found');
    }
    if (user.status === 'suspended') {
      throw new Error('Suspended accounts cannot accept invitations');
    }
    if (user.status === 'inactive' && !user.mustChangePassword) {
      throw new Error('Inactive accounts cannot accept invitations');
    }

    const requiresPasswordSetup = Boolean(user.mustChangePassword);

    if (!requiresPasswordSetup) {
      if (!request?.user?._id) {
        const error = new Error('Sign in with the invited account before accepting this invitation');
        error.code = 'InvitationAuthenticationRequired';
        error.statusCode = 401;
        throw error;
      }
      if (request.user._id.toString() !== user._id.toString()) {
        const error = new Error('The invitation belongs to a different account');
        error.code = 'InvitationAccountMismatch';
        error.statusCode = 403;
        throw error;
      }
    }

    if (!requiresPasswordSetup && (password || firstName || lastName)) {
      throw new Error('Existing account details cannot be changed with an invitation link');
    }

    if (requiresPasswordSetup) {
      if (typeof firstName !== 'string' || !firstName.trim()) {
        throw new Error('First name is required to create the account');
      }
      if (typeof lastName !== 'string' || !lastName.trim()) {
        throw new Error('Last name is required to create the account');
      }
      user.firstName = firstName.trim();
      user.lastName = lastName.trim();
    }

    let passwordUpdated = false;
    if (typeof password === 'string' && password.trim()) {
      if (!requiresPasswordSetup) {
        throw new Error('Password cannot be changed with an invitation link');
      }

      user.password = password.trim();
      passwordUpdated = true;
    }

    if (requiresPasswordSetup && !passwordUpdated) {
      throw new Error('Password is required to accept this invitation');
    }

    if (requiresPasswordSetup) user.status = 'active';
    user.isEmailVerified = true;
    user.emailVerifiedAt = new Date();
    if (passwordUpdated) {
      user.tokenVersion = (user.tokenVersion || 0) + 1;
      user.mustChangePassword = false;
    }
    await user.save();

    const tenantId = membership.tenantId?.toString();
    const activatedMembership = await tenantService.acceptMembershipInvitation(user._id, tenantId);

    const { role: roleDoc, permissions } = await roleService.ensureRoleReference(activatedMembership, tenantId);
    const roleKey = roleDoc?.key || activatedMembership.role;
    const rolePayload = roleService.formatRole(roleDoc);
    const tenantDoc = activatedMembership.tenantId;

    const memberships = await getActiveMembershipDetails(user._id);

    const activeMembership = memberships.find((item) => item.id === activatedMembership._id.toString()) || {
      id: activatedMembership._id.toString(),
      tenantId,
      tenant: tenantDoc
        ? {
            id: tenantDoc._id.toString(),
            name: tenantDoc.name,
            slug: tenantDoc.slug,
            plan: tenantDoc.plan,
            status: tenantDoc.status
          }
        : null,
      role: roleKey,
      roleMeta: rolePayload,
      permissions,
      status: activatedMembership.status,
    };

    const session = issueSessionToken(this.fastify, {
      user,
      tenantId,
      role: roleKey,
      roleId: roleDoc?._id?.toString() ?? null,
      permissions,
    });

    await logSecurityEvent({
      action: 'session.created',
      description: 'Davet kabulü sonrasında yeni oturum oluşturuldu',
      userId: user._id,
      tenantId,
      metadata: {
        jti: session.jti,
        source: 'invitation',
      },
      request,
    });

    return {
      token: session.token,
      csrfToken: session.csrfToken,
      user: {
        id: user._id.toString(),
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: roleKey,
        permissions,
        mustChangePassword: Boolean(user.mustChangePassword)
      },
      membership: {
        id: activatedMembership._id.toString(),
        tenantId,
        tenant: tenantDoc
          ? {
              id: tenantDoc._id.toString(),
              name: tenantDoc.name,
              slug: tenantDoc.slug,
              plan: tenantDoc.plan,
              status: tenantDoc.status
            }
          : null,
        role: roleKey,
        roleMeta: rolePayload,
        permissions,
        status: activatedMembership.status,
        acceptedAt: activatedMembership.acceptedAt
      },
      memberships,
      activeMembership
    };
  }

  async forgotPassword(email, request = null) {
    // Kullanıcıyı bul
    const user = await User.findOne({ email });
    
    if (!user) {
      // Güvenlik için her zaman başarılı gibi görün
      // (Saldırganlar e-posta varlığını test edemesin)
      console.log(`Password reset requested for non-existent email: ${email}`);
      return;
    }

    // Reset token oluştur
    const { token: resetToken, tokenHash: resetTokenHash } = createOpaqueToken();
    const resetTokenExpiresAt = new Date(Date.now() + 1 * 60 * 60 * 1000); // 1 saat

    // Kullanıcıya token'ı kaydet
    user.resetPasswordToken = resetTokenHash;
    user.resetPasswordExpiresAt = resetTokenExpiresAt;
    await user.save();

    // Log forgot password activity
    await this.logActivity({
      userId: user._id,
      action: 'user.password.forgot',
      description: `${user.firstName} ${user.lastName} şifre sıfırlama talebinde bulundu`,
      metadata: { email: user.email },
      request
    });

    // E-posta gönder
    try {
      await mailService.sendPasswordResetEmail(
        email,
        resetToken,
        `${user.firstName} ${user.lastName}`.trim()
      );
      console.log(`Password reset email sent to ${email}`);
    } catch (emailError) {
      console.error('Failed to send password reset email:', emailError);
      // E-posta gönderilemese bile hata fırlatma
    }

    return { message: 'Password reset email sent' };
  }

  async resetPassword(token, newPassword, request = null) {
    // Token ile kullanıcıyı bul. Biçimi tutmayan değerler veritabanına gitmeden
    // reddedilir; geçerli biçimdekiler tek bir indeksli sorguyla aranır.
    const user = isOpaqueToken(token)
      ? await User.findOne({
          resetPasswordToken: { $eq: hashOpaqueToken(token), $type: 'string' },
          resetPasswordExpiresAt: { $gt: new Date() }
        })
      : null;

    if (!user) {
      throw new Error('Geçersiz veya süresi dolmuş şifre sıfırlama bağlantısı');
    }

    // Yeni şifreyi kaydet
    user.password = newPassword; // Model'de pre-save ile hash'lenecek
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    user.mustChangePassword = false;
    user.resetPasswordToken = null;
    user.resetPasswordExpiresAt = null;
    await user.save();

    // Log password reset activity
    await this.logActivity({
      userId: user._id,
      action: 'user.password.reset',
      description: `${user.firstName} ${user.lastName} şifresini sıfırladı`,
      metadata: { email: user.email },
      request
    });

    // Hesap sahibi, şifresinin değiştiğini kendi başlatmadığı bir sıfırlamada da öğrenmeli.
    try {
      await mailService.sendPasswordChangeEmail(user.email, user.name || user.firstName, {
        ipAddress: extractTrustedClientIp(request),
        userAgent: request?.headers?.['user-agent'],
        timestamp: new Date()
      });
    } catch (emailError) {
      console.error('[AuthService] Password reset notification could not be sent:', emailError.message);
    }

    console.log(`Password reset successfully for user ${user.email}`);
    return { message: 'Password reset successfully' };
  }

  async verifyEmail(token, request = null) {
    if (!token) {
      await logSecurityEvent({
        action: 'user.email.verification.failed',
        description: 'Eksik token ile e-posta doğrulama denemesi',
        metadata: { reason: 'missing_token' },
        request,
      });
      throw new Error('Doğrulama token\'ı gereklidir');
    }

    // Token ile kullanıcıyı bul (password reset ile aynı mantık)
    const user = isOpaqueToken(token)
      ? await User.findOne({
          emailVerificationToken: { $eq: hashOpaqueToken(token), $type: 'string' },
          emailVerificationTokenExpiresAt: { $gt: new Date() }
        })
      : null;

    if (!user) {
      await logSecurityEvent({
        action: 'user.email.verification.failed',
        description: 'Geçersiz veya süresi dolmuş token ile e-posta doğrulama denemesi',
        metadata: {
          reason: 'invalid_or_expired_token',
          tokenFingerprint: hashOpaqueToken(String(token)).slice(0, 16),
        },
        request,
      });
      throw new Error('Geçersiz veya süresi dolmuş doğrulama bağlantısı');
    }

    // Zaten doğrulanmışsa
    if (user.isEmailVerified) {
      return { message: 'E-posta adresi zaten doğrulanmış', alreadyVerified: true };
    }

    // E-posta doğrula
    user.isEmailVerified = true;
    user.emailVerifiedAt = new Date();
    user.emailVerificationToken = null;
    user.emailVerificationTokenExpiresAt = null;
    await user.save();

    // Activity log
    await this.logActivity({
      userId: user._id,
      action: 'user.email.verified',
      description: `${user.firstName} ${user.lastName} e-posta adresini doğruladı`,
      metadata: { email: user.email },
      request
    });

    // Welcome email gönder (doğrulama sonrası)
    try {
      await mailService.sendWelcomeEmail(
        {
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName
        },
        null // Tenant bilgisi şu an için null
      );
    } catch (error) {
      console.error('Failed to send welcome email after verification:', error);
    }

    console.log(`Email verified successfully for user ${user.email}`);
    return { message: 'E-posta adresiniz başarıyla doğrulandı', verified: true };
  }

  async resendVerificationEmail(email, request = null) {
    if (!email) {
      throw new Error('E-posta adresi gereklidir');
    }

    // Kullanıcıyı bul
    const user = await User.findOne({ email });

    if (!user) {
      // Güvenlik için her zaman başarılı gibi görün (email enumeration önleme)
      await logSecurityEvent({
        action: 'user.email.verification.resend',
        description: 'Kayıtlı olmayan adres için doğrulama e-postası talebi',
        metadata: {
          emailHash: hashIdentifier(email),
          userExists: false,
        },
        request,
      });
      console.log(`Verification email requested for non-existent email: ${email}`);
      return { message: 'Eğer bu e-posta adresi kayıtlıysa, doğrulama bağlantısı gönderilecektir' };
    }

    // Zaten doğrulanmışsa
    if (user.isEmailVerified) {
      throw new Error('E-posta adresi zaten doğrulanmış');
    }

    // Yeni token oluştur (6 saat geçerli)
    const { token: verificationToken, tokenHash: verificationTokenHash } = createOpaqueToken();
    const verificationTokenExpiresAt = new Date(Date.now() + 6 * 60 * 60 * 1000);

    user.emailVerificationToken = verificationTokenHash;
    user.emailVerificationTokenExpiresAt = verificationTokenExpiresAt;
    await user.save();

    // Activity log
    await this.logActivity({
      userId: user._id,
      action: 'user.email.verification.resend',
      description: `${user.firstName} ${user.lastName} yeni doğrulama e-postası talep etti`,
      metadata: { email: user.email },
      request
    });

    // Doğrulama e-postası gönder
    try {
      const emailSent = await mailService.sendEmailVerificationEmail(
        user.email,
        `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
        verificationToken
      );

      if (!emailSent) {
        console.warn('[AuthService] Resend verification email could not be sent:', {
          userId: user._id.toString(),
          email: user.email
        });
      }
    } catch (error) {
      console.error('Failed to resend email verification email:', error);
    }

    return { message: 'Doğrulama e-postası gönderildi' };
  }
}

module.exports = AuthService;
module.exports.getActiveMembershipDetails = getActiveMembershipDetails;
