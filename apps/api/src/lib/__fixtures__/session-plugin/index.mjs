export async function registerApi(app, { sessions }) {
  app.post('/open', { preHandler: sessions.guard }, async (request) => sessions.open(request));
  app.post('/read', async ({ body }) => ({ session: await sessions.read(body.reference, { tenantId: body.tenantId }) }));
}
