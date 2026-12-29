import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

const { FormDefinition, FormResponse } = require('@contexthub/common');
const exporter = require('./formResponseExportService');

const tenantId = '64b000000000000000000001';
const formId = '64b0000000000000000000f1';
const form = {
  _id: formId,
  slug: 'is-basvurusu',
  fields: [
    { id: 's', name: 'intro', type: 'section', order: 0 },
    { id: 'n', name: 'fullName', type: 'text', label: { tr: 'Ad Soyad', en: 'Full name' }, order: 1 },
    {
      id: 'p', name: 'position', type: 'select', label: { tr: 'Pozisyon' }, order: 2,
      options: [{ value: 'dev', label: { tr: 'Geliştirici', en: 'Developer' } }]
    },
    {
      id: 'c', name: 'skills', type: 'checkbox', label: { tr: 'Yetenekler' }, order: 3,
      options: [{ value: 'js', label: { tr: 'JavaScript' } }, { value: 'go', label: { tr: 'Go' } }]
    },
    { id: 'f', name: 'cv', type: 'file', label: { tr: 'Özgeçmiş' }, order: 4 },
    { id: 'k', name: 'kvkk', type: 'checkbox', label: 'KVKK onayı', order: 5 }
  ]
};
const responses = [
  {
    _id: 'r1',
    createdAt: new Date('2026-11-18T09:30:00Z'),
    status: 'processed',
    source: 'api',
    locale: 'tr',
    data: {
      fullName: '=cmd|calc',
      position: 'dev',
      skills: ['js', 'go'],
      cv: [{ uploadId: 'u1', filename: 'cv.pdf', size: 2048, mimeType: 'application/pdf' },
        { uploadId: 'u2', filename: 'diploma.jpg', size: 1024, mimeType: 'image/jpeg' }],
      kvkk: true,
      oldField: 'eski değer'
    }
  },
  { _id: 'r2', createdAt: new Date('2026-11-17T08:00:00Z'), status: 'pending', source: 'api', locale: 'en', data: { fullName: 'Ada' } }
];

let find;

beforeEach(() => {
  vi.spyOn(FormDefinition, 'findOne').mockReturnValue({ lean: async () => form });
  vi.spyOn(FormResponse, 'countDocuments').mockResolvedValue(responses.length);
  find = vi.spyOn(FormResponse, 'find').mockReturnValue({
    sort: () => ({ select: () => ({ lean: async () => responses }) })
  });
});

afterEach(() => vi.restoreAllMocks());

describe('form response export', () => {
  it('lays out one column per field, with files by name and size', () => {
    const { rows } = exporter.buildRows(form, responses, 'tr');
    expect(rows[0]).toEqual([
      'Yanıt ID', 'Gönderim Tarihi (UTC)', 'Durum', 'Kaynak', 'Dil',
      'Ad Soyad', 'Pozisyon', 'Yetenekler', 'Özgeçmiş - dosyalar', 'Özgeçmiş - toplam boyut (KB)', 'KVKK onayı',
      'oldField (Silinmiş alan)'
    ]);
    expect(rows[1]).toEqual([
      'r1', '2026-11-18 09:30:00', 'İşlendi', 'api', 'tr',
      '=cmd|calc', 'Geliştirici', 'JavaScript; Go', 'cv.pdf; diploma.jpg', 3, 'Evet', 'eski değer'
    ]);
    expect(rows[2]).toEqual(['r2', '2026-11-17 08:00:00', 'Beklemede', 'api', 'en', 'Ada', '', '', '', '', '', '']);
  });

  it('uses English headers and labels on request', () => {
    const { rows } = exporter.buildRows(form, responses, 'en');
    expect(rows[0].slice(0, 6)).toEqual(['Response ID', 'Submitted at (UTC)', 'Status', 'Source', 'Locale', 'Full name']);
    expect(rows[1][6]).toBe('Developer');
    expect(rows[1][2]).toBe('Processed');
  });

  it('never includes file links', () => {
    const { rows } = exporter.buildRows(form, [{
      ...responses[0],
      data: { cv: [{ uploadId: 'u1', filename: 'cv.pdf', size: 1, url: 'https://secret.example/x' }] }
    }], 'tr');
    expect(JSON.stringify(rows)).not.toContain('secret.example');
  });

  it('applies the list filters and builds a CSV with a safe file name', async () => {
    const result = await exporter.exportResponses({
      tenantId, formId, format: 'csv',
      filters: { status: 'processed', startDate: '2026-11-01T00:00:00Z', endDate: '2026-11-30T23:59:59Z' },
      now: new Date('2026-11-19T10:00:00Z')
    });

    expect(FormDefinition.findOne).toHaveBeenCalledWith({ _id: formId, tenantId });
    expect(find.mock.calls[0][0]).toEqual({
      tenantId, formId, status: 'processed',
      createdAt: { $gte: new Date('2026-11-01T00:00:00Z'), $lte: new Date('2026-11-30T23:59:59Z') }
    });
    expect(result).toMatchObject({ filename: 'is-basvurusu-yanitlar-20261119.csv', contentType: 'text/csv; charset=utf-8', rowCount: 2 });
    const text = result.body.subarray(3).toString('utf8');
    expect(text.split('\r\n')[1]).toContain(",'=cmd|calc,");
  });

  it('builds an XLSX package', async () => {
    const result = await exporter.exportResponses({ tenantId, formId, format: 'xlsx', locale: 'en', now: new Date('2026-11-19T10:00:00Z') });
    expect(result.filename).toBe('is-basvurusu-responses-20261119.xlsx');
    expect(result.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(result.body.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  });

  it('refuses exports beyond the row limit instead of truncating them', async () => {
    FormResponse.countDocuments.mockResolvedValue(exporter.MAX_EXPORT_ROWS + 1);
    await expect(exporter.exportResponses({ tenantId, formId })).rejects.toMatchObject({
      code: 'ExportTooLarge', statusCode: 422, details: { count: exporter.MAX_EXPORT_ROWS + 1, max: exporter.MAX_EXPORT_ROWS }
    });
    expect(find).not.toHaveBeenCalled();
  });

  it('reports unknown forms and formats', async () => {
    FormDefinition.findOne.mockReturnValue({ lean: async () => null });
    await expect(exporter.exportResponses({ tenantId, formId })).rejects.toMatchObject({ code: 'FormNotFound', statusCode: 404 });
    await expect(exporter.exportResponses({ tenantId, formId, format: 'pdf' })).rejects.toMatchObject({ code: 'UnsupportedFormat' });
  });
});
