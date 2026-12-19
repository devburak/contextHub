import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { rewriteMedia, canonicalizeMediaInput } = require('./mediaPresentation');
const { normalizeHost, verifyDns } = require('./mediaDomains');
const { provision, disconnect, provisionSharedPath } = require('./mediaDomainCloudflare');
const tenant = { _id: '1234', status: 'active', plan: 'pro', slug: 'sandbox', mediaHostname: 'media.customer.test' };
const source = 'https://media.ctxhub.net/sandbox/2026/a.jpg';
const branded = 'https://media.customer.test/2026/a.jpg';
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('tenant media domains', () => {
  it('presents original and variant URLs, nested rich text, and round trips writes', () => {
    vi.stubEnv('R2_PUBLIC_DOMAIN', 'https://media.ctxhub.net');
    const data = { url: source, variants: [{ url: source }], body: '<img src="' + source + '">', key: 'sandbox/2026/a.jpg' };
    const presented = JSON.parse(rewriteMedia(JSON.stringify(data), tenant));
    expect(presented).toEqual({ ...data, url: branded, variants: [{ url: branded }], body: '<img src="' + branded + '">' });
    const req = { routeOptions: { url: '/api/contents' }, body: presented };
    canonicalizeMediaInput(req, tenant);
    expect(req.body).toEqual(data);
  });
  it('round trips the shared prefix and preserves another tenant’s links when the parent saves', () => {
    vi.stubEnv('R2_PUBLIC_DOMAIN', 'https://media.ctxhub.net');
    const child = { ...tenant, mediaDomain: { prefix: 'en' } };
    const parent = { ...tenant, slug: 'primary', mediaDomain: { reservedPrefixes: ['en'] } };
    const english = 'https://media.customer.test/en/2026/a.jpg';
    expect(rewriteMedia(source, child)).toBe(english);
    const req = { routeOptions: { url: '/api/contents' }, body: { url: english } };
    canonicalizeMediaInput(req, parent);
    expect(req.body.url).toBe(english);
    canonicalizeMediaInput(req, child);
    expect(req.body.url).toBe(source);
    const rootKey = 'https://media.ctxhub.net/primary/en/file.jpg';
    expect(rewriteMedia(rootKey, parent)).toBe(rootKey);
  });
  it('adds and removes just the path rules when a shared connection is detached', async () => {
    vi.stubEnv('CF_MEDIA_DOMAIN_TOKEN', 'test'); vi.stubEnv('CF_ZONE_ID', 'test'); vi.stubEnv('R2_PUBLIC_DOMAIN', 'https://media.ctxhub.net');
    const parent = { id: 'parent', description: 'Parent rule', expression: 'http.host eq "media.customer.test"' };
    let rules = [parent], rewrites = [parent];
    vi.stubGlobal('fetch', async (url, opts) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/entrypoint')) return Response.json({ result: {id: 'set', rules: rewrites} });
      if (path.endsWith('/cloud_connector/rules')) {
        if (opts.method === 'PUT') rules = JSON.parse(opts.body);
        return Response.json({result: rules});
      }
      if (path.endsWith('/set/rules') && opts.method === 'POST') rewrites.push({...JSON.parse(opts.body), id:'child'});
      else if (path.endsWith('/set/rules/child') && opts.method === 'DELETE') rewrites = rewrites.filter(r => r.id !== 'child');
      else throw new Error('Unexpected Cloudflare call ' + path);
      return Response.json({result: {}});
    });
    await provisionSharedPath(tenant, tenant.mediaHostname, 'en');
    expect(rewrites[1].action_parameters.uri.path.expression).toBe('wildcard_replace(http.request.uri.path, "/en/*", "/sandbox/${1}")');
    expect(rules[1].expression).toContain('"/sandbox/"');
    await disconnect({...tenant, mediaDomain:{ hostname:tenant.mediaHostname, parentTenantId:'parent' }});
    expect(rules).toEqual([parent]);
    expect(rewrites).toEqual([parent]);
  });
  it('preserves other tenant URLs, signing endpoints, external URLs, and free plans', () => {
    const unchanged = ['https://media.ctxhub.net/other/2026/a.jpg','https://elsewhere.test/a.jpg',
      'https://s3.example.test/sandbox/key?X-Amz-Signature=abc','https://redirect.test/?next=' + source];
    expect(rewriteMedia(JSON.stringify(unchanged), tenant)).toBe(JSON.stringify(unchanged));
    expect(rewriteMedia(source, { ...tenant, plan: 'free' })).toBe(source);
  });
  it('requires the expected DNS target and tenant-specific TXT value', async () => {
    expect(normalizeHost(' Media.Customer.Test ')).toBe('media.customer.test');
    for (const host of ['127.0.0.1','*.customer.test','https://media.test.com','media.ctxhub.net']) expect(() => normalizeHost(host)).toThrow();
    const resolver = { resolveCname: async () => ['media-domains.ctxhub.net.'], resolveTxt: async () => [['sample','proof']] };
    const domain = { hostname: tenant.mediaHostname, proof: 'sampleproof' };
    await expect(verifyDns(domain, resolver)).resolves.toBeUndefined();
    await expect(verifyDns({ ...domain, proof: 'wrong' }, resolver)).rejects.toMatchObject({mediaDomainCode:'MediaDomainTxtPending'});
    const absent = async () => { throw Object.assign(new Error(), {code:'ENODATA'}); };
    await expect(verifyDns(domain, {...resolver, resolveCname: absent})).rejects.toMatchObject({mediaDomainCode:'MediaDomainCnamePending'});
    await expect(verifyDns(domain, {resolveCname: absent, resolveTxt: absent})).rejects.toMatchObject({mediaDomainCode:'MediaDomainDnsPending'});
  });
  it('preserves unrelated connector rules, scopes the rewrite and waits for TLS', async () => {
    vi.stubEnv('CF_MEDIA_DOMAIN_TOKEN', 'test'); vi.stubEnv('CF_ZONE_ID', 'test'); vi.stubEnv('R2_PUBLIC_DOMAIN', 'https://media.ctxhub.net');
    const unrelated = { id: 'other', description: 'customer rule' };
    const writes = [];
    vi.stubGlobal('fetch', async (url, opts) => {
      const path = new URL(url).pathname;
      const body = opts.body && JSON.parse(opts.body);
      if (body) writes.push(body);
      let result = {};
      if (path.endsWith('/custom_hostnames')) result = body ? { id: 'ours', status: 'active', ssl: { status: 'pending' } } : [];
      if (path.endsWith('/entrypoint')) result = { id: 'set', rules: [] };
      if (path.endsWith('/cloud_connector/rules')) result = [unrelated];
      return Response.json({ success: true, result });
    });
    const current = { ...tenant, mediaDomain: { hostname: tenant.mediaHostname } };
    expect(await provision(current, async patch => Object.assign(current.mediaDomain, patch))).toBe(false);
    expect(writes[0].action_parameters.uri.path.expression).toContain('"/sandbox"');
    expect(writes[1][0]).toEqual(unrelated);
    expect(writes[1][1].expression).toContain('"/sandbox/"');
    expect(writes[1][1].expression).toContain('"media.customer.test"');
  });
});
