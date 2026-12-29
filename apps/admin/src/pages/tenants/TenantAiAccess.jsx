import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { useAuth } from '../../contexts/AuthContext.jsx'
import TenantTabs from '../../components/TenantTabs.jsx'
import TextFilesCard from './TextFilesCard.jsx'
import { formatBytes } from '../../lib/formatBytes.js'
import { generateMissingMarkdown, getMarkdownOverview, setMarkdownEnabled } from '../../lib/api/contentMarkdown.js'

const card = 'rounded-lg border border-gray-200 bg-white p-6'
const button = 'inline-flex min-h-10 items-center justify-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50'

function ConfirmDialog({ enable, counts, busy, error, onClose, onConfirm }) {
  const { t } = useTranslation()
  const dialog = useRef(null)
  useEffect(() => {
    const node = dialog.current
    node?.showModal?.()
    return () => node?.close?.()
  }, [])
  const name = enable ? 'enable' : 'disable'
  const count = enable ? counts.published - counts.excluded : counts.ready
  return <dialog ref={dialog} aria-labelledby="ai-access-confirm" onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}
    className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-gray-200 bg-white p-6 text-gray-900 shadow-2xl backdrop:bg-black/50">
    <h2 id="ai-access-confirm" className="text-lg font-semibold">{t(`aiAccess.${name}_title`, { count })}</h2>
    <p className="mt-2 text-sm text-gray-600">{t(`aiAccess.${name}_text`)}</p>
    {enable && <p className="mt-4 flex gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
      <ExclamationTriangleIcon aria-hidden="true" className="h-5 w-5 shrink-0" />{t('aiAccess.members_warning')}
    </p>}
    {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    <div className="mt-6 flex flex-wrap justify-end gap-2">
      <button type="button" className={button} disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
      <button type="button" disabled={busy} onClick={onConfirm}
        className={`inline-flex min-h-10 items-center rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${enable ? 'bg-blue-600 hover:bg-blue-700' : 'bg-red-600 hover:bg-red-700'}`}>
        {t(`aiAccess.${name}_confirm`)}
      </button>
    </div>
  </dialog>
}

function MarkdownSettings({ tenantId }) {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const [asking, setAsking] = useState(false)
  const key = ['content-markdown', tenantId]
  const query = useQuery({
    queryKey: key,
    queryFn: getMarkdownOverview,
    refetchInterval: (data) => (data?.enabled && data.counts.waiting > 0 ? 10_000 : false),
  })
  const store = (data) => client.setQueryData(key, data)
  const toggle = useMutation({ mutationFn: setMarkdownEnabled, onSuccess: (data) => { store(data); setAsking(false) } })
  const generate = useMutation({ mutationFn: generateMissingMarkdown, onSuccess: store })

  if (query.isError) return <div role="alert" className={`${card} text-sm text-red-700`}>
    <p>{t('aiAccess.load_failed')}</p>
    <button type="button" className={`${button} mt-3`} onClick={() => query.refetch()}>{t('common.retry')}</button>
  </div>
  if (!query.data) return <p className="text-sm text-gray-500">{t('common.loading')}</p>

  const { enabled, counts, bytes, lastWrittenAt, attention } = query.data
  const target = Math.max(0, counts.published - counts.excluded)
  const percent = target ? Math.min(100, Math.round((counts.ready / target) * 100)) : 100
  const busy = generate.isLoading || counts.waiting > 0

  return <div className="max-w-3xl space-y-4">
    <section className={card}>
      <div className="flex items-start justify-between gap-6">
        <div>
          <h2 id="markdown-switch" className="text-lg font-semibold text-gray-900">{t('aiAccess.switch_title')}</h2>
          <p className="mt-1 text-sm text-gray-600">{t('aiAccess.switch_text')}</p>
        </div>
        <button type="button" role="switch" aria-checked={enabled} aria-labelledby="markdown-switch"
          onClick={() => { toggle.reset(); setAsking(true) }}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${enabled ? 'bg-blue-600' : 'bg-gray-300'}`}>
          <span className={`inline-block h-5 w-5 rounded-full bg-white transition-transform ${enabled ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
        </button>
      </div>
      {!enabled && <p className="mt-4 text-sm text-gray-600">{t('aiAccess.off_hint')}</p>}
    </section>

    {enabled && <section className={card} aria-labelledby="markdown-status">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="markdown-status" className="text-lg font-semibold text-gray-900">{t('aiAccess.status_title')}</h2>
        {lastWrittenAt && <p className="text-sm text-gray-500">{t('aiAccess.last_written', { date: new Date(lastWrittenAt).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' }) })}</p>}
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {['ready', 'waiting', 'excluded', 'failed'].map((name) => <div key={name} className="rounded-md bg-gray-50 p-3">
          <dt className="text-sm text-gray-600">{t(`aiAccess.count_${name}`)}</dt>
          <dd className={`text-2xl font-semibold ${name === 'failed' && counts.failed ? 'text-red-700' : 'text-gray-900'}`}>{counts[name]}</dd>
        </div>)}
      </dl>
      {counts.waiting > 0 && <div className="mt-4">
        <div role="progressbar" aria-label={t('aiAccess.status_title')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 overflow-hidden rounded-full bg-gray-100">
          <div className="h-full rounded-full bg-blue-600" style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-2 text-sm text-gray-600">{t('aiAccess.running')}</p>
      </div>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <button type="button" className={button} disabled={busy} onClick={() => generate.mutate()}>{t(busy ? 'aiAccess.generating' : 'aiAccess.generate')}</button>
        <span className="text-sm text-gray-500">{t('aiAccess.storage', { size: formatBytes(bytes, i18n.language) })}</span>
      </div>
      {generate.isError && <p role="alert" className="mt-3 text-sm text-red-700">{t('aiAccess.action_failed')}</p>}
    </section>}

    {enabled && attention.length > 0 && <section className={card} aria-labelledby="markdown-attention">
      <h2 id="markdown-attention" className="text-lg font-semibold text-gray-900">{t('aiAccess.attention_title')}</h2>
      <ul className="mt-3 divide-y divide-gray-100">
        {attention.map((item) => <li key={item.contentId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm">
          <div className="min-w-0">
            <p className="break-words font-medium text-gray-900">{item.title}</p>
            <p className="text-gray-600">{t(`aiAccess.code_${item.code}`, { blocks: item.blocks.join(', '), defaultValue: t('aiAccess.code_TEMPORARY') })}</p>
          </div>
          <Link to={`/contents/${item.contentId}`} className="font-medium text-blue-700 hover:underline">{t('aiAccess.open_content')}</Link>
        </li>)}
      </ul>
    </section>}

    {asking && <ConfirmDialog enable={!enabled} counts={counts} busy={toggle.isLoading}
      error={toggle.isError ? t('aiAccess.action_failed') : ''} onClose={() => setAsking(false)} onConfirm={() => toggle.mutate(!enabled)} />}
  </div>
}

export default function TenantAiAccess() {
  const { activeTenantId } = useAuth()
  const { t } = useTranslation()
  return <div className="space-y-6">
    <TenantTabs active="ai" />
    <header>
      <h1 className="text-2xl font-bold text-gray-900">{t('tenantTabs.ai')}</h1>
      <p className="mt-1 text-sm text-gray-600">{t('aiAccess.intro')}</p>
    </header>
    <MarkdownSettings key={String(activeTenantId)} tenantId={activeTenantId} />
    <TextFilesCard key={`text-${activeTenantId}`} tenantId={activeTenantId} />
  </div>
}
