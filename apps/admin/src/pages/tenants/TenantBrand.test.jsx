// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn() }))
vi.mock('../../lib/tenantAPI.js', () => ({ tenantAPI: api }))
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ activeTenantId: 't1', hasPermission: () => true, hasFeature: () => true }) }))
vi.mock('../../plugins/registry.jsx', () => ({ adminPluginTenantTabs: [] }))
vi.mock('../contents/components/MediaPickerModal.jsx', () => ({
  default: ({ isOpen, onSelect }) => isOpen && <button type="button" onClick={() => onSelect({ _id: 'm2', url: 'https://m.test/new.png' })}>pick</button>,
}))
vi.mock('react-i18next', () => {
  const t = (key) => key
  const i18n = { language: 'tr', exists: () => false }
  return { useTranslation: () => ({ t, i18n }) }
})
const { default: TenantBrand } = await import('./TenantBrand.jsx')

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const images = { logo: null, logoDark: 'gone', icon: null, favicon: null, shareImage: null }
const branding = {
  siteName: 'Eski', tagline: '', description: '', longDescription: '', logoUrl: 'https://old.test/logo.png', images,
  primaryColor: 'navy', secondaryColor: '', accentColor: '', headingFont: '', bodyFont: '', voice: '', socialLinks: [],
  organization: { legalName: '', email: '', phone: '', website: '', address: { street: '', city: '', region: '', postalCode: '', country: '' } },
}
const settings = { branding, brandImages: { logo: null, logoDark: null, icon: null, favicon: null, shareImage: null } }

let root, host
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
const field = (name) => document.getElementById(`brand-${name}`)
const button = (text) => [...host.querySelectorAll('button')].find((item) => item.textContent.startsWith(text))
const click = async (target) => { await act(async () => target.click()); await settle() }
const type = (name, value) => act(async () => {
  const target = field(name)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value').set.call(target, value)
  target.dispatchEvent(new Event(target.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
})

beforeEach(async () => {
  Object.values(api).forEach((mock) => mock.mockReset())
  api.getSettings.mockResolvedValue(settings)
  api.updateSettings.mockImplementation(async (payload) => ({ ...settings, ...payload }))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><TenantBrand /></MemoryRouter></QueryClientProvider>))
  await settle()
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('brand profile screen', () => {
  it('saves nested fields and links, and only the branding section', async () => {
    expect(button('common.save').disabled).toBe(true)
    await type('siteName', 'Yeni')
    await type('organization.address.country', 'TR')
    await click(button('brand.add_link'))
    await type('socialLinks.0.url', 'https://instagram.com/yeni')
    await click(button('common.save'))
    expect(api.updateSettings.mock.calls[0][0]).toEqual({ branding: {
      ...branding, siteName: 'Yeni', socialLinks: [{ platform: 'instagram', url: 'https://instagram.com/yeni' }],
      organization: { ...branding.organization, address: { ...branding.organization.address, country: 'TR' } },
    } })
    expect(button('common.save').disabled).toBe(true)
    expect(host.querySelector('[role=status]').textContent).toBe('common.saved')
  })

  it('shows the old logo address, links a chosen image and tells when a file is gone', async () => {
    const group = (name) => host.querySelector(`[aria-label="brand.image_${name}"]`)
    expect(group('logo').querySelector('img').src).toBe(branding.logoUrl)
    expect(group('logoDark').textContent).toContain('brand.image_missing')
    await click(field('images.logo'))
    await click(button('pick'))
    expect(group('logo').querySelector('img').src).toBe('https://m.test/new.png')
    await click(button('common.save'))
    expect(api.updateSettings.mock.calls[0][0].branding.images).toEqual({ ...images, logo: 'm2' })
  })

  it('marks the rejected field and keeps the typed values', async () => {
    api.updateSettings.mockRejectedValue({ response: { data: { error: 'InvalidBranding', field: 'accentColor', reason: 'color' } } })
    await type('accentColor', 'kırmızı')
    await click(button('common.save'))
    expect(field('accentColor').getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(field('accentColor'))
    expect(document.getElementById('brand-accentColor-info').textContent).toBe('brand.error_color')
    expect(field('accentColor').value).toBe('kırmızı')
    await type('accentColor', '#ff0000')
    expect(field('accentColor').getAttribute('aria-invalid')).toBe('false')
  })
})
