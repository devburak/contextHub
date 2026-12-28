import { Routes, Route, BrowserRouter, Navigate, useLocation } from 'react-router-dom'
import { Suspense, useState, useMemo, useCallback, useEffect } from 'react'
import Layout from './components/Layout.jsx'
import Login from './pages/auth/Login.jsx'
import SignUp from './pages/auth/SignUp.jsx'
import ForgotPassword from './pages/auth/ForgotPassword.jsx'
import ResetPassword from './pages/auth/ResetPassword.jsx'
import VerifyEmail from './pages/auth/VerifyEmail.jsx'
import AcceptInvite from './pages/auth/AcceptInvite.jsx'
import Dashboard from './pages/Dashboard.jsx'
import UserList from './pages/users/UserList.jsx'
import CreateUser from './pages/users/CreateUser.jsx'
import EditUser from './pages/users/EditUser.jsx'
import Roles from './pages/users/Roles.jsx'
import TenantSelection from './pages/tenants/TenantSelection.jsx'
import Tenants from './pages/tenants/Tenants.jsx'
import CreateTenant from './pages/tenants/CreateTenant.jsx'
import TenantMediaDomain from './pages/tenants/TenantMediaDomain.jsx'
import TenantAiAccess from './pages/tenants/TenantAiAccess.jsx'
import TenantBrand from './pages/tenants/TenantBrand.jsx'
import TenantSettings from './pages/tenants/TenantSettings.jsx'
import TenantWebhooks from './pages/tenants/TenantWebhooks.jsx'
import AcceptTransfer from './pages/tenants/AcceptTransfer.jsx'
import MediaLibrary from './pages/media/Media.jsx'
import Categories from './pages/categories/Categories.jsx'
import ContentList from './pages/contents/ContentList.jsx'
import ContentEditor from './pages/contents/ContentEditor.jsx'
import FormList from './pages/forms/FormList.jsx'
import FormBuilder from './pages/forms/FormBuilder.jsx'
import FormResponses from './pages/forms/FormResponses.jsx'
import { PlacementsList, PlacementEdit, PlacementAnalytics } from './pages/placements/index.js'
import { MenuList, MenuEdit } from './pages/menus/index.js'
import { CollectionsList, CollectionDetail } from './pages/collections/index.js'
import { AuthContext } from './contexts/AuthContext.jsx'
import { ToastProvider } from './contexts/ToastContext.jsx'
import Documentation from './pages/docs/Documentation.jsx'
import PublicDocumentation from 'virtual:ctxhub-public-documentation'
import GalleryManager from './pages/galleries/GalleryManager.jsx'
import { PermissionRoute } from './components/PermissionRoute.jsx'
import { FeatureRoute } from './components/FeatureRoute.jsx'
import TenantTabs from './components/TenantTabs.jsx'
import { PERMISSIONS, expandPermissions } from './constants/permissions.js'
import Profile from './pages/profile/Profile.jsx'
import ApiDocs from './pages/ApiDocs.jsx'
import Billing from './pages/billing/Billing.jsx'
import PaddlePaymentLink from 'virtual:ctxhub-payment-link'
import i18n from './i18n.js'
import { persistLocale, resolveUserLocale } from './lib/localePreference.js'
import { isHostedDeployment } from './lib/hostedDeployment.js'
import {
  authAPI,
  setActiveTenantId as setApiActiveTenantId,
  setCsrfToken,
} from './lib/api.js'
import { identityOf, getSessionIdentity, sameIdentity, setSessionIdentity } from './lib/sessionGuard.js'
import SessionConflictDialog from './components/SessionConflictDialog.jsx'
import { adminPluginPages } from './plugins/registry.jsx'
import { loginPathFor, requestedReturnTo, returnToFromLocation, tenantSelectionPathFor } from './lib/returnTo.js'

function RedirectKeepingPage({ pathFor, keep = true, from = returnToFromLocation }) {
  const location = useLocation()
  return <Navigate to={pathFor(keep ? from(location) : '')} replace />
}

function App() {
  const [user, setUser] = useState(null)
  // After signing out, the next person starts on the dashboard.
  const [signedOut, setSignedOut] = useState(false)
  const [memberships, setMembershipsState] = useState([])
  const [activeTenantId, setActiveTenantId] = useState(null)
  const [authReady, setAuthReady] = useState(false)
  const hostedDeployment = isHostedDeployment()
  const isPublicDocsPath = hostedDeployment && (
    window.location.pathname === '/docs' || window.location.pathname.startsWith('/docs/')
  )
  const isPublicPaymentPath = hostedDeployment && (
    window.location.pathname === '/pay' || window.location.pathname === '/pay/'
  )
  const isPublicPath = isPublicDocsPath || isPublicPaymentPath

  // Panel dili: kullanıcı profilinde bir tercih varsa o kazanır, yoksa i18n'in
  // açılışta tarayıcıdan tespit ettiği dil korunur. Dil hiçbir koşulda Türkçeye
  // sabitlenmez — yabancı bir kullanıcı ilk açılışta kendi dilini görmeli.
  useEffect(() => {
    const preferred = resolveUserLocale(user, i18n.language)
    if (preferred !== i18n.language) {
      i18n.changeLanguage(preferred)
    }
    persistLocale(preferred)
  }, [user])
  const [pendingTenantSelection, setPendingTenantSelection] = useState(false)

  const updateMemberships = useCallback((list) => {
    const next = Array.isArray(list) ? list : []
    setMembershipsState(next)
  }, [])

  const updateUserProfile = useCallback((nextUser) => {
    if (!nextUser) {
      return
    }
    setUser(nextUser)
  }, [])

  const clearAuthState = useCallback(() => {
    setUser(null)
    setMembershipsState([])
    setActiveTenantId(null)
    setPendingTenantSelection(false)
    setApiActiveTenantId(null)
    setCsrfToken(null)
    setSessionIdentity(null)
  }, [])

  const applyAuthResult = useCallback((authResult) => {
    if (!authResult) return

    const {
      user: userData,
      memberships: membershipList = [],
      activeMembership,
      requiresTenantSelection = false,
      csrfToken,
    } = authResult

    setUser(userData || null)
    updateMemberships(membershipList)
    const nextTenantId = activeMembership?.tenantId || null
    setActiveTenantId(nextTenantId)
    setApiActiveTenantId(nextTenantId)
    setPendingTenantSelection(Boolean(requiresTenantSelection))
    if (csrfToken) {
      setCsrfToken(csrfToken)
    }
    setSessionIdentity(identityOf(authResult))
  }, [updateMemberships])

  const refreshSession = useCallback(async () => {
    const { data } = await authAPI.session()
    // Another tab may have moved the session. Applying it here would carry the
    // open page, with what is written on it, over to a different tenant.
    if (getSessionIdentity() && !sameIdentity(getSessionIdentity(), identityOf(data))) {
      throw new Error('The session belongs to a different user or tenant')
    }
    applyAuthResult(data)
    return data
  }, [applyAuthResult])

  useEffect(() => {
    let active = true
    authAPI.session()
      .then(({ data }) => {
        if (active) applyAuthResult(data)
      })
      .catch(() => {
        if (active) clearAuthState()
      })
      .finally(() => {
        if (active) setAuthReady(true)
      })

    const handleSessionExpired = () => {
      clearAuthState()
      setAuthReady(true)
    }
    window.addEventListener('contexthub:session-expired', handleSessionExpired)

    return () => {
      active = false
      window.removeEventListener('contexthub:session-expired', handleSessionExpired)
    }
  }, [applyAuthResult, clearAuthState])

  const login = useCallback((authResult) => {
    applyAuthResult(authResult)
    setSignedOut(false)
    setAuthReady(true)
  }, [applyAuthResult])

  const logout = useCallback(async () => {
    try {
      await authAPI.logout()
    } catch (error) {
      console.warn('Server logout failed:', error)
    } finally {
      setSignedOut(true)
      clearAuthState()
    }
  }, [clearAuthState])

  const logoutAll = useCallback(async () => {
    try {
      await authAPI.logoutAll()
    } finally {
      setSignedOut(true)
      clearAuthState()
    }
  }, [clearAuthState])

  const selectTenant = useCallback(async (membershipInput) => {
    const membership =
      typeof membershipInput === 'string'
        ? memberships.find((item) => item.tenantId === membershipInput)
        : membershipInput

    if (!membership || !membership.tenantId) {
      return false
    }

    try {
      const { data } = await authAPI.switchTenant(membership.tenantId)
      applyAuthResult(data)
      return true
    } catch (error) {
      console.error('Tenant switch failed:', error)
      return false
    }
  }, [memberships, applyAuthResult])

  const addMembership = useCallback((membership, options = {}) => {
    if (!membership || !membership.tenantId) {
      return
    }

    const filtered = memberships.filter((item) => item.tenantId !== membership.tenantId)
    updateMemberships([...filtered, membership])

    if (options.activate) {
      setActiveTenantId(membership.tenantId)
      setApiActiveTenantId(membership.tenantId)
      setSessionIdentity({ ...getSessionIdentity(), tenantId: String(membership.tenantId) })
      setPendingTenantSelection(false)
    }
  }, [memberships, updateMemberships])

  const activeMembership = useMemo(
    () => memberships.find((item) => item.tenantId === activeTenantId) || null,
    [memberships, activeTenantId]
  )

  const activePermissions = useMemo(() => {
    const collected = new Set()
    if (Array.isArray(activeMembership?.roleMeta?.permissions)) {
      activeMembership.roleMeta.permissions.forEach((permission) => {
        if (permission) {
          collected.add(permission)
        }
      })
    }
    if (Array.isArray(activeMembership?.permissions)) {
      activeMembership.permissions.forEach((permission) => {
        if (permission) {
          collected.add(permission)
        }
      })
    }
    if (collected.size === 0 && activeMembership?.role === 'owner') {
      Object.values(PERMISSIONS).forEach((permission) => collected.add(permission))
    }
    return expandPermissions(Array.from(collected))
  }, [activeMembership])

  const hasPermission = useCallback((permissionsInput, options = {}) => {
    const required = Array.isArray(permissionsInput)
      ? permissionsInput.filter(Boolean)
      : [permissionsInput].filter(Boolean)

    if (!required.length) {
      return true
    }

    if (activeMembership?.role === 'owner') {
      return true
    }

    const mode = options.mode || 'all'
    const available = new Set(activePermissions)

    if (available.size === 0) {
      return false
    }

    if (mode === 'any') {
      return required.some((permission) => available.has(permission))
    }

    return required.every((permission) => available.has(permission))
  }, [activeMembership?.role, activePermissions])

  const hasAnyPermission = useCallback((permissionsInput) => {
    return hasPermission(permissionsInput, { mode: 'any' })
  }, [hasPermission])

  const activeFeatures = useMemo(
    () => Array.isArray(activeMembership?.tenant?.features) ? activeMembership.tenant.features : [],
    [activeMembership]
  )

  const hasFeature = useCallback((featuresInput, options = {}) => {
    const required = Array.isArray(featuresInput)
      ? featuresInput.filter(Boolean)
      : [featuresInput].filter(Boolean)
    if (!required.length) return true
    const available = new Set(activeFeatures)
    return options.mode === 'any'
      ? required.some((feature) => available.has(feature))
      : required.every((feature) => available.has(feature))
  }, [activeFeatures])

  const authValue = useMemo(() => ({
    user,
    memberships,
    activeMembership,
    activeTenantId,
    permissions: activePermissions,
    role: activeMembership?.role || null,
    roleMeta: activeMembership?.roleMeta || null,
    pendingTenantSelection,
    login,
    logout,
    logoutAll,
    selectTenant,
    addMembership,
    updateMemberships,
    updateUserProfile,
    refreshSession,
    authReady,
    isAuthenticated: Boolean(user),
    hasPermission,
    hasAnyPermission,
    features: activeFeatures,
    hasFeature
  }), [
    user,
    memberships,
    activeMembership,
    activeTenantId,
    activePermissions,
    pendingTenantSelection,
    login,
    logout,
    logoutAll,
    selectTenant,
    addMembership,
    updateMemberships,
    updateUserProfile,
    refreshSession,
    authReady,
    hasPermission,
    hasAnyPermission,
    activeFeatures,
    hasFeature
  ])

  if (!authReady && !isPublicPath) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 text-sm text-gray-600">
        Güvenli oturum yükleniyor...
      </div>
    )
  }

  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthContext.Provider value={authValue}>
          {isPublicDocsPath ? (
            <Routes>
              <Route path="/docs" element={<PublicDocumentation />} />
              <Route path="/docs/:slug" element={<PublicDocumentation />} />
              <Route path="*" element={<Navigate to="/docs" replace />} />
            </Routes>
          ) : isPublicPaymentPath ? (
            <Routes>
              <Route path="/pay" element={<PaddlePaymentLink />} />
              <Route path="*" element={<Navigate to="/pay" replace />} />
            </Routes>
          ) : pendingTenantSelection ? (
            <Routes>
              <Route path="/accept-invite" element={<AcceptInvite />} />
              <Route path="/select-tenant" element={<TenantSelection />} />
              <Route path="/varliklar/yeni" element={<CreateTenant />} />
              <Route path="/transfer-accept" element={<AcceptTransfer />} />
              <Route path="*" element={<RedirectKeepingPage pathFor={tenantSelectionPathFor} />} />
            </Routes>
          ) : !user ? (
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/auth/login" element={<Login />} />
              <Route path="/signup" element={<SignUp />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/verify-email" element={<VerifyEmail />} />
              <Route path="/accept-invite" element={<AcceptInvite />} />
            <Route path="*" element={<RedirectKeepingPage pathFor={loginPathFor} keep={!signedOut} />} />
          </Routes>
        ) : (
          <Routes>
            <Route path="/accept-invite" element={<AcceptInvite />} />
            {/* Layout wrapper with nested routes; Layout renders <Outlet /> */}
            <Route element={<Layout />}>
              <Route path="/" element={<PermissionRoute permissions={PERMISSIONS.DASHBOARD_VIEW}><Dashboard /></PermissionRoute>} />
              <Route path="/users" element={<PermissionRoute permissions={PERMISSIONS.USERS_VIEW}><UserList /></PermissionRoute>} />
              <Route path="/users/new" element={<PermissionRoute permissions={PERMISSIONS.USERS_MANAGE}><CreateUser /></PermissionRoute>} />
              <Route path="/users/:id/edit" element={<PermissionRoute permissions={PERMISSIONS.USERS_MANAGE}><EditUser /></PermissionRoute>} />
              <Route path="/roles" element={<PermissionRoute permissions={PERMISSIONS.ROLES_VIEW}><Roles /></PermissionRoute>} />
              <Route path="/media" element={<PermissionRoute permissions={PERMISSIONS.MEDIA_VIEW}><MediaLibrary /></PermissionRoute>} />
              <Route path="/galeriler" element={<PermissionRoute permissions={PERMISSIONS.MEDIA_VIEW}><GalleryManager /></PermissionRoute>} />
              <Route path="/categories" element={<PermissionRoute permissions={PERMISSIONS.CATEGORIES_VIEW}><Categories /></PermissionRoute>} />
              <Route path="/contents" element={<PermissionRoute permissions={PERMISSIONS.CONTENT_VIEW}><ContentList /></PermissionRoute>} />
              <Route path="/contents/:id" element={<PermissionRoute permissions={PERMISSIONS.CONTENT_MANAGE}><ContentEditor /></PermissionRoute>} />
              <Route path="/forms" element={<PermissionRoute permissions={PERMISSIONS.FORMS_VIEW}><FormList /></PermissionRoute>} />
              <Route path="/forms/:id" element={<PermissionRoute permissions={PERMISSIONS.FORMS_MANAGE}><FormBuilder /></PermissionRoute>} />
              <Route path="/forms/:id/responses" element={<PermissionRoute permissions={PERMISSIONS.FORMS_VIEW}><FormResponses /></PermissionRoute>} />
              <Route path="/collections" element={<PermissionRoute permissions={PERMISSIONS.COLLECTIONS_VIEW}><CollectionsList /></PermissionRoute>} />
              <Route path="/collections/:key" element={<PermissionRoute permissions={PERMISSIONS.COLLECTIONS_MANAGE}><CollectionDetail /></PermissionRoute>} />
              <Route path="/placements" element={<PermissionRoute permissions={PERMISSIONS.PLACEMENTS_VIEW}><PlacementsList /></PermissionRoute>} />
              <Route path="/placements/:id" element={<PermissionRoute permissions={PERMISSIONS.PLACEMENTS_MANAGE}><PlacementEdit /></PermissionRoute>} />
              <Route path="/placements/:id/analytics" element={<PermissionRoute permissions={[PERMISSIONS.PLACEMENTS_VIEW, PERMISSIONS.ANALYTICS_VIEW]} mode="any"><PlacementAnalytics /></PermissionRoute>} />
              <Route path="/menus" element={<PermissionRoute permissions={PERMISSIONS.MENUS_VIEW}><MenuList /></PermissionRoute>} />
              <Route path="/menus/:id" element={<PermissionRoute permissions={PERMISSIONS.MENUS_MANAGE}><MenuEdit /></PermissionRoute>} />
              <Route path="/icerikler/*" element={<Navigate to="/contents" replace />} />
              <Route path="/kategoriler/*" element={<Navigate to="/categories" replace />} />
              <Route path="/varliklar" element={<Tenants />} />
              <Route path="/varliklar/yeni" element={<CreateTenant />} />
              <Route path="/varliklar/marka" element={<PermissionRoute permissions={PERMISSIONS.TENANTS_MANAGE}><TenantBrand /></PermissionRoute>} />
              <Route path="/varliklar/medya" element={<PermissionRoute permissions={PERMISSIONS.TENANTS_MANAGE}><TenantMediaDomain /></PermissionRoute>} />
              <Route path="/varliklar/ai-erisimi" element={<PermissionRoute permissions={PERMISSIONS.TENANTS_MANAGE}><TenantAiAccess /></PermissionRoute>} />
              <Route path="/varliklar/ayarlar" element={<PermissionRoute permissions={PERMISSIONS.TENANTS_MANAGE}><TenantSettings /></PermissionRoute>} />
              <Route path="/varliklar/webhooks" element={<PermissionRoute permissions={PERMISSIONS.TENANTS_MANAGE}><TenantWebhooks /></PermissionRoute>} />
              <Route path="/transfer-accept" element={<AcceptTransfer />} />
              <Route path="/profile" element={<Profile />} />
              <Route path="/belgeler" element={<PermissionRoute permissions={PERMISSIONS.DASHBOARD_VIEW}><Documentation /></PermissionRoute>} />
              <Route path="/apidocs" element={<PermissionRoute permissions={PERMISSIONS.DASHBOARD_VIEW}><ApiDocs /></PermissionRoute>} />
              <Route path="/faturalandirma" element={<Billing />} />
              <Route path="/billing" element={<Navigate to="/faturalandirma" replace />} />
              {adminPluginPages.map((page) => (
                <Route
                  key={page.id}
                  path={page.path}
                  element={(
                    <PermissionRoute permissions={page.permission}>
                      <Suspense fallback={<div className="p-6 text-sm text-gray-600">Eklenti yükleniyor...</div>}>
                        {page.tenantTab && <TenantTabs active={page.id} />}
                        <FeatureRoute feature={page.feature}>{page.element}</FeatureRoute>
                      </Suspense>
                    </PermissionRoute>
                  )}
                />
              ))}
            </Route>
            {/* Fallback catch-all when authenticated */}
            <Route path="*" element={<RedirectKeepingPage pathFor={(returnTo) => returnTo || '/'} from={requestedReturnTo} />} />
          </Routes>
        )}
          <SessionConflictDialog
            user={user}
            membership={activeMembership}
            onReturn={selectTenant}
            onSignIn={clearAuthState}
          />
        </AuthContext.Provider>
      </ToastProvider>
    </BrowserRouter>
  )
}

export default App
