import { describe, expect, it } from 'vitest';
import { createRequire } from 'module';
import zlib from 'zlib';
const require = createRequire(import.meta.url);
const { buildCsv, buildXlsx, columnName } = require('./spreadsheetExport');

/** Read every entry of a ZIP archive through its central directory. */
function unzip(buffer) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = {};
  for (let i = 0; i < count; i += 1) {
    expect(buffer.readUInt32LE(offset)).toBe(0x02014b50);
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(start, start + compressedSize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;

    expect(data.length).toBe(size);
    expect(zlib.crc32(data)).toBe(crc);
    entries[name] = data.toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

describe('CSV export', () => {
  it('starts with a UTF-8 BOM and keeps Turkish characters', () => {
    const csv = buildCsv([['Ad'], ['Çağrı Öztürk']]);
    expect([...csv.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(csv.subarray(3).toString('utf8')).toBe('Ad\r\nÇağrı Öztürk\r\n');
  });

  it('quotes separators, quotes and line breaks', () => {
    const text = buildCsv([['a, b', 'say "hi"', 'two\nlines', 3.5, null]]).subarray(3).toString('utf8');
    expect(text).toBe('"a, b","say ""hi""","two\nlines",3.5,\r\n');
  });

  it('neutralises cells a spreadsheet would run as formulas', () => {
    const text = buildCsv([['=HYPERLINK("http://evil")', '+1', '-2', '@SUM(A1)', 'safe = text']]).subarray(3).toString('utf8');
    expect(text).toBe('"\'=HYPERLINK(""http://evil"")",\'+1,\'-2,\'@SUM(A1),safe = text\r\n');
  });
});

describe('XLSX export', () => {
  const rows = [['Ad', 'Boyut (KB)', 'Not'], ['Çağrı <Öztürk> & Co', 12.5, '=1+1'], ['', null, 'son']];
  const files = unzip(buildXlsx(rows, { sheetName: 'Yanıtlar/2026' }));

  it('is a complete Office Open XML package', () => {
    expect(Object.keys(files).sort()).toEqual([
      '[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml'
    ]);
    expect(files['xl/workbook.xml']).toContain('<sheet name="Yanıtlar 2026"');
  });

  it('writes text as inline strings and numbers as numbers', () => {
    const sheet = files['xl/worksheets/sheet1.xml'];
    expect(sheet).toContain('<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">Ad</t></is></c>');
    expect(sheet).toContain('<t xml:space="preserve">Çağrı &lt;Öztürk&gt; &amp; Co</t>');
    expect(sheet).toContain('<c r="B2"><v>12.5</v></c>');
    // A formula-looking value stays text: inline strings are never evaluated.
    expect(sheet).toContain('<c r="C2" t="inlineStr"><is><t xml:space="preserve">=1+1</t></is></c>');
    expect(sheet).not.toContain('<f>');
    expect(sheet).not.toContain('r="A3"');
    expect(sheet).toContain('state="frozen"');
  });

  it('drops characters XML cannot carry', () => {
    const sheet = unzip(buildXlsx([['a\u0000b\u0007c\td']]))['xl/worksheets/sheet1.xml'];
    expect(sheet).toContain('<t xml:space="preserve">abc\td</t>');
  });

  it('names columns past Z', () => {
    expect([0, 25, 26, 51, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'ZZ', 'AAA']);
  });
});
