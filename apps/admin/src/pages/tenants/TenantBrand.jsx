import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { PhotoIcon } from '@heroicons/react/24/outline'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { tenantAPI } from '../../lib/tenantAPI.js'
import { useApiError } from '../../lib/useApiError.js'
import { buildBillingCountries } from '../../lib/billingCountryCatalog.js'
import TenantTabs from '../../components/TenantTabs.jsx'
import MediaPickerModal from '../contents/components/MediaPickerModal.jsx'
import { createBeforeUnloadHandler } from '../contents/utils/unsavedChangesGuard.js'

const card = 'rounded-lg border border-gray-200 bg-white p-6'
const input = 'mt-1 block w-full rounded-md border bg-white px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500'
const button = 'inline-flex min-h-10 items-center justify-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50'
const primary = 'inline-flex min-h-10 items-center justify-center rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50'

const IMAGES = ['logo', 'logoDark', 'icon', 'favicon', 'shareImage']
const PLATFORMS = {
  instagram: 'Instagram', x: 'X', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube', tiktok: 'TikTok',
  whatsapp: 'WhatsApp', telegram: 'Telegram', threads: 'Threads', bluesky: 'Bluesky', mastodon: 'Mastodon',
  pinterest: 'Pinterest', github: 'GitHub', medium: 'Medium', other: null,
}
const MAX_SOCIAL_LINKS = 20

const read = (source, path) => path.split('.').reduce((value, key) => value?.[key], source)
const write = (source, [key, ...rest], value) => {
  const copy = Array.isArray(source) ? [...source] : { ...source }
  copy[key] = rest.length ? write(copy[key], rest, value) : value
  return copy
}

function Section({ title, text, children }) {
  const id = useId()
  return <section className={card} aria-labelledby={id}>
    <h2 id={id} className="text-lg font-semibold text-gray-900">{title}</h2>
    {text && <p className="mt-1 text-sm text-gray-600">{text}</p>}
    <div className="mt-4 grid gap-4 sm:grid-cols-2">{children}</div>
  </section>
}

// `name` is the path of the value in the profile, and of the field the API reports.
function Field({ form, name, label, hint, wide, rows, max, type = 'text', children, ...rest }) {
  const { t } = useTranslation()
  const id = `brand-${name}`
  const value = read(form.brand, name) ?? ''
  const error = form.error?.field === name ? t(`brand.error_${form.error.reason}`) : ''
  const props = {
    id, value, maxLength: max, ...rest,
    onChange: (event) => form.set(name, event.target.value),
    'aria-invalid': Boolean(error), 'aria-describedby': error || hint ? `${id}-info` : undefined,
    className: `${input} ${error ? 'border-red-500' : 'border-gray-300'}`,
  }
  return <div className={wide ? 'sm:col-span-2' : ''}>
    <label htmlFor={id} className="text-sm font-medium text-gray-700">{label}</label>
    {children ? children(props) : rows ? <textarea rows={rows} {...props} /> : <input type={type} {...props} />}
    {(error || hint) && <p id={`${id}-info`} className={`mt-1 text-sm ${error ? 'text-red-700' : 'text-gray-500'}`}>{error || hint}</p>}
  </div>
}

function ColorField({ form, name, label }) {
  const value = form.brand[name] || ''
  const short = /^#[0-9a-f]{3}$/i.test(value)
  const swatch = short ? `#${[...value.slice(1)].map((digit) => digit + digit).join('')}` : /^#[0-9a-f]{6}$/i.test(value) ? value : ''
  return <Field form={form} name={name} label={label} placeholder="#1D4ED8">
    {(props) => <div className="flex items-start gap-2">
      <input type="color" aria-label={label} value={swatch.toLowerCase() || '#ffffff'} onChange={props.onChange}
        className="mt-1 h-[38px] w-12 shrink-0 cursor-pointer rounded-md border border-gray-300 bg-white p-1" />
      <input type="text" {...props} />
    </div>}
  </Field>
}

function ImageField({ form, name, preview, onPick }) {
  const { t } = useTranslation()
  const id = form.brand.images[name]
  // Logos entered as an address before images could be linked keep working.
  const legacy = name === 'logo' && !id ? form.brand.logoUrl : ''
  const url = id ? preview?.url : legacy
  const label = t(`brand.image_${name}`)
  const error = form.error?.field === `images.${name}`
  return <div role="group" aria-label={label} className="flex gap-4">
    <div className={`flex h-20 w-28 shrink-0 items-center justify-center overflow-hidden rounded-md border border-gray-200 p-2 ${name === 'logoDark' ? 'bg-gray-900' : 'bg-gray-50'}`}>
      {url ? <img src={url} alt="" className="max-h-full max-w-full object-contain" /> : <PhotoIcon aria-hidden="true" className="h-8 w-8 text-gray-400" />}
    </div>
    <div className="min-w-0">
      <p className="text-sm font-medium text-gray-700">{label}</p>
      <p className={`text-sm ${error || (id && !url) ? 'text-red-700' : 'text-gray-500'}`}>
        {error ? t('brand.error_media') : id && !url ? t('brand.image_missing') : legacy ? t('brand.image_legacy') : t(`brand.image_${name}_hint`)}
      </p>
      <div className="mt-2 flex gap-4 text-sm font-medium">
        <button type="button" id={`brand-images.${name}`} className="text-blue-700 hover:underline" onClick={() => onPick(name)}>
          {t(id || legacy ? 'brand.image_change' : 'brand.image_choose')}<span className="sr-only"> ({label})</span>
        </button>
        {(id || legacy) && <button type="button" className="text-red-700 hover:underline" onClick={() => (id ? form.set(`images.${name}`, null) : form.set('logoUrl', ''))}>
          {t('common.remove')}<span className="sr-only"> ({label})</span>
        </button>}
      </div>
    </div>
  </div>
}

function BrandForm({ tenantId }) {
  const { t, i18n } = useTranslation()
  const describeError = useApiError()
  const client = useQueryClient()
  const key = ['tenants', 'settings', { tenant: tenantId }]
  const [draft, setDraft] = useState(null)
  const [picked, setPicked] = useState({})
  const [picking, setPicking] = useState(null)
  const [saved, setSaved] = useState(false)
  const query = useQuery({ queryKey: key, queryFn: tenantAPI.getSettings })
  const countries = useMemo(() => buildBillingCountries(i18n.language === 'en' ? 'en-US' : 'tr-TR'), [i18n.language])
  const dirty = Boolean(draft)

  const save = useMutation({
    mutationFn: (branding) => tenantAPI.updateSettings({ branding }),
    onSuccess: (settings) => { client.setQueryData(key, settings); setDraft(null); setSaved(true) },
    onError: (error) => {
      const field = error.response?.data?.field
      if (field) document.getElementById(`brand-${field}`)?.focus()
    },
  })

  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  useEffect(() => {
    const warn = createBeforeUnloadHandler(() => dirtyRef.current)
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  if (query.isError && !query.data) return <div role="alert" className={`${card} text-sm text-red-700`}>
    <p>{t('tenantSettings.load_error')}</p>
    <button type="button" className={`${button} mt-3`} onClick={() => query.refetch()}>{t('common.retry')}</button>
  </div>
  if (!query.data) return <p className="text-sm text-gray-500">{t('common.loading')}</p>

  const brand = draft || query.data.branding
  const data = save.isError ? save.error.response?.data : null
  const error = data?.error === 'InvalidBranding' ? data : null
  const form = {
    brand, error,
    set: (path, value) => {
      setSaved(false)
      if (save.isError) save.reset()
      setDraft((current) => write(current || query.data.branding, path.split('.'), value))
    },
  }
  const previewOf = (name) => {
    const id = brand.images[name]
    return picked[id] || (id === query.data.branding.images[name] ? query.data.brandImages[name] : null)
  }
  const choose = (media) => {
    setPicked((current) => ({ ...current, [media._id]: { url: media.url } }))
    form.set(`images.${picking}`, media._id)
    setPicking(null)
  }

  return <>
    <form noValidate className="max-w-3xl space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate(brand) }}>
      <Section title={t('brand.identity_title')}>
        <Field form={form} name="siteName" label={t('brand.site_name')} max={120} />
        <Field form={form} name="tagline" label={t('brand.tagline')} max={160} />
        <Field form={form} name="description" label={t('brand.description')} hint={t('brand.description_hint')} wide rows={2} max={500} />
        <Field form={form} name="longDescription" label={t('brand.long_description')} hint={t('brand.long_description_hint')} wide rows={5} max={3000} />
      </Section>

      <Section title={t('brand.images_title')} text={t('brand.images_text')}>
        {IMAGES.map((name) => <ImageField key={name} form={form} name={name} preview={previewOf(name)} onPick={setPicking} />)}
      </Section>

      <Section title={t('brand.style_title')} text={t('brand.style_text')}>
        <ColorField form={form} name="primaryColor" label={t('brand.primary_color')} />
        <ColorField form={form} name="secondaryColor" label={t('brand.secondary_color')} />
        <ColorField form={form} name="accentColor" label={t('brand.accent_color')} />
        <div className="hidden sm:block" />
        <Field form={form} name="headingFont" label={t('brand.heading_font')} placeholder="Inter" max={64} />
        <Field form={form} name="bodyFont" label={t('brand.body_font')} placeholder="Source Sans 3" max={64} />
      </Section>

      <Section title={t('brand.organization_title')} text={t('brand.organization_text')}>
        <Field form={form} name="organization.legalName" label={t('brand.legal_name')} wide max={200} />
        <Field form={form} name="organization.email" label={t('brand.email')} type="email" />
        <Field form={form} name="organization.phone" label={t('brand.phone')} type="tel" />
        <Field form={form} name="organization.website" label={t('brand.website')} type="url" placeholder="https://" wide />
        <Field form={form} name="organization.address.street" label={t('brand.street')} wide rows={2} max={300} />
        <Field form={form} name="organization.address.city" label={t('brand.city')} max={120} />
        <Field form={form} name="organization.address.region" label={t('brand.region')} max={120} />
        <Field form={form} name="organization.address.postalCode" label={t('brand.postal_code')} max={20} />
        <Field form={form} name="organization.address.country" label={t('brand.country')}>
          {(props) => <select {...props}>
            <option value="">{t('common.select')}</option>
            {countries.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
          </select>}
        </Field>
      </Section>

      <Section title={t('brand.social_title')}>
        {brand.socialLinks.map((link, index) => <div key={index} className="flex flex-wrap items-start gap-3 sm:col-span-2">
          <div className="w-36"><Field form={form} name={`socialLinks.${index}.platform`} label={t('brand.platform')}>
            {(props) => <select {...props}>
              {Object.entries(PLATFORMS).map(([id, name]) => <option key={id} value={id}>{name || t('brand.platform_other')}</option>)}
            </select>}
          </Field></div>
          <div className="min-w-0 flex-1 basis-48"><Field form={form} name={`socialLinks.${index}.url`} label={t('brand.link')} type="url" placeholder="https://" /></div>
          <button type="button" className="mt-6 min-h-10 text-sm font-medium text-red-700 hover:underline"
            onClick={() => form.set('socialLinks', brand.socialLinks.filter((_, position) => position !== index))}>
            {t('common.remove')}<span className="sr-only"> ({t('brand.link')} {index + 1})</span>
          </button>
        </div>)}
        <div className="sm:col-span-2">
          <button type="button" className={button} disabled={brand.socialLinks.length >= MAX_SOCIAL_LINKS}
            onClick={() => form.set('socialLinks', [...brand.socialLinks, { platform: 'instagram', url: '' }])}>{t('brand.add_link')}</button>
        </div>
      </Section>

      <Section title={t('brand.voice_title')} text={t('brand.voice_text')}>
        <Field form={form} name="voice" label={t('brand.voice')} hint={t('brand.voice_hint')} wide rows={4} max={1000} placeholder={t('brand.voice_placeholder')} />
      </Section>

      <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-gray-200 bg-gray-50 py-3">
        <button type="submit" className={primary} disabled={!dirty || save.isLoading}>{t(save.isLoading ? 'common.saving' : 'common.save')}</button>
        {dirty && !save.isLoading && <button type="button" className={button} onClick={() => { save.reset(); setDraft(null) }}>{t('brand.discard')}</button>}
        {save.isError && <p role="alert" className="text-sm text-red-700">{error ? t('brand.check_field') : describeError(save.error, 'tenantSettings.save_failed')}</p>}
        <p role="status" className="text-sm text-green-700">{saved ? t('common.saved') : ''}</p>
      </div>
    </form>
    <MediaPickerModal isOpen={Boolean(picking)} mode="image" onClose={() => setPicking(null)} onSelect={choose} />
  </>
}

export default function TenantBrand() {
  const { activeTenantId } = useAuth()
  const { t } = useTranslation()
  return <div className="space-y-6">
    <TenantTabs active="brand" />
    <header>
      <h1 className="text-2xl font-bold text-gray-900">{t('tenantTabs.brand')}</h1>
      <p className="mt-1 max-w-3xl text-sm text-gray-600">{t('brand.intro')}</p>
    </header>
    <BrandForm key={String(activeTenantId)} tenantId={activeTenantId} />
  </div>
}
