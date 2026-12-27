// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const roleAPI = vi.hoisted(() => ({ getRoles: vi.fn(), createRole: vi.fn(), updateRole: vi.fn() }))
vi.mock('../../lib/roleAPI.js', () => ({ roleAPI }))
vi.mock('react-i18next', () => {
  const t = (key) => key
  return { useTranslation: () => ({ t, i18n: { language: 'tr' } }) }
})
vi.mock('../../lib/useApiError.js', () => ({ useApiError: () => String }))
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ hasPermission: () => true }) }))
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
const { default: Roles } = await import('./Roles.jsx')

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let root, host
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
const click = async (target) => { await act(async () => target.click()); await settle() }
const button = (text) => [...host.querySelectorAll('button')].find((item) => item.textContent === text)
const checkbox = (text) => [...host.querySelectorAll('label')].find((item) => item.textContent === text)?.querySelector('input')

const designer = { id: '1', key: 'designer', name: 'Designer', description: '', level: 10, tenantId: 't', permissions: ['studio.view'] }

async function show(data) {
  roleAPI.getRoles.mockResolvedValue(data)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => root.render(<QueryClientProvider client={client}><Roles /></QueryClientProvider>))
  await settle()
}

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('Roles', () => {
  it('names the permissions of plugins and lets them be given to a role', async () => {
    await show({
      roles: [designer],
      extensionPermissions: [{
        plugin: 'studio',
        label: 'Studio',
        permissions: [{ key: 'studio.view', label: 'View the studio' }, { key: 'studio.publish', label: 'Publish from the studio' }],
      }],
    })
    expect(host.textContent).toContain('View the studio')

    await click(button('common.edit'))
    expect(checkbox('View the studio').checked).toBe(true)
    await click(checkbox('Publish from the studio'))
    roleAPI.updateRole.mockResolvedValue({})
    await click(button('common.save'))
    expect(roleAPI.updateRole).toHaveBeenCalledWith('1', expect.objectContaining({ permissions: ['studio.view', 'studio.publish'] }))
  })

  it('works with an API that does not list permissions of plugins', async () => {
    await show({ roles: [{ ...designer, permissions: ['content:view'] }] })
    expect(host.textContent).toContain('İçerikleri görüntüle')
  })
})
