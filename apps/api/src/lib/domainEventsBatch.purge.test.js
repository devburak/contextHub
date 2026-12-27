import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mongoose } from '@contexthub/common'

import { processDomainEventsBatch } from './domainEventsBatch'

const MINUTE = 60 * 1000

function matches(doc, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') return expected.some((option) => matches(doc, option))
    const value = doc[key]
    if (expected instanceof Date) return value?.getTime() === expected.getTime()
    if (expected?.$lt) return value < expected.$lt
    if (expected?.$in) return expected.$in.includes(value)
    return value === expected
  })
}

// Every call yields first, so two workers interleave as they do against MongoDB,
// while each update stays atomic.
function createEvents(docs) {
  const rows = docs.map((doc) => ({ ...doc }))
  return {
    rows,
    find: (filter) => {
      const toArray = async (count) => rows.filter((row) => matches(row, filter))
        .slice(0, count).map((row) => ({ ...row }))
      return {
        toArray,
        sort: () => ({
          limit: (count) => ({ toArray: () => toArray(count) }),
        }),
      }
    },
    updateOne: vi.fn(async (filter, change) => {
      await Promise.resolve()
      const row = rows.find((candidate) => matches(candidate, filter))
      if (!row) return { matchedCount: 0, modifiedCount: 0 }
      Object.assign(row, change.$set)
      if (change.$inc) row.retryCount = (row.retryCount || 0) + change.$inc.retryCount
      return { matchedCount: 1, modifiedCount: 1 }
    }),
  }
}

function event(id, overrides = {}) {
  return {
    _id: id,
    id,
    tenantId: 'tenant-1',
    type: 'content.updated',
    status: 'pending',
    updatedAt: new Date(Date.now() - 1000),
    ...overrides,
  }
}

describe('edge cache purge of a domain event batch', () => {
  const originalDb = Object.getOwnPropertyDescriptor(mongoose.connection, 'db')
  let events
  let findHooks

  function useEvents(docs) {
    events = createEvents(docs)
    const collections = { DomainEvents: events, webhooks: { find: findHooks }, WebhookOutbox: {} }
    Object.defineProperty(mongoose.connection, 'db', {
      configurable: true,
      writable: true,
      value: { collection: (name) => collections[name] },
    })
  }

  const purgedTenants = () => globalThis.fetch.mock.calls.map(([, options]) => JSON.parse(options.body).tenantIds)

  beforeEach(() => {
    vi.stubEnv('CF_EDGE_CACHE_PURGE_ENABLED', 'true')
    vi.stubEnv('CF_EDGE_CACHE_PURGE_URL', 'https://gateway.example/purge')
    vi.stubEnv('CF_EDGE_CACHE_PURGE_SECRET', 'gateway-secret')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    findHooks = vi.fn(() => ({
      toArray: async () => [],
      project: () => ({ limit: () => ({ toArray: async () => [] }) }),
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    if (originalDb) Object.defineProperty(mongoose.connection, 'db', originalDb)
    else delete mongoose.connection.db
  })

  it.each([
    ['content.created', 'draft', false], ['content.updated', 'draft', false],
    ['content.updated', 'scheduled', false], ['content.updated', 'archived', false],
    ['content.created', 'published', true], ['content.updated', 'published', true],
    ['content.updated', undefined, true], ['content.published', 'published', true],
    ['content.unpublished', 'draft', true], ['content.unpublished', 'archived', true],
    ['content.deleted', 'draft', true], ['menu.updated', 'draft', true],
  ])('after %s with status %s purges: %s', async (type, status, purges) => {
    useEvents([event('e1', { type, payload: { status } })])

    await processDomainEventsBatch()

    expect(purgedTenants()).toEqual(purges ? [['tenant-1']] : [])
    expect(events.rows[0].status).toBe('skipped')
  })

  it('purges an event once when two workers read it together', async () => {
    useEvents([event('e1')])

    const results = await Promise.all([processDomainEventsBatch(), processDomainEventsBatch()])

    expect(results.map((result) => result.processed)).toEqual([1, 1])
    expect(purgedTenants()).toEqual([['tenant-1']])
    expect(events.rows[0].status).toBe('skipped')
  })

  it('leaves out events that another worker locked after they were read', async () => {
    useEvents([event('e1'), event('e2', { tenantId: 'tenant-2' })])
    const update = events.updateOne.getMockImplementation()
    events.updateOne.mockImplementationOnce(async (...args) => {
      Object.assign(events.rows[1], { status: 'processing', updatedAt: new Date() })
      return update(...args)
    })

    await processDomainEventsBatch()

    expect(purgedTenants()).toEqual([['tenant-1']])
    expect(events.rows[1].status).toBe('processing')
  })

  it('still finishes the events when the purge fails, without purging again', async () => {
    useEvents([event('e1')])
    globalThis.fetch.mockResolvedValue({ ok: false, status: 502, text: async () => 'PurgeFailed' })

    await processDomainEventsBatch()
    await processDomainEventsBatch()

    expect(events.rows[0].status).toBe('skipped')
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('does not purge again when the webhook step is retried', async () => {
    useEvents([event('e1')])
    findHooks.mockImplementationOnce(() => ({ toArray: async () => { throw new Error('database error') } }))

    await processDomainEventsBatch()
    expect(events.rows[0]).toMatchObject({ status: 'pending', retryCount: 1 })

    await processDomainEventsBatch()
    expect(events.rows[0].status).toBe('skipped')
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('purges an event whose previous worker stopped', async () => {
    useEvents([event('e1', { status: 'processing', updatedAt: new Date(Date.now() - 10 * MINUTE) })])

    await processDomainEventsBatch()

    expect(purgedTenants()).toEqual([['tenant-1']])
    expect(events.rows[0].status).toBe('skipped')
  })

  it('leaves an event out of the purge when another worker reclaimed it during batch locking', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    useEvents([event('e1'), event('e2', { tenantId: 'tenant-2' })])

    let notifyClaimPaused
    let resumeClaim
    const claimPaused = new Promise((resolve) => { notifyClaimPaused = resolve })
    const claimResumed = new Promise((resolve) => { resumeClaim = resolve })
    const update = events.updateOne.getMockImplementation()
    events.updateOne.mockImplementationOnce(async (...args) => {
      const result = await update(...args)
      vi.setSystemTime(Date.now() + 5 * MINUTE)
      notifyClaimPaused()
      await claimResumed
      return result
    })

    const firstBatch = processDomainEventsBatch()
    await claimPaused

    // Keep the reclaimed event in 'processing' under its new lock while
    // the first worker prepares its purge.
    globalThis.fetch.mockImplementationOnce(async () => {
      resumeClaim()
      await firstBatch
      return { ok: true, status: 200 }
    })
    await processDomainEventsBatch({ tenantId: 'tenant-1' })

    await expect(firstBatch).resolves.toMatchObject({ processed: 2, skipped: 2 })
    expect(purgedTenants()).toEqual([['tenant-1'], ['tenant-2']])
    expect(events.rows.map((row) => row.status)).toEqual(['skipped', 'skipped'])
  })

  it('rechecks each purge request after an earlier request lets another worker reclaim a lock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const docs = Array.from({ length: 102 }, (_, index) => event(`e${index + 1}`, {
      tenantId: `tenant-${index + 1}`,
    }))
    useEvents(docs)

    const update = events.updateOne.getMockImplementation()
    events.updateOne.mockImplementation(async (filter, change) => {
      const result = await update(filter, change)
      if (filter._id === 'e101' && filter.status === 'pending') {
        vi.setSystemTime(Date.now() + MINUTE)
      }
      return result
    })

    globalThis.fetch.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 1.5 * MINUTE)
      await processDomainEventsBatch({ tenantId: 'tenant-101' })
      return { ok: true, status: 200 }
    })

    await processDomainEventsBatch({ limit: docs.length })

    expect(purgedTenants()).toEqual([
      docs.slice(0, 100).map(({ tenantId }) => tenantId),
      ['tenant-101'],
      ['tenant-102'],
    ])
  })

  it('leaves an event alone when its lock was lost during a slow batch', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    useEvents([event('e1')])
    let takenAt
    globalThis.fetch.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 5 * MINUTE)
      takenAt = new Date()
      events.rows[0].updatedAt = takenAt
      return { ok: true, status: 200 }
    })

    const result = await processDomainEventsBatch()

    expect(result.skipped).toBe(1)
    expect(findHooks).not.toHaveBeenCalled()
    expect(events.rows[0]).toMatchObject({ status: 'processing', updatedAt: takenAt })
  })
})
