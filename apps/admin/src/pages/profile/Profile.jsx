import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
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
import { Tab } from '@headlessui/react'
import { BuildingOffice2Icon, ShieldCheckIcon, UserIcon } from '@heroicons/react/24/outline'
import {
  BADGE, DANGER_BUTTON, DANGER_OUTLINE_BUTTON, INPUT, LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON,
  ProfileCard, ProfileDialog
} from '../../components/profile/ProfileUi.jsx'
import { adminPluginProfileTabs } from '../../plugins/registry.jsx'
import { PASSWORD_MIN_LENGTH } from '../../lib/passwordPolicy.js'

const VISIBLE_PERMISSIONS = 8

// #two-factor, paneldeki 2FA hatırlatmasının bağlantısıdır; Güvenlik sekmesini açar.
// Dış sayfadan dönüşler sekmeyi ?tab= ile seçer; sonraki seçimler # ile tutulur.
function selectedTabIndex(tabs, { hash, search }) {
  const id = hash.replace('#', '') || new URLSearchParams(search).get('tab')
  return Math.max(0, tabs.findIndex((tab) => tab.id === (id === 'two-factor' ? 'security' : id)))
}

export default function Profile() {
  const toast = useToast()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { t, i18n } = useTranslation()
  const describeError = useApiError()
  const { user, updateUserProfile, roleMeta, permissions, logout, logoutAll, memberships, activeMembership, activeTenantId } = useAuth()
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
  const [showLogoutAllModal, setShowLogoutAllModal] = useState(false)
  const [showAllPermissions, setShowAllPermissions] = useState(false)

  const { data, isLoading } = useQuery({
    queryKey: ['currentUser'],
    queryFn: userAPI.getCurrentUser
  })

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const force = params.get('forcePasswordChange') === '1'

    if (force || user?.mustChangePassword) {
      setShowChangePasswordModal(true)
    }
  }, [location.search, user?.mustChangePassword])

  const pluginTabQueries = useQueries({
    queries: adminPluginProfileTabs.map((tab) => ({
      queryKey: ['profile-tab', tab.id, user?.id],
      queryFn: async () => (await tab.load()) ?? null,
      enabled: Boolean(user?.id),
      retry: false
    }))
  })
  const pluginTabs = adminPluginProfileTabs
    .map((tab, index) => ({ ...tab, name: tab.label(i18n.language), data: pluginTabQueries[index].data, reload: pluginTabQueries[index].refetch }))
    .filter((tab) => tab.data != null)
  const tabs = [
    { id: 'general', name: t('profile.tab_general'), Icon: UserIcon },
    { id: 'security', name: t('profile.security'), Icon: ShieldCheckIcon },
    ...pluginTabs,
    { id: 'memberships', name: t('profile.memberships'), Icon: BuildingOffice2Icon }
  ]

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
    setIsLoggingOutAll(true)
    try {
      await logoutAll()
      navigate('/login', { replace: true })
    } catch (error) {
      toast.error(describeError(error, 'profile.logout_all_error'))
      setIsLoggingOutAll(false)
      setShowLogoutAllModal(false)
    }
  }

  const closeGoogleUnlink = () => {
    setShowGoogleUnlink(false)
    setGooglePassword('')
  }

  // Sekme adreste yalnız # ile tutulur: sorgu değişirse zorunlu şifre penceresi yeniden açılır.
  const selectTab = (index) => {
    navigate({ search: location.search, hash: tabs[index].id }, { replace: true })
    if (window.scrollY > 0) window.scrollTo({ top: 0 })
  }

  const query = new URLSearchParams(location.search)
  const person = profile || user || {}
  const fullName = [person.firstName, person.lastName].filter(Boolean).join(' ')
  const initials = [person.firstName, person.lastName].map((part) => part?.trim()?.[0] || '').join('').toLocaleUpperCase()
  const allMemberships = data?.allMemberships || []
  const roleLabel = (membership) => membership.role === 'owner'
    ? t('role.owner')
    : membership.roleMeta?.name || membership.role
  const ownsTenant = (memberships || []).some((membership) => membership.role === 'owner')
  const permissionList = permissions || currentMembership?.permissions || []
  const visiblePermissions = showAllPermissions ? permissionList : permissionList.slice(0, VISIBLE_PERMISSIONS)
  const hiddenPermissionCount = permissionList.length - VISIBLE_PERMISSIONS

  return (
    <div className="-mx-4 first:-mt-10 sm:-mx-6 lg:-mx-8">
      <Tab.Group selectedIndex={selectedTabIndex(tabs, location)} onChange={selectTab}>
        <header className="sticky top-16 z-30 border-b border-gray-200 bg-white">
          <div className="mx-auto max-w-5xl px-4 pt-3.5 sm:px-6">
            <div className="flex items-center gap-3 pb-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-blue-100 text-sm font-bold text-blue-700" aria-hidden="true">
                {initials || <UserIcon className="h-5 w-5" />}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-base font-bold leading-tight text-gray-900">{fullName || t('profile.title')}</h1>
                  {activeMembership && (
                    <span className={`${BADGE} hidden border border-gray-200 bg-gray-50 text-gray-600 sm:inline-flex`}>
                      {activeMembership.tenant?.name || t('profile.tenant_fallback')} · {roleLabel(activeMembership)}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate text-sm text-gray-500">{person.email}</p>
              </div>
              {pluginTabs.filter((tab) => tab.Summary).map(({ id, name, Summary, data: tabData }) => (
                <button
                  key={id}
                  type="button"
                  title={name}
                  onClick={() => selectTab(tabs.findIndex((tab) => tab.id === id))}
                  className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                >
                  <Summary data={tabData} language={i18n.language} />
                </button>
              ))}
            </div>
            <Tab.List aria-label={t('profile.title')} className="-mb-px flex overflow-x-auto whitespace-nowrap">
              {tabs.map(({ id, name, Icon }) => (
                <Tab
                  key={id}
                  className={({ selected }) => `inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-sm font-semibold transition-colors focus:outline-none focus-visible:bg-blue-50 ${
                    selected ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-500 hover:text-gray-900'
                  }`}
                >
                  {Icon && <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  {name}
                  {id === 'memberships' && data && (
                    <span className="rounded-full bg-gray-100 px-1.5 py-0.5 text-xs font-medium leading-none text-gray-600">{allMemberships.length}</span>
                  )}
                </Tab>
              ))}
            </Tab.List>
          </div>
        </header>

        <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
          {query.get('google') === 'linked' && <p role="status" className="mb-5 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">{t('auth.google_linked')}</p>}
          {query.get('googleError') && <p role="alert" className="mb-5 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{t('auth.google_failed')}</p>}

          {/* Paneller bağlı kalır: sekme değişince bir kez gösterilen kurtarma kodları ve yarım formlar kaybolmaz. */}
          <Tab.Panels>
            <Tab.Panel unmount={false} className="space-y-5 focus:outline-none">
              <div className="grid items-start gap-5 lg:grid-cols-3">
                <ProfileCard title={t('profile.personal_info')} description={t('profile.personal_info_description')} className="lg:col-span-2">
                  {isLoading ? (
                    <p className="text-sm text-gray-500">{t('common.loading')}</p>
                  ) : (
                    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <label htmlFor="profile-first-name" className={LABEL}>{t('profile.first_name')}</label>
                          <input id="profile-first-name" type="text" autoComplete="given-name" {...register('firstName', { required: true })} className={INPUT} />
                        </div>
                        <div>
                          <label htmlFor="profile-last-name" className={LABEL}>{t('profile.last_name')}</label>
                          <input id="profile-last-name" type="text" autoComplete="family-name" {...register('lastName', { required: true })} className={INPUT} />
                        </div>
                      </div>
                      <div>
                        <label htmlFor="profile-email" className={LABEL}>{t('profile.email')}</label>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <input id="profile-email" type="email" readOnly value={profile?.email || ''} className={`${INPUT} bg-gray-50 text-gray-600`} />
                          <button type="button" onClick={() => setShowEmailModal(true)} className={`${SECONDARY_BUTTON} shrink-0`}>
                            {t('profile.email_change')}
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 pt-4">
                        <span className="text-sm text-gray-500">{formState.isDirty ? t('profile.unsaved_changes') : t('profile.up_to_date')}</span>
                        <button type="submit" disabled={formState.isSubmitting || !formState.isDirty} className={PRIMARY_BUTTON}>
                          {formState.isSubmitting ? t('profile.saving') : t('common.save_changes')}
                        </button>
                      </div>
                    </form>
                  )}
                </ProfileCard>

                <div className="space-y-5">
                  <ProfileCard title={t('profile.preferences')}>
                    <LanguageSwitcher variant="select" />
                  </ProfileCard>

                  {googleEnabled && (
                    <ProfileCard
                      title={t('profile.connected_accounts')}
                      aside={<span className={`${BADGE} ${googleLinked ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}`}>{googleLinked ? t('profile.connected') : t('profile.not_connected')}</span>}
                    >
                      <div className="flex items-center gap-3">
                        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-gray-200 bg-gray-50"><GoogleIcon /></div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-gray-900">Google</p>
                          <p className="text-sm text-gray-500">{t('auth.google_link_info')}</p>
                        </div>
                      </div>
                      {googleLinked ? (
                        <button type="button" onClick={() => { setGooglePassword(''); setShowGoogleUnlink(true) }} className={`${SECONDARY_BUTTON} w-full`}>
                          {t('auth.google_unlink')}
                        </button>
                      ) : (
                        <a href={`${apiClient.defaults.baseURL}/auth/google/start?mode=link`} className={`${PRIMARY_BUTTON} w-full`}>
                          {t('auth.google_link')}
                        </a>
                      )}
                    </ProfileCard>
                  )}
                </div>
              </div>

              <section className="rounded-xl border border-red-200 bg-red-50/60 p-4 sm:p-5" aria-labelledby="danger-zone-title">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                  <div className="min-w-0 space-y-1">
                    <h2 id="danger-zone-title" className="text-sm font-semibold text-red-700">{t('profile.danger_zone')} · {t('profile.delete_account_title')}</h2>
                    <p className="text-sm text-gray-600">{t('profile.delete_account_description')}</p>
                    {ownsTenant && <p className="text-sm text-amber-800">{t('profile.owned_tenants_warning')}</p>}
                  </div>
                  <button type="button" onClick={handleDeleteAccount} disabled={isDeleting} className={`${DANGER_BUTTON} shrink-0`}>
                    {isDeleting ? t('common.deleting') : t('profile.delete_account')}
                  </button>
                </div>
              </section>
            </Tab.Panel>

            <Tab.Panel unmount={false} className="focus:outline-none">
              <div className="grid items-start gap-5 lg:grid-cols-3">
                <MfaSettings className="lg:col-span-2" />
                <div className="space-y-5">
                  <ProfileCard title={t('profile.password_title')}>
                    <p className="text-sm text-gray-500">{t('profile.change_password_description')}</p>
                    <button type="button" onClick={() => setShowChangePasswordModal(true)} className={`${SECONDARY_BUTTON} w-full`}>
                      {t('profile.change_password')}
                    </button>
                  </ProfileCard>
                  <ProfileCard title={t('profile.active_sessions')}>
                    <p className="text-sm text-gray-500">{t('profile.active_sessions_description')}</p>
                    <button type="button" onClick={() => setShowLogoutAllModal(true)} disabled={isLoggingOutAll} className={`${DANGER_OUTLINE_BUTTON} w-full`}>
                      {t('profile.logout_all')}
                    </button>
                  </ProfileCard>
                </div>
              </div>
            </Tab.Panel>

            {pluginTabs.map(({ id, Content, data: tabData, reload }) => (
              <Tab.Panel key={id} unmount={false} className="focus:outline-none">
                <Content data={tabData} reload={reload} user={person} memberships={memberships || []} language={i18n.language} />
              </Tab.Panel>
            ))}

            <Tab.Panel unmount={false} className="focus:outline-none">
              <div className="grid items-start gap-5 lg:grid-cols-3">
                <ProfileCard title={t('profile.memberships')} className="lg:col-span-2" bodyClassName="divide-y divide-gray-200">
                  {allMemberships.map((membership) => {
                    const isOwner = membership.role === 'owner'
                    const ownerCount = membership.ownerCount || 0
                    const hasOtherOwners = isOwner && ownerCount > 1
                    const soleOwner = isOwner && !hasOtherOwners

                    return (
                      <div key={membership.id || `${membership.tenantId}-${membership.role}`} className="space-y-3 p-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-semibold text-gray-900">{membership.tenant?.name || t('profile.tenant_fallback')}</p>
                              <span className={`${BADGE} ${isOwner ? 'bg-purple-100 text-purple-800' : 'bg-gray-100 text-gray-600'}`}>{roleLabel(membership)}</span>
                              {membership.tenantId === activeTenantId && <span className={`${BADGE} bg-blue-50 text-blue-700`}>{t('profile.active_tenant')}</span>}
                            </div>
                            <p className="text-sm text-gray-500">{t('profile.membership_summary', { permissions: membership.permissions?.length || 0, owners: ownerCount })}</p>
                          </div>
                          <button type="button" onClick={() => handleLeaveMembership(membership, hasOtherOwners)} className={SECONDARY_BUTTON}>
                            {soleOwner ? t('profile.transfer_ownership') : t('profile.leave_tenant')}
                          </button>
                        </div>
                        {soleOwner && <p className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-sm text-amber-900">{t('profile.sole_owner_warning', { count: ownerCount })}</p>}
                        {hasOtherOwners && <p className="rounded-lg border border-green-200 bg-green-50 p-2.5 text-sm text-green-900">{t('profile.multiple_owners_notice', { count: ownerCount })}</p>}
                      </div>
                    )
                  })}
                  {!allMemberships.length && <p className="p-5 text-sm text-gray-500">{isLoading ? t('common.loading') : t('profile.no_memberships')}</p>}
                </ProfileCard>

                <ProfileCard title={t('profile.active_role')}>
                  <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm text-gray-500">
                    {activeMembership && <p>{activeMembership.tenant?.name || t('profile.tenant_fallback')}</p>}
                    <p className="font-bold text-gray-900">{roleMeta?.name || currentMembership?.role || t('profile.unknown_role')}</p>
                    <p>{t('profile.role_level', { level: roleMeta?.level ?? currentMembership?.level ?? '—' })}</p>
                  </div>
                  <div className="space-y-2">
                    <p className="text-sm font-semibold text-gray-600">{t('profile.permissions')} ({permissionList.length})</p>
                    {permissionList.length ? (
                      <div className="flex flex-wrap gap-1.5">
                        {visiblePermissions.map((permission, index) => (
                          <span key={`${permission}-${index}`} className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                            {PERMISSION_LABELS[permission] || permission}
                          </span>
                        ))}
                      </div>
                    ) : <p className="text-sm text-gray-500">{t('profile.no_permissions')}</p>}
                    {hiddenPermissionCount > 0 && (
                      <button type="button" aria-expanded={showAllPermissions} onClick={() => setShowAllPermissions((value) => !value)} className="text-sm font-semibold text-blue-700 hover:underline">
                        {showAllPermissions ? t('profile.show_fewer_permissions') : t('profile.show_more_permissions', { count: hiddenPermissionCount })}
                      </button>
                    )}
                  </div>
                </ProfileCard>
              </div>
            </Tab.Panel>
          </Tab.Panels>
        </div>
      </Tab.Group>

      <ProfileDialog
        open={showGoogleUnlink}
        onClose={closeGoogleUnlink}
        onSubmit={unlinkGoogle}
        busy={googleUnlinkBusy}
        title={t('auth.google_unlink')}
        description={t('auth.google_unlink_description')}
        submitLabel={t('auth.google_unlink')}
      >
        <div>
          <label htmlFor="google-unlink-password" className={LABEL}>{t('profile.current_password')}</label>
          <input id="google-unlink-password" type="password" autoComplete="current-password" required autoFocus value={googlePassword} onChange={(event) => setGooglePassword(event.target.value)} className={INPUT} />
        </div>
      </ProfileDialog>

      <ProfileDialog
        open={showLogoutAllModal}
        onClose={() => setShowLogoutAllModal(false)}
        onSubmit={(event) => { event.preventDefault(); handleLogoutAll() }}
        busy={isLoggingOutAll}
        danger
        title={t('profile.logout_all')}
        description={t('profile.logout_all_confirm')}
        submitLabel={isLoggingOutAll ? t('profile.logging_out_all') : t('profile.logout_all')}
      />

      <ProfileDialog
        open={showPasswordModal}
        onClose={closeModals}
        onSubmit={(event) => { event.preventDefault(); handlePasswordSubmit() }}
        busy={isProcessing}
        submitDisabled={!password.trim()}
        title={t('profile.confirm_password_title')}
        description={t('profile.leave_tenant_password_prompt', { name: leavingMembership?.tenant?.name || t('profile.tenant_fallback') })}
        submitLabel={isProcessing ? t('profile.processing') : t('profile.leave_tenant')}
      >
        <div>
          <label htmlFor="leave-password" className={LABEL}>{t('profile.current_password')}</label>
          <input id="leave-password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t('profile.current_password_placeholder')} className={INPUT} />
        </div>
      </ProfileDialog>

      <ProfileDialog
        open={showTransferModal}
        onClose={closeModals}
        onSubmit={(event) => { event.preventDefault(); handleTransferSubmit() }}
        busy={isProcessing}
        submitDisabled={!password.trim() || !transferEmail.trim()}
        title={t('profile.transfer_title')}
        description={t('profile.transfer_description', { name: leavingMembership?.tenant?.name || t('profile.tenant_fallback') })}
        submitLabel={isProcessing ? t('profile.sending') : t('profile.transfer_submit')}
      >
        <div>
          <label htmlFor="transfer-email" className={LABEL}>{t('profile.transfer_email_label')}</label>
          <input id="transfer-email" type="email" autoFocus value={transferEmail} onChange={(event) => setTransferEmail(event.target.value)} placeholder={t('profile.transfer_email_placeholder')} className={INPUT} />
          <p className="mt-1 text-sm text-gray-500">{t('profile.transfer_email_hint')}</p>
        </div>
        <div>
          <label htmlFor="transfer-password" className={LABEL}>{t('profile.your_password')}</label>
          <input id="transfer-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t('profile.current_password_placeholder')} className={INPUT} />
        </div>
      </ProfileDialog>

      <ProfileDialog
        open={showChangePasswordModal}
        onClose={closeModals}
        onSubmit={(event) => { event.preventDefault(); handleChangePassword() }}
        busy={isChangingPassword}
        submitDisabled={!currentPassword.trim() || !newPassword.trim() || !confirmPassword.trim()}
        title={t('profile.change_password')}
        description={t('profile.change_password_hint')}
        submitLabel={isChangingPassword ? t('profile.changing_password') : t('profile.update_password')}
      >
        <div>
          <label htmlFor="current-password" className={LABEL}>{t('profile.current_password')}</label>
          <input id="current-password" type="password" autoComplete="current-password" autoFocus value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} placeholder={t('profile.current_password_placeholder')} className={INPUT} />
        </div>
        <div>
          <label htmlFor="new-password" className={LABEL}>{t('profile.new_password')}</label>
          <input id="new-password" type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder={t('profile.new_password_placeholder')} className={INPUT} />
        </div>
        <div>
          <label htmlFor="confirm-password" className={LABEL}>{t('profile.confirm_password')}</label>
          <input id="confirm-password" type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder={t('profile.confirm_password_placeholder')} className={INPUT} />
        </div>
      </ProfileDialog>

      {showEmailModal && (
        <ChangeEmailModal onClose={() => setShowEmailModal(false)} onChanged={handleEmailChanged} />
      )}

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
