import { describe, expect, it } from 'vitest'
import { needsHtmlImport } from './needsHtmlImport.js'

const state = (...children) => ({ root: { type: 'root', children } })
const paragraph = (text) => ({ type: 'paragraph', children: text ? [{ type: 'text', text }] : [] })

describe('needsHtmlImport', () => {
  it('starts from the HTML when editor data is missing, empty, broken or outdated', () => {
    const html = '<p>Metin</p>'
    expect(needsHtmlImport({ html })).toBe(true)
    expect(needsHtmlImport({ html, lexical: state(paragraph()) })).toBe(true)
    expect(needsHtmlImport({ html, lexical: '{broken' })).toBe(true)
    expect(needsHtmlImport({ html, lexical: state(paragraph('Eski')), lexicalStale: true })).toBe(true)
  })
  it('keeps valid editor data and contents without any body', () => {
    expect(needsHtmlImport({ html: '<p>Metin</p>', lexical: state(paragraph('Metin')) })).toBe(false)
    expect(needsHtmlImport({ html: '<p>x</p>', lexical: JSON.stringify(state({ type: 'image' })) })).toBe(false)
    expect(needsHtmlImport({ html: '<p>&nbsp;</p>', lexical: state(paragraph()) })).toBe(false)
    expect(needsHtmlImport({ lexicalStale: true })).toBe(false)
    expect(needsHtmlImport({ html: '<p><img src="a"></p>' })).toBe(true)
  })
})
