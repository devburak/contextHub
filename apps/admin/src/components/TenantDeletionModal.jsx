import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { tenantAPI } from '../lib/tenantAPI.js'
import { useApiError } from '../lib/useApiError.js'
import IdentityProof from './IdentityProof.jsx'

const INPUT_CLASS = 'mt-1 block w-full rounded-md border border-gray-300 px-3 py-2'

export default function TenantDeletionModal({ tenantId, preflight, onClose, onDeleted }) {
  const { t } = useTranslation()
  const describeError = useApiError()
  const [proof, setProof] = useState(null)
  const [confirmation, setConfirmation] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const confirmDeletion = async () => {
    setBusy(true)
    setError('')
    try {
      await tenantAPI.deleteTenant(tenantId, { ...proof, confirmation, reason, cancelAtPeriodEnd: false })
    } catch (err) {
      setError(describeError(err, 'tenantSettings.delete_failed'))
      setBusy(false)
      return
    }
    onDeleted()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="tenant-deletion-title" className="max-h-full w-full max-w-lg overflow-y-auto rounded-xl bg-white p-6 shadow-2xl">
        <h2 id="tenant-deletion-title" className="text-xl font-semibold text-gray-900">{t('tenantSettings.delete_modal_title')}</h2>
        <p className="mt-2 text-sm text-gray-600">
          {t('tenantSettings.delete_modal_desc', {
            days: preflight.retentionDays,
            content: preflight.impact?.content || 0,
            media: preflight.impact?.media || 0
          })}
        </p>
        <div className="mt-5 space-y-4">
          <IdentityProof action="tenant-delete" tenantId={tenantId} onChange={setProof} />
          <label className="block text-sm font-medium text-gray-700">
            {t('tenantSettings.delete_confirmation', { slug: preflight.tenant.slug })}
            <input type="text" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className={INPUT_CLASS} />
          </label>
          <label className="block text-sm font-medium text-gray-700">
            {t('tenantSettings.delete_reason')}
            <textarea rows="3" value={reason} onChange={(event) => setReason(event.target.value)} className={INPUT_CLASS} />
          </label>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" disabled={busy} onClick={onClose} className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700">
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={busy || !proof || confirmation !== preflight.tenant.slug}
            onClick={confirmDeletion}
            className="rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy ? t('common.deleting') : t('tenantSettings.delete_confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
