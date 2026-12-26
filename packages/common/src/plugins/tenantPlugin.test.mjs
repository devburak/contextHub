import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { Content, Media, Webhook, Tenant, mongoose } = require('../models')
const tenantContext = require('../tenantContext')
const { __resetReports } = require('../tenantScope')

const A = 'a'.repeat(24)
const B = 'b'.repeat(24)
const oid = (value) => new mongoose.Types.ObjectId(value)

// Runs the registered hooks without a database and returns the resulting filter.
function filterOf(query) {
  return new Promise((resolve, reject) => {
    query.model.hooks.execPre(query.op, query, (error) => (error ? reject(error) : resolve(query.getFilter())))
  })
}
function pipelineOf(aggregate) {
  return new Promise((resolve, reject) => {
    aggregate.model().hooks.execPre('aggregate', aggregate, (error) => (error ? reject(error) : resolve(aggregate.pipeline())))
  })
}
function insertMany(docs) {
  return new Promise((resolve, reject) => {
    Content.hooks.execPre('insertMany', Content, [docs], (error) => (error ? reject(error) : resolve(docs)))
  })
}
const inTenant = (callback, extra = {}) => tenantContext.run({ tenantId: A, ...extra }, callback)
const findings = () => console.warn.mock.calls.map(([, json]) => JSON.parse(json).finding)

const operations = {
  find: () => Content.find({ status: 'published' }),
  findOne: () => Content.findOne({ status: 'published' }),
  findById: () => Content.findById(B),
  findOneAndUpdate: () => Content.findOneAndUpdate({ status: 'published' }, { title: 'x' }),
  findOneAndReplace: () => Content.findOneAndReplace({ status: 'published' }, { title: 'x' }),
  findOneAndDelete: () => Content.findOneAndDelete({ status: 'published' }),
  findOneAndRemove: () => Content.findOneAndRemove({ status: 'published' }),
  count: () => Content.count({ status: 'published' }),
  countDocuments: () => Content.countDocuments({ status: 'published' }),
  distinct: () => Content.distinct('slug', { status: 'published' }),
  updateOne: () => Content.updateOne({ status: 'published' }, { title: 'x' }),
  updateMany: () => Content.updateMany({ status: 'published' }, { title: 'x' }),
  replaceOne: () => Content.replaceOne({ status: 'published' }, { title: 'x' }),
  deleteOne: () => Content.deleteOne({ status: 'published' }),
  deleteMany: () => Content.deleteMany({ status: 'published' }),
}

beforeEach(() => {
  __resetReports()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('tenant plugin when enforced', () => {
  beforeEach(() => vi.stubEnv('TENANT_SCOPE_MODE', 'enforce'))

  it.each(Object.entries(operations))('limits %s to the current tenant', async (_name, build) => {
    const filter = await inTenant(() => filterOf(build()))
    expect(filter.tenantId).toEqual(oid(A))
    expect(filter.status || filter._id).toBeTruthy()
  })

  it.each(Object.entries(operations))('leaves %s alone without a tenant', async (_name, build) => {
    expect(await filterOf(build())).not.toHaveProperty('tenantId')
    expect(await tenantContext.run({}, () => filterOf(build()))).not.toHaveProperty('tenantId')
  })

  it.each([
    ['a string', A], ['an ObjectId', oid(A)], ['upper case', A.toUpperCase()], ['a loaded tenant', new Tenant({ _id: A })],
    ['$eq', { $eq: oid(A) }], ['$in', { $in: [A, oid(A)] }],
  ])('keeps a filter that names the same tenant as %s', async (_name, tenantId) => {
    expect((await inTenant(() => filterOf(Content.find({ tenantId })))).tenantId).toEqual(tenantId)
    await expect(inTenant(() => filterOf(Content.find({ $and: [{ tenantId }, { status: 'draft' }] })))).resolves.not.toHaveProperty('tenantId')
    expect(console.warn).not.toHaveBeenCalled()
  })

  it.each([
    ['another tenant', B], ['several tenants', { $in: [A, B] }], ['an empty list', { $in: [] }],
    ['everyone else', { $ne: B }], ['null', null],
  ])('rejects a filter that names %s', async (_name, tenantId) => {
    for (const build of [() => Content.find({ tenantId }), () => Content.updateMany({ tenantId }, {}), () => Content.deleteMany({ $and: [{ tenantId }] })]) {
      await expect(inTenant(() => filterOf(build()))).rejects.toMatchObject({ code: 'TenantScopeConflict', statusCode: 403 })
    }
    expect(findings()).toContain('conflict')
  })

  it('limits every branch of an $or', async () => {
    const filter = await inTenant(() => filterOf(Content.find({ $or: [{ tenantId: B }, { status: 'draft' }] })))
    expect(filter.tenantId).toEqual(oid(A))
  })

  it('replaces an undefined tenant instead of matching anything', async () => {
    expect((await inTenant(() => filterOf(Content.find({ tenantId: undefined })))).tenantId).toEqual(oid(A))
  })

  it('uses the type of the model', async () => {
    expect((await inTenant(() => filterOf(Webhook.find({})))).tenantId).toBe(A)
  })

  it('limits aggregations and keeps the stages that must come first', async () => {
    const group = { $group: { _id: null } }
    expect(await inTenant(() => pipelineOf(Media.aggregate([group])))).toEqual([{ $match: { tenantId: oid(A) } }, group])
    expect(await inTenant(() => pipelineOf(Media.aggregate([{ $match: { status: 'x' } }, group])))).toHaveLength(3)
    const search = { $search: { text: {} } }
    expect((await inTenant(() => pipelineOf(Media.aggregate([search, group]))))[0]).toEqual(search)
    const scoped = [{ $match: { status: 'x' } }, { $match: { tenantId: oid(A) } }, group]
    expect(await inTenant(() => pipelineOf(Media.aggregate([...scoped])))).toEqual(scoped)
    // A tenant match after another stage does not limit what that stage read.
    expect(await inTenant(() => pipelineOf(Media.aggregate([group, { $match: { tenantId: oid(A) } }])))).toHaveLength(3)
    await expect(inTenant(() => pipelineOf(Media.aggregate([{ $match: { tenantId: oid(B) } }])))).rejects.toMatchObject({ code: 'TenantScopeConflict' })
    expect(await pipelineOf(Media.aggregate([group]))).toEqual([group])
  })

  it('fills the tenant of new documents and rejects another one', async () => {
    expect((await inTenant(() => insertMany([{ title: 'x' }])))[0].tenantId).toBe(A)
    await expect(inTenant(() => insertMany([{ tenantId: B }]))).rejects.toMatchObject({ code: 'TenantScopeConflict' })
    await expect(inTenant(() => new Content({ tenantId: B, title: 'x', slug: 'x' }).save())).rejects.toMatchObject({ code: 'TenantScopeConflict' })
  })

  it('allows work across tenants only inside runUnscoped', async () => {
    await inTenant(async () => {
      expect(await tenantContext.runUnscoped(() => filterOf(Content.find({ tenantId: B })))).toEqual({ tenantId: B })
      expect(await tenantContext.runUnscoped(() => filterOf(Content.find({})))).toEqual({})
      // A query is lazy: it must start inside the unscoped part, not at the outer await.
      const lazy = { then: (resolve) => resolve(tenantContext.getTenantId()) }
      expect(await tenantContext.runUnscoped(() => lazy)).toBe(null)
      expect(tenantContext.getTenantId()).toBe(A)
    })
  })
})

describe('tenant plugin when observing', () => {
  beforeEach(() => vi.stubEnv('TENANT_SCOPE_MODE', 'observe'))

  it('changes nothing for newly covered requests and reports once', async () => {
    await inTenant(async () => {
      expect(await filterOf(Content.deleteMany({ status: 'draft' }))).toEqual({ status: 'draft' })
      expect(await filterOf(Content.deleteMany({ status: 'draft' }))).toEqual({ status: 'draft' })
      expect(await filterOf(Content.findOneAndDelete({ tenantId: B }))).toEqual({ tenantId: B })
      expect(await pipelineOf(Media.aggregate([]))).toEqual([])
    })
    expect(findings()).toEqual(['missing', 'conflict', 'missing'])
  })

  it.each(['find', 'findOne', 'findById', 'findOneAndUpdate', 'count', 'countDocuments', 'updateOne', 'updateMany'])(
    'keeps the existing %s filter when the tenant is resolved from request context', async (method) => {
      const filter = await inTenant(() => filterOf(operations[method]()))
      expect(filter.tenantId).toEqual(oid(A))
    }
  )

  it('keeps limiting requests with an explicit tenant option', async () => {
    expect((await filterOf(Content.find({}).setOptions({ tenantId: A }))).tenantId).toEqual(oid(A))
  })

  it('keeps the existing filter when it reports a conflicting tenant', async () => {
    expect(await inTenant(() => filterOf(Content.find({ tenantId: B })))).toEqual({ tenantId: oid(A) })
    expect(findings()).toEqual(['conflict'])
  })

  it('reports a newly covered operation when it returned data of another tenant', async () => {
    const read = (row) => inTenant(async () => {
      const query = Content.findOneAndDelete({ status: 'draft' })
      await filterOf(query)
      await new Promise((resolve, reject) => Content.hooks.execPost(query.op, query, [row], (error) => (error ? reject(error) : resolve())))
    })
    await read({ tenantId: oid(A) })
    expect(findings()).toEqual([])
    await read({ tenantId: oid(B) })
    expect(findings()).toEqual(['foreign_result'])
  })
})
