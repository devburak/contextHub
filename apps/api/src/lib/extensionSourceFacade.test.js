import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ExtensionSourceFacadeError,
  createExtensionSourceFacade,
  __testables
} from './extensionSourceFacade'

describe('extension source facade', () => {
  afterEach(() => vi.restoreAllMocks())
  it('returns a tenant-scoped content snapshot with labels and field definitions', async () => {
    const loadContent = vi.fn().mockResolvedValue({
      _id: 'content-1',
      tenantId: 'tenant-1',
      status: 'published',
      title: 'Başlık',
      slug: 'baslik',
      summary: 'Özet',
      html: '<p>Gövde</p>',
      lexical: { root: { children: [] } },
      categories: [{ _id: 'category-1', name: 'Haber', description: 'not exposed' }],
      tags: [{ _id: 'tag-1', title: new Map([['tr', 'Güncel']]) }],
      customFields: { audience: 'members', privateNote: 'policy must reject this' },
      version: 7,
      updatedAt: new Date('2026-08-04T10:00:00Z')
    })
    const loadContentDefinitions = vi.fn().mockResolvedValue([
      {
        key: 'audience',
        type: 'select',
        public: false,
        searchable: false,
        filterable: true,
        description: 'not exposed',
        options: [{ label: 'Üyeler', value: 'members' }]
      }
    ])
    const sources = createExtensionSourceFacade({
      loadContent,
      loadContentDefinitions,
      loadCollectionEntry: vi.fn()
    })

    const snapshot = await sources.getContentSnapshot({
      tenantId: 'tenant-1',
      contentId: 'content-1'
    })

    expect(loadContent).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      contentId: 'content-1'
    })
    expect(loadContentDefinitions).toHaveBeenCalledWith({ tenantId: 'tenant-1' })
    expect(snapshot).toMatchObject({
      tenantId: 'tenant-1',
      id: 'content-1',
      status: 'published',
      title: 'Başlık',
      slug: 'baslik',
      categories: [{ name: 'Haber' }],
      tags: [{ title: 'Güncel' }],
      categoryIds: ['category-1'],
      tagIds: ['tag-1'],
      customFields: { audience: 'members', privateNote: 'policy must reject this' },
      customFieldDefinitions: [{
        key: 'audience',
        type: 'select',
        public: false,
        searchable: false,
        filterable: true,
        options: [{ label: 'Üyeler', value: 'members' }]
      }]
    })
    expect(snapshot.categories[0]).not.toHaveProperty('description')
    expect(snapshot.customFieldDefinitions[0]).not.toHaveProperty('description')
    expect(Object.isFrozen(snapshot)).toBe(true)
  })

  it('returns a plain collection entry snapshot without filtering lifecycle status', async () => {
    const loadCollectionEntry = vi.fn().mockResolvedValue({
      _id: 'entry-1',
      tenantId: 'tenant-1',
      collectionKey: 'authors',
      status: 'draft',
      data: { name: 'Ada' },
      dataLabels: { role: { tr: 'Yazar' } },
      relations: { contents: ['not exposed'] },
      updatedAt: new Date('2026-08-04T10:00:00Z')
    })
    const sources = createExtensionSourceFacade({
      loadContent: vi.fn(),
      loadContentDefinitions: vi.fn(),
      loadCollectionEntry
    })

    const snapshot = await sources.getCollectionEntrySnapshot({
      tenantId: 'tenant-1',
      collectionKey: 'authors',
      entryId: 'entry-1'
    })

    expect(loadCollectionEntry).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      collectionKey: 'authors',
      entryId: 'entry-1'
    })
    expect(snapshot).toEqual({
      tenantId: 'tenant-1',
      id: 'entry-1',
      collectionKey: 'authors',
      status: 'draft',
      data: { name: 'Ada' },
      dataLabels: { role: { tr: 'Yazar' } },
      updatedAt: new Date('2026-08-04T10:00:00Z')
    })
  })

  it('returns null for a missing source and fails closed on an incomplete identity', async () => {
    const loadContentDefinitions = vi.fn()
    const sources = createExtensionSourceFacade({
      loadContent: vi.fn().mockResolvedValue(null),
      loadContentDefinitions,
      loadCollectionEntry: vi.fn().mockResolvedValue(null)
    })

    await expect(sources.getContentSnapshot({
      tenantId: 'tenant-1',
      contentId: 'missing'
    })).resolves.toBeNull()
    expect(loadContentDefinitions).not.toHaveBeenCalled()
    await expect(sources.getCollectionEntrySnapshot({
      tenantId: 'tenant-1',
      collectionKey: 'authors',
      entryId: 'missing'
    })).resolves.toBeNull()
    await expect(sources.getContentSnapshot({ tenantId: 'tenant-1' }))
      .rejects.toBeInstanceOf(ExtensionSourceFacadeError)
  })

  it('exports ObjectId-scoped records when tenant context is a string', async () => {
    const { createRequire } = await import('node:module')
    const require = createRequire(import.meta.url)
    const common = require('@contexthub/common')
    const tenantContext = require('@contexthub/common/src/tenantContext')
    const tenantId = '6aa93a1c598fe8af8f482717'
    vi.spyOn(common.Tenant, 'findOne').mockReturnValue({ lean: async () => ({ _id: new common.mongoose.Types.ObjectId(tenantId), slug: 'tenant' }) })
    const projections = {}
    for (const model of Object.values(common)) {
      if (!model?.schema?.path('tenantId') || !model.find) continue
      vi.spyOn(model, 'find').mockImplementation((_filter, projection) => {
        projections[model.modelName] = projection
        let options = {}
        const query = { setOptions(value) { options = value; return this }, lean() { return this }, cursor() {
          return (async function* () {
            const filter = options.tenantId || tenantContext.getTenantId()
            if (model === common.CollectionEntry && filter instanceof common.mongoose.Types.ObjectId) {
              yield { _id: new common.mongoose.Types.ObjectId(), tenantId: filter, collectionKey: 'menu' }
            }
          })()
        } }
        return query
      })
    }
    await tenantContext.run({ tenantId }, async () => {
      const records = []
      for await (const record of createExtensionSourceFacade().streamTenantBackupRecords({ tenantId })) records.push(record)
      expect(records.map(record => record.collection)).toEqual(['tenants', 'collectionentries'])
      expect(records.every(record => record.tenantId === tenantId)).toBe(true)
      expect(projections.User).toEqual(__testables.backupProjection('User'))
      expect(projections.Webhook).toEqual(__testables.backupProjection('Webhook'))
    })
  })

  it('reads only the fields a tenant export is meant to carry', async () => {
    const { createRequire } = await import('node:module')
    const common = createRequire(import.meta.url)('@contexthub/common')
    const { TENANT_BACKUP_MODEL_NAMES, backupProjection } = __testables
    // Names that look alike but hold ordinary data.
    const ordinary = new Set(['ContentCustomFieldIndex.valueTokens', 'WebhookOutbox.leaseToken'])
    const internal = /pass|secret|token|hash|encrypted|credential|recovery|private/i
    const unexpected = []

    const visit = (modelName, schema, prefix, projection) => {
      for (const [name, type] of Object.entries(schema.paths)) {
        const path = prefix + name
        const included = Object.values(projection).includes(1)
          ? projection[path] === 1
          : projection[path] !== 0
        if (!included || type.options.select === false) continue
        if (internal.test(path) && !ordinary.has(`${modelName}.${path}`)) unexpected.push(`${modelName}.${path}`)
        if (type.schema) visit(modelName, type.schema, `${path}.`, projection)
      }
    }
    for (const modelName of ['Tenant', ...TENANT_BACKUP_MODEL_NAMES]) {
      visit(modelName, common[modelName].schema, '', backupProjection(modelName) || {})
    }

    expect(unexpected).toEqual([])
    expect(TENANT_BACKUP_MODEL_NAMES).toContain('TenantTextFile')
    expect(Object.keys(backupProjection('User'))).toEqual(expect.arrayContaining(['_id', 'tenantId', 'email']))
  })

  it('forwards one explicit tenant identity to each privileged backup source', async () => {
    const streamTenantBackupRecords = vi.fn().mockReturnValue((async function* records() {
      yield { tenantId: 'tenant-1', collection: 'Contents', id: 'content-1', document: {} }
    })())
    const listTenantBackupFiles = vi.fn().mockResolvedValue([{ tenantId: 'tenant-1', key: 'tenant/file' }])
    const openTenantBackupFile = vi.fn().mockResolvedValue({ body: 'stream' })
    const sources = createExtensionSourceFacade({
      loadContent: vi.fn(),
      loadContentDefinitions: vi.fn(),
      loadCollectionEntry: vi.fn(),
      streamTenantBackupRecords,
      listTenantBackupFiles,
      openTenantBackupFile
    })

    const records = []
    for await (const record of sources.streamTenantBackupRecords({ tenantId: 'tenant-1' })) {
      records.push(record)
    }
    await sources.listTenantBackupFiles({ tenantId: 'tenant-1' })
    await sources.openTenantBackupFile({ tenantId: 'tenant-1', key: 'tenant/file' })

    expect(records).toHaveLength(1)
    expect(streamTenantBackupRecords).toHaveBeenCalledWith({ tenantId: 'tenant-1' })
    expect(listTenantBackupFiles).toHaveBeenCalledWith({ tenantId: 'tenant-1' })
    expect(openTenantBackupFile).toHaveBeenCalledWith({ tenantId: 'tenant-1', key: 'tenant/file' })
  })
})
