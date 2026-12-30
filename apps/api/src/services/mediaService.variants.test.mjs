import { createRequire } from 'node:module'
import { Readable } from 'node:stream'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

vi.stubEnv('R2_BUCKET', 'test-bucket')
vi.stubEnv('R2_PUBLIC_DOMAIN', 'https://media.example.test')
vi.stubEnv('R2_S3_ENDPOINT', 'https://r2.example.test')
vi.stubEnv('R2_ACCESS_KEY', 'test-access-key')
vi.stubEnv('R2_SECRET_KEY', 'test-secret-key')

const require = createRequire(import.meta.url)
const sharp = require('sharp')
const { Media, Tenant } = require('@contexthub/common')
const { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3')
const limitChecker = require('./limitCheckerService')
const quotaAlerts = require('./quotaAlertService')

afterEach(() => vi.restoreAllMocks())
afterAll(() => vi.unstubAllEnvs())

it.each([
  ['application/json', { v: '5.12.2', fr: 30, ip: 0, op: 60, w: 640, h: 480, layers: [{ ty: 4 }] }, true],
  ['application/lottie+json', { title: 'ordinary JSON' }, false],
  ['application/json', { title: 'ordinary JSON' }, false],
])('classifies Lottie from upload content (%s, %#)', async (mimeType, json, isLottie) => {
  const mediaService = require('./mediaService')
  const source = Buffer.from(JSON.stringify(json))
  vi.spyOn(Tenant, 'findById').mockResolvedValue({ slug: 'arts' })
  vi.spyOn(Media, 'create').mockImplementation(async (media) => ({ toObject: () => media }))
  vi.spyOn(limitChecker, 'checkStorageLimit').mockResolvedValue({ allowed: true })
  vi.spyOn(limitChecker, 'updateStorageUsageCache').mockResolvedValue()
  vi.spyOn(quotaAlerts, 'recordThresholds').mockResolvedValue()
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command) => {
    if (command instanceof HeadObjectCommand) return { ContentLength: source.length, ContentType: mimeType }
    if (command instanceof GetObjectCommand) return { Body: Readable.from([source]) }
    throw new Error(`Unexpected storage operation: ${command.constructor.name}`)
  })

  const media = await mediaService.completeUpload({ tenantId: 'tenant-id', key: 'arts/2026/12/motion.json' })
  if (isLottie) {
    expect(media).toMatchObject({ width: 640, height: 480, metadata: { lottie: true } })
  } else {
    expect(media.metadata).not.toHaveProperty('lottie')
  }
})

describe.each([
  { configName: 'default presets', config: '', thumbnailHeight: 150 },
  {
    configName: 'explicit production presets',
    config: 'thumbnail:150x150,medium:300x300,large:768x768,wide:1280x1280,extra-wide:1600x1600',
    thumbnailHeight: 75,
  },
])('WebP variants on upload with $configName', ({ config, thumbnailHeight }) => {
  it.each([
    { width: 640, expected: [] },
    { width: 1100, expected: [['wide', 1100]] },
    { width: 2160, expected: [['wide', 1280], ['extra-wide', 1600]] },
  ])('encodes usable wide variants for a $width px source', async ({ width, expected }) => {
    vi.stubEnv('R2_IMAGE_VARIANTS', config)
    delete require.cache[require.resolve('./mediaService')]
    const mediaService = require('./mediaService')
    const source = await sharp({
      create: { width, height: width / 2, channels: 3, background: '#144fac' },
    }).png().toBuffer()
    vi.spyOn(Tenant, 'findById').mockResolvedValue({ slug: 'arts' })
    vi.spyOn(Media, 'create').mockImplementation(async (media) => ({ toObject: () => media }))
    const quota = vi.spyOn(limitChecker, 'checkStorageLimit').mockResolvedValue({ allowed: true })
    vi.spyOn(limitChecker, 'updateStorageUsageCache').mockResolvedValue()
    vi.spyOn(quotaAlerts, 'recordThresholds').mockResolvedValue()
    const writes = new Map()
    vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command) => {
      if (command instanceof HeadObjectCommand) return { ContentLength: source.length, ContentType: 'image/png' }
      if (command instanceof GetObjectCommand) return { Body: Readable.from([source]) }
      if (command instanceof PutObjectCommand) {
        writes.set(command.input.Key, command.input)
        return {}
      }
      throw new Error(`Unexpected storage operation: ${command.constructor.name}`)
    })

    const media = await mediaService.completeUpload({ tenantId: 'tenant-id', key: 'arts/2026/12/cover.png' })

    expect(media.variants.map(({ name }) => name)).toEqual(['thumbnail', 'medium', 'large', ...expected.map(([name]) => name)])
    expect(media.variants[0]).toMatchObject({ width: 150, height: thumbnailHeight })
    for (const [name, width] of expected) {
      const key = `arts/2026/12/cover__${name}.webp`
      const variant = media.variants.find((variant) => variant.name === name)
      const uploaded = writes.get(key)
      expect(uploaded.ContentType).toBe('image/webp')
      expect(await sharp(uploaded.Body).metadata()).toMatchObject({ width, height: width / 2, format: 'webp' })
      expect(variant).toMatchObject({
        key, url: `https://media.example.test/${key}`, width, height: width / 2, size: uploaded.Body.length,
      })
    }
    const variantBytes = media.variants.reduce((bytes, variant) => bytes + variant.size, 0)
    expect(quota).toHaveBeenLastCalledWith('tenant-id', source.length + variantBytes)
  })
})
