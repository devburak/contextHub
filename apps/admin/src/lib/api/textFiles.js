import { apiClient } from '../api.js'

const path = (name) => `/text-files/${name}`

export const getTextFile = async (name) => (await apiClient.get(path(name))).data.file
export const saveTextFile = async ({ name, content, version }) => (await apiClient.put(path(name), { content, version })).data.file
export const publishTextFile = async ({ name, published }) => (await apiClient.put(`${path(name)}/published`, { published })).data.file
