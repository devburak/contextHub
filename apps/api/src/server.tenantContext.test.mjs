import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tenantContext = require('@contexthub/common/src/tenantContext');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const R2_ENV = {
  R2_BUCKET: 'test-media-bucket', R2_PUBLIC_DOMAIN: 'https://media.example.test', R2_S3_ENDPOINT: 'https://r2.example.test',
  R2_ACCESS_KEY: 'test-access-key', R2_SECRET_KEY: 'test-secret-key',
};

describe('tenant context of a request', () => {
  let app;
  const originalEnv = { ...process.env };
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2 });

  beforeAll(async () => {
    Object.assign(process.env, R2_ENV);
    const noLimit = class { incr(_key, callback) { callback(null, { current: 1, ttl: 1000 }); } child() { return this; } };
    app = await require('./server')({ pluginEntries: [], rateLimitStore: noLimit });
    // Signing in looks up the database first, so the tenant is known only after an await.
    const preHandler = async (request) => {
      await pause(2);
      tenantContext.setContext({ tenantId: request.headers['x-test-tenant'] });
    };
    const handler = async () => {
      await pause(5);
      return { tenantId: tenantContext.getTenantId(), route: tenantContext.getStore()?.route };
    };
    app.get('/scope/:id', { preHandler }, handler);
    app.post('/scope/:id', { preHandler }, handler);
    app.get('/scope-none', handler);
    await app.listen({ port: 0, host: '127.0.0.1' });
  });

  afterAll(async () => {
    agent.destroy();
    await app?.close();
    process.env = originalEnv;
  });

  // The body leaves later than the headers, as it does for a real upload.
  function call(method, path, tenant) {
    return new Promise((resolve, reject) => {
      const request = http.request({
        port: app.server.address().port, host: '127.0.0.1', path, method, agent,
        headers: { host: 'localhost', 'x-test-tenant': tenant, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      }, async (response) => {
        let text = '';
        for await (const chunk of response) text += chunk;
        resolve(JSON.parse(text));
      });
      request.on('error', reject);
      request.flushHeaders();
      if (method === 'POST') setTimeout(() => request.end('{"a":1}'), 10);
      else request.end();
    });
  }

  it.each(['GET', 'POST'])('reaches the handler of a %s request', async (method) => {
    expect(await call(method, '/scope/1', 'a')).toEqual({ tenantId: 'a', route: `${method} /scope/:id` });
  });

  it('never carries over to another request on the same connection', async () => {
    const jobs = Array.from({ length: 24 }, (_, index) => call(index % 3 ? 'GET' : 'POST', '/scope/1', `tenant-${index}`));
    (await Promise.all(jobs)).forEach((result, index) => expect(result.tenantId).toBe(`tenant-${index}`));
    expect((await call('GET', '/scope-none', 'x')).tenantId).toBe(null);
    expect(tenantContext.getTenantId()).toBe(null);
  });
});
