import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { renderDocument } = require('./document')

const paragraph = (value) => ({ root: { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', text: value }] }] } })
const content = {
  _id: 'CONTENTID', title: 'Kış "Kampanyası"', slug: 'kis', summary: 'Özet', status: 'published', version: 7,
  authorName: 'Gizli Yazar', createdBy: 'USERID', updatedBy: 'USERID', publishedBy: 'USERID',
  publishedAt: new Date('2026-12-01T09:00:00Z'), updatedAt: new Date('2026-12-02T09:00:00Z'),
  categories: ['c2', 'c1'], tags: ['t1'], featuredMediaId: 'm1', lexical: paragraph('Gövde'), html: '<p>Gövde</p>',
  customFields: { sure: 5, renk: 'k', ic_not: 'gizli not', ilgili: '64b000000000000000000009', tanimsiz: 'gizli' },
}
const related = {
  categories: [{ _id: 'c1', name: 'Haber' }, { _id: 'c2', name: 'Kampanya' }],
  tags: [{ _id: 't1', title: { tr: 'indirim', en: 'sale' } }],
  media: [
    { _id: 'm1', url: 'https://media.example/s/a.jpg', altText: 'Kapak', mimeType: 'image/jpeg', originalName: 'gizli.jpg' },
    { _id: 'm2', url: 'https://media.example/s/b.jpg', mimeType: 'image/jpeg' },
  ],
  galleries: [{ _id: 'GALLERYID', title: 'Fotoğraflar', items: [{ mediaId: 'm2', title: 'İki', order: 1 }, { mediaId: 'silinmis', order: 0 }] }],
  definitions: [
    { key: 'sure', label: 'Süre', type: 'number', public: true },
    { key: 'renk', label: 'Renk', type: 'select', public: true, options: [{ label: 'Kırmızı', value: 'k' }] },
    { key: 'ic_not', label: 'İç not', type: 'text', public: false },
    { key: 'ilgili', label: 'İlgili', type: 'reference', public: true },
  ],
}

describe('content Markdown document', () => {
  it('writes public metadata, the body and the galleries', () => {
    expect(renderDocument({ content, ...related }).markdown).toBe(`---
title: "Kış \\"Kampanyası\\""
slug: "kis"
published: "2026-12-01T09:00:00.000Z"
updated: "2026-12-02T09:00:00.000Z"
categories: ["Kampanya","Haber"]
tags: ["indirim"]
image: "https://media.example/s/a.jpg"
fields:
  "Süre": 5
  "Renk": "Kırmızı"
---

# Kış "Kampanyası"

> Özet

![Kapak](https://media.example/s/a.jpg)

Gövde

## Fotoğraflar

![İki](https://media.example/s/b.jpg)
`)
  })

  it('never names people, internal ids or private fields', () => {
    const { markdown } = renderDocument({ content, ...related })
    for (const secret of ['Gizli Yazar', 'USERID', 'CONTENTID', 'GALLERYID', 'gizli', '64b000000000000000000009']) {
      expect(markdown).not.toContain(secret)
    }
  })

  it('refuses text it cannot trust to be current', () => {
    const code = (value) => { try { renderDocument({ content: { ...content, ...value } }); return null } catch (error) { return error.markdownCode } }
    expect(code({ lexicalStale: true })).toBe('LEXICAL_STALE')
    expect(code({ lexical: undefined })).toBe('NO_LEXICAL')
    expect(code({ lexical: { root: { children: [] } } })).toBe('NO_LEXICAL')
    expect(code({ lexical: undefined, html: '<p>&nbsp;</p>' })).toBeNull()
  })
})
