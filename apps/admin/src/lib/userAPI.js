import { apiClient } from './api.js'

export const userAPI = {
  // Tüm kullanıcıları getir
  getUsers: async (params = {}) => {
    const { data } = await apiClient.get('/users', { params })
    const rawUsers = Array.isArray(data?.users) ? data.users : []

    const mappedUsers = rawUsers.map((user) => {
      const createdAtDate = user.createdAt ? new Date(user.createdAt) : null
      const lastLoginDate = user.lastLoginAt ? new Date(user.lastLoginAt) : null

      const createdAt = createdAtDate && !Number.isNaN(createdAtDate.getTime())
        ? createdAtDate.toISOString()
        : null
      const lastLoginAt = lastLoginDate && !Number.isNaN(lastLoginDate.getTime())
        ? lastLoginDate.toISOString()
        : null

      const lastInvitedAtDate = user.lastInvitedAt ? new Date(user.lastInvitedAt) : null
      const inviteExpiresAtDate = user.inviteTokenExpiresAt ? new Date(user.inviteTokenExpiresAt) : null

      const lastInvitedAt = lastInvitedAtDate && !Number.isNaN(lastInvitedAtDate.getTime())
        ? lastInvitedAtDate.toISOString()
        : null
      const inviteExpiresAt = inviteExpiresAtDate && !Number.isNaN(inviteExpiresAtDate.getTime())
        ? inviteExpiresAtDate.toISOString()
        : null

      return {
        id: user.id || user._id || '',
        email: user.email || '',
        firstName: user.firstName || '',
        lastName: user.lastName || '',
        username: user.username || (user.email ? user.email.split('@')[0] : ''),
        role: user.role || 'viewer',
        status: user.status || 'active',
        createdAt,
        lastLoginAt,
        lastInvitedAt,
        inviteExpiresAt
      }
    })

    const pagination = (() => {
      if (!data?.pagination) {
        return null
      }

      const {
        page = 1,
        limit = 10,
        total = 0,
        pages = 0,
        offset = 0,
        hasPrevPage = false,
        hasNextPage = false
      } = data.pagination

      const totalDocs = Number.isFinite(total) ? total : 0
      const pageSize = Number.isFinite(limit) && limit > 0 ? limit : 10
      const currentOffset = Number.isFinite(offset) && offset >= 0 ? offset : 0

      return {
        page,
        limit: pageSize,
        totalDocs,
        totalPages: pages,
        offset: currentOffset,
        hasPrevPage,
        hasNextPage
      }
    })()

    return {
      data: mappedUsers,
      pagination
    }
  },

  // Tek kullanıcı getir
  getUser: async (id) => {
    const { data } = await apiClient.get(`/users/${id}`)
    if (!data?.user) {
      return { user: null }
    }

    const rawUser = data.user
    const rawMembership = rawUser.membership || null

    const normalizedMembership = rawMembership
      ? {
          ...rawMembership,
          id: rawMembership.id || rawMembership._id || null,
          role: rawMembership.role || rawMembership.roleKey || rawUser.role || null,
          status: rawMembership.status || rawUser.status || 'active',
          roleMeta: rawMembership.roleMeta
            ? {
                ...rawMembership.roleMeta,
                id: rawMembership.roleMeta.id
                  || rawMembership.roleMeta._id
                  || rawMembership.roleMeta.key
                  || null,
                key: rawMembership.roleMeta.key,
                name: rawMembership.roleMeta.name
                  || rawMembership.roleMeta.key
                  || '',
              }
            : null,
        }
      : null

    return {
      user: {
        ...rawUser,
        id: rawUser.id || rawUser._id || '',
        firstName: rawUser.firstName || '',
        lastName: rawUser.lastName || '',
        email: rawUser.email || '',
        username: rawUser.username || rawUser.email?.split('@')[0] || '',
        status: rawUser.status || normalizedMembership?.status || 'active',
        role: rawUser.role || normalizedMembership?.role || 'viewer',
        membership: normalizedMembership,
      }
    }
  },

  // Mevcut kullanıcıyı tenant'a davet et
  inviteUser: async (inviteData) => {
    const { data } = await apiClient.post('/users/invite', inviteData)
    return data
  },

  // Kullanıcı güncelle
  updateUser: async (id, userData) => {
    const { data } = await apiClient.put(`/users/${id}`, userData)
    return data
  },

  // Kullanıcı sil
  deleteUser: async (id) => {
    const { data } = await apiClient.delete(`/users/${id}`)
    return data
  },

  // Kullanıcıyı tekrar davet et
  reinviteUser: async (id) => {
    const { data } = await apiClient.post(`/users/${id}/reinvite`)
    return data
  },

  // Kullanıcı durumunu değiştir (aktif/pasif)
  toggleUserStatus: async (id) => {
    const { data } = await apiClient.patch(`/users/${id}/toggle-status`)
    return data
  },

  // Kullanıcı rolünü değiştir
  updateUserRole: async (id, role) => {
    const { data } = await apiClient.put(`/users/${id}/role`, { role })
    return data
  },

  // Aktif kullanıcı bilgilerini getir
  getCurrentUser: async () => {
    const { data } = await apiClient.get('/users/me')
    return data
  },

  // Profil bilgilerini güncelle
  updateProfile: async (profileData) => {
    const { data } = await apiClient.put('/users/me', profileData)
    return data
  },

  getAccountDeletionPreflight: async () => {
    const { data } = await apiClient.get('/users/me/deletion-preflight')
    return data
  },

  // Hesabı anonimleştir ve üyelikleri sonlandır
  // Kimlik kanıtıyla yeni adrese kod ister; adres onaylanana kadar değişmez.
  requestEmailChange: async (payload) => {
    const { data } = await apiClient.post('/users/me/email-change', payload)
    return data
  },

  confirmEmailChange: async (payload) => {
    const { data } = await apiClient.post('/users/me/email-change/confirm', payload)
    return data
  },

  // payload: şifre ya da { challengeToken, code } + confirmation
  deleteAccount: async (payload) => {
    const { data } = await apiClient.delete('/users/me', { data: payload })
    return data
  },

  // Yıkıcı işlemlerde sunulacak kimlik doğrulama yöntemleri
  getVerificationMethods: async () => {
    const { data } = await apiClient.get('/users/me/verification-methods')
    return data
  },

  sendVerificationCode: async ({ action, tenantId }) => {
    const { data } = await apiClient.post('/users/me/verification-code', {
      action,
      ...(tenantId ? { tenantId } : {})
    })
    return data
  },

  // Varlık üyeliğinden ayrıl
  leaveMembership: async (membershipId, { password }) => {
    const { data } = await apiClient.post(`/memberships/${membershipId}/leave`, { password })
    return data
  },

  // Sahiplik devri talebi gönder
  requestOwnershipTransfer: async (tenantId, { email, password }) => {
    const { data } = await apiClient.post(`/tenants/${tenantId}/transfer-ownership`, {
      email,
      password
    })
    return data
  },

  // Şifre değiştir
  changePassword: async ({ currentPassword, newPassword }) => {
    const { data } = await apiClient.put('/users/me/password', {
      currentPassword,
      newPassword
    })
    return data
  }
}
