import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { userAPI } from '../lib/userAPI.js'
import { useApiError } from '../lib/useApiError.js'

const INPUT_CLASS = 'mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-700'

/**
 * Yıkıcı işlemlerden önce kimlik kanıtı: mevcut şifre ya da e-posta kodu.
 * Hangi yöntemin sunulacağına sunucu karar verir. `onChange`, istek gövdesine
 * eklenecek alanları ya da kanıt eksikse null alır.
 */
export default function IdentityProof({ action, tenantId, onChange }) {
  const { t } = useTranslation()
  const describeError = useApiError()
  const [options, setOptions] = useState(null)
  const [method, setMethod] = useState('password')
  const [password, setPassword] = useState('')
  const [challenge, setChallenge] = useState(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retryAt, setRetryAt] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const remaining = Math.max(0, Math.ceil((retryAt - now) / 1000))

  useEffect(() => {
    let active = true
    userAPI.getVerificationMethods()
      .then((data) => {
        if (!active) return
        setOptions(data)
        setMethod(data.methods[0])
      })
      .catch((err) => { if (active) setError(describeError(err)) })
    return () => { active = false }
    // Yalnızca açılışta sorulur; describeError dil değişince yenilenir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (retryAt <= Date.now()) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [retryAt])

  const report = (next) => {
    const value = { method, password, challenge, code, ...next }
    if (value.method === 'password') {
      onChange(value.password ? { currentPassword: value.password } : null)
    } else {
      onChange(value.challenge && /^\d{6}$/.test(value.code)
        ? { challengeToken: value.challenge.challengeToken, code: value.code }
        : null)
    }
  }

  const switchMethod = (next) => {
    setMethod(next)
    setError('')
    report({ method: next })
  }

  const waitFor = (seconds) => {
    setNow(Date.now())
    setRetryAt(Date.now() + seconds * 1000)
  }

  const sendCode = async () => {
    setBusy(true)
    setError('')
    try {
      const data = await userAPI.sendVerificationCode({ action, tenantId })
      setChallenge(data)
      setCode('')
      report({ challenge: data, code: '' })
      waitFor(data.retryAfterSeconds)
    } catch (err) {
      setError(describeError(err))
      if (err.response?.data?.retryAfterSeconds) waitFor(err.response.data.retryAfterSeconds)
    } finally {
      setBusy(false)
    }
  }

  if (!options) {
    return error
      ? <p role="alert" className="text-sm text-red-600">{error}</p>
      : <p className="text-sm text-gray-500">{t('common.loading')}</p>
  }

  return (
    <div className="space-y-3">
      {method === 'password' ? (
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-200">
          {t('profile.current_password')}
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => { setPassword(event.target.value); report({ password: event.target.value }) }}
            className={INPUT_CLASS}
          />
        </label>
      ) : (
        <>
          <p className="text-sm text-gray-600 dark:text-gray-300">
            {t(challenge ? 'profile.proof_code_sent' : 'profile.proof_code_intro', { email: options.maskedEmail })}
          </p>
          <button
            type="button"
            onClick={sendCode}
            disabled={busy || remaining > 0}
            className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200"
          >
            {remaining > 0
              ? t('profile.proof_resend_wait', { seconds: remaining })
              : t(challenge ? 'profile.proof_resend' : 'profile.proof_send')}
          </button>
          {challenge && (
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-200">
              {t('profile.proof_code_label')}
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(event) => {
                  const next = event.target.value.replace(/\D/g, '')
                  setCode(next)
                  report({ code: next })
                }}
                className={INPUT_CLASS}
              />
            </label>
          )}
        </>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {options.methods.length > 1 && (
        <button
          type="button"
          onClick={() => switchMethod(method === 'password' ? 'email_code' : 'password')}
          className="text-sm font-medium text-blue-600 hover:text-blue-700"
        >
          {t(method === 'password' ? 'profile.proof_use_code' : 'profile.proof_use_password')}
        </button>
      )}
    </div>
  )
}
