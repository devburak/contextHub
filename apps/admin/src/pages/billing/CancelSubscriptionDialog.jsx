import { useEffect, useRef, useState } from 'react'
import { cancelSubscription } from '../../lib/api/billing.js'

const button = 'rounded-xl px-4 py-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--billing-accent)] disabled:cursor-not-allowed disabled:opacity-50'

export default function CancelSubscriptionDialog({ planName, online, t, onClose, onCanceled }) {
  const dialog = useRef(null)
  const mounted = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    mounted.current = true
    const node = dialog.current
    node?.showModal?.()
    return () => { mounted.current = false; node?.close?.() }
  }, [])

  const confirm = async () => {
    if (busy || !online) return
    setBusy(true); setError('')
    try {
      const result = await cancelSubscription()
      if (mounted.current) onCanceled(result)
    } catch (failure) {
      if (mounted.current) setError(failure.response?.data?.message || t('billing.cancel.error'))
    } finally { if (mounted.current) setBusy(false) }
  }

  return <dialog ref={dialog} aria-labelledby="cancel-subscription-title" onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }} className="m-auto w-[calc(100%-2rem)] max-w-xl rounded-2xl border border-[var(--billing-line)] bg-[var(--billing-surface)] p-6 text-[var(--billing-ink)] shadow-2xl backdrop:bg-black/60 sm:p-8">
    <h2 id="cancel-subscription-title" className="text-2xl font-semibold">{t('billing.cancel.title', { plan: planName })}</h2>
    <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-6 text-[var(--billing-muted)]">
      {['access', 'renewal', 'free', 'data', 'final'].map((key) => <li key={key}>{t(`billing.cancel.${key}`)}</li>)}
    </ul>
    {!online && <p role="status" className="mt-4 text-sm text-[var(--billing-warn)]">{t('billing.offline')}</p>}
    {error && <p role="alert" className="mt-4 text-sm text-[var(--billing-warn)]">{error}</p>}
    <button type="button" disabled={busy} onClick={onClose} className={`${button} mt-6 w-full bg-[var(--billing-accent)] text-white`}>{t('billing.cancel.keep')}</button>
    <button type="button" disabled={busy || !online} onClick={confirm} className={`${button} mt-3 w-full border border-[var(--billing-warn)] text-[var(--billing-warn)]`}>{t(busy ? 'billing.cancel.processing' : 'billing.cancel.confirm')}</button>
  </dialog>
}
