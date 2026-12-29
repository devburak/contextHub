// Keeps the public Markdown files of a tenant in step with its contents.
//
// Requests only mark rows; one slow worker does the work. It handles a single
// content per tick across all API processes, so "generate missing files" for a
// large site takes longer instead of taking CPU away from API requests.
const crypto = require('node:crypto')
const { mongoose, Content, ContentMarkdown, ContentMarkdownWorker, Tenant, TenantSettings } = require('@contexthub/common')
const { mediaTenantFields } = require('../mediaPresentation')
const edgeCachePurgeService = require('../edgeCachePurgeService')
const limitCheckerService = require('../limitCheckerService')
const tenantTextFiles = require('../tenantTextFiles')
const { buildDocument } = require('./document')

const FOLDER = 'md'
const PRIORITY = { bulk: 0, edit: 10, remove: 20 }
const LOCK_MS = 2 * 60 * 1000
const SCAN_PAGE = 200
const REMOVE_PAGE = 25
const DAY_MS = 24 * 60 * 60 * 1000
const DUE = ['pending', 'removing']

// Only names this module creates. Whatever else sits in the folder is not ours to delete.
function isOwnKey(key, tenantSlug) {
  return key.startsWith(`${tenantSlug}/${FOLDER}/`) && /^[0-9a-f]{24}\.md$/.test(key.slice(tenantSlug.length + FOLDER.length + 2))
}

// Loaded on use: the media service needs storage credentials at load time.
const storage = () => require('../mediaService')
const deps = { storage, buildDocument }

function intervalMs() {
  const value = Number.parseInt(process.env.CONTENT_MARKDOWN_INTERVAL_MS, 10)
  return Number.isFinite(value) && value >= 250 ? value : 2000
}

function unlocked(now) {
  return { $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] }
}

function requeue(priority, now = new Date()) {
  return {
    $set: { status: 'pending', priority, nextAttemptAt: now, attempts: 0, errorCode: '' },
    $inc: { revision: 1 },
  }
}

async function isEnabled(tenantId) {
  return Boolean(await TenantSettings.exists({ tenantId, 'contentMarkdown.enabled': true }))
}

// ---- Requests -------------------------------------------------------------

async function enqueueContent({ tenantId, contentId }) {
  if (!await isEnabled(tenantId)) return
  const published = await Content.exists({ _id: contentId, tenantId, status: 'published' })
  // Without a row there is no file, so only a published content may create one.
  await ContentMarkdown.updateOne({ tenantId, contentId }, requeue(PRIORITY.edit), { upsert: Boolean(published) })
}

// Refreshes existing files after a change to something the contents only point to.
async function enqueueMatching({ tenantId, match = null }) {
  if (!await isEnabled(tenantId)) return
  const query = { tenantId, status: { $ne: 'removing' } }
  if (match) {
    const contents = await Content.find({ ...match, tenantId }).select('_id').lean()
    if (!contents.length) return
    query.contentId = { $in: contents.map((content) => content._id) }
  }
  await ContentMarkdown.updateMany(query, requeue(PRIORITY.bulk))
}

// A failed request is repaired by the daily check, so it must not fail the edit.
function notify(promise) {
  promise.catch((error) => console.error('[contentMarkdown] Could not queue a change:', error.message))
}
const contentChanged = (tenantId, contentId) => notify(module.exports.enqueueContent({ tenantId, contentId }))
const relatedChanged = (tenantId, match) => notify(module.exports.enqueueMatching({ tenantId, match }))

async function requestMissing(tenantId) {
  const now = new Date()
  const result = await TenantSettings.updateOne(
    { tenantId, 'contentMarkdown.enabled': true },
    { $set: { 'contentMarkdown.scanRequestedAt': now }, $unset: { 'contentMarkdown.scanCursor': 1 } },
  )
  if (!result.matchedCount) return false
  await ContentMarkdown.updateMany({ tenantId, status: 'failed' }, requeue(PRIORITY.bulk, now))
  return true
}

async function enable(tenantId) {
  const now = new Date()
  await TenantSettings.updateOne({ tenantId }, {
    $set: { 'contentMarkdown.enabled': true, 'contentMarkdown.enabledAt': now },
    $unset: { 'contentMarkdown.disabledAt': 1 },
  }, { upsert: true })
  // Files that were waiting to be deleted may already be gone: write them again.
  const again = requeue(PRIORITY.bulk, now)
  await ContentMarkdown.updateMany({ tenantId, status: 'removing' }, { ...again, $set: { ...again.$set, hash: '' } })
  await requestMissing(tenantId)
}

async function disable(tenantId) {
  const now = new Date()
  await TenantSettings.updateOne({ tenantId }, {
    $set: { 'contentMarkdown.enabled': false, 'contentMarkdown.disabledAt': now },
    $unset: { 'contentMarkdown.scanRequestedAt': 1, 'contentMarkdown.scanCursor': 1 },
  })
  await ContentMarkdown.updateMany({ tenantId }, {
    $set: { status: 'removing', priority: PRIORITY.remove, nextAttemptAt: now, attempts: 0 },
    $inc: { revision: 1 },
  })
}

// ---- Worker ---------------------------------------------------------------

// API responses carry the file address, so cached ones are dropped once the
// tenant's queue is empty rather than after every single file.
async function refreshApiCache(tenantId) {
  await limitCheckerService.clearStorageUsageCache(tenantId)
  if (await ContentMarkdown.exists({ tenantId, status: { $in: DUE }, nextAttemptAt: { $lte: new Date() } })) return
  await edgeCachePurgeService.purgeTenantCache(tenantId)
}

function tenantSlugOf(key) {
  return key.slice(0, key.indexOf('/'))
}

async function removeFile(row) {
  if (row.key) await deps.storage().deleteTenantFiles({ tenantSlug: tenantSlugOf(row.key), keys: [row.key] })
}

const GONE = { hash: '', bytes: 0, writtenAt: null }
const UNLOCK = { lockedUntil: null, lockToken: null }

// Closes the row, unless it was requested again meanwhile: then only the facts
// about the file are saved and the row stays in the queue.
async function finish(row, set, { file = {} } = {}) {
  const mine = { _id: row._id, lockToken: row.lockToken }
  const closed = await ContentMarkdown.updateOne({ ...mine, revision: row.revision }, { $set: { ...file, ...set, attempts: 0, ...UNLOCK } })
  if (!closed.matchedCount) await ContentMarkdown.updateOne(mine, { $set: { ...file, ...UNLOCK } })
}

async function finishRemoved(row) {
  const mine = { _id: row._id, lockToken: row.lockToken }
  const removed = await ContentMarkdown.deleteOne({ ...mine, revision: row.revision })
  if (!removed.deletedCount) await ContentMarkdown.updateOne(mine, { $set: { ...GONE, ...UNLOCK } })
}

async function processRow(row) {
  const { tenantId, contentId } = row
  const [tenant, enabled, content] = await Promise.all([
    Tenant.findById(tenantId).select(mediaTenantFields).lean(),
    isEnabled(tenantId),
    Content.findOne({ _id: contentId, tenantId }).lean(),
  ])
  // A suspended or restorable tenant keeps its files, exactly like its images.
  if (tenant && tenant.status !== 'active') {
    await finish(row, { nextAttemptAt: new Date(Date.now() + DAY_MS) })
    return 'postponed'
  }

  if (!tenant || !enabled || !content || content.status !== 'published' || content.markdownExcluded) {
    await removeFile(row)
    await finishRemoved(row)
    return 'removed'
  }
  if (content.publishedAt && new Date(content.publishedAt) > new Date()) {
    await removeFile(row)
    await finish(row, { nextAttemptAt: new Date(content.publishedAt) }, { file: GONE })
    return 'removed'
  }

  let document
  try {
    document = await deps.buildDocument({ tenantId, content, tenant })
  } catch (error) {
    if (!error.markdownCode) throw error
    // The old file no longer matches the content, so it must not stay public.
    await removeFile(row)
    await finish(row, { status: 'failed', errorCode: error.markdownCode, unknownTypes: [], contentUpdatedAt: content.updatedAt || null }, { file: GONE })
    return 'failed'
  }

  // The name is saved before the upload, so an interrupted upload is never lost.
  let { key } = row
  if (!key) {
    key = `${tenant.slug}/${FOLDER}/${crypto.randomBytes(12).toString('hex')}.md`
    const saved = await ContentMarkdown.updateOne({ _id: row._id, lockToken: row.lockToken }, { $set: { key } })
    if (!saved.matchedCount) return 'lost'
  }
  const hash = crypto.createHash('sha256').update(document.markdown).digest('hex')
  const file = {}
  const unchanged = row.writtenAt && row.hash === hash
  if (!unchanged) {
    await deps.storage().putTenantTextFile({
      tenantSlug: tenant.slug, key, body: document.markdown,
      contentType: 'text/markdown; charset=utf-8', cacheControl: 'public, max-age=300',
    })
    Object.assign(file, { hash, bytes: Buffer.byteLength(document.markdown), writtenAt: new Date() })
  }
  await finish(row, {
    status: 'ready', errorCode: '', unknownTypes: document.unknownTypes, contentUpdatedAt: content.updatedAt || null,
  }, { file })
  return unchanged ? 'unchanged' : 'written'
}

async function retryLater(row, error) {
  const attempts = (row.attempts || 0) + 1
  const delay = Math.min(60_000 * 2 ** Math.min(attempts - 1, 9), 6 * 60 * 60 * 1000)
  console.error('[contentMarkdown] Work failed, will retry', { contentId: String(row.contentId), attempts, error: error.message })
  await ContentMarkdown.updateOne({ _id: row._id, lockToken: row.lockToken }, {
    $set: { attempts, errorCode: 'TEMPORARY', nextAttemptAt: new Date(Date.now() + delay), ...UNLOCK },
  })
}

async function claim(status, now = new Date()) {
  return ContentMarkdown.findOneAndUpdate(
    { status, nextAttemptAt: { $lte: now }, ...unlocked(now) },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS), lockToken: crypto.randomUUID() } },
    { sort: { priority: -1, nextAttemptAt: 1 }, new: true },
  ).lean()
}

async function processNext() {
  const row = await claim('pending')
  if (!row) return null
  try {
    const result = await processRow(row)
    if (['written', 'removed', 'failed'].includes(result)) await refreshApiCache(row.tenantId)
    return result
  } catch (error) {
    await retryLater(row, error)
    return 'retry'
  }
}

// Deleting is cheap, and files a tenant withdrew should not wait in the slow lane.
async function processRemovals() {
  const tenants = new Map()
  let count = 0
  while (count < REMOVE_PAGE) {
    const row = await claim('removing')
    if (!row) break
    count += 1
    try {
      await removeFile(row)
      await finishRemoved(row)
      tenants.set(String(row.tenantId), row.tenantId)
    } catch (error) {
      await retryLater(row, error)
    }
  }
  for (const tenantId of tenants.values()) await refreshApiCache(tenantId)
  return count
}

// Adds published contents that have no row yet, one page per tick.
async function scanNext() {
  const settings = await TenantSettings.findOne({ 'contentMarkdown.enabled': true, 'contentMarkdown.scanRequestedAt': { $ne: null } })
    .sort({ 'contentMarkdown.scanRequestedAt': 1 }).select('tenantId contentMarkdown').lean()
  if (!settings) return false
  const { tenantId, contentMarkdown: { scanCursor, scanRequestedAt } } = settings
  const contents = await Content.find({
    tenantId, status: 'published', markdownExcluded: { $ne: true }, ...(scanCursor ? { _id: { $gt: scanCursor } } : {}),
  }).sort({ _id: 1 }).limit(SCAN_PAGE).select('_id').lean()
  if (contents.length) {
    const now = new Date()
    await ContentMarkdown.bulkWrite(contents.map(({ _id }) => ({
      updateOne: {
        filter: { tenantId, contentId: _id },
        update: { $setOnInsert: {
          status: 'pending', priority: PRIORITY.bulk, nextAttemptAt: now, attempts: 0, revision: 1,
          lockedUntil: null, lockToken: null, ...GONE, errorCode: '', unknownTypes: [],
        } },
        upsert: true,
      },
    })), { ordered: false })
  }
  const more = contents.length === SCAN_PAGE
  await TenantSettings.updateOne(
    { tenantId, 'contentMarkdown.scanRequestedAt': scanRequestedAt },
    more
      ? { $set: { 'contentMarkdown.scanCursor': contents[contents.length - 1]._id } }
      : { $unset: { 'contentMarkdown.scanRequestedAt': 1, 'contentMarkdown.scanCursor': 1 } },
  )
  return true
}

async function tick() {
  const now = new Date()
  try {
    await ContentMarkdownWorker.updateOne(
      { _id: 'main', nextRunAt: { $lte: now } },
      { $set: { nextRunAt: new Date(now.getTime() + intervalMs() * 0.9) } },
      { upsert: true },
    ).then((result) => {
      if (!result.matchedCount && !result.upsertedCount) throw Object.assign(new Error('busy'), { code: 11000 })
    })
  } catch (error) {
    // The row exists but is not due: another process has this turn.
    if (error.code === 11000) return 'waiting'
    throw error
  }
  await processRemovals()
  await tenantTextFiles.syncNext()
  await scanNext()
  if (await processNext()) return 'worked'
  return (await require('./reconcile').reconcileNext()) ? 'checked' : 'idle'
}

let timer = null
let running = false

function start() {
  if (timer || ['0', 'false', 'off'].includes(String(process.env.CONTENT_MARKDOWN_WORKER_ENABLED || '').toLowerCase())) return
  timer = setInterval(() => {
    if (running) return
    running = true
    tick()
      .catch((error) => console.error('[contentMarkdown] Worker failed:', error.message))
      .finally(() => { running = false })
  }, intervalMs())
  timer.unref()
}

function stop() {
  clearInterval(timer)
  timer = null
}

// ---- Reading --------------------------------------------------------------

async function getUrls(tenantId, contentIds) {
  const rows = await ContentMarkdown.find({
    tenantId, contentId: { $in: contentIds }, status: { $in: ['ready', 'pending'] }, writtenAt: { $ne: null },
  }).select('contentId key').lean()
  return new Map(rows.map((row) => [String(row.contentId), deps.storage().getPublicFileUrl(row.key)]))
}

async function getStorageBytes(tenantId) {
  const [row] = await ContentMarkdown.aggregate([
    { $match: { tenantId: new mongoose.Types.ObjectId(String(tenantId)) } },
    { $group: { _id: null, total: { $sum: '$bytes' } } },
  ])
  return (row?.total || 0) + await tenantTextFiles.getStorageBytes(tenantId)
}

async function getOverview(tenantId) {
  const published = { tenantId, status: 'published' }
  const [settings, publishedCount, excluded, ready, failed, bytes, last, attention] = await Promise.all([
    TenantSettings.findOne({ tenantId }).select('contentMarkdown').lean(),
    Content.countDocuments(published),
    Content.countDocuments({ ...published, markdownExcluded: true }),
    ContentMarkdown.countDocuments({ tenantId, status: 'ready' }),
    ContentMarkdown.countDocuments({ tenantId, status: 'failed' }),
    getStorageBytes(tenantId),
    ContentMarkdown.findOne({ tenantId, writtenAt: { $ne: null } }).sort({ writtenAt: -1 }).select('writtenAt').lean(),
    ContentMarkdown.find({ tenantId, $or: [{ status: 'failed' }, { status: 'ready', 'unknownTypes.0': { $exists: true } }] })
      .sort({ status: 1, updatedAt: -1 }).limit(50).select('contentId status errorCode unknownTypes').lean(),
  ])
  const titles = new Map((attention.length
    ? await Content.find({ tenantId, _id: { $in: attention.map((row) => row.contentId) } }).select('title').lean()
    : []).map((content) => [String(content._id), content.title]))
  const enabled = Boolean(settings?.contentMarkdown?.enabled)
  return {
    enabled,
    counts: {
      published: publishedCount,
      excluded,
      ready,
      failed,
      waiting: enabled ? Math.max(0, publishedCount - excluded - ready - failed) : 0,
    },
    bytes,
    lastWrittenAt: last?.writtenAt || null,
    attention: attention.filter((row) => titles.has(String(row.contentId))).map((row) => ({
      contentId: String(row.contentId),
      title: titles.get(String(row.contentId)),
      code: row.status === 'failed' ? row.errorCode : 'UNKNOWN_BLOCK',
      blocks: row.unknownTypes || [],
    })),
  }
}

async function getContentStatus({ tenantId, contentId }) {
  const [enabled, content, row] = await Promise.all([
    isEnabled(tenantId),
    Content.findOne({ _id: contentId, tenantId }).select('status publishedAt markdownExcluded').lean(),
    ContentMarkdown.findOne({ tenantId, contentId }).lean(),
  ])
  if (!content) return null
  let state = 'pending'
  if (!enabled) state = 'disabled'
  else if (content.markdownExcluded) state = 'excluded'
  else if (content.status !== 'published' || (content.publishedAt && new Date(content.publishedAt) > new Date())) state = 'unpublished'
  else if (row?.status === 'ready' || row?.status === 'failed') state = row.status
  const visible = enabled && ['pending', 'ready'].includes(state) && row?.writtenAt
  return {
    state,
    url: visible ? deps.storage().getPublicFileUrl(row.key) : null,
    writtenAt: visible ? row.writtenAt : null,
    code: state === 'failed' || state === 'pending' ? row?.errorCode || '' : '',
    blocks: state === 'ready' ? row.unknownTypes || [] : [],
  }
}

// Lists the folder instead of trusting the rows: after a purge nothing else
// would ever find a forgotten file.
async function purgeTenantFiles(tenant) {
  const keys = []
  for await (const file of deps.storage().listTenantFiles({ tenantSlug: tenant.slug, folder: FOLDER })) {
    if (isOwnKey(file.key, tenant.slug)) keys.push(file.key)
  }
  if (keys.length) await deps.storage().deleteTenantFiles({ tenantSlug: tenant.slug, keys })
  return { objectsDeleted: keys.length }
}

module.exports = {
  FOLDER,
  PRIORITY,
  GONE,
  isOwnKey,
  deps,
  enable,
  disable,
  requestMissing,
  enqueueContent,
  enqueueMatching,
  contentChanged,
  relatedChanged,
  isEnabled,
  processNext,
  processRemovals,
  scanNext,
  tick,
  start,
  stop,
  getUrls,
  getStorageBytes,
  getOverview,
  getContentStatus,
  purgeTenantFiles,
  requeue,
}
