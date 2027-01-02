import { Fragment, useEffect, useState } from 'react'
import { Dialog, Transition } from '@headlessui/react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline'
import IdentityProof from './IdentityProof.jsx'

export default function DeleteAccountModal({
  isOpen,
  onClose,
  onConfirm,
  isDeleting,
  ownedTenants = [],
  accountTransfers = [],
  restorableTenants = [],
  pluginNotices = [],
  error = '',
  confirmationValue = ''
}) {
  const { t, i18n } = useTranslation()
  const hasOwnedTenants = ownedTenants.length > 0
  const [proof, setProof] = useState(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const [accepted, setAccepted] = useState([])
  const losesRestore = restorableTenants.length > 0
  const canConfirm = Boolean(proof)
    && (!losesRestore || acknowledged)
    && pluginNotices.every(({ revision }) => accepted.includes(revision))
    && confirmation.trim().toLowerCase() === confirmationValue.trim().toLowerCase()

  useEffect(() => {
    if (!isOpen) {
      setProof(null)
      setAcknowledged(false)
      setConfirmation('')
      setAccepted([])
    }
  }, [isOpen])

  return (
    <Transition.Root show={isOpen} as={Fragment}>
      <Dialog as="div" className="relative z-50" onClose={onClose}>
        <Transition.Child
          as={Fragment}
          enter="ease-out duration-300"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-in duration-200"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity" />
        </Transition.Child>

        <div className="fixed inset-0 z-10 overflow-y-auto">
          <div className="flex min-h-full items-end justify-center p-4 text-center sm:items-center sm:p-0">
            <Transition.Child
              as={Fragment}
              enter="ease-out duration-300"
              enterFrom="opacity-0 translate-y-4 sm:translate-y-0 sm:scale-95"
              enterTo="opacity-100 translate-y-0 sm:scale-100"
              leave="ease-in duration-200"
              leaveFrom="opacity-100 translate-y-0 sm:scale-100"
              leaveTo="opacity-0 translate-y-4 sm:translate-y-0 sm:scale-95"
            >
              <Dialog.Panel className="relative transform overflow-hidden rounded-lg bg-white dark:bg-gray-800 px-4 pb-4 pt-5 text-left shadow-xl transition-all sm:my-8 sm:w-full sm:max-w-lg sm:p-6">
                <div className="absolute right-0 top-0 pr-4 pt-4">
                  <button
                    type="button"
                    className="rounded-md bg-white dark:bg-gray-800 text-gray-400 hover:text-gray-500 dark:hover:text-gray-300"
                    onClick={onClose}
                  >
                    <span className="sr-only">{t('common.close')}</span>
                    <XMarkIcon className="h-6 w-6" aria-hidden="true" />
                  </button>
                </div>

                <div className="sm:flex sm:items-start">
                  <div className="mx-auto flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30 sm:mx-0 sm:h-10 sm:w-10">
                    <ExclamationTriangleIcon className="h-6 w-6 text-red-600 dark:text-red-400" aria-hidden="true" />
                  </div>
                  <div className="mt-3 text-center sm:ml-4 sm:mt-0 sm:text-left flex-1">
                    <Dialog.Title as="h3" className="text-lg font-semibold leading-6 text-gray-900 dark:text-white">
                      {t('profile.delete_account_title')}
                    </Dialog.Title>
                    
                    <div className="mt-4 space-y-4">
                      {hasOwnedTenants ? (
                        <>
                          <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-md p-4">
                            <div className="flex">
                              <div className="flex-shrink-0">
                                <ExclamationTriangleIcon className="h-5 w-5 text-yellow-400" aria-hidden="true" />
                              </div>
                              <div className="ml-3">
                                <h3 className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
                                  {t('profile.delete_owned_tenants_title')}
                                </h3>
                                <div className="mt-2 text-sm text-yellow-700 dark:text-yellow-300">
                                  <p className="mb-2">{t('profile.delete_owned_tenants_body')}</p>
                                  <ul className="list-disc list-inside space-y-1">
                                    {ownedTenants.map((tenant, index) => (
                                      <li key={index} className="font-medium">
                                        {tenant.name || tenant.tenant?.name || t('profile.unnamed_tenant')}
                                      </li>
                                    ))}
                                  </ul>
                                  <Link to="/varliklar" onClick={onClose} className="mt-3 inline-block font-semibold underline">
                                    {t('profile.delete_go_to_tenants')}
                                  </Link>
                                </div>
                              </div>
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-4">
                            <div className="flex">
                              <div className="flex-shrink-0">
                                <ExclamationTriangleIcon className="h-5 w-5 text-red-400" aria-hidden="true" />
                              </div>
                              <div className="ml-3">
                                <h3 className="text-sm font-medium text-red-800 dark:text-red-200">
                                  {t('profile.delete_warning_title')}
                                </h3>
                                <div className="mt-2 text-sm text-red-700 dark:text-red-300 space-y-2">
                                  <p>{t('profile.delete_warning_intro')}</p>
                                  <ul className="list-disc list-inside space-y-1">
                                    <li>{t('profile.delete_warning_personal_data')}</li>
                                    <li>{t('profile.delete_warning_memberships')}</li>
                                    <li>{t('profile.delete_warning_content')}</li>
                                    <li><strong>{t('profile.delete_warning_irreversible')}</strong></li>
                                  </ul>
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="bg-gray-50 dark:bg-gray-700/50 rounded-md p-4">
                            <p className="text-sm text-gray-600 dark:text-gray-300">
                              {t('profile.delete_backup_hint')}
                            </p>
                          </div>

                          {accountTransfers.length > 0 && (
                            <div className="rounded-md border border-blue-200 bg-blue-50 p-4 text-sm text-blue-800 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-200">
                              {t('profile.delete_billing_transfer', { count: accountTransfers.length })}
                            </div>
                          )}

                          {losesRestore && (
                            <div className="rounded-md border border-yellow-200 bg-yellow-50 p-4 text-sm text-yellow-800 dark:border-yellow-800 dark:bg-yellow-900/20 dark:text-yellow-200">
                              <p>{t('profile.delete_restore_loss_body')}</p>
                              <ul className="mt-2 list-inside list-disc font-medium">
                                {restorableTenants.map((tenant) => (
                                  <li key={tenant.tenantId}>
                                    {tenant.purgeAfter
                                      ? t('profile.delete_restore_loss_item', { name: tenant.name, date: new Date(tenant.purgeAfter).toLocaleDateString() })
                                      : tenant.name}
                                  </li>
                                ))}
                              </ul>
                              <label className="mt-3 flex items-start gap-2">
                                <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} className="mt-0.5 rounded border-gray-300" />
                                <span>{t('profile.delete_restore_loss_ack')}</span>
                              </label>
                            </div>
                          )}

                          {pluginNotices.map(({ plugin, revision, messages }) => {
                            const text = messages[i18n.language?.startsWith('en') ? 'en' : 'tr']
                            return (
                              <div key={plugin} className="rounded-md border border-yellow-200 bg-yellow-50 p-4 text-sm text-yellow-800 dark:border-yellow-800 dark:bg-yellow-900/20 dark:text-yellow-200">
                                <h4 className="font-semibold">{text.title}</h4>
                                {text.paragraphs.map((paragraph, index) => <p key={index} className="mt-2">{paragraph}</p>)}
                                <label className="mt-3 flex items-start gap-2 font-medium">
                                  <input
                                    type="checkbox"
                                    checked={accepted.includes(revision)}
                                    onChange={(event) => setAccepted((current) => (event.target.checked
                                      ? [...current, revision]
                                      : current.filter((item) => item !== revision)))}
                                    className="mt-0.5 rounded border-gray-300"
                                  />
                                  <span>{text.acknowledgement}</span>
                                </label>
                              </div>
                            )
                          })}

                          <div className="space-y-3">
                            <IdentityProof action="account-delete" onChange={setProof} />
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-200">
                              {t('profile.delete_confirmation_label', { value: confirmationValue })}
                              <input
                                type="text"
                                value={confirmation}
                                onChange={(event) => setConfirmation(event.target.value)}
                                className="mt-1 block w-full rounded-md border-gray-300 dark:border-gray-600 dark:bg-gray-700"
                              />
                            </label>
                            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-6 sm:flex sm:flex-row-reverse gap-3">
                  {hasOwnedTenants ? (
                    <button
                      type="button"
                      className="inline-flex w-full justify-center rounded-md bg-gray-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-gray-500 sm:w-auto"
                      onClick={onClose}
                    >
                      {t('profile.understood')}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="inline-flex w-full justify-center rounded-md bg-red-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-red-500 disabled:opacity-50 disabled:cursor-not-allowed sm:w-auto"
                        onClick={() => onConfirm({
                          ...proof,
                          confirmation,
                          ...(losesRestore ? { acknowledgeRestoreLoss: true } : {}),
                          ...(pluginNotices.length ? { acknowledgedNotices: pluginNotices.map(({ revision }) => revision) } : {})
                        })}
                        disabled={isDeleting || !canConfirm}
                      >
                        {isDeleting ? (
                          <>
                            <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                            </svg>
                            {t('common.deleting')}
                          </>
                        ) : (
                          t('profile.delete_account_confirm')
                        )}
                      </button>
                      <button
                        type="button"
                        className="mt-3 inline-flex w-full justify-center rounded-md bg-white dark:bg-gray-700 px-3 py-2 text-sm font-semibold text-gray-900 dark:text-white shadow-sm ring-1 ring-inset ring-gray-300 dark:ring-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600 sm:mt-0 sm:w-auto"
                        onClick={onClose}
                        disabled={isDeleting}
                      >
                        {t('common.cancel')}
                      </button>
                    </>
                  )}
                </div>
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </div>
      </Dialog>
    </Transition.Root>
  )
}
