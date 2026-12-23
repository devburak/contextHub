// llms.txt and llms-full.txt of a tenant. ContextHub never writes these texts
// itself: the front end sends them or a person edits them in the panel.
const { mongoose, Tenant, TenantTextFile } = require('@contexthub/common')
const edgeCachePurgeService = require('./edgeCachePurgeService')
const limitCheckerService = require('./limitCheckerService')

const NAMES = ['llms.txt', 'llms-full.txt']
const FOLDER = 'text'
const MAX_BYTES = 1024 * 1024
const HOUR = 60 * 60 * 1000

// Loaded on use: the media service needs storage credentials at load time.
const deps = { storage: () => require('./mediaService') }

function textFileError(code, extra = {}) {
  return Object.assign(new Error(code), { textFileCode: code, ...extra })
}

// The name is fixed per tenant, so front ends can rely on it and no file is ever orphaned.
const keyOf = (tenantSlug, name) => `${tenantSlug}/${FOLDER}/${name}`
const isLive = (row) => Boolean(row.published && row.content)

function format(row, name) {
  const live = Boolean(row && isLive(row) && row.key)
  return {
    name,
    content: row?.content || '',
    bytes: row?.bytes || 0,
    version: row?.version || 0,
    source: row?.version ? row.source : null,
    updatedAt: row?.contentUpdatedAt || null,
    published: Boolean(row?.published),
    url: live ? deps.storage().getPublicFileUrl(row.key) : null,
    // The public copy does not match yet; the worker keeps trying.
    syncing: Boolean(row?.syncPending),
  }
}

async function get({ tenantId, name }) {
  return format(await TenantTextFile.findOne({ tenantId, name }).lean(), name)
}

async function list(tenantId) {
  const rows = await TenantTextFile.find({ tenantId }).lean()
  return NAMES.map((name) => {
    const file = format(rows.find((row) => row.name === name), name)
    delete file.content
    return file
  })
}

async function save({ tenantId, name, content, version, source, userId = null }) {
  const text = String(content).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replaceAll('\0', '')
  const bytes = Buffer.byteLength(text)
  if (bytes > MAX_BYTES) throw textFileError('TOO_LARGE', { limit: MAX_BYTES })

  const row = await TenantTextFile.findOne({ tenantId, name }).lean()
  const current = row?.version || 0
  // Sending the same text again (a retry, a rebuild of the site) is not an edit.
  if ((row?.content || '') === text) return format(row, name)
  if (version === undefined) {
    if (source === 'panel') throw textFileError('VERSION_REQUIRED', { version: current })
    if (current && row.source === 'panel') throw textFileError('EDITED_IN_PANEL', { version: current })
  } else if (version !== current) throw textFileError('VERSION_CONFLICT', { version: current })

  const now = new Date()
  const set = {
    content: text, bytes, source, contentUpdatedAt: now, updatedBy: userId,
    syncPending: true, nextSyncAt: now, syncAttempts: 0,
  }
  let saved
  if (row) {
    saved = await TenantTextFile.findOneAndUpdate(
      { _id: row._id, version: current },
      { $set: set, $inc: { version: 1, revision: 1 } }, { new: true },
    ).lean()
  } else {
    saved = await TenantTextFile.create({ tenantId, name, ...set, version: 1, revision: 1 }).catch((error) => {
      if (error.code !== 11000) throw error
      return null
    })
  }
  if (!saved) throw textFileError('VERSION_CONFLICT', { version: (await get({ tenantId, name })).version })
  return afterChange({ tenantId, name })
}

async function setPublished({ tenantId, name, published }) {
  const now = new Date()
  const change = {
    $set: { published, syncPending: true, nextSyncAt: now, syncAttempts: 0 },
    $inc: { revision: 1 },
    $setOnInsert: { version: 0, content: '', bytes: 0, key: '' },
  }
  const row = await TenantTextFile.findOne({ tenantId, name }).lean()
  if (Boolean(row?.published) !== published) {
    await TenantTextFile.updateOne({ tenantId, name }, change, { upsert: true })
  }
  return afterChange({ tenantId, name })
}

async function afterChange(target) {
  await sync(target)
  await Promise.all([
    edgeCachePurgeService.purgeTenantCache(target.tenantId),
    limitCheckerService.clearStorageUsageCache(target.tenantId),
  ]).catch((error) => console.error('[tenantTextFiles] Caches could not be cleared:', error.message))
  return get(target)
}

// Brings the public copy in line with the text. A failure is not the writer's
// problem: the text is saved, and the worker tries again.
async function sync({ tenantId, name }) {
  let overtaken = false
  for (let round = 0; round < 5; round += 1) {
    const row = await TenantTextFile.findOne({ tenantId, name }).lean()
    if (!row || (!row.syncPending && !overtaken)) return
    const mine = { _id: row._id, revision: row.revision }
    try {
      const tenant = await Tenant.findById(tenantId).select('slug status').lean()
      // A suspended or restorable tenant keeps its files, exactly like its images.
      if (tenant?.status !== 'active') {
        await TenantTextFile.updateOne(mine, { $set: { nextSyncAt: new Date(Date.now() + 24 * HOUR) } })
        return
      }
      const live = isLive(row)
      const key = row.key || keyOf(tenant.slug, name)
      const tenantSlug = key.slice(0, key.indexOf('/'))
      if (live) {
        // Saved before the upload, so an interrupted upload can still be removed.
        if (!row.key) await TenantTextFile.updateOne({ _id: row._id }, { $set: { key } })
        await deps.storage().putTenantTextFile({
          tenantSlug, key, body: row.content, contentType: 'text/plain; charset=utf-8', cacheControl: 'public, max-age=300',
        })
      } else if (row.key || overtaken) {
        await deps.storage().deleteTenantFiles({ tenantSlug, keys: [key] })
      }
      const closed = await TenantTextFile.updateOne(mine, {
        $set: { syncPending: false, nextSyncAt: null, syncAttempts: 0, key: live ? key : '' },
      })
      if (closed.matchedCount) return
      // Changed while this copy was on its way. Even if the newer change is done
      // already, this copy may have landed last, so write once more.
      overtaken = true
    } catch (error) {
      const attempts = (row.syncAttempts || 0) + 1
      console.error('[tenantTextFiles] Public copy failed, will retry', { tenantId: String(tenantId), name, attempts, error: error.message })
      await TenantTextFile.updateOne({ _id: row._id }, {
        $set: { syncPending: true, syncAttempts: attempts, nextSyncAt: new Date(Date.now() + Math.min(60_000 * 2 ** Math.min(attempts - 1, 9), 6 * HOUR)) },
      })
      return
    }
  }
  await TenantTextFile.updateOne({ tenantId, name }, { $set: { syncPending: true, nextSyncAt: new Date() } })
}

async function syncNext(now = new Date()) {
  const row = await TenantTextFile.findOneAndUpdate(
    { syncPending: true, nextSyncAt: { $lte: now } },
    { $set: { nextSyncAt: new Date(now.getTime() + 2 * 60_000) } },
    { sort: { nextSyncAt: 1 } },
  ).lean()
  if (!row) return false
  await sync({ tenantId: row.tenantId, name: row.name })
  return true
}

async function getStorageBytes(tenantId) {
  const [row] = await TenantTextFile.aggregate([
    { $match: { tenantId: new mongoose.Types.ObjectId(String(tenantId)), published: true } },
    { $group: { _id: null, total: { $sum: '$bytes' } } },
  ])
  return row?.total || 0
}

async function purgeTenantFiles(tenant) {
  const keys = NAMES.map((name) => keyOf(tenant.slug, name))
  await deps.storage().deleteTenantFiles({ tenantSlug: tenant.slug, keys })
}

module.exports = { NAMES, MAX_BYTES, deps, get, list, save, setPublished, sync, syncNext, getStorageBytes, purgeTenantFiles }
