import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const purgeService = require('../services/edgeCachePurgeService');
const { allowEdgeCache, purgeAfterContentChange, skipPurgeForUnpublishedSave } = require('./edgeCache');

describe('allowEdgeCache', () => {
  function headerFor(authType, items) {
    const reply = { header: vi.fn() };
    allowEdgeCache({ authType }, reply, items);
    return reply.header.mock.calls[0];
  }

  it('marks only published data, and only for API tokens', () => {
    expect(headerFor('api_token', [{ status: 'published' }])).toEqual(['X-Edge-Cache', 'public']);
    expect(headerFor('api_token')).toEqual(['X-Edge-Cache', 'public']);
    expect(headerFor('jwt', [{ status: 'published' }])).toBeUndefined();
    for (const item of [{ status: 'draft' }, { status: 'scheduled' }, {}, null]) {
      expect(headerFor('api_token', [{ status: 'published' }, item])).toBeUndefined();
    }
  });
});

describe('purgeAfterContentChange', () => {
  let purge;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(purgeService, 'isEnabled').mockReturnValue(true);
    purge = vi.spyOn(purgeService, 'purgeTenantCache').mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function change(method, url, { statusCode = 200, tenantId = 'tenant-1', log = { error: vi.fn() } } = {}) {
    await purgeAfterContentChange({ method, routeOptions: { url }, tenantId, log }, { statusCode });
    return log;
  }

  it.each([
    ['PUT', '/api/contents/:id'], ['DELETE', '/api/contents/:id'], ['PUT', '/api/contents/:id/galleries'],
    ['POST', '/api/categories/merge'], ['POST', '/api/tags'], ['DELETE', '/api/galleries/:id'],
    ['PATCH', '/api/media/:id'], ['POST', '/api/menus/:id/reorder'], ['PUT', '/api/custom-field-definitions/:id'],
    ['PUT', '/api/tenant-settings'], ['PUT', '/api/collections/:key/entries/:id'], ['POST', '/api/forms/:id/publish'],
  ])('purges after %s %s', async (method, url) => {
    await change(method, url);
    await vi.runAllTimersAsync();
    expect(purge.mock.calls).toEqual([['tenant-1']]);
  });

  it.each([
    ['GET', '/api/contents'], ['POST', '/api/public/forms/:formId/submit'], ['POST', '/api/public/placements/event'],
    ['PATCH', '/api/forms/:id/responses/:responseId/status'], ['POST', '/api/media/presign'], ['POST', '/api/auth/login'],
  ])('does not purge after %s %s', async (method, url) => {
    await change(method, url);
    await vi.runAllTimersAsync();
    expect(purge).not.toHaveBeenCalled();
  });

  it('ignores rejected changes and a disabled purge', async () => {
    await change('PUT', '/api/contents/:id', { statusCode: 400 });
    purgeService.isEnabled.mockReturnValue(false);
    await change('PUT', '/api/contents/:id');
    await vi.runAllTimersAsync();
    expect(purge).not.toHaveBeenCalled();
  });

  it('joins changes made together and purges again for a later one', async () => {
    await change('PUT', '/api/contents/:id');
    await change('PUT', '/api/categories/:id');
    await change('PUT', '/api/contents/:id', { tenantId: 'tenant-2' });
    await vi.runAllTimersAsync();
    expect(purge.mock.calls).toEqual([['tenant-1'], ['tenant-2']]);
    await change('PUT', '/api/contents/:id');
    await vi.runAllTimersAsync();
    expect(purge).toHaveBeenCalledTimes(3);
  });

  it.each([
    [['draft'], false], [['draft', 'draft'], false], [['scheduled', 'draft'], false], [['archived', 'archived'], false],
    [['published', 'draft'], true], [['published', 'archived'], true], [['draft', 'published'], true],
    [['published', 'published'], true], [['draft', undefined], true], [['unknown'], true],
  ])('after a content save with statuses %j purges: %s', async (statuses, purges) => {
    const request = { method: 'PUT', routeOptions: { url: '/api/contents/:id' }, tenantId: 'tenant-1', log: { error: vi.fn() } };
    skipPurgeForUnpublishedSave(request, statuses);
    await purgeAfterContentChange(request, { statusCode: 200 });
    await vi.runAllTimersAsync();
    expect(purge).toHaveBeenCalledTimes(purges ? 1 : 0);
  });

  it('logs a failed purge', async () => {
    purge.mockRejectedValue(new Error('down'));
    const log = await change('PUT', '/api/contents/:id');
    await vi.runAllTimersAsync();
    expect(log.error).toHaveBeenCalledOnce();
  });
});
