import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { formatBytes } from '../../lib/formatBytes.js'
import { getTextFile, publishTextFile, saveTextFile } from '../../lib/api/textFiles.js'
import { createBeforeUnloadHandler } from '../contents/utils/unsavedChangesGuard.js'

const FILES = ['llms.txt', 'llms-full.txt']
const MAX_BYTES = 1024 * 1024
const button = 'inline-flex min-h-10 items-center justify-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50'
const primary = 'inline-flex min-h-10 items-center justify-center rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50'

function TextFileEditor({ tenantId, name, hidden, onDirty }) {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const key = ['text-file', tenantId, name]
  // The draft remembers which version it started from, so the server can notice a newer one.
  const [draft, setDraft] = useState(null)
  const [conflict, setConflict] = useState(null)
  const [notice, setNotice] = useState('')
  const query = useQuery({
    queryKey: key,
    queryFn: () => getTextFile(name),
    refetchInterval: (data) => (data?.syncing ? 15_000 : false),
  })
  const file = query.data
  const dirty = Boolean(draft && file && draft.content !== file.content)
  useEffect(() => { onDirty(name, dirty) }, [dirty, name, onDirty])

  const save = useMutation({
    mutationFn: saveTextFile,
    onSuccess: (data) => { client.setQueryData(key, data); setDraft(null); setConflict(null); setNotice(t('textFiles.saved')) },
    onError: (error) => {
      const { code, version } = error.response?.data || {}
      if (code === 'VERSION_CONFLICT') setConflict({ version })
    },
  })
  const publish = useMutation({
    mutationFn: publishTextFile,
    onSuccess: (data) => client.setQueryData(key, data),
  })
  const loadLatest = async () => {
    await query.refetch()
    setDraft(null); setConflict(null); save.reset()
  }
  const copy = async () => {
    try { await navigator.clipboard.writeText(file.url); setNotice(t('textFiles.copied')) } catch { setNotice(t('textFiles.copy_failed')) }
  }

  const id = `text-file-${name}`
  if (query.isError && !file) return <div hidden={hidden} role="alert" className="mt-4 text-sm text-red-700">
    <p>{t('textFiles.load_failed')}</p>
    <button type="button" className={`${button} mt-3`} onClick={() => query.refetch()}>{t('common.retry')}</button>
  </div>
  if (!file) return <p hidden={hidden} className="mt-4 text-sm text-gray-500">{t('common.loading')}</p>

  const content = draft ? draft.content : file.content
  const bytes = new Blob([content]).size
  const tooLarge = bytes > MAX_BYTES
  const submit = (version) => { setNotice(''); save.mutate({ name, content, version }) }
  const status = !file.published ? 'private' : file.syncing ? 'syncing' : file.url ? 'public' : 'empty'

  return <div hidden={hidden} role="tabpanel" aria-labelledby={`${id}-tab`} className="mt-4">
    <label htmlFor={id} className="text-sm font-medium text-gray-900">{t('textFiles.content_label', { name })}</label>
    <textarea id={id} value={content} spellCheck={false} rows={16} aria-describedby={`${id}-info`}
      placeholder={t(`textFiles.placeholder_${name === 'llms.txt' ? 'index' : 'full'}`)}
      onChange={(event) => { setNotice(''); setDraft({ content: event.target.value, version: draft ? draft.version : file.version }) }}
      className="mt-2 block w-full resize-y rounded-md border border-gray-300 bg-white p-3 font-mono text-sm leading-6 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
    <div id={`${id}-info`} className="mt-2 flex flex-wrap justify-between gap-x-4 text-sm text-gray-500">
      <span>{file.source ? t(`textFiles.source_${file.source}`, { date: new Date(file.updatedAt).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' }) }) : t('textFiles.never_written')}</span>
      <span className={tooLarge ? 'text-red-700' : ''}>{formatBytes(bytes, i18n.language)} / 1 MB</span>
    </div>

    {conflict && <div role="alert" className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
      <p>{t('textFiles.conflict')}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={button} disabled={save.isLoading} onClick={loadLatest}>{t('textFiles.conflict_load')}</button>
        <button type="button" className={button} disabled={save.isLoading} onClick={() => submit(conflict.version)}>{t('textFiles.conflict_keep')}</button>
      </div>
    </div>}
    {save.isError && !conflict && <p role="alert" className="mt-3 text-sm text-red-700">{t('textFiles.save_failed')}</p>}

    <div className="mt-4 flex flex-wrap items-center gap-3">
      <button type="button" className={primary} disabled={!dirty || tooLarge || save.isLoading || Boolean(conflict)} onClick={() => submit(draft.version)}>{t(save.isLoading ? 'common.saving' : 'common.save')}</button>
      {dirty && <button type="button" className={button} disabled={save.isLoading} onClick={() => { setDraft(null); setConflict(null); save.reset() }}>{t('textFiles.discard')}</button>}
      {notice && <span role="status" className="text-sm text-gray-600">{notice}</span>}
    </div>

    <div className="mt-6 border-t border-gray-100 pt-4">
      <label className="flex items-start gap-2 text-sm text-gray-900">
        <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-gray-300" checked={file.published} disabled={publish.isLoading}
          onChange={(event) => publish.mutate({ name, published: event.target.checked })} />
        <span>{t('textFiles.publish')}<span className="block text-gray-600">{t(`textFiles.status_${status}`)}</span></span>
      </label>
      {publish.isError && <p role="alert" className="mt-2 text-sm text-red-700">{t('aiAccess.action_failed')}</p>}
      {file.url && <div className="mt-3 flex flex-wrap items-center gap-2">
        <a href={file.url} target="_blank" rel="noopener noreferrer" className="min-w-0 break-all rounded-md bg-gray-50 px-3 py-2 font-mono text-xs text-blue-700 hover:underline">{file.url}</a>
        <button type="button" className={button} onClick={copy}>{t('textFiles.copy')}</button>
      </div>}
      {file.url && <p className="mt-2 text-sm text-gray-600">{t('textFiles.site_hint', { name })}</p>}
    </div>
  </div>
}

export default function TextFilesCard({ tenantId }) {
  const { t } = useTranslation()
  const [active, setActive] = useState(FILES[0])
  const [dirty, setDirty] = useState({})
  const [markDirty] = useState(() => (name, value) => setDirty((current) => (Boolean(current[name]) === value ? current : { ...current, [name]: value })))
  const unsaved = Object.values(dirty).some(Boolean)
  useEffect(() => {
    if (!unsaved) return undefined
    const warn = createBeforeUnloadHandler(() => true)
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  return <section className="max-w-3xl rounded-lg border border-gray-200 bg-white p-6" aria-labelledby="text-files-title">
    <h2 id="text-files-title" className="text-lg font-semibold text-gray-900">{t('textFiles.title')}</h2>
    <p className="mt-1 text-sm text-gray-600">{t('textFiles.intro')}</p>
    <div role="tablist" aria-labelledby="text-files-title" className="mt-4 flex gap-2">
      {FILES.map((name) => <button key={name} id={`text-file-${name}-tab`} type="button" role="tab" aria-selected={active === name} onClick={() => setActive(name)}
        className={`min-h-10 rounded-md px-3 py-2 font-mono text-sm ${active === name ? 'bg-blue-50 font-semibold text-blue-700' : 'text-gray-600 hover:bg-gray-50'}`}>
        {name}{dirty[name] && <span className="ml-2 font-sans text-xs font-normal text-amber-700">{t('textFiles.unsaved')}</span>}
      </button>)}
    </div>
    {FILES.map((name) => <TextFileEditor key={name} tenantId={tenantId} name={name} hidden={active !== name} onDirty={markDirty} />)}
  </section>
}
