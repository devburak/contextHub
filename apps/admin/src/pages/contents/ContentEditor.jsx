import clsx from 'clsx'
import { cloneElement, useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { getContent, createContent, updateContent, deleteContentVersions, deleteContent, setContentGalleries, checkSlugAvailability } from '../../lib/api/contents'
import { useContentVersionHistory } from './useContentVersionHistory'
import { applyContentVersion } from './applyContentVersion'
import VersionHistoryPagination from './components/VersionHistoryPagination'
import { tenantAPI } from '../../lib/tenantAPI.js'
import { listCategories } from '../../lib/api/categories'
import { searchTags, createTag } from '../../lib/api/tags'
import { PERMISSIONS } from '../../constants/permissions.js'
import { needsHtmlImport } from './utils/needsHtmlImport.js'
import MarkdownPanel from './components/MarkdownPanel.jsx'
import { listCustomFieldDefinitions } from '../../lib/api/customFieldDefinitions'
import { formsApi } from '../../lib/api/forms'
import { galleriesAPI } from '../../lib/galleriesAPI.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useApiError } from '../../lib/useApiError.js'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import LexicalErrorBoundary from '@lexical/react/LexicalErrorBoundary'
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin'
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $getNodeByKey,
  $isElementNode,
  $isRangeSelection,
  $isNodeSelection,
  $isTextNode,
  $insertNodes,
  INDENT_CONTENT_COMMAND,
  CAN_REDO_COMMAND,
  CAN_UNDO_COMMAND,
  COMMAND_PRIORITY_LOW,
  FORMAT_TEXT_COMMAND,
  REDO_COMMAND,
  SELECTION_CHANGE_COMMAND,
  UNDO_COMMAND,
  ParagraphNode,
  TextNode,
  createEditor,
} from 'lexical'
import { $generateHtmlFromNodes, $generateNodesFromDOM } from '@lexical/html'
import { $setBlocksType } from '@lexical/selection'
import { HeadingNode, QuoteNode, $createHeadingNode, $createQuoteNode } from '@lexical/rich-text'
import { HorizontalRuleNode } from '@lexical/react/LexicalHorizontalRuleNode'
import { ListPlugin } from '@lexical/react/LexicalListPlugin'
import { AutoLinkPlugin, createLinkMatcherWithRegExp } from '@lexical/react/LexicalAutoLinkPlugin'
import {
  ListNode,
  ListItemNode,
  $isListNode,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  REMOVE_LIST_COMMAND,
} from '@lexical/list'
import { LinkPlugin } from '@lexical/react/LexicalLinkPlugin'
import { AutoLinkNode, LinkNode, $createLinkNode, $isLinkNode } from '@lexical/link'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { mergeRegister } from '@lexical/utils'
import { registerCodeHighlighting, CodeNode, CodeHighlightNode, $createCodeNode } from '@lexical/code'
import './ContentEditor.css'
import FloatingTextFormatToolbarPlugin from './plugins/FloatingTextFormatToolbarPlugin'
import DraggableBlockPlugin from './plugins/DraggableBlockPlugin'
import TableActionMenuPlugin from './plugins/TableActionMenuPlugin.jsx'
import TableHoverActionsPlugin from './plugins/TableHoverActionsPlugin.jsx'
import TableCellResizerPlugin from './plugins/TableCellResizerPlugin.jsx'
import TableSelectionPlugin from './plugins/TableSelectionPlugin.jsx'
import TableCellFocusPlugin from './plugins/TableCellFocusPlugin.jsx'
import EditorHistoryPlugin from './plugins/EditorHistoryPlugin.jsx'
import FindReplacePlugin from './plugins/FindReplacePlugin.jsx'
import DocumentStatsPlugin from './plugins/DocumentStatsPlugin.jsx'
import DocumentOutlinePlugin from './plugins/DocumentOutlinePlugin.jsx'
import ImagePlugin, { INSERT_IMAGE_COMMAND } from './plugins/ImagePlugin.jsx'
import ImageHandlersPlugin from './plugins/ImageHandlersPlugin.jsx'
import VideoPlugin, { INSERT_VIDEO_COMMAND } from './plugins/VideoPlugin.jsx'
import EmbedPlugin, { INSERT_EMBED_COMMAND } from './plugins/EmbedPlugin.jsx'
import GalleryPlugin, { INSERT_GALLERY_COMMAND } from './plugins/GalleryPlugin.jsx'
import FormPlugin, { INSERT_FORM_COMMAND } from './plugins/FormPlugin.jsx'
import { ImageNode, $isImageNode } from './nodes/ImageNode.jsx'
import { VideoNode } from './nodes/VideoNode.jsx'
import { EmbedNode } from './nodes/EmbedNode.jsx'
import { GalleryNode, getGalleryLayoutForCount } from './nodes/GalleryNode.jsx'
import { FormNode } from './nodes/FormNode.jsx'
import {
  TableNode,
  TableRowNode,
  TableCellNode,
  $createTableWithDimensions,
  $createTableNode,
  $createTableRowNode,
  $createTableCellNode,
  $isTableCellNode,
  $setTableCellTextAlignment,
} from './nodes/TableNode.jsx'
import { PhotoIcon, TrashIcon } from '@heroicons/react/24/outline'
import MediaPickerModal from './components/MediaPickerModal.jsx'
import RefFieldAutocomplete from '../collections/components/RefFieldAutocomplete.jsx'
import { mediaToImagePayload } from './utils/mediaHelpers.js'
import { buildEmbedPayloadFromIframe, buildEmbedPayloadFromUrl } from './utils/embedHelpers.js'
import { normalizeLexicalStateString } from './utils/lexicalStateNormalizer.js'
import { editorHtmlImport, sanitizeEditorHtml } from './utils/htmlImport.js'
import {
  $applyTextLinkToSelection,
  $restoreSerializedRangeSelection,
  $updateLinkNodeText,
  serializeRangeSelection,
} from './utils/linkSelection.js'
import { createBeforeUnloadHandler } from './utils/unsavedChangesGuard.js'
import TableDimensionSelector from './components/TableDimensionSelector.jsx'
import { adminPluginContentEditorPanels } from '../../plugins/registry.jsx'

const DEFAULT_FONT_SIZE = 12
const FONT_MIN = 10
const FONT_MAX = 48
const DEFAULT_TEXT_COLOR = '#111827'
const DEFAULT_HIGHLIGHT_COLOR = '#ffffff'

const statusLabelKeys = {
  draft: 'status.draft',
  scheduled: 'status.scheduled',
  published: 'status.published',
  archived: 'status.archived',
}

const urlMatchers = [
  createLinkMatcherWithRegExp(/((https?:\/\/)|(www\.))[\w-]+(\.[\w-]+)+(\S*)/gi, (text) =>
    text.startsWith('http') ? text : `https://${text}`
  ),
  createLinkMatcherWithRegExp(/([a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+)/gi, (text) => `mailto:${text}`),
]

const INITIAL_EDITOR_STATE = JSON.stringify({
  root: {
    type: 'root',
    format: '',
    indent: 0,
    version: 1,
    children: [
      { type: 'paragraph', format: '', indent: 0, textFormat: 0, version: 1, children: [] },
    ],
  },
})

const createEmptyLinkEditorState = () => ({
  open: false,
  url: '',
  text: '',
  newTab: true,
  linkKey: null,
  error: '',
  lockText: false,
  type: 'link',
  selection: null,
})

const parseStyleString = (style = '') => {
  return style
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((acc, item) => {
      const [key, value] = item.split(':')
      if (key && value) {
        acc[key.trim()] = value.trim()
      }
      return acc
    }, {})
}

const styleObjectToString = (styles) =>
  Object.entries(styles)
    .map(([key, value]) => `${key}: ${value}`)
    .join('; ')

const parseHtmlDocument = (htmlString) => {
  if (typeof DOMParser === 'undefined') {
    throw new Error('DOMParser is not available in this environment.')
  }
  const parser = new DOMParser()
  return parser.parseFromString(htmlString || '<p></p>', 'text/html')
}

const buildEmbedPayloadFromInput = (rawInput) => {
  const trimmed = (rawInput || '').trim()
  if (!trimmed) return null

  const looksLikeHtml = /<iframe[\s\S]*?>/i.test(trimmed)

  if (!looksLikeHtml && !trimmed.startsWith('<')) {
    return buildEmbedPayloadFromUrl(trimmed) || { src: trimmed, attributes: {} }
  }

  try {
    const doc = parseHtmlDocument(trimmed)
    const iframe = doc.querySelector('iframe')
    if (!iframe) {
      return null
    }

    return buildEmbedPayloadFromIframe(iframe)
  } catch (error) {
    return null
  }
}

function formatDateTimeLocal(date = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return ''
  }
  const offset = date.getTimezoneOffset()
  const localDate = new Date(date.getTime() - offset * 60000)
  return localDate.toISOString().slice(0, 16)
}

function toDateTimeInputValue(value) {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  return formatDateTimeLocal(date)
}

const toHexColor = (color) => {
  if (!color) return ''
  if (color.startsWith('#')) return color
  const rgbMatch = color.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i)
  if (rgbMatch) {
    return `#${rgbMatch.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`
  }
  return color
}

const resolveI18nText = (value, preferredLocales = ['tr', 'en']) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  for (const locale of preferredLocales) {
    if (value[locale]) return value[locale]
  }
  return Object.values(value)[0] || ''
}

const FLOATING_SAVE_PANEL_MARGIN = 12

const clampFloatingPanelPosition = ({ x, y }, { width, height }) => ({
  x: Math.min(
    Math.max(FLOATING_SAVE_PANEL_MARGIN, x),
    Math.max(FLOATING_SAVE_PANEL_MARGIN, window.innerWidth - width - FLOATING_SAVE_PANEL_MARGIN)
  ),
  y: Math.min(
    Math.max(FLOATING_SAVE_PANEL_MARGIN, y),
    Math.max(FLOATING_SAVE_PANEL_MARGIN, window.innerHeight - height - FLOATING_SAVE_PANEL_MARGIN)
  ),
})

function SavePanel({
  cardClass,
  dirty,
  floating = false,
  isNew,
  isSaving,
  lastUpdatedText,
  onSave,
  panelRef,
  position,
  saveError,
  t,
  onDragPointerDown,
  onDragPointerMove,
  onDragPointerUp,
  onDragKeyDown,
}) {
  return (
    <section
      ref={panelRef}
      className={clsx(
        cardClass,
        'content-save-panel space-y-3 p-5 shadow-md',
        floating
          ? 'content-save-panel--floating'
          : 'sticky top-4'
      )}
      style={floating
        ? position
          ? {
              bottom: 'auto',
              left: `${position.x}px`,
              right: 'auto',
              top: `${position.y}px`,
            }
          : {
              bottom: '16px',
              left: 'auto',
              right: '16px',
              top: 'auto',
            }
        : undefined}
      aria-label={t('content.save_panel_label')}
    >
      {floating && (
        <button
          type="button"
          className="content-save-panel__drag-handle absolute right-2 top-2 inline-flex h-8 w-8 touch-none items-center justify-center rounded-md text-gray-400 hover:bg-gray-100 hover:text-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-500"
          aria-label={t('content.save_panel_drag')}
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home Escape"
          title={t('content.save_panel_drag')}
          onPointerDown={onDragPointerDown}
          onPointerMove={onDragPointerMove}
          onPointerUp={onDragPointerUp}
          onPointerCancel={onDragPointerUp}
          onLostPointerCapture={onDragPointerUp}
          onKeyDown={onDragKeyDown}
        >
          <svg className="h-4 w-4" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="3" r="1.25" />
            <circle cx="11" cy="3" r="1.25" />
            <circle cx="5" cy="8" r="1.25" />
            <circle cx="11" cy="8" r="1.25" />
            <circle cx="5" cy="13" r="1.25" />
            <circle cx="11" cy="13" r="1.25" />
          </svg>
        </button>
      )}
      <div className={clsx('space-y-1 text-xs text-gray-500', floating && 'pr-8')}>
        {dirty && !saveError && <p>{t('common.unsaved_changes')}</p>}
        {!isNew && (
          <p>{lastUpdatedText}</p>
        )}
      </div>
      <button
        type="button"
        onClick={onSave}
        disabled={(!dirty && !isNew) || isSaving}
        className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {isSaving ? t('common.saving') : t('common.save')}
      </button>
      {saveError && (
        <span className="block text-xs text-red-500" role="alert">{saveError}</span>
      )}
    </section>
  )
}

// Lexical Playground inspired theme
const theme = {
  paragraph: 'editor-paragraph',
  heading: {
    h1: 'editor-heading-h1',
    h2: 'editor-heading-h2',
    h3: 'editor-heading-h3',
    h4: 'editor-heading-h4',
    h5: 'editor-heading-h5',
    h6: 'editor-heading-h6',
  },
  quote: 'editor-quote',
  code: 'editor-code',
  list: {
    ul: 'editor-ul',
    ol: 'editor-ol',
    listitem: 'editor-listitem',
    listitemChecked: 'editor-listitem-checked',
    listitemUnchecked: 'editor-listitem-unchecked',
    nested: {
      listitem: 'editor-nested-listitem',
    },
  },
  link: 'editor-link',
  text: {
    bold: 'editor-text-bold',
    italic: 'editor-text-italic',
    underline: 'editor-text-underline',
    strikethrough: 'editor-text-strikethrough',
    underlineStrikethrough: 'editor-text-underlineStrikethrough',
    code: 'editor-text-code',
    subscript: 'editor-text-subscript',
    superscript: 'editor-text-superscript',
  },
}

const initialConfig = {
  namespace: 'content-editor',
  theme,
  html: { import: editorHtmlImport },
  nodes: [HeadingNode, QuoteNode, ListNode, ListItemNode, CodeNode, CodeHighlightNode, LinkNode, AutoLinkNode, ImageNode, VideoNode, EmbedNode, GalleryNode, FormNode, TableNode, TableRowNode, TableCellNode, ParagraphNode, TextNode, HorizontalRuleNode],
  onError(error) {
    console.error(error)
  },
}

const convertHtmlToLexicalContent = async (rawHtml) => {
  const sanitizedHtml = sanitizeEditorHtml(rawHtml || '<p></p>')
  const htmlDocument = parseHtmlDocument(sanitizedHtml || '<p></p>')
  const conversionEditor = createEditor({
    namespace: `${initialConfig.namespace}-html-import`,
    nodes: initialConfig.nodes,
    theme: initialConfig.theme,
    html: initialConfig.html,
    editable: false,
  })

  let lexicalJSON = INITIAL_EDITOR_STATE
  let normalizedHtml = sanitizedHtml || '<p></p>'

  const emptyState = conversionEditor.parseEditorState(INITIAL_EDITOR_STATE)
  conversionEditor.setEditorState(emptyState)

  await conversionEditor.update(() => {
    const root = $getRoot()

    // Convert root block-level nodes to a temporary artificial node to ensure inline nodes wrap properly
    const nodes = $generateNodesFromDOM(conversionEditor, htmlDocument)

    const lexicalNodes = Array.isArray(nodes)
      ? nodes
        .map((node) => {
          if (!node || typeof node.getType !== 'function') {
            return null
          }
          if (node.getType && node.getType() === 'root') {
            const children = node.getChildren()
            if (!children.length) return null
            const replacement = $createParagraphNode()
            children.forEach((child) => replacement.append(child))
            return replacement
          }
          return node
        })
        .filter((node) => Boolean(node) && typeof node.getType === 'function')
      : []

    root.clear()
    const nodesToAppend = lexicalNodes.length ? lexicalNodes : [$createParagraphNode()]
    root.append(...nodesToAppend)

    // Generate HTML from the current state
    normalizedHtml = $generateHtmlFromNodes(conversionEditor, null) || '<p></p>'
  })

  // IMPORTANT: Read state AFTER awaiting update completion
  lexicalJSON = JSON.stringify(conversionEditor.getEditorState().toJSON())

  return {
    lexicalJSON,
    normalizedHtml,
  }
}

function Placeholder() {
  return <div className="absolute top-2 left-10 text-gray-400 pointer-events-none text-sm">İçerik yazmaya başlayın...</div>
}

export default function ContentEditor() {
  const { t } = useTranslation()
  const describeError = useApiError()
  const { id } = useParams()
  const navigate = useNavigate()
  const isNew = id === 'new'
  const { isAuthenticated, activeTenantId, role, hasPermission, hasFeature } = useAuth()
  const queryClient = useQueryClient()
  const contentScope = JSON.stringify([activeTenantId, id])

  const { data: tenantSettingsData } = useQuery({
    queryKey: ['tenants', 'settings', { tenant: activeTenantId }],
    queryFn: tenantAPI.getSettings,
    enabled: Boolean(isAuthenticated && activeTenantId),
    staleTime: 5 * 60 * 1000,
  })

  const featureFlags = tenantSettingsData?.features || {}
  const allowScheduling = Boolean(featureFlags.contentScheduling)

  const [title, setTitle] = useState('')
  const [slug, setSlug] = useState('')
  const [status, setStatus] = useState('draft')
  const [summary, setSummary] = useState('')
  const [publishAt, setPublishAt] = useState(() => formatDateTimeLocal())
  const [categories, setCategories] = useState([])
  const [selectedCategoryRecords, setSelectedCategoryRecords] = useState([])
  const [tags, setTags] = useState([])
  const [selectedTagRecords, setSelectedTagRecords] = useState([])
  const [customFields, setCustomFields] = useState({})
  const [markdownExcluded, setMarkdownExcluded] = useState(false)
  const [customJsonDraft, setCustomJsonDraft] = useState('{}')
  const [customJsonError, setCustomJsonError] = useState('')
  const [slugError, setSlugError] = useState('')
  const [initialEditorState, setInitialEditorState] = useState(INITIAL_EDITOR_STATE)
  const [latestEditorState, setLatestEditorState] = useState(INITIAL_EDITOR_STATE)
  const [html, setHtml] = useState('<p></p>')
  const [dirty, setDirty] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [selectedVersionIds, setSelectedVersionIds] = useState([])
  const [versionActionError, setVersionActionError] = useState('')
  const [featuredMedia, setFeaturedMedia] = useState(null)
  const [featuredMediaId, setFeaturedMediaId] = useState(null)
  const [mediaPickerState, setMediaPickerState] = useState({ open: false, mode: 'image', onSelect: null, multiple: false })
  const [isTableSelectorOpen, setIsTableSelectorOpen] = useState(false)
  const [includeTableHeaders, setIncludeTableHeaders] = useState(false)
  const [isFindReplaceOpen, setIsFindReplaceOpen] = useState(false)
  const [isDocumentOutlineOpen, setIsDocumentOutlineOpen] = useState(false)
  const [editorAnchorElem, setEditorAnchorElem] = useState(null)
  const [attachedGalleries, setAttachedGalleries] = useState([])
  const [selectedGalleryIds, setSelectedGalleryIds] = useState([])
  const [galleriesDirty, setGalleriesDirty] = useState(false)
  const [gallerySearch, setGallerySearch] = useState('')
  const [galleryError, setGalleryError] = useState('')
  const [renderMode, setRenderMode] = useState('json') // 'json' or 'html'
  const [sidebarOpen, setSidebarOpen] = useState(() => (
    typeof window === 'undefined' ? true : window.innerWidth >= 1024
  ))
  const [floatingSavePosition, setFloatingSavePosition] = useState(null)
  const [isSlugAutoGenerated, setIsSlugAutoGenerated] = useState(true)
  const [slugValidationPending, setSlugValidationPending] = useState(false)
  const [fileLinkEditor, setFileLinkEditor] = useState({ open: false, url: '', name: '', download: false, linkKey: null, error: '' })
  const [linkEditor, setLinkEditor] = useState(createEmptyLinkEditorState)
  const [embedDialog, setEmbedDialog] = useState({ open: false, value: '', error: '' })
  const [formDialog, setFormDialog] = useState({ open: false, selectedFormId: '', error: '' })
  const editorRef = useRef(null)
  const floatingSavePanelRef = useRef(null)
  const savePanelDragRef = useRef(null)
  const pendingHtmlSyncRef = useRef(null)
  const htmlImportRef = useRef(null)
  // Loading must not depend on `t`: a language change would reload the content over unsaved edits.
  const translateRef = useRef(t)
  translateRef.current = t
  const slugDebounceRef = useRef(null)
  const manualSlugDebounceRef = useRef(null)
  const skipNextOnChangeRef = useRef(false)
  const skipNextContentSyncRef = useRef(false)
  const cardClass = 'rounded-xl border border-gray-200 bg-white shadow-sm'
  const inputClass = 'mt-1 block w-full rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:bg-white focus:ring-blue-500'
  const textareaClass = inputClass
  const canUseHtmlMode = role === 'owner'
  const availableExtensionPanels = adminPluginContentEditorPanels.filter((item) => (
    (!item.permission || hasPermission(item.permission))
    && (!item.feature || hasFeature(item.feature))
  ))
  const hasLockedExtensionPanel = adminPluginContentEditorPanels.some((item) => (
    (!item.permission || hasPermission(item.permission))
    && item.feature
    && !hasFeature(item.feature)
  ))

  useEffect(() => {
    if (!dirty && !galleriesDirty) return undefined

    const handleBeforeUnload = createBeforeUnloadHandler(() => true)
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [dirty, galleriesDirty])

  const syncPendingHtmlToEditor = useCallback(async () => {
    if (renderMode !== 'json') return
    if (pendingHtmlSyncRef.current === null) return

    const htmlToImport = pendingHtmlSyncRef.current
    pendingHtmlSyncRef.current = null

    try {
      const { lexicalJSON, normalizedHtml } = await convertHtmlToLexicalContent(htmlToImport)
      setInitialEditorState(lexicalJSON)
      setLatestEditorState(lexicalJSON)
      setHtml(normalizedHtml || '<p></p>')

      if (editorRef.current) {
        try {
          const parsedState = editorRef.current.parseEditorState(lexicalJSON)
          if (!parsedState.isEmpty()) {
            skipNextOnChangeRef.current = true
            editorRef.current.setEditorState(parsedState)
          }
        } catch (applyError) {
          console.error('Editor state apply failed', applyError)
        }
      }
    } catch (error) {
      console.error('HTML import failed', error)
      setSaveError(t('content.html_import_failed'))
    }
  }, [renderMode, t])
  const statusOptions = useMemo(() => {
    const base = [
      { value: 'draft', label: t(statusLabelKeys.draft) },
      { value: 'published', label: t(statusLabelKeys.published) },
      { value: 'archived', label: t(statusLabelKeys.archived) },
    ]

    if (allowScheduling || status === 'scheduled') {
      base.splice(1, 0, { value: 'scheduled', label: t(statusLabelKeys.scheduled) })
    }

    return base
  }, [allowScheduling, status, t])
  const normaliseIdList = useCallback((values = []) => (
    Array.isArray(values)
      ? values
        .map((value) => {
          if (!value) return null
          if (typeof value === 'string') return value
          if (typeof value === 'object') {
            if (value._id) return String(value._id)
            if (typeof value.toString === 'function') return value.toString()
          }
          try {
            return String(value)
          } catch (error) {
            return null
          }
        })
        .filter(Boolean)
      : []
  ), [])


  useEffect(() => {
    if (!categories.length) {
      if (selectedCategoryRecords.length) {
        setSelectedCategoryRecords([])
      }
      return
    }

    const missingIds = categories.filter(
      (id) => !selectedCategoryRecords.some((item) => String(item._id) === String(id))
    )

    if (!missingIds.length) {
      const ordered = categories
        .map((id) => selectedCategoryRecords.find((item) => String(item._id) === String(id)))
        .filter(Boolean)
      const isSameOrder =
        ordered.length === selectedCategoryRecords.length &&
        ordered.every((item, index) => item === selectedCategoryRecords[index])
      if (!isSameOrder) {
        setSelectedCategoryRecords(ordered)
      }
      return
    }

    let active = true
    listCategories({ flat: true, ids: missingIds })
      .then((res) => {
        if (!active) return
        const fetched = res?.categories ?? []
        if (!fetched.length) {
          return
        }
        setSelectedCategoryRecords((prev) => {
          const cache = new Map(prev.map((item) => [String(item._id), item]))
          fetched.forEach((item) => {
            if (item && item._id) {
              cache.set(String(item._id), item)
            }
          })
          return categories.map((id) => cache.get(String(id))).filter(Boolean)
        })
      })
      .catch((error) => {
        if (!active) return
        console.error('Kategori bilgisi alınamadı', error)
      })

    return () => {
      active = false
    }
  }, [categories, selectedCategoryRecords])

  useEffect(() => {
    if (!tags.length) {
      if (selectedTagRecords.length) {
        setSelectedTagRecords([])
      }
      return
    }

    const missingIds = tags.filter(
      (id) => !selectedTagRecords.some((item) => String(item._id) === String(id))
    )

    if (!missingIds.length) {
      const ordered = tags
        .map((id) => selectedTagRecords.find((item) => String(item._id) === String(id)))
        .filter(Boolean)
      const isSameOrder =
        ordered.length === selectedTagRecords.length &&
        ordered.every((item, index) => item === selectedTagRecords[index])
      if (!isSameOrder) {
        setSelectedTagRecords(ordered)
      }
      return
    }

    let active = true
    searchTags({ ids: missingIds })
      .then((res) => {
        if (!active) return
        const fetched = res?.tags ?? []
        if (!fetched.length) {
          return
        }
        setSelectedTagRecords((prev) => {
          const cache = new Map(prev.map((item) => [String(item._id), item]))
          fetched.forEach((item) => {
            if (item && item._id) {
              cache.set(String(item._id), item)
            }
          })
          return tags.map((id) => cache.get(String(id))).filter(Boolean)
        })
      })
      .catch((error) => {
        if (!active) return
        console.error('Etiket bilgisi alınamadı', error)
      })

    return () => {
      active = false
    }
  }, [tags, selectedTagRecords])

  const applyContentPayload = useCallback((source, { markDirty = false } = {}) => {
    if (!source) return
    const lexicalStateString = source.lexical
      ? normalizeLexicalStateString(source.lexical, INITIAL_EDITOR_STATE)
      : INITIAL_EDITOR_STATE

    skipNextOnChangeRef.current = true
    setInitialEditorState(lexicalStateString)
    setLatestEditorState(lexicalStateString)
    setTitle(source.title || '')
    setSlug(source.slug || '')
    setIsSlugAutoGenerated(false) // Existing content has manually set slug
    setStatus(source.status || 'draft')
    setSummary(source.summary || '')
    const formattedPublishAt = toDateTimeInputValue(source.publishAt || source.publishedAt)
    setPublishAt(() => {
      if (formattedPublishAt) {
        return formattedPublishAt
      }
      if (source.status === 'scheduled' || source.status === 'published') {
        return formatDateTimeLocal()
      }
      return ''
    })
    setHtml(source.html || '')
    const nextCategories = normaliseIdList(source.categories)
    setSelectedCategoryRecords([])
    setCategories(nextCategories)
    const nextTags = normaliseIdList(source.tags)
    setSelectedTagRecords([])
    setTags(nextTags)
    const nextCustomFields = source.customFields && typeof source.customFields === 'object' && !Array.isArray(source.customFields)
      ? source.customFields
      : {}
    setCustomFields(nextCustomFields)
    setCustomJsonDraft(JSON.stringify(nextCustomFields, null, 2))
    setCustomJsonError('')
    const mediaValue = source.featuredMediaId
    if (mediaValue && typeof mediaValue === 'object') {
      setFeaturedMedia(mediaValue)
      setFeaturedMediaId(mediaValue._id || null)
    } else {
      setFeaturedMedia((prev) => {
        if (mediaValue && prev && prev._id === mediaValue) {
          return prev
        }
        return null
      })
      setFeaturedMediaId(mediaValue || null)
    }
    const galleries = Array.isArray(source.galleries) ? source.galleries : []
    setAttachedGalleries(galleries)
    setSelectedGalleryIds(galleries.map((gallery) => String(gallery.id || gallery._id)).filter(Boolean))
    setGalleriesDirty(false)
    setGalleryError('')
    setSlugError('')
    setSaveError('')
    // An older version only replaces the text, not this publishing choice.
    if (!markDirty) setMarkdownExcluded(Boolean(source.markdownExcluded))
    setDirty(Boolean(markDirty))

    // Saving stays blocked until the import is done: the editor is still empty or
    // outdated before that, and would overwrite the real text.
    const importToken = needsHtmlImport(source) ? {} : null
    htmlImportRef.current = importToken
    if (!importToken) return
    convertHtmlToLexicalContent(source.html).then(({ lexicalJSON, normalizedHtml }) => {
      if (htmlImportRef.current !== importToken) return
      htmlImportRef.current = null
      skipNextOnChangeRef.current = true
      setInitialEditorState(lexicalJSON)
      setLatestEditorState(lexicalJSON)
      setHtml(normalizedHtml)
      setDirty(true)
    }).catch((error) => {
      console.error('HTML import failed', error)
      if (htmlImportRef.current === importToken) setSaveError(translateRef.current('content.html_import_failed'))
    })
  }, [normaliseIdList, skipNextOnChangeRef])

  const formatDateTime = (value) => {
    if (!value) return '-'
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return '-'
    return date.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })
  }

  const { data: contentData } = useQuery(
    ['content', { tenant: activeTenantId, id }],
    () => getContent({ id }),
    { enabled: isAuthenticated && !!activeTenantId && !isNew }
  )

  const {
    versionsQuery, versionQuery, versionsPayload, versionsData, deletedVersionsData,
    selectedVersionId, setSelectedVersionId, previewVersion, isSelectionCurrent,
    page: versionsPage, deletedPage: deletedVersionsPage,
    setPage: setVersionsPage, setDeletedPage: setDeletedVersionsPage,
  } = useContentVersionHistory({
    tenant: activeTenantId,
    id,
    enabled: isAuthenticated && !!activeTenantId && !isNew,
  })

  const galleriesListQuery = useQuery(
    ['galleries', 'content-link', { tenant: activeTenantId, search: gallerySearch }],
    () => galleriesAPI.list({ search: gallerySearch, limit: 100 }),
    { enabled: isAuthenticated && !!activeTenantId }
  )

  const formsListQuery = useQuery(
    ['forms', 'content-embed', { tenant: activeTenantId }],
    () => formsApi.listForms({ page: 1, limit: 100, filters: { status: 'published' } }),
    { enabled: isAuthenticated && !!activeTenantId }
  )

  const customFieldDefinitionsQuery = useQuery(
    ['customFieldDefinitions', { tenant: activeTenantId }],
    listCustomFieldDefinitions,
    { enabled: isAuthenticated && !!activeTenantId }
  )

  const customFieldDefinitions = customFieldDefinitionsQuery.data || []

  const hasPublishedVersion = versionsPayload?.hasPublishedVersion
    ?? versionsData.some((item) => item.status === 'published')
  const versionTotal = versionsPayload?.pagination?.total ?? versionsData.length

  const availableGalleries = useMemo(() => {
    const resultMap = new Map()
    const listItems = galleriesListQuery.data?.items || []
    listItems.forEach((gallery) => {
      resultMap.set(gallery.id, gallery)
    })
    attachedGalleries.forEach((gallery) => {
      const key = gallery.id || gallery._id
      if (key && !resultMap.has(key)) {
        resultMap.set(key, gallery)
      }
    })
    return Array.from(resultMap.values())
  }, [galleriesListQuery.data, attachedGalleries])

  const availableForms = useMemo(() => formsListQuery.data?.items || [], [formsListQuery.data])

  useEffect(() => {
    if (!versionsData) return
    setSelectedVersionIds((prev) =>
      prev.filter((id) => {
        const version = versionsData.find((item) => String(item._id) === id)
        return version && version.status !== 'published'
      })
    )
  }, [versionsData])

  useEffect(() => {
    if (!contentData) return
    const skipSync = skipNextContentSyncRef.current === contentScope
    skipNextContentSyncRef.current = null
    if (skipSync) {
      return
    }
    applyContentPayload(contentData, { markDirty: false })
  }, [contentData, applyContentPayload, contentScope])

  useEffect(() => {
    if (!canUseHtmlMode && renderMode === 'html') {
      setRenderMode('json')
    }
  }, [canUseHtmlMode, renderMode])

  useEffect(() => {
    syncPendingHtmlToEditor()
  }, [renderMode, syncPendingHtmlToEditor])

  // Debounced slug auto-update on title change for NEW content or when slug is empty
  useEffect(() => {
    // Auto-update slug if:
    // 1. New content (isNew = true) AND slug is auto-generated, OR
    // 2. Slug is empty/cleared (regardless of isNew) - allow regeneration
    const shouldAutoUpdate = !title ? false : (isNew && isSlugAutoGenerated) || !slug

    if (!shouldAutoUpdate) return

    // Clear previous debounce timer
    if (slugDebounceRef.current) {
      clearTimeout(slugDebounceRef.current)
    }

    // Set new debounce timer (5 seconds)
    slugDebounceRef.current = setTimeout(async () => {
      const computedSlug = computeSlug(title)
      setSlug(computedSlug)
      setSlugError('')

      // Validate slug uniqueness with API
      setSlugValidationPending(true)
      try {
        const response = await checkSlugAvailability({
          slug: computedSlug,
          id: isNew ? undefined : id
        })
        if (!response.available) {
          setSlugError(t('content.slug_taken_for_title', { slug: computedSlug }))
        } else {
          setSlugError('')
        }
      } catch (err) {
        console.error('Slug validation error:', err)
        // Don't set error on network issues, just clear validation pending
      } finally {
        setSlugValidationPending(false)
      }
    }, 5000) // 5 second debounce

    return () => {
      if (slugDebounceRef.current) {
        clearTimeout(slugDebounceRef.current)
      }
    }
  }, [title, isSlugAutoGenerated, isNew, slug, id, t])

  // Debounced slug validation for manual edits on existing content
  useEffect(() => {
    // Only validate slug for existing content when it's manually edited (not auto-generated)
    // AND slug is not empty (empty slug triggers auto-generation instead)
    if (isSlugAutoGenerated || !slug) return

    // Clear previous debounce timer
    if (manualSlugDebounceRef.current) {
      clearTimeout(manualSlugDebounceRef.current)
    }

    // Set new debounce timer (5 seconds)
    manualSlugDebounceRef.current = setTimeout(async () => {
      // Validate slug uniqueness with API
      setSlugValidationPending(true)
      const validationId = isNew ? undefined : id
      try {
        const response = await checkSlugAvailability({ slug, id: validationId })
        if (!response.available) {
          setSlugError(t('content.slug_taken_choose_other', { slug }))
        } else {
          setSlugError('')
        }
      } catch (err) {
        console.error('Slug validation error:', err)
        // Don't set error on network issues
      } finally {
        setSlugValidationPending(false)
      }
    }, 5000) // 5 second debounce

    return () => {
      if (manualSlugDebounceRef.current) {
        clearTimeout(manualSlugDebounceRef.current)
      }
    }
  }, [slug, isSlugAutoGenerated, isNew, id, t])

  const createMut = useMutation((payload) => createContent({ payload }), {
    onSuccess: (content) => {
      queryClient.invalidateQueries({ queryKey: ['contents'] })
      queryClient.invalidateQueries({ predicate: (query) => ['content', 'contentVersions'].includes(query.queryKey[0]) })
      setDirty(false)
      navigate(`/contents/${content._id}`)
    }
  })

  const updateMut = useMutation(({ id, payload }) => updateContent({ id, payload }), {
    onSuccess: (content) => {
      queryClient.invalidateQueries({ queryKey: ['contents'] })
      queryClient.invalidateQueries({ predicate: (query) => ['content', 'contentVersions'].includes(query.queryKey[0]) })
      setDirty(false)
    }
  })

  const setGalleriesMut = useMutation(
    (galleryIds) => setContentGalleries({ id, galleryIds }),
    {
      onMutate: () => setGalleryError(''),
      onSuccess: (galleries) => {
        setAttachedGalleries(galleries)
        setSelectedGalleryIds(galleries.map((item) => String(item.id || item._id)))
        setGalleriesDirty(false)
        queryClient.invalidateQueries({ predicate: (query) => Array.isArray(query.queryKey) && query.queryKey[0] === 'content' })
        queryClient.invalidateQueries({ predicate: (query) => Array.isArray(query.queryKey) && query.queryKey[0] === 'galleries' })
      },
      onError: (error) => {
        setGalleryError(describeError(error, 'content.galleries_save_failed'))
      }
    }
  )

  const deleteVersionsMut = useMutation(
    ({ versionIds }) => deleteContentVersions({ id, versionIds }),
    {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['contents'] })
        queryClient.invalidateQueries({ predicate: (query) => ['content', 'contentVersions'].includes(query.queryKey[0]) })
        setVersionActionError('')
        setSelectedVersionIds([])
      },
      onError: (error) => {
        setVersionActionError(describeError(error, 'content.versions_delete_failed'))
      },
    }
  )

  const deleteContentMut = useMutation(
    () => deleteContent({ id }),
    {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['contents'] })
        navigate('/contents')
      },
      onError: (error) => {
        alert(describeError(error, 'content.delete_failed'))
      },
    }
  )

  const isSaving = createMut.isLoading || updateMut.isLoading
  const isDeletingVersions = deleteVersionsMut.isLoading
  const isDeletingContent = deleteContentMut.isLoading

  const handleGalleryToggle = useCallback((galleryId, checked) => {
    setSelectedGalleryIds((prev) => {
      const idString = String(galleryId)
      if (checked) {
        if (prev.includes(idString)) return prev
        return [...prev, idString]
      }
      return prev.filter((value) => value !== idString)
    })
    setGalleriesDirty(true)
  }, [])

  const handleGallerySave = useCallback(() => {
    if (isNew) return
    setGalleriesMut.mutate(selectedGalleryIds)
  }, [isNew, selectedGalleryIds, setGalleriesMut])

  const updateCustomFieldValue = useCallback((key, value) => {
    setCustomFields((prev) => {
      const next = { ...(prev || {}) }
      if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) {
        delete next[key]
      } else {
        next[key] = value
      }
      setCustomJsonDraft(JSON.stringify(next, null, 2))
      return next
    })
    setCustomJsonError('')
    setDirty(true)
    setSaveError('')
  }, [])

  const applyAdvancedCustomJson = useCallback(() => {
    try {
      const parsed = customJsonDraft.trim() ? JSON.parse(customJsonDraft) : {}
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setCustomJsonError(t('content.custom_json_must_be_object'))
        return
      }
      setCustomFields(parsed)
      setCustomJsonDraft(JSON.stringify(parsed, null, 2))
      setCustomJsonError('')
      setDirty(true)
      setSaveError('')
    } catch (error) {
      setCustomJsonError(t('content.custom_json_invalid', { message: error.message }))
    }
  }, [customJsonDraft, t])

  const formatAdvancedCustomJson = useCallback(() => {
    try {
      const parsed = customJsonDraft.trim() ? JSON.parse(customJsonDraft) : {}
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setCustomJsonError(t('content.custom_json_must_be_object'))
        return
      }
      setCustomJsonDraft(JSON.stringify(parsed, null, 2))
      setCustomJsonError('')
    } catch (error) {
      setCustomJsonError(t('content.custom_json_invalid', { message: error.message }))
    }
  }, [customJsonDraft, t])

  const handleSave = useCallback(async ({ silent = false } = {}) => {
    if (htmlImportRef.current) {
      setSaveError(t('content.html_import_failed'))
      return null
    }
    const trimmedTitle = title.trim()
    const trimmedSlug = slug.trim()

    if (!trimmedTitle) {
      if (!silent) {
        setSaveError(t('validation.required_named', { field: t('common.title') }))
      }
      return null
    }

    if (!trimmedSlug) {
      setSlugError(t('validation.required_named', { field: t('common.slug') }))
      if (!silent) {
        setSaveError(t('validation.required_named', { field: t('common.slug') }))
      }
      return null
    }

    setSlugError('')
    if (!silent) {
      setSaveError('')
    }

    let lexicalStateString = latestEditorState || INITIAL_EDITOR_STATE

    if (renderMode === 'html') {
      try {
        const { lexicalJSON, normalizedHtml } = await convertHtmlToLexicalContent(html)
        lexicalStateString = lexicalJSON
        setLatestEditorState(lexicalJSON)
        if (normalizedHtml !== html) {
          setHtml(normalizedHtml)
        }
      } catch (conversionError) {
        console.error('HTML to Lexical conversion failed', conversionError)
        if (!silent) {
          setSaveError(t('content.html_convert_failed'))
        }
        return null
      }
    }

    let parsedLexical
    try {
      parsedLexical = JSON.parse(lexicalStateString || INITIAL_EDITOR_STATE)
    } catch (error) {
      console.error('Editor state parse failed, using fallback.', error)
      parsedLexical = JSON.parse(INITIAL_EDITOR_STATE)
    }

    const shouldSendPublishAt = status === 'scheduled' || status === 'published'
    const payload = {
      title: trimmedTitle,
      slug: trimmedSlug,
      status,
      summary,
      publishAt: publishAt && shouldSendPublishAt ? new Date(publishAt).toISOString() : undefined,
      lexical: parsedLexical,
      html,
      categories,
      tags,
      featuredMediaId: featuredMediaId || null,
      customFields,
      markdownExcluded,
    }

    try {
      if (isNew) {
        return await createMut.mutateAsync(payload)
      }
      return await updateMut.mutateAsync({ id, payload })
    } catch (err) {
      const message = err?.response?.data?.message
      if (typeof message === 'string' && message.toLowerCase().includes('slug')) {
        setSlugError(t('validation.slug_taken'))
      }
      if (!silent) {
        setSaveError(describeError(err, 'content.save_failed'))
      }
      console.error('Save failed', err)
      throw err
    }
  }, [title, slug, status, summary, publishAt, latestEditorState, html, categories, tags, featuredMediaId, customFields, markdownExcluded, isNew, createMut, updateMut, id, renderMode, t, describeError])

  const onLexicalChange = useCallback((editorState, editor) => {
    editorState.read(() => {
      const root = $getRoot()
      const htmlString = $generateHtmlFromNodes(editor, null)
      setHtml(htmlString)
      setLatestEditorState(JSON.stringify(editorState.toJSON()))
      if (skipNextOnChangeRef.current) {
        skipNextOnChangeRef.current = false
        return
      }
      setDirty(true)
      setSaveError('')
    })
  }, [skipNextOnChangeRef])

  const handleSelectVersion = (version) => {
    if (!version) return
    setSelectedVersionId(String(version._id))
    setSaveError('')
    setVersionActionError('')
  }

  const handleToggleVersionSelection = useCallback((version, nextChecked) => {
    if (!version) return
    const versionId = String(version._id)
    setSelectedVersionIds((prev) => {
      if (nextChecked) {
        if (prev.includes(versionId)) {
          return prev
        }
        return [...prev, versionId]
      }
      return prev.filter((item) => item !== versionId)
    })
    setVersionActionError('')
  }, [])

  const handleDeleteSelectedVersions = useCallback(async () => {
    if (!selectedVersionIds.length || isDeletingVersions) return

    // Check if any selected versions are published
    const publishedVersions = selectedVersionIds
      .map((id) => versionsData?.find((item) => String(item._id) === id))
      .filter((version) => version?.status === 'published')

    const hasPublished = publishedVersions.length > 0

    const confirmMessage = hasPublished
      ? t('content.versions_delete_confirm_published', { count: publishedVersions.length })
      : t('content.versions_delete_confirm')

    const confirmation = window.confirm(confirmMessage)
    if (!confirmation) return

    const idsToDelete = selectedVersionIds

    if (idsToDelete.includes(selectedVersionId)) {
      setSelectedVersionId(null)
    }
    setVersionActionError('')
    try {
      await deleteVersionsMut.mutateAsync({ versionIds: idsToDelete })
    } catch (error) {
      console.error('Version delete failed', error)
      setVersionActionError(describeError(error, 'content.versions_delete_failed'))
    }
  }, [selectedVersionIds, isDeletingVersions, selectedVersionId, setSelectedVersionId, deleteVersionsMut, versionsData, t, describeError])

  const handleApplyVersion = async () => {
    if (!previewVersion || isSaving || versionQuery.isFetching || versionQuery.isError) return
    try {
      const applied = await applyContentVersion({
        version: previewVersion,
        isCurrent: isSelectionCurrent,
        save: !isNew && dirty ? async () => {
          skipNextContentSyncRef.current = contentScope
          return handleSave({ silent: true })
        } : null,
        apply: (version) => {
          skipNextContentSyncRef.current = contentScope
          setSaveError('')
          applyContentPayload(version, { markDirty: true })
          setSelectedVersionId(String(version._id))
        },
      })
      if (!applied && skipNextContentSyncRef.current === contentScope) {
        skipNextContentSyncRef.current = null
      }
    } catch (error) {
      if (skipNextContentSyncRef.current === contentScope) {
        skipNextContentSyncRef.current = null
      }
      if (isSelectionCurrent()) {
        setSaveError(t('content.version_apply_save_failed'))
        console.error('Auto-save before switching version failed', error)
      }
    }
  }

  const handleDeleteEntireContent = useCallback(async () => {
    if (isNew) return

    const confirmMessage = t('content.delete_confirm', { count: versionTotal })

    const confirmation = window.confirm(confirmMessage)
    if (!confirmation) return

    try {
      await deleteContentMut.mutateAsync()
    } catch (error) {
      console.error('Content delete failed', error)
    }
  }, [isNew, deleteContentMut, versionTotal, t])

  function computeSlug(base) {
    const map = {
      ç: 'c', Ç: 'c', ğ: 'g', Ğ: 'g', ı: 'i', I: 'i', İ: 'i', ö: 'o', Ö: 'o', ş: 's', Ş: 's', ü: 'u', Ü: 'u', â: 'a', Â: 'a'
    }
    return base
      .split('')
      .map((char) => map[char] ?? char)
      .join('')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
  }

  const handleCategoryAdd = useCallback((category) => {
    if (!category || !category._id) return
    setCategories((prev) => {
      if (prev.includes(category._id)) {
        return prev
      }
      return [...prev, category._id]
    })
    setSelectedCategoryRecords((prev) => {
      if (prev.some((item) => String(item._id) === String(category._id))) {
        return prev
      }
      return [...prev, category]
    })
    setDirty(true)
    setSaveError('')
  }, [])

  const handleCategoryRemove = useCallback((id) => {
    setCategories((prev) => prev.filter((item) => item !== id))
    setSelectedCategoryRecords((prev) => prev.filter((item) => String(item._id) !== String(id)))
    setDirty(true)
    setSaveError('')
  }, [])

  const handleTagAdd = useCallback((tag) => {
    if (!tag || !tag._id) return
    setTags((prev) => {
      if (prev.includes(tag._id)) {
        return prev
      }
      return [...prev, tag._id]
    })
    setSelectedTagRecords((prev) => {
      if (prev.some((item) => String(item._id) === String(tag._id))) {
        return prev
      }
      return [...prev, tag]
    })
    setDirty(true)
    setSaveError('')
  }, [])

  const handleTagRemove = useCallback((id) => {
    setTags((prev) => prev.filter((item) => item !== id))
    setSelectedTagRecords((prev) => prev.filter((item) => String(item._id) !== String(id)))
    setDirty(true)
    setSaveError('')
  }, [])

  const openMediaPicker = useCallback((options) => {
    setMediaPickerState({
      open: true,
      mode: options?.mode || 'image',
      onSelect: options?.onSelect || null,
      multiple: Boolean(options?.multiple),
    })
  }, [])

  const closeMediaPicker = useCallback(() => {
    setMediaPickerState((prev) => ({ ...prev, open: false, onSelect: null, multiple: false }))
  }, [])

  const handleFeaturedMediaSelect = (media) => {
    setFeaturedMedia(media)
    setFeaturedMediaId(media?._id || null)
    closeMediaPicker()
    setDirty(true)
    setSaveError('')
  }

  const handleFeaturedMediaRemove = () => {
    setFeaturedMedia(null)
    setFeaturedMediaId(null)
    setDirty(true)
    setSaveError('')
  }

  const handleSwitchToEditor = useCallback(() => {
    if (renderMode === 'json') return
    pendingHtmlSyncRef.current = html
    setRenderMode('json')
    setDirty(true)
    setSaveError('')
  }, [renderMode, html])

  const handleSwitchToHtml = useCallback(() => {
    if (!canUseHtmlMode) return
    if (renderMode === 'html') return
    setInitialEditorState(latestEditorState)
    setRenderMode('html')
    setDirty(true)
    setSaveError('')
  }, [renderMode, latestEditorState, canUseHtmlMode])

  const openEmbedDialog = useCallback(() => {
    setEmbedDialog({ open: true, value: '', error: '' })
  }, [])

  const closeEmbedDialog = useCallback(() => {
    setEmbedDialog({ open: false, value: '', error: '' })
  }, [])

  const openFormDialog = useCallback(() => {
    setFormDialog({
      open: true,
      selectedFormId: availableForms[0]?._id || availableForms[0]?.id || '',
      error: '',
    })
  }, [availableForms])

  const closeFormDialog = useCallback(() => {
    setFormDialog({ open: false, selectedFormId: '', error: '' })
  }, [])

  const applyEmbedDialog = useCallback(() => {
    const payload = buildEmbedPayloadFromInput(embedDialog.value)
    if (!payload) {
      setEmbedDialog((prev) => ({ ...prev, error: t('content.embed_invalid') }))
      return
    }

    const editorInstance = editorRef.current
    if (!editorInstance) {
      setEmbedDialog((prev) => ({ ...prev, error: t('content.editor_not_ready') }))
      return
    }

    editorInstance.dispatchCommand(INSERT_EMBED_COMMAND, payload)
    setEmbedDialog({ open: false, value: '', error: '' })
    setDirty(true)
    setSaveError('')
  }, [embedDialog.value, t])

  const applyFormDialog = useCallback(() => {
    const selectedForm = availableForms.find((form) => String(form._id || form.id) === String(formDialog.selectedFormId))
    if (!selectedForm) {
      setFormDialog((prev) => ({ ...prev, error: t('content.form_select_required') }))
      return
    }

    const editorInstance = editorRef.current
    if (!editorInstance) {
      setFormDialog((prev) => ({ ...prev, error: t('content.editor_not_ready') }))
      return
    }

    editorInstance.dispatchCommand(INSERT_FORM_COMMAND, {
      formId: selectedForm._id || selectedForm.id,
      slug: selectedForm.slug || '',
      title: resolveI18nText(selectedForm.title, ['tr', 'en']) || selectedForm.slug || '',
    })
    setFormDialog({ open: false, selectedFormId: '', error: '' })
    setDirty(true)
    setSaveError('')
  }, [availableForms, formDialog.selectedFormId, t])


  const currentFeaturedMediaId = featuredMediaId
  const featuredMediaThumbnail =
    featuredMedia?.variants?.find((variant) => variant.name === 'thumbnail')?.url || featuredMedia?.url
  const featuredMediaAlt =
    featuredMedia?.altText || featuredMedia?.originalName || featuredMedia?.fileName || t('content.featured_image_alt')
  const featuredMediaSizeKb = featuredMedia?.size ? Math.max(1, Math.round(featuredMedia.size / 1024)) : null

  const editorContainerRef = useCallback((element) => {
    setEditorAnchorElem(element)
  }, [])

  const closeFileLinkEditor = useCallback(() => {
    setFileLinkEditor({ open: false, url: '', name: '', download: false, linkKey: null, error: '' })
  }, [])

  const closeLinkEditor = useCallback(() => {
    setLinkEditor(createEmptyLinkEditorState())
  }, [])

  useEffect(() => {
    if (!linkEditor.open) return undefined

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') closeLinkEditor()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [closeLinkEditor, linkEditor.open])

  const applyFileLinkEditor = useCallback(() => {
    const { url, name, download, linkKey } = fileLinkEditor
    const trimmedUrl = (url || '').trim()
    const displayName = name && name.trim() ? name.trim() : trimmedUrl

    if (!trimmedUrl) {
      setFileLinkEditor((prev) => ({ ...prev, error: t('content.url_required') }))
      return
    }

    const editorInstance = editorRef.current
    if (!editorInstance) {
      setFileLinkEditor((prev) => ({ ...prev, error: t('content.editor_not_ready') }))
      return
    }

    editorInstance.update(() => {
      const relValue = download ? 'noopener noreferrer download' : 'noopener noreferrer'
      if (linkKey) {
        const node = $getNodeByKey(linkKey)
        if ($isLinkNode(node)) {
          node.setURL(trimmedUrl)
          if (node.setRel) node.setRel(relValue)
          if (node.setTarget) node.setTarget('_blank')
          $updateLinkNodeText(node, displayName || trimmedUrl)
        }
      } else {
        const link = $createLinkNode(trimmedUrl)
        if (link.setRel) link.setRel(relValue)
        if (link.setTarget) link.setTarget('_blank')
        link.append($createTextNode(displayName || trimmedUrl))

        const selection = $getSelection()
        if ($isRangeSelection(selection)) {
          selection.insertNodes([link])
        } else {
          const paragraph = $createParagraphNode()
          paragraph.append(link)
          $insertNodes([paragraph])
        }
      }
    })

    closeFileLinkEditor()
    setDirty(true)
    setSaveError('')
  }, [fileLinkEditor, closeFileLinkEditor, t])

  const applyLinkEditor = useCallback(() => {
    const { url, text, newTab, linkKey, lockText, type, selection: savedSelection } = linkEditor
    const trimmedUrl = (url || '').trim()
    const displayText = lockText ? (text || 'Görsel') : (text || '').trim() || trimmedUrl

    if (!trimmedUrl) {
      setLinkEditor((prev) => ({ ...prev, error: t('content.url_required') }))
      return
    }

    const relValue = 'noopener noreferrer'
    const targetValue = newTab ? '_blank' : '_self'

    editorRef.current?.update(() => {
      if (type === 'image' && linkKey) {
        const node = $getNodeByKey(linkKey)
        if (node && typeof node.setLink === 'function') {
          node.setLink({ url: trimmedUrl, target: targetValue })
        }
        return
      }

      if (linkKey) {
        const node = $getNodeByKey(linkKey)
        if ($isLinkNode(node)) {
          node.setURL(trimmedUrl)
          if (node.setRel) node.setRel(relValue)
          if (node.setTarget) node.setTarget(targetValue)
          $updateLinkNodeText(node, displayText)
        }
        return
      }

      const selection = $restoreSerializedRangeSelection(savedSelection) || $getSelection()
      const linkedSelection = $applyTextLinkToSelection(selection, {
        url: trimmedUrl,
        text: displayText,
        target: targetValue,
        rel: relValue,
      })
      if (linkedSelection) return

      const link = $createLinkNode(trimmedUrl)
      if (link.setRel) link.setRel(relValue)
      if (link.setTarget) link.setTarget(targetValue)
      link.append($createTextNode(displayText))

      if ($isRangeSelection(selection)) selection.insertNodes([link])
      else {
        const paragraph = $createParagraphNode()
        paragraph.append(link)
        $insertNodes([paragraph])
      }
    })

    closeLinkEditor()
    setDirty(true)
    setSaveError('')
  }, [closeLinkEditor, linkEditor, t])

  useEffect(() => {
    setFloatingSavePosition(null)
    savePanelDragRef.current = null
    document.body.style.userSelect = ''
  }, [sidebarOpen])

  useEffect(() => {
    if (sidebarOpen) return undefined

    const keepFloatingPanelInViewport = () => {
      const panel = floatingSavePanelRef.current
      if (!panel) return
      const rect = panel.getBoundingClientRect()
      setFloatingSavePosition((current) => (
        current
          ? clampFloatingPanelPosition(current, { width: rect.width, height: rect.height })
          : current
      ))
    }

    window.addEventListener('resize', keepFloatingPanelInViewport)
    return () => window.removeEventListener('resize', keepFloatingPanelInViewport)
  }, [sidebarOpen])

  useEffect(() => () => {
    document.body.style.userSelect = ''
  }, [])

  const handleSavePanelPointerDown = useCallback((event) => {
    if (event.button !== 0) return
    const panel = floatingSavePanelRef.current
    if (!panel) return

    event.preventDefault()
    const rect = panel.getBoundingClientRect()
    savePanelDragRef.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    }
    setFloatingSavePosition({ x: rect.left, y: rect.top })
    event.currentTarget.setPointerCapture?.(event.pointerId)
    document.body.style.userSelect = 'none'
  }, [])

  const handleSavePanelPointerMove = useCallback((event) => {
    const drag = savePanelDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return

    event.preventDefault()
    setFloatingSavePosition(clampFloatingPanelPosition({
      x: event.clientX - drag.offsetX,
      y: event.clientY - drag.offsetY,
    }, drag))
  }, [])

  const handleSavePanelPointerUp = useCallback((event) => {
    const drag = savePanelDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return

    savePanelDragRef.current = null
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    document.body.style.userSelect = ''
  }, [])

  const handleSavePanelKeyDown = useCallback((event) => {
    if (event.key === 'Home' || event.key === 'Escape') {
      event.preventDefault()
      setFloatingSavePosition(null)
      return
    }

    const direction = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }[event.key]
    if (!direction) return

    const panel = floatingSavePanelRef.current
    if (!panel) return
    event.preventDefault()
    const rect = panel.getBoundingClientRect()
    const step = event.shiftKey ? 40 : 12
    setFloatingSavePosition(clampFloatingPanelPosition({
      x: rect.left + direction[0] * step,
      y: rect.top + direction[1] * step,
    }, { width: rect.width, height: rect.height }))
  }, [])

  return (
    <>
      <div className={clsx(
        'content-editor-workspace grid min-w-0 grid-cols-1 gap-6 lg:h-full lg:min-h-0 lg:overflow-hidden',
        sidebarOpen && 'lg:grid-cols-[minmax(0,1fr)_300px]'
      )}>
        <div className="min-w-0 space-y-6 lg:min-h-0 lg:overflow-y-auto lg:pr-4">
          <section className={`${cardClass} space-y-5 p-4 sm:p-6`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-gray-900">{t('content.basics_title')}</h2>
                <p className="text-sm text-gray-500">{t('content.basics_subtitle')}</p>
              </div>
              {!isNew && (
                <span className="inline-flex items-center rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-600">
                  V{contentData?.version ?? 1}
                </span>
              )}
            </div>

            <div className="space-y-5">
              <div>
                <label className="block text-sm font-semibold text-gray-700">{t('common.title')}</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value)
                    setDirty(true)
                    setSaveError('')
                    // For new content, slug will auto-update on title change
                    // For existing content, slug doesn't auto-update
                  }}
                  className={inputClass}
                  placeholder={t('common.title')}
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700">{t('common.slug')}</label>
                <div className="relative">
                  <input
                    type="text"
                    value={slug}
                    onChange={(e) => {
                      const newSlug = e.target.value
                      setSlug(newSlug)
                      setDirty(true)
                      setSlugError('')
                      setSaveError('')

                      if (!newSlug.trim()) {
                        setIsSlugAutoGenerated(true)
                      } else {
                        setIsSlugAutoGenerated(false)
                      }
                    }}
                    disabled={slugValidationPending}
                    maxLength={240}
                    className={clsx(
                      inputClass,
                      slugValidationPending && 'opacity-60 cursor-wait bg-gray-100',
                      slugError && 'border-red-300 focus:border-red-400 focus:ring-red-300',
                      !slugError && slug.length > 70 && 'border-amber-300 focus:border-amber-400 focus:ring-amber-300'
                    )}
                    placeholder={isNew ? t('content.slug_auto_placeholder') : t('content.slug_placeholder')}
                  />
                  {isNew && (
                    <div className="absolute right-3 top-3 text-amber-600">
                      <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M18 5v8a2 2 0 01-2 2h-5l-5 4v-4H4a2 2 0 01-2-2V5a2 2 0 012-2h12a2 2 0 012 2z" clipRule="evenodd" />
                      </svg>
                    </div>
                  )}
                </div>
                {slugValidationPending && <p className="mt-1 text-xs text-amber-600">{t('content.slug_checking')}</p>}
                {slugError && <p className="mt-1 text-xs text-red-600">{slugError}</p>}
                {!slugError && slug.length > 70 && (
                  <p className="mt-1 text-xs text-amber-600">
                    {t('content.slug_length_warning', { length: slug.length, max: 240 })}
                  </p>
                )}
                {isNew && <p className="mt-1 text-xs text-gray-500">{t('content.slug_auto_hint')}</p>}
                {!isNew && !slug && <p className="mt-1 text-xs text-gray-500">{t('content.slug_regenerate_hint')}</p>}
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700">{t('content.summary')}</label>
                <textarea
                  rows={3}
                  value={summary}
                  onChange={(e) => {
                    setSummary(e.target.value)
                    setDirty(true)
                    setSaveError('')
                  }}
                  className={textareaClass}
                  placeholder={t('content.summary_placeholder')}
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700">{t('content.categories')}</label>
                <CategoryMultiSelect
                  selectedCategories={selectedCategoryRecords}
                  onAdd={handleCategoryAdd}
                  onRemove={handleCategoryRemove}
                />
              </div>

            </div>
          </section>

          <section className={`${cardClass} content-editor-panel flex min-h-[60dvh] flex-col space-y-4 p-4 sm:p-6 lg:h-full lg:min-h-0`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <div>
                  <h2 className="text-base font-semibold text-gray-900">{t('content.body_title')}</h2>
                </div>
                {canUseHtmlMode && (
                  <div className="flex items-center gap-2 px-2 py-1 rounded-lg bg-gray-100 border border-gray-200">
                    <span className="text-xs font-medium text-gray-600">{t('content.source_label')}</span>
                    <button
                      onClick={handleSwitchToEditor}
                      className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors ${renderMode === 'json'
                        ? 'bg-blue-100 text-blue-700'
                        : 'bg-gray-200 text-gray-600 hover:bg-gray-300'
                        }`}
                      title={renderMode === 'json' ? t('content.source_block_current') : t('content.source_block_switch')}
                    >
                      {t('content.source_block_label')}
                    </button>
                    <button
                      onClick={handleSwitchToHtml}
                      className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors ${renderMode === 'html'
                        ? 'bg-amber-100 text-amber-700'
                        : 'bg-gray-200 text-gray-600 hover:bg-gray-300'
                        }`}
                      title={renderMode === 'html' ? t('content.source_html_current') : t('content.source_html_switch')}
                    >
                      HTML
                    </button>
                  </div>
                )}
              </div>
              <button
                onClick={() => setSidebarOpen(!sidebarOpen)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md p-2 text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-900"
                title={sidebarOpen ? t('content.sidebar_close') : t('content.sidebar_open')}
              >
                {sidebarOpen ? (
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 5l7 7m0 0l-7 7m7-7H6" />
                  </svg>
                ) : (
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 0l-7 7 7 7" />
                  </svg>
                )}
              </button>
            </div>
            <div className="content-editor-frame flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-gray-200 bg-white">
              {renderMode === 'json' || !canUseHtmlMode ? (
                <LexicalComposer initialConfig={initialConfig}>
                  <Toolbar
                    openMediaPicker={openMediaPicker}
                    isTableSelectorOpen={isTableSelectorOpen}
                    setIsTableSelectorOpen={setIsTableSelectorOpen}
                    includeTableHeaders={includeTableHeaders}
                    setIncludeTableHeaders={setIncludeTableHeaders}
                    fileLinkEditor={fileLinkEditor}
                    setFileLinkEditor={setFileLinkEditor}
                    setLinkEditor={setLinkEditor}
                    onRequestEmbed={openEmbedDialog}
                    onRequestForm={openFormDialog}
                    findReplaceOpen={isFindReplaceOpen}
                    onToggleFindReplace={() => setIsFindReplaceOpen((open) => !open)}
                    documentOutlineOpen={isDocumentOutlineOpen}
                    onToggleDocumentOutline={() => setIsDocumentOutlineOpen((open) => !open)}
                  />
                  <FindReplacePlugin open={isFindReplaceOpen} onOpenChange={setIsFindReplaceOpen} />
                  <ImagePlugin />
                  <ImageHandlersPlugin openMediaPicker={openMediaPicker} />
                  <VideoPlugin />
                  <EmbedPlugin />
                  <GalleryPlugin />
                  <FormPlugin />
                  <div className="content-editor-workbench flex min-h-0 flex-1">
                    {isDocumentOutlineOpen && (
                      <DocumentOutlinePlugin onClose={() => setIsDocumentOutlineOpen(false)} />
                    )}
                    <div className="content-editor-viewport relative flex min-h-0 flex-1 flex-col overflow-auto overscroll-contain" ref={editorContainerRef}>
                      <RichTextPlugin
                        contentEditable={<ContentEditable className="content-editor-input prose prose-sm prose-headings:my-1 prose-p:my-2 min-h-full min-w-full max-w-none flex-none px-4 py-3 outline-none sm:pl-10" />}
                        placeholder={<Placeholder />}
                        ErrorBoundary={LexicalErrorBoundary}
                      />
                      <EditorHistoryPlugin />
                      <ListPlugin />
                      <ListMaxIndentLevelPlugin maxDepth={4} />
                      <LinkPlugin />
                      <AutoLinkPlugin matchers={urlMatchers} />
                      <CodeHighlightingPlugin />
                      <EditorRefPlugin onReady={(editor) => {
                        editorRef.current = editor
                        syncPendingHtmlToEditor()
                      }} />
                      <EditorStateHydrator stateJSON={initialEditorState} skipNextOnChangeRef={skipNextOnChangeRef} />
                      <OnChangePlugin onChange={onLexicalChange} />
                      <TablePastePlugin />
                      <TableCellFocusPlugin />
                      {editorAnchorElem && <DraggableBlockPlugin anchorElem={editorAnchorElem} />}
                      {editorAnchorElem && <TableActionMenuPlugin anchorElem={editorAnchorElem} />}
                      {editorAnchorElem && <TableHoverActionsPlugin anchorElem={editorAnchorElem} />}
                      {editorAnchorElem && <TableCellResizerPlugin anchorElem={editorAnchorElem} />}
                      {editorAnchorElem && <TableSelectionPlugin anchorElem={editorAnchorElem} />}
                      <FloatingTextFormatToolbarPlugin
                        disabled={linkEditor.open}
                        onOpenLinkModal={(payload) => setLinkEditor(payload)}
                      />
                    </div>
                  </div>
                  <DocumentStatsPlugin />
                </LexicalComposer>
              ) : (
                <textarea
                  value={html}
                  onChange={(e) => {
                    setHtml(e.target.value)
                    setDirty(true)
                    setSaveError('')
                  }}
                  className="flex-1 px-4 py-3 outline-none font-mono text-sm resize-none border-none focus:ring-0"
                  placeholder={t('content.html_placeholder')}
                />
              )}
            </div>
          </section>

          <MarkdownPanel
            className={cardClass}
            tenantId={activeTenantId}
            contentId={isNew ? null : id}
            revision={contentData?.updatedAt}
            excluded={markdownExcluded}
            onExcludedChange={(value) => {
              setMarkdownExcluded(value)
              setDirty(true)
            }}
            canManageSettings={hasPermission(PERMISSIONS.TENANTS_MANAGE)}
          />

          {availableExtensionPanels.map((panel) => (
            <div key={panel.id}>
              {cloneElement(panel.element, {
                contentId: isNew ? null : id,
                isNew,
                content: {
                  title,
                  summary,
                  html,
                  status,
                  categories,
                  tags,
                  customFields,
                },
                savedContent: contentData || null,
              })}
            </div>
          ))}

          {hasLockedExtensionPanel && (
            <section className={`${cardClass} border-amber-200 bg-amber-50 p-5`}>
              <h3 className="text-sm font-semibold text-amber-900">{t('content.similar_title')}</h3>
              <p className="mt-1 text-sm text-amber-800">
                {t('content.similar_locked')}
              </p>
            </section>
          )}

          <CustomFieldsPanel
            cardClass={cardClass}
            definitions={customFieldDefinitions}
            definitionsLoading={customFieldDefinitionsQuery.isLoading}
            customFields={customFields}
            onFieldChange={updateCustomFieldValue}
            customJsonDraft={customJsonDraft}
            onCustomJsonDraftChange={setCustomJsonDraft}
            customJsonError={customJsonError}
            onApplyCustomJson={applyAdvancedCustomJson}
            onFormatCustomJson={formatAdvancedCustomJson}
          />

        </div>

        {sidebarOpen && (
          <>
          <button
            type="button"
            aria-label={t('content.sidebar_close')}
            onClick={() => setSidebarOpen(false)}
            className="fixed inset-0 z-[60] bg-gray-950/40 lg:hidden"
          />
          <aside className="fixed inset-x-0 bottom-0 z-[61] max-h-[85dvh] min-w-0 space-y-6 overflow-y-auto rounded-t-2xl bg-gray-50 p-4 shadow-2xl lg:static lg:z-auto lg:h-full lg:min-h-0 lg:max-h-none lg:min-w-[300px] lg:rounded-none lg:bg-transparent lg:p-0 lg:pr-4 lg:shadow-none">
            <div className="sticky top-0 z-10 -mx-4 -mt-4 flex items-center justify-between border-b border-gray-200 bg-white px-4 py-3 lg:hidden">
              <h2 className="text-sm font-semibold text-gray-900">{t('content.publish_title')}</h2>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-gray-600 hover:bg-gray-100"
                aria-label={t('content.sidebar_close')}
              >
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <section className={`${cardClass} space-y-4 p-5`}>
              <h3 className="text-sm font-semibold text-gray-900">{t('content.publish_title')}</h3>
              <div>
                <label className="block text-sm font-semibold text-gray-700">{t('common.status')}</label>
                <select
                  value={status}
                  onChange={(e) => {
                    const nextStatus = e.target.value
                    if (nextStatus === 'scheduled' && !allowScheduling && status !== 'scheduled') {
                      setSaveError(t('content.scheduling_disabled'))
                      return
                    }
                    setStatus(nextStatus)
                    setPublishAt((prev) => {
                      if (nextStatus === 'scheduled') {
                        return prev || formatDateTimeLocal()
                      }
                      if (nextStatus === 'published') {
                        return prev || formatDateTimeLocal()
                      }
                      return prev
                    })
                    setDirty(true)
                    setSaveError('')
                  }}
                  className={inputClass}
                >
                  {statusOptions.map((option) => (
                    <option
                      key={option.value}
                      value={option.value}
                      disabled={option.value === 'scheduled' && !allowScheduling && status !== 'scheduled'}
                    >
                      {option.label}
                    </option>
                  ))}
                </select>
                {!allowScheduling && status !== 'scheduled' && (
                  <p className="mt-1 text-xs text-gray-500">{t('content.scheduling_disabled')}</p>
                )}
                {!allowScheduling && status === 'scheduled' && (
                  <p className="mt-1 text-xs text-amber-600">
                    {t('content.scheduling_disabled_existing')}
                  </p>
                )}
              </div>
              {(status === 'scheduled' || status === 'published') && (
                <div>
                  <label className="block text-sm font-semibold text-gray-700">
                    {status === 'scheduled' ? t('content.scheduled_publish_date') : t('content.publish_date')}
                  </label>
                  <input
                    type="datetime-local"
                    value={publishAt}
                    onChange={(e) => {
                      setPublishAt(e.target.value)
                      setDirty(true)
                      setSaveError('')
                    }}
                    className={inputClass}
                  />
                  {status === 'published' && (
                    <p className="mt-1 text-xs text-gray-500">{t('content.publish_date_hint')}</p>
                  )}
                </div>
              )}
            </section>
            {!isNew && (
              <section className={`${cardClass} space-y-4 p-5`}>
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-gray-900">{t('content.galleries_title')}</h3>
                    <p className="text-xs text-gray-600">{t('content.galleries_subtitle')}</p>
                  </div>
                  <a
                    href="/galeriler"
                    className="text-xs font-medium text-blue-600 hover:text-blue-500"
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('content.galleries_manage')}
                  </a>
                </div>

                <input
                  type="search"
                  placeholder={t('content.gallery_search_placeholder')}
                  value={gallerySearch}
                  onChange={(e) => setGallerySearch(e.target.value)}
                  className="block w-full rounded-md border border-gray-300 px-3 py-1.5 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                />

                {galleriesListQuery.isLoading ? (
                  <p className="text-sm text-gray-500">{t('content.galleries_loading')}</p>
                ) : availableGalleries.length === 0 ? (
                  <p className="text-sm text-gray-500">{t('content.galleries_empty')}</p>
                ) : (
                  <div className="space-y-2">
                    {availableGalleries.map((gallery) => {
                      const id = String(gallery.id || gallery._id)
                      const checked = selectedGalleryIds.includes(id)
                      return (
                        <label
                          key={id}
                          className={clsx(
                            'flex cursor-pointer items-center justify-between rounded-md border px-3 py-2 text-sm shadow-sm',
                            checked ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 hover:border-blue-300'
                          )}
                        >
                          <div className="flex flex-col">
                            <span className="font-medium">{gallery.title}</span>
                            <span className="text-xs text-gray-500">
                              {t('content.gallery_meta', {
                                count: gallery.items?.length || 0,
                                status: gallery.status === 'published' ? t('status.published') : t('status.draft'),
                              })}
                            </span>
                          </div>
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                            checked={checked}
                            onChange={(e) => handleGalleryToggle(id, e.target.checked)}
                          />
                        </label>
                      )
                    })}
                  </div>
                )}

                {galleryError && <p className="text-xs text-red-600">{galleryError}</p>}

                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    onClick={handleGallerySave}
                    disabled={isNew || !galleriesDirty || setGalleriesMut.isLoading}
                    className="inline-flex items-center rounded-md bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-60"
                  >
                    {setGalleriesMut.isLoading ? t('common.saving') : t('content.galleries_save')}
                  </button>
                </div>

                {attachedGalleries.length > 0 && (
                  <div className="space-y-2 border-t border-gray-200 pt-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t('content.galleries_attached')}</p>
                    <ul className="space-y-1 text-xs text-gray-600">
                      {attachedGalleries.map((gallery) => (
                        <li key={gallery.id || gallery._id} className="truncate">
                          • {gallery.title}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}
            {isNew && (
            <section className={`${cardClass} space-y-3 p-5`}>
                <h3 className="text-sm font-semibold text-gray-900">{t('content.galleries_title')}</h3>
                <p className="text-sm text-gray-600">
                  {t('content.galleries_new_hint')}
                </p>
              </section>
            )}
            <section className={`${cardClass} space-y-3 p-5`}>
              <h3 className="text-sm font-semibold text-gray-900">{t('content.featured_image')}</h3>
              {featuredMedia ? (
                <div className="flex items-start gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
                  <div className="h-24 w-24 flex-none overflow-hidden rounded-md bg-gray-100">
                    {featuredMediaThumbnail ? (
                      <img
                        src={featuredMediaThumbnail}
                        alt={featuredMediaAlt}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-gray-300">
                        <PhotoIcon className="h-8 w-8" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div>
                      <p className="truncate text-sm font-medium text-gray-900">
                        {featuredMedia.originalName || featuredMedia.fileName || t('content.featured_image_alt')}
                      </p>
                      <p className="text-xs text-gray-500">
                        {[featuredMedia.mimeType || t('content.image_generic'), featuredMediaSizeKb ? `${featuredMediaSizeKb} KB` : null]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => openMediaPicker({ mode: 'image', onSelect: handleFeaturedMediaSelect })}
                        className="inline-flex items-center rounded-md border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-100"
                      >
                        {t('content.replace')}
                      </button>
                      <button
                        type="button"
                        onClick={handleFeaturedMediaRemove}
                        className="inline-flex items-center rounded-md border border-transparent px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                      >
                        {t('common.remove')}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => openMediaPicker({ mode: 'image', onSelect: handleFeaturedMediaSelect })}
                  className="flex w-full flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-gray-300 bg-gray-50 px-6 py-8 text-sm text-gray-600 hover:border-blue-400 hover:text-blue-600"
                >
                  <PhotoIcon className="h-8 w-8" />
                  <span>{t('content.featured_image_empty')}</span>
                </button>
              )}
            </section>

            <section className={`${cardClass} space-y-3 p-5`}>
              <h3 className="text-sm font-semibold text-gray-900">{t('content.tags')}</h3>
              <TagSelector selectedTags={selectedTagRecords} onAdd={handleTagAdd} onRemove={handleTagRemove} />
            </section>

            <section className={`${cardClass} space-y-3 p-5`}>
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-gray-900">{t('content.versions')}</h3>
                {!isNew && (
                  <div className="flex items-center gap-2">
                    {selectedVersionIds.length > 0 && (
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-600">
                        {selectedVersionIds.length}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleDeleteSelectedVersions}
                      disabled={!selectedVersionIds.length || isDeletingVersions || isSaving}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-rose-200 bg-rose-50 text-rose-600 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-40"
                      title={t('content.versions_delete_selected')}
                    >
                      <TrashIcon className="h-4 w-4" aria-hidden="true" />
                      <span className="sr-only">{t('content.versions_delete_selected')}</span>
                    </button>
                    <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600">
                      {t('content.record_count', { count: versionTotal })}
                    </span>
                  </div>
                )}
              </div>
              {isNew && <div className="text-xs text-gray-500">{t('content.versions_new_hint')}</div>}
              {!isNew && versionActionError && (
                <div className="text-xs text-red-500">{versionActionError}</div>
              )}
              {!isNew && versionsQuery.isLoading && (
                <div className="text-xs text-gray-500" role="status">{t('common.loading')}</div>
              )}
              {!isNew && versionsQuery.isError && (
                <div className="text-xs text-red-600" role="alert">
                  {t('content.versions_load_failed')}
                  <button type="button" className="ml-2 underline" onClick={() => versionsQuery.refetch()}>{t('common.refresh')}</button>
                </div>
              )}
              {!isNew && !versionsQuery.isLoading && !versionsQuery.isError && versionsData.length === 0 && (
                <div className="text-xs text-gray-500">{t('content.versions_empty')}</div>
              )}
              {!isNew && hasPublishedVersion && (
                <div className="text-[11px] text-amber-600">{t('content.versions_published_warning')}</div>
              )}
              <ul className="max-h-64 space-y-2 overflow-y-auto pr-1 text-xs">
                {versionsData?.map((v) => {
                  const versionKey = String(v._id)
                  const active = selectedVersionId === versionKey
                  const checked = selectedVersionIds.includes(versionKey)
                  const createdDisplay = formatDateTime(v.createdAt || v.publishedAt)
                  const isPublished = v.status === 'published'
                  return (
                    <li key={versionKey}>
                      <div
                        className={clsx(
                          'flex items-start gap-2 rounded border px-3 py-2 transition',
                          active
                            ? 'border-blue-300 bg-blue-50 text-blue-700'
                            : 'border-gray-200 bg-gray-50 text-gray-700 hover:border-blue-200 hover:bg-blue-50'
                        )}
                      >
                        <input
                          type="checkbox"
                          aria-label={t('content.version_select_aria', { version: v.version })}
                          className="mt-1 h-4 w-4 rounded border-gray-300 text-rose-600 focus:ring-rose-400"
                          checked={checked}
                          disabled={isSaving || isDeletingVersions}
                          onChange={(event) => handleToggleVersionSelection(v, event.target.checked)}
                          title={isPublished ? t('content.version_published_title') : undefined}
                        />
                        <button
                          type="button"
                          onClick={() => handleSelectVersion(v)}
                          disabled={isSaving || isDeletingVersions}
                          className="flex-1 cursor-pointer bg-transparent text-left focus:outline-none"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold">#{v.version}</span>
                            <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium">
                              {statusLabelKeys[v.status] ? t(statusLabelKeys[v.status]) : v.status}
                            </span>
                          </div>
                          <div className="mt-1 text-[11px]">{createdDisplay}</div>
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
              {!isNew && (
                <VersionHistoryPagination
                  pagination={versionsPayload?.pagination}
                  page={versionsPage}
                  onPageChange={setVersionsPage}
                  disabled={versionsQuery.isFetching || isDeletingVersions || isSaving}
                />
              )}
              {selectedVersionId && versionQuery.isFetching && (
                <p className="text-xs text-gray-500" role="status">{t('common.loading')}</p>
              )}
              {selectedVersionId && versionQuery.isError && (
                <div className="text-xs text-red-600" role="alert">
                  {t('content.version_load_failed')}
                  <button type="button" className="ml-2 underline" onClick={() => versionQuery.refetch()}>{t('common.refresh')}</button>
                </div>
              )}
              {previewVersion && (
                <div className="rounded border border-gray-200 bg-gray-50 p-3 text-xs text-gray-600">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-gray-900">{t('content.version_number', { version: previewVersion.version })}</p>
                      <p className="text-[11px] text-gray-500">
                        {formatDateTime(previewVersion.createdAt || previewVersion.publishedAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleApplyVersion}
                      disabled={isSaving || versionQuery.isFetching || versionQuery.isError}
                      className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-40"
                    >
                      {t('content.version_load')}
                    </button>
                  </div>
                  {previewVersion.summary && (
                    <p className="mt-2 text-gray-700">{previewVersion.summary}</p>
                  )}
                  {previewVersion.html && (
                    <div
                      className="prose prose-sm mt-3 max-h-48 overflow-y-auto rounded bg-white p-3 text-gray-700"
                      dangerouslySetInnerHTML={{ __html: previewVersion.html }}
                    />
                  )}
                </div>
              )}
              {(Boolean(deletedVersionsData.length) || deletedVersionsPage > 1) && (
                <div className="border-t border-gray-200 pt-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-700">{t('content.deleted_versions_title')}</h4>
                    <span className="text-[11px] text-gray-500">{t('content.record_count', { count: versionsPayload?.deletedPagination?.total ?? deletedVersionsData.length })}</span>
                  </div>
                  <ul className="mt-2 max-h-40 space-y-2 overflow-y-auto pr-1 text-xs">
                    {deletedVersionsData.map((item) => {
                      const deletedKey = String(item._id)
                      const deletedByText = item.deletedByDisplayName
                        || item.deletedBy?.name
                        || item.deletedBy?.email
                        || t('content.unknown_user')
                      return (
                        <li key={deletedKey} className="rounded border border-rose-100 bg-rose-50 px-3 py-2 text-rose-700">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold">#{item.version}</span>
                            <span className="text-[11px] text-rose-600">{formatDateTime(item.deletedAt)}</span>
                          </div>
                          {item.title && (
                            <div className="mt-1 text-[11px] text-rose-700">{item.title}</div>
                          )}
                          <div className="mt-1 text-[11px] text-rose-600">{t('content.deleted_by', { name: deletedByText })}</div>
                        </li>
                      )
                    })}
                  </ul>
                  <VersionHistoryPagination
                    pagination={versionsPayload?.deletedPagination}
                    page={deletedVersionsPage}
                    onPageChange={setDeletedVersionsPage}
                    disabled={versionsQuery.isFetching || isDeletingVersions || isSaving}
                  />
                </div>
              )}
            </section>

            {!isNew && (
              <section className={`${cardClass} space-y-3 p-5 border-2 border-rose-200`}>
                <h3 className="text-sm font-semibold text-rose-900">{t('content.danger_zone')}</h3>
                <p className="text-xs text-gray-600">
                  {t('content.danger_zone_description')}
                </p>
                <button
                  type="button"
                  onClick={handleDeleteEntireContent}
                  disabled={isDeletingContent}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md border-2 border-rose-600 bg-white px-4 py-2 text-sm font-semibold text-rose-600 shadow-sm transition hover:bg-rose-50 disabled:opacity-40"
                >
                  <TrashIcon className="h-4 w-4" aria-hidden="true" />
                  {isDeletingContent ? t('common.deleting') : t('content.delete_all')}
                </button>
              </section>
            )}

            <SavePanel
              cardClass={cardClass}
              dirty={dirty}
              isNew={isNew}
              isSaving={isSaving}
              lastUpdatedText={t('content.last_updated', { date: formatDateTime(contentData?.updatedAt) })}
              onSave={() => handleSave()}
              saveError={saveError}
              t={t}
            />
          </aside>
          </>
        )}

      </div>

      {!sidebarOpen && typeof document !== 'undefined' ? createPortal(
        <div className="content-save-panel-layer" aria-live="polite">
          <SavePanel
            cardClass={cardClass}
            dirty={dirty}
            floating
            isNew={isNew}
            isSaving={isSaving}
            lastUpdatedText={t('content.last_updated', { date: formatDateTime(contentData?.updatedAt) })}
            onSave={() => handleSave()}
            panelRef={floatingSavePanelRef}
            position={floatingSavePosition}
            saveError={saveError}
            t={t}
            onDragPointerDown={handleSavePanelPointerDown}
            onDragPointerMove={handleSavePanelPointerMove}
            onDragPointerUp={handleSavePanelPointerUp}
            onDragKeyDown={handleSavePanelKeyDown}
          />
        </div>,
        document.body,
      ) : null}

      <MediaPickerModal
        isOpen={mediaPickerState.open}
        mode={mediaPickerState.mode}
        multiple={mediaPickerState.multiple}
        onClose={closeMediaPicker}
        onSelect={(item) => {
          mediaPickerState.onSelect?.(item)
          closeMediaPicker()
        }}
      />
      {fileLinkEditor.open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-gray-900/40">
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl border border-gray-200">
            <h3 className="text-base font-semibold text-gray-900 mb-3">{t('content.file_link_title')}</h3>
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700">{t('content.display_name')}</label>
                <input
                  type="text"
                  value={fileLinkEditor.name}
                  onChange={(e) => setFileLinkEditor((prev) => ({ ...prev, name: e.target.value }))}
                  className={inputClass}
                  placeholder={t('content.file_name_placeholder')}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700">{t('content.url')}</label>
                <input
                  type="text"
                  value={fileLinkEditor.url}
                  onChange={(e) => setFileLinkEditor((prev) => ({ ...prev, url: e.target.value }))}
                  className={inputClass}
                  placeholder="https://..."
                />
              </div>
              <label className="inline-flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={fileLinkEditor.download}
                  onChange={(e) => setFileLinkEditor((prev) => ({ ...prev, download: e.target.checked }))}
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                {t('content.mark_as_download')}
              </label>
              {fileLinkEditor.error && <p className="text-xs text-red-500">{fileLinkEditor.error}</p>}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeFileLinkEditor}
                className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={applyFileLinkEditor}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white shadow hover:bg-blue-700"
              >
                {t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}
      {linkEditor.open && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-gray-900/40 p-4"
          onMouseDown={closeLinkEditor}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="content-link-dialog-title"
            className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-5 shadow-xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h3 id="content-link-dialog-title" className="mb-3 text-base font-semibold text-gray-900">
              {linkEditor.linkKey ? t('content.link_edit_title') : t('content.link_title')}
            </h3>
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700">{t('content.link_text')}</label>
                <input
                  type="text"
                  value={linkEditor.text}
                  onChange={(e) => setLinkEditor((prev) => ({ ...prev, text: e.target.value }))}
                  className={inputClass}
                  placeholder={t('content.link_text_placeholder')}
                  disabled={linkEditor.lockText}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700">{t('content.url')}</label>
                <input
                  type="text"
                  value={linkEditor.url}
                  onChange={(e) => setLinkEditor((prev) => ({ ...prev, url: e.target.value }))}
                  className={inputClass}
                  placeholder="https://..."
                  autoFocus
                />
              </div>
              <label className="inline-flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={linkEditor.newTab}
                  onChange={(e) => setLinkEditor((prev) => ({ ...prev, newTab: e.target.checked }))}
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                {t('content.open_new_tab')}
              </label>
              {linkEditor.error && <p className="text-xs text-red-500">{linkEditor.error}</p>}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              {linkEditor.linkKey ? (
                <button
                  type="button"
                  onClick={() => {
                    editorRef.current?.update(() => {
                      if (linkEditor.type === 'image' && linkEditor.linkKey) {
                        const node = $getNodeByKey(linkEditor.linkKey)
                        if (node && typeof node.setLink === 'function') {
                          node.setLink({ url: '', target: '_blank' })
                        }
                        return
                      }
                      if (linkEditor.linkKey) {
                        const node = $getNodeByKey(linkEditor.linkKey)
                        if ($isLinkNode(node)) {
                          node.getChildren().forEach((child) => node.insertBefore(child))
                          node.remove()
                        }
                      }
                    })
                    closeLinkEditor()
                    setDirty(true)
                    setSaveError('')
                  }}
                  className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-red-50 hover:border-red-200 hover:text-red-700"
                >
                  {t('content.link_remove')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={closeLinkEditor}
                className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={applyLinkEditor}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white shadow hover:bg-blue-700"
              >
                {t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}
      {embedDialog.open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-gray-900/40">
          <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl border border-gray-200">
            <h3 className="text-base font-semibold text-gray-900 mb-2">{t('content.embed_title')}</h3>
            <p className="mb-3 text-xs text-gray-500">
              {t('content.embed_description')}
            </p>
            <textarea
              value={embedDialog.value}
              onChange={(event) => setEmbedDialog((prev) => ({ ...prev, value: event.target.value, error: '' }))}
              className={`${textareaClass} h-36`}
              rows={5}
              placeholder={`https://open.spotify.com/episode/... veya <iframe src="https://..." width="640" height="480"></iframe>`}
            />
            {embedDialog.error && <p className="mt-2 text-xs text-red-500">{embedDialog.error}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeEmbedDialog}
                className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={applyEmbedDialog}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white shadow hover:bg-blue-700"
              >
                {t('content.embed_insert')}
              </button>
            </div>
          </div>
        </div>
      )}
      {formDialog.open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-gray-900/40">
          <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl border border-gray-200">
            <h3 className="text-base font-semibold text-gray-900 mb-2">{t('content.form_insert')}</h3>
            <p className="mb-3 text-xs text-gray-500">
              {t('content.form_insert_description')}
            </p>
            {formsListQuery.isLoading ? (
              <p className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-600">{t('content.forms_loading')}</p>
            ) : availableForms.length ? (
              <select
                value={formDialog.selectedFormId}
                onChange={(event) => setFormDialog((prev) => ({ ...prev, selectedFormId: event.target.value, error: '' }))}
                className={inputClass}
              >
                {availableForms.map((form) => {
                  const formId = form._id || form.id
                  return (
                    <option key={formId} value={formId}>
                      {resolveI18nText(form.title, ['tr', 'en']) || form.slug || formId}
                    </option>
                  )
                })}
              </select>
            ) : (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {t('content.forms_empty')}
              </p>
            )}
            {formDialog.error && <p className="mt-2 text-xs text-red-500">{formDialog.error}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeFormDialog}
                className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={applyFormDialog}
                disabled={!availableForms.length}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white shadow hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('content.form_insert')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function CodeHighlightingPlugin() {
  const [editor] = useLexicalComposerContext()
  useEffect(() => {
    return registerCodeHighlighting(editor)
  }, [editor])
  return null
}

function CategoryMultiSelect({ selectedCategories, onAdd, onRemove }) {
  const { t } = useTranslation()
  const containerRef = useRef(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [isOpen, setIsOpen] = useState(false)
  const debouncedSearch = useDebouncedValue(searchTerm, 250)

  const categoryQuery = useQuery(
    ['category-search', debouncedSearch],
    () =>
      listCategories({
        flat: true,
        search: debouncedSearch || undefined,
        limit: 20,
      }),
    {
      enabled: isOpen,
      keepPreviousData: true,
    }
  )

  const options = categoryQuery.data?.categories ?? []
  const selectedIds = useMemo(
    () => new Set((selectedCategories || []).map((item) => String(item._id))),
    [selectedCategories]
  )

  useEffect(() => {
    if (!isOpen) return
    const handleClick = (event) => {
      if (!containerRef.current?.contains(event.target)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [isOpen])

  return (
    <div className="space-y-3">
      <div className="relative" ref={containerRef}>
        <input
          type="search"
          value={searchTerm}
          onChange={(event) => {
            setSearchTerm(event.target.value)
            if (!isOpen) {
              setIsOpen(true)
            }
          }}
          onFocus={() => setIsOpen(true)}
          placeholder={t('content.category_search_placeholder')}
          className="block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
        />

        {isOpen && (
          <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-gray-200 bg-white shadow-lg">
            <div className="max-h-60 divide-y divide-gray-100 overflow-y-auto text-sm">
              {categoryQuery.isLoading ? (
                <div className="px-4 py-3 text-gray-500">{t('content.categories_loading')}</div>
              ) : options.length === 0 ? (
                <div className="px-4 py-3 text-gray-500">{t('common.no_results')}</div>
              ) : (
                options.map((category) => {
                  const id = String(category._id)
                  const isSelected = selectedIds.has(id)
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        if (isSelected) return
                        onAdd(category)
                        setSearchTerm('')
                      }}
                      disabled={isSelected}
                      className={clsx(
                        'flex w-full items-start gap-2 px-4 py-2 text-left transition',
                        isSelected
                          ? 'cursor-default bg-blue-50 text-blue-700'
                          : 'hover:bg-gray-100'
                      )}
                    >
                      <div className="flex-1">
                        <div className="font-medium text-gray-900">{category.name}</div>
                        <div className="text-xs text-gray-500">{category.slug}</div>
                      </div>
                      {isSelected && <span className="text-xs font-semibold text-blue-600">{t('content.selected')}</span>}
                    </button>
                  )
                })
              )}
            </div>
            {categoryQuery.isFetching && !categoryQuery.isLoading && (
              <div className="border-t border-gray-100 px-4 py-2 text-xs text-gray-500">
                {t('content.updating')}
              </div>
            )}
          </div>
        )}
      </div>

      {selectedCategories.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {selectedCategories.map((category) => {
            const id = String(category._id)
            return (
              <span
                key={id}
                className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-3 py-1 text-xs font-medium text-blue-700"
              >
                {category.name}
                <button
                  type="button"
                  onClick={() => onRemove(id)}
                  className="text-blue-500 hover:text-blue-700"
                  aria-label={t('content.category_remove_aria', { name: category.name })}
                >
                  ×
                </button>
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}

function CustomFieldsPanel({
  cardClass,
  definitions,
  definitionsLoading,
  customFields,
  onFieldChange,
  customJsonDraft,
  onCustomJsonDraftChange,
  customJsonError,
  onApplyCustomJson,
  onFormatCustomJson
}) {
  const { t } = useTranslation()
  const [mode, setMode] = useState('builder')

  const renderValueInput = (definition) => {
    const value = customFields?.[definition.key]
    const commonClass = 'mt-1 block w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:ring-blue-500'

    switch (definition.type) {
      case 'number':
        return <input type="number" value={value ?? ''} onChange={(event) => onFieldChange(definition.key, event.target.value === '' ? '' : Number(event.target.value))} className={commonClass} />
      case 'boolean':
        return (
          <label className="mt-2 inline-flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={Boolean(value)} onChange={(event) => onFieldChange(definition.key, event.target.checked)} className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
            {t('status.active')}
          </label>
        )
      case 'date':
        return <input type="date" value={typeof value === 'string' ? value.slice(0, 10) : ''} onChange={(event) => onFieldChange(definition.key, event.target.value)} className={commonClass} />
      case 'select':
        return (
          <select value={value ?? ''} onChange={(event) => onFieldChange(definition.key, event.target.value)} className={commonClass}>
            <option value="">{t('common.select')}</option>
            {(definition.options || []).map((option) => <option key={option.value} value={option.value}>{option.label || option.value}</option>)}
          </select>
        )
      case 'multi-select': {
        const values = Array.isArray(value) ? value : []
        return (
          <div className="mt-2 space-y-1">
            {(definition.options || []).map((option) => {
              const checked = values.includes(option.value)
              return (
                <label key={option.value} className="flex items-center gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(event) => {
                      const next = event.target.checked ? [...values, option.value] : values.filter((item) => item !== option.value)
                      onFieldChange(definition.key, next)
                    }}
                    className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  {option.label || option.value}
                </label>
              )
            })}
          </div>
        )
      }
      case 'json':
        return (
          <textarea
            value={typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2)}
            onChange={(event) => {
              try {
                onFieldChange(definition.key, event.target.value ? JSON.parse(event.target.value) : {})
              } catch (_error) {
                onFieldChange(definition.key, event.target.value)
              }
            }}
            rows={4}
            className={`${commonClass} font-mono`}
          />
        )
      case 'url':
        return <input type="url" value={value ?? ''} onChange={(event) => onFieldChange(definition.key, event.target.value)} className={commonClass} />
      case 'reference':
      case 'multi-reference':
        if (!definition.referenceCollectionKey) {
          return (
            <div className="mt-1 rounded-md border border-dashed border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-700">
              {t('content.custom_field_no_collection')}
            </div>
          )
        }
        return (
          <RefFieldAutocomplete
            refTarget={definition.referenceCollectionKey}
            value={value}
            onChange={(nextValue) => onFieldChange(definition.key, nextValue)}
            multiple={definition.type === 'multi-reference'}
            placeholder={t('content.custom_field_ref_placeholder', { collection: definition.referenceCollectionKey })}
          />
        )
      case 'text':
      default:
        return <input type="text" value={value ?? ''} onChange={(event) => onFieldChange(definition.key, event.target.value)} className={commonClass} />
    }
  }

  return (
    <section className={`${cardClass} space-y-4 p-5`}>
      <div>
        <h3 className="text-sm font-semibold text-gray-900">{t('content.custom_fields_title')}</h3>
        <p className="mt-1 text-xs text-gray-500">{t('content.custom_fields_subtitle')}</p>
      </div>

      <div className="grid grid-cols-2 rounded-lg border border-gray-200 bg-gray-50 p-1 text-xs font-semibold">
        <button type="button" onClick={() => setMode('builder')} className={clsx('rounded-md px-3 py-1.5', mode === 'builder' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-600')}>{t('content.custom_fields_builder')}</button>
        <button type="button" onClick={() => setMode('json')} className={clsx('rounded-md px-3 py-1.5', mode === 'json' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-600')}>{t('content.custom_fields_json')}</button>
      </div>

      {mode === 'builder' ? (
        <div className="space-y-4">
          {definitionsLoading ? (
            <p className="text-sm text-gray-500">{t('content.custom_fields_loading')}</p>
          ) : definitions.length === 0 ? (
            <p className="rounded-md border border-dashed border-gray-300 bg-gray-50 p-3 text-sm text-gray-500">{t('content.custom_fields_empty')}</p>
          ) : (
            <div className="space-y-3">
              {definitions.map((definition) => (
                <div key={definition._id || definition.key} className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                  <div className="min-w-0">
                    <label className="block text-sm font-semibold text-gray-800">
                      {definition.label}
                      {definition.required && <span className="ml-1 text-rose-500">*</span>}
                    </label>
                    <div className="mt-1 flex flex-wrap gap-1 text-[11px] text-gray-500">
                      <span className="rounded bg-white px-1.5 py-0.5">{definition.key}</span>
                      <span className="rounded bg-white px-1.5 py-0.5">{definition.type}</span>
                      {definition.public && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">public</span>}
                      {definition.filterable && <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700">filterable</span>}
                      {definition.searchable && <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700">searchable</span>}
                    </div>
                  </div>
                  {renderValueInput(definition)}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <textarea value={customJsonDraft} onChange={(event) => onCustomJsonDraftChange(event.target.value)} rows={10} className="block w-full rounded-md border border-gray-200 bg-gray-950 px-3 py-2 font-mono text-xs text-gray-100 shadow-sm focus:border-blue-500 focus:ring-blue-500" spellCheck={false} />
          {customJsonError && <p className="text-xs text-rose-600">{customJsonError}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onApplyCustomJson} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">{t('content.custom_json_apply')}</button>
            <button type="button" onClick={onFormatCustomJson} className="rounded-md border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50">{t('content.custom_json_format')}</button>
          </div>
        </div>
      )}
    </section>
  )
}

function TagSelector({ selectedTags, onAdd, onRemove }) {
  const { t } = useTranslation()
  const describeError = useApiError()
  const containerRef = useRef(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [isOpen, setIsOpen] = useState(false)
  const [isCreating, setIsCreating] = useState(false)
  const [creationError, setCreationError] = useState('')
  const debouncedSearch = useDebouncedValue(searchTerm, 1000)

  const tagQuery = useQuery(
    ['tag-search', debouncedSearch],
    () =>
      searchTags({
        search: debouncedSearch || undefined,
        limit: 20,
      }),
    {
      enabled: isOpen,
      keepPreviousData: true,
    }
  )

  const options = tagQuery.data?.tags ?? []
  const selectedIds = useMemo(
    () => new Set((selectedTags || []).map((item) => String(item._id))),
    [selectedTags]
  )

  useEffect(() => {
    if (!isOpen) return
    const handleClickOutside = (event) => {
      if (!containerRef.current?.contains(event.target)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [isOpen])

  const handleSelect = useCallback(
    (tag) => {
      if (!tag || selectedIds.has(String(tag._id))) {
        return
      }
      onAdd(tag)
      setSearchTerm('')
      setCreationError('')
      tagQuery.refetch()
    },
    [onAdd, selectedIds, tagQuery]
  )

  const handleCreate = useCallback(async () => {
    const trimmed = searchTerm.trim()
    if (!trimmed) return

    const existing = options.find((tag) => {
      const title = typeof tag.title === 'string' ? tag.title : ''
      return title.toLowerCase() === trimmed.toLowerCase() || tag.slug?.toLowerCase() === trimmed.toLowerCase()
    })

    if (existing) {
      handleSelect(existing)
      setIsOpen(false)
      return
    }

    if (selectedIds.size && [...selectedIds].some((id) => {
      const tag = selectedTags.find((item) => String(item._id) === id)
      if (!tag) return false
      const title = typeof tag.title === 'string' ? tag.title : ''
      return title.toLowerCase() === trimmed.toLowerCase() || tag.slug?.toLowerCase() === trimmed.toLowerCase()
    })) {
      setSearchTerm('')
      setCreationError('')
      return
    }

    setCreationError('')
    setIsCreating(true)
    try {
      const tag = await createTag({ title: trimmed })
      handleSelect(tag)
      setIsOpen(false)
    } catch (error) {
      console.error('Tag creation failed', error)
      setCreationError(describeError(error, 'content.tag_create_failed'))
    } finally {
      setIsCreating(false)
    }
  }, [createTag, handleSelect, options, searchTerm, selectedIds, selectedTags, describeError])

  const handleKeyDown = useCallback(
    (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        handleCreate()
      } else if (event.key === 'Escape') {
        setIsOpen(false)
      }
    },
    [handleCreate]
  )

  return (
    <div className="space-y-3">
      <div className="relative" ref={containerRef}>
        <input
          type="search"
          value={searchTerm}
          onChange={(event) => {
            setSearchTerm(event.target.value)
            if (!isOpen) {
              setIsOpen(true)
            }
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => setIsOpen(true)}
          placeholder={t('content.tag_search_create_placeholder')}
          className="block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
        />
        {(creationError || isCreating) && (
          <p className={clsx('mt-1 text-xs', creationError ? 'text-red-600' : 'text-blue-600')}>
            {isCreating ? t('content.tag_creating') : creationError}
          </p>
        )}

        {isOpen && (
          <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-gray-200 bg-white shadow-lg">
            <div className="max-h-60 divide-y divide-gray-100 overflow-y-auto text-sm">
              {tagQuery.isLoading ? (
                <div className="px-4 py-3 text-gray-500">{t('content.tags_loading')}</div>
              ) : options.length === 0 ? (
                <div className="px-4 py-3 text-gray-500">{t('common.no_results')}</div>
              ) : (
                options.map((tag) => {
                  const id = String(tag._id)
                  const title = typeof tag.title === 'string' ? tag.title : tag.slug
                  const isSelected = selectedIds.has(id)
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => handleSelect(tag)}
                      disabled={isSelected}
                      className={clsx(
                        'flex w-full items-start gap-2 px-4 py-2 text-left transition',
                        isSelected
                          ? 'cursor-default bg-blue-50 text-blue-700'
                          : 'hover:bg-gray-100'
                      )}
                    >
                      <div className="flex-1">
                        <div className="font-medium text-gray-900">{title}</div>
                        <div className="text-xs text-gray-500">{tag.slug}</div>
                      </div>
                      {isSelected && <span className="text-xs font-semibold text-blue-600">{t('content.selected')}</span>}
                    </button>
                  )
                })
              )}
            </div>
            {tagQuery.isFetching && !tagQuery.isLoading && (
              <div className="border-t border-gray-100 px-4 py-2 text-xs text-gray-500">
                {t('content.updating')}
              </div>
            )}
            <div className="border-t border-gray-100 bg-gray-50 px-4 py-2 text-xs text-gray-500">
              {t('content.tag_create_hint')}
            </div>
          </div>
        )}
      </div>

      {selectedTags.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {selectedTags.map((tag) => {
            const id = String(tag._id)
            const title = typeof tag.title === 'string' ? tag.title : tag.slug
            return (
              <span
                key={id}
                className="inline-flex items-center gap-1 rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700"
              >
                {title}
                <button
                  type="button"
                  onClick={() => onRemove(id)}
                  className="text-green-500 hover:text-green-700"
                  aria-label={t('content.tag_remove_aria', { name: title })}
                >
                  ×
                </button>
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}

function useDebouncedValue(value, delay = 250) {
  const [debounced, setDebounced] = useState(value)

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])

  return debounced
}

const BLOCK_OPTIONS = [
  { value: 'paragraph', label: 'Normal' },
  { value: 'h1', label: 'Başlık 1' },
  { value: 'h2', label: 'Başlık 2' },
  { value: 'h3', label: 'Başlık 3' },
  { value: 'quote', label: 'Alıntı' },
  { value: 'code', label: 'Kod Bloğu' },
]

function getNearestEditableBlock(node) {
  if (!node) return null

  let current = $isElementNode(node) ? node : node.getParent()
  while (current) {
    if ($isTableCellNode(current)) {
      return current
    }
    if ($isElementNode(current) && !current.isInline()) {
      return current
    }
    current = current.getParent()
  }

  return null
}

function Toolbar({
  openMediaPicker = null,
  isTableSelectorOpen = false,
  setIsTableSelectorOpen = null,
  includeTableHeaders = false,
  setIncludeTableHeaders = null,
  fileLinkEditor,
  setFileLinkEditor,
  setLinkEditor,
  onRequestEmbed = null,
  onRequestForm = null,
  findReplaceOpen = false,
  onToggleFindReplace = null,
  documentOutlineOpen = false,
  onToggleDocumentOutline = null,
}) {
  const [editor] = useLexicalComposerContext()
  const { t } = useTranslation()
  const [formatState, setFormatState] = useState({
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    code: false,
  })
  const [blockType, setBlockType] = useState('paragraph')
  const [blockFormat, setBlockFormat] = useState('left')
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE)
  const [textColor, setTextColor] = useState(DEFAULT_TEXT_COLOR)
  const [highlightColor, setHighlightColor] = useState(DEFAULT_HIGHLIGHT_COLOR)
  const [isLinkActive, setIsLinkActive] = useState(false)
  const tableSelectorRef = useRef(null)

  const handleEmbedButtonClick = useCallback(() => {
    if (typeof onRequestEmbed === 'function') {
      onRequestEmbed()
    }
  }, [onRequestEmbed])

  const handleFormButtonClick = useCallback(() => {
    if (typeof onRequestForm === 'function') {
      onRequestForm()
    }
  }, [onRequestForm])

  const handleInsertImage = useCallback(() => {
    if (typeof openMediaPicker !== 'function') {
      return
    }

    openMediaPicker({
      mode: 'image',
      multiple: true,
      onSelect: (selection) => {
        if (!selection) return

        const list = Array.isArray(selection) ? selection : [selection]
        const images = list.map((item) => mediaToImagePayload(item)).filter(Boolean)

        if (!images.length) return

        if (images.length > 1) {
          editor.dispatchCommand(INSERT_GALLERY_COMMAND, {
            images,
            layout: getGalleryLayoutForCount(images.length),
          })
          return
        }

        editor.dispatchCommand(INSERT_IMAGE_COMMAND, images[0])
      },
    })
  }, [editor, openMediaPicker])

  const handleInsertVideo = useCallback(() => {
    if (typeof openMediaPicker !== 'function') {
      return
    }

    openMediaPicker({
      mode: 'video',
      onSelect: (media) => {
        if (!media) return

        editor.dispatchCommand(INSERT_VIDEO_COMMAND, {
          url: media.url,
          externalUrl: media.externalUrl || media.url,
          provider: media.provider || null,
          providerId: media.providerId || null,
          thumbnailUrl: media.thumbnailUrl || (Array.isArray(media.variants) ? media.variants.find((variant) => variant.name === 'thumbnail')?.url : null),
          title: media.originalName || media.caption || media.fileName || media.url,
          caption: media.caption || '',
          mimeType: media.mimeType,
          duration: typeof media.duration === 'number' ? media.duration : null,
        })
      },
    })
  }, [editor, openMediaPicker])

  const handleInsertFile = useCallback(() => {
    if (typeof openMediaPicker !== 'function') {
      return
    }

    // Eğer seçimde bir link varsa mevcut linki düzenleme modunda aç
    editor.getEditorState().read(() => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) {
        const linkNode = selection.getNodes().map((node) => {
          if ($isLinkNode(node)) return node
          const parent = node.getParent()
          if (parent && $isLinkNode(parent)) return parent
          return null
        }).find(Boolean)
        if (linkNode) {
          setFileLinkEditor({
            open: true,
            url: linkNode.getURL?.() || '',
            name: linkNode.getTextContent() || '',
            download: (linkNode.getRel?.() || '').includes('download'),
            linkKey: linkNode.getKey ? linkNode.getKey() : null,
            error: '',
          })
          return
        }
      }
    })

    openMediaPicker({
      mode: 'file',
      onSelect: (media) => {
        if (!media || !media.url) return
        setFileLinkEditor({
          open: true,
          url: media.url,
          name: media.originalName || media.fileName || 'Dosya',
          download: false,
          linkKey: null,
          error: '',
        })
      },
    })
  }, [editor, openMediaPicker])

  const handleCreateTable = useCallback((rows, columns) => {
    editor.update(() => {
      const table = $createTableWithDimensions(rows, columns, includeTableHeaders)
      $insertNodes([table])
    })
  }, [editor, includeTableHeaders])

  const handleToggleTableSelector = useCallback(() => {
    if (setIsTableSelectorOpen) {
      setIsTableSelectorOpen(!isTableSelectorOpen)
    }
  }, [isTableSelectorOpen, setIsTableSelectorOpen])

  const applyTextStyle = useCallback(
    (styleUpdates) => {
      editor.update(() => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) {
          return
        }

        const nodes = selection.getNodes()
        nodes.forEach((node) => {
          if (!$isTextNode(node)) {
            return
          }

          const styleObj = parseStyleString(node.getStyle())
          Object.entries(styleUpdates).forEach(([key, value]) => {
            if (value === null || value === '' || (key === 'background-color' && value === DEFAULT_HIGHLIGHT_COLOR)) {
              delete styleObj[key]
            } else {
              styleObj[key] = value
            }
          })
          node.setStyle(styleObjectToString(styleObj))
        })
      })
    },
    [editor]
  )

  const applyBlockType = useCallback(
    (type) => {
      if (type === 'bullet-list') {
        editor.dispatchCommand(
          blockType === 'bullet-list' ? REMOVE_LIST_COMMAND : INSERT_UNORDERED_LIST_COMMAND,
          undefined
        )
        setBlockType(blockType === 'bullet-list' ? 'paragraph' : 'bullet-list')
        return
      }
      if (type === 'numbered-list') {
        editor.dispatchCommand(
          blockType === 'numbered-list' ? REMOVE_LIST_COMMAND : INSERT_ORDERED_LIST_COMMAND,
          undefined
        )
        setBlockType(blockType === 'numbered-list' ? 'paragraph' : 'numbered-list')
        return
      }

      editor.update(() => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) {
          return
        }

        switch (type) {
          case 'paragraph':
            $setBlocksType(selection, () => $createParagraphNode())
            break
          case 'quote':
            $setBlocksType(selection, () => $createQuoteNode())
            break
          case 'code':
            $setBlocksType(selection, () => $createCodeNode())
            break
          case 'h1':
          case 'h2':
          case 'h3':
            $setBlocksType(selection, () => $createHeadingNode(type))
            break
          default:
            break
        }
      })
      setBlockType(type)
    },
    [editor, blockType]
  )

  const applyBlockAlignment = useCallback((alignment) => {
    editor.update(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return

      const targets = new Map()
      selection.getNodes().forEach((node) => {
        const target = getNearestEditableBlock(node)
        if (target) {
          targets.set(target.getKey(), target)
        }
      })

      // A collapsed caret in an empty block may not yield a node list.
      if (targets.size === 0) {
        const target = getNearestEditableBlock(selection.anchor.getNode())
        if (target) targets.set(target.getKey(), target)
      }

      targets.forEach((target) => {
        if ($isTableCellNode(target)) {
          $setTableCellTextAlignment(target, alignment)
        } else {
          target.setFormat(alignment)
        }
      })
    })
  }, [editor])

  const updateToolbar = useCallback(() => {
    editor.getEditorState().read(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) {
        return
      }

      setFormatState({
        bold: selection.hasFormat('bold'),
        italic: selection.hasFormat('italic'),
        underline: selection.hasFormat('underline'),
        strikethrough: selection.hasFormat('strikethrough'),
        code: selection.hasFormat('code'),
      })

      const anchorNode = selection.anchor.getNode()
      let element = anchorNode.getType() === 'root'
        ? anchorNode.getLastChild()
        : getNearestEditableBlock(anchorNode)

      if (!element || element.getType() === 'root') {
        element = element?.getLastChild() || null
        if (!element) {
          setBlockType('paragraph')
          setBlockFormat('left')
          return
        }
      }

      if ($isListNode(element)) {
        setBlockType(element.getTag() === 'ol' ? 'numbered-list' : 'bullet-list')
      } else {
        const parent = element.getParent()
        if ($isListNode(parent)) {
          setBlockType(parent.getTag() === 'ol' ? 'numbered-list' : 'bullet-list')
        } else {
          const type = element.getType()
          if (type === 'heading') {
            setBlockType(element.getTag())
          } else if (type === 'quote') {
            setBlockType('quote')
          } else if (type === 'code') {
            setBlockType('code')
          } else {
            setBlockType('paragraph')
          }
        }
      }

      setBlockFormat(element.getFormatType() || 'left')

      const nodes = selection.getNodes()
      let size = null
      let color = null
      let background = null
      let hasLink = false

      nodes.forEach((node) => {
        if ($isTextNode(node)) {
          const styleMap = parseStyleString(node.getStyle())
          if (styleMap['font-size']) {
            const parsed = parseInt(styleMap['font-size'], 10)
            if (!Number.isNaN(parsed)) {
              size = parsed
            }
          }
          if (styleMap.color) {
            color = toHexColor(styleMap.color)
          }
          if (styleMap['background-color']) {
            background = toHexColor(styleMap['background-color'])
          }
          const parent = node.getParent()
          if (parent && parent.getType && parent.getType() === 'link') {
            hasLink = true
          }
        } else if (node.getType && node.getType() === 'link') {
          hasLink = true
        } else if (node.getType && node.getType() === 'image' && typeof node.getLinkUrl === 'function') {
          if (node.getLinkUrl()) {
            hasLink = true
          }
        }
      })

      // Node selection (ör. görsel)
      if ($isNodeSelection($getSelection())) {
        const selectedNodes = $getSelection().getNodes()
        selectedNodes.forEach((node) => {
          if (node.getType && node.getType() === 'image' && typeof node.getLinkUrl === 'function') {
            if (node.getLinkUrl()) {
              hasLink = true
            }
          }
          if (node.getType && node.getType() === 'link') {
            hasLink = true
          }
        })
      }

      setFontSize(size || DEFAULT_FONT_SIZE)
      setTextColor(color || DEFAULT_TEXT_COLOR)
      setHighlightColor(background || DEFAULT_HIGHLIGHT_COLOR)
      setIsLinkActive(hasLink)
    })
  }, [editor])

  useEffect(() => {
    return mergeRegister(
      editor.registerCommand(
        SELECTION_CHANGE_COMMAND,
        () => {
          updateToolbar()
          return false
        },
        COMMAND_PRIORITY_LOW
      ),
      editor.registerUpdateListener(({ editorState }) => {
        editorState.read(() => {
          updateToolbar()
        })
      }),
      editor.registerCommand(
        CAN_UNDO_COMMAND,
        (payload) => {
          setCanUndo(payload)
          return false
        },
        COMMAND_PRIORITY_LOW
      ),
      editor.registerCommand(
        CAN_REDO_COMMAND,
        (payload) => {
          setCanRedo(payload)
          return false
        },
        COMMAND_PRIORITY_LOW
      )
    )
  }, [editor, updateToolbar])

  useEffect(() => {
    updateToolbar()
  }, [updateToolbar])

  const handleBlockChange = (event) => {
    applyBlockType(event.target.value)
  }

  const handleFontSizeChange = (delta) => {
    const next = Math.max(FONT_MIN, Math.min(FONT_MAX, fontSize + delta))
    setFontSize(next)
    applyTextStyle({ 'font-size': `${next}px` })
  }

  const handleFontSizeInput = (event) => {
    const value = parseInt(event.target.value, 10)
    if (Number.isNaN(value)) {
      return
    }
    const clamped = Math.max(FONT_MIN, Math.min(FONT_MAX, value))
    setFontSize(clamped)
    applyTextStyle({ 'font-size': `${clamped}px` })
  }

  const handleTextColorChange = (color) => {
    setTextColor(color)
    applyTextStyle({ color })
  }

  const handleHighlightChange = (color) => {
    setHighlightColor(color)
    applyTextStyle({ 'background-color': color })
  }

  const toggleLink = () => {
    editor.getEditorState().read(() => {
      const selection = $getSelection()
      const selectionSnapshot = serializeRangeSelection(selection)
      let existingLink = null
      let selectionText = ''
      if ($isRangeSelection(selection)) {
        selectionText = selection.getTextContent()
        const linkNode = selection
          .getNodes()
          .map((node) => {
            if ($isLinkNode(node)) return node
            const parent = node.getParent()
            if (parent && $isLinkNode(parent)) return parent
            return null
          })
          .find(Boolean)
        existingLink = linkNode || null
      } else if ($isNodeSelection(selection)) {
        const nodes = selection.getNodes()
        const imageNode = nodes.find((node) => node && node.__type === 'image')
        if (imageNode) {
          existingLink = imageNode
        }
      }

      if (existingLink) {
        setLinkEditor({
          open: true,
          url: existingLink.getURL?.() || existingLink.getLinkUrl?.() || '',
          text: existingLink.getTextContent?.() || 'Görsel',
          newTab: (existingLink.getTarget?.() || existingLink.getLinkTarget?.() || '_blank') === '_blank',
          linkKey: existingLink.getKey ? existingLink.getKey() : null,
          error: '',
          lockText: !$isLinkNode(existingLink),
          type: existingLink.__type === 'image' ? 'image' : 'link',
          selection: selectionSnapshot,
        })
      } else {
        setLinkEditor({
          open: true,
          url: '',
          text: selectionText || '',
          newTab: true,
          linkKey: null,
          error: '',
          lockText: false,
          type: 'link',
          selection: selectionSnapshot,
        })
      }
    })
  }

  const clearInlineStyles = () => {
    setTextColor(DEFAULT_TEXT_COLOR)
    setHighlightColor(DEFAULT_HIGHLIGHT_COLOR)
    setFontSize(DEFAULT_FONT_SIZE)
    applyTextStyle({ color: null, 'background-color': null, 'font-size': null })
  }

  return (
    <div className="editor-toolbar mb-4">
      <ToolbarButton
        icon="undo"
        title="Geri al (Ctrl/⌘ + Z)"
        ariaKeyShortcuts="Control+Z Meta+Z"
        onClick={() => editor.dispatchCommand(UNDO_COMMAND, undefined)}
        disabled={!canUndo}
      />
      <ToolbarButton
        icon="redo"
        title="İleri al (Ctrl + Y / Ctrl/⌘ + Shift + Z)"
        ariaKeyShortcuts="Control+Y Control+Shift+Z Meta+Shift+Z"
        onClick={() => editor.dispatchCommand(REDO_COMMAND, undefined)}
        disabled={!canRedo}
      />
      <Divider />
      <ToolbarButton
        icon="find"
        title={t('content.find_replace_shortcut')}
        ariaKeyShortcuts="Control+F Meta+F"
        onClick={onToggleFindReplace}
        active={findReplaceOpen}
      />
      <ToolbarButton
        icon="toc"
        title={t('content.toc_title')}
        onClick={onToggleDocumentOutline}
        active={documentOutlineOpen}
      />
      <Divider />
      <select
        value={blockType}
        onChange={handleBlockChange}
        className="editor-toolbar__select"
      >
        {BLOCK_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        <option value="bullet-list">Madde işaretli liste</option>
        <option value="numbered-list">Numaralı liste</option>
      </select>
      <ToolbarButton
        title="Madde işaretli liste"
        onClick={() => applyBlockType('bullet-list')}
        active={blockType === 'bullet-list'}
      >
      </ToolbarButton>
      <ToolbarButton
        title="Numaralı liste"
        onClick={() => applyBlockType('numbered-list')}
        active={blockType === 'numbered-list'}
      >
      </ToolbarButton>
      <Divider />
      <ToolbarButton title="Görsel ekle" onClick={handleInsertImage} />
      <ToolbarButton title="Video ekle" onClick={handleInsertVideo} />
      <ToolbarButton title="Dosya ekle" onClick={handleInsertFile} />
      <ToolbarButton title="Embed iframe ekle" onClick={handleEmbedButtonClick}>
        <IframeIcon />
      </ToolbarButton>
      <ToolbarButton title="Form ekle" onClick={handleFormButtonClick} />
      <div className="relative">
        <ToolbarButton
          title="Tablo ekle"
          onClick={handleToggleTableSelector}
          active={isTableSelectorOpen}
        >
        </ToolbarButton>
        {isTableSelectorOpen && (
          <div
            ref={tableSelectorRef}
            className="absolute top-full left-0 z-50 mt-1"
          >
            <TableDimensionSelector
              onCreateTable={handleCreateTable}
              onClose={() => setIsTableSelectorOpen && setIsTableSelectorOpen(false)}
              includeHeaders={includeTableHeaders}
              onIncludeHeadersChange={setIncludeTableHeaders}
            />
          </div>
        )}
      </div>
      <Divider />
      <ToolbarButton
        title="Kalın"
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'bold')}
        active={formatState.bold}
      >
      </ToolbarButton>
      <ToolbarButton
        title="İtalik"
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'italic')}
        active={formatState.italic}
      >
      </ToolbarButton>
      <ToolbarButton
        title="Altı çizili"
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'underline')}
        active={formatState.underline}
      >
      </ToolbarButton>
      <ToolbarButton
        title="Üzeri çizili"
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'strikethrough')}
        active={formatState.strikethrough}
      >
      </ToolbarButton>
      <ToolbarButton
        title="Kod"
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'code')}
        active={formatState.code}
      >
      </ToolbarButton>
      <ToolbarButton
        title="Bağlantı"
        onClick={toggleLink}
        active={isLinkActive}
      >
      </ToolbarButton>
      <Divider />
      <div className="flex items-center gap-1">
        <ToolbarButton
          title="Yazı boyutunu küçült"
          onClick={() => handleFontSizeChange(-1)}
          disabled={fontSize <= FONT_MIN}
        >
        </ToolbarButton>
        <input
          type="number"
          min={FONT_MIN}
          max={FONT_MAX}
          value={fontSize}
          onChange={handleFontSizeInput}
          className="editor-toolbar__font-input"
        />
        <ToolbarButton
          title="Yazı boyutunu büyüt"
          onClick={() => handleFontSizeChange(1)}
          disabled={fontSize >= FONT_MAX}
        >
        </ToolbarButton>
      </div>
      <Divider />
      <ColorPicker
        icon="font-color"
        title="Metin rengi"
        value={textColor}
        onChange={handleTextColorChange}
      />
      <ColorPicker
        icon="bg-color"
        title="Vurgu rengi"
        value={highlightColor}
        onChange={handleHighlightChange}
      />
      <FormattingDropdown />
      <Divider />
      <ToolbarButton
        title="Sola hizala"
        onClick={() => applyBlockAlignment('left')}
        active={blockFormat === 'left'}
      >
      </ToolbarButton>
      <ToolbarButton
        title="Ortala"
        onClick={() => applyBlockAlignment('center')}
        active={blockFormat === 'center'}
      >
      </ToolbarButton>
      <ToolbarButton
        title="Sağa hizala"
        onClick={() => applyBlockAlignment('right')}
        active={blockFormat === 'right'}
      >
      </ToolbarButton>
    </div>
  )
}

function ToolbarButton({ children, onClick, active = false, disabled = false, title, ariaKeyShortcuts, icon }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-keyshortcuts={ariaKeyShortcuts}
      data-toolbar-icon={icon}
      aria-pressed={active}
      className={clsx('editor-toolbar__button', active && 'is-active', disabled && 'is-disabled')}
    >
      {children}
    </button>
  )
}

function IframeIcon({ className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={clsx('pointer-events-none h-14 w-14', className)}
      aria-hidden="true"
    >
      <rect x="3" y="5" width="18" height="14" rx="2" ry="2" />
      <path d="M9 12h6" />
      <path d="M7 9l-3 3 3 3" />
      <path d="M17 9l3 3-3 3" />
    </svg>
  )
}

function Divider() {
  return <span className="editor-toolbar__divider" aria-hidden="true" />
}

function FormattingDropdown() {
  const [editor] = useLexicalComposerContext()
  const [isOpen, setIsOpen] = useState(false)
  const [dropdownPosition, setDropdownPosition] = useState({ top: 0, left: 0 })
  const buttonRef = useRef(null)
  const dropdownRef = useRef(null)

  const formatOptions = [
    {
      key: 'lowercase',
      label: 'Lowercase',
      shortcut: '⌃+Shift+1',
      action: () => transformSelectedText((text) => text.toLowerCase())
    },
    {
      key: 'uppercase',
      label: 'Uppercase',
      shortcut: '⌃+Shift+2',
      action: () => transformSelectedText((text) => text.toUpperCase())
    },
    {
      key: 'capitalize',
      label: 'Capitalize',
      shortcut: '⌃+Shift+3',
      action: () => transformSelectedText((text) =>
        text.replace(/\b\w/g, (char) => char.toUpperCase())
      )
    },
    {
      key: 'strikethrough',
      label: 'Strikethrough',
      shortcut: '⌘+Shift+X',
      action: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'strikethrough')
    },
    {
      key: 'subscript',
      label: 'Subscript',
      shortcut: '⌘+,',
      action: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'subscript')
    },
    {
      key: 'superscript',
      label: 'Superscript',
      shortcut: '⌘+.',
      action: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'superscript')
    },
    {
      key: 'highlight',
      label: 'Highlight',
      shortcut: '',
      action: () => { }
    },
    {
      key: 'clear',
      label: 'Clear Formatting',
      shortcut: '⌘+\\',
      action: () => clearInlineStyles()
    }
  ]

  const transformSelectedText = useCallback((transform) => {
    editor.update(() => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) {
        const selectedText = selection.getTextContent()
        const transformedText = transform(selectedText)
        selection.insertText(transformedText)
      }
    })
  }, [editor])

  const clearInlineStyles = useCallback(() => {
    editor.update(() => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) {
        selection.getNodes().forEach((node) => {
          if ($isTextNode(node)) {
            node.setFormat(0)
            node.setStyle('')
          }
        })
      }
    })
  }, [editor])

  const handleButtonClick = useCallback(() => {
    if (!buttonRef.current) return

    const rect = buttonRef.current.getBoundingClientRect()
    setDropdownPosition({
      top: rect.bottom + 4,
      left: rect.left
    })
    setIsOpen(!isOpen)
  }, [isOpen])

  const handleOptionClick = useCallback((option) => {
    option.action()
    setIsOpen(false)
  }, [])

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target) &&
        buttonRef.current && !buttonRef.current.contains(event.target)) {
        setIsOpen(false)
      }
    }

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside)
      return () => document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [isOpen])

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={handleButtonClick}
        aria-label="Formatting options for additional text styles"
        className="toolbar-item spaced"
      >
        <span className="icon dropdown-more"></span>
        <i className="chevron-down"></i>
      </button>

      {isOpen && (
        <div
          ref={dropdownRef}
          className="formatting-dropdown"
          style={{
            top: dropdownPosition.top,
            left: dropdownPosition.left
          }}
        >
          {formatOptions.map((option) => (
            <button
              key={option.key}
              type="button"
              className="item wide"
              title={option.label}
              onClick={() => handleOptionClick(option)}
            >
              <div className="icon-text-container">
                <i className={`icon ${option.key}`} />
                <span className="text">{option.label}</span>
              </div>
              {option.shortcut && <span className="shortcut">{option.shortcut}</span>}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

function ColorPicker({ icon, title, value, onChange }) {
  return (
    <label className="editor-toolbar__color-picker-icon" title={title}>
      <div className={`color-icon ${icon}`}></div>
      <input
        type="color"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="editor-toolbar__color-input-hidden"
      />
    </label>
  )
}

function EditorRefPlugin({ onReady }) {
  const [editor] = useLexicalComposerContext()

  useEffect(() => {
    if (typeof onReady === 'function') {
      onReady(editor)
    }
  }, [editor, onReady])

  return null
}

function EditorStateHydrator({ stateJSON, skipNextOnChangeRef }) {
  const [editor] = useLexicalComposerContext()
  const appliedStateRef = useRef(null)

  useEffect(() => {
    if (!stateJSON) return
    if (appliedStateRef.current === stateJSON) return

    // Schedule the state update in the next microtask to avoid flushSync warning
    Promise.resolve().then(() => {
      let parsedState
      try {
        parsedState = editor.parseEditorState(stateJSON)
      } catch (error) {
        console.error('Editor state hydration failed', error)
        return
      }

      if (typeof parsedState.isEmpty === 'function' && parsedState.isEmpty()) {
        try {
          parsedState = editor.parseEditorState(INITIAL_EDITOR_STATE)
        } catch (fallbackError) {
          console.error('Editor state hydration fallback failed', fallbackError)
          return
        }
      }

      skipNextOnChangeRef.current = true
      editor.setEditorState(parsedState)
      appliedStateRef.current = stateJSON
    })
  }, [editor, stateJSON, skipNextOnChangeRef])

  return null
}

function ListMaxIndentLevelPlugin({ maxDepth }) {
  const [editor] = useLexicalComposerContext()

  useEffect(() => {
    return editor.registerCommand(
      INDENT_CONTENT_COMMAND,
      () => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) {
          return false
        }
        const anchorNode = selection.anchor.getNode()
        const element = anchorNode.getType() === 'root' ? anchorNode.getLastChild() : anchorNode.getTopLevelElementOrThrow()
        if ($isListNode(element) && element.getIndent() >= maxDepth) {
          return true
        }
        return false
      },
      COMMAND_PRIORITY_LOW
    )
  }, [editor, maxDepth])

  return null
}

function TablePastePlugin() {
  const [editor] = useLexicalComposerContext()

  useEffect(() => {
    const handlePaste = (event) => {
      const clipboardData = event.clipboardData
      if (!clipboardData) return

      const htmlData = clipboardData.getData('text/html')
      if (!htmlData || !htmlData.includes('<table')) return

      // Check if HTML contains table elements
      const tempDiv = document.createElement('div')
      tempDiv.innerHTML = htmlData
      const tables = tempDiv.querySelectorAll('table')

      if (tables.length === 0) return

      event.preventDefault()
      event.stopPropagation()

      try {
        editor.update(() => {
          const selection = $getSelection()
          if (!$isRangeSelection(selection)) return

          tables.forEach(table => {
            const lexicalTable = convertHTMLTableToLexicalTable(table, editor)
            if (lexicalTable) {
              // A trailing paragraph gives the caret a stable escape point after
              // a pasted table, matching document editors such as Google Docs.
              $insertNodes([lexicalTable, $createParagraphNode()])
            }
          })
        })
      } catch (error) {
        console.error('Table paste failed:', error)
      }
    }

    // Add event listener to the editor's root element
    const rootElement = editor.getRootElement()
    if (rootElement) {
      rootElement.addEventListener('paste', handlePaste)
    }

    return () => {
      if (rootElement) {
        rootElement.removeEventListener('paste', handlePaste)
      }
    }
  }, [editor])

  return null
}

function convertHTMLTableToLexicalTable(htmlTable, editor) {
  const rows = htmlTable.querySelectorAll('tr')
  if (rows.length === 0) return null

  const lexicalTable = $createTableNode()

  rows.forEach((htmlRow) => {
    const lexicalRow = $createTableRowNode()
    const cells = htmlRow.querySelectorAll('td, th')

    cells.forEach((htmlCell) => {
      // Check if cell is a header (th tag or strong content)
      const isHeader = htmlCell.tagName.toLowerCase() === 'th' ||
        htmlCell.querySelector('strong, b') !== null

      // Get colspan and rowspan if present
      const colSpan = parseInt(htmlCell.getAttribute('colspan') || '1', 10)
      const rowSpan = parseInt(htmlCell.getAttribute('rowspan') || '1', 10)

      // Get width if present
      const width = htmlCell.getAttribute('width')
        ? parseInt(htmlCell.getAttribute('width'), 10)
        : undefined

      const lexicalCell = $createTableCellNode(
        isHeader ? 1 : 0, // headerState
        width, // width
        null, // backgroundColor
        colSpan, // colSpan
        rowSpan // rowSpan
      )

      // Convert cell content to Lexical nodes
      const cellContent = htmlCell.innerHTML.trim()
      if (cellContent) {
        try {
          const tempDocument = parseHtmlDocument(cellContent)

          // Generate Lexical nodes from the HTML content
          const nodes = $generateNodesFromDOM(editor, tempDocument)

          // If we have nodes, append them to the cell
          if (nodes.length > 0) {
            nodes.forEach(node => {
              lexicalCell.append(node)
            })
          } else {
            // Fallback: create a text node
            const textContent = htmlCell.textContent || htmlCell.innerText || ''
            if (textContent.trim()) {
              const paragraph = $createParagraphNode()
              paragraph.append($createTextNode(textContent.trim()))
              lexicalCell.append(paragraph)
            } else {
              // Empty cell gets empty paragraph
              lexicalCell.append($createParagraphNode())
            }
          }
        } catch (error) {
          // Fallback for content parsing errors
          const textContent = htmlCell.textContent || htmlCell.innerText || ''
          if (textContent.trim()) {
            const paragraph = $createParagraphNode()
            paragraph.append($createTextNode(textContent.trim()))
            lexicalCell.append(paragraph)
          } else {
            lexicalCell.append($createParagraphNode())
          }
        }
      } else {
        // Empty cell gets empty paragraph
        lexicalCell.append($createParagraphNode())
      }

      lexicalRow.append(lexicalCell)
    })

    lexicalTable.append(lexicalRow)
  })

  return lexicalTable
}
