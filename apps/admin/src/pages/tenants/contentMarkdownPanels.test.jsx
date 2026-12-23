// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  getMarkdownOverview: vi.fn(), setMarkdownEnabled: vi.fn(), generateMissingMarkdown: vi.fn(),
  getMarkdownStatus: vi.fn(), retryMarkdown: vi.fn(), getMarkdownText: vi.fn(),
}))
vi.mock('../../lib/api/contentMarkdown.js', () => api)
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ activeTenantId: 't1', hasPermission: () => true, hasFeature: () => true }) }))
vi.mock('./TextFilesCard.jsx', () => ({ default: () => null }))
vi.mock('../../components/TenantTabs.jsx', () => ({ default: () => null }))
vi.mock('react-i18next', () => {
  const t = (key, values) => (values?.count !== undefined ? `${key}:${values.count}` : key)
  return { useTranslation: () => ({ t, i18n: { language: 'tr' } }) }
})

const { formatBytes } = await import('../../lib/formatBytes.js')
const { default: TenantAiAccess } = await import('./TenantAiAccess.jsx')
const { default: MarkdownPanel } = await import('../contents/components/MarkdownPanel.jsx')

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let root, host
const overview = (enabled, counts = {}) => ({
  enabled, bytes: 2048, lastWrittenAt: null, attention: [],
  counts: { published: 344, excluded: 4, ready: 0, failed: 0, waiting: 0, ...counts },
})
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
const show = async (element) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => root.render(<MemoryRouter><QueryClientProvider client={client}>{element}</QueryClientProvider></MemoryRouter>))
  await settle()
}
const click = async (text) => {
  const target = [...host.querySelectorAll('button')].find((item) => item.textContent === text)
  await act(async () => target.click())
  await settle()
}

beforeEach(() => {
  Object.values(api).forEach((mock) => mock.mockReset())
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('AI access settings', () => {
  it('turns publishing on only after the public warning is accepted', async () => {
    api.getMarkdownOverview.mockResolvedValue(overview(false))
    api.setMarkdownEnabled.mockResolvedValue(overview(true, { waiting: 340 }))
    await show(<TenantAiAccess />)
    await act(async () => host.querySelector('[role=switch]').click())
    expect(host.textContent).toContain('aiAccess.enable_title:340')
    expect(host.textContent).toContain('aiAccess.members_warning')
    expect(api.setMarkdownEnabled).not.toHaveBeenCalled()
    await click('aiAccess.enable_confirm')
    expect(api.setMarkdownEnabled.mock.calls[0][0]).toBe(true)
    expect(host.querySelector('[role=switch]').getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('dialog')).toBeNull()
  })

  it('blocks a second bulk run while files are waiting and lists problems', async () => {
    api.getMarkdownOverview.mockResolvedValue({
      ...overview(true, { ready: 319, waiting: 20, failed: 1 }),
      attention: [{ contentId: 'c1', title: 'Eski yazı', code: 'NO_LEXICAL', blocks: [] }],
    })
    await show(<TenantAiAccess />)
    expect([...host.querySelectorAll('button')].find((item) => item.textContent === 'aiAccess.generating').disabled).toBe(true)
    expect(host.textContent).toContain('aiAccess.code_NO_LEXICAL')
    expect(host.querySelector('a[href="/contents/c1"]')).not.toBeNull()
  })

  it('formats storage sizes', () => {
    expect(formatBytes(0, 'tr')).toBe('0 B')
    expect(formatBytes(2.1 * 1024 * 1024, 'tr')).toBe('2,1 MB')
  })
})

describe('content Markdown card', () => {
  const card = (props) => <MarkdownPanel className="" tenantId="t1" contentId="c1" revision="1" excluded={false} onExcludedChange={() => {}} canManageSettings {...props} />

  it('shows the address and loads the preview on request as plain text', async () => {
    api.getMarkdownStatus.mockResolvedValue({ state: 'ready', url: 'https://media.example/s/md/a.md', code: '', blocks: [] })
    api.getMarkdownText.mockResolvedValue('# <b>Başlık</b>')
    await show(card())
    expect(host.querySelector('a').href).toBe('https://media.example/s/md/a.md')
    expect(api.getMarkdownText).not.toHaveBeenCalled()
    await click('contentMarkdown.preview')
    expect(host.querySelector('pre').textContent).toBe('# <b>Başlık</b>')
  })

  it('offers a preview but no address while publishing is off', async () => {
    api.getMarkdownStatus.mockResolvedValue({ state: 'disabled', url: null, code: '', blocks: [] })
    await show(card())
    expect(host.querySelector('a').getAttribute('href')).toBe('/varliklar/ai-erisimi')
    expect(host.textContent).toContain('contentMarkdown.preview')
    expect(host.textContent).not.toContain('contentMarkdown.copy')
  })

  it('reports the exclusion choice and asks nothing for an unsaved content', async () => {
    const changed = vi.fn()
    await show(card({ contentId: null, onExcludedChange: changed }))
    await act(async () => host.querySelector('input[type=checkbox]').click())
    expect(changed).toHaveBeenCalledWith(true)
    expect(api.getMarkdownStatus).not.toHaveBeenCalled()
  })
})
