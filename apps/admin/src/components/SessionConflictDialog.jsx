import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useToast } from '../contexts/ToastContext.jsx'
import { checkSession } from '../lib/api.js'
import { getSessionConflict, subscribeSessionConflict } from '../lib/sessionGuard.js'

const primary = 'rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:opacity-50'
const secondary = 'rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50'

/** Loads the panel for the current session. Pages with unsaved work ask first. */
const openCurrentSession = () => window.location.assign('/')

/**
 * Shown when the shared session no longer matches this tab. The page behind it
 * stays mounted, so nothing written on it is lost.
 */
export default function SessionConflictDialog({ user, membership, onReturn, onSignIn }) {
  const { t } = useTranslation()
  const toast = useToast()
  const conflict = useSyncExternalStore(subscribeSessionConflict, getSessionConflict)
  const [setAside, setSetAside] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialogRef = useRef(null)
  const open = Boolean(conflict) && setAside !== conflict

  useEffect(() => { setError('') }, [conflict])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return undefined
    if (!dialog.open) dialog.showModal()

    // A page dialog that is open underneath would treat these clicks and keys as
    // its own and close, together with the form in it.
    const keepPageDialog = (event) => {
      if (event.type === 'keydown') {
        if (event.key !== 'Escape') return
        event.preventDefault()
        setSetAside(conflict)
      } else if (dialog.contains(event.target)) {
        event.preventDefault()
      }
    }
    const events = ['mousedown', 'click', 'keydown']
    events.forEach((name) => window.addEventListener(name, keepPageDialog, true))
    return () => {
      events.forEach((name) => window.removeEventListener(name, keepPageDialog, true))
      dialog.close()
    }
  }, [open, conflict])

  // The person may have signed in or switched back in another tab.
  useEffect(() => {
    if (!conflict) return undefined
    // Returning to a tab fires both events.
    let checking = false
    const recheck = async () => {
      if (checking || document.visibilityState !== 'visible') return
      checking = true
      await checkSession()
      checking = false
      if (!getSessionConflict()) toast.success(t('session.resumed'))
    }
    document.addEventListener('visibilitychange', recheck)
    window.addEventListener('focus', recheck)
    return () => {
      document.removeEventListener('visibilitychange', recheck)
      window.removeEventListener('focus', recheck)
    }
    // toast is a new object on every render of its provider.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflict, t])

  if (!conflict) return null

  const { type, session } = conflict
  const byAccount = type !== 'tenant'
  const expected = byAccount ? user?.email : membership?.tenant?.name || t('session.this_tenant')
  const current = type === 'account' ? session.user.email : session?.activeMembership?.tenant?.name
  const canReturn = type === 'tenant'
    && Boolean(membership)
    && session.memberships?.some(({ tenantId }) => tenantId === membership.tenantId)
  const names = { expected, current }

  const returnToTenant = async () => {
    setBusy(true)
    setError('')
    const returned = await onReturn(membership)
    setBusy(false)
    if (returned) toast.success(t('session.returned', names))
    else setError(t('session.return_failed', names))
  }

  const discard = {
    tenant: { label: current ? t('session.open_current', names) : t('session.open_panel'), run: openCurrentSession },
    account: { label: t('session.open_account', names), run: openCurrentSession },
    ended: { label: t('session.sign_in_here'), run: onSignIn },
  }[type]
  const body = type === 'tenant' && !current ? 'session.tenant_none_body' : `session.${type}_body`
  const hint = type === 'tenant' && !canReturn ? 'session.tenant_lost_hint' : `session.${type}_hint`

  if (!open) {
    return (
      <div role="status" className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <span>{t('session.banner')}</span>
        <button type="button" className="font-semibold underline" onClick={() => setSetAside(null)}>
          {t('session.show_options')}
        </button>
      </div>
    )
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="session-conflict-title"
      aria-describedby="session-conflict-body"
      className="m-auto w-full max-w-2xl rounded-xl bg-white p-6 text-left shadow-xl backdrop:bg-gray-900/50"
    >
      <h2 id="session-conflict-title" className="text-lg font-semibold text-gray-900">{t(`session.${type}_title`)}</h2>
      <div id="session-conflict-body" className="mt-3 space-y-3 break-words text-sm text-gray-700">
        <p>{t(body, names)}</p>
        <p>{t(hint, names)}</p>
        <p className="text-gray-500">{t('session.discard_hint', { action: discard.label })}</p>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button type="button" className={secondary} disabled={busy} onClick={() => setSetAside(conflict)}>
          {t('session.back_to_page')}
        </button>
        <button type="button" className={secondary} disabled={busy} onClick={discard.run}>
          {discard.label}
        </button>
        {canReturn && (
          <button type="button" autoFocus className={primary} disabled={busy} onClick={returnToTenant}>
            {busy ? t('session.returning') : t('session.return_to', names)}
          </button>
        )}
        {type === 'ended' && (
          <button type="button" autoFocus className={primary} onClick={() => window.open('/login', '_blank', 'noopener')}>
            {t('session.sign_in_new_tab')}
          </button>
        )}
      </div>
    </dialog>
  )
}
