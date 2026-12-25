import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Fastify = require('fastify')
const auth = require('../middleware/auth')
const auditService = require('../services/auditService')
const formUploadService = require('../services/formUploadService')
const formResponseExportService = require('../services/formResponseExportService')
const routePath = require.resolve('./forms')

const tenantId = '64b000000000000000000001'
const base = '/forms/64b0000000000000000000f1/responses/64b0000000000000000000a1/files/up-1'
const { FormUploadError } = formUploadService
let app

const call = (method, url, role = 'admin') => app.inject({ method, url, headers: { 'x-test-role': role } })

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(auth, 'tenantContext').mockImplementation(async (request) => {
    request.tenantId = tenantId
  })
  // The real role guards (requireEditor / requireAdmin) run against this role.
  vi.spyOn(auth, 'authenticate').mockImplementation(async (request) => {
    request.user = { _id: 'user-1' }
    request.userRole = request.headers['x-test-role']
  })
  vi.spyOn(auditService, 'logSecurityEvent').mockResolvedValue({})

  delete require.cache[routePath]
  app = Fastify()
  await app.register(require(routePath))
})

afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  delete require.cache[routePath]
})

describe('admin form file routes', () => {
  it('reports upload availability to any member', async () => {
    vi.spyOn(formUploadService, 'getCapabilities').mockResolvedValue({ ready: false, configured: true })
    const response = await call('GET', '/forms/uploads/status', 'viewer')

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: { ready: false, configured: true } })
    expect(formUploadService.getCapabilities).toHaveBeenCalledWith({ tenantId })
  })

  it('lets editors download but not publish files', async () => {
    vi.spyOn(formUploadService, 'getDownloadLink').mockResolvedValue({ url: 'https://r2.example/get', uploadId: 'up-1', filename: 'cv.pdf' })
    const promote = vi.spyOn(formUploadService, 'promoteUpload')

    const download = await call('GET', `${base}/download`, 'editor')
    const publish = await call('POST', `${base}/promote`, 'editor')
    const viewerDownload = await call('GET', `${base}/download`, 'viewer')

    expect(download.statusCode).toBe(200)
    expect(download.headers['cache-control']).toBe('no-store')
    expect(publish.statusCode).toBe(403)
    expect(viewerDownload.statusCode).toBe(403)
    expect(promote).not.toHaveBeenCalled()
  })

  it('publishes for admins and records who did it', async () => {
    vi.spyOn(formUploadService, 'promoteUpload').mockResolvedValue({
      uploadId: 'up-1', filename: 'cv.pdf', mediaId: 'media-1', url: 'https://cdn.example/x.pdf',
    })

    const response = await call('POST', `${base}/promote`, 'admin')

    expect(response.statusCode).toBe(200)
    expect(response.json().media).toMatchObject({ mediaId: 'media-1' })
    expect(formUploadService.promoteUpload).toHaveBeenCalledWith({
      tenantId,
      formId: '64b0000000000000000000f1',
      responseId: '64b0000000000000000000a1',
      uploadId: 'up-1',
      userId: 'user-1',
    })
    expect(auditService.logSecurityEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'form.file.promote',
      userId: 'user-1',
      tenantId,
      metadata: expect.objectContaining({ uploadId: 'up-1', mediaId: 'media-1' }),
    }))
  })

  it('returns the reason a file cannot be published', async () => {
    vi.spyOn(formUploadService, 'promoteUpload').mockRejectedValue(
      new FormUploadError('PromotionRequiresScan', 'This file type can be published only after it has been scanned', 409)
    )
    const response = await call('POST', `${base}/promote`, 'owner')

    expect(response.statusCode).toBe(409)
    expect(response.json()).toMatchObject({ error: 'PromotionRequiresScan' })
    expect(auditService.logSecurityEvent).not.toHaveBeenCalled()
  })

  it('exports responses as an attachment for editors and records it', async () => {
    vi.spyOn(formResponseExportService, 'exportResponses').mockResolvedValue({
      filename: 'basvuru-yanitlar-20261119.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: Buffer.from('PK-data'),
      rowCount: 7,
    })
    const url = '/forms/64b0000000000000000000f1/responses/export?format=xlsx&status=processed&startDate=2026-11-01T00:00:00Z'

    const viewer = await call('GET', url, 'viewer')
    const response = await call('GET', url, 'editor')

    expect(viewer.statusCode).toBe(403)
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(response.headers['content-disposition']).toBe('attachment; filename="basvuru-yanitlar-20261119.xlsx"')
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.rawPayload.toString()).toBe('PK-data')
    expect(formResponseExportService.exportResponses).toHaveBeenCalledWith({
      tenantId,
      formId: '64b0000000000000000000f1',
      format: 'xlsx',
      locale: 'tr',
      filters: { status: 'processed', startDate: '2026-11-01T00:00:00Z', endDate: undefined },
    })
    expect(auditService.logSecurityEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'form.responses.export',
      metadata: expect.objectContaining({ format: 'xlsx', rows: 7 }),
    }))
  })

  it('explains an export that is too large', async () => {
    vi.spyOn(formResponseExportService, 'exportResponses').mockRejectedValue(
      new formResponseExportService.FormExportError('ExportTooLarge', 'too many', 422, { count: 20000, max: 10000 })
    )
    const response = await call('GET', '/forms/64b0000000000000000000f1/responses/export', 'admin')
    expect(response.statusCode).toBe(422)
    expect(response.json()).toMatchObject({ error: 'ExportTooLarge', details: { count: 20000, max: 10000 } })
    expect(auditService.logSecurityEvent).not.toHaveBeenCalled()
  })

  it('lists files and statistics for any member', async () => {
    vi.spyOn(formUploadService, 'listFormFiles').mockResolvedValue({ items: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } })
    vi.spyOn(formUploadService, 'getFormFileStats').mockResolvedValue({ total: { count: 0, bytes: 0 } })

    const list = await call('GET', '/forms/64b0000000000000000000f1/files?status=available&category=image&search=cv&page=2', 'viewer')
    const stats = await call('GET', '/forms/64b0000000000000000000f1/files/stats', 'viewer')
    const badFilter = await call('GET', '/forms/64b0000000000000000000f1/files?status=everything', 'viewer')

    expect(list.statusCode).toBe(200)
    expect(formUploadService.listFormFiles).toHaveBeenCalledWith({
      tenantId,
      formId: '64b0000000000000000000f1',
      filters: { status: 'available', category: 'image', search: 'cv' },
      pagination: { page: 2, limit: 20 },
    })
    expect(stats.json()).toEqual({ stats: { total: { count: 0, bytes: 0 } } })
    expect(badFilter.statusCode).toBe(400)
  })
})
