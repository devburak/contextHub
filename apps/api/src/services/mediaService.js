const { Media, Tenant, Gallery } = require('@contexthub/common')
const { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3')
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner')
const sharp = require('sharp')
const crypto = require('crypto')
const path = require('path')
const mongoose = require('mongoose')
const limitCheckerService = require('./limitCheckerService')
const quotaAlertService = require('./quotaAlertService')
const contentMarkdown = require('./contentMarkdown/queue')
const tenantSettingsService = require('./tenantSettingsService')
const { emitDomainEvent } = require('../lib/domainEvents')
const { triggerWebhooksForTenant } = require('../lib/webhookTrigger')

// Markdown files show the alt text and address of featured and gallery images.
async function mediaChanged(tenantId, mediaIds) {
  const galleries = await Gallery.find({ tenantId, 'items.mediaId': { $in: mediaIds } }).select('linkedContentIds').lean()
  await contentMarkdown.enqueueMatching({ tenantId, match: { $or: [
    { featuredMediaId: { $in: mediaIds } },
    { _id: { $in: galleries.flatMap((gallery) => gallery.linkedContentIds || []) } },
  ] } })
}

function notifyMediaChanged(tenantId, mediaIds) {
  mediaChanged(tenantId, mediaIds).catch((error) => console.error('[contentMarkdown] Could not queue a media change:', error.message))
  tenantSettingsService.notifyBrandMediaChanged(tenantId, mediaIds)
    .catch((error) => console.error('[brand] Could not report a media change:', error.message))
  emitDomainEvent(tenantId, 'media.updated', { mediaIds: mediaIds.map(String) })
    .then((eventId) => { if (eventId) triggerWebhooksForTenant(tenantId) })
    .catch((error) => console.error('[mediaService] Failed to emit media change:', error.message))
}

const MAX_UPLOAD_BYTES = Number(process.env.R2_UPLOAD_MAX_MB || 100) * 1024 * 1024
const MAX_LOTTIE_BYTES = 512 * 1024
const LOTTIE_CANDIDATE_MIME = /^application\/(?:lottie\+json|vnd\.lottie\+json|json)(?:;|$)/i

function lottieDimensions(buffer, mimeType, fileName) {
  const jsonFile = mimeType === 'application/octet-stream' && /\.json$/i.test(fileName)
  if (buffer.length > MAX_LOTTIE_BYTES || (!jsonFile && !LOTTIE_CANDIDATE_MIME.test(mimeType))) return null

  try {
    const { v, fr, ip, op, w, h, layers } = JSON.parse(buffer.toString('utf8'))
    if (typeof v === 'string' && v.trim() && v.length <= 32 &&
      Number.isFinite(fr) && fr > 0 && fr <= 240 &&
      Number.isFinite(ip) && ip >= 0 && Number.isFinite(op) && op > ip &&
      Number.isInteger(w) && w > 0 && Number.isInteger(h) && h > 0 &&
      Array.isArray(layers) && layers.length > 0) {
      return { width: w, height: h }
    }
  } catch {
    // Ordinary files may have a JSON extension or content type.
  }
  return null
}

const PUBLIC_DOMAIN = (process.env.R2_PUBLIC_DOMAIN || '').replace(/\/$/, '')
const BUCKET = process.env.R2_BUCKET
const RAW_ENDPOINT = process.env.R2_S3_ENDPOINT
const ACCESS_KEY = process.env.R2_ACCESS_KEY
const SECRET_KEY = process.env.R2_SECRET_KEY

if (!BUCKET) {
  throw new Error('R2_BUCKET env variable is required for media uploads.')
}

if (!PUBLIC_DOMAIN) {
  throw new Error('R2_PUBLIC_DOMAIN env variable is required for media uploads.')
}

if (!RAW_ENDPOINT) {
  throw new Error('R2_S3_ENDPOINT env variable is required for media uploads.')
}

if (!ACCESS_KEY || !SECRET_KEY) {
  throw new Error('R2_ACCESS_KEY and R2_SECRET_KEY env variables are required for media uploads.')
}

const NORMALISED_ENDPOINT = (() => {
  const trimmed = RAW_ENDPOINT.replace(/\/+$/, '')
  if (!BUCKET) return trimmed
  const bucketSuffix = `/${BUCKET}`
  return trimmed.endsWith(bucketSuffix) ? trimmed.slice(0, -bucketSuffix.length) : trimmed
})()

const s3Client = new S3Client({
  region: 'auto',
  endpoint: NORMALISED_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: ACCESS_KEY,
    secretAccessKey: SECRET_KEY,
  },
})

const ObjectId = mongoose.Types.ObjectId

const DEFAULT_VARIANTS = [
  { name: 'thumbnail', width: 150, height: 150, fit: 'cover' },
  { name: 'medium', width: 300, height: 300, fit: 'inside' },
  { name: 'large', width: 768, height: 768, fit: 'inside' },
  { name: 'wide', width: 1280, height: 1280, fit: 'inside', minSourceLongEdge: 768 },
  { name: 'extra-wide', width: 1600, height: 1600, fit: 'inside', minSourceLongEdge: 1280 },
]

const variantConfig = parseVariantConfig(process.env.R2_IMAGE_VARIANTS) || DEFAULT_VARIANTS
const OEMBED_TIMEOUT_MS = Number(process.env.MEDIA_OEMBED_TIMEOUT_MS || 5000)
const EXTERNAL_BUCKET = process.env.MEDIA_EXTERNAL_BUCKET || 'external'
const EXTERNAL_FOLDER = 'external'
const OEMBED_USER_AGENT = process.env.MEDIA_OEMBED_USER_AGENT
  || 'ContextHubMediaFetcher/1.0 (+https://github.com/contexthub)'

const MIME_BY_EXTENSION = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
}

function parseVariantConfig(input) {
  if (!input) return null
  const variants = input.split(',')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => {
      const [namePart, sizePart] = segment.split(':')
      if (!namePart || !sizePart) return null
      const name = namePart.trim()
      const [widthRaw, heightRaw] = sizePart.split('x')
      const width = Number(widthRaw)
      const height = Number(heightRaw)
      if (!name || Number.isNaN(width) || Number.isNaN(height)) return null
      const preset = DEFAULT_VARIANTS.find((variant) =>
        variant.name === name && variant.width === width && variant.height === height)
      return { ...preset, name, width, height, fit: 'inside' }
    })
    .filter(Boolean)

  return variants.length ? variants : null
}

function slugifyFileName(name) {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9-_.]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
}

function createUniqueFileName(originalName) {
  const parsed = path.parse(originalName || 'file')
  const base = slugifyFileName(parsed.name || 'file') || 'file'
  const ext = parsed.ext ? parsed.ext.replace('.', '').toLowerCase() : ''
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
  const randomSuffix = crypto.randomBytes(4).toString('hex')
  const fileName = `${base}-${timestamp}-${randomSuffix}${ext ? `.${ext}` : ''}`
  return { fileName, ext }
}

function createExternalFileName(name) {
  const normalised = slugifyFileName(name || 'external') || 'external'
  return `${normalised}-${Date.now()}`
}

function buildFolderParts(date = new Date()) {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return { folder: `${year}/${month}`, year, month }
}

function buildPublicUrl(key) {
  if (!PUBLIC_DOMAIN) return null
  return `${PUBLIC_DOMAIN}/${key}`
}

function ensureKeyMatchesTenant(key, tenantSlug) {
  if (!key.startsWith(`${tenantSlug}/`)) {
    throw new Error('Provided key does not match tenant slug')
  }
}

function splitStorageKey(key) {
  const segments = String(key || '').split('/').filter(Boolean)
  const tenantSlug = segments[0] || null
  const folderSegments = segments.slice(1, -1)
  const folder = folderSegments.join('/')
  const fileName = segments[segments.length - 1] || null

  return {
    tenantSlug,
    folder,
    fileName,
    extension: fileName ? path.extname(fileName).replace(/^\./, '').toLowerCase() || null : null,
  }
}

function parseVariantKey(key) {
  const parts = splitStorageKey(key)
  const match = String(parts.fileName || '').match(/^(.*)__([a-z0-9-]+)\.webp$/i)
  if (!match) {
    return null
  }

  return {
    folder: parts.folder,
    baseStem: match[1],
    variantName: match[2],
  }
}

function deriveVariantPrefix(key) {
  const variant = parseVariantKey(key)
  if (variant) {
    return variant.folder ? `${variant.folder}/${variant.baseStem}` : variant.baseStem
  }

  const parts = splitStorageKey(key)
  const stem = path.parse(parts.fileName || '').name
  if (!stem) {
    return null
  }

  return parts.folder ? `${parts.folder}/${stem}` : stem
}

function inferMimeTypeFromFileName(fileName, fallback = 'application/octet-stream') {
  const extension = path.extname(String(fileName || '')).replace(/^\./, '').toLowerCase()
  return MIME_BY_EXTENSION[extension] || fallback
}

function normaliseMatchValue(value = '') {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '')
    .toLowerCase()
}

function deriveKeyFromPublicUrl(sourceUrl, tenantSlug) {
  if (!sourceUrl) {
    return null
  }

  try {
    const parsedSource = new URL(sourceUrl)
    const parsedPublic = new URL(PUBLIC_DOMAIN)
    if (parsedSource.host !== parsedPublic.host) {
      return null
    }

    const key = parsedSource.pathname.replace(/^\/+/, '')
    if (!key.startsWith(`${tenantSlug}/`)) {
      return null
    }

    return key
  } catch (_) {
    return null
  }
}

function extractSourceUrlHints(sourceUrl, tenantSlug) {
  if (!sourceUrl) {
    return {
      sourceUrl: null,
      directKeyCandidate: null,
      fileName: null,
      normalizedFileName: null,
      normalizedStem: null,
      extension: null,
      year: null,
      month: null,
    }
  }

  let pathname = ''
  try {
    const parsed = new URL(sourceUrl)
    pathname = decodeURIComponent(parsed.pathname || '')
  } catch (_) {
    pathname = String(sourceUrl || '')
  }

  const fileName = path.basename(pathname || '')
  const stem = path.parse(fileName).name
  const uploadsMatch = pathname.match(/\/wp-content\/uploads\/(\d{4})\/(\d{2})\/([^/]+)$/i)
    || pathname.match(/\/(\d{4})\/(\d{2})\/([^/]+)$/)

  return {
    sourceUrl,
    directKeyCandidate: deriveKeyFromPublicUrl(sourceUrl, tenantSlug),
    fileName: fileName || null,
    normalizedFileName: fileName ? normaliseMatchValue(fileName) : null,
    normalizedStem: stem ? normaliseMatchValue(stem) : null,
    extension: fileName ? path.extname(fileName).replace(/^\./, '').toLowerCase() || null : null,
    year: uploadsMatch ? uploadsMatch[1] : null,
    month: uploadsMatch ? uploadsMatch[2] : null,
  }
}

async function listObjectsByPrefix(prefix, { maxKeys = 250 } = {}) {
  const contents = []
  let continuationToken

  while (contents.length < maxKeys) {
    const command = new ListObjectsV2Command({
      Bucket: BUCKET,
      Prefix: prefix,
      ContinuationToken: continuationToken,
      MaxKeys: Math.min(100, maxKeys - contents.length),
    })

    const response = await s3Client.send(command)
    contents.push(...(response.Contents || []))

    if (!response.IsTruncated || !response.NextContinuationToken) {
      break
    }

    continuationToken = response.NextContinuationToken
  }

  return contents
}

async function headObjectNullable(key) {
  try {
    return await s3Client.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }))
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404 || error?.name === 'NotFound') {
      return null
    }
    throw error
  }
}

function buildResolutionPrefixes(hints, tenantSlug) {
  const prefixes = []
  if (hints.year && hints.month) {
    prefixes.push(`${tenantSlug}/${hints.year}/${hints.month}/`)
  }
  if (hints.year) {
    prefixes.push(`${tenantSlug}/${hints.year}/`)
  }
  prefixes.push(`${tenantSlug}/`)
  return Array.from(new Set(prefixes))
}

function scoreExistingObjectMatch(item, hints) {
  const key = item?.Key || ''
  const parts = splitStorageKey(key)
  const fileName = parts.fileName || ''
  const stem = path.parse(fileName).name
  const normalizedFileName = normaliseMatchValue(fileName)
  const normalizedStem = normaliseMatchValue(stem)

  let score = 0

  if (hints.fileName && fileName === hints.fileName) {
    score += 120
  } else if (hints.normalizedFileName && normalizedFileName === hints.normalizedFileName) {
    score += 100
  }

  if (hints.extension && parts.extension === hints.extension) {
    score += 25
  }

  if (hints.normalizedStem) {
    if (normalizedStem === hints.normalizedStem) {
      score += 60
    } else if (normalizedStem.startsWith(hints.normalizedStem) || hints.normalizedStem.startsWith(normalizedStem)) {
      score += 30
    } else if (normalizedStem.includes(hints.normalizedStem) || hints.normalizedStem.includes(normalizedStem)) {
      score += 15
    }
  }

  if (hints.year && key.includes(`/${hints.year}/`)) {
    score += 10
  }

  if (hints.year && hints.month && key.includes(`/${hints.year}/${hints.month}/`)) {
    score += 20
  }

  if (fileName.includes('__')) {
    score -= 15
  }

  return score
}

async function resolveOriginalKeyForMatch(key) {
  const variant = parseVariantKey(key)
  if (!variant) {
    return key
  }

  const parts = splitStorageKey(key)
  const prefixBase = variant.folder ? `${variant.folder}/${variant.baseStem}` : variant.baseStem
  const prefix = `${parts.tenantSlug}/${prefixBase}`
  const objects = await listObjectsByPrefix(prefix, { maxKeys: 50 })

  const original = objects
    .map((item) => item.Key)
    .filter(Boolean)
    .filter((candidateKey) => !candidateKey.includes('__'))
    .sort((left, right) => left.length - right.length)[0]

  return original || key
}

function buildVariantRecordFromObject(item) {
  const key = item?.Key
  const parsed = parseVariantKey(key)
  if (!parsed) {
    return null
  }

  return {
    name: parsed.variantName,
    key,
    url: buildPublicUrl(key),
    width: null,
    height: null,
    size: Number(item.Size || 0) || null,
    mimeType: 'image/webp',
    format: 'webp',
    checksum: null,
    transforms: [],
  }
}

async function collectExistingVariants(key) {
  const parts = splitStorageKey(key)
  const prefixPart = deriveVariantPrefix(key)
  if (!parts.tenantSlug || !prefixPart) {
    return []
  }

  const prefix = `${parts.tenantSlug}/${prefixPart}`
  const objects = await listObjectsByPrefix(prefix, { maxKeys: 100 })
  const variants = objects
    .map((item) => buildVariantRecordFromObject(item))
    .filter(Boolean)

  const priority = { thumbnail: 0, medium: 1, large: 2 }
  variants.sort((left, right) => (priority[left.name] ?? 50) - (priority[right.name] ?? 50))
  return variants
}

async function resolveExistingStorageKey({ tenantSlug, key, sourceUrl }) {
  if (key) {
    ensureKeyMatchesTenant(key, tenantSlug)
    const head = await headObjectNullable(key)
    if (!head) {
      throw new Error('Provided storage key was not found in R2')
    }

    return {
      key: await resolveOriginalKeyForMatch(key),
      matchedBy: 'provided-key',
      score: 999,
      sourceHints: extractSourceUrlHints(sourceUrl, tenantSlug),
    }
  }

  const hints = extractSourceUrlHints(sourceUrl, tenantSlug)
  if (hints.directKeyCandidate) {
    const directHead = await headObjectNullable(hints.directKeyCandidate)
    if (directHead) {
      return {
        key: await resolveOriginalKeyForMatch(hints.directKeyCandidate),
        matchedBy: 'public-url-key',
        score: 950,
        sourceHints: hints,
      }
    }
  }

  if (!hints.fileName) {
    throw new Error('Unable to derive a file name from sourceUrl')
  }

  const candidates = []
  for (const prefix of buildResolutionPrefixes(hints, tenantSlug)) {
    const maxKeys = prefix === `${tenantSlug}/` ? 500 : 250
    const objects = await listObjectsByPrefix(prefix, { maxKeys })
    for (const item of objects) {
      const score = scoreExistingObjectMatch(item, hints)
      if (score > 0) {
        candidates.push({
          key: item.Key,
          score,
          prefix,
        })
      }
    }
  }

  candidates.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score
    }
    return String(left.key || '').localeCompare(String(right.key || ''))
  })

  const top = candidates[0]
  const second = candidates[1]

  if (!top || top.score < 60) {
    throw new Error('No confident existing storage object matched sourceUrl')
  }

  if (second && second.key !== top.key && second.score === top.score) {
    throw new Error('Existing storage match is ambiguous')
  }

  return {
    key: await resolveOriginalKeyForMatch(top.key),
    matchedBy: top.prefix === `${tenantSlug}/` ? 'source-url-fuzzy-tenant' : 'source-url-fuzzy-prefix',
    score: top.score,
    sourceHints: hints,
  }
}

function toObjectIdList(ids = []) {
  if (!Array.isArray(ids)) return []
  return ids
    .map((id) => (ObjectId.isValid(id) ? new ObjectId(id) : null))
    .filter(Boolean)
}

function toObjectId(id) {
  if (!id || !ObjectId.isValid(id)) return null
  return new ObjectId(id)
}

async function deleteObjectsFromStorage(keys = []) {
  const uniqueKeys = Array.from(new Set(keys.filter(Boolean)))
  for (const key of uniqueKeys) {
    try {
      await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }))
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 404) {
        continue
      }
      throw error
    }
  }
}

async function generatePresignedUpload({ tenantId, requestedName, contentType, size }) {
  if (!contentType) {
    throw new Error('contentType is required')
  }

  if (!Number.isFinite(Number(size)) || Number(size) <= 0) {
    throw new Error('size is required and must be greater than zero')
  }

  if (size > MAX_UPLOAD_BYTES) {
    throw new Error(`File exceeds upload limit of ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB`)
  }

  const tenant = await Tenant.findById(tenantId)
  if (!tenant) {
    throw new Error('Tenant not found')
  }

  const quota = await limitCheckerService.checkStorageLimit(tenantId, Number(size))
  if (!quota.allowed) {
    const error = new Error('Storage limit reached')
    error.code = 'StorageLimitExceeded'
    error.statusCode = 409
    error.quota = quota
    throw error
  }
  quotaAlertService.recordThresholds({
    tenantId,
    metric: 'storage',
    usage: (quota.currentUsage || 0) + Number(size),
    limit: quota.limit,
  }).catch((error) => console.error('[MediaService] Quota alert failed:', error.message))

  const { fileName, ext } = createUniqueFileName(requestedName)
  const { folder } = buildFolderParts()
  const key = `${tenant.slug}/${folder}/${fileName}`
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    ContentType: contentType,
  })

  const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 60 * 5 })

  return {
    uploadUrl,
    key,
    fileName,
    folder,
    bucket: BUCKET,
    publicUrl: buildPublicUrl(key),
    extension: ext,
    maxUploadBytes: MAX_UPLOAD_BYTES,
  }
}

async function streamToBuffer(stream) {
  const chunks = []
  for await (const chunk of stream) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function uploadVariantBuffer({ key, buffer, contentType }) {
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: buffer,
    ContentType: contentType,
  })
  await s3Client.send(command)
}


function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const ACCENT_VARIANTS = {
  'c': ['c', 'ç'],
  'g': ['g', 'ğ'],
  'i': ['i', 'ı', 'İ'],
  'o': ['o', 'ö'],
  's': ['s', 'ş'],
  'u': ['u', 'ü'],
};

function buildAccentInsensitivePattern(term) {
  if (!term) return ''
  return term
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .split('')
    .map((char) => {
      const lower = char.toLowerCase()
      const variants = ACCENT_VARIANTS[lower]
      const characterClass = variants
        ? `[${Array.from(new Set([...variants, lower])).map(escapeRegex).join('')}]`
        : escapeRegex(char)

      // Allow trailing combining marks (e.g. decomposed ş => s +  ̧)
      return `${characterClass}(?:[\u0300-\u036f]*)`
    })
    .join('')
}

function normaliseTags(tagsInput) {
  if (!Array.isArray(tagsInput)) return []
  const unique = new Set()
  tagsInput.forEach((tag) => {
    if (typeof tag !== 'string') return
    const trimmed = tag.trim()
    if (!trimmed) return
    unique.add(trimmed.toLowerCase())
  })
  return Array.from(unique)
}

function detectProviderFromUrl(urlInstance) {
  if (!urlInstance) return null
  const host = urlInstance.hostname || ''
  if (/youtube\.com$/.test(host) || /(^|\.)youtu\.be$/.test(host)) {
    return 'youtube'
  }
  if (/vimeo\.com$/.test(host)) {
    return 'vimeo'
  }
  return null
}

function extractProviderId(provider, urlInstance) {
  if (!provider || !urlInstance) return null
  if (provider === 'youtube') {
    if (urlInstance.hostname === 'youtu.be') {
      return urlInstance.pathname.replace('/', '') || null
    }
    const searchParams = urlInstance.searchParams.get('v')
    if (searchParams) return searchParams
    const pathMatch = urlInstance.pathname.split('/').filter(Boolean)
    if (pathMatch.length) {
      return pathMatch[pathMatch.length - 1]
    }
    return null
  }
  if (provider === 'vimeo') {
    const segments = urlInstance.pathname.split('/').filter(Boolean)
    return segments.length ? segments[segments.length - 1] : null
  }
  return null
}

async function fetchJsonWithTimeout(targetUrl) {
  if (typeof fetch !== 'function') {
    return null
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), OEMBED_TIMEOUT_MS)

  try {
    const response = await fetch(targetUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': OEMBED_USER_AGENT,
        Accept: 'application/json',
      },
    })

    if (!response.ok) {
      return null
    }

    const data = await response.json()
    return data && typeof data === 'object' ? data : null
  } catch (error) {
    return null
  } finally {
    clearTimeout(timeoutId)
  }
}

async function fetchOEmbedMetadata({ url: targetUrl, provider }) {
  if (!targetUrl) {
    return null
  }

  const encodedUrl = encodeURIComponent(targetUrl)
  const providerKey = (provider || '').toLowerCase()
  const endpoints = []

  if (providerKey === 'youtube') {
    endpoints.push(`https://www.youtube.com/oembed?url=${encodedUrl}&format=json`)
  } else if (providerKey === 'vimeo') {
    endpoints.push(`https://vimeo.com/api/oembed.json?url=${encodedUrl}`)
  }

  endpoints.push(`https://noembed.com/embed?url=${encodedUrl}`)

  for (const endpoint of endpoints) {
    const result = await fetchJsonWithTimeout(endpoint)
    if (result) {
      return result
    }
  }

  return null
}

async function completeUpload({
  tenantId,
  userId,
  key,
  originalName,
  providedMimeType,
  providedSize,
  altText,
  caption,
  description,
  tags,
}) {
  if (!key) {
    throw new Error('key is required')
  }

  const tenant = await Tenant.findById(tenantId)
  if (!tenant) {
    throw new Error('Tenant not found')
  }

  ensureKeyMatchesTenant(key, tenant.slug)
  const segments = key.split('/')
  const fileName = segments.slice(-1)[0]

  if (!fileName) {
    throw new Error('Invalid storage key provided')
  }
  const yearSegment = segments[1]
  const monthSegment = segments[2]

  if (!yearSegment || !monthSegment) {
    throw new Error('Storage key must follow pattern tenantSlug/year/month/fileName')
  }

  const folder = `${yearSegment}/${monthSegment}`

  const headCommand = new HeadObjectCommand({ Bucket: BUCKET, Key: key })
  const head = await s3Client.send(headCommand)

  const contentLength = Number(head.ContentLength || providedSize || 0)
  if (contentLength > MAX_UPLOAD_BYTES) {
    throw new Error(`Uploaded file exceeds upload limit of ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB`)
  }


  const quota = await limitCheckerService.checkStorageLimit(tenantId, contentLength)
  if (!quota.allowed) {
    await deleteObjectsFromStorage([key]).catch(() => {})
    const error = new Error('Storage limit reached')
    error.code = 'StorageLimitExceeded'
    error.statusCode = 409
    error.quota = quota
    throw error
  }

  const mimeType = head.ContentType || providedMimeType || 'application/octet-stream'

  const getObjectCommand = new GetObjectCommand({ Bucket: BUCKET, Key: key })
  const object = await s3Client.send(getObjectCommand)
  const buffer = await streamToBuffer(object.Body)

  const checksum = crypto.createHash('md5').update(buffer).digest('hex')
  const lottie = lottieDimensions(buffer, mimeType, fileName)

  let width = lottie?.width ?? null
  let height = lottie?.height ?? null
  const variants = []

  if (mimeType.startsWith('image/')) {
    try {
      const baseImage = sharp(buffer)
      const metadata = await baseImage.metadata()
      width = metadata.width || null
      height = metadata.height || null
      const sourceLongEdge = Math.max(width || 0, height || 0)
      const baseName = path.parse(fileName).name

      for (const variant of variantConfig) {
        if (variant.minSourceLongEdge && sourceLongEdge <= variant.minSourceLongEdge) continue
        const variantKey = `${tenant.slug}/${folder}/${baseName}__${variant.name}.webp`
        const resized = await sharp(buffer)
          .resize({
            width: variant.width,
            height: variant.height,
            fit: variant.fit || 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality: 80 })
          .toBuffer()

        await uploadVariantBuffer({
          key: variantKey,
          buffer: resized,
          contentType: 'image/webp',
        })

        const variantMeta = await sharp(resized).metadata()

        variants.push({
          name: variant.name,
          key: variantKey,
          url: buildPublicUrl(variantKey),
          width: variantMeta.width || null,
          height: variantMeta.height || null,
          size: resized.length,
          mimeType: 'image/webp',
          format: 'webp',
          checksum: crypto.createHash('md5').update(resized).digest('hex'),
          transforms: [`resize:${variant.width}x${variant.height}`, 'format:webp'],
        })
      }
    } catch (error) {
      throw new Error(`Image processing failed: ${error.message}`)
    }
  }

  const persistedStorageSize = contentLength + variants.reduce((sum, variant) => sum + Number(variant.size || 0), 0)
  const finalQuota = await limitCheckerService.checkStorageLimit(tenantId, persistedStorageSize)
  if (!finalQuota.allowed) {
    await deleteObjectsFromStorage([key, ...variants.map((variant) => variant.key)]).catch(() => {})
    const error = new Error('Storage limit reached after image variants were generated')
    error.code = 'StorageLimitExceeded'
    error.statusCode = 409
    error.quota = finalQuota
    throw error
  }
  quotaAlertService.recordThresholds({
    tenantId,
    metric: 'storage',
    usage: (finalQuota.currentUsage || 0) + persistedStorageSize,
    limit: finalQuota.limit,
  }).catch((error) => console.error('[MediaService] Quota alert failed:', error.message))

  const document = await Media.create({
    tenantId,
    tenantSlug: tenant.slug,
    key,
    bucket: BUCKET,
    url: buildPublicUrl(key),
    folder,
    fileName,
    originalName: originalName || fileName,
    extension: path.extname(fileName).replace('.', '').toLowerCase() || null,
    mimeType,
    size: contentLength,
    width,
    height,
    checksum,
    etag: head.ETag ? head.ETag.replace(/"/g, '') : null,
    variants,
    altText: altText || '',
    caption: caption || '',
    description: description || '',
    tags: normaliseTags(tags),
    metadata: {
      storageClass: head.StorageClass || 'STANDARD',
      lastModified: head.LastModified,
      source: 'direct-upload',
      ...(lottie ? { lottie: true } : {}),
    },
    createdBy: userId,
    updatedBy: userId,
  })

  await limitCheckerService.updateStorageUsageCache(
    tenantId,
    (finalQuota.currentUsage || 0) + persistedStorageSize
  )

  return document.toObject()
}

/**
 * Store a file the server already holds (for example a form upload moved to the
 * media library) and register it like a regular upload.
 */
async function importBuffer({ tenantId, userId, buffer, originalName, contentType, tags, description }) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw new Error('buffer is required')
  }
  const tenant = await Tenant.findById(tenantId).select('slug').lean()
  if (!tenant?.slug) {
    throw new Error('Tenant not found')
  }

  const { fileName } = createUniqueFileName(originalName)
  const { folder } = buildFolderParts()
  const key = `${tenant.slug}/${folder}/${fileName}`

  await s3Client.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: buffer,
    ContentLength: buffer.length,
    ContentType: contentType || inferMimeTypeFromFileName(fileName),
  }))

  try {
    return await completeUpload({
      tenantId,
      userId,
      key,
      originalName,
      providedMimeType: contentType,
      providedSize: buffer.length,
      tags,
      description,
    })
  } catch (error) {
    await deleteObjectsFromStorage([key]).catch(() => {})
    throw error
  }
}

async function registerExistingMedia({
  tenantId,
  userId,
  key,
  sourceUrl,
  originalName,
  providedMimeType,
  providedSize,
  altText,
  caption,
  description,
  tags,
}) {
  if (!key && !sourceUrl) {
    throw new Error('key or sourceUrl is required')
  }

  const tenant = await Tenant.findById(tenantId)
  if (!tenant) {
    throw new Error('Tenant not found')
  }

  const resolution = await resolveExistingStorageKey({
    tenantSlug: tenant.slug,
    key,
    sourceUrl,
  })

  const resolvedKey = resolution.key
  ensureKeyMatchesTenant(resolvedKey, tenant.slug)

  const head = await s3Client.send(new HeadObjectCommand({ Bucket: BUCKET, Key: resolvedKey }))
  const parts = splitStorageKey(resolvedKey)
  const fileName = parts.fileName

  if (!fileName) {
    throw new Error('Resolved storage key does not contain a file name')
  }

  const mimeType = head.ContentType || providedMimeType || inferMimeTypeFromFileName(fileName)
  const variants = mimeType.startsWith('image/')
    ? await collectExistingVariants(resolvedKey)
    : []

  const update = {
    $set: {
      tenantId,
      tenantSlug: tenant.slug,
      sourceType: 'upload',
      provider: null,
      providerId: null,
      externalUrl: null,
      thumbnailUrl: null,
      duration: null,
      key: resolvedKey,
      bucket: BUCKET,
      url: buildPublicUrl(resolvedKey),
      folder: parts.folder || 'legacy',
      fileName,
      originalName: originalName || fileName,
      extension: parts.extension,
      mimeType,
      size: Number(head.ContentLength || providedSize || 0) || null,
      width: null,
      height: null,
      checksum: null,
      etag: head.ETag ? String(head.ETag).replace(/"/g, '') : null,
      status: 'active',
      isPublic: true,
      variants,
      altText: altText || '',
      caption: caption || '',
      description: description || '',
      tags: normaliseTags(tags),
      metadata: {
        storageClass: head.StorageClass || 'STANDARD',
        lastModified: head.LastModified,
        source: 'existing-storage-recovery',
        recovery: {
          matchedBy: resolution.matchedBy,
          score: resolution.score,
          sourceUrl: sourceUrl || null,
          sourceFileName: resolution.sourceHints?.fileName || null,
        },
      },
      updatedBy: userId ? new ObjectId(userId) : null,
      updatedAt: new Date(),
    },
    $setOnInsert: {
      createdBy: userId ? new ObjectId(userId) : null,
      createdAt: new Date(),
    },
  }

  const document = await Media.findOneAndUpdate(
    { tenantId, key: resolvedKey },
    update,
    { upsert: true, new: true, setDefaultsOnInsert: true }
  )

  return document.toObject()
}

async function createExternalMedia({
  tenantId,
  userId,
  url,
  title,
  description,
  tags,
  provider,
  providerId,
  thumbnailUrl,
  altText,
  duration,
}) {
  if (!url) {
    throw new Error('url is required')
  }

  const tenant = await Tenant.findById(tenantId)
  if (!tenant) {
    throw new Error('Tenant not found')
  }

  let parsedUrl
  try {
    parsedUrl = new URL(url)
  } catch (error) {
    throw new Error('Provided url is not valid')
  }

  const inputProvider = typeof provider === 'string' ? provider.trim().toLowerCase() : null
  const providerFromUrl = detectProviderFromUrl(parsedUrl)
  let resolvedProvider = inputProvider || providerFromUrl || null

  const inputProviderId = typeof providerId === 'string' ? providerId.trim() : null
  let resolvedProviderId = inputProviderId || extractProviderId(resolvedProvider, parsedUrl)

  const normalisedTags = Array.isArray(tags)
    ? normaliseTags(tags)
    : typeof tags === 'string'
      ? normaliseTags(tags.split(','))
      : []

  const providedTitle = typeof title === 'string' ? title.trim() : ''
  let resolvedTitle = providedTitle || null

  const providedDescription = typeof description === 'string' ? description.trim() : ''
  const providedThumbnail = typeof thumbnailUrl === 'string' ? thumbnailUrl.trim() : ''
  const providedAltText = typeof altText === 'string' ? altText.trim() : ''

  const durationNumeric = typeof duration === 'number' ? duration : Number(duration)
  let resolvedDuration = Number.isFinite(durationNumeric) ? durationNumeric : null

  let resolvedThumbnail = providedThumbnail || null
  let oEmbedMetadata = null

  if (!resolvedTitle || !resolvedThumbnail || !resolvedDuration) {
    oEmbedMetadata = await fetchOEmbedMetadata({
      url: parsedUrl.toString(),
      provider: resolvedProvider || providerFromUrl,
    })

    if (oEmbedMetadata) {
      if (!resolvedTitle && typeof oEmbedMetadata.title === 'string') {
        resolvedTitle = oEmbedMetadata.title
      }
      if (!resolvedThumbnail && typeof oEmbedMetadata.thumbnail_url === 'string') {
        resolvedThumbnail = oEmbedMetadata.thumbnail_url
      }
      if (!resolvedDuration && typeof oEmbedMetadata.duration !== 'undefined') {
        const parsedDuration = Number(oEmbedMetadata.duration)
        if (Number.isFinite(parsedDuration)) {
          resolvedDuration = parsedDuration
        }
      }
      if (!resolvedProvider && typeof oEmbedMetadata.provider_name === 'string') {
        resolvedProvider = oEmbedMetadata.provider_name.toLowerCase()
      }
      if (!resolvedProviderId && typeof oEmbedMetadata.video_id !== 'undefined') {
        resolvedProviderId = String(oEmbedMetadata.video_id)
      }
    }
  }

  if (!resolvedProviderId) {
    resolvedProviderId = extractProviderId(resolvedProvider, parsedUrl)
  }

  const displayName = resolvedTitle || parsedUrl.toString()
  const fileName = createExternalFileName(displayName)
  const key = `${tenant.slug}/${EXTERNAL_FOLDER}/${fileName}`

  const metadata = {
    source: 'external',
    collectedAt: new Date().toISOString(),
  }
  if (resolvedProvider) {
    metadata.provider = resolvedProvider
  }
  if (resolvedProviderId) {
    metadata.providerId = resolvedProviderId
  }
  if (oEmbedMetadata) {
    const oEmbedSnapshot = {}
    if (typeof oEmbedMetadata.provider_url === 'string') {
      oEmbedSnapshot.providerUrl = oEmbedMetadata.provider_url
    }
    if (typeof oEmbedMetadata.author_name === 'string') {
      oEmbedSnapshot.authorName = oEmbedMetadata.author_name
    }
    if (typeof oEmbedMetadata.thumbnail_url === 'string') {
      oEmbedSnapshot.thumbnailUrl = oEmbedMetadata.thumbnail_url
    }
    if (typeof oEmbedMetadata.thumbnail_width !== 'undefined') {
      oEmbedSnapshot.thumbnailWidth = oEmbedMetadata.thumbnail_width
    }
    if (typeof oEmbedMetadata.thumbnail_height !== 'undefined') {
      oEmbedSnapshot.thumbnailHeight = oEmbedMetadata.thumbnail_height
    }
    if (typeof oEmbedMetadata.type === 'string') {
      oEmbedSnapshot.type = oEmbedMetadata.type
    }
    if (Object.keys(oEmbedSnapshot).length) {
      metadata.oEmbed = oEmbedSnapshot
    }
    metadata.oEmbedFetchedAt = new Date().toISOString()
  }

  const width = typeof oEmbedMetadata?.width !== 'undefined'
    ? Number(oEmbedMetadata.width)
    : null
  const height = typeof oEmbedMetadata?.height !== 'undefined'
    ? Number(oEmbedMetadata.height)
    : null

  const document = await Media.create({
    tenantId,
    tenantSlug: tenant.slug,
    sourceType: 'external',
    provider: resolvedProvider,
    providerId: resolvedProviderId,
    externalUrl: parsedUrl.toString(),
    thumbnailUrl: resolvedThumbnail,
    duration: resolvedDuration,
    key,
    bucket: EXTERNAL_BUCKET,
    url: parsedUrl.toString(),
    folder: EXTERNAL_FOLDER,
    fileName,
    originalName: displayName,
    extension: null,
    mimeType: resolvedProvider ? `video/${resolvedProvider}` : 'video/external',
    size: null,
    width: Number.isFinite(width) ? width : null,
    height: Number.isFinite(height) ? height : null,
    variants: [],
    altText: providedAltText || resolvedTitle || '',
    caption: '',
    description: providedDescription,
    tags: normalisedTags,
    metadata,
    createdBy: userId,
    updatedBy: userId,
  })

  return document.toObject()
}

async function listMedia({ tenantId, filters = {}, pagination = {} }) {
  const {
    search,
    mimeType,
    tags = [],
    status = 'active',
    publicOnly = false,
    publicAnimations = false,
  } = filters

  const page = Math.max(Number(pagination.page || 1), 1)
  const limit = Math.min(Math.max(Number(pagination.limit || 20), 1), 100)
  const skip = (page - 1) * limit

  const query = { tenantId }
  if (status) {
    query.status = status
  }
  if (mimeType) {
    query.mimeType = new RegExp(`^${mimeType}`)
  }
  if (publicOnly) {
    query.isPublic = { $ne: false }
  }
  if (publicAnimations) {
    query.isPublic = true
    query['metadata.lottie'] = true
    query.size = { $gt: 0, $lte: MAX_LOTTIE_BYTES }
  }
  if (Array.isArray(tags) && tags.length) {
    query.tags = { $all: tags.map((tag) => tag.toLowerCase()) }
  }
  if (search) {
    const keywords = search
      .split(' ')
      .map((term) => term.trim())
      .filter(Boolean)

    if (keywords.length) {
      const pattern = keywords.map((term) => buildAccentInsensitivePattern(term)).join('.*')
      const regex = new RegExp(pattern, 'i')

      query.$or = [
        { originalName: regex },
        { altText: regex },
        { fileName: regex },
        { description: regex },
        { caption: regex },
        { tags: { $elemMatch: { $regex: regex } } },
      ]
    }
  }

  const rows = await Media.find(query)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit + 1)
    .lean()
  const hasMore = rows.length > limit

  return {
    items: rows.slice(0, limit),
    pagination: {
      page,
      limit,
      hasMore,
    },
  }
}

/** The images that a website may show, without anything about where or by whom they are stored. */
async function listPublicImages({ tenantId, search, pagination }) {
  const { items, ...rest } = await listMedia({
    tenantId,
    filters: { search, mimeType: 'image/', publicOnly: true },
    pagination,
  })
  return {
    ...rest,
    items: items.map(({ _id, url, thumbnailUrl, originalName, altText, width, height, mimeType, variants = [] }) => ({
      _id, url, thumbnailUrl, originalName, altText, width, height, mimeType,
      variants: variants.map((variant) => ({
        name: variant.name, url: variant.url, width: variant.width, height: variant.height,
      })),
    })),
  }
}

async function listPublicAnimations({ tenantId, search, pagination }) {
  const { items, ...rest } = await listMedia({
    tenantId,
    filters: { search, publicAnimations: true },
    pagination,
  })
  return {
    ...rest,
    items: items.map(({ _id, url, thumbnailUrl, originalName, altText, width, height, size }) => ({
      _id, url, thumbnailUrl, originalName, altText, width, height, size, mimeType: 'application/lottie+json',
    })),
  }
}

function sanitiseTextInput(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

async function updateMediaMetadata({ tenantId, mediaId, payload = {}, userId }) {
  if (!ObjectId.isValid(mediaId)) {
    throw new Error('Invalid media identifier')
  }

  const updateSet = {}

  if (Object.prototype.hasOwnProperty.call(payload, 'originalName')) {
    updateSet.originalName = sanitiseTextInput(payload.originalName)
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'altText')) {
    updateSet.altText = sanitiseTextInput(payload.altText)
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'caption')) {
    updateSet.caption = sanitiseTextInput(payload.caption)
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'description')) {
    updateSet.description = sanitiseTextInput(payload.description)
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'tags')) {
    if (Array.isArray(payload.tags)) {
      updateSet.tags = normaliseTags(payload.tags)
    } else if (typeof payload.tags === 'string') {
      updateSet.tags = normaliseTags(payload.tags.split(','))
    } else {
      updateSet.tags = []
    }
  }

  if (!Object.keys(updateSet).length) {
    throw new Error('No metadata fields provided for update')
  }

  const updaterId = toObjectId(userId)
  if (updaterId) {
    updateSet.updatedBy = updaterId
  }

  const updated = await Media.findOneAndUpdate(
    { _id: new ObjectId(mediaId), tenantId },
    { $set: updateSet },
    { new: true }
  )

  if (!updated) {
    throw new Error('Media not found')
  }

  if (updateSet.altText !== undefined) notifyMediaChanged(tenantId, [updated._id])
  return updated.toObject()
}

async function deleteMedia({ tenantId, mediaId }) {
  if (!ObjectId.isValid(mediaId)) {
    throw new Error('Invalid media identifier')
  }

  const media = await Media.findOne({ _id: new ObjectId(mediaId), tenantId })
  if (!media) {
    return { deleted: 0 }
  }

  const keysToRemove = [media.key, ...(media.variants || []).map((variant) => variant.key)]
  await deleteObjectsFromStorage(keysToRemove)
  await Media.deleteOne({ _id: media._id, tenantId })
  notifyMediaChanged(tenantId, [media._id])
  await limitCheckerService.clearStorageUsageCache(tenantId)

  return { deleted: 1 }
}

async function bulkDeleteMedia({ tenantId, mediaIds = [] }) {
  const objectIds = toObjectIdList(mediaIds)
  if (!objectIds.length) {
    return { deleted: 0 }
  }

  const mediaList = await Media.find({ tenantId, _id: { $in: objectIds } })
  if (!mediaList.length) {
    return { deleted: 0 }
  }

  const keys = mediaList.flatMap((item) => [item.key, ...(item.variants || []).map((variant) => variant.key)])
  await deleteObjectsFromStorage(keys)
  const result = await Media.deleteMany({ tenantId, _id: { $in: objectIds } })
  notifyMediaChanged(tenantId, objectIds)
  await limitCheckerService.clearStorageUsageCache(tenantId)

  return { deleted: result.deletedCount || mediaList.length }
}

async function purgeTenantMedia({ tenantId }) {
  const mediaList = await Media.find({ tenantId }).select('key variants sourceType').lean()
  const keys = mediaList.flatMap((item) => item.sourceType === 'external'
    ? []
    : [item.key, ...(item.variants || []).map((variant) => variant.key)].filter(Boolean))
  await deleteObjectsFromStorage(keys)
  const result = await Media.deleteMany({ tenantId })
  await limitCheckerService.clearStorageUsageCache(tenantId)
  return { deleted: result.deletedCount || 0, objectsDeleted: keys.length }
}

async function bulkTagMedia({ tenantId, mediaIds = [], tags = [], mode = 'add', userId }) {
  const objectIds = toObjectIdList(mediaIds)
  if (!objectIds.length) {
    return { modified: 0 }
  }

  const normalisedTags = normaliseTags(tags)
  if (!normalisedTags.length) {
    return { modified: 0 }
  }

  const filter = { tenantId, _id: { $in: objectIds } }
  const update = { $set: { updatedAt: new Date() } }
  const updaterId = toObjectId(userId)
  if (updaterId) {
    update.$set.updatedBy = updaterId
  }

  if (mode === 'replace') {
    update.$set.tags = normalisedTags
  } else {
    update.$addToSet = { tags: { $each: normalisedTags } }
  }

  const result = await Media.updateMany(filter, update)
  return { modified: result.modifiedCount || 0 }
}

async function openTenantBackupFile({ tenantId, key }) {
  const normalizedTenantId = String(tenantId || '').trim()
  const normalizedKey = String(key || '').trim()
  if (!normalizedTenantId || !normalizedKey) {
    throw new Error('tenantId and key are required')
  }
  const media = await Media.findOne({
    tenantId: normalizedTenantId,
    sourceType: { $ne: 'external' },
    $or: [{ key: normalizedKey }, { 'variants.key': normalizedKey }],
  }).lean()
  if (!media || String(media.tenantId) !== normalizedTenantId) {
    throw new Error('Tenant-scoped media file not found')
  }
  ensureKeyMatchesTenant(normalizedKey, media.tenantSlug)
  if (media.bucket !== BUCKET) {
    throw new Error('Media bucket does not match the configured source bucket')
  }

  const response = await s3Client.send(new GetObjectCommand({
    Bucket: BUCKET,
    Key: normalizedKey,
  }))
  return {
    body: response.Body,
    contentLength: response.ContentLength,
    contentType: response.ContentType,
    etag: response.ETag,
  }
}

function getTenantRestoreTarget() {
  return Object.freeze({ bucket: BUCKET, publicDomain: PUBLIC_DOMAIN })
}

async function putTenantRestoreFile({ tenantId, key, body, contentType, contentLength, onlyMissing = false }) {
  const normalizedTenantId = String(tenantId || '').trim()
  const normalizedKey = String(key || '').trim()
  if (!normalizedTenantId || !normalizedKey || !body) {
    throw new Error('tenantId, key and body are required')
  }
  const tenant = await Tenant.findById(normalizedTenantId).select('slug').lean()
  if (!tenant?.slug) throw new Error('Restore target tenant was not found')
  ensureKeyMatchesTenant(normalizedKey, tenant.slug)
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body)
  if (Number.isFinite(contentLength) && contentLength !== buffer.length) {
    throw new Error('Restore media content length does not match body')
  }
  try {
    await s3Client.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: normalizedKey,
    Body: buffer,
    ContentLength: buffer.length,
    ContentType: contentType || inferMimeTypeFromFileName(normalizedKey),
    ...(onlyMissing ? { IfNoneMatch: '*' } : {}),
    }))
  } catch (error) {
    if (onlyMissing && (error.$metadata?.httpStatusCode === 412 || error.name === 'PreconditionFailed')) {
      return Object.freeze({ key: normalizedKey, bytes: 0, skipped: true })
    }
    throw error
  }
  return Object.freeze({ key: normalizedKey, bytes: buffer.length })
}

async function deleteTenantRestoreFile({ tenantId, key }) {
  const normalizedTenantId = String(tenantId || '').trim()
  const normalizedKey = String(key || '').trim()
  if (!normalizedTenantId || !normalizedKey) throw new Error('tenantId and key are required')
  const tenant = await Tenant.findById(normalizedTenantId).select('slug').lean()
  if (!tenant?.slug) throw new Error('Restore target tenant was not found')
  ensureKeyMatchesTenant(normalizedKey, tenant.slug)
  await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: normalizedKey }))
  return Object.freeze({ key: normalizedKey, deleted: true })
}

// Small text files the API itself generates. They sit next to the tenant's media
// but have no Media row, so callers keep their own record of the key.
async function putTenantTextFile({ tenantSlug, key, body, contentType, cacheControl }) {
  ensureKeyMatchesTenant(key, tenantSlug)
  await s3Client.send(new PutObjectCommand({
    Bucket: BUCKET, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl,
  }))
}

async function deleteTenantFiles({ tenantSlug, keys }) {
  keys.forEach((key) => ensureKeyMatchesTenant(key, tenantSlug))
  await deleteObjectsFromStorage(keys)
}

async function* listTenantFiles({ tenantSlug, folder }) {
  const prefix = `${tenantSlug}/${folder}/`
  let ContinuationToken
  do {
    const page = await s3Client.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken }))
    for (const item of page.Contents || []) yield { key: item.Key, lastModified: item.LastModified }
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (ContinuationToken)
}

function getPublicFileUrl(key) {
  return `${PUBLIC_DOMAIN}/${key}`
}

module.exports = {
  putTenantTextFile,
  deleteTenantFiles,
  listTenantFiles,
  getPublicFileUrl,
  generatePresignedUpload,
  completeUpload,
  importBuffer,
  registerExistingMedia,
  createExternalMedia,
  listMedia,
  listPublicImages,
  listPublicAnimations,
  updateMediaMetadata,
  deleteMedia,
  bulkDeleteMedia,
  purgeTenantMedia,
  bulkTagMedia,
  openTenantBackupFile,
  getTenantRestoreTarget,
  putTenantRestoreFile,
  deleteTenantRestoreFile,
}
