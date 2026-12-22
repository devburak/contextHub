const { tenantContext, authenticate, requirePermission } = require('../middleware/auth');
const { PERMISSIONS } = require('@contexthub/common/src/rbac/permissions');
const billingService = require('../services/billing/billingService');
const planChangeService = require('../services/billing/planChangeService');
const { cancelForCustomer } = require('../services/billing/billingCancellationService');
const { ActivityLog } = require('@contexthub/common');

function errorStatus(error) {
  if (error.code === 'AccountMigrationRequired') return 409;
  if (['CheckoutNotConfigured', 'BillingDisabled', 'BillingProviderUnavailable', 'BillingProviderNetworkUnavailable', 'BillingPiiNotConfigured'].includes(error.code)) return 503;
  if (['PortalRequired', 'PortalUnavailable', 'BillingJurisdictionLocked'].includes(error.code)) return 409;
  if (['BillingProfileIncomplete', 'CommercialAgreementRequired', 'InvalidBillingProfile', 'PlanPriceUnavailable'].includes(error.code)) return 422;
  return error.statusCode || 400;
}

async function billingRoutes(fastify) {
  fastify.addHook('preHandler', tenantContext);

  fastify.post('/billing/plan-changes/quote', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_MANAGE)],
    schema: { body: { type: 'object', additionalProperties: false, required: ['priceId'], properties: {
      priceId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' },
    } } },
  }, async (request, reply) => {
    try {
      reply.header('Cache-Control', 'private, no-store');
      return reply.send(await planChangeService.createQuote(request.tenantId, request.body.priceId, request.user._id));
    } catch (error) {
      return reply.code(errorStatus(error)).send({ error: error.code || 'BillingError', message: error.message });
    }
  });

  const changeParams = { type: 'object', required: ['changeId'], properties: { changeId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' } } };
  fastify.post('/billing/plan-changes/:changeId/confirm', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_MANAGE)],
    schema: { params: changeParams, body: { type: 'object', additionalProperties: false, required: ['accepted'], properties: { accepted: { type: 'boolean', const: true } } } },
  }, async (request, reply) => {
    try {
      reply.header('Cache-Control', 'private, no-store');
      return reply.send(await planChangeService.confirm(request.tenantId, request.params.changeId, { actorUserId: request.user._id, customerIp: request.ip }));
    } catch (error) {
      return reply.code(errorStatus(error)).send({ error: error.code || 'BillingError', message: error.message });
    }
  });

  fastify.get('/billing/plan-changes/:changeId', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_MANAGE)], schema: { params: changeParams },
  }, async (request, reply) => {
    try {
      reply.header('Cache-Control', 'private, no-store');
      return reply.send(await planChangeService.getStatus(request.tenantId, request.params.changeId));
    } catch (error) {
      return reply.code(errorStatus(error)).send({ error: error.code || 'BillingError', message: error.message });
    }
  });

  fastify.get('/billing/overview', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_VIEW)],
  }, async (request, reply) => {
    try {
      return reply.send(await billingService.getOverview(request.tenantId, {
        actorEmail: request.user.email,
        previewCountry: request.query?.previewCountry === 'TR' ? 'TR' : request.query?.previewCountry === 'US' ? 'US' : '',
        previewPlanSlug: ['pro', 'promax'].includes(request.query?.previewPlanSlug) ? request.query.previewPlanSlug : '',
        previewInterval: request.query?.previewInterval === 'year' ? 'year' : 'month',
      }));
    } catch (error) {
      request.log.error({ err: error }, 'Billing overview failed');
      return reply.code(errorStatus(error)).send({ error: error.code || 'BillingError', message: error.message });
    }
  });

  fastify.post('/billing/checkout', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_MANAGE)],
    schema: { body: {
      type: 'object',
      additionalProperties: false,
      anyOf: [{ required: ['priceId'] }, { required: ['priceKey'] }],
      properties: {
        priceId: { type: 'string', maxLength: 100 },
        priceKey: { type: 'string', maxLength: 100 },
      },
    } },
  }, async (request, reply) => {
    try {
      return reply.send(await billingService.createCheckout(
        request.tenantId,
        request.body.priceId || request.body.priceKey,
        {
          customerIp: request.ip,
          actorUserId: request.user._id,
          actorEmail: request.user.email,
        }
      ));
    } catch (error) {
      request.log.error({ err: error }, 'Billing checkout failed');
      return reply.code(errorStatus(error)).send({ error: error.code || 'BillingError', message: error.message });
    }
  });

  fastify.get('/billing/checkout/:sessionId', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_MANAGE)],
    schema: { params: {
      type: 'object', required: ['sessionId'],
      properties: { sessionId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' } },
    } },
  }, async (request, reply) => {
    try {
      return reply.send(await billingService.getCheckoutStatus(request.tenantId, request.params.sessionId));
    } catch (error) {
      return reply.code(errorStatus(error)).send({ error: error.code || 'BillingError', message: error.message });
    }
  });

  fastify.put('/billing/profile', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_MANAGE)],
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: [
          'billingEmail',
          'legalName',
          'profileType',
          'contactFirstName',
          'contactLastName',
          'phone',
          'country',
          'address',
          'declarationAccepted',
          'serviceAgreementAccepted',
        ],
        properties: {
          billingEmail: { type: 'string', format: 'email', minLength: 3, maxLength: 254 },
          legalName: { type: 'string', minLength: 2, maxLength: 200 },
          profileType: { type: 'string', enum: ['individual', 'business'] },
          contactFirstName: { type: 'string', minLength: 1, maxLength: 100 },
          contactLastName: { type: 'string', minLength: 1, maxLength: 100 },
          phone: { type: 'string', minLength: 8, maxLength: 30 },
          country: { type: 'string', minLength: 2, maxLength: 2, pattern: '^[A-Za-z]{2}$' },
          taxId: { type: 'string', maxLength: 32 },
          taxOffice: { type: 'string', maxLength: 120 },
          declarationAccepted: { type: 'boolean', const: true },
          serviceAgreementAccepted: { type: 'boolean', const: true },
          address: {
            type: 'object',
            additionalProperties: false,
            required: ['line1', 'city', 'postalCode'],
            properties: {
              line1: { type: 'string', minLength: 3, maxLength: 250 },
              line2: { type: 'string', maxLength: 250 },
              city: { type: 'string', minLength: 1, maxLength: 100 },
              district: { type: 'string', maxLength: 100 },
              region: { type: 'string', maxLength: 100 },
              postalCode: { type: 'string', minLength: 2, maxLength: 12 },
            },
          },
        },
      },
    },
  }, async (request, reply) => {
    try {
      return reply.send(await billingService.updateBillingProfile(request.tenantId, request.body, request.user._id));
    } catch (error) {
      request.log.error({ err: error }, 'Billing profile update failed');
      return reply.code(errorStatus(error)).send({
        error: error.code || 'BillingError',
        message: error.message,
        details: error.details,
      });
    }
  });

  fastify.post('/billing/portal', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_MANAGE)],
  }, async (request, reply) => {
    try {
      return reply.send(await billingService.createPortalSession(request.tenantId));
    } catch (error) {
      request.log.error({ err: error }, 'Billing portal failed');
      return reply.code(errorStatus(error)).send({ error: error.code || 'BillingError', message: error.message });
    }
  });

  fastify.post('/billing/subscription/cancel', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_MANAGE)],
    schema: { body: { type: 'object', additionalProperties: false, required: ['accepted'], properties: { accepted: { type: 'boolean', const: true } } } },
  }, async (request, reply) => {
    try {
      const result = await cancelForCustomer(request.tenantId);
      await ActivityLog.create({
        user: request.user._id,
        tenant: request.tenantId,
        action: 'subscription.cancel',
        description: 'Subscription cancellation requested from billing',
        metadata: { status: result.status, effectiveAt: result.effectiveAt, requestIp: request.ip },
      }).catch((error) => request.log.error({ err: error }, 'Subscription cancellation could not be logged'));
      reply.header('Cache-Control', 'private, no-store');
      return reply.send(result);
    } catch (error) {
      request.log.error({ err: error }, 'Subscription cancellation failed');
      return reply.code(errorStatus(error)).send({ error: error.code || 'BillingError', message: error.message });
    }
  });

  fastify.get('/billing/invoices/:invoiceId/document', {
    preHandler: [authenticate, requirePermission(PERMISSIONS.BILLING_VIEW)],
    schema: {
      params: {
        type: 'object',
        additionalProperties: false,
        required: ['invoiceId'],
        properties: {
          invoiceId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const result = await billingService.getInvoiceDocument(request.tenantId, request.params.invoiceId);
      reply.header('Cache-Control', 'private, no-store');
      return reply.redirect(result.documentUrl);
    } catch (error) {
      request.log.error({ err: error }, 'Billing invoice document failed');
      return reply.code(errorStatus(error)).send({ error: error.code || 'BillingError', message: error.message });
    }
  });
}

module.exports = billingRoutes;
