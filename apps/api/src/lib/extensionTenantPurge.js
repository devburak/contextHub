const { createExtensionApi } = require('./extensionApi');

const SEMANTIC_SEARCH = 'semantic-search';

// Plugins may keep derived data outside MongoDB (a search index, for example).
// A plugin that exports purgeTenant removes it before core deletes the tenant's
// own records. A failure stops the purge of that tenant; the next run tries again.
function createExtensionTenantPurge(plugins, {
  createContext = createExtensionApi,
  eventRegistry,
  requiredPlugins = [],
} = {}) {
  // The older semantic plugin can register its consumers without providing any
  // way to remove its index. Stop the cron before it can touch tenant data.
  const semanticSearch = plugins.find(({ manifest }) => manifest.name === SEMANTIC_SEARCH);
  if ((semanticSearch || requiredPlugins.includes(SEMANTIC_SEARCH))
    && typeof semanticSearch?.api.purgeTenant !== 'function') {
    const error = new Error('Tenant purge requires the semantic-search purgeTenant hook');
    error.code = 'EXTENSION_PURGE_HOOK_REQUIRED';
    throw error;
  }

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
