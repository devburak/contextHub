import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { apiClient } from '../../lib/api.js'
import { userAPI } from '../../lib/userAPI.js'
import { useApiError } from '../../lib/useApiError.js'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { PERMISSION_LABELS } from '../../constants/permissionLabels.js'
import MfaSettings from '../../components/MfaSettings.jsx'
import ChangeEmailModal from '../../components/ChangeEmailModal.jsx'
import DeleteAccountModal from '../../components/DeleteAccountModal.jsx'
import LanguageSwitcher from '../../components/LanguageSwitcher.jsx'
import GoogleIcon from '../../components/GoogleIcon.jsx'
import { Dialog } from '@headlessui/react'
import { InformationCircleIcon } from '@heroicons/react/24/outline'
import { PASSWORD_MIN_LENGTH } from '../../lib/passwordPolicy.js'

export default function Profile() {
  const toast = useToast()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const describeError = useApiError()
  const { user, updateUserProfile, roleMeta, permissions, logout, logoutAll, memberships } = useAuth()
  const location = useLocation()
  const [googleEnabled, setGoogleEnabled] = useState(false)
  const [googleLinked, setGoogleLinked] = useState(null)
  const [showGoogleUnlink, setShowGoogleUnlink] = useState(false)
  const [googlePassword, setGooglePassword] = useState('')
  const [googleUnlinkBusy, setGoogleUnlinkBusy] = useState(false)
  useEffect(() => {
    let active = true
    Promise.all([apiClient.get('/auth/google/config'), apiClient.get('/auth/google/status')])
      .then(([config, status]) => { if (active) { setGoogleEnabled(config.data.enabled); setGoogleLinked(status.data.linked) } })
      .catch(() => {})
    return () => { active = false }
  }, [location.search])
  async function unlinkGoogle(event) {
    event.preventDefault()
    setGoogleUnlinkBusy(true)
    try {
      await apiClient.post('/auth/google/unlink', { currentPassword: googlePassword })
      setGoogleLinked(false)
      setShowGoogleUnlink(false)
      setGooglePassword('')
      toast.success(t('auth.google_unlinked'))
      navigate('/profile', { replace: true })
    } catch (error) {
      toast.error(error.response?.data?.error === 'GoogleUnlinkPasswordRequired' ? t('auth.google_unlink_password_error') : t('auth.google_unlink_failed'))
    } finally { setGoogleUnlinkBusy(false) }
  }
  const [isDeleting, setIsDeleting] = useState(false)
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [deletionPreflight, setDeletionPreflight] = useState(null)
  const [deletionError, setDeletionError] = useState('')
  const [showEmailModal, setShowEmailModal] = useState(false)

  // Görevi bırakma state'leri
  const [leavingMembership, setLeavingMembership] = useState(null)
  const [showPasswordModal, setShowPasswordModal] = useState(false)
  const [showTransferModal, setShowTransferModal] = useState(false)
  const [password, setPassword] = useState('')
  const [transferEmail, setTransferEmail] = useState('')
  const [isProcessing, setIsProcessing] = useState(false)

  // Şifre değiştirme state'leri
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [isChangingPassword, setIsChangingPassword] = useState(false)
  const [isLoggingOutAll, setIsLoggingOutAll] = useState(false)

  const { data, isLoading } = useQuery({
    queryKey: ['currentUser'],
    queryFn: userAPI.getCurrentUser
  })

  // Debug için
  useEffect(() => {
    if (data) {
      console.log('Profile data:', data)
      console.log('All memberships:', data.allMemberships)
    }
  }, [data])

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const force = params.get('forcePasswordChange') === '1'

    if (force || user?.mustChangePassword) {
      setShowChangePasswordModal(true)
    }
  }, [location.search, user?.mustChangePassword])

  const profile = data?.user
  const currentMembership = data?.currentMembership

  const { register, handleSubmit, reset, formState } = useForm({
    defaultValues: {
      firstName: '',
      lastName: ''
    }
  })

  useEffect(() => {
    if (profile) {
      reset({
        firstName: profile.firstName || '',
        lastName: profile.lastName || ''
      })
    }
  }, [profile, reset])

  const onSubmit = async (values) => {
    try {
      const response = await userAPI.updateProfile(values)
      const updatedUser = {
        ...(profile || {}),
        ...response.user
      }
      updateUserProfile(updatedUser)
      await queryClient.invalidateQueries({ queryKey: ['currentUser'] })
      toast.success(t('profile.save_success'))
    } catch (error) {
      toast.error(describeError(error, 'profile.save_error'))
    }
  }

  const handleEmailChanged = async ({ email, signedOut }) => {
    setShowEmailModal(false)
    toast.success(t('profile.email_change_success'))
    if (signedOut) {
      logout()
      navigate('/auth/login')
      return
    }
    updateUserProfile({ ...(profile || {}), email })
    await queryClient.invalidateQueries({ queryKey: ['currentUser'] })
  }

  const handleDeleteAccount = async () => {
    try {
      const preflight = await userAPI.getAccountDeletionPreflight()
      setDeletionPreflight(preflight)
      setDeletionError('')
      setShowDeleteModal(true)
    } catch (error) {
      toast.error(describeError(error, 'profile.delete_account_error'))
    }
  }

  const confirmDeleteAccount = async (credentials) => {
    setIsDeleting(true)
    setDeletionError('')
    try {
      await userAPI.deleteAccount(credentials)
      toast.success(t('profile.delete_account_success'))
      setTimeout(() => {
        logout()
        navigate('/auth/login')
      }, 1500)
    } catch (error) {
      // Pencere açık kalır: kapanırsa gönderilmiş e-posta kodu boşa gider.
      setDeletionError(describeError(error, 'profile.delete_account_error'))
      // What would be lost changed while the window was open: show it again.
      const pluginNotices = error.response?.data?.details?.pluginNotices
      if (pluginNotices) setDeletionPreflight((current) => ({ ...current, pluginNotices }))
      setIsDeleting(false)
    }
  }

  const handleLeaveMembership = (membership, hasOtherOwners) => {
    const isOwner = membership.role === 'owner'
    
    // Eğer sahip değilse direkt şifre modal aç
    if (!isOwner) {
      setLeavingMembership(membership)
      setShowPasswordModal(true)
      return
    }
    
    // Eğer sahipse ve başka sahip varsa direkt şifre modal aç
    if (isOwner && hasOtherOwners) {
      setLeavingMembership(membership)
      setShowPasswordModal(true)
      return
    }
    
    // Eğer sahipse ve başka sahip yoksa transfer modal aç
    if (isOwner && !hasOtherOwners) {
      setLeavingMembership(membership)
      setShowTransferModal(true)
      return
    }
  }

  const handlePasswordSubmit = async () => {
    if (!password.trim()) {
      toast.error(t('profile.password_required'))
      return
    }

    setIsProcessing(true)
    try {
      // Şifre doğrulama ve üyelikten ayrılma
      await userAPI.leaveMembership(leavingMembership.id, { password })
      
      toast.success(t('profile.leave_tenant_success', {
        name: leavingMembership.tenant?.name || t('profile.tenant_fallback')
      }))
      
      // Veriyi yenile
      await queryClient.invalidateQueries({ queryKey: ['currentUser'] })
      
      // Modal'ı kapat ve state'i temizle
      setShowPasswordModal(false)
      setPassword('')
      setLeavingMembership(null)
    } catch (error) {
      toast.error(describeError(error, 'profile.action_failed'))
    } finally {
      setIsProcessing(false)
    }
  }

  const handleTransferSubmit = async () => {
    if (!transferEmail.trim()) {
      toast.error(t('profile.transfer_email_required'))
      return
    }

    if (!password.trim()) {
      toast.error(t('profile.password_required'))
      return
    }

    setIsProcessing(true)
    try {
      // Sahiplik devri talebi gönder
      await userAPI.requestOwnershipTransfer(leavingMembership.tenantId, {
        email: transferEmail,
        password
      })
      
      toast.success(t('profile.transfer_request_sent', { email: transferEmail }))
      
      // Modal'ı kapat ve state'i temizle
      setShowTransferModal(false)
      setTransferEmail('')
      setPassword('')
      setLeavingMembership(null)
    } catch (error) {
      toast.error(describeError(error, 'profile.action_failed'))
    } finally {
      setIsProcessing(false)
    }
  }

  const closeModals = () => {
    setShowPasswordModal(false)
    setShowTransferModal(false)
    setShowChangePasswordModal(false)
    setPassword('')
    setTransferEmail('')
    setLeavingMembership(null)
    setCurrentPassword('')
    setNewPassword('')
    setConfirmPassword('')
  }

  const handleChangePassword = async () => {
    if (!currentPassword.trim()) {
      toast.error(t('profile.current_password_required'))
      return
    }
    if (!newPassword.trim()) {
      toast.error(t('profile.new_password_required'))
      return
    }
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      toast.error(t('validation.min_length', { count: PASSWORD_MIN_LENGTH }))
      return
    }
    if (newPassword !== confirmPassword) {
      toast.error(t('validation.passwords_match'))
      return
    }

    setIsChangingPassword(true)
    try {
      await userAPI.changePassword({
        currentPassword,
        newPassword
      })
      toast.success(t('profile.password_success'))
      if (profile) {
        updateUserProfile({ ...profile, mustChangePassword: false })
      }
      closeModals()
    } catch (error) {
      toast.error(describeError(error, 'profile.password_error'))
    } finally {
      setIsChangingPassword(false)
    }
  }

  const handleLogoutAll = async () => {
    if (!window.confirm(t('profile.logout_all_confirm'))) {
      return
    }

    setIsLoggingOutAll(true)
    try {
      await logoutAll()
      navigate('/login', { replace: true })
    } catch (error) {
      toast.error(describeError(error, 'profile.logout_all_error'))
      setIsLoggingOutAll(false)
    }
  }

  const renderPermissions = (list = []) => {
    if (!list.length) {
      return <p className="text-sm text-gray-500">{t('profile.no_permissions')}</p>
    }

    return (
      <div className="flex flex-wrap gap-2">

        {list.map((permission, index) => (
          <span
            key={`${permission}-${index}`}
            className="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700"
          >
            {PERMISSION_LABELS[permission] || permission}
          </span>
        ))}
      </div>
    )
  }

  return (
    <div className="px-4 sm:px-6 lg:px-8">
      <Dialog open={showGoogleUnlink} onClose={() => { if (!googleUnlinkBusy) { setShowGoogleUnlink(false); setGooglePassword('') } }} className="relative z-50">
        <div className="fixed inset-0 bg-black/30" aria-hidden="true" />
        <div className="fixed inset-0 flex items-center justify-center p-4">
          <Dialog.Panel className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-gray-900">{t('auth.google_unlink')}</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-gray-600">{t('auth.google_unlink_description')}</Dialog.Description>
            <form onSubmit={unlinkGoogle} className="mt-4 space-y-4">
              <label className="block text-sm font-medium text-gray-700" htmlFor="google-unlink-password">{t('profile.current_password')}</label>
              <input id="google-unlink-password" type="password" autoComplete="current-password" required value={googlePassword} onChange={event => setGooglePassword(event.target.value)}
                className="block w-full rounded-md border border-gray-300 px-3 py-2 focus:border-blue-500 focus:outline-none focus:ring-blue-500" />
              <div className="flex justify-end gap-3">
                <button type="button" disabled={googleUnlinkBusy} onClick={() => { setShowGoogleUnlink(false); setGooglePassword('') }} className="rounded-md border border-gray-300 px-3 py-2 text-sm">{t('common.cancel')}</button>
                <button type="submit" disabled={googleUnlinkBusy} className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">{t('auth.google_unlink')}</button>
              </div>
            </form>
          </Dialog.Panel>
        </div>
      </Dialog>
      <div className="max-w-4xl">
        <div className="border-b border-gray-200 pb-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h1 className="text-2xl font-semibold text-gray-900">{t('profile.title')}</h1>
            {googleEnabled && <div className="flex items-center gap-2">
              {googleLinked ? <button type="button" onClick={() => { setGooglePassword(''); setShowGoogleUnlink(true) }}
                className="inline-flex items-center gap-2 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-900 shadow-sm hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2">
                <GoogleIcon />{t('auth.google_unlink')}
              </button> : <a className="inline-flex items-center gap-2 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-900 shadow-sm hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
                href={`${apiClient.defaults.baseURL}/auth/google/start?mode=link`}>
                <GoogleIcon />
                {t('auth.google_link')}
              </a>}
              <span className="group relative inline-flex">
                <button type="button" aria-label={t('auth.google_link_info')} aria-describedby="google-link-info"
                  className="rounded-full p-1 text-gray-500 hover:text-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-500">
                  <InformationCircleIcon aria-hidden="true" className="h-5 w-5" />
                </button>
                <span id="google-link-info" role="tooltip" className="invisible absolute right-0 top-full z-10 mt-2 w-64 rounded-md bg-gray-900 px-3 py-2 text-sm text-white shadow-lg group-hover:visible group-focus-within:visible">
                  {t('auth.google_link_info')}
                </span>
              </span>
            </div>}
          </div>
          <p className="mt-1 text-sm text-gray-500">{t('profile.description')}</p>
          {new URLSearchParams(location.search).get('google') === 'linked' && <p role="status" className="mt-3 text-sm text-green-700">{t('auth.google_linked')}</p>}
          {new URLSearchParams(location.search).get('googleError') && <p role="alert" className="mt-3 text-sm text-red-700">{t('auth.google_failed')}</p>}
        </div>

        <div className="mt-8 grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <div className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-200 bg-gray-50 px-4 py-3">
                <h2 className="text-sm font-medium text-gray-700">{t('profile.personal_info')}</h2>
              </div>

              {isLoading ? (
                <div className="p-6 text-sm text-gray-500">{t('common.loading')}</div>
              ) : (
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-6 p-6">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-sm font-medium text-gray-700">{t('profile.first_name')}</label>
                      <input
                        type="text"
                        {...register('firstName', { required: true })}
                        className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700">{t('profile.last_name')}</label>
                      <input
                        type="text"
                        {...register('lastName', { required: true })}
                        className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="profile-email" className="block text-sm font-medium text-gray-700">{t('profile.email')}</label>
                    <div className="mt-1 flex gap-2">
                      <input
                        id="profile-email"
                        type="email"
                        readOnly
                        value={profile?.email || ''}
                        className="block w-full rounded-md border border-gray-300 bg-gray-50 px-3 py-2 text-gray-600 shadow-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowEmailModal(true)}
                        className="shrink-0 rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                      >
                        {t('profile.email_change')}
                      </button>
                    </div>
                  </div>

                  <div className="flex justify-end gap-3 border-t border-gray-100 pt-4">
                    <button
                      type="submit"
                      disabled={formState.isSubmitting || !formState.isDirty}
                      className="inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
                    >
                      {formState.isSubmitting ? t('profile.saving') : t('common.save_changes')}
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Şifre Değiştir Bölümü */}
            <div className="mt-6 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-200 bg-gray-50 px-4 py-3">
                <h2 className="text-sm font-medium text-gray-700">{t('profile.change_password')}</h2>
              </div>
              <div className="p-6">
                <p className="text-sm text-gray-600">
                  {t('profile.change_password_description')}
                </p>
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => setShowChangePasswordModal(true)}
                    className="inline-flex items-center rounded-md bg-gray-100 px-4 py-2 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-500"
                  >
                    <svg className="-ml-0.5 mr-1.5 h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
                    </svg>
                    {t('profile.change_password')}
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-6 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-200 bg-gray-50 px-4 py-3">
                <h2 className="text-sm font-medium text-gray-700">{t('profile.active_sessions')}</h2>
              </div>
              <div className="p-6">
                <p className="text-sm text-gray-600">
                  {t('profile.active_sessions_description')}
                </p>
                <button
                  type="button"
                  onClick={handleLogoutAll}
                  disabled={isLoggingOutAll}
                  className="mt-4 inline-flex items-center rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-red-700 disabled:opacity-50"
                >
                  {isLoggingOutAll ? t('profile.logging_out_all') : t('profile.logout_all')}
                </button>
              </div>
            </div>

            {/* Varlık Üyeliklerim - Şifre Değiştir altına taşındı */}
            <div className="mt-6 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-200 bg-gray-50 px-4 py-3">
                <h2 className="text-sm font-medium text-gray-700">{t('profile.memberships')}</h2>
              </div>
              <div className="divide-y divide-gray-200">
                {(data?.allMemberships || []).map((membership) => {
                  const isOwner = membership.role === 'owner'
                  // Backend'den gelen ownerCount'u kullan
                  const ownerCount = membership.ownerCount || 0
                  const hasOtherOwners = isOwner && ownerCount > 1

                  return (
                    <div
                      key={membership.id || `${membership.tenantId}-${membership.role}`}
                      className="p-4"
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <p className="font-medium text-gray-900">{membership.tenant?.name || t('profile.tenant_fallback')}</p>
                            {isOwner && (
                              <span className="inline-flex items-center rounded-full bg-purple-100 px-2 py-0.5 text-xs font-medium text-purple-800">
                                {t('role.owner')}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-gray-500">{t('profile.membership_role', { role: membership.roleMeta?.name || membership.role })}</p>
                          <p className="text-xs text-gray-400">{t('profile.permission_count', { count: membership.permissions?.length || 0 })}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleLeaveMembership(membership, hasOtherOwners)}
                          className="ml-4 inline-flex items-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 shadow-sm hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-500"
                        >
                          {t('profile.leave_tenant')}
                        </button>
                      </div>
                      {isOwner && !hasOtherOwners && (
                        <div className="mt-3 rounded-md bg-amber-50 p-2">
                          <p className="text-xs text-amber-800">
                            ⚠️ {t('profile.sole_owner_warning', { count: ownerCount })}
                          </p>
                        </div>
                      )}
                      {isOwner && hasOtherOwners && (
                        <div className="mt-3 rounded-md bg-green-50 p-2">
                          <p className="text-xs text-green-800">
                            ✓ {t('profile.multiple_owners_notice', { count: ownerCount })}
                          </p>
                        </div>
                      )}
                    </div>
                  )
                })}
                {!data?.allMemberships?.length && (
                  <div className="p-4 text-sm text-gray-500">{t('profile.no_memberships')}</div>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-6">
            <MfaSettings />
            <div className="rounded-lg border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-200 bg-gray-50 px-4 py-3">
                <h2 className="text-sm font-medium text-gray-700">{t('profile.active_role')}</h2>
              </div>
              <div className="space-y-4 p-4">
                <div>
                  <p className="text-sm font-medium text-gray-900">{roleMeta?.name || currentMembership?.role || t('profile.unknown_role')}</p>
                  <p className="text-xs text-gray-500">{t('profile.role_level', { level: roleMeta?.level ?? currentMembership?.level ?? '—' })}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t('profile.permissions')}</p>
                  {renderPermissions(permissions || currentMembership?.permissions)}
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-200 bg-gray-50 px-4 py-3">
                <h2 className="text-sm font-medium text-gray-700">{t('profile.preferences')}</h2>
              </div>
              <div className="p-4">
                <LanguageSwitcher variant="select" />
              </div>
            </div>
          </div>
        </div>

        {/* Tehlikeli Alan - Hesap Silme */}
        <div className="mt-8">
          <div className="overflow-hidden rounded-lg border border-red-200 bg-white shadow-sm">
            <div className="border-b border-red-200 bg-red-50 px-4 py-3">
              <h2 className="text-sm font-medium text-red-800">{t('profile.danger_zone')}</h2>
            </div>
            <div className="p-6">
              <div className="flex items-start gap-4">
                <div className="flex-shrink-0">
                  <svg className="h-6 w-6 text-red-600" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                  </svg>
                </div>
                <div className="flex-1">
                  <h3 className="text-base font-semibold text-gray-900">{t('profile.delete_account_title')}</h3>
                  <p className="mt-2 text-sm text-gray-600">
                    {t('profile.delete_account_description')}
                  </p>
                  {(memberships || []).some(m => m.role === 'owner') && (
                    <div className="mt-3 rounded-md bg-yellow-50 p-3">
                      <div className="flex">
                        <div className="flex-shrink-0">
                          <svg className="h-5 w-5 text-yellow-400" viewBox="0 0 20 20" fill="currentColor">
                            <path fillRule="evenodd" d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
                          </svg>
                        </div>
                        <div className="ml-3">
                          <p className="text-sm text-yellow-800">
                            {t('profile.owned_tenants_warning')}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="mt-4">
                    <button
                      type="button"
                      onClick={handleDeleteAccount}
                      disabled={isDeleting}
                      className="inline-flex items-center rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <svg className="-ml-0.5 mr-1.5 h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                      </svg>
                      {isDeleting ? t('common.deleting') : t('profile.delete_account')}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Şifre Doğrulama Modal */}
      {showPasswordModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity" onClick={closeModals}></div>
            
            <div className="relative w-full max-w-md transform overflow-hidden rounded-lg bg-white shadow-xl transition-all">
              <div className="bg-white px-6 py-5">
                <div className="flex items-start">
                  <div className="flex-shrink-0">
                    <svg className="h-6 w-6 text-blue-600" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
                    </svg>
                  </div>
                  <div className="ml-4 flex-1">
                    <h3 className="text-lg font-semibold text-gray-900">{t('profile.confirm_password_title')}</h3>
                    <p className="mt-2 text-sm text-gray-600">
                      {t('profile.leave_tenant_password_prompt', {
                        name: leavingMembership?.tenant?.name || t('profile.tenant_fallback')
                      })}
                    </p>
                    <div className="mt-4">
                      <label className="block text-sm font-medium text-gray-700">{t('profile.current_password')}</label>
                      <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && handlePasswordSubmit()}
                        placeholder={t('profile.current_password_placeholder')}
                        className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                        autoFocus
                      />
                    </div>
                  </div>
                </div>
              </div>
              <div className="bg-gray-50 px-6 py-4 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={closeModals}
                  disabled={isProcessing}
                  className="inline-flex items-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50 disabled:opacity-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={handlePasswordSubmit}
                  disabled={isProcessing || !password.trim()}
                  className="inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
                >
                  {isProcessing ? t('profile.processing') : t('profile.leave_tenant')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sahiplik Devri Modal */}
      {showTransferModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity" onClick={closeModals}></div>
            
            <div className="relative w-full max-w-md transform overflow-hidden rounded-lg bg-white shadow-xl transition-all">
              <div className="bg-white px-6 py-5">
                <div className="flex items-start">
                  <div className="flex-shrink-0">
                    <svg className="h-6 w-6 text-purple-600" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5" />
                    </svg>
                  </div>
                  <div className="ml-4 flex-1">
                    <h3 className="text-lg font-semibold text-gray-900">{t('profile.transfer_title')}</h3>
                    <p className="mt-2 text-sm text-gray-600">
                      {t('profile.transfer_description', {
                        name: leavingMembership?.tenant?.name || t('profile.tenant_fallback')
                      })}
                    </p>
                    <div className="mt-4 space-y-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700">{t('profile.transfer_email_label')}</label>
                        <input
                          type="email"
                          value={transferEmail}
                          onChange={(e) => setTransferEmail(e.target.value)}
                          placeholder={t('profile.transfer_email_placeholder')}
                          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-purple-500 focus:outline-none focus:ring-purple-500"
                        />
                        <p className="mt-1 text-xs text-gray-500">
                          {t('profile.transfer_email_hint')}
                        </p>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">{t('profile.your_password')}</label>
                        <input
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleTransferSubmit()}
                          placeholder={t('profile.current_password_placeholder')}
                          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-purple-500 focus:outline-none focus:ring-purple-500"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <div className="bg-gray-50 px-6 py-4 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={closeModals}
                  disabled={isProcessing}
                  className="inline-flex items-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50 disabled:opacity-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleTransferSubmit}
                  disabled={isProcessing || !password.trim() || !transferEmail.trim()}
                  className="inline-flex items-center rounded-md bg-purple-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-purple-700 disabled:opacity-50"
                >
                  {isProcessing ? t('profile.sending') : t('profile.transfer_submit')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Şifre Değiştirme Modal */}
      {showChangePasswordModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity" onClick={closeModals}></div>

            <div className="relative w-full max-w-md transform overflow-hidden rounded-lg bg-white shadow-xl transition-all">
              <div className="bg-white px-6 py-5">
                <div className="flex items-start">
                  <div className="flex-shrink-0">
                    <svg className="h-6 w-6 text-blue-600" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
                    </svg>
                  </div>
                  <div className="ml-4 flex-1">
                    <h3 className="text-lg font-semibold text-gray-900">{t('profile.change_password')}</h3>
                    <p className="mt-2 text-sm text-gray-600">
                      {t('profile.change_password_hint')}
                    </p>
                    <div className="mt-4 space-y-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700">{t('profile.current_password')}</label>
                        <input
                          type="password"
                          value={currentPassword}
                          onChange={(e) => setCurrentPassword(e.target.value)}
                          placeholder={t('profile.current_password_placeholder')}
                          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                          autoFocus
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">{t('profile.new_password')}</label>
                        <input
                          type="password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder={t('profile.new_password_placeholder')}
                          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">{t('profile.confirm_password')}</label>
                        <input
                          type="password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleChangePassword()}
                          placeholder={t('profile.confirm_password_placeholder')}
                          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <div className="bg-gray-50 px-6 py-4 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={closeModals}
                  disabled={isChangingPassword}
                  className="inline-flex items-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50 disabled:opacity-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleChangePassword}
                  disabled={isChangingPassword || !currentPassword.trim() || !newPassword.trim() || !confirmPassword.trim()}
                  className="inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
                >
                  {isChangingPassword ? t('profile.changing_password') : t('profile.update_password')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showEmailModal && (
        <ChangeEmailModal onClose={() => setShowEmailModal(false)} onChanged={handleEmailChanged} />
      )}

      {/* Hesap Silme Modal */}
      <DeleteAccountModal
        isOpen={showDeleteModal}
        onClose={() => setShowDeleteModal(false)}
        onConfirm={confirmDeleteAccount}
        isDeleting={isDeleting}
        ownedTenants={deletionPreflight?.blockingTenants || []}
        accountTransfers={deletionPreflight?.accountTransfers || []}
        restorableTenants={deletionPreflight?.restorableTenants || []}
        pluginNotices={deletionPreflight?.pluginNotices || []}
        error={deletionError}
        confirmationValue={deletionPreflight?.confirmation || profile?.email || ''}
      />
    </div>
  )
}
