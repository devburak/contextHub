import { apiClient } from '../api.js';

const BASE = '/forms';

/**
 * List forms with filters and pagination
 */
export async function listForms({ page = 1, limit = 20, filters = {} } = {}) {
  const params = { page, limit };
  if (filters.status) params.status = filters.status;
  if (filters.search) params.search = filters.search;

  const response = await apiClient.get(BASE, { params });
  return response.data;
}

/**
 * Get a single form by ID
 */
export async function getForm({ id }) {
  const response = await apiClient.get(`${BASE}/${id}`);
  return response.data.form;
}

/**
 * Create a new form
 */
export async function createForm({ data }) {
  const response = await apiClient.post(BASE, data);
  return response.data.form;
}

/**
 * Update an existing form
 */
export async function updateForm({ id, data }) {
  const response = await apiClient.put(`${BASE}/${id}`, data);
  return response.data.form;
}

/**
 * Publish a form
 */
export async function publishForm({ id }) {
  const response = await apiClient.post(`${BASE}/${id}/publish`);
  return response.data.form;
}

/**
 * Archive a form
 */
export async function archiveForm({ id }) {
  const response = await apiClient.post(`${BASE}/${id}/archive`);
  return response.data.form;
}

/**
 * Delete a form
 */
export async function deleteForm({ id }) {
  const response = await apiClient.delete(`${BASE}/${id}`);
  return response.data;
}

/**
 * Get version history for a form
 */
export async function getFormVersions({ id, page = 1, limit = 20 } = {}) {
  const response = await apiClient.get(`${BASE}/${id}/versions`, {
    params: { page, limit }
  });
  return response.data;
}

/**
 * Restore a form from a specific version
 */
export async function restoreFormVersion({ id, version }) {
  const response = await apiClient.post(`${BASE}/${id}/restore/${version}`);
  return response.data.form;
}

/**
 * Duplicate a form
 */
export async function duplicateForm({ id, title }) {
  const response = await apiClient.post(`${BASE}/${id}/duplicate`, { title });
  return response.data.form;
}

/**
 * Check if a slug is available
 */
export async function checkFormSlug({ slug, formId }) {
  const response = await apiClient.get(`${BASE}/check-slug`, {
    params: { slug, formId }
  });
  return response.data;
}

/**
 * Get form responses
 */
export async function getFormResponses({ id, page = 1, limit = 20, filters = {} } = {}) {
  const params = { page, limit };
  if (filters.status) params.status = filters.status;
  if (filters.startDate) params.startDate = filters.startDate;
  if (filters.endDate) params.endDate = filters.endDate;

  const response = await apiClient.get(`${BASE}/${id}/responses`, { params });
  return response.data;
}

/**
 * Get a single form response by ID
 */
export async function getFormResponse({ formId, responseId }) {
  const response = await apiClient.get(`${BASE}/${formId}/responses/${responseId}`);
  return response.data.response;
}

/**
 * Delete a form response
 */
export async function deleteFormResponse({ formId, responseId }) {
  const response = await apiClient.delete(`${BASE}/${formId}/responses/${responseId}`);
  return response.data;
}

/**
 * Mark a form response as spam
 */
export async function markResponseAsSpam({ formId, responseId }) {
  const response = await apiClient.post(`${BASE}/${formId}/responses/${responseId}/spam`);
  return response.data;
}

export async function permanentlyDeleteFormResponse({ formId, responseId }) {
  const response = await apiClient.delete(`${BASE}/${formId}/responses/${responseId}/permanent`);
  return response.data;
}

export async function updateFormResponseStatus({ formId, responseId, status }) {
  const response = await apiClient.patch(`${BASE}/${formId}/responses/${responseId}/status`, { status });
  return response.data;
}

/**
 * Whether this tenant can receive files through forms, and the limits that apply
 */
export async function getFormUploadStatus() {
  const response = await apiClient.get(`${BASE}/uploads/status`);
  return response.data.status;
}

/**
 * Short-lived (60 s) download link for a file submitted with a response
 */
export async function getResponseFileDownload({ formId, responseId, uploadId }) {
  const response = await apiClient.get(
    `${BASE}/${formId}/responses/${responseId}/files/${encodeURIComponent(uploadId)}/download`
  );
  return response.data.file;
}

/**
 * Move a submitted file to the public media library (admins and owners only)
 */
export async function promoteResponseFile({ formId, responseId, uploadId }) {
  const response = await apiClient.post(
    `${BASE}/${formId}/responses/${responseId}/files/${encodeURIComponent(uploadId)}/promote`
  );
  return response.data.media;
}

/**
 * Download responses as CSV or XLSX. Resolves to { blob, filename }.
 */
export async function exportFormResponses({ id, format = 'csv', filters = {} }) {
  const params = { format };
  if (filters.status) params.status = filters.status;
  if (filters.startDate) params.startDate = filters.startDate;
  if (filters.endDate) params.endDate = filters.endDate;

  const response = await apiClient.get(`${BASE}/${id}/responses/export`, { params, responseType: 'blob' });
  const disposition = response.headers?.['content-disposition'] || '';
  const match = disposition.match(/filename="([^"]+)"/);
  return { blob: response.data, filename: match ? match[1] : `responses.${format}` };
}

/**
 * Files received by a form (Files tab)
 */
export async function listFormFiles({ id, page = 1, limit = 20, filters = {} } = {}) {
  const params = { page, limit };
  if (filters.status) params.status = filters.status;
  if (filters.category) params.category = filters.category;
  if (filters.search) params.search = filters.search;
  const response = await apiClient.get(`${BASE}/${id}/files`, { params });
  return response.data;
}

export async function getFormFileStats({ id }) {
  const response = await apiClient.get(`${BASE}/${id}/files/stats`);
  return response.data.stats;
}

/**
 * Forms API object with all methods
 */
export const formsApi = {
  listForms: (params) => listForms(params || {}),
  getForm: (id) => getForm({ id }),
  createForm: (data) => createForm({ data }),
  updateForm: (id, data) => updateForm({ id, data }),
  publishForm: (id) => publishForm({ id }),
  archiveForm: (id) => archiveForm({ id }),
  deleteForm: (id) => deleteForm({ id }),
  getFormVersions: (id, params = {}) => getFormVersions({ id, ...params }),
  restoreFormVersion: (id, version) => restoreFormVersion({ id, version }),
  duplicateForm: (id, title) => duplicateForm({ id, title }),
  checkFormSlug: (slug, formId) => checkFormSlug({ slug, formId }),
  getFormResponses: (id, params = {}) => getFormResponses({ id, ...params }),
  getFormResponse: (formId, responseId) => getFormResponse({ formId, responseId }),
  deleteFormResponse: (formId, responseId) => deleteFormResponse({ formId, responseId }),
  markResponseAsSpam: (formId, responseId) => markResponseAsSpam({ formId, responseId }),
  permanentlyDeleteFormResponse: (formId, responseId) => permanentlyDeleteFormResponse({ formId, responseId }),
  updateFormResponseStatus: (formId, responseId, status) => updateFormResponseStatus({ formId, responseId, status }),
  getFormUploadStatus: () => getFormUploadStatus(),
  getResponseFileDownload: (formId, responseId, uploadId) => getResponseFileDownload({ formId, responseId, uploadId }),
  promoteResponseFile: (formId, responseId, uploadId) => promoteResponseFile({ formId, responseId, uploadId }),
  exportFormResponses: (id, params = {}) => exportFormResponses({ id, ...params }),
  listFormFiles: (id, params = {}) => listFormFiles({ id, ...params }),
  getFormFileStats: (id) => getFormFileStats({ id }),
};
