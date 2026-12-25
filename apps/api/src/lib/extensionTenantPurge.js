const { createExtensionApi } = require('./extensionApi');

// Plugins may keep derived data outside MongoDB (a search index, for example).
// A plugin that exports purgeTenant removes it before core deletes the tenant's
// own records. A failure stops the purge of that tenant; the next run tries again.
function createExtensionTenantPurge(plugins, { createContext = createExtensionApi, eventRegistry } = {}) {
  const purgers = plugins
    .filter((plugin) => typeof plugin.api.purgeTenant === 'function')
    .map((plugin) => ({ plugin, context: createContext({ manifest: plugin.manifest, eventRegistry }) }));

  return async function purgeExtensionTenant(tenantId) {
    const results = {};
    for (const { plugin, context } of purgers) {
      results[plugin.manifest.name] = await plugin.api.purgeTenant(context, { tenantId: String(tenantId) });
    }
    return results;
  };
}

module.exports = { createExtensionTenantPurge };
