import { describe, expect, it, vi } from 'vitest'
import { createExtensionUserNoticeFacade } from './extensionUserNoticeFacade'

const userId = 'a'.repeat(24)
const text = (subject) => ({ subject, paragraphs: ['<b>10</b>'], action: { label: 'Open', path: '/profile' } })
const messages = { tr: text('Merhaba'), en: text('Hello') }
const facade = (user, send) => createExtensionUserNoticeFacade({ findUser: async () => user, send, panelUrl: () => 'https://panel.example' })

describe('extension user notice facade', () => {
  it('writes to the person in their language', async () => {
    const send = vi.fn(async () => ({}))
    await expect(facade({ email: 'ada@example.com', language: 'en' }, send).send({ userId, messages })).resolves.toEqual({ delivered: true })
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'ada@example.com', subject: 'Hello' })
    expect(send.mock.calls[0][0].html).toContain('&lt;b&gt;10&lt;/b&gt;')
    expect(send.mock.calls[0][0].text).toContain('https://panel.example/profile')
  })

  it('tells when nobody got it, and lets a mail failure through for a later try', async () => {
    const send = vi.fn(async () => { throw new Error('SMTP unavailable') })
    await expect(facade(null, send).send({ userId, messages })).resolves.toEqual({ delivered: false })
    expect(send).not.toHaveBeenCalled()
    await expect(facade({ email: 'ada@example.com' }, send).send({ userId, messages })).rejects.toThrow('SMTP unavailable')
    await expect(facade(null, send).send({ userId: 'x', messages })).rejects.toMatchObject({ code: 'EXTENSION_OWNER_NOTICE_INVALID' })
  })
})
