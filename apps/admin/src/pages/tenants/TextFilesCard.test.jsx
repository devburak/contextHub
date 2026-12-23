// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ getTextFile: vi.fn(), saveTextFile: vi.fn(), publishTextFile: vi.fn() }))
vi.mock('../../lib/api/textFiles.js', () => api)
vi.mock('react-i18next', () => {
  const t = (key) => key
  return { useTranslation: () => ({ t, i18n: { language: 'tr' } }) }
})
const { default: TextFilesCard } = await import('./TextFilesCard.jsx')

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let root, host, stored
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
const area = (name = 'llms.txt') => document.getElementById(`text-file-${name}`)
const find = (text) => [...host.querySelectorAll('[role=tabpanel]:not([hidden]) button')].find((item) => item.textContent === text)
const click = async (target) => { await act(async () => target.click()); await settle() }
const type = async (value, name) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area(name), value)
    area(name).dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(async () => {
  Object.values(api).forEach((mock) => mock.mockReset())
  stored = { content: 'server', version: 3, source: 'api', updatedAt: '2026-12-23T10:00:00Z', published: false, url: null, syncing: false }
  api.getTextFile.mockImplementation(async (name) => ({ ...stored, name }))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => root.render(<QueryClientProvider client={client}><TextFilesCard tenantId="t1" /></QueryClientProvider>))
  await settle()
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('llms.txt editor', () => {
  it('saves with the version the edit started from and keeps drafts per file', async () => {
    expect(find('common.save').disabled).toBe(true)
    await type('mine')
    await click(document.getElementById('text-file-llms-full.txt-tab'))
    expect(area('llms-full.txt').value).toBe('server')
    await click(document.getElementById('text-file-llms.txt-tab'))
    expect(area().value).toBe('mine')
    api.saveTextFile.mockResolvedValue({ ...stored, name: 'llms.txt', content: 'mine', version: 4 })
    await click(find('common.save'))
    expect(api.saveTextFile.mock.calls[0][0]).toEqual({ name: 'llms.txt', content: 'mine', version: 3 })
    expect(find('common.save').disabled).toBe(true)
  })

  it('keeps the typed text on a conflict and lets the person decide', async () => {
    await type('mine')
    api.saveTextFile.mockRejectedValueOnce({ response: { data: { code: 'VERSION_CONFLICT', version: 9 } } })
    await click(find('common.save'))
    expect(area().value).toBe('mine')
    expect(find('common.save').disabled).toBe(true)
    api.saveTextFile.mockResolvedValue({ ...stored, content: 'mine', version: 10 })
    await click(find('textFiles.conflict_keep'))
    expect(api.saveTextFile.mock.calls[1][0].version).toBe(9)

    await type('again')
    api.saveTextFile.mockRejectedValueOnce({ response: { data: { code: 'VERSION_CONFLICT', version: 11 } } })
    await click(find('common.save'))
    stored = { ...stored, content: 'newest', version: 11 }
    await click(find('textFiles.conflict_load'))
    expect(area().value).toBe('newest')
  })

  it('shows the public address only after publishing, without losing a draft', async () => {
    await type('draft')
    api.publishTextFile.mockResolvedValue({ ...stored, name: 'llms.txt', published: true, url: 'https://media.example/s/text/llms.txt' })
    await click(host.querySelector('input[type=checkbox]'))
    expect(api.publishTextFile.mock.calls[0][0]).toEqual({ name: 'llms.txt', published: true })
    expect(host.querySelector('a').href).toBe('https://media.example/s/text/llms.txt')
    expect(area().value).toBe('draft')
  })
})
