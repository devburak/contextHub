import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChangeEmailModal from './ChangeEmailModal.jsx'
import DeleteAccountModal from './DeleteAccountModal.jsx'
import IdentityProof from './IdentityProof.jsx'
import { userAPI } from '../lib/userAPI.js'

vi.mock('../lib/userAPI.js', () => ({ userAPI: { getVerificationMethods: vi.fn(), sendVerificationCode: vi.fn(), requestEmailChange: vi.fn(), confirmEmailChange: vi.fn() } }))
vi.mock('../lib/useApiError.js', () => {
  const describeError = (error) => error.response?.data?.error || 'unknown'
  return { useApiError: () => describeError }
})
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key, i18n: { language: 'tr' } }) }))

const TOKEN = 'a'.repeat(43)
let container, root
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.resetAllMocks()
  userAPI.sendVerificationCode.mockResolvedValue({ challengeToken: TOKEN, retryAfterSeconds: 60 })
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  delete globalThis.IS_REACT_ACT_ENVIRONMENT
})

const render = (node) => act(async () => root.render(node))
const button = (text) => [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === text)
const click = (element) => act(async () => element.click())
const type = (element, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
})

describe('identity proof', () => {
  it('offers only the e-mail code when the account has no password', async () => {
    userAPI.getVerificationMethods.mockResolvedValue({ methods: ['email_code'], maskedEmail: 'o***@example.test' })
    const onChange = vi.fn()
    await render(<IdentityProof action="tenant-delete" tenantId="t1" onChange={onChange} />)
    expect(document.querySelector('input[type=password]')).toBeNull()
    expect(button('profile.proof_use_password')).toBeUndefined()

    await click(button('profile.proof_send'))
    expect(userAPI.sendVerificationCode).toHaveBeenCalledWith({ action: 'tenant-delete', tenantId: 't1' })
    expect(button('profile.proof_resend_wait').disabled).toBe(true)
    const input = document.querySelector('input[autocomplete="one-time-code"]')
    await type(input, '12345')
    expect(onChange).toHaveBeenLastCalledWith(null)
    await type(input, '123456')
    expect(onChange).toHaveBeenLastCalledWith({ challengeToken: TOKEN, code: '123456' })
  })

  it('lets a legacy Google account switch between password and code', async () => {
    userAPI.getVerificationMethods.mockResolvedValue({ methods: ['password', 'email_code'], maskedEmail: 'o***@example.test' })
    const onChange = vi.fn()
    await render(<IdentityProof action="account-delete" onChange={onChange} />)
    await type(document.querySelector('input[type=password]'), 'secret')
    expect(onChange).toHaveBeenLastCalledWith({ currentPassword: 'secret' })
    await click(button('profile.proof_use_code'))
    expect(onChange).toHaveBeenLastCalledWith(null)
    expect(button('profile.proof_send')).toBeTruthy()
  })

  it('shows why a code could not be sent and honours the server wait', async () => {
    userAPI.getVerificationMethods.mockResolvedValue({ methods: ['email_code'], maskedEmail: 'o***@example.test' })
    userAPI.sendVerificationCode.mockRejectedValue({ response: { data: { error: 'AccountProofResendLimited', retryAfterSeconds: 30 } } })
    await render(<IdentityProof action="account-delete" onChange={vi.fn()} />)
    await click(button('profile.proof_send'))
    expect(document.querySelector('[role=alert]').textContent).toBe('AccountProofResendLimited')
    expect(button('profile.proof_resend_wait').disabled).toBe(true)
  })
})

describe('account deletion window', () => {
  const open = (props) => render(
    <MemoryRouter>
      <DeleteAccountModal isOpen onClose={vi.fn()} onConfirm={vi.fn()} confirmationValue="o@example.test" {...props} />
    </MemoryRouter>
  )

  it('requires accepting the loss of restorable tenants', async () => {
    userAPI.getVerificationMethods.mockResolvedValue({ methods: ['password'], maskedEmail: 'o***@example.test' })
    const onConfirm = vi.fn()
    await open({ onConfirm, restorableTenants: [{ tenantId: 't1', name: 'Acme', purgeAfter: null }] })
    await type(document.querySelector('input[type=password]'), 'secret')
    await type(document.querySelector('input[type=text]'), 'o@example.test')
    const confirm = button('profile.delete_account_confirm')
    expect(confirm.disabled).toBe(true)
    await click(document.querySelector('input[type=checkbox]'))
    expect(confirm.disabled).toBe(false)
    await click(confirm)
    expect(onConfirm).toHaveBeenCalledWith({ currentPassword: 'secret', confirmation: 'o@example.test', acknowledgeRestoreLoss: true })
  })

  it('asks for each notice of a plugin again when its text changed', async () => {
    userAPI.getVerificationMethods.mockResolvedValue({ methods: ['password'], maskedEmail: 'o***@example.test' })
    const text = { title: 'Credits', paragraphs: ['You lose 10 credits.'], acknowledgement: 'I accept.' }
    const notice = (revision) => ({ plugin: 'wallet', revision, messages: { tr: text, en: text } })
    const onConfirm = vi.fn()
    await open({ onConfirm, pluginNotices: [notice('r1')] })
    await type(document.querySelector('input[type=password]'), 'secret')
    await type(document.querySelector('input[type=text]'), 'o@example.test')
    const confirm = button('profile.delete_account_confirm')
    expect(document.body.textContent).toContain('You lose 10 credits.')
    expect(confirm.disabled).toBe(true)
    await click(document.querySelector('input[type=checkbox]'))
    await click(confirm)
    expect(onConfirm).toHaveBeenCalledWith({ currentPassword: 'secret', confirmation: 'o@example.test', acknowledgedNotices: ['r1'] })
    await open({ onConfirm, pluginNotices: [notice('r2')] })
    expect(button('profile.delete_account_confirm').disabled).toBe(true)
  })

  it('points a blocked owner to the tenant list instead of asking for proof', async () => {
    await open({ ownedTenants: [{ name: 'Acme' }] })
    expect(document.querySelector('a').getAttribute('href')).toBe('/varliklar')
    expect(userAPI.getVerificationMethods).not.toHaveBeenCalled()
  })
})

describe('e-mail change window', () => {
  it('changes the address only after the code from the new address', async () => {
    userAPI.getVerificationMethods.mockResolvedValue({ methods: ['password'], maskedEmail: 'o***@example.test' })
    userAPI.requestEmailChange.mockResolvedValue({ challengeToken: TOKEN })
    userAPI.confirmEmailChange
      .mockRejectedValueOnce({ response: { data: { error: 'AccountProofCodeInvalid' } } })
      .mockResolvedValueOnce({ email: 'new@example.test', signedOut: false })
    const onChanged = vi.fn()
    await render(<ChangeEmailModal onClose={vi.fn()} onChanged={onChanged} />)
    await type(document.querySelector('input[type=email]'), 'new@example.test')
    await type(document.querySelector('input[type=password]'), 'secret')
    await click(button('profile.email_change_continue'))
    expect(userAPI.requestEmailChange).toHaveBeenCalledWith({ currentPassword: 'secret', newEmail: 'new@example.test' })
    expect(onChanged).not.toHaveBeenCalled()

    await type(document.querySelector('input[autocomplete="one-time-code"]'), '123456')
    await click(button('profile.email_change_confirm'))
    expect(document.querySelector('[role=alert]').textContent).toBe('AccountProofCodeInvalid')
    await click(button('profile.email_change_confirm'))
    expect(userAPI.confirmEmailChange).toHaveBeenLastCalledWith({ newEmail: 'new@example.test', challengeToken: TOKEN, code: '123456' })
    expect(onChanged).toHaveBeenCalledWith({ email: 'new@example.test', signedOut: false })
  })
})
