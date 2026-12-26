const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();

// The store is the given object itself, so later setContext calls reach every
// step of the same request.
function run(store = {}, callback) {
  return storage.run(store || {}, callback);
}

// Changes the current store in place. Replacing it here would only be visible to
// the calling function: a hook that awaits first could not pass it to the handler.
function setContext(partial = {}) {
  const current = storage.getStore();
  if (current) Object.assign(current, partial);
  else storage.enterWith({ ...partial });
}

/**
 * Runs work that belongs to more than one tenant on purpose, such as a list of
 * a user's own memberships. Keep the callback small and let it check access itself.
 */
function runUnscoped(callback) {
  // Awaited inside, because a Mongoose query only starts when it is awaited.
  return storage.run(
    { ...storage.getStore(), tenantId: null },
    async () => await callback()
  );
}

function getStore() {
  return storage.getStore() || null;
}

function getTenantId() {
  return storage.getStore()?.tenantId || null;
}

function getUserId() {
  return storage.getStore()?.userId || null;
}

module.exports = {
  run,
  runUnscoped,
  setContext,
  getStore,
  getTenantId,
  getUserId
};
