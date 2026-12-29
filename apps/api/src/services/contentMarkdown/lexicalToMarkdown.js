// Turns the Lexical JSON saved with a content into Markdown. It walks the plain
// JSON, so it needs neither the editor's React nodes nor a Lexical runtime, and
// it accepts the malformed trees some WordPress imports have (nodes wrapped in
// arrays, captions saved as nested editor states).

const BOLD = 1
const ITALIC = 2
const STRIKETHROUGH = 4
const CODE = 16

const INLINE_TYPES = new Set(['text', 'tab', 'linebreak', 'link', 'autolink', 'code-highlight'])
const PROVIDER_LABELS = { youtube: 'YouTube', vimeo: 'Vimeo' }
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

function cleanText(value) {
  return typeof value === 'string' ? value.replace(CONTROL_CHARACTERS, '') : ''
}

function singleLine(value) {
  return cleanText(value).replace(/\s+/g, ' ').trim()
}

function escapeInline(value) {
  return value
    .replace(/[\\`*[\]<]/g, '\\$&')
    // snake_case stays readable: an underscore inside a word is never emphasis.
    .replace(/(^|[^\p{L}\p{N}])_|_(?=$|[^\p{L}\p{N}])/gu, (match) => match.replace('_', '\\_'))
}

// A paragraph that begins like a Markdown block must stay a paragraph.
function escapeBlockStart(value) {
  return value
    .replace(/^(\s*)(#{1,6}(?=\s|$)|[-+](?=\s|$)|>|~~~|={2,}\s*$|-{2,}\s*$)/gm, '$1\\$2')
    .replace(/^(\s*\d{1,9})([.)])(?=\s|$)/gm, '$1\\$2')
}

// Only addresses a reader can follow. Inline data and script URLs are dropped.
function safeUrl(value) {
  const url = cleanText(value).replace(/[\t\n\r]/g, '').trim()
  if (!url) return ''
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)
  if (scheme && !['http', 'https', 'mailto', 'tel'].includes(scheme[1].toLowerCase())) return ''
  return url.replace(/[\s()<>\\]/g, (char) => ({ '(': '%28', ')': '%29', '<': '%3C', '>': '%3E', '\\': '%5C' }[char] || '%20'))
}

function hostOf(url) {
  try {
    return new URL(url.startsWith('//') ? `https:${url}` : url).hostname
  } catch {
    return ''
  }
}

function flattenNodes(value) {
  if (Array.isArray(value)) return value.flatMap(flattenNodes)
  return value && typeof value === 'object' && typeof value.type === 'string' ? [value] : []
}

function childrenOf(node) {
  return flattenNodes(node?.children)
}

function captionText(caption) {
  if (typeof caption === 'string') return singleLine(caption)
  const texts = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.text === 'string') texts.push(node.text)
    if (Array.isArray(node.children)) node.children.forEach(walk)
  }
  walk(caption?.editorState?.root || caption?.root)
  return singleLine(texts.join(' '))
}

function imageMarkdown({ src, alt, caption, linkUrl }) {
  const url = safeUrl(src)
  if (!url) return ''
  let result = `![${escapeInline(singleLine(alt))}](${url})`
  const target = safeUrl(linkUrl)
  if (target) result = `[${result}](${target})`
  const text = captionText(caption)
  return text ? `${result}\n\n*${escapeInline(text)}*` : result
}

function formatDuration(value) {
  const total = Math.round(Number(value))
  if (!Number.isFinite(total) || total <= 0) return ''
  const parts = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
  if (!parts[0]) parts.shift()
  return parts.map((part, index) => (index ? String(part).padStart(2, '0') : String(part))).join(':')
}

function createConverter() {
  const unknown = new Set()

  function codeSpan(text) {
    const longest = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length))
    const fence = '`'.repeat(longest + 1)
    const pad = /^`|`$/.test(text) ? ' ' : ''
    return `${fence}${pad}${text}${pad}${fence}`
  }

  function formatText(text, format) {
    const leading = /^\s*/.exec(text)[0]
    const core = text.trim()
    if (!core) return text
    const trailing = /\s*$/.exec(text)[0]
    let result = format & CODE ? codeSpan(core) : escapeInline(core)
    if (format & STRIKETHROUGH) result = `~~${result}~~`
    if (format & ITALIC) result = `*${result}*`
    if (format & BOLD) result = `**${result}**`
    return `${leading}${result}${trailing}`
  }

  function linkMarkdown(node) {
    const label = inline(childrenOf(node)).trim()
    const url = safeUrl(node.url)
    if (!url) return label
    return `[${label || escapeInline(url)}](${url})`
  }

  // Colour changes split a sentence into several text nodes. Runs that share
  // the formats Markdown keeps are joined first, or "**a****b**" would appear.
  function inline(nodes) {
    const kept = BOLD | ITALIC | STRIKETHROUGH | CODE
    let result = ''
    let run = null
    const flush = () => {
      if (run) result += formatText(run.text, run.format)
      run = null
    }
    for (const node of nodes) {
      if (node.type === 'text' || node.type === 'code-highlight' || node.type === 'tab') {
        const text = node.type === 'tab' ? ' ' : cleanText(node.text).replace(/\s*\n\s*/g, ' ')
        const format = (Number(node.format) || 0) & kept
        if (run && run.format === format) run.text += text
        else {
          flush()
          run = { text, format }
        }
        continue
      }
      flush()
      if (node.type === 'linebreak') result = `${result.replace(/[ \t]+$/, '')}  \n`
      else if (node.type === 'link' || node.type === 'autolink') result += linkMarkdown(node)
      else result += block(node)
    }
    flush()
    return result
  }

  // An editor paragraph can hold images and videos next to text.
  function mixed(nodes) {
    const parts = []
    let buffer = []
    const flush = () => {
      const text = inline(buffer).replace(/^(?:[ \t]*\n)+|(?:[ \t]*\n)+$/g, '').trim()
      if (text) parts.push(escapeBlockStart(text))
      buffer = []
    }
    for (const node of nodes) {
      if (INLINE_TYPES.has(node.type)) buffer.push(node)
      else {
        flush()
        const text = block(node)
        if (text) parts.push(text)
      }
    }
    flush()
    return parts.join('\n\n')
  }

  function list(node, depth = 0) {
    const ordered = node.listType === 'number' || node.tag === 'ol'
    let number = Number(node.start) > 0 ? Number(node.start) : 1
    const lines = []
    for (const item of childrenOf(node)) {
      const children = item.type === 'listitem' ? childrenOf(item) : [item]
      const nested = children.filter((child) => child.type === 'list')
      const own = children.filter((child) => child.type !== 'list')
      const marker = ordered ? `${number}. ` : '- '
      const text = mixed(own)
      if (text || !nested.length) {
        const check = node.listType === 'check' ? `[${item.checked ? 'x' : ' '}] ` : ''
        const indent = ' '.repeat(marker.length)
        lines.push(`${marker}${check}${text.replace(/\n(?=[^\n])/g, `\n${indent}`)}`.trimEnd())
        number += 1
      }
      for (const child of nested) {
        const content = list(child, depth + 1)
        if (content) lines.push(content.replace(/^(?=[^\n])/gm, ' '.repeat(marker.length)))
      }
    }
    return lines.join('\n')
  }

  function code(node) {
    const text = childrenOf(node).map((child) => {
      if (child.type === 'linebreak') return '\n'
      return child.type === 'tab' ? '\t' : cleanText(child.text)
    }).join('')
    const longest = Math.max(2, ...(text.match(/`+/g) || []).map((run) => run.length))
    const fence = '`'.repeat(longest + 1)
    const language = /^[\w+#-]{1,30}$/.test(node.language || '') ? node.language : ''
    return `${fence}${language}\n${text}\n${fence}`
  }

  function cellText(cell) {
    return blocks(childrenOf(cell)).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim()
  }

  function table(node) {
    const rows = []
    const carried = []
    for (const row of childrenOf(node).filter((child) => child.type === 'tablerow')) {
      const cells = []
      const takeCarried = () => {
        while (carried[cells.length] > 0) {
          carried[cells.length] -= 1
          cells.push('')
        }
      }
      for (const cell of childrenOf(row)) {
        takeCarried()
        const span = Math.min(Math.max(Number(cell.colSpan) || 1, 1), 50)
        const below = Math.min(Math.max(Number(cell.rowSpan) || 1, 1), 1000) - 1
        for (let index = 0; index < span; index += 1) {
          if (below) carried[cells.length] = below
          cells.push(index ? '' : cellText(cell))
        }
      }
      takeCarried()
      rows.push(cells)
    }
    const width = Math.max(0, ...rows.map((cells) => cells.length))
    if (!width) return ''
    const line = (cells) => `| ${Array.from({ length: width }, (_, index) => cells[index] || ' ').join(' | ')} |`
    return [line(rows[0]), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n')
  }

  function video(node) {
    const url = safeUrl(node.externalUrl || node.url)
    if (!url) return ''
    const provider = PROVIDER_LABELS[node.provider]
    const title = singleLine(node.title)
    const duration = formatDuration(node.duration)
    const label = `Video${provider ? ` (${provider})` : ''}${title ? `: ${title}` : ''}`
    const caption = captionText(node.caption)
    return `[${escapeInline(label)}](${url})${duration ? ` (${duration})` : ''}${caption ? `\n\n*${escapeInline(caption)}*` : ''}`
  }

  function embed(node) {
    const url = safeUrl(node.src)
    if (!url) return ''
    return `[${escapeInline(singleLine(node.attributes?.title) || hostOf(url) || url)}](${url})`
  }

  function block(node) {
    switch (node.type) {
      case 'root':
        return blocks(childrenOf(node))
      case 'paragraph':
      case 'listitem':
        return mixed(childrenOf(node))
      case 'heading': {
        const text = inline(childrenOf(node)).replace(/\s*\n\s*/g, ' ').trim()
        const level = Math.min(Math.max(Number(String(node.tag).slice(1)) || 2, 1), 6)
        return text ? `${'#'.repeat(level)} ${text}` : ''
      }
      case 'quote':
        return mixed(childrenOf(node)).split('\n').map((line) => `> ${line}`.trimEnd()).join('\n')
      case 'list':
        return list(node)
      case 'code':
        return code(node)
      case 'horizontalrule':
        return '---'
      case 'table':
        return table(node)
      case 'image':
        return imageMarkdown({
          src: node.src,
          alt: node.altText,
          caption: node.showCaption === false ? '' : node.caption,
          linkUrl: node.linkUrl,
        })
      case 'gallery':
        return (Array.isArray(node.images) ? node.images : [])
          .map((image) => imageMarkdown({
            src: image?.src, alt: image?.altText, caption: image?.showCaption === false ? '' : image?.caption, linkUrl: image?.linkUrl,
          }))
          .filter(Boolean).join('\n\n')
      case 'video':
        return video(node)
      case 'iframe-embed':
        return embed(node)
      case 'contexthub-form':
        return node.title ? `Form: ${escapeInline(singleLine(node.title))}` : ''
      case 'text':
      case 'tab':
      case 'linebreak':
      case 'link':
      case 'autolink':
      case 'code-highlight':
        return inline([node])
      default:
        // Keep whatever text a new editor block has, and report the block.
        unknown.add(node.type.slice(0, 60))
        if (childrenOf(node).length) return mixed(childrenOf(node))
        return node.text ? escapeInline(cleanText(node.text)) : ''
    }
  }

  function blocks(nodes) {
    return mixed(nodes)
  }

  return { block, unknown }
}

function lexicalToMarkdown(lexical) {
  let state = lexical
  if (typeof state === 'string') {
    try {
      state = JSON.parse(state)
    } catch {
      state = null
    }
  }
  const root = state?.root || state?.editorState?.root
  if (!root || !Array.isArray(root.children)) return null
  const converter = createConverter()
  const markdown = converter.block({ ...root, type: 'root' }).trim()
  return { markdown, unknownTypes: [...converter.unknown] }
}

module.exports = { lexicalToMarkdown, imageMarkdown, escapeInline, singleLine, cleanText, safeUrl }
