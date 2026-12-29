/**
 * Export a form's responses as CSV or XLSX.
 *
 * The export follows the same filters as the admin response list, so what an
 * admin sees is what they download. File fields are exported by name and size;
 * links are never included.
 */
const { FormDefinition, FormResponse } = require('@contexthub/common');
const spreadsheet = require('../lib/spreadsheetExport');

// Exports are built in memory; beyond this the admin is asked to narrow the
// date range instead of the server building an unbounded file.
const MAX_EXPORT_ROWS = 10000;

const STATUS_LABELS = {
  tr: { pending: 'Beklemede', processed: 'İşlendi', spam: 'Spam', deleted: 'Silindi' },
  en: { pending: 'Pending', processed: 'Processed', spam: 'Spam', deleted: 'Deleted' }
};

const HEADERS = {
  tr: {
    id: 'Yanıt ID', date: 'Gönderim Tarihi (UTC)', status: 'Durum', source: 'Kaynak', language: 'Dil',
    files: 'dosyalar', size: 'toplam boyut (KB)', removed: 'Silinmiş alan', yes: 'Evet', no: 'Hayır',
    sheet: 'Yanıtlar', suffix: 'yanitlar'
  },
  en: {
    id: 'Response ID', date: 'Submitted at (UTC)', status: 'Status', source: 'Source', language: 'Locale',
    files: 'files', size: 'total size (KB)', removed: 'Removed field', yes: 'Yes', no: 'No',
    sheet: 'Responses', suffix: 'responses'
  }
};

class FormExportError extends Error {
  constructor(code, message, statusCode = 400, details = undefined) {
    super(message);
    this.name = 'FormExportError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function pickText(value, locale) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    return value[locale] || value.tr || value.en || Object.values(value).find((item) => typeof item === 'string') || '';
  }
  return String(value);
}

function formatDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function buildQuery({ tenantId, formId, filters = {} }) {
  const query = { tenantId, formId };
  if (filters.status) query.status = filters.status;
  if (filters.startDate || filters.endDate) {
    query.createdAt = {};
    if (filters.startDate) query.createdAt.$gte = new Date(filters.startDate);
    if (filters.endDate) query.createdAt.$lte = new Date(filters.endDate);
  }
  return query;
}

function optionLabel(field, value, locale) {
  const option = (field.options || []).find((item) => item.value === value);
  return option ? pickText(option.label, locale) || String(value) : String(value);
}

function formatValue(field, value, text) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? text.yes : text.no;
  if (Array.isArray(value)) {
    return value.map((item) => formatValue(field, item, text)).filter((item) => item !== '').join('; ');
  }
  if (typeof value === 'object') {
    if (value.filename) return value.filename;
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  if (field && ['select', 'radio', 'checkbox'].includes(field.type) && field.options?.length) {
    return optionLabel(field, value, text.locale);
  }
  if (typeof value === 'number') return value;
  return String(value);
}

function fileCells(value) {
  const files = (Array.isArray(value) ? value : [value])
    .filter((item) => item && typeof item === 'object' && item.filename);
  if (!files.length) return ['', ''];
  const bytes = files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  return [files.map((file) => file.filename).join('; '), Math.round((bytes / 1024) * 10) / 10];
}

function buildColumns(form, responses, text) {
  const columns = [];
  const known = new Set();
  const fields = [...(form.fields || [])]
    .filter((field) => field && field.name && field.type !== 'section')
    .sort((a, b) => (a.order || 0) - (b.order || 0));

  for (const field of fields) {
    known.add(field.name);
    const label = pickText(field.label, text.locale) || field.name;
    if (field.type === 'file') {
      columns.push({ header: `${label} - ${text.files}`, cell: (data) => fileCells(data[field.name])[0] });
      columns.push({ header: `${label} - ${text.size}`, cell: (data) => fileCells(data[field.name])[1] });
    } else {
      columns.push({ header: label, cell: (data) => formatValue(field, data[field.name], text) });
    }
  }

  // Keys in old responses whose field has since been removed from the form.
  const extra = [];
  for (const response of responses) {
    for (const key of Object.keys(response.data || {})) {
      if (!known.has(key) && !extra.includes(key)) extra.push(key);
    }
  }
  for (const key of extra) {
    columns.push({ header: `${key} (${text.removed})`, cell: (data) => formatValue(null, data[key], text) });
  }
  return columns;
}

function buildRows(form, responses, locale) {
  const text = { ...(HEADERS[locale] || HEADERS.tr), locale };
  const statuses = STATUS_LABELS[locale] || STATUS_LABELS.tr;
  const columns = buildColumns(form, responses, text);

  const header = [text.id, text.date, text.status, text.source, text.language, ...columns.map((column) => column.header)];
  const rows = responses.map((response) => {
    const data = response.data || {};
    return [
      String(response._id),
      formatDate(response.createdAt),
      statuses[response.status] || response.status || '',
      response.source || '',
      response.locale || '',
      ...columns.map((column) => column.cell(data))
    ];
  });
  return { rows: [header, ...rows], text };
}

function safeSlug(value) {
  return String(value || 'form').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'form';
}

async function exportResponses({ tenantId, formId, format = 'csv', filters = {}, locale = 'tr', now = new Date() }) {
  if (!['csv', 'xlsx'].includes(format)) {
    throw new FormExportError('UnsupportedFormat', 'format must be csv or xlsx');
  }
  const lang = locale === 'en' ? 'en' : 'tr';

  const form = await FormDefinition.findOne({ _id: formId, tenantId }).lean();
  if (!form) {
    throw new FormExportError('FormNotFound', 'Form not found', 404);
  }

  const query = buildQuery({ tenantId, formId: form._id, filters });
  const count = await FormResponse.countDocuments(query);
  if (count > MAX_EXPORT_ROWS) {
    throw new FormExportError(
      'ExportTooLarge',
      `This export would contain ${count} responses; narrow the date range to at most ${MAX_EXPORT_ROWS}`,
      422,
      { count, max: MAX_EXPORT_ROWS }
    );
  }

  const responses = await FormResponse.find(query)
    .sort({ createdAt: -1 })
    .select('data status source locale createdAt')
    .lean();

  const { rows, text } = buildRows(form, responses, lang);
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  const filename = `${safeSlug(form.slug)}-${text.suffix}-${stamp}.${format}`;

  const body = format === 'xlsx'
    ? spreadsheet.buildXlsx(rows, { sheetName: text.sheet })
    : spreadsheet.buildCsv(rows);

  return {
    filename,
    contentType: format === 'xlsx' ? spreadsheet.XLSX_CONTENT_TYPE : spreadsheet.CSV_CONTENT_TYPE,
    body,
    rowCount: responses.length
  };
}

module.exports = {
  MAX_EXPORT_ROWS,
  FormExportError,
  buildRows,
  exportResponses
};
