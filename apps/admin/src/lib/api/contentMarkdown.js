import { apiClient } from '../api.js'

const SETTINGS = '/tenant-settings/content-markdown'

export const getMarkdownOverview = async () => (await apiClient.get(SETTINGS)).data
export const setMarkdownEnabled = async (enabled) => (await apiClient.put(SETTINGS, { enabled })).data
export const generateMissingMarkdown = async () => (await apiClient.post(`${SETTINGS}/generate`, {})).data

export const getMarkdownStatus = async (id) => (await apiClient.get(`/contents/${id}/markdown/status`)).data
export const retryMarkdown = async (id) => (await apiClient.post(`/contents/${id}/markdown/retry`, {})).data
export const getMarkdownText = async (id) => (
  await apiClient.get(`/contents/${id}/markdown`, { responseType: 'text', transformResponse: (value) => value })
).data
