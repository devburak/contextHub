const PUBLISH_PERMISSION_REQUIRED = 'PublishPermissionRequired';

// A scheduled item goes live without another request, so it counts as live.
const LIVE_STATUSES = new Set(['published', 'scheduled']);

/**
 * Route config for writes that check the item status themselves. A token without
 * the publish permission is refused on every other write, so a new route is
 * closed to it until it opts in.
 */
const DRAFT_WRITE = Object.freeze({ allowsDraftWrites: true });

function createPublishPermissionError() {
  const error = new Error('This API token may only change drafts. It needs the publish permission for this action.');
  error.code = PUBLISH_PERMISSION_REQUIRED;
  return error;
}

function sendPublishPermissionRequired(reply) {
  return reply.code(403).send({
    error: PUBLISH_PERMISSION_REQUIRED,
    message: createPublishPermissionError().message,
  });
}

/** Throws if an item that is live, or would become live, is written with drafts only. */
function assertDraftWrite(draftsOnly, ...statuses) {
  if (draftsOnly && statuses.some((status) => LIVE_STATUSES.has(status))) {
    throw createPublishPermissionError();
  }
}

module.exports = {
  DRAFT_WRITE,
  PUBLISH_PERMISSION_REQUIRED,
  assertDraftWrite,
  createPublishPermissionError,
  sendPublishPermissionRequired,
};
