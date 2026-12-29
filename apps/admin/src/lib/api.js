import axios from 'axios'
import i18next from 'i18next'
import { shouldInvalidateSession } from './sessionInvalidationPolicy.js'
import { getActiveLocale } from './localePreference.js'
import {
  getSessionConflict,
  getSessionIdentity,
  identityOf,
  reportSessionConflict,
  resolveSessionConflict,
  sameIdentity,
  setSessionIdentity,
  waitForSession,
} from './sessionGuard.js'

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000'
let csrfToken = null
let activeTenantId = null
let sessionRevision = 0
let sessionTransitionDepth = 0

export const setCsrfToken = (value) => {
  const nextToken = value || null
  if (nextToken !== csrfToken) {
    sessionRevision += 1
  }
  csrfToken = nextToken
}

export const setActiveTenantId = (value) => {
  activeTenantId = value || null
}

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
})

// Authentication is carried only by the HttpOnly session cookie. JavaScript can
// neither read nor persist it.
apiClient.interceptors.request.use((config) => {
  config.__sessionRevision = sessionRevision
  config.__sessionIdentity = getSessionIdentity()

  // Sunucu hata mesajlarını bu dile göre yerelleştirir. Accept-Language tarayıcı
  // tarafından yönetildiği için kullanıcının panel seçimini ayrı bir başlıkla
  // taşıyoruz; ikisi çeliştiğinde sunucu X-Locale'i tercih eder.
  config.headers['X-Locale'] = getActiveLocale()
  const method = String(config.method || 'get').toLowerCase()
  if (!['get', 'head', 'options'].includes(method) && csrfToken) {
    config.headers['X-CSRF-Token'] = csrfToken
  }

  // Skip tenant ID for auth, subscription-plans, and tenant creation endpoints
  const isAuthRequest = config.url?.startsWith('/auth')
  const isSubscriptionPlansRequest = config.url?.startsWith('/subscription-plans')
  const isTenantCreationRequest = config.url === '/tenants' && config.method?.toLowerCase() === 'post'

  if (activeTenantId && !isAuthRequest && !isSubscriptionPlansRequest && !isTenantCreationRequest) {
    config.headers['X-Tenant-ID'] = activeTenantId
    if (!config.params || typeof config.params !== 'object') {
      config.params = {}
    }
    if (!('tenantId' in config.params)) {
      config.params.tenantId = activeTenantId
    }
  }
  return config
})

const SESSION_CHANGED_ERRORS = new Set(['InvalidCsrfToken', 'SessionTenantMismatch'])
const isRead = (config) => ['get', 'head', 'options'].includes(String(config?.method || 'get').toLowerCase())

let sessionCheck = null

/** Reads the session behind the cookie without binding this tab to it. */
function readCurrentSession() {
  sessionCheck ||= apiClient.get('/auth/session', { __sessionCheck: true })
    .then(({ data }) => data)
    .finally(() => { sessionCheck = null })
  return sessionCheck
}

/**
 * Compares the session with this tab and reports the outcome. Returns the
 * session (null when signed out), or undefined when nothing can be concluded.
 * `accepts` names sessions that the caller can use although they differ.
 */
export async function checkSession({ prompt = false, accepts } = {}) {
  const expected = getSessionIdentity()
  if (!expected) return undefined
  let session = null
  try {
    session = await readCurrentSession()
  } catch (error) {
    if (error.response?.status !== 401) return undefined
  }
  // The person signed out or switched in this tab while the check was running.
  if (!sameIdentity(expected, getSessionIdentity())) return undefined
  if (sessionTransitionDepth > 0 && !prompt) return undefined

  if (sameIdentity(expected, identityOf(session))) {
    setCsrfToken(session.csrfToken)
    resolveSessionConflict()
  } else if (!session || !accepts?.(session)) {
    reportSessionConflict(session, { prompt })
  }
  return session
}

/** Signing out and choosing a tenant do not depend on the tenant of this tab. */
function fitsAnySession(config, session) {
  if (config.url === '/auth/logout') return true
  return ['/auth/logout-all', '/auth/switch-tenant'].includes(config.url)
    && identityOf(session)?.userId === getSessionIdentity()?.userId
}

/**
 * Handles a refusal that happened because the shared session changed. The API
 * refuses these before the route runs, so repeating the request is safe, but
 * only for the same user and tenant.
 */
async function recoverSession(error) {
  const { config } = error
  const read = isRead(config)
  const accepts = (current) => fitsAnySession(config, current)
  const session = await checkSession({ prompt: !read, accepts })
  const identityKept = sameIdentity(config.__sessionIdentity, getSessionIdentity())

  if (session && identityKept && !config.__sessionRetried) {
    const fits = sameIdentity(config.__sessionIdentity, identityOf(session))
    const refusedBeforeRoute = read || SESSION_CHANGED_ERRORS.has(error.response?.data?.error)
    if (refusedBeforeRoute && (fits || accepts(session))) {
      if (!fits) setCsrfToken(session.csrfToken)
      return apiClient.request({ ...config, __sessionRetried: true })
    }
  }

  if (identityKept && getSessionConflict()) {
    // Reads wait, so that a failed refresh does not replace a page that holds
    // unsaved work. Writes fail at once: the person has to save again.
    if (read && !config.url?.startsWith('/auth/session')) {
      if (await waitForSession()) return apiClient.request({ ...config, __sessionRetried: false })
    } else if (error.response?.data && typeof error.response.data === 'object') {
      error.response.data.message = i18next.t('errors.InvalidCsrfToken')
    }
  }
  throw error
}

apiClient.interceptors.response.use(
  (response) => {
    const { config, data } = response
    if (!data?.csrfToken || config.__sessionCheck) return response

    const identity = getSessionIdentity()
    if (config.url === '/auth/session' && identity && !sameIdentity(identity, identityOf(data))) {
      // Taking over this token would let the open page write to another tenant.
      reportSessionConflict(data)
      return response
    }
    setCsrfToken(data.csrfToken)
    // Creating a tenant and accepting an invitation switch the session to it.
    const joinedTenantId = !config.url?.startsWith('/auth/') && data.membership && (data.tenant?.id || data.membership.tenantId)
    if (identity && joinedTenantId) {
      setSessionIdentity({ ...identity, tenantId: String(joinedTenantId) })
    }
    return response
  },
  (error) => {
    const { config } = error
    if (!config || config.__sessionCheck) return Promise.reject(error)

    const requestUrl = String(config.url || '')
    const errorCode = error.response?.data?.error
    const isSessionTransitionRequest = requestUrl.startsWith('/auth/switch-tenant')
    const isPendingMfaRequest = /^\/auth\/mfa\/(challenge|verify|email|cancel)$/.test(requestUrl)

    if (config.__sessionIdentity && SESSION_CHANGED_ERRORS.has(errorCode)) {
      return recoverSession(error)
    }

    if (!isPendingMfaRequest && shouldInvalidateSession({
      status: error.response?.status,
      errorCode,
      requestRevision: Number(config.__sessionRevision),
      currentRevision: sessionRevision,
      sessionTransitioning: sessionTransitionDepth > 0,
      isSessionTransitionRequest,
    })) {
      if (error.response.status === 401 && config.__sessionIdentity) {
        // The page may hold unsaved work, so it stays until the person decides.
        return requestUrl.startsWith('/auth/logout') ? Promise.reject(error) : recoverSession(error)
      }
      setCsrfToken(null)
      setActiveTenantId(null)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('contexthub:session-expired'))
      }
    }
    return Promise.reject(error)
  }
)

async function mfaSessionChange(path, payload) {
  sessionTransitionDepth += 1
  try { return await apiClient.post(`/auth/mfa/settings/${path}`, payload) }
  finally { sessionTransitionDepth = Math.max(0, sessionTransitionDepth - 1) }
}
export const mfaAPI = {
  challenge: () => apiClient.post('/auth/mfa/challenge', {}),
  verify: (method, code) => apiClient.post('/auth/mfa/verify', { method, code }),
  sendCode: () => apiClient.post('/auth/mfa/email', {}),
  cancel: () => apiClient.post('/auth/mfa/cancel', {}),
  settings: () => apiClient.get('/auth/mfa/settings'),
  enroll: (method, currentPassword) => apiClient.post('/auth/mfa/settings/enroll', { method, currentPassword }),
  confirm: (payload) => mfaSessionChange('confirm', payload),
  resendEnrollment: (challengeToken) => apiClient.post('/auth/mfa/settings/email', { challengeToken }),
  change: (action, currentPassword) => mfaSessionChange(action, { currentPassword }),
  snooze: () => apiClient.post('/auth/mfa/settings/reminder', {}),
}

// Auth API
export const authAPI = {
  login: (email, password) =>
    apiClient.post('/auth/login', { email, password }),

  session: () =>
    apiClient.get('/auth/session'),

  switchTenant: async (tenantId) => {
    sessionTransitionDepth += 1
    try {
      return await apiClient.post('/auth/switch-tenant', { tenantId })
    } finally {
      sessionTransitionDepth = Math.max(0, sessionTransitionDepth - 1)
    }
  },

  logout: () =>
    apiClient.post('/auth/logout', {}),

  logoutAll: () =>
    apiClient.post('/auth/logout-all', {}),
  
  register: (userData) =>
    apiClient.post('/auth/register', userData),
  
  me: () =>
    apiClient.get('/auth/session'),
  
  forgotPassword: (email) =>
    apiClient.post('/auth/forgot-password', { email }),

  resetPassword: (token, password) =>
    apiClient.post('/auth/reset-password', { token, password }),

  verifyEmail: (token) =>
    apiClient.post('/auth/verify-email', { token }),

  resendVerification: (email) =>
    apiClient.post('/auth/resend-verification', { email }),

  previewInvitation: (token) =>
    apiClient.get('/auth/invitations/preview', { params: { token } }),

  acceptInvitation: ({ token, password, firstName, lastName }) =>
    apiClient.post('/auth/invitations/accept', {
      token,
      ...(password ? { password } : {}),
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
    }),
}

// Users API
export const usersAPI = {
  getUsers: (params) =>
    apiClient.get('/users', { params }),
  
  getUser: (id) =>
    apiClient.get(`/users/${id}`),
  
  updateUser: (id, userData) =>
    apiClient.put(`/users/${id}`, userData),
  
  deleteUser: (id) =>
    apiClient.delete(`/users/${id}`),

  reinviteUser: (id) =>
    apiClient.post(`/users/${id}/reinvite`),

  getOwnProfile: () =>
    apiClient.get('/users/me'),

  updateOwnProfile: (payload) =>
    apiClient.put('/users/me', payload),
}

// Activities API
export const activitiesAPI = {
  getActivities: (params) =>
    apiClient.get('/activities', { params }),
  
  getRecentActivities: (limit = 10, tenantIdOverride) => {
    const tenantId = tenantIdOverride || activeTenantId
    return apiClient.get('/activities/recent', { 
      params: { limit, tenantId } 
    })
  },
}
