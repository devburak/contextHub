/**
 * A token with a list of `uses` reaches only the routes that name one of them, and
 * nothing else, whatever its role or scopes. A new route is closed to it until the
 * route opts in with `config: { tokenUse }`. Plugins name one of their permissions.
 */
const READ_PUBLISHED = 'published:read';
const SUBMIT_FORMS = 'forms:submit';
// Apart from published:read, because the library also holds images of unpublished items.
const LIST_IMAGES = 'media:list';
const CORE_USES = Object.freeze([READ_PUBLISHED, SUBMIT_FORMS, LIST_IMAGES]);

// Such a route must answer with published items only when `readsPublishedOnly` is true.
const PUBLISHED_READ = Object.freeze({ tokenUse: READ_PUBLISHED });

const isLimitedToken = (apiToken) => Array.isArray(apiToken?.uses);

const sitesFormReference = (apiToken) => apiToken?.managedBy?.plugin === 'sites'
  ? apiToken.managedBy.reference
  : undefined;

const readsPublishedOnly = (request) => isLimitedToken(request.apiToken);

function allowsUse(apiToken, use) {
  return !isLimitedToken(apiToken) || (Boolean(use) && apiToken.uses.includes(use));
}

/** The permissions of plugins among the uses. */
const pluginPermissions = (uses) => uses.filter((use) => !CORE_USES.includes(use));

function assertPublished(request, item) {
  if (readsPublishedOnly(request) && item?.status !== 'published') throw new Error('Not found');
  return item;
}

module.exports = {
  CORE_USES,
  LIST_IMAGES,
  PUBLISHED_READ,
  READ_PUBLISHED,
  SUBMIT_FORMS,
  allowsUse,
  assertPublished,
  isLimitedToken,
  pluginPermissions,
  sitesFormReference,
  readsPublishedOnly,
};
