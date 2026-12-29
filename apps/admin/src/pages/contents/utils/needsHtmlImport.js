const EMPTY_TYPES = new Set(['root', 'paragraph', 'text', 'linebreak'])

function hasBody(node) {
  if (!node || typeof node !== 'object') return false
  if (typeof node.text === 'string' && node.text.trim()) return true
  if (node.type && !EMPTY_TYPES.has(node.type)) return true
  return Array.isArray(node.children) && node.children.some(hasBody)
}

function htmlHasBody(html) {
  if (typeof html !== 'string') return false
  if (/<(img|iframe|video|audio|table|hr|figure)\b/i.test(html)) return true
  return html.replace(/<[^>]*>/g, '').replace(/&nbsp;|\s/g, '') !== ''
}

// The editor writes both formats on save. When its own data is missing or older
// than the HTML, starting from it would replace the real text on the next save.
export function needsHtmlImport(source) {
  if (!htmlHasBody(source?.html)) return false
  if (source.lexicalStale) return true
  let lexical = source.lexical
  if (typeof lexical === 'string') {
    try { lexical = JSON.parse(lexical) } catch { return true }
  }
  return !hasBody(lexical?.root)
}
