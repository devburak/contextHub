const { Tenant, TenantSettings } = require('@contexthub/common');
const { tenantContext, authenticate } = require('../middleware/auth');
const { allowEdgeCache } = require('../lib/edgeCache');
const { PUBLISHED_READ } = require('../lib/tokenUses');
const { getPublicBranding, IMAGE_FIELDS } = require('../services/brandProfile');
const { brandingSchema, brandImageSchema } = require('./tenantSettings').schemas;

const publicBrandFields = { ...brandingSchema.properties };
delete publicBrandFields.voice;

const publicBrandSchema = {
  type: 'object',
  nullable: true,
  properties: {
    ...publicBrandFields,
    name: { type: 'string', nullable: true },
    logo: { type: 'string', nullable: true },
    favicon: { type: 'string', nullable: true },
    faviconUrl: { type: 'string', nullable: true },
    images: {
      type: 'object',
      properties: Object.fromEntries(IMAGE_FIELDS.map((name) => [name, brandImageSchema]))
    }
  }
};

/**
 * Tenant Info Route
 * Public tenant information accessible via API tokens
 * Returns tenant name, slug, and brand settings
 */
async function tenantInfoRoutes(fastify) {
  fastify.addHook('preHandler', tenantContext);

  /**
   * GET /tenant/info
   * Get current tenant's public information and brand settings
   * Accessible via API tokens - no special permissions required
   */
  fastify.get('/tenant/info', {
    config: PUBLISHED_READ,
    preHandler: [authenticate],
    schema: {
      tags: ['tenant'],
      description: 'Get current tenant public information and brand settings',
      security: [{ bearerAuth: [] }, { apiToken: [] }],
      response: {
        200: {
          description: 'Tenant information',
          type: 'object',
          properties: {
            tenant: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                slug: { type: 'string' },
                plan: { type: 'string' },
                status: { type: 'string' }
              }
            },
            branding: publicBrandSchema,
            metadata: {
              type: 'object',
              nullable: true,
              additionalProperties: true,
              description: 'Custom metadata key-value pairs'
            }
          }
        }
      }
    }
  }, async (request, reply) => {
    try {
      const tenantId = request.tenantId;

      // Get tenant info with settings
      const tenant = await Tenant.findById(tenantId)
        .select('name slug plan status')
        .lean();

      if (!tenant) {
        return reply.code(404).send({
          error: 'NotFound',
          message: 'Tenant not found'
        });
      }

      // Get tenant settings with branding and metadata
      const settings = await TenantSettings.findOne({ tenantId })
        .select('branding metadata')
        .lean();

      // Build response with tenant, branding, and metadata
      const response = {
        tenant: {
          id: tenant._id.toString(),
          name: tenant.name,
          slug: tenant.slug,
          plan: tenant.plan || 'free',
          status: tenant.status || 'active'
        },
        branding: null,
        metadata: null
      };

      // Add branding if exists
      if (settings?.branding) {
        response.branding = await getPublicBranding(tenant, settings.branding);
      }

      // Add metadata if exists (convert Map to Object)
      if (settings?.metadata && settings.metadata instanceof Map && settings.metadata.size > 0) {
        response.metadata = Object.fromEntries(settings.metadata);
      } else if (settings?.metadata && typeof settings.metadata === 'object' && Object.keys(settings.metadata).length > 0) {
        // If already an object (from lean())
        response.metadata = settings.metadata;
      }

      allowEdgeCache(request, reply);
      return reply.send(response);

    } catch (error) {
      request.log.error({ err: error }, 'Failed to get tenant info');
      return reply.code(500).send({
        error: 'InternalServerError',
        message: 'Failed to get tenant information'
      });
    }
  });

  fastify.get('/tenant/brand', {
    config: PUBLISHED_READ,
    preHandler: [authenticate],
    schema: {
      tags: ['tenant'],
      description: 'Get the public brand profile for the current tenant',
      security: [{ bearerAuth: [] }, { apiToken: [] }],
      response: {
        200: { type: 'object', properties: { branding: publicBrandSchema } }
      }
    }
  }, async (request, reply) => {
    const tenantId = request.tenantId;
    const [tenant, settings] = await Promise.all([
      Tenant.findById(tenantId).select('name').lean(),
      TenantSettings.findOne({ tenantId }).select('branding').lean()
    ]);
    if (!tenant) return reply.code(404).send({ error: 'NotFound', message: 'Tenant not found' });
    const branding = settings?.branding ? await getPublicBranding(tenant, settings.branding) : null;
    allowEdgeCache(request, reply);
    return { branding };
  });

  /**
   * GET /tenant/brand-voice
   * Writing guidance for people and AI writers. Kept out of /tenant/info because
   * sites pass that answer on to visitors, and never offered to shared caches.
   */
  fastify.get('/tenant/brand-voice', {
    preHandler: [authenticate],
    schema: {
      tags: ['tenant'],
      description: 'Get the notes on how texts for this brand should sound',
      security: [{ bearerAuth: [] }, { apiToken: [] }],
      response: {
        200: { type: 'object', properties: { voice: { type: 'string', nullable: true } } }
      }
    }
  }, async (request) => {
    const settings = await TenantSettings.findOne({ tenantId: request.tenantId }).select('branding.voice').lean();
    return { voice: settings?.branding?.voice || null };
  });
}

module.exports = tenantInfoRoutes;
