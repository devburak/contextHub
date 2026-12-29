const tenantSettingsService = require('../services/tenantSettingsService');
const { tenantContext, authenticate, requirePermission } = require('../middleware/auth');
const { rbac } = require('@contexthub/common');
const { IMAGE_FIELDS, BrandProfileError, resolveBrandImages } = require('../services/brandProfile');

const { PERMISSIONS } = rbac;

const nullableString = { type: 'string', nullable: true };
const brandImageSchema = {
  type: 'object',
  nullable: true,
  properties: {
    url: { type: 'string' },
    alt: nullableString,
    width: { type: 'number', nullable: true },
    height: { type: 'number', nullable: true },
    mimeType: { type: 'string' }
  }
};
const nullableStrings = (names) => Object.fromEntries(names.map((name) => [name, nullableString]));

// Reading and writing share one shape, so a client can send back what it read.
const brandingSchema = {
  type: 'object',
  properties: {
    ...nullableStrings([
      'siteName', 'tagline', 'description', 'longDescription', 'logoUrl', 'primaryColor', 'secondaryColor',
      'accentColor', 'headingFont', 'bodyFont', 'voice'
    ]),
    images: {
      type: 'object',
      description: 'Media library ids',
      properties: nullableStrings(IMAGE_FIELDS),
      additionalProperties: false
    },
    organization: {
      type: 'object',
      properties: {
        ...nullableStrings(['legalName', 'email', 'phone', 'website']),
        address: {
          type: 'object',
          properties: nullableStrings(['street', 'city', 'region', 'postalCode', 'country']),
          additionalProperties: false
        }
      },
      additionalProperties: false
    },
    socialLinks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['platform', 'url'],
        properties: { platform: { type: 'string' }, url: { type: 'string' } },
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};

async function tenantSettingsRoutes(fastify) {
  fastify.addHook('preHandler', tenantContext);

  const settingsSchema = {
    type: 'object',
    properties: {
      tenantId: { type: 'string' },
      createdAt: { type: 'string', nullable: true },
      updatedAt: { type: 'string', nullable: true },
      smtp: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          host: { type: 'string' },
          port: { type: 'number', nullable: true },
          secure: { type: 'boolean' },
          username: { type: 'string' },
          fromName: { type: 'string' },
          fromEmail: { type: 'string' },
          hasPassword: { type: 'boolean' }
        },
        additionalProperties: false
      },
      webhook: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          url: { type: 'string' },
          hasSecret: { type: 'boolean' }
        },
        additionalProperties: false
      },
      branding: brandingSchema,
      brandImages: {
        type: 'object',
        description: 'The linked images. Read only; null when the image no longer exists.',
        properties: Object.fromEntries(IMAGE_FIELDS.map((name) => [name, brandImageSchema]))
      },
      limits: {
        type: 'object',
        properties: {
          entries: { type: 'number', nullable: true },
          media: { type: 'number', nullable: true },
          users: { type: 'number', nullable: true },
          apiCalls: { type: 'number', nullable: true },
          emailPerMonth: { type: 'number', nullable: true },
          custom: {
            type: 'object',
            additionalProperties: { type: 'number', nullable: true }
          }
        },
        additionalProperties: false
      },
      edgeGateway: {
        type: 'object',
        properties: {
          publicReadEnabled: { type: 'boolean' },
          allowLocalhost: { type: 'boolean' },
          allowedOrigins: {
            type: 'array',
            items: { type: 'string' }
          }
        },
        additionalProperties: false
      },
      turnstile: {
        type: 'object',
        properties: {
          siteKey: { type: 'string' },
          hasSecretKey: { type: 'boolean' }
        },
        additionalProperties: false
      },
      features: {
        type: 'object',
        additionalProperties: { type: 'boolean' }
      },
      metadata: {
        type: 'object',
        additionalProperties: true
      }
    },
    additionalProperties: false
  };

  const updateSchema = {
    type: 'object',
    properties: {
      smtp: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          host: { type: 'string', nullable: true },
          port: { type: 'number', nullable: true },
          secure: { type: 'boolean' },
          username: { type: 'string', nullable: true },
          password: { type: 'string', nullable: true },
          fromName: { type: 'string', nullable: true },
          fromEmail: { type: 'string', nullable: true }
        },
        additionalProperties: false
      },
      webhook: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          url: { type: 'string', nullable: true },
          secret: { type: 'string', nullable: true }
        },
        additionalProperties: false
      },
      branding: brandingSchema,
      limits: {
        type: 'object',
        properties: {
          entries: { type: 'number', nullable: true },
          media: { type: 'number', nullable: true },
          users: { type: 'number', nullable: true },
          apiCalls: { type: 'number', nullable: true },
          emailPerMonth: { type: 'number', nullable: true },
          custom: {
            type: 'object',
            additionalProperties: { type: 'number', nullable: true }
          }
        },
        additionalProperties: false
      },
      edgeGateway: {
        type: 'object',
        properties: {
          publicReadEnabled: { type: 'boolean' },
          allowLocalhost: { type: 'boolean' },
          allowedOrigins: {
            type: 'array',
            items: { type: 'string' }
          }
        },
        additionalProperties: false
      },
      turnstile: {
        type: 'object',
        properties: {
          siteKey: { type: 'string', nullable: true },
          secretKey: { type: 'string', nullable: true }
        },
        additionalProperties: false
      },
      features: {
        type: 'object',
        additionalProperties: { type: 'boolean' }
      },
      metadata: {
        type: 'object',
        additionalProperties: true
      }
    },
    additionalProperties: false
  };

  const withBrandImages = async (settings) => ({
    ...settings, brandImages: await resolveBrandImages(settings.tenantId, settings.branding)
  });

  fastify.get('/tenant-settings', {
    preHandler: [tenantContext, authenticate, requirePermission([PERMISSIONS.TENANTS_VIEW, PERMISSIONS.TENANTS_MANAGE], { mode: 'any' })],
    schema: {
      response: {
        200: {
          type: 'object',
          properties: {
            settings: settingsSchema
          }
        }
      }
    }
  }, async function getTenantSettings(request) {
    const settings = await tenantSettingsService.getSettings(request.tenantId);
    return { settings: await withBrandImages(settings) };
  });

  fastify.put('/tenant-settings', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.TENANTS_MANAGE)],
    schema: {
      body: updateSchema,
      response: {
        200: {
          type: 'object',
          properties: {
            settings: settingsSchema
          }
        }
      }
    }
  }, async function updateTenantSettings(request, reply) {
    try {
      const settings = await tenantSettingsService.upsertSettings(request.tenantId, request.body, { userId: request.user?._id });
      return { settings: await withBrandImages(settings) };
    } catch (error) {
      if (!(error instanceof BrandProfileError)) throw error;
      return reply.code(400).send({
        error: 'InvalidBranding', field: error.field, reason: error.reason, message: error.message
      });
    }
  });
}

tenantSettingsRoutes.schemas = { brandingSchema, brandImageSchema };

module.exports = tenantSettingsRoutes;
