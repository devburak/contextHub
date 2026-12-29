import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { BillingInvoice, BillingSubscription, Content, Tenant } = require('@contexthub/common');
const { purgeTenant } = require('./tenantLifecycleService.js');
const { createExtensionTenantPurge } = require('../lib/extensionTenantPurge.js');

const now = new Date('2026-12-25T00:00:00Z');

afterEach(() => vi.restoreAllMocks());

describe('tenant purge in plugins', () => {
  it('calls only plugins with the hook, each with its own context', async () => {
    const purge = vi.fn().mockResolvedValue({ deleted: 3 });
    const createContext = vi.fn(({ manifest }) => ({ plugin: manifest.name }));
    const run = createExtensionTenantPurge([
      { manifest: { name: 'search' }, api: { purgeTenant: purge } },
      { manifest: { name: 'other' }, api: {} },
    ], { createContext });

    await expect(run('tenant-1')).resolves.toEqual({ search: { deleted: 3 } });
    expect(purge).toHaveBeenCalledWith({ plugin: 'search' }, { tenantId: 'tenant-1' });
    expect(createContext).toHaveBeenCalledTimes(1);
  });

  it('refuses to start purge with an older semantic-search plugin', () => {
    const createContext = vi.fn();
    expect(() => createExtensionTenantPurge([
      { manifest: { name: 'semantic-search' }, api: {} },
    ], { createContext })).toThrow(expect.objectContaining({ code: 'EXTENSION_PURGE_HOOK_REQUIRED' }));
    expect(createContext).not.toHaveBeenCalled();
  });

  it('refuses to start purge when a required semantic-search plugin is absent', () => {
    expect(() => createExtensionTenantPurge([], { requiredPlugins: ['semantic-search'] }))
      .toThrow(expect.objectContaining({ code: 'EXTENSION_PURGE_HOOK_REQUIRED' }));
  });

  it('runs the required semantic-search purge hook on a compatible deployment', async () => {
    const purge = vi.fn().mockResolvedValue({ deleted: 3 });
    const run = createExtensionTenantPurge([
      { manifest: { name: 'semantic-search' }, api: { purgeTenant: purge } },
    ], { createContext: () => ({}), requiredPlugins: ['semantic-search'] });
    await expect(run('tenant-1')).resolves.toEqual({ 'semantic-search': { deleted: 3 } });
  });

  it('keeps the tenant records when a plugin fails, so the next run can retry', async () => {
    const tenant = { _id: 'tenant-1', status: 'deleted', purgeAfter: new Date(now - 1), save: vi.fn() };
    vi.spyOn(Tenant, 'findById').mockResolvedValue(tenant);
    vi.spyOn(BillingSubscription, 'findOne').mockResolvedValue(null);
    vi.spyOn(BillingInvoice, 'countDocuments').mockResolvedValue(0);
    const deleteMany = vi.spyOn(Content, 'deleteMany').mockResolvedValue({ deletedCount: 0 });

    await expect(purgeTenant('tenant-1', now, {
      purgeExtensions: vi.fn().mockRejectedValue(Object.assign(new Error('offline'), { code: 'INDEX_UNAVAILABLE' })),
    })).resolves.toEqual({ status: 'extension_purge_failed', error: 'offline' });
    expect(tenant.purgedAt).toBeUndefined();
    expect(tenant.lifecycleError).toBe('extension_purge: INDEX_UNAVAILABLE');
    expect(tenant.save).toHaveBeenCalledOnce();
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('does not touch plugins before the retention period ends', async () => {
    vi.spyOn(Tenant, 'findById').mockResolvedValue({ status: 'deleted', purgeAfter: new Date(now.getTime() + 1) });
    const purgeExtensions = vi.fn();
    await expect(purgeTenant('tenant-1', now, { purgeExtensions })).resolves.toEqual({ status: 'not_due' });
    expect(purgeExtensions).not.toHaveBeenCalled();
  });
});
