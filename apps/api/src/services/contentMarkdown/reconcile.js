// Once a day per tenant: compares the contents, the rows and the storage folder.
// Edits normally keep them in step; this catches what bypasses the services,
// such as restored backups or a process that stopped halfway.
const { Content, ContentMarkdown, Tenant, TenantSettings } = require('@contexthub/common')
const queue = require('./queue')

const DAY_MS = 24 * 60 * 60 * 1000
const PAGE = 500

function deletesOrphans() {
  return ['1', 'true', 'yes', 'on'].includes(String(process.env.CONTENT_MARKDOWN_ORPHAN_DELETE || '').toLowerCase())
}

async function requeueRows(ids, extra = {}) {
  const update = queue.requeue(queue.PRIORITY.bulk)
  for (let index = 0; index < ids.length; index += PAGE) {
    await ContentMarkdown.updateMany(
      { _id: { $in: ids.slice(index, index + PAGE) }, status: { $ne: 'removing' } },
      { ...update, $set: { ...update.$set, ...extra } },
    )
  }
}

async function reconcileTenant(tenantId, { now = new Date(), enabled }) {
  const tenant = await Tenant.findById(tenantId).select('slug status').lean()
  if (!tenant || tenant.status !== 'active') return { skipped: true }

  const rows = await ContentMarkdown.find({ tenantId }).select('contentId key status writtenAt contentUpdatedAt').lean()
  const byContent = new Map(rows.map((row) => [String(row.contentId), row]))
  const stale = []
  let missing = false

  const contents = await Content.find({ tenantId, status: 'published' }).select('_id updatedAt markdownExcluded').lean()
  const published = new Set()
  for (const content of contents) {
    if (content.markdownExcluded) continue
    published.add(String(content._id))
    const row = byContent.get(String(content._id))
    if (!row) missing = true
    else if (row.status !== 'pending' && content.updatedAt && (!row.contentUpdatedAt || row.contentUpdatedAt < content.updatedAt)) stale.push(row._id)
  }
  for (const row of rows) {
    if (row.status !== 'pending' && !published.has(String(row.contentId))) stale.push(row._id)
  }
  if (enabled) {
    if (missing) {
      await TenantSettings.updateOne(
        { tenantId, 'contentMarkdown.enabled': true, 'contentMarkdown.scanRequestedAt': null },
        { $set: { 'contentMarkdown.scanRequestedAt': now } },
      )
    }
    await requeueRows(stale)
  } else if (rows.length) {
    await ContentMarkdown.updateMany({ tenantId, status: { $ne: 'removing' } }, {
      $set: { status: 'removing', priority: queue.PRIORITY.remove, nextAttemptAt: now }, $inc: { revision: 1 },
    })
  }

  // The rows were read before the listing, so a file written in between looks
  // unknown here. It is also new, and new files are never treated as orphans.
  const known = new Set(rows.map((row) => row.key).filter(Boolean))
  const stored = new Set()
  const orphans = []
  for await (const file of queue.deps.storage().listTenantFiles({ tenantSlug: tenant.slug, folder: queue.FOLDER })) {
    if (!queue.isOwnKey(file.key, tenant.slug)) continue
    stored.add(file.key)
    const age = file.lastModified ? now - new Date(file.lastModified) : 0
    if (!known.has(file.key) && age > DAY_MS) orphans.push(file.key)
  }
  const lost = rows.filter((row) => row.status === 'ready' && row.key && !stored.has(row.key)
    && row.writtenAt && now - new Date(row.writtenAt) > 60 * 60 * 1000)
  if (enabled && lost.length) await requeueRows(lost.map((row) => row._id), queue.GONE)

  const result = { files: stored.size, orphans: orphans.length, deleted: 0, lost: lost.length, stale: stale.length }
  if (orphans.length) {
    const tooMany = orphans.length > Math.max(20, stored.size * 0.2)
    if (deletesOrphans() && !tooMany) {
      const claimed = new Set((await ContentMarkdown.find({ tenantId, key: { $in: orphans } }).select('key').lean()).map((row) => row.key))
      const keys = orphans.filter((key) => !claimed.has(key))
      if (keys.length) await queue.deps.storage().deleteTenantFiles({ tenantSlug: tenant.slug, keys })
      result.deleted = keys.length
    }
    console.warn('[contentMarkdown] Orphan files found', {
      tenantId: String(tenantId), ...result, action: result.deleted ? 'deleted' : tooMany ? 'too many, not deleted' : 'reported only',
    })
  }
  return result
}

async function reconcileNext(now = new Date()) {
  const due = {
    'contentMarkdown.enabledAt': { $ne: null },
    $or: [{ 'contentMarkdown.reconciledAt': null }, { 'contentMarkdown.reconciledAt': { $lt: new Date(now - DAY_MS) } }],
  }
  // Marked first, so two processes never check the same tenant at once.
  const settings = await TenantSettings.findOneAndUpdate(due, { $set: { 'contentMarkdown.reconciledAt': now } }, { new: true })
    .select('tenantId contentMarkdown').lean()
  if (!settings) return null
  try {
    return await reconcileTenant(settings.tenantId, { now, enabled: Boolean(settings.contentMarkdown.enabled) })
  } catch (error) {
    await TenantSettings.updateOne({ tenantId: settings.tenantId }, {
      $set: { 'contentMarkdown.reconciledAt': new Date(now - DAY_MS + 60 * 60 * 1000) },
    })
    throw error
  }
}

module.exports = { reconcileNext, reconcileTenant }
