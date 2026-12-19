const { tenantContext, authenticate, requirePermission } = require('../middleware/auth');
const { rbac } = require('@contexthub/common');
const domains = require('../services/mediaDomains');

module.exports = async function mediaDomains(app) {
  app.setErrorHandler((error, request, reply) => {
    if (!error.mediaDomainCode) throw error;
    return reply.code(error.statusCode).send({ error: error.mediaDomainCode, message: error.message });
  });
  app.addHook('preHandler', tenantContext);
  app.addHook('preHandler', authenticate);
  app.addHook('preHandler', requirePermission(rbac.PERMISSIONS.TENANTS_MANAGE));
  app.addHook('preHandler', async (req, reply) => {
    if (req.authType !== 'jwt' || req.userRole !== 'owner') {
      return reply.code(403).send({ message: 'Medya alan adını yalnızca varlık sahibi yönetebilir.' });
    }
  });
  const path = '/tenant-settings/media-domain';
  app.get(path, async req => domains.describe(await domains.load(req.tenantId)));
  app.put(path, { schema: { body: { type: 'object', required: ['hostname'], additionalProperties: false,
    properties: { hostname: { type: 'string', minLength: 1, maxLength: 253 } } } } },
  async req => domains.change(req.tenantId, 'start', req.body.hostname));
  app.post(path + '/verify', async req => domains.change(req.tenantId, 'verify'));
  app.post(path + '/email', async req => domains.emailInstructions(req.tenantId));
  app.delete(path, async req => domains.change(req.tenantId, 'remove'));
  const timer = setInterval(() => domains.reconcile().catch(() => app.log.warn('Media domain cleanup pending')), 300000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
};
