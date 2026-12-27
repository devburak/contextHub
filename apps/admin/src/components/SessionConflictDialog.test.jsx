import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n.js'
import { ToastProvider } from '../contexts/ToastContext.jsx'
import { reportSessionConflict, setSessionIdentity } from '../lib/sessionGuard.js'
import SessionConflictDialog from './SessionConflictDialog.jsx'

const membership = { tenantId: 'tenant-a', tenant: { name: 'Deniz' } }
const other = { tenantId: 'tenant-b', tenant: { name: 'Orman' } }
let root, container, onReturn, onSignIn

const button = (label) => [...container.querySelectorAll('button')].find(({ textContent }) => textContent === label)
const click = (label) => act(async () => button(label).click())

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true }
  HTMLDialogElement.prototype.close = function close() { this.open = false }
  await i18n.changeLanguage('en')
  setSessionIdentity({ userId: 'user-1', tenantId: 'tenant-a' })
  onReturn = vi.fn().mockResolvedValue(false)
  onSignIn = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => root.render(
    <ToastProvider>
      <SessionConflictDialog user={{ email: 'a@example.test' }} membership={membership} onReturn={onReturn} onSignIn={onSignIn} />
    </ToastProvider>,
  ))
})

afterEach(async () => {
  await act(async () => { setSessionIdentity(null); root.unmount() })
  container.remove()
  delete globalThis.IS_REACT_ACT_ENVIRONMENT
})

describe('SessionConflictDialog', () => {
  it('returns to the tenant of the page and says so when that fails', async () => {
    await act(async () => reportSessionConflict({
      user: { id: 'user-1' }, activeMembership: other, memberships: [membership, other],
    }))
    expect(container.querySelector('dialog').textContent).toContain('Another tab switched to Orman')
    await click('Return to Deniz')
    expect(onReturn).toHaveBeenCalledWith(membership)
    expect(container.querySelector('[role=alert]').textContent).toContain('Could not return to Deniz')
  })

  it('does not offer a tenant that the person can no longer open', async () => {
    await act(async () => reportSessionConflict({
      user: { id: 'user-1' }, activeMembership: other, memberships: [other],
    }))
    expect(button('Return to Deniz')).toBeUndefined()
  })

  it('can be put aside and opens again on the next save', async () => {
    await act(async () => reportSessionConflict(null))
    await click('Back to the page')
    expect(container.querySelector('dialog')).toBeNull()
    expect(container.querySelector('[role=status]').textContent).toContain('Saving is paused')
    await act(async () => reportSessionConflict(null, { prompt: true }))
    expect(container.querySelector('dialog')).not.toBeNull()
    expect(onSignIn).not.toHaveBeenCalled()
  })
})
