import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { getMarkdownStatus, getMarkdownText, retryMarkdown } from '../../../lib/api/contentMarkdown.js'

const button = 'inline-flex min-h-10 items-center rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50'
const BADGES = {
  ready: 'bg-green-100 text-green-700',
  pending: 'bg-blue-100 text-blue-700',
  failed: 'bg-red-100 text-red-700',
}

export default function MarkdownPanel({ tenantId, contentId, revision, excluded, onExcludedChange, canManageSettings, className }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState('')
  const key = ['content-markdown-status', tenantId, contentId, revision]
  const status = useQuery({
    queryKey: key,
    queryFn: () => getMarkdownStatus(contentId),
    enabled: Boolean(contentId),
    // A future or postponed file is not on its way, so only fresh work is polled.
    refetchInterval: (data) => (data?.state === 'pending' && !data.code ? 5_000 : false),
  })
  const preview = useQuery({
    queryKey: ['content-markdown-text', tenantId, contentId, revision],
    queryFn: () => getMarkdownText(contentId),
    enabled: Boolean(contentId) && open,
    retry: false,
  })
  const retry = useMutation({ mutationFn: () => retryMarkdown(contentId), onSuccess: (data) => client.setQueryData(key, data) })

  const data = status.data
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(data.url)
      setCopied(t('contentMarkdown.copied'))
    } catch { setCopied(t('contentMarkdown.copy_failed')) }
  }

  return <section className={`${className} p-5`} aria-labelledby="content-markdown-title">
    <div className="flex flex-wrap items-center gap-3">
      <h3 id="content-markdown-title" className="text-sm font-semibold text-gray-900">{t('contentMarkdown.title')}</h3>
      {data && <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${BADGES[data.state] || 'bg-gray-100 text-gray-700'}`}>{t(`contentMarkdown.state_${data.state}`)}</span>}
    </div>

    {!contentId && <p className="mt-2 text-sm text-gray-600">{t('contentMarkdown.new_hint')}</p>}
    {status.isError && <p role="alert" className="mt-2 text-sm text-red-700">{t('contentMarkdown.status_failed')}</p>}
    {data?.state === 'disabled' && <p className="mt-2 text-sm text-gray-600">
      {t('contentMarkdown.disabled_hint')}{' '}
      {canManageSettings && <Link to="/varliklar/ai-erisimi" className="font-medium text-blue-700 hover:underline">{t('contentMarkdown.open_settings')}</Link>}
    </p>}
    {data?.state === 'unpublished' && <p className="mt-2 text-sm text-gray-600">{t('contentMarkdown.unpublished_hint')}</p>}
    {data?.code && <p className="mt-2 text-sm text-red-700">{t(`aiAccess.code_${data.code}`)}</p>}
    {data?.blocks?.length > 0 && <p className="mt-2 text-sm text-amber-800">{t('aiAccess.code_UNKNOWN_BLOCK', { blocks: data.blocks.join(', ') })}</p>}

    {data?.url && <a href={data.url} target="_blank" rel="noopener noreferrer" className="mt-3 block break-all rounded-md bg-gray-50 px-3 py-2 font-mono text-xs text-blue-700 hover:underline">{data.url}</a>}

    {contentId && <div className="mt-3 flex flex-wrap items-center gap-2">
      <button type="button" className={button} aria-expanded={open} onClick={() => setOpen((value) => !value)}>{t(open ? 'contentMarkdown.hide_preview' : 'contentMarkdown.preview')}</button>
      {data?.url && <button type="button" className={button} onClick={copy}>{t('contentMarkdown.copy')}</button>}
      {data?.state === 'failed' && <button type="button" className={button} disabled={retry.isLoading} onClick={() => retry.mutate()}>{t('common.retry')}</button>}
      {copied && <span role="status" className="text-sm text-gray-600">{copied}</span>}
    </div>}
    {retry.isError && <p role="alert" className="mt-2 text-sm text-red-700">{t('aiAccess.action_failed')}</p>}

    {open && <div className="mt-3">
      <p className="mb-2 text-xs text-gray-500">{t('contentMarkdown.preview_hint')}</p>
      {preview.isError
        ? <p role="alert" className="text-sm text-red-700">{t('contentMarkdown.preview_failed')}</p>
        : <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-gray-200 bg-gray-50 p-3 text-xs text-gray-800">{preview.data ?? t('common.loading')}</pre>}
    </div>}

    <label className="mt-4 flex items-start gap-2 border-t border-gray-100 pt-4 text-sm text-gray-800">
      <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-gray-300" checked={excluded} onChange={(event) => onExcludedChange(event.target.checked)} />
      <span>{t('contentMarkdown.exclude')}<span className="block text-gray-500">{t('contentMarkdown.exclude_hint')}</span></span>
    </label>
  </section>
}
