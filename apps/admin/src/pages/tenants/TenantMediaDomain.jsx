import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { apiClient } from '../../lib/api.js'
import TenantTabs from '../../components/TenantTabs.jsx'

const path = '/tenant-settings/media-domain'
const button = 'rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50'

function DomainSettings({ tenantId }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [hostname, setHostname] = useState('')
  const [notice, setNotice] = useState('')
  const key = ['tenant-media-domain', tenantId]
  const query = useQuery({ queryKey: key, queryFn: async () => (await apiClient.get(path)).data })
  const mutation = useMutation({
    mutationFn: async action => {
      if (action === 'start') return (await apiClient.put(path, { hostname })).data
      if (action === 'remove') return (await apiClient.delete(path)).data
      return (await apiClient.post(path + '/' + action, {})).data
    },
    onSuccess: (data, action) => {
      if (action === 'email') setNotice(t('mediaDomain.sent', { count: data.recipients }))
      else { client.setQueryData(key, data); setHostname(''); setNotice('') }
    },
  })
  const change = action => { setNotice(''); mutation.mutate(action) }
  const busy = mutation.isPending || mutation.isLoading
  const state = query.data
  if (query.isError) return <p role="alert">{query.error.response?.data?.message || t('mediaDomain.error')}</p>
  if (!state) return <p>{t('mediaDomain.loading')}</p>
  if (!state.eligible && !state.hostname) return <p>{t('mediaDomain.paid')}</p>
  return <section className="max-w-3xl space-y-5 rounded-lg border bg-white p-6">
    {state.hostname ? <>
      <div><h2 className="text-lg font-semibold">{state.hostname}</h2>
        <p className="mt-1 text-sm text-gray-600">{t('mediaDomain.' + state.phase)}</p></div>
      {state.phase !== 'active' && <p className="text-sm">{t('mediaDomain.instructions')}</p>}
      <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead><tr>{['type', 'name', 'value'].map(k => <th key={k} className="border-b p-2">{t('mediaDomain.' + k)}</th>)}</tr></thead>
        <tbody>{state.records.map(r => <tr key={r.type + r.name + r.value}>{[r.type, r.name, r.value].map((v,i) => <td key={i} className="border-b p-2 font-mono text-xs">{v}</td>)}</tr>)}</tbody>
      </table></div>
      <div className="flex flex-wrap gap-2">
        {state.eligible && state.phase !== 'active' && state.phase !== 'removing' && <button className={button} disabled={busy} onClick={() => change('verify')}>{t('mediaDomain.verify')}</button>}
        {state.eligible && <button className={button} disabled={busy} onClick={() => change('email')}>{t('mediaDomain.email')}</button>}
        <button className={button} disabled={busy} onClick={() => { if (window.confirm(t('mediaDomain.confirm'))) change('remove') }}>{t('mediaDomain.remove')}</button>
      </div>
    </> : <form className="space-y-3" onSubmit={e => { e.preventDefault(); change('start') }}>
      <label className="block text-sm font-medium" htmlFor="media-hostname">{t('mediaDomain.hostname')}</label>
      <input id="media-hostname" className="w-full rounded-md border border-gray-300 p-2" placeholder="media.example.org" maxLength={253} required value={hostname} onChange={e => setHostname(e.target.value)} />
      <button className={button} disabled={busy}>{t('mediaDomain.setup')}</button>
    </form>}
    {mutation.isError && <p role="alert" className="text-sm text-red-700">{mutation.error.response?.data?.message || t('mediaDomain.error')}</p>}
    {notice && <p role="status" className="text-sm text-green-800">{notice}</p>}
  </section>
}

export default function TenantMediaDomain() {
  const { activeMembership } = useAuth()
  const { t } = useTranslation()
  return <div className="space-y-6">
    <TenantTabs active="media" />
    <header><h1 className="text-2xl font-bold text-gray-900">{t('tenantTabs.media')}</h1>
      <p className="mt-1 text-sm text-gray-600">{t('mediaDomain.intro')}</p></header>
    {activeMembership?.role === 'owner'
      ? <DomainSettings key={String(activeMembership.tenantId)} tenantId={activeMembership.tenantId} />
      : <p>{t('mediaDomain.owner')}</p>}
  </div>
}
