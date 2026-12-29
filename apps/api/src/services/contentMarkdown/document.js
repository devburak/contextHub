// Builds the Markdown document of one content: public metadata, then the body.
// It must never name the author, the editors, internal ids or the content's version.
const { Content, Category, Tag, Gallery, CustomFieldDefinition, Media, Tenant } = require('@contexthub/common')
const { rewriteMedia, mediaTenantFields } = require('../mediaPresentation')
const { lexicalToMarkdown, imageMarkdown, escapeInline, singleLine, cleanText, safeUrl } = require('./lexicalToMarkdown')

const REFERENCE_TYPES = new Set(['reference', 'multi-reference'])
const MEDIA_FIELDS = 'url publicUrl externalUrl altText mimeType status'

function buildError(code) {
  return Object.assign(new Error(code), { markdownCode: code })
}

// Tag titles may be plain text or an object with one title per language.
function label(value) {
  if (typeof value === 'string') return singleLine(value)
  if (!value || typeof value !== 'object') return ''
  return singleLine(value.tr || value.en || Object.values(value).find((item) => typeof item === 'string'))
}

function isoDate(value) {
  const date = value ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : ''
}

function mediaUrl(media) {
  if (!media || media.status === 'deleted') return ''
  return safeUrl(media.publicUrl || media.url || media.externalUrl)
}

function fieldValue(definition, value) {
  if (value === undefined || value === null || value === '') return undefined
  const optionLabel = (item) => definition.options?.find((option) => option.value === item)?.label || String(item)
  switch (definition.type) {
    case 'select':
      return cleanText(optionLabel(value))
    case 'multi-select':
      return Array.isArray(value) && value.length ? value.map((item) => cleanText(optionLabel(item))) : undefined
    case 'number':
    case 'boolean':
    case 'json':
      return value
    default:
      return cleanText(String(value))
  }
}

// References are stored as internal ids, so they are left out.
function publicFields(definitions, customFields) {
  const result = {}
  for (const definition of definitions) {
    if (!definition.public || REFERENCE_TYPES.has(definition.type)) continue
    const value = fieldValue(definition, customFields?.[definition.key])
    if (value !== undefined) result[singleLine(definition.label || definition.key)] = value
  }
  return result
}

function hasText(html) {
  return Boolean(String(html || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim())
}

// Every value is written as JSON, which YAML reads as is and which cannot break out of the block.
function frontMatter(entries) {
  const lines = entries
    .filter(([, value]) => value !== '' && value !== undefined && !(Array.isArray(value) && !value.length))
    .map(([key, value]) => {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const nested = Object.entries(value)
        return nested.length ? [`${key}:`, ...nested.map(([name, item]) => `  ${JSON.stringify(name)}: ${JSON.stringify(item)}`)].join('\n') : ''
      }
      return `${key}: ${JSON.stringify(value)}`
    })
    .filter(Boolean)
  return `---\n${lines.join('\n')}\n---`
}

function galleryMarkdown(gallery, mediaById) {
  const images = [...(gallery.items || [])]
    .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
    .map((item) => {
      const media = mediaById.get(String(item.mediaId))
      const url = mediaUrl(media)
      if (!url) return ''
      const alt = item.title || media.altText || ''
      if (media.mimeType && !media.mimeType.startsWith('image/')) return `[${escapeInline(singleLine(alt) || url)}](${url})`
      return imageMarkdown({ src: url, alt, caption: item.caption })
    })
    .filter(Boolean)
  if (!images.length) return ''
  const description = singleLine(gallery.description)
  return [`## ${escapeInline(singleLine(gallery.title))}`, escapeInline(description), ...images].filter(Boolean).join('\n\n')
}

function renderDocument({ content, categories = [], tags = [], galleries = [], definitions = [], media = [] }) {
  if (content.lexicalStale) throw buildError('LEXICAL_STALE')
  const body = lexicalToMarkdown(content.lexical)
  if (!body && hasText(content.html)) throw buildError('NO_LEXICAL')
  if (body && !body.markdown && hasText(content.html)) throw buildError('NO_LEXICAL')

  const mediaById = new Map(media.map((item) => [String(item._id), item]))
  const inOrder = (ids, rows, field) => {
    const byId = new Map(rows.map((row) => [String(row._id), label(row[field])]))
    return (ids || []).map((id) => byId.get(String(id))).filter(Boolean)
  }
  const title = singleLine(content.title)
  const summary = cleanText(content.summary).trim()
  const featured = mediaById.get(String(content.featuredMediaId || ''))
  const featuredUrl = mediaUrl(featured)

  const markdown = [
    frontMatter([
      ['title', title],
      ['slug', content.slug],
      ['published', isoDate(content.publishedAt)],
      ['updated', isoDate(content.updatedAt)],
      ['categories', inOrder(content.categories, categories, 'name')],
      ['tags', inOrder(content.tags, tags, 'title')],
      ['image', featuredUrl],
      ['fields', publicFields(definitions, content.customFields)],
    ]),
    `# ${escapeInline(title)}`,
    summary && summary.split(/\r?\n/).map((line) => `> ${escapeInline(line)}`.trimEnd()).join('\n'),
    featuredUrl && imageMarkdown({ src: featuredUrl, alt: featured.altText }),
    body?.markdown,
    ...galleries.map((gallery) => galleryMarkdown(gallery, mediaById)),
  ].filter(Boolean).join('\n\n')

  return { markdown: `${markdown}\n`, unknownTypes: body?.unknownTypes || [] }
}

async function buildDocument({ tenantId, contentId, content: loaded, tenant: loadedTenant }) {
  const content = loaded || await Content.findOne({ _id: contentId, tenantId }).lean()
  if (!content) throw buildError('CONTENT_NOT_FOUND')
  const [tenant, categories, tags, galleries, definitions] = await Promise.all([
    loadedTenant || Tenant.findById(tenantId).select(mediaTenantFields).lean(),
    Category.find({ tenantId, _id: { $in: content.categories || [] } }).select('name').lean(),
    Tag.find({ tenantId, _id: { $in: content.tags || [] } }).select('title').lean(),
    Gallery.find({ tenantId, linkedContentIds: content._id, status: 'published' }).sort({ createdAt: 1, _id: 1 }).limit(100).lean(),
    CustomFieldDefinition.find({ tenantId, public: true }).sort({ position: 1, label: 1, key: 1 }).lean(),
  ])
  const mediaIds = [content.featuredMediaId, ...galleries.flatMap((gallery) => (gallery.items || []).map((item) => item.mediaId))].filter(Boolean)
  const media = mediaIds.length ? await Media.find({ tenantId, _id: { $in: mediaIds } }).select(MEDIA_FIELDS).lean() : []
  const document = renderDocument({ content, categories, tags, galleries, definitions, media })
  return { ...document, markdown: tenant ? rewriteMedia(document.markdown, tenant) : document.markdown }
}

module.exports = { buildDocument, renderDocument }
