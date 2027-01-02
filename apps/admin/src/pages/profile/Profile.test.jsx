import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Profile from './Profile.jsx'
import { userAPI } from '../../lib/userAPI.js'
import { useAuth } from '../../contexts/AuthContext.jsx'

vi.mock('../../lib/api.js', () => ({
  apiClient: { defaults: { baseURL: '' }, get: vi.fn(async (url) => ({ data: url.endsWith('config') ? { enabled: true } : { linked: true } })), post: vi.fn() },
  mfaAPI: { settings: vi.fn(async () => ({ data: { available: true, enabled: false, methods: [] } })) },
  usersAPI: {}
}))
vi.mock('../../lib/userAPI.js', () => ({ userAPI: { getCurrentUser: vi.fn(), updateProfile: vi.fn(), changePassword: vi.fn(), leaveMembership: vi.fn() } }))
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: vi.fn() }))
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
const plugin = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('../../plugins/registry.jsx', () => ({
  adminPluginProfileTabs: [{
    id: 'extra', label: () => 'Extra', load: () => plugin.load(),
    Content: ({ data }) => `content ${data.value}`, Summary: ({ data }) => `summary ${data.value}`
  }]
}))
const t = (key) => key
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t, i18n: { language: 'tr' } }) }))

const memberships = [
  { id: 'm1', tenantId: 't1', tenant: { name: 'Sole' }, role: 'owner', ownerCount: 1, permissions: ['a'] },
  { id: 'm2', tenantId: 't2', tenant: { name: 'Shared' }, role: 'owner', ownerCount: 2, permissions: [] }
]
let container, root, client, auth, location
function Probe() { location = useLocation(); return null }
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  auth = { user: { id: 'u1' }, memberships, activeTenantId: 't1', permissions: Array.from({ length: 10 }, (_, i) => `p${i}`), logoutAll: vi.fn().mockResolvedValue(), logout: vi.fn(), updateUserProfile: vi.fn() }
  useAuth.mockReturnValue(auth)
  plugin.load.mockResolvedValue(null)
  userAPI.getCurrentUser.mockResolvedValue({ user: { firstName: 'Ada', lastName: 'Deniz', email: 'ada@example.com' }, allMemberships: memberships })
})
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); delete globalThis.ResizeObserver; delete globalThis.IS_REACT_ACT_ENVIRONMENT })
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
async function render(entry = '/profile') {
  await act(async () => { root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[entry]}><Profile /><Probe /></MemoryRouter></QueryClientProvider>) })
  await settle()
}
const selected = () => container.querySelector('[role=tab][aria-selected=true]').textContent
const button = (key, scope = document) => [...scope.querySelectorAll('button')].filter((item) => item.textContent === key)
const click = async (element) => { await act(async () => element.click()); await settle() }

describe('Profile tabs', () => {
  it('shows a plugin tab and its summary only when the plugin has data', async () => {
    await render('/profile?tab=extra')
    expect(container.textContent).not.toContain('Extra')
    expect(selected()).toBe('profile.tab_general')
    plugin.load.mockResolvedValue({ value: 7 })
    await act(async () => { await client.invalidateQueries({ queryKey: ['profile-tab'] }) })
    await settle()
    expect(selected()).toBe('Extra')
    expect(container.textContent).toContain('content 7')
    await click(container.querySelectorAll('[role=tab]')[3])
    expect(selected()).toContain('profile.memberships')
    await click(button('summary 7')[0])
    expect(location.hash).toBe('#extra')
  })
  it('hides a plugin tab that fails to load', async () => {
    plugin.load.mockRejectedValue(new Error('down'))
    await render('/profile#extra')
    expect(container.querySelectorAll('[role=tab]')).toHaveLength(3)
  })
  it('opens the security tab from the two-factor reminder link', async () => {
    await render('/profile#two-factor')
    expect(selected()).toBe('profile.security')
  })
  it('keeps the query and every panel mounted when the tab changes', async () => {
    await render('/profile?google=linked')
    expect(selected()).toBe('profile.tab_general')
    const mfa = container.querySelector('#two-factor')
    await click(container.querySelectorAll('[role=tab]')[1])
    expect([location.search, location.hash]).toEqual(['?google=linked', '#security'])
    expect(container.querySelector('#two-factor')).toBe(mfa)
  })
  it('does not reopen a dismissed forced password dialog on tab change', async () => {
    await render('/profile?forcePasswordChange=1')
    expect(document.querySelector('#current-password')).toBeTruthy()
    await click(button('common.cancel')[0])
    await click(container.querySelectorAll('[role=tab]')[2])
    expect(document.querySelector('#current-password')).toBeNull()
  })
  it('sends a sole owner to the transfer dialog and other owners to the leave dialog', async () => {
    await render('/profile#memberships')
    await click(button('profile.transfer_ownership')[0])
    expect(document.querySelector('#transfer-email')).toBeTruthy()
    await click(button('common.cancel')[0])
    await click(button('profile.leave_tenant')[0])
    expect(document.querySelector('#leave-password')).toBeTruthy()
  })
  it('asks before ending every session and expands the permission list', async () => {
    await render('/profile#security')
    await click(button('profile.logout_all')[0])
    expect(auth.logoutAll).not.toHaveBeenCalled()
    await click(button('profile.logout_all', document.querySelector('[role=dialog]'))[0])
    expect(auth.logoutAll).toHaveBeenCalledOnce()
    expect(container.textContent).not.toContain('p9')
    await click(button('profile.show_more_permissions')[0])
    expect(container.textContent).toContain('p9')
  })
})
