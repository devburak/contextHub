import { describe, expect, it } from 'vitest'
import { createAccountDeletionRegistry } from './extensionAccountDeletion'

const text = (amount) => ({ title: 'Title', paragraphs: [`You lose ${amount}.`], acknowledgement: 'I accept.' })
const messages = (amount) => ({ tr: text(amount), en: text(amount) })

describe('account deletion notices of plugins', () => {
  it('collects notices, and a changed text gets another revision', async () => {
    const registry = createAccountDeletionRegistry()
    let amount = 10
    registry.facade('wallet').register(async ({ userId }) => (userId === 'u1' ? messages(amount) : null))
    registry.facade('quiet').register(async () => null)
    await expect(registry.notices('u2')).resolves.toEqual([])
    const [first] = await registry.notices('u1')
    expect(first).toMatchObject({ plugin: 'wallet', messages: messages(10) })
    expect((await registry.notices('u1'))[0].revision).toBe(first.revision)
    amount = 11
    expect((await registry.notices('u1'))[0].revision).not.toBe(first.revision)
  })

  it.each([
    [async () => { throw new Error('database is down') }],
    [async () => ({ tr: text(1) })],
  ])('keeps the account while a plugin cannot answer', async (review) => {
    const registry = createAccountDeletionRegistry()
    registry.facade('wallet').register(review)
    await expect(registry.notices('u1')).rejects.toMatchObject({ code: 'AccountDeletionCheckUnavailable', statusCode: 503 })
  })
})
