import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { lexicalToMarkdown } = require('./lexicalToMarkdown')

const text = (value, format = 0, extra = {}) => ({ type: 'text', text: value, format, ...extra })
const p = (...children) => ({ type: 'paragraph', children })
const convert = (...children) => lexicalToMarkdown({ root: { type: 'root', children } })
const md = (...children) => convert(...children).markdown

describe('lexicalToMarkdown', () => {
  it('keeps headings, paragraphs, quotes and rules', () => {
    expect(md(
      { type: 'heading', tag: 'h2', children: [text('Başlık')] },
      p(text('Merhaba '), text('dünya', 1), text(' ve '), text('eğik', 2), text('.')),
      p(),
      { type: 'quote', children: [text('Bir'), { type: 'linebreak' }, text('İki')] },
      { type: 'horizontalrule' },
    )).toBe('## Başlık\n\nMerhaba **dünya** ve *eğik*.\n\n> Bir\n> İki\n\n---')
  })

  it('joins runs that differ only in style and keeps spaces outside the markers', () => {
    expect(md(p(text('kalın ', 1, { style: 'color:red' }), text('yazı ', 9), text('düz')))).toBe('**kalın yazı** düz')
    expect(md(p(text('x`y', 16)))).toBe('``x`y``')
    expect(md(p(text('eski', 4)))).toBe('~~eski~~')
  })

  it('does not let plain text turn into Markdown syntax', () => {
    expect(md(p(text('# değil')))).toBe('\\# değil')
    expect(md(p(text('1. madde değil')))).toBe('1\\. madde değil')
    expect(md(p(text('- tire')))).toBe('\\- tire')
    expect(md(p(text('a*b [c] <script> alan_adi _x_')))).toBe('a\\*b \\[c\\] \\<script> alan_adi \\_x\\_')
  })

  it('writes links, file links and drops unsafe addresses', () => {
    const link = (url, label) => ({ type: 'link', url, children: [text(label)] })
    expect(md(p(link('https://a.org/x (1).pdf', 'Rapor')))).toBe('[Rapor](https://a.org/x%20%281%29.pdf)')
    expect(md(p(link('java\nscript:alert(1)', 'Tıkla')))).toBe('Tıkla')
    expect(md({ type: 'image', src: 'data:image/png;base64,AAAA', altText: 'x' })).toBe('')
  })

  it('nests lists and keeps numbering and check marks', () => {
    const li = (...children) => ({ type: 'listitem', children })
    expect(md({ type: 'list', listType: 'number', start: 3, children: [
      li(text('üç')),
      li({ type: 'list', listType: 'bullet', children: [li(text('alt')), li({ type: 'list', listType: 'bullet', children: [li(text('en alt'))] })] }),
      li(text('dört')),
    ] })).toBe('3. üç\n   - alt\n     - en alt\n4. dört')
    expect(md({ type: 'list', listType: 'check', children: [{ ...li(text('bitti')), checked: true }, li(text('kaldı'))] }))
      .toBe('- [x] bitti\n- [ ] kaldı')
  })

  it('writes tables with merged cells and pipes', () => {
    const cell = (value, extra = {}) => ({ type: 'tablecell', children: [p(text(value))], ...extra })
    expect(md({ type: 'table', children: [
      { type: 'tablerow', children: [cell('A', { rowSpan: 2 }), cell('B|C')] },
      { type: 'tablerow', children: [cell('D')] },
      { type: 'tablerow', children: [cell('E', { colSpan: 2 })] },
    ] })).toBe('| A | B\\|C |\n| --- | --- |\n|   | D |\n| E |   |')
  })

  it('covers media, embeds and forms without internal ids', () => {
    const result = md(
      { type: 'image', src: 'https://m/a.jpg', altText: 'Alt', caption: 'Yazı', showCaption: true, linkUrl: 'https://b.org', mediaId: 'SECRETID' },
      { type: 'gallery', images: [{ src: 'https://m/1.jpg', altText: '1', id: 'SECRETID' }, { src: 'https://m/2.jpg' }] },
      { type: 'video', provider: 'youtube', providerId: 'x', externalUrl: 'https://youtu.be/x', title: 'Tanıtım', duration: 205 },
      { type: 'iframe-embed', src: 'https://maps.example.org/e', attributes: {} },
      { type: 'contexthub-form', formId: 'SECRETID', slug: 'gizli', title: 'İletişim' },
    )
    expect(result).toBe([
      '[![Alt](https://m/a.jpg)](https://b.org)', '*Yazı*',
      '![1](https://m/1.jpg)', '![](https://m/2.jpg)',
      '[Video (YouTube): Tanıtım](https://youtu.be/x) (3:25)',
      '[maps.example.org](https://maps.example.org/e)', 'Form: İletişim',
    ].join('\n\n'))
  })

  it('keeps blank lines inside code blocks', () => {
    expect(md({ type: 'code', language: 'js', children: [text('a'), { type: 'linebreak' }, { type: 'linebreak' }, { type: 'linebreak' }, text('*b*')] }))
      .toBe('```js\na\n\n\n*b*\n```')
  })

  it('accepts the malformed trees of WordPress imports', () => {
    expect(md(
      text('kök metin '), { type: 'link', url: 'https://a.org', children: [text('bağ')] },
      [{ type: 'image', src: 'https://m/w.jpg', altText: '', showCaption: true, caption: { editorState: { root: { children: [{ children: [{ text: 'Alt yazı' }] }] } } } }],
    )).toBe('kök metin [bağ](https://a.org)\n\n![](https://m/w.jpg)\n\n*Alt yazı*')
  })

  it('reports unknown blocks and still keeps their text', () => {
    expect(convert({ type: 'callout', children: [p(text('Önemli'))] })).toEqual({ markdown: 'Önemli', unknownTypes: ['callout'] })
    expect(lexicalToMarkdown(null)).toBeNull()
    expect(lexicalToMarkdown('{bozuk')).toBeNull()
  })

  // A block added to the editor later must also be added to the converter.
  it('knows every block type the editor can save', () => {
    const admin = resolve(import.meta.dirname, '../../../../admin/src/pages/contents')
    const editor = readFileSync(resolve(admin, 'ContentEditor.jsx'), 'utf8')
    const registered = /\n {2}nodes: \[([^\]]+)\]/.exec(editor)[1].split(',').map((name) => name.trim()).filter(Boolean)
    const types = {
      HeadingNode: 'heading', QuoteNode: 'quote', ListNode: 'list', ListItemNode: 'listitem', CodeNode: 'code', CodeHighlightNode: 'code-highlight',
      LinkNode: 'link', AutoLinkNode: 'autolink', ImageNode: 'image', VideoNode: 'video', EmbedNode: 'iframe-embed', GalleryNode: 'gallery',
      FormNode: 'contexthub-form', TableNode: 'table', TableRowNode: 'tablerow', TableCellNode: 'tablecell', ParagraphNode: 'paragraph',
      TextNode: 'text', HorizontalRuleNode: 'horizontalrule',
    }
    expect(registered.filter((name) => !types[name])).toEqual([])
    const rowsAndCells = new Set(['tablerow', 'tablecell'])
    for (const name of registered.filter((entry) => !rowsAndCells.has(types[entry]))) {
      expect(convert({ type: types[name], children: [] }).unknownTypes).toEqual([])
    }
  })
})
