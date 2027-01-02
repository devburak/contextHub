const ApiToken = require('@contexthub/common/src/models/ApiToken');
const { tenantContext, authenticate } = require('../middleware/auth');
const edgeGatewaySyncService = require('../services/edgeGatewaySyncService');
const { logSecurityEvent } = require('../services/auditService');
const roleService = require('../services/roleService');
const { createApiToken, expiryFromDays } = require('../services/apiTokenService');

function availableExtensionPermissions() {
  return roleService.listExtensionPermissions().map(({ plugin, permissions }) => ({
    plugin,
    permissions: [...permissions],
  }));
}

function validateExtensionPermissions(requested = []) {
  const allowed = new Set(
    availableExtensionPermissions().flatMap(({ permissions }) => permissions)
  );
  const normalized = Array.from(new Set(requested.map((item) => String(item || '').trim()).filter(Boolean)));
  const unknown = normalized.find((permission) => !allowed.has(permission));
  if (unknown) {
    const error = new Error(`Unknown or unavailable extension permission: ${unknown}`);
    error.code = 'INVALID_API_TOKEN_PERMISSION';
    throw error;
  }
  return normalized;
}

/**
 * API Token Management Routes
 * Allows owners to create and manage API tokens for external applications
 */
async function apiTokenRoutes(fastify) {
  // Add tenant context to all routes
  fastify.addHook('preHandler', tenantContext);

  /**
   * GET /api-tokens
   * List all API tokens for the current tenant
   */
  fastify.get('/api-tokens', {
    preHandler: [authenticate],
    schema: {
      tags: ['apiTokens'],
      description: 'List all API tokens for the current tenant (Owner only)',
      security: [{ bearerAuth: [] }],
      response: {
        200: {
          description: 'List of API tokens',
          type: 'object',
          properties: {
            tokens: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  role: { type: 'string', description: 'Role-based permissions' },
                  scopes: { type: 'array', items: { type: 'string' } },
                  permissions: { type: 'array', items: { type: 'string' } },
                  canPublish: { type: 'boolean' },
                  expiresAt: { type: 'string', format: 'date-time', nullable: true },
                  lastUsedAt: { type: 'string', format: 'date-time', nullable: true },
                  createdAt: { type: 'string', format: 'date-time' },
                  createdBy: {
                    type: 'object',
                    nullable: true,
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      email: { type: 'string' }
                    }
                  }
                }
              }
            },
            availablePermissions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  plugin: { type: 'string' },
                  permissions: { type: 'array', items: { type: 'string' } }
                }
              }
            }
          }
        }
      }
    }
  }, async function listTokensHandler(request, reply) {
    try {
      const tenantId = request.tenantId;
      const userRole = request.userRole;

      // Only owners can view API tokens
      if (userRole !== 'owner') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Only owners can view API tokens',
        });
      }

      const tokens = await ApiToken.find({ tenantId, managedBy: null })
        .select('-hash') // Don't return the hash
        .populate('createdBy', 'name email')
        .sort({ createdAt: -1 });

      return reply.send({
        tokens: tokens.map(token => ({
          id: token._id.toString(),
          name: token.name,
          role: token.role || 'viewer',
          scopes: token.scopes,
          permissions: token.permissions || [],
          canPublish: token.canPublish !== false,
          expiresAt: token.expiresAt,
          lastUsedAt: token.lastUsedAt,
          createdAt: token.createdAt,
          createdBy: token.createdBy ? {
            id: token.createdBy._id.toString(),
            name: token.createdBy.name,
            email: token.createdBy.email,
          } : null,
        })),
        availablePermissions: availableExtensionPermissions(),
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to list API tokens');
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to list API tokens',
      });
    }
  });

  /**
   * POST /api-tokens
   * Create a new API token
   */
  fastify.post('/api-tokens', {
    preHandler: [authenticate],
    schema: {
      tags: ['apiTokens'],
      description: 'Create a new API token for Content-as-a-Service access (Owner only). Token is returned only once!',
      security: [{ bearerAuth: [] }],
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, description: 'Human-readable name for the token' },
          role: {
            type: 'string',
            enum: ['viewer', 'author', 'editor', 'admin', 'owner'],
            description: 'Role-based permissions for this token',
            default: 'viewer'
          },
          scopes: {
            type: 'array',
            items: { type: 'string', enum: ['read', 'write', 'delete'] },
            description: 'Permissions for this token',
            default: ['read']
          },
          permissions: {
            type: 'array',
            items: { type: 'string' },
            description: 'Explicit plugin permissions granted to this token',
            default: []
          },
          canPublish: {
            type: 'boolean',
            description: 'False: the token may prepare drafts but not publish or change anything visitors see',
            default: true
          },
          expiresInDays: {
            type: 'number',
            minimum: 0,
            description: 'Token expiration in days (0 = unlimited)'
          },
        },
        required: ['name'],
      },
      response: {
        201: {
          description: 'Token created successfully. Save the token - it cannot be retrieved again!',
          type: 'object',
          properties: {
            token: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                token: { type: 'string', description: 'The actual token starting with ctx_ - save this securely!' },
                name: { type: 'string' },
                role: { type: 'string', description: 'Role-based permissions for this token' },
                scopes: { type: 'array', items: { type: 'string' } },
                permissions: { type: 'array', items: { type: 'string' } },
                canPublish: { type: 'boolean' },
                expiresAt: { type: 'string', format: 'date-time', nullable: true },
                createdAt: { type: 'string', format: 'date-time' }
              }
            },
            warning: { type: 'string', description: 'Security warning about token visibility' }
          }
        }
      }
    },
  }, async function createTokenHandler(request, reply) {
    try {
      const tenantId = request.tenantId;
      const userRole = request.userRole;
      const userId = request.user._id;
      const { name, role = 'viewer', scopes = ['read'], permissions = [], canPublish = true, expiresInDays } = request.body;

      // Only owners can create API tokens
      if (userRole !== 'owner') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Only owners can create API tokens',
        });
      }

      const extensionPermissions = validateExtensionPermissions(permissions);

      const { apiToken, token } = await createApiToken({
        tenantId, userId, name, role, scopes, permissions: extensionPermissions, canPublish, expiresInDays, request,
      });
      try {
        // The value is shown once, so it is only handed out when it works everywhere.
        await edgeGatewaySyncService.syncApiTokenConfig({ apiToken });
      } catch (error) {
        const tokenId = apiToken._id.toString();
        request.log.error({ err: error, tokenId, tenantId }, 'Failed to sync API token to Edge gateway');
        await ApiToken.deleteOne({ _id: apiToken._id, tenantId });
        await logSecurityEvent({
          action: 'api_token.deleted',
          description: `API token etkinleştirilemediği için silindi: ${apiToken.name}`,
          userId,
          tenantId,
          metadata: { tokenId, role: apiToken.role, scopes: apiToken.scopes },
          request,
        });
        return reply.code(503).send({
          error: 'ApiTokenNotActivated',
          message: 'The token could not be activated, so it was not created. Please try again shortly.',
        });
      }

      // Return the token ONLY ONCE - it won't be shown again
      return reply.code(201).send({
        message: 'API token created successfully',
        token: {
          id: apiToken._id.toString(),
          name: apiToken.name,
          token: token, // Already has ctx_ prefix
          role: apiToken.role,
          scopes: apiToken.scopes,
          permissions: apiToken.permissions,
          canPublish: apiToken.canPublish,
          expiresAt: apiToken.expiresAt,
          createdAt: apiToken.createdAt,
        },
        warning: 'Save this token securely. You won\'t be able to see it again.',
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to create API token');
      if (error?.code === 'INVALID_API_TOKEN_PERMISSION') {
        return reply.code(400).send({
          error: 'InvalidApiTokenPermission',
          message: error.message,
        });
      }
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to create API token',
      });
    }
  });

  /**
   * DELETE /api-tokens/:tokenId
   * Delete an API token
   */
  fastify.delete('/api-tokens/:tokenId', {
    preHandler: [authenticate],
    schema: {
      tags: ['apiTokens'],
      description: 'Delete an API token (Owner only)',
      security: [{ bearerAuth: [] }],
      params: {
        type: 'object',
        properties: {
          tokenId: { type: 'string', description: 'Token ID to delete' }
        },
        required: ['tokenId']
      },
      response: {
        200: {
          description: 'Token deleted successfully',
          type: 'object',
          properties: {
            message: { type: 'string' }
          }
        }
      }
    }
  }, async function deleteTokenHandler(request, reply) {
    try {
      const tenantId = request.tenantId;
      const userRole = request.userRole;
      const { tokenId } = request.params;

      // Only owners can delete API tokens
      if (userRole !== 'owner') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Only owners can delete API tokens',
        });
      }

      const token = await ApiToken.findOne({ _id: tokenId, tenantId, managedBy: null });

      if (!token) {
        return reply.code(404).send({
          error: 'NotFound',
          message: 'API token not found',
        });
      }

      const tokenHash = token.hash;
      await ApiToken.deleteOne({ _id: tokenId });
      edgeGatewaySyncService.deleteApiTokenConfig({ hash: tokenHash }).catch((error) => {
        request.log.error({ err: error, tokenId, tenantId }, 'Failed to delete API token from Edge gateway');
      });

      console.log(`[ApiToken] Deleted token: ${token.name} for tenant ${tenantId}`);
      await logSecurityEvent({
        action: 'api_token.deleted',
        description: `API token silindi: ${token.name}`,
        userId: request.user?._id || null,
        tenantId,
        metadata: {
          tokenId,
          role: token.role,
          scopes: token.scopes,
        },
        request,
      });

      return reply.send({
        message: 'API token deleted successfully',
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to delete API token');
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to delete API token',
      });
    }
  });

  /**
   * PUT /api-tokens/:tokenId
   * Update an API token without rotating the secret
   */
  fastify.put('/api-tokens/:tokenId', {
    preHandler: [authenticate],
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1 },
          scopes: {
            type: 'array',
            items: { type: 'string', enum: ['read', 'write', 'delete'] },
            minItems: 1,
          },
          role: { type: 'string', enum: ['viewer', 'author', 'editor', 'admin', 'owner'] },
          permissions: { type: 'array', items: { type: 'string' } },
          canPublish: { type: 'boolean' },
          expiresInDays: { type: 'number', minimum: 0 },
        },
      },
    },
  }, async function updateTokenHandler(request, reply) {
    try {
      const tenantId = request.tenantId;
      const userRole = request.userRole;
      const { tokenId } = request.params;
      const { name, role, scopes, permissions, canPublish, expiresInDays } = request.body;

      // Only owners can update API tokens
      if (userRole !== 'owner') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Only owners can update API tokens',
        });
      }

      const token = await ApiToken.findOne({ _id: tokenId, tenantId, managedBy: null });

      if (!token) {
        return reply.code(404).send({
          error: 'NotFound',
          message: 'API token not found',
        });
      }

      // Update fields
      if (name !== undefined) token.name = name;
      if (role !== undefined) token.role = role;
      if (scopes !== undefined) token.scopes = scopes;
      if (permissions !== undefined) token.permissions = validateExtensionPermissions(permissions);
      if (canPublish !== undefined) token.canPublish = canPublish;
      if (expiresInDays !== undefined) token.expiresAt = expiryFromDays(expiresInDays);

      await token.save();
      console.log(`[ApiToken] Updated token: ${token.name} for tenant ${tenantId}`);
      await logSecurityEvent({
        action: 'api_token.updated',
        description: `API token güncellendi: ${token.name}`,
        userId: request.user?._id || null,
        tenantId,
        metadata: {
          tokenId: token._id.toString(),
          role: token.role,
          scopes: token.scopes,
          permissions: token.permissions,
          canPublish: token.canPublish,
        },
        request,
      });

      try {
        await edgeGatewaySyncService.syncApiTokenConfig({ apiToken: token });
      } catch (error) {
        request.log.error({ err: error, tokenId: token._id.toString(), tenantId }, 'Failed to sync updated API token to Edge gateway');
        // Saving again writes the same values and repeats only the missing step.
        return reply.code(503).send({
          error: 'ApiTokenUpdateNotActive',
          message: 'The changes were saved but are not active everywhere yet. Please save again shortly.',
        });
      }

      return reply.send({
        message: 'API token updated successfully',
        token: {
          id: token._id.toString(),
          name: token.name,
          role: token.role,
          scopes: token.scopes,
          permissions: token.permissions,
          canPublish: token.canPublish,
          expiresAt: token.expiresAt,
          lastUsedAt: token.lastUsedAt,
          createdAt: token.createdAt,
        },
      });
    } catch (error) {
      request.log.error({ err: error }, 'Failed to update API token');
      const invalidPermission = error?.code === 'INVALID_API_TOKEN_PERMISSION';
      return reply.code(invalidPermission ? 400 : 500).send({
        error: invalidPermission ? 'InvalidApiTokenPermission' : 'InternalServerError',
        message: invalidPermission ? error.message : 'Failed to update API token',
      });
    }
  });
}

module.exports = apiTokenRoutes;
