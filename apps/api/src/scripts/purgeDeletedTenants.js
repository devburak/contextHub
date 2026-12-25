#!/usr/bin/env node

const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

const { database } = require('@contexthub/common');
const tenantLifecycleService = require('../services/tenantLifecycleService');
const { createDomainEventConsumerRegistry } = require('../lib/domainEventConsumerRegistry');
const { bootstrapExtensions, resolveRequiredPluginNames } = require('../lib/pluginHost');
const { createExtensionTenantPurge } = require('../lib/extensionTenantPurge');

async function main() {
  await database.connectDB();
  const eventRegistry = createDomainEventConsumerRegistry();
  const requiredPlugins = resolveRequiredPluginNames();
  const { plugins } = await bootstrapExtensions({ mode: 'consumer', eventRegistry, logger: console, requiredPlugins });
  const purgeExtensions = createExtensionTenantPurge(plugins, { eventRegistry, requiredPlugins });
  const reconciled = await tenantLifecycleService.reconcileDeletedTenantControls();
  const purged = await tenantLifecycleService.purgeDueTenants(new Date(), { purgeExtensions });
  if (purged.some((result) => result.status === 'extension_purge_failed')) process.exitCode = 1;
  console.log(JSON.stringify({
    plugins: plugins.map((plugin) => plugin.manifest.name),
    reconciled: reconciled.length,
    purgeCandidates: purged.length,
    results: { reconciled, purged },
  }, null, 2));
}

main()
  .catch((error) => {
    console.error('[tenant-purge] Fatal error', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await database.disconnectDB().catch(() => {});
  });
