// Runs against a small in-memory stand-in for the collections, and against a real
// MongoDB instead when MONGODB_TEST_URI points to a disposable local database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const common = require('@contexthub/common')
const limitCheckerService = require('../limitCheckerService')
const edgeCachePurgeService = require('../edgeCachePurgeService')
const queue = require('./queue')
const { reconcileNext } = require('./reconcile')

const { mongoose, Content, ContentMarkdown, ContentMarkdownWorker, Tenant, TenantSettings } = common
const models = { Content, ContentMarkdown, ContentMarkdownWorker, Tenant, TenantSettings }
const uri = process.env.MONGODB_TEST_URI
const newId = () => new mongoose.Types.ObjectId()
const HOUR = 3600_000

// ---- In-memory collections ---------------------------------------------------
const plain = (value) => (value instanceof mongoose.Types.ObjectId ? String(value) : value instanceof Date ? value.getTime() : value ?? null)
const read = (doc, path) => path.split('.').reduce((value, key) => value?.[key], doc)
function write(doc, path, value) {
  const keys = path.split('.')
  const last = keys.pop()
  const target = keys.reduce((value_, key) => (value_[key] ??= {}), doc)
  if (value === undefined) delete target[last]
  else target[last] = value
}
function test(value, rule) {
  const isRule = rule && typeof rule === 'object' && !(rule instanceof Date) && !(rule instanceof mongoose.Types.ObjectId)
  if (!isRule) return plain(value) === plain(rule)
  return Object.entries(rule).every(([operator, expected]) => {
    const left = plain(value)
    const right = Array.isArray(expected) ? expected.map(plain) : plain(expected)
    if (operator === '$in') return Array.isArray(value) ? value.some((item) => right.includes(plain(item))) : right.includes(left)
    if (operator === '$ne') return left !== right
    if (operator === '$exists') return (value !== undefined) === expected
    if (left === null) return false
    if (operator === '$lt') return left < right
    if (operator === '$lte') return left <= right
    if (operator === '$gt') return left > right
    throw new Error(`Unsupported operator ${operator}`)
  })
}
const matches = (doc, query = {}) => Object.entries(query).every(([key, rule]) => (
  key === '$or' ? rule.some((part) => matches(doc, part)) : test(read(doc, key), rule)
))
const comparable = (query) => Object.fromEntries(Object.entries(query).filter(([key, rule]) => (
  key !== '$or' && (typeof rule !== 'object' || rule instanceof mongoose.Types.ObjectId)
)))

function installFake() {
  const data = new Map(Object.values(models).map((model) => [model, []]))
  for (const model of Object.values(models)) {
    const rows = data.get(model)
    const sorted = (list, sort) => [...list].sort((a, b) => {
      for (const [key, direction] of Object.entries(sort || {})) {
        const left = plain(read(a, key)), right = plain(read(b, key))
        if (left !== right) return (left < right ? -1 : 1) * direction
      }
      return 0
    })
    const chain = (run, many) => {
      const state = {}
      const query = {
        sort: (value) => { state.sort = value; return query },
        limit: (value) => { state.limit = value; return query },
        select: () => query,
        lean: async () => {
          const list = sorted(run(), state.sort)
          return many ? structuredCloneRows(state.limit ? list.slice(0, state.limit) : list) : structuredCloneRows(list.slice(0, 1))[0] || null
        },
      }
      return query
    }
    const apply = (doc, update, inserting = false) => {
      for (const [path, value] of Object.entries(update.$set || {})) write(doc, path, value)
      for (const [path, value] of Object.entries(update.$inc || {})) write(doc, path, (read(doc, path) || 0) + value)
      for (const path of Object.keys(update.$unset || {})) write(doc, path, undefined)
      if (inserting) for (const [path, value] of Object.entries(update.$setOnInsert || {})) write(doc, path, value)
      const paths = ['$set', '$inc', '$unset'].flatMap((key) => Object.keys(update[key] || {}))
      if (new Set(paths).size !== paths.length) throw new Error('Conflicting update paths')
    }
    const updateOne = async (query, update, { upsert } = {}) => {
      const doc = rows.find((row) => matches(row, query))
      if (doc) { apply(doc, update); return { matchedCount: 1, upsertedCount: 0 } }
      if (!upsert) return { matchedCount: 0, upsertedCount: 0 }
      const created = { _id: newId(), ...comparable(query) }
      if (rows.some((row) => plain(row._id) === plain(created._id))) throw Object.assign(new Error('duplicate'), { code: 11000 })
      apply(created, update, true)
      rows.push(created)
      return { matchedCount: 0, upsertedCount: 1 }
    }
    vi.spyOn(model, 'find').mockImplementation((query) => chain(() => rows.filter((row) => matches(row, query)), true))
    vi.spyOn(model, 'findOne').mockImplementation((query) => chain(() => rows.filter((row) => matches(row, query)), false))
    vi.spyOn(model, 'findById').mockImplementation((id) => chain(() => rows.filter((row) => plain(row._id) === plain(id)), false))
    vi.spyOn(model, 'exists').mockImplementation(async (query) => rows.find((row) => matches(row, query)) || null)
    vi.spyOn(model, 'countDocuments').mockImplementation(async (query) => rows.filter((row) => matches(row, query)).length)
    vi.spyOn(model, 'aggregate').mockImplementation(async ([{ $match }]) => [{ total: rows.filter((row) => matches(row, $match)).reduce((sum, row) => sum + (row.bytes || 0), 0) }])
    vi.spyOn(model, 'updateOne').mockImplementation(updateOne)
    vi.spyOn(model, 'updateMany').mockImplementation(async (query, update) => rows.filter((row) => matches(row, query)).forEach((row) => apply(row, update)))
    vi.spyOn(model, 'bulkWrite').mockImplementation(async (operations) => { for (const { updateOne: item } of operations) await updateOne(item.filter, item.update, item) })
    vi.spyOn(model, 'deleteOne').mockImplementation(async (query) => {
      const index = rows.findIndex((row) => matches(row, query))
      if (index >= 0) rows.splice(index, 1)
      return { deletedCount: index >= 0 ? 1 : 0 }
    })
    vi.spyOn(model, 'findOneAndUpdate').mockImplementation((query, update, options = {}) => chain(() => {
      const doc = sorted(rows.filter((row) => matches(row, query)), options.sort)[0]
      if (doc) apply(doc, update)
      return doc ? [doc] : []
    }, false))
    vi.spyOn(model, 'create').mockImplementation(async (doc) => { rows.push({ _id: newId(), ...doc }) })
  }
}
const structuredCloneRows = (rows) => rows.map((row) => ({ ...row, contentMarkdown: row.contentMarkdown && { ...row.contentMarkdown } }))

// ---- Storage and set-up ---------------------------------------------------------
const originalDeps = { ...queue.deps }
let files, tenantId, onUpload, storageError
const put = vi.fn(async ({ key, body }) => {
  if (storageError) throw storageError
  files.set(key, { body, lastModified: new Date() })
  await onUpload?.()
})
const remove = vi.fn(async ({ keys }) => {
  if (storageError) throw storageError
  keys.forEach((key) => files.delete(key))
})

const addContent = async (extra = {}) => {
  const _id = newId()
  await Content.create({
    _id, tenantId, title: 'Yazı', slug: String(_id), status: 'published', publishedAt: new Date(Date.now() - HOUR), updatedAt: new Date(Date.now() - HOUR),
    lexical: { root: { type: 'root', children: [] } }, ...extra,
  })
  return _id
}
const row = (contentId) => ContentMarkdown.findOne({ tenantId, contentId }).lean()
const drain = async () => {
  for (let step = 0; step < 50; step += 1) {
    const removed = await queue.processRemovals()
    const scanned = await queue.scanNext()
    if (!await queue.processNext() && !removed && !scanned) return
  }
  throw new Error('Queue did not drain')
}

beforeAll(async () => {
  if (!uri) return
  const url = new URL(uri)
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.pathname.startsWith('/ctxhub_test_')) throw new Error('Disposable local DB required')
  url.pathname += '_markdown'
  await mongoose.connect(url.toString(), { serverSelectionTimeoutMS: 3000 })
  await ContentMarkdown.syncIndexes()
})
afterAll(async () => {
  if (uri && mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase()
  await mongoose.disconnect()
})
beforeEach(async () => {
  if (uri) await Promise.all(Object.values(models).map((model) => model.deleteMany({})))
  else installFake()
  vi.spyOn(limitCheckerService, 'clearStorageUsageCache').mockResolvedValue(true)
  vi.spyOn(edgeCachePurgeService, 'purgeTenantCache').mockResolvedValue({})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  files = new Map()
  onUpload = null
  storageError = null
  put.mockClear()
  remove.mockClear()
  queue.deps.storage = () => ({
    putTenantTextFile: put,
    deleteTenantFiles: remove,
    getPublicFileUrl: (key) => `https://media.example/${key}`,
    listTenantFiles: async function* list({ tenantSlug, folder }) {
      for (const [key, file] of files) if (key.startsWith(`${tenantSlug}/${folder}/`)) yield { key, lastModified: file.lastModified }
    },
  })
  queue.deps.buildDocument = async ({ content }) => {
    if (content.lexicalStale) throw Object.assign(new Error('stale'), { markdownCode: 'LEXICAL_STALE' })
    return { markdown: `# ${content.title}\n`, unknownTypes: [] }
  }
  tenantId = newId()
  await Tenant.create({ _id: tenantId, name: 'Örnek', slug: 'ornek', status: 'active' })
})
afterEach(() => {
  Object.assign(queue.deps, originalDeps)
  vi.restoreAllMocks()
  delete process.env.CONTENT_MARKDOWN_ORPHAN_DELETE
})

describe('content Markdown queue', () => {
  it('does nothing until the tenant turns it on', async () => {
    const id = await addContent()
    await queue.enqueueContent({ tenantId, contentId: id })
    expect(await queue.processNext()).toBeNull()
    expect(await row(id)).toBeNull()
    expect(await queue.requestMissing(tenantId)).toBe(false)
  })

  it('publishes only current public contents and one per step', async () => {
    const published = await addContent()
    const second = await addContent()
    const draft = await addContent({ status: 'draft' })
    const excluded = await addContent({ markdownExcluded: true })
    await queue.enable(tenantId)
    await queue.scanNext()
    expect(await queue.processNext()).toBe('written')
    expect(put).toHaveBeenCalledTimes(1)
    await drain()
    expect(files.size).toBe(2)
    expect((await row(published)).key).toMatch(/^ornek\/md\/[0-9a-f]{24}\.md$/)
    expect(await row(draft)).toBeNull()
    expect(await row(excluded)).toBeNull()
    expect([...(await queue.getUrls(tenantId, [published, second, draft])).keys()].sort()).toEqual([String(published), String(second)].sort())
    expect((await queue.getOverview(tenantId)).counts).toEqual({ published: 3, excluded: 1, ready: 2, failed: 0, waiting: 0 })
  })

  it('keeps the file name on update and skips the upload when nothing changed', async () => {
    const id = await addContent()
    await queue.enable(tenantId)
    await drain()
    const { key } = await row(id)
    await queue.enqueueContent({ tenantId, contentId: id })
    expect(await queue.processNext()).toBe('unchanged')
    expect(put).toHaveBeenCalledTimes(1)
    await Content.updateOne({ _id: id }, { $set: { title: 'Yeni', slug: 'yeni-adres' } })
    await queue.enqueueContent({ tenantId, contentId: id })
    expect(await queue.processNext()).toBe('written')
    expect([...files.keys()]).toEqual([key])
    expect(files.get(key).body).toBe('# Yeni\n')
  })

  it.each([
    ['unpublished', (id) => Content.updateOne({ _id: id }, { $set: { status: 'draft' } })],
    ['excluded', (id) => Content.updateOne({ _id: id }, { $set: { markdownExcluded: true } })],
    ['deleted', (id) => Content.deleteOne({ _id: id })],
  ])('removes the file and the row when a content is %s', async (_name, change) => {
    const id = await addContent()
    await queue.enable(tenantId)
    await drain()
    expect(files.size).toBe(1)
    await change(id)
    await queue.enqueueContent({ tenantId, contentId: id })
    expect(await queue.processNext()).toBe('removed')
    expect(files.size).toBe(0)
    expect(await row(id)).toBeNull()
  })

  it('holds back a content dated in the future', async () => {
    const publishedAt = new Date(Date.now() + HOUR)
    const id = await addContent({ publishedAt })
    await queue.enable(tenantId)
    await drain()
    expect(files.size).toBe(0)
    expect(await row(id)).toMatchObject({ status: 'pending', nextAttemptAt: publishedAt })
  })

  it('takes the old file down when the text can no longer be converted', async () => {
    const id = await addContent()
    await queue.enable(tenantId)
    await drain()
    await Content.updateOne({ _id: id }, { $set: { lexicalStale: true } })
    await queue.enqueueContent({ tenantId, contentId: id })
    expect(await queue.processNext()).toBe('failed')
    expect(files.size).toBe(0)
    expect((await queue.getOverview(tenantId)).attention).toEqual([{ contentId: String(id), title: 'Yazı', code: 'LEXICAL_STALE', blocks: [] }])
    expect(await queue.getContentStatus({ tenantId, contentId: id })).toMatchObject({ state: 'failed', url: null, code: 'LEXICAL_STALE' })
  })

  it('does not lose an edit that arrives during the upload', async () => {
    const id = await addContent()
    await queue.enable(tenantId)
    await queue.scanNext()
    onUpload = async () => {
      onUpload = null
      await Content.updateOne({ _id: id }, { $set: { title: 'Son hali' } })
      await queue.enqueueContent({ tenantId, contentId: id })
    }
    await queue.processNext()
    expect((await row(id)).status).toBe('pending')
    await drain()
    expect([...files.values()].map((file) => file.body)).toEqual(['# Son hali\n'])
  })

  it('leaves no file when the tenant turns it off during an upload', async () => {
    await addContent()
    await addContent()
    await queue.enable(tenantId)
    await queue.scanNext()
    onUpload = async () => {
      onUpload = null
      await queue.disable(tenantId)
      await queue.processRemovals()
      expect(files.size).toBe(1)
    }
    await queue.processNext()
    await drain()
    expect(files.size).toBe(0)
    expect(await ContentMarkdown.countDocuments({ tenantId })).toBe(0)
  })

  it('writes the files again when it is turned back on before the clean-up', async () => {
    const id = await addContent()
    await queue.enable(tenantId)
    await drain()
    await queue.disable(tenantId)
    expect((await queue.getUrls(tenantId, [id])).size).toBe(0)
    files.clear()
    await queue.enable(tenantId)
    await drain()
    expect(files.size).toBe(1)
  })

  it('keeps the row until storage confirms the deletion', async () => {
    const id = await addContent()
    await queue.enable(tenantId)
    await drain()
    await Content.deleteOne({ _id: id })
    await queue.enqueueContent({ tenantId, contentId: id })
    storageError = new Error('storage is down')
    expect(await queue.processNext()).toBe('retry')
    expect(await row(id)).toMatchObject({ attempts: 1, lockedUntil: null })
    storageError = null
    await ContentMarkdown.updateMany({ tenantId }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } })
    expect(await queue.processNext()).toBe('removed')
    expect(files.size).toBe(0)
  })

  it('remembers the file name of an upload that failed halfway', async () => {
    const id = await addContent()
    await queue.enable(tenantId)
    await queue.scanNext()
    storageError = new Error('timeout')
    await queue.processNext()
    expect((await row(id)).key).toMatch(/\.md$/)
  })

  it('lets edits pass a long bulk run', async () => {
    for (let index = 0; index < 3; index += 1) await addContent()
    await queue.enable(tenantId)
    await queue.scanNext()
    const edited = await addContent({ title: 'Acil' })
    await queue.enqueueContent({ tenantId, contentId: edited })
    await queue.processNext()
    expect([...files.values()][0].body).toBe('# Acil\n')
  })

  it('gives the turn to one process at a time', async () => {
    await addContent()
    await addContent()
    await queue.enable(tenantId)
    expect(await queue.tick()).toBe('worked')
    expect(await queue.tick()).toBe('waiting')
    expect(files.size).toBe(1)
  })
})

describe('daily Markdown check', () => {
  const orphan = 'ornek/md/aaaaaaaaaaaaaaaaaaaaaaaa.md'
  const old = new Date(Date.now() - 48 * HOUR)
  const check = async () => {
    await TenantSettings.updateOne({ tenantId }, { $unset: { 'contentMarkdown.reconciledAt': 1 } })
    return reconcileNext()
  }

  it('reports orphans first and deletes them only when allowed', async () => {
    await addContent()
    await queue.enable(tenantId)
    await drain()
    files.set(orphan, { lastModified: old })
    files.set('ornek/md/bbbbbbbbbbbbbbbbbbbbbbbb.md', { lastModified: new Date() })
    files.set('ornek/md/elle-yuklenen.jpg', { lastModified: old })
    files.set('ornek/2026/01/resim.jpg', { lastModified: old })
    expect(await check()).toMatchObject({ orphans: 1, deleted: 0 })
    expect(files.has(orphan)).toBe(true)
    process.env.CONTENT_MARKDOWN_ORPHAN_DELETE = 'true'
    expect(await check()).toMatchObject({ orphans: 1, deleted: 1 })
    expect(files.has(orphan)).toBe(false)
    expect(files.size).toBe(4)
  })

  it('refuses to delete an unexpected number of files', async () => {
    await queue.enable(tenantId)
    for (let index = 0; index < 21; index += 1) files.set(`ornek/md/${String(index).padStart(24, '0')}.md`, { lastModified: old })
    process.env.CONTENT_MARKDOWN_ORPHAN_DELETE = 'true'
    expect(await check()).toMatchObject({ orphans: 21, deleted: 0 })
    expect(files.size).toBe(21)
  })

  it('repairs changes that bypassed the services', async () => {
    const edited = await addContent()
    const hidden = await addContent()
    const lost = await addContent()
    await queue.enable(tenantId)
    await drain()
    await Content.updateOne({ _id: edited }, { $set: { title: 'Geri yüklendi', updatedAt: new Date() } })
    await Content.updateOne({ _id: hidden }, { $set: { status: 'draft' } })
    files.delete((await row(lost)).key)
    await ContentMarkdown.updateOne({ tenantId, contentId: lost }, { $set: { writtenAt: old } })
    const added = await addContent({ title: 'Yedekten' })
    expect(await check()).toMatchObject({ lost: 1, stale: 2 })
    await drain()
    expect(await row(hidden)).toBeNull()
    expect([...files.values()].map((file) => file.body).sort()).toEqual(['# Geri yüklendi\n', '# Yazı\n', '# Yedekten\n'].sort())
    expect((await row(added)).status).toBe('ready')
  })

  it('checks a tenant once a day', async () => {
    await queue.enable(tenantId)
    expect(await reconcileNext()).not.toBeNull()
    expect(await reconcileNext()).toBeNull()
  })

  it('removes every generated file of a purged tenant and nothing else', async () => {
    files.set(orphan, { lastModified: old })
    files.set('ornek/md/logo.png', { lastModified: old })
    expect(await queue.purgeTenantFiles({ slug: 'ornek' })).toEqual({ objectsDeleted: 1 })
    expect([...files.keys()]).toEqual(['ornek/md/logo.png'])
  })
})
