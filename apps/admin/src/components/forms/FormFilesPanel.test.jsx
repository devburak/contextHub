import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFormFileStats, getResponseFileDownload, listFormFiles } from '../../lib/api/forms'
import FormFilesPanel from './FormFilesPanel.jsx'

vi.mock('../../lib/api/forms', () => ({
  getFormFileStats: vi.fn(),
  listFormFiles: vi.fn(),
  getResponseFileDownload: vi.fn(),
}))

const bucket = (count, bytes) => ({ count, bytes })
const stats = {
  total: bucket(4, 4096),
  available: bucket(2, 3072),
  promoted: bucket(1, 512),
  removed: bucket(1, 512),
  availableByCategory: { image: bucket(1, 1024), document: bucket(1, 2048), video: bucket(0, 0), audio: bucket(0, 0) },
  nextDeletionAt: '2027-05-01T00:00:00Z',
}
const files = [
  { uploadId: 'up-1', responseId: 'resp-1', fieldName: 'cv', filename: 'cv.pdf', category: 'document', size: 2048,
    status: 'attached', scanStatus: 'not_scanned', receivedAt: '2026-11-18T10:00:00Z', retainUntil: '2027-05-17T00:00:00Z' },
  { uploadId: 'up-2', responseId: 'resp-2', fieldName: 'cv', filename: 'old.pdf', category: 'document', size: 512,
    status: 'expired', deleteReason: 'retention', scanStatus: 'not_scanned', receivedAt: '2026-01-01T10:00:00Z' },
]

describe('form files tab', () => {
  let root
  let container
  let client

  const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  const render = async (props = {}) => {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <FormFilesPanel formId="form-1" tenantId="tenant-1" {...props} />
      </QueryClientProvider>
    ))
    await flush()
  }
  const byTitle = (title) => [...container.querySelectorAll(`button[title="${title}"]`)]

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    getFormFileStats.mockResolvedValue(stats)
    listFormFiles.mockResolvedValue({ items: files, pagination: { page: 1, limit: 20, total: 2, pages: 1 } })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    client.clear()
    vi.clearAllMocks()
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  })

  it('shows counts, sizes and the stored files by type', async () => {
    await render()
    expect(getFormFileStats).toHaveBeenCalledWith({ id: 'form-1' })
    expect(container.textContent).toContain('Toplam alınan')
    expect(container.textContent).toContain('4.0 KB')
    expect(container.textContent).toContain('Görsel: 1 (1.0 KB)')
    expect(container.textContent).toContain('Belge: 1 (2.0 KB)')
    expect(container.textContent).not.toContain('Video:')
  })

  it('lists files and offers download only while a file is stored', async () => {
    await render()
    expect(container.textContent).toContain('cv.pdf')
    expect(container.textContent).toContain('Saklama süresi doldu')
    expect(byTitle('İndir')).toHaveLength(1)
    expect(byTitle('Yanıtı aç')).toHaveLength(2)
  })

  it('filters by state and type', async () => {
    await render()
    const status = container.querySelector('#files-status')
    await act(async () => {
      status.value = 'available'
      status.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    const category = container.querySelector('#files-category')
    await act(async () => {
      category.value = 'image'
      category.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()

    expect(listFormFiles).toHaveBeenLastCalledWith({
      id: 'form-1', page: 1, limit: 20, filters: { status: 'available', category: 'image', search: '' },
    })
  })

  it('opens the response and downloads with a fresh link', async () => {
    const onOpenResponse = vi.fn()
    getResponseFileDownload.mockResolvedValue({ url: 'https://r2.example/get' })
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await render({ onOpenResponse })

    await act(async () => byTitle('Yanıtı aç')[1].dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await act(async () => byTitle('İndir')[0].dispatchEvent(new MouseEvent('click', { bubbles: true })))

    expect(onOpenResponse).toHaveBeenCalledWith('resp-2')
    expect(getResponseFileDownload).toHaveBeenCalledWith({ formId: 'form-1', responseId: 'resp-1', uploadId: 'up-1' })
    expect(clickSpy).toHaveBeenCalledTimes(1)
    clickSpy.mockRestore()
  })
})
