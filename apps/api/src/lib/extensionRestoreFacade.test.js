import { describe, expect, it, vi } from 'vitest'
import mongoose from 'mongoose'

import { createExtensionRestoreFacade } from './extensionRestoreFacade'

const TENANT_ID = '6a1702eddffc9f11747a4205'
const DOCUMENT_ID = '6a1702eddffc9f11747a4210'

describe('extension restore facade', () => {
  it('writes only an allow-listed tenant document without user references', async () => {
    const collection = {
      findOne: vi.fn().mockResolvedValue(null),
      replaceOne: vi.fn().mockResolvedValue({ upsertedCount: 1 }),
      deleteOne: vi.fn(),
      countDocuments: vi.fn().mockResolvedValue(0)
    }
    const facade = createExtensionRestoreFacade({
      connection: { db: { collection: vi.fn(() => collection) } },
      tenantModel: tenantModel(),
      media: () => mediaFacade()
    })
    const document = mongoose.mongo.BSON.EJSON.serialize({
      _id: new mongoose.Types.ObjectId(DOCUMENT_ID),
      tenantId: new mongoose.Types.ObjectId(TENANT_ID),
      title: 'Restored'
    }, { relaxed: false })

    await expect(facade.upsert({
      collection: 'contents',
      id: DOCUMENT_ID,
      tenantId: TENANT_ID,
      document
    })).resolves.toEqual({ upserted: 1 })
    expect(collection.replaceOne).toHaveBeenCalledWith(
      { _id: new mongoose.Types.ObjectId(DOCUMENT_ID) },
      expect.objectContaining({ title: 'Restored' }),
      { upsert: true }
    )
  })

  it('inserts only missing records atomically without replacing existing data', async () => {
    const collection = { findOne: vi.fn().mockResolvedValue({ tenantId: new mongoose.Types.ObjectId(TENANT_ID) }), updateOne: vi.fn().mockResolvedValue({ upsertedCount: 0 }), replaceOne: vi.fn() }
    const facade = createExtensionRestoreFacade({ connection: { db: { collection: () => collection } } })
    const document = mongoose.mongo.BSON.EJSON.serialize({ _id: new mongoose.Types.ObjectId(DOCUMENT_ID), tenantId: new mongoose.Types.ObjectId(TENANT_ID), title: 'Backup title' }, { relaxed: false })
    await expect(facade.checkIdentity({ collection: 'contents', id: DOCUMENT_ID, tenantId: TENANT_ID })).resolves.toEqual({ exists: true, conflict: false })
    await expect(facade.upsert({ collection: 'contents', id: DOCUMENT_ID, tenantId: TENANT_ID, document, onlyMissing: true })).resolves.toEqual({ upserted: 0, skipped: 1 })
    expect(collection.replaceOne).not.toHaveBeenCalled()
    expect(collection.updateOne).toHaveBeenCalledWith({ _id: new mongoose.Types.ObjectId(DOCUMENT_ID), tenantId: new mongoose.Types.ObjectId(TENANT_ID) }, { $setOnInsert: expect.objectContaining({ title: 'Backup title' }) }, { upsert: true })
  })

  it('preserves form answers and status while rejecting identity metadata', async () => {
    const collection = { findOne: vi.fn().mockResolvedValue(null), replaceOne: vi.fn().mockResolvedValue({}) }
    const facade = createExtensionRestoreFacade({ connection: { db: { collection: () => collection } } })
    const document = mongoose.mongo.BSON.EJSON.serialize({ _id: new mongoose.Types.ObjectId(DOCUMENT_ID), tenantId: new mongoose.Types.ObjectId(TENANT_ID), status: 'processed', data: { userName: 'Answer' } }, { relaxed: false })
    await facade.upsert({ collection: 'formresponses', id: DOCUMENT_ID, tenantId: TENANT_ID, document })
    expect(collection.replaceOne).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'processed', data: { userName: 'Answer' } }), { upsert: true })
    await expect(facade.upsert({ collection: 'formresponses', id: DOCUMENT_ID, tenantId: TENANT_ID, document: { ...document, createdBy: DOCUMENT_ID } })).rejects.toMatchObject({ code: 'EXTENSION_RESTORE_USER_REFERENCE_FORBIDDEN' })
  })

  it('restores a tenant text by name and queues its public copy', async () => {
    const existingId = new mongoose.Types.ObjectId()
    const tenantId = new mongoose.Types.ObjectId(TENANT_ID)
    const document = mongoose.mongo.BSON.EJSON.serialize({
      _id: new mongoose.Types.ObjectId(DOCUMENT_ID), tenantId, name: 'llms.txt', content: 'From backup',
      published: true, version: 2, revision: 3, key: 'old-slug/text/llms.txt', syncPending: false
    }, { relaxed: false })
    const row = { collection: 'tenanttextfiles', id: DOCUMENT_ID, tenantId: TENANT_ID, document }
    const create = (existing) => {
      const collection = {
        findOne: vi.fn(async (filter) => (filter.name ? existing : null)),
        updateOne: vi.fn().mockResolvedValue({ upsertedCount: 1 }),
        replaceOne: vi.fn().mockResolvedValue({})
      }
      return { collection, facade: createExtensionRestoreFacade({ connection: { db: { collection: () => collection } } }) }
    }

    const empty = create(null)
    await expect(empty.facade.upsert({ ...row, onlyMissing: true })).resolves.toEqual({ upserted: 1, skipped: 0 })
    expect(empty.collection.updateOne).toHaveBeenCalledWith(
      { tenantId, name: 'llms.txt' },
      { $setOnInsert: expect.objectContaining({ content: 'From backup', version: 2, key: '', syncPending: true, nextSyncAt: expect.any(Date) }) },
      { upsert: true }
    )

    const filled = create({ _id: existingId, version: 7, revision: 9, key: 'tenant-a/text/llms.txt' })
    await expect(filled.facade.upsert({ ...row, onlyMissing: true })).resolves.toEqual({ upserted: 0, skipped: 1 })
    expect(filled.collection.updateOne).not.toHaveBeenCalled()
    await expect(filled.facade.upsert(row)).resolves.toEqual({ upserted: 1 })
    const [filter, replacement] = filled.collection.replaceOne.mock.calls[0]
    expect(filter).toEqual({ tenantId, name: 'llms.txt' })
    expect(replacement).toMatchObject({ content: 'From backup', version: 8, revision: 10, key: 'tenant-a/text/llms.txt', syncPending: true })
    expect(replacement).not.toHaveProperty('_id')
  })

  it('rejects identity collections and user references at the core boundary', async () => {
    const facade = createExtensionRestoreFacade({
      connection: { db: { collection: vi.fn() } },
      tenantModel: tenantModel(),
      media: () => mediaFacade()
    })
    await expect(facade.findPopulatedCollections({
      tenantId: TENANT_ID,
      collections: ['users']
    })).rejects.toMatchObject({ code: 'EXTENSION_RESTORE_COLLECTION_FORBIDDEN' })

    const document = mongoose.mongo.BSON.EJSON.serialize({
      _id: new mongoose.Types.ObjectId(DOCUMENT_ID),
      tenantId: new mongoose.Types.ObjectId(TENANT_ID),
      createdBy: new mongoose.Types.ObjectId('6a1702eddffc9f11747a4300')
    }, { relaxed: false })
    await expect(facade.upsert({
      collection: 'contents',
      id: DOCUMENT_ID,
      tenantId: TENANT_ID,
      document
    })).rejects.toMatchObject({ code: 'EXTENSION_RESTORE_USER_REFERENCE_FORBIDDEN' })
  })

  it('uses the running media service without exposing its credentials', async () => {
    const media = mediaFacade()
    const facade = createExtensionRestoreFacade({
      connection: { db: { collection: vi.fn() } },
      tenantModel: tenantModel(),
      media: () => media
    })
    await expect(facade.getMediaTarget({ tenantId: TENANT_ID })).resolves.toEqual({
      bucket: 'runtime-media',
      publicDomain: 'https://media.example.test',
      tenantSlug: 'tenant-a'
    })
    await facade.putFile({
      tenantId: TENANT_ID,
      key: 'tenant-a/file.jpg',
      body: Buffer.from('file'),
      contentType: 'image/jpeg',
      contentLength: 4
    })
    expect(media.putTenantRestoreFile).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: TENANT_ID,
      key: 'tenant-a/file.jpg'
    }))
    expect(facade).not.toHaveProperty('credentials')
  })
})

function tenantModel() {
  return {
    findById: vi.fn(() => ({
      select: vi.fn(() => ({
        lean: vi.fn().mockResolvedValue({ _id: TENANT_ID, slug: 'tenant-a', status: 'active' })
      }))
    }))
  }
}

function mediaFacade() {
  return {
    getTenantRestoreTarget: vi.fn(() => ({
      bucket: 'runtime-media',
      publicDomain: 'https://media.example.test'
    })),
    putTenantRestoreFile: vi.fn().mockResolvedValue({ key: 'tenant-a/file.jpg', bytes: 4 }),
    deleteTenantRestoreFile: vi.fn().mockResolvedValue({ key: 'tenant-a/file.jpg', deleted: true })
  }
}
