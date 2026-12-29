import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { userAPI } from '../lib/userAPI.js'
import { useApiError } from '../lib/useApiError.js'
import IdentityProof from './IdentityProof.jsx'

const INPUT_CLASS = 'mt-1 block w-full rounded-md border border-gray-300 px-3 py-2'

export default function ChangeEmailModal({ onClose, onChanged }) {
  const { t } = useTranslation()
  const describeError = useApiError()
  const [newEmail, setNewEmail] = useState('')
  const [proof, setProof] = useState(null)
  const [challenge, setChallenge] = useState(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ready = challenge ? /^\d{6}$/.test(code) : Boolean(proof && newEmail.trim())

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    let result
    try {
      if (challenge) {
        result = await userAPI.confirmEmailChange({
          newEmail: newEmail.trim(), challengeToken: challenge.challengeToken, code
        })
      } else {
        setChallenge(await userAPI.requestEmailChange({ ...proof, newEmail: newEmail.trim() }))
      }
    } catch (err) {
      setError(describeError(err))
    }
    setBusy(false)
    if (result) onChanged(result)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <form onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="change-email-title" className="max-h-full w-full max-w-md overflow-y-auto rounded-xl bg-white p-6 shadow-2xl">
        <h2 id="change-email-title" className="text-xl font-semibold text-gray-900">{t('profile.email_change_title')}</h2>
        <div className="mt-4 space-y-4">
          {challenge ? (
            <>
              <p className="text-sm text-gray-600">{t('profile.proof_code_sent', { email: newEmail.trim() })}</p>
              <label className="block text-sm font-medium text-gray-700">
                {t('profile.proof_code_label')}
                <input
                  key="new-address-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                  className={INPUT_CLASS}
                />
              </label>
              <p className="text-xs text-gray-500">{t('profile.email_change_cancel_hint')}</p>
            </>
          ) : (
            <>
              <p className="text-sm text-gray-600">{t('profile.email_change_intro')}</p>
              <label className="block text-sm font-medium text-gray-700">
                {t('profile.email_change_new')}
                <input type="email" required value={newEmail} onChange={(event) => setNewEmail(event.target.value)} className={INPUT_CLASS} />
              </label>
              <IdentityProof action="email-change" onChange={setProof} />
            </>
          )}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" disabled={busy} onClick={onClose} className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700">
            {t('common.cancel')}
          </button>
          <button type="submit" disabled={busy || !ready} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {t(challenge ? 'profile.email_change_confirm' : 'profile.email_change_continue')}
          </button>
        </div>
      </form>
    </div>
  )
}
