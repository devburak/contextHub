import { useId } from 'react'
import { Dialog } from '@headlessui/react'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { useTranslation } from 'react-i18next'

const BUTTON = 'inline-flex items-center justify-center rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50'
export const PRIMARY_BUTTON = `${BUTTON} bg-blue-600 text-white hover:bg-blue-700 focus-visible:ring-blue-500`
export const SECONDARY_BUTTON = `${BUTTON} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 focus-visible:ring-blue-500`
export const DANGER_BUTTON = `${BUTTON} bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-500`
export const DANGER_OUTLINE_BUTTON = `${BUTTON} border border-red-200 bg-white text-red-700 hover:bg-red-50 focus-visible:ring-red-500`
export const INPUT = 'block w-full rounded-lg px-3 py-2 text-sm'
export const LABEL = 'mb-1 block text-sm font-medium text-gray-700'
export const BADGE = 'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium'

export function ProfileCard({ id, title, description, aside, className = '', bodyClassName = 'space-y-4 p-5', children }) {
  const titleId = useId()
  return (
    <section id={id} aria-labelledby={titleId} className={`overflow-hidden rounded-xl border border-gray-200 bg-white ${className}`}>
      <div className="flex items-start justify-between gap-3 border-b border-gray-200 bg-gray-50 px-5 py-3.5">
        <div className="min-w-0">
          <h2 id={titleId} className="text-sm font-semibold text-gray-900">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-gray-500">{description}</p>}
        </div>
        {aside}
      </div>
      <div className={bodyClassName}>{children}</div>
    </section>
  )
}

export function ProfileDialog({ open, onClose, onSubmit, busy, submitDisabled, danger, title, description, submitLabel, children }) {
  const { t } = useTranslation()
  const close = () => { if (!busy) onClose() }
  return (
    <Dialog open={open} onClose={close} className="relative z-50">
      <div className="fixed inset-0 bg-black/40" aria-hidden="true" />
      <div className="fixed inset-0 overflow-y-auto">
        <div className="flex min-h-full items-center justify-center p-4">
          <Dialog.Panel className="w-full max-w-md overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl">
            <form onSubmit={onSubmit}>
              <div className="flex items-center justify-between gap-3 border-b border-gray-200 bg-gray-50 px-5 py-3.5">
                <Dialog.Title className="text-sm font-bold text-gray-900">{title}</Dialog.Title>
                <button type="button" onClick={close} disabled={busy} aria-label={t('common.close')} className="rounded-md p-1 text-gray-500 hover:bg-gray-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                  <XMarkIcon className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div className="space-y-4 p-5">
                <Dialog.Description className="text-sm text-gray-600">{description}</Dialog.Description>
                {children}
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-gray-200 bg-gray-50 px-5 py-3">
                <button type="button" onClick={close} disabled={busy} className={SECONDARY_BUTTON}>{t('common.cancel')}</button>
                <button type="submit" disabled={busy || submitDisabled} className={danger ? DANGER_BUTTON : PRIMARY_BUTTON}>{submitLabel}</button>
              </div>
            </form>
          </Dialog.Panel>
        </div>
      </div>
    </Dialog>
  )
}
