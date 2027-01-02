const userService = require('../services/userService');
const { PASSWORD_MIN_LENGTH } = require('../lib/passwordPolicy');
const accountProofService = require('../services/accountProofService');
const emailChangeService = require('../services/emailChangeService');
const { setSessionCookie } = require('../services/sessionSecurity');
const roleService = require('../services/roleService');
const { operatorOf } = require('../lib/permissionGrants');
const AuthService = require('../services/authService');
const { 
  tenantContext, 
  authenticate,
  authenticateWithoutTenant,
  requirePermission
} = require('../middleware/auth');
const { rbac } = require('@contexthub/common');
const { runUnscoped } = require('@contexthub/common/src/tenantContext');

const { PERMISSIONS, ROLE_KEYS } = rbac;

async function userRoutes(fastify) {
  // NOT: Global tenantContext hook'u kaldırıldı
  // Tenant gerektiren endpoint'ler kendi preHandler'larında tenantContext kullanacak

  // GET /users - Kullanıcı listesi (Admin+)
  fastify.get('/users', {
    preHandler: [tenantContext, authenticate, requirePermission(PERMISSIONS.USERS_VIEW)],
    schema: {
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' },
          page: { type: 'number', default: 1 },
          limit: { type: 'number', default: 10 },
          search: { type: 'string' },
          status: { type: 'string' },
          role: { type: 'string' }
        },
        required: ['tenantId']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            users: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  email: { type: 'string' },
                  firstName: { type: 'string' },
                  lastName: { type: 'string' },
                  role: { type: 'string' },
                  status: { type: 'string' },
                  createdAt: { type: 'string' },
                  lastLoginAt: { type: 'string' }
                }
              }
            },
            pagination: {
              type: 'object',
              properties: {
                page: { type: 'number' },
                limit: { type: 'number' },
                total: { type: 'number' },
                pages: { type: 'number' },
                offset: { type: 'number' },
                hasPrevPage: { type: 'boolean' },
                hasNextPage: { type: 'boolean' }
              }
            }
          }
        }
      }
    }
  }, async function(request, reply) {
    try {
      const { page, limit, search, status, role } = request.query;
      const result = await userService.getUsersByTenant(request.tenantId, { page, limit, search, status, role });
      
      return reply.send(result);
    } catch (error) {
      if (error.message === 'Invalid tenant identifier') {
        return reply.code(400).send({ error: 'InvalidTenant', message: error.message });
      }
      return reply.code(500).send({ error: 'Internal server error', message: error.message });
    }
  });

  // GET /users/:id - Tekil kullanıcı (Editor+)
  fastify.get('/users/:id', {
    preHandler: [tenantContext, authenticate, requirePermission(PERMISSIONS.USERS_VIEW)],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' }
        },
        required: ['tenantId']
      }
    }
  }, async function(request, reply) {
    try {
      const user = await userService.getUserWithMembership(request.params.id, request.tenantId);
      
      if (!user) {
        return reply.code(404).send({ error: 'User not found' });
      }

      return reply.send({ user });
    } catch (error) {
      if (error.code === 'LAST_OWNER') {
        return reply.code(400).send({ error: 'LastOwnerRestriction', message: error.message });
      }
      return reply.code(500).send({ error: 'Internal server error', message: error.message });
    }
  });

  // POST /users - Eski istemciler için davet uyumluluk endpoint'i.
  // Parola veya profil bilgisi kabul etmez; doğrudan kullanıcı oluşturmaz.
  fastify.post('/users', {
    preHandler: [tenantContext, authenticate, requirePermission(PERMISSIONS.USERS_INVITE)],
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          email: { type: 'string', format: 'email' },
          role: { type: 'string' }
        },
        required: ['email', 'role']
      },
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' }
        },
        required: ['tenantId']
      }
    }
  }, async function(request, reply) {
    try {
      const { email, role } = request.body;
      const normalizedRole = roleService.normalizeKey(role) || ROLE_KEYS.VIEWER;
      if (normalizedRole === ROLE_KEYS.OWNER && request.userRole !== ROLE_KEYS.OWNER) {
        return reply.code(403).send({ error: 'PermissionDenied', message: 'Only owners can invite another owner' });
      }

      const authService = new AuthService(fastify);
      await authService.inviteUser(email, request.tenantId, normalizedRole, request.user?._id ?? null, operatorOf(request));
      return reply.code(202).send({ accepted: true, message: 'Invitation request accepted' });
    } catch (error) {
      return reply.code(error.statusCode || 400).send({
        error: error.code || 'UserInvitationFailed',
        message: error.message || 'Unable to send invitation',
      });
    }
  });

  // PUT /users/:id - Kullanıcı güncelle (Admin+)
  fastify.put('/users/:id', {
    preHandler: [tenantContext, authenticate, requirePermission(PERMISSIONS.USERS_MANAGE)],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      body: {
        type: 'object',
        properties: {
          email: { type: 'string', format: 'email' },
          firstName: { type: 'string', minLength: 1 },
          lastName: { type: 'string', minLength: 1 }
        },
        additionalProperties: false
      },
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' }
        },
        required: ['tenantId']
      }
    }
  }, async function(request, reply) {
    try {
      if (request.user?._id?.toString?.() !== request.params.id?.toString?.()) {
        return reply.code(403).send({
          error: 'ProfileUpdateNotAllowed',
          message: 'Kullanıcı bilgileri yalnızca kullanıcının kendisi tarafından değiştirilebilir.'
        });
      }

      if (Object.prototype.hasOwnProperty.call(request.body || {}, 'password')) {
        return reply.code(403).send({
          error: 'PasswordUpdateNotAllowed',
          message: 'Users can only change their own passwords'
        });
      }

      const user = await userService.updateUser(
        request.params.id, 
        request.tenantId, 
        request.body
      );

      if (!user) {
        return reply.code(404).send({ error: 'User not found' });
      }

      return reply.send({ user });
    } catch (error) {
      if (error.code === 11000) {
        return reply.code(409).send({ error: 'Email already exists' });
      }
      if (error.code === 'EmailChangeVerificationRequired') {
        return reply.code(400).send({ error: error.code, message: error.message });
      }
      return reply.code(500).send({ error: 'Internal server error', message: error.message });
    }
  });

  // DELETE /users/:id - Kullanıcı sil (Admin+)
  fastify.delete('/users/:id', {
    preHandler: [tenantContext, authenticate, requirePermission(PERMISSIONS.USERS_MANAGE)],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' }
        },
        required: ['tenantId']
      }
    }
  }, async function(request, reply) {
    try {
      // Kendini silmeye çalışıyor mu kontrol et
      if (request.params.id === request.user._id.toString()) {
        return reply.code(400).send({ error: 'Cannot delete yourself' });
      }

      const result = await userService.detachUserFromTenant(
        request.params.id,
        request.tenantId,
        { removedBy: request.user }
      );

      if (!result) {
        return reply.code(404).send({ error: 'User membership not found' });
      }

      return reply.send({
        message: 'User detached from tenant',
        status: result.status,
        removedAt: result.removedAt
      });
    } catch (error) {
      if (error.code === 'OWNER_DETACH_NOT_ALLOWED') {
        return reply.code(403).send({ error: 'OwnerDetachNotAllowed', message: error.message });
      }
      if (error.code === 'LAST_OWNER') {
        return reply.code(400).send({ error: 'LastOwnerRestriction', message: error.message });
      }
      return reply.code(500).send({ error: 'Internal server error', message: error.message });
    }
  });

  // PUT /users/:id/role - Kullanıcı rolü güncelle (Admin+)
  fastify.put('/users/:id/role', {
    preHandler: [tenantContext, authenticate, requirePermission(PERMISSIONS.USERS_ASSIGN_ROLE)],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      body: {
        type: 'object',
        properties: {
          role: { type: 'string' }
        },
        required: ['role']
      },
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' }
        },
        required: ['tenantId']
      }
    }
  }, async function(request, reply) {
    try {
      const membership = await userService.updateUserRole(
        request.params.id, 
        request.tenantId, 
        request.body.role,
        operatorOf(request)
      );

      if (!membership) {
        return reply.code(404).send({ error: 'User membership not found' });
      }

      const { role: roleDoc, permissions } = await roleService.ensureRoleReference(
        membership,
        request.tenantId
      );

      return reply.send({
        membership: {
          ...membership.toObject(),
          permissions,
          roleMeta: roleService.formatRole(roleDoc)
        }
      });
    } catch (error) {
      if (error.code === 'PermissionGrantDenied') {
        return reply.code(403).send({ error: error.code, message: error.message });
      }
      if (error.code === 'OWNER_REQUIRED') {
        return reply.code(403).send({ error: 'PermissionDenied', message: error.message });
      }
      if (error.code === 'LAST_OWNER') {
        return reply.code(400).send({ error: 'LastOwnerRestriction', message: error.message });
      }
      const status = error.message === 'Role not found' ? 404 : 400;
      return reply.code(status).send({ error: 'RoleUpdateFailed', message: error.message });
    }
  });

  // PATCH /users/:id/toggle-status - Kullanıcı durumunu değiştir (Admin+)
  fastify.patch('/users/:id/toggle-status', {
    preHandler: [tenantContext, authenticate, requirePermission(PERMISSIONS.USERS_MANAGE)],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' }
        },
        required: ['tenantId']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            membership: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                role: { type: 'string' },
                status: { type: 'string' }
              }
            }
          }
        }
      }
    }
  }, async function(request, reply) {
    try {
      const membership = await userService.toggleUserStatus(request.params.id, request.tenantId, operatorOf(request));

      if (!membership) {
        return reply.code(404).send({ error: 'User membership not found' });
      }

      return reply.send({
        membership: {
          id: membership._id.toString(),
          role: membership.role,
          status: membership.status
        }
      });
    } catch (error) {
      if (error.code === 'PermissionGrantDenied') {
        return reply.code(403).send({ error: error.code, message: error.message });
      }
      if (error.code === 'OWNER_REQUIRED') {
        return reply.code(403).send({ error: 'PermissionDenied', message: error.message });
      }
      if (error.code === 'LAST_OWNER') {
        return reply.code(400).send({ error: 'LastOwnerRestriction', message: error.message });
      }
      return reply.code(400).send({ error: 'StatusUpdateFailed', message: error.message });
    }
  });

  // GET /users/me - Mevcut kullanıcı bilgileri
  fastify.get('/users/me', {
    preHandler: [authenticateWithoutTenant], // Tenant olmadan da çalışmalı
    schema: {
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' }
        }
        // tenantId artık opsiyonel
      }
    }
  }, async function(request, reply) {
    try {
      const memberships = await userService.getUserMemberships(request.user._id);
      
      // Eğer tenantId verilmişse, o tenant'a ait membership'i bul
      const activeMembership = request.query?.tenantId 
        ? memberships.find((item) => item.tenantId === request.query.tenantId)
        : null;
      
      return reply.send({ 
        user: {
          id: request.user._id.toString(),
          email: request.user.email,
          firstName: request.user.firstName,
          lastName: request.user.lastName,
          lastLoginAt: request.user.lastLoginAt,
          mustChangePassword: Boolean(request.user.mustChangePassword),
          language: request.user.language ?? null
        },
        currentMembership: activeMembership,
        allMemberships: memberships
      });
    } catch (error) {
      return reply.code(500).send({ error: 'Internal server error', message: error.message });
    }
  });

  fastify.put('/users/me', {
    preHandler: [authenticateWithoutTenant], // Kendi profilini herkes güncelleyebilir
    schema: {
      body: {
        type: 'object',
        properties: {
          firstName: { type: 'string', minLength: 1 },
          lastName: { type: 'string', minLength: 1 },
          email: { type: 'string', format: 'email' },
          language: { type: ['string', 'null'], enum: ['tr', 'en', null] }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            user: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                email: { type: 'string' },
                firstName: { type: 'string' },
                lastName: { type: 'string' },
                language: { type: ['string', 'null'] }
              }
            }
          }
        }
      }
    }
  }, async function(request, reply) {
    try {
      const updated = await userService.updateOwnProfile(request.user._id, request.body);

      if (!updated) {
        return reply.code(404).send({ error: 'User not found' });
      }

      return reply.send({
        user: {
          id: updated._id?.toString?.() || request.user._id.toString(),
          email: updated.email,
          firstName: updated.firstName,
          lastName: updated.lastName,
          language: updated.language ?? null
        }
      });
    } catch (error) {
      if (error.code === 11000) {
        return reply.code(409).send({ error: 'Email already exists' });
      }
      return reply.code(400).send({ error: error.code || 'ProfileUpdateFailed', message: error.message });
    }
  });

  // PUT /users/me/password - Şifre değiştir
  fastify.put('/users/me/password', {
    preHandler: [authenticateWithoutTenant], // Kendi şifresini herkes değiştirebilir
    schema: {
      body: {
        type: 'object',
        properties: {
          currentPassword: { type: 'string', minLength: 1 },
          newPassword: { type: 'string', minLength: PASSWORD_MIN_LENGTH }
        },
        required: ['currentPassword', 'newPassword']
      }
      // tenantId artık gerekli değil
    }
  }, async function(request, reply) {
    try {
      const { currentPassword, newPassword } = request.body;

      // tenantId parametresini kaldırdık, request'i e-posta bildirimi için iletiyoruz
      await userService.changePassword(
        request.user._id,
        null, // tenantId artık null
        currentPassword,
        newPassword,
        request // IP ve userAgent için request nesnesini ilet
      );

      return reply.send({ message: 'Password changed successfully' });
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: error.code || 'UserInvitationFailed', message: error.message });
    }
  });

  fastify.get('/users/me/deletion-preflight', {
    preHandler: [authenticateWithoutTenant],
  }, async function(request, reply) {
    try {
      return reply.send(await userService.getAccountDeletionPreflight(request.user._id));
    } catch (error) {
      return reply.code(error.statusCode || 400).send({
        error: error.code || 'AccountDeletionPreflightFailed',
        message: error.message,
      });
    }
  });

  // GET /users/me/verification-methods - Yıkıcı işlemler için kullanılabilir kimlik kanıtları
  fastify.get('/users/me/verification-methods', {
    preHandler: [authenticateWithoutTenant],
  }, async function(request, reply) {
    try {
      reply.header('Cache-Control', 'no-store');
      return reply.send(await accountProofService.options(request.user._id));
    } catch (error) {
      return reply.code(error.statusCode || 500).send({
        error: error.code || 'InternalServerError',
        message: error.message,
      });
    }
  });

  // POST /users/me/verification-code - Şifresi olmayan Google hesabına tek kullanımlık kod gönder
  fastify.post('/users/me/verification-code', {
    config: { rateLimit: { max: 5, timeWindow: 60 * 1000 } },
    preHandler: [authenticateWithoutTenant],
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { type: 'string', enum: [...accountProofService.ACTIONS] },
          tenantId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' },
        },
      },
    },
  }, async function(request, reply) {
    try {
      reply.header('Cache-Control', 'no-store');
      return reply.send(await accountProofService.sendCode(request.user._id, request.body));
    } catch (error) {
      return reply.code(error.statusCode || 500).send({
        error: error.code || 'InternalServerError',
        message: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      });
    }
  });

  // POST /users/me/email-change - Kimliği doğrula ve yeni adrese kod gönder
  fastify.post('/users/me/email-change', {
    config: { rateLimit: { max: 5, timeWindow: 60 * 1000 } },
    preHandler: [authenticateWithoutTenant],
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['newEmail'],
        anyOf: accountProofService.proofBodyAnyOf,
        properties: {
          ...accountProofService.proofBodyProperties,
          newEmail: { type: 'string', format: 'email', maxLength: 254 },
        },
      },
    },
  }, async function(request, reply) {
    try {
      reply.header('Cache-Control', 'no-store');
      return reply.send(await emailChangeService.requestChange(request.user._id, request.body));
    } catch (error) {
      return reply.code(error.statusCode || 500).send({
        error: error.code || 'InternalServerError',
        message: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      });
    }
  });

  // POST /users/me/email-change/confirm - Yeni adresteki kodla değişikliği tamamla
  fastify.post('/users/me/email-change/confirm', {
    config: { rateLimit: { max: 10, timeWindow: 60 * 1000 } },
    preHandler: [authenticateWithoutTenant],
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['newEmail', 'challengeToken', 'code'],
        properties: {
          newEmail: { type: 'string', format: 'email', maxLength: 254 },
          challengeToken: accountProofService.proofBodyProperties.challengeToken,
          code: accountProofService.proofBodyProperties.code,
        },
      },
    },
  }, async function(request, reply) {
    let user;
    try {
      reply.header('Cache-Control', 'no-store');
      user = await emailChangeService.confirmChange(request.user._id, request.body, request);
    } catch (error) {
      return reply.code(error.statusCode || 500).send({
        error: error.code || 'InternalServerError',
        message: error.message,
      });
    }
    // Değişiklik tüm oturumları kapatır; bu cihazdaki oturum yenilenir.
    try {
      const payload = request.authPayload || {};
      const session = await new AuthService(fastify).completeLogin(user, payload.tenantId || null, request, {
        mfaVerified: true, primaryAuth: payload.primaryAuth, authAt: payload.authAt, mfaAt: payload.mfaAt,
      });
      setSessionCookie(reply, session.token);
      return reply.send({ email: user.email, signedOut: false });
    } catch (error) {
      request.log.error({ err: error }, 'Session renewal after e-mail change failed');
      return reply.send({ email: user.email, signedOut: true });
    }
  });

  // DELETE /users/me - Kişisel verileri anonimleştir ve tüm üyelikleri sonlandır.
  fastify.delete('/users/me', {
    config: { rateLimit: { max: 10, timeWindow: 60 * 1000 } },
    preHandler: [authenticateWithoutTenant], // Tenant kontrolü yapma, tüm hesabı sil
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...accountProofService.proofBodyProperties,
          confirmation: { type: 'string', minLength: 3 },
          acknowledgeRestoreLoss: { type: 'boolean' },
          acknowledgedNotices: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 64 } },
        },
        required: ['confirmation'],
        anyOf: accountProofService.proofBodyAnyOf,
      },
      response: {
        200: {
          type: 'object',
          properties: {
            message: { type: 'string' }
          }
        },
        400: {
          type: 'object',
          properties: {
            error: { type: 'string' },
            message: { type: 'string' }
          }
        }
      }
    }
  }, async function(request, reply) {
    try {
      await userService.deleteOwnAccount(request.user._id, request.body, request);
      return reply.send({ message: 'Account deleted successfully' });
    } catch (error) {
      return reply.code(error.statusCode || 400).send({
        error: error.code || 'AccountDeletionFailed',
        message: error.message,
        details: error.details
      });
    }
  });

  // POST /users/invite - Kullanıcı davet et (Admin+)
  fastify.post('/users/invite', {
    preHandler: [tenantContext, authenticate, requirePermission(PERMISSIONS.USERS_INVITE)],
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          email: { type: 'string', format: 'email' },
          role: { type: 'string' }
        },
        required: ['email', 'role']
      },
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' }
        },
        required: ['tenantId']
      }
    }
  }, async function(request, reply) {
    try {
      const { email, role } = request.body;
      const normalizedRole = roleService.normalizeKey(role) || ROLE_KEYS.VIEWER;

      // Owner rolü ile davet sadece mevcut owner yapabilir
      if (normalizedRole === ROLE_KEYS.OWNER && request.userRole !== ROLE_KEYS.OWNER) {
        return reply.code(403).send({
          error: 'PermissionDenied',
          message: 'Sadece sahipler (owner) başka bir kullanıcıyı sahip olarak davet edebilir'
        });
      }

      const authService = new AuthService(fastify);
      await authService.inviteUser(
        email,
        request.tenantId,
        normalizedRole,
        request.user._id,
        operatorOf(request)
      );

      // Hesabın sistemde bulunup bulunmadığını veya üyelik durumunu açıklama.
      return reply.code(202).send({ accepted: true, message: 'Invitation request accepted' });
    } catch (error) {
      return reply.code(error.statusCode || 400).send({
        error: error.code || 'UserInvitationFailed',
        message: error.message || 'Unable to send invitation',
      });
    }
  });

  fastify.post('/users/:id/reinvite', {
    preHandler: [tenantContext, authenticate, requirePermission(PERMISSIONS.USERS_INVITE)],
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      querystring: {
        type: 'object',
        properties: {
          tenantId: { type: 'string' }
        },
        required: ['tenantId']
      }
    }
  }, async function(request, reply) {
    try {
      const authService = new AuthService(fastify);
      await authService.resendInvitation(
        request.params.id,
        request.tenantId,
        request.user?._id ?? null,
        operatorOf(request)
      );

      return reply.code(202).send({ accepted: true, message: 'Invitation request accepted' });
    } catch (error) {
      const status = error.statusCode || (error.message === 'User membership not found' ? 404 : 400);
      return reply.code(status).send({ error: error.code || 'ReinviteFailed', message: error.message });
    }
  });

  // POST /memberships/:id/leave - Varlık üyeliğinden ayrıl
  fastify.post('/memberships/:id/leave', {
    preHandler: [tenantContext, authenticate], // Tenant context gerekli
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      body: {
        type: 'object',
        properties: {
          password: { type: 'string', minLength: 1 }
        },
        required: ['password']
      }
    }
  }, async function(request, reply) {
    try {
      const membershipId = request.params.id;
      const { password } = request.body;
      
      // The tenant list offers this for every membership of the user, not only the
      // open tenant. The service checks that the membership belongs to the user.
      await runUnscoped(() => userService.leaveMembership(
        request.user._id,
        membershipId,
        password
      ));

      return reply.send({ 
        message: 'Successfully left the membership' 
      });
    } catch (error) {
      return reply.code(400).send({ 
        error: 'LeaveMembershipFailed', 
        message: error.message 
      });
    }
  });
}

module.exports = userRoutes;
