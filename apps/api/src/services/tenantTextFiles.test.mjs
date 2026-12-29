import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { installFakeModels } from '../testing/fakeModels.mjs'

const require = createRequire(import.meta.url)
const { mongoose, Tenant, TenantTextFile } = require('@contexthub/common')
const limitCheckerService = require('./limitCheckerService')
const edgeCachePurgeService = require('./edgeCachePurgeService')
const textFiles = require('./tenantTextFiles')

const originalDeps = { ...textFiles.deps }
const tenantId = new mongoose.Types.ObjectId()
const name = 'llms.txt'
const KEY = 'ornek/text/llms.txt'
let files, broken, onUpload

const save = (content, extra) => textFiles.save({ tenantId, name, content, source: 'api', ...extra })
const publish = (published = true) => textFiles.setPublished({ tenantId, name, published })
const code = (promise) => promise.then(() => 'saved', (error) => error.textFileCode)
const later = (minutes) => new Date(Date.now() + minutes * 60_000)

beforeEach(async () => {
  installFakeModels({ Tenant, TenantTextFile })
  vi.spyOn(limitCheckerService, 'clearStorageUsageCache').mockResolvedValue(true)
  vi.spyOn(edgeCachePurgeService, 'purgeTenantCache').mockResolvedValue({})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  files = new Map()
  broken = false
  onUpload = null
  textFiles.deps.storage = () => ({
    putTenantTextFile: async ({ key, body, contentType }) => {
      if (broken) throw new Error('storage down')
      await onUpload?.(body)
      files.set(key, body)
      expect(contentType).toBe('text/plain; charset=utf-8')
    },
    deleteTenantFiles: async ({ keys }) => {
      if (broken) throw new Error('storage down')
      keys.forEach((key) => files.delete(key))
    },
    getPublicFileUrl: (key) => `https://media.example/${key}`,
  })
  await Tenant.create({ _id: tenantId, slug: 'ornek', status: 'active' })
})
afterEach(() => { Object.assign(textFiles.deps, originalDeps); vi.restoreAllMocks() })

describe('tenant text files', () => {
  it('keeps a text private until it is published, then follows it at one address', async () => {
    expect(await save('\uFEFF# Site\r\n')).toMatchObject({ content: '# Site\n', version: 1, source: 'api', published: false, url: null, syncing: false })
    expect(files.size).toBe(0)
    expect(await publish()).toMatchObject({ published: true, url: `https://media.example/${KEY}`, version: 1 })
    expect(files.get(KEY)).toBe('# Site\n')
    await save('# Yeni')
    expect(files.get(KEY)).toBe('# Yeni')
    expect(await publish(false)).toMatchObject({ published: false, url: null, content: '# Yeni' })
    expect(files.size).toBe(0)
  })

  it('removes the public copy when the text is emptied', async () => {
    await publish()
    expect(files.size).toBe(0)
    await save('x')
    expect(files.size).toBe(1)
    expect(await save('')).toMatchObject({ url: null, published: true })
    expect(files.size).toBe(0)
  })

  it('never overwrites a newer or hand-edited text silently', async () => {
    await save('v1')
    expect(await code(save('panel', { source: 'panel' }))).toBe('VERSION_REQUIRED')
    expect(await code(save('panel', { source: 'panel', version: 0 }))).toBe('VERSION_CONFLICT')
    await save('panel', { source: 'panel', version: 1 })
    expect(await code(save('build'))).toBe('EDITED_IN_PANEL')
    expect(await code(save('build', { version: 1 }))).toBe('VERSION_CONFLICT')
    expect((await textFiles.get({ tenantId, name })).content).toBe('panel')
    expect(await save('build', { version: 2 })).toMatchObject({ content: 'build', version: 3 })
    expect(await save('next build')).toMatchObject({ version: 4 })
  })

  it('treats the same text as no edit and limits the size', async () => {
    await save('a')
    expect(await save('a')).toMatchObject({ version: 1 })
    expect(await code(save('ş'.repeat(600_000)))).toBe('TOO_LARGE')
  })

  it('lets only one of two writers with the same version win', async () => {
    await save('a')
    const results = await Promise.all([code(save('b', { version: 1 })), code(save('c', { version: 1 }))])
    expect(results.sort()).toEqual(['VERSION_CONFLICT', 'saved'])
  })

  it('keeps the text when storage fails and publishes it later', async () => {
    await publish()
    broken = true
    expect(await save('a')).toMatchObject({ content: 'a', syncing: true })
    expect(await textFiles.syncNext()).toBe(false)
    broken = false
    expect(await textFiles.syncNext(later(5))).toBe(true)
    expect(files.get(KEY)).toBe('a')
    expect((await textFiles.get({ tenantId, name })).syncing).toBe(false)
    broken = true
    await publish(false)
    expect(files.size).toBe(1)
    broken = false
    await textFiles.syncNext(later(5))
    expect(files.size).toBe(0)
  })

  it('ends with the newest state when a change overtakes an upload', async () => {
    await publish()
    onUpload = async (body) => {
      if (body !== 'old') return
      onUpload = null
      await save('new')
    }
    await save('old')
    expect(files.get(KEY)).toBe('new')
    onUpload = async () => { onUpload = null; await publish(false) }
    await save('late')
    expect(files.size).toBe(0)
  })

  it('leaves the files of a suspended tenant alone and clears them on purge', async () => {
    await publish()
    await save('a')
    await Tenant.updateOne({ _id: tenantId }, { $set: { status: 'suspended' } })
    await publish(false)
    expect(files.size).toBe(1)
    await textFiles.purgeTenantFiles({ slug: 'ornek' })
    expect(files.size).toBe(0)
  })

  it('counts only published texts as storage and lists without contents', async () => {
    await save('abc')
    expect(await textFiles.getStorageBytes(tenantId)).toBe(0)
    await publish()
    expect(await textFiles.getStorageBytes(tenantId)).toBe(3)
    const list = await textFiles.list(tenantId)
    expect(list.map((file) => [file.name, file.bytes, 'content' in file])).toEqual([['llms.txt', 3, false], ['llms-full.txt', 0, false]])
  })
})
