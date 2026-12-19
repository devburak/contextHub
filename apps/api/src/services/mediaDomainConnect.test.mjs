import { createRequire } from 'node:module';
import { generateKeyPairSync, verify } from 'node:crypto';
import { it, expect, vi } from 'vitest';
const require = createRequire(import.meta.url);
const { available, signedUrl, findCloudflareZone } = require('./mediaDomainConnect');
it('locates the closest delegation and rejects non-Cloudflare zones', async () => {
  const resolver = { resolveNs: async name => name === 'example.org.tr' ? ['alice.ns.cloudflare.com.'] : [] };
  expect(await findCloudflareZone('media.eu.example.org.tr', resolver)).toEqual({domain:'example.org.tr',host:'media.eu'});
  expect(await findCloudflareZone('example.org.tr', resolver)).toBeNull();
  expect(await findCloudflareZone('media.example.com', { resolveNs: async name => name === 'example.com' ? ['ns.other.test'] : [], resolveTxt: async () => [] })).toBeNull();
});
it('signs only the encoded apply parameters and appends the key and signature last', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const url = new URL(signedUrl({domain:'example.org.tr',host:'media'}, 'ctxhub-' + 'a'.repeat(48), privateKey));
  const signature = Buffer.from(url.searchParams.get('sig'), 'base64');
  expect(Array.from(url.searchParams.keys()).slice(-2)).toEqual(['key','sig']);
  expect(url.origin).toBe('https://dash.cloudflare.com');
  expect(verify('RSA-SHA256',Buffer.from(url.search.slice(1).split('&key=')[0]),publicKey,signature)).toBe(true);
});
it('hides the button until Cloudflare publishes the template', async () => {
  vi.stubEnv('CF_DOMAIN_CONNECT_KEY_FILE','/unused');
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(null,{status:404})));
  try {
    expect(await available({ status:'active', plan:'enterprise', mediaDomain:{phase:'dns',hostname:'media.example.com',proof:'ctxhub-'+'b'.repeat(48)} })).toBeNull();
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
});
