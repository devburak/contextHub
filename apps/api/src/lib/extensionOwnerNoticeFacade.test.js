import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createExtensionOwnerNoticeFacade } from './extensionOwnerNoticeFacade'

const tenantId = 'a'.repeat(24)
const messages = {
  tr: { subject: 'Domaininiz\nkapanıyor', paragraphs: ['<b>kurum.com</b> kapanacak.'], action: { label: 'Planları gör', path: '/faturalandirma' } },
  en: { subject: 'Your domain is closing', paragraphs: ['kurum.com will close.'] },
}

describe('extension owner notice facade', () => {
  let send
  let recipients
  let facade

  beforeEach(() => {
    send = vi.fn(async () => ({}))
    recipients = [{ email: 'owner@example.com', language: 'tr' }, { email: 'second@example.com', language: 'en-US' }]
    facade = createExtensionOwnerNoticeFacade({
      findTenant: async () => ({ name: 'Demo <Kurum>' }),
      recipientsOf: async () => recipients,
      send,
      panelUrl: () => 'https://panel.example/',
    })
  })

  it('writes to every owner in their language, with escaped text and a panel link', async () => {
    await expect(facade.send({ tenantId, messages })).resolves.toEqual({ recipients: 2, delivered: 2 })
    const [[first], [second]] = send.mock.calls
    expect(first).toMatchObject({ to: 'owner@example.com', subject: 'Domaininiz kapanıyor' })
    expect(first.html).toContain('&lt;b&gt;kurum.com&lt;/b&gt;')
    expect(first.html).toContain('Varlık: Demo &lt;Kurum&gt;')
    expect(first.html).toContain('<a href="https://panel.example/faturalandirma">Planları gör</a>')
    expect(first.text).toContain('Planları gör: https://panel.example/faturalandirma')
    expect(second).toMatchObject({ to: 'second@example.com', subject: 'Your domain is closing' })
  })

  it('writes once to an address that is both the owner and the billing contact', async () => {
    recipients = [{ email: 'owner@example.com' }, { email: 'OWNER@example.com ' }, { email: '' }, { email: undefined }]
    await expect(facade.send({ tenantId, messages })).resolves.toEqual({ recipients: 1, delivered: 1 })
  })

  it('tells how many were delivered', async () => {
    send.mockRejectedValueOnce(new Error('SMTP unavailable'))
    await expect(facade.send({ tenantId, messages })).resolves.toEqual({ recipients: 2, delivered: 1 })
  })

  it.each([
    [{ tenantId: 'x', messages }],
    [{ tenantId, messages: { tr: messages.tr } }],
    [{ tenantId, messages: { ...messages, en: { subject: 'x', paragraphs: [] } } }],
    [{ tenantId, messages: { ...messages, en: { ...messages.en, action: { label: 'x', path: '//evil.example' } } } }],
    [undefined],
  ])('refuses %o', async (input) => {
    await expect(facade.send(input)).rejects.toMatchObject({ code: 'EXTENSION_OWNER_NOTICE_INVALID' })
    expect(send).not.toHaveBeenCalled()
  })
})
