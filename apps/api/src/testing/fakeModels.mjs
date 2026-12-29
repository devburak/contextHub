// A small in-memory stand-in for the Mongoose models a test needs.
import { vi } from 'vitest'
import { createRequire } from 'node:module'

const { mongoose } = createRequire(import.meta.url)('@contexthub/common')
const newId = () => new mongoose.Types.ObjectId()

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

export function installFakeModels(models) {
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
    vi.spyOn(model, 'create').mockImplementation(async (doc) => { const created = { _id: newId(), ...doc }; rows.push(created); return created })
  }
}
const structuredCloneRows = (rows) => rows.map((row) => ({ ...row, contentMarkdown: row.contentMarkdown && { ...row.contentMarkdown } }))
