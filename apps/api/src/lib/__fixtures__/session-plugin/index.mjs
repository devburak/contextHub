export async function registerApi(app, { sessions, siteTokens, auth }) {
  app.post('/open', { preHandler: sessions.guard }, async (request) => sessions.open(request));
  app.get('/open-token', { preHandler: sessions.tokenGuard }, async (request) => ({ opened: sessions.openToken(request) }));
  app.post('/read', async ({ body }) => ({ session: await sessions.read(body.reference, { tenantId: body.tenantId, grantable: body.grantable }) }));

  app.post('/site-tokens/:action', async ({ body, params }, reply) => {
    try {
      return { result: await siteTokens[params.action]({ permission: 'studio.publish', ...body }) };
    } catch (error) {
      return reply.code(409).send({ code: error.code });
    }
  });
  app.post('/search', {
    config: { tokenUse: 'studio.search' },
    preHandler: auth.require({ permissions: 'studio.search', sessionOnly: false }),
  }, async () => ({ found: true }));
  app.post('/closed', { preHandler: auth.require({ permissions: 'studio.search', sessionOnly: false }) }, async () => ({}));
}
