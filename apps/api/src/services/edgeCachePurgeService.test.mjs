import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import edgeCachePurgeService from './edgeCachePurgeService.js';

const originalFetch = globalThis.fetch;
const ENV_KEYS = [
  'CF_EDGE_CACHE_PURGE_ENABLED',
  'CF_EDGE_CACHE_PURGE_URL',
  'CF_EDGE_CACHE_PURGE_SECRET',
  'CF_ZONE_ID',
  'CF_CACHE_PURGE_API_TOKEN',
  'CF_API_TOKEN',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function resetEnv() {
  ENV_KEYS.forEach((key) => {
    if (originalEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = originalEnv[key];
    }
  });
}

describe('edgeCachePurgeService', () => {
  beforeEach(() => {
    resetEnv();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    resetEnv();
  });

  it('skips when cache purge is disabled', async () => {
    globalThis.fetch = vi.fn();

    const result = await edgeCachePurgeService.purgeTenantCache('tenant-1');

    expect(result).toEqual({ skipped: true, reason: 'edge_cache_purge_disabled' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('purges the tenant Cache-Tag through the Cloudflare zone API', async () => {
    process.env.CF_EDGE_CACHE_PURGE_ENABLED = 'true';
    process.env.CF_ZONE_ID = 'zone-id';
    process.env.CF_CACHE_PURGE_API_TOKEN = 'cf-purge-token';
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });

    const result = await edgeCachePurgeService.purgeTenantCache('tenant-1');

    expect(result).toEqual({
      skipped: false,
      tenantId: 'tenant-1',
      tag: 'ctxhub-tenant-tenant-1',
    });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://api.cloudflare.com/client/v4/zones/zone-id/purge_cache',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer cf-purge-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ tags: ['ctxhub-tenant-tenant-1'] }),
        signal: expect.any(AbortSignal),
      }
    );
  });

  describe('through the Edge Gateway', () => {
    beforeEach(() => {
      process.env.CF_EDGE_CACHE_PURGE_ENABLED = 'true';
      process.env.CF_EDGE_CACHE_PURGE_URL = 'https://gateway.example/api/edge/cache/purge';
      process.env.CF_EDGE_CACHE_PURGE_SECRET = 'gateway-secret';
      process.env.CF_ZONE_ID = 'zone-id';
      process.env.CF_CACHE_PURGE_API_TOKEN = 'cf-purge-token';
      globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    });

    it('is preferred over the zone API', async () => {
      await edgeCachePurgeService.purgeTenantCache('tenant-1');

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      const [url, options] = globalThis.fetch.mock.calls[0];
      expect(url).toBe('https://gateway.example/api/edge/cache/purge');
      expect(options.headers.Authorization).toBe('Bearer gateway-secret');
      expect(JSON.parse(options.body)).toEqual({ tenantIds: ['tenant-1'] });
    });

    it('purges each tenant of an event batch once', async () => {
      await edgeCachePurgeService.purgeTenantCachesForDomainEvents([
        { type: 'content.updated', tenantId: 'tenant-1' },
        { type: 'menu.updated', tenantId: 'tenant-1' },
        { type: 'form.submitted', tenantId: 'tenant-2' },
        { type: 'content.published', tenantId: 'tenant-3' },
      ]);

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toEqual({
        tenantIds: ['tenant-1', 'tenant-3'],
      });
    });

    it('splits batches above the per-call limit', async () => {
      const events = Array.from({ length: 101 }, (_, index) => ({
        type: 'content.updated',
        tenantId: `tenant-${index}`,
      }));
      await edgeCachePurgeService.purgeTenantCachesForDomainEvents(events);

      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    });

    it('makes no call when no event invalidates the cache', async () => {
      await edgeCachePurgeService.purgeTenantCachesForDomainEvents([
        { type: 'form.submitted', tenantId: 'tenant-1' },
      ]);

      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('reports a rejected purge', async () => {
      globalThis.fetch.mockResolvedValue({ ok: false, status: 502, text: async () => 'PurgeFailed' });

      await expect(edgeCachePurgeService.purgeTenantCache('tenant-1')).rejects.toThrow('502');
    });
  });

  it('invalidates content changes but ignores form submissions', () => {
    expect(edgeCachePurgeService.shouldPurgeForEvent('content.updated')).toBe(true);
    expect(edgeCachePurgeService.shouldPurgeForEvent('menu.deleted')).toBe(true);
    expect(edgeCachePurgeService.shouldPurgeForEvent('collection.deleted')).toBe(true);
    expect(edgeCachePurgeService.shouldPurgeForEvent('form.submitted')).toBe(false);
  });
});
