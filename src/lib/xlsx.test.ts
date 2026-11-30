import { describe, expect, it } from 'vitest';
import {
  buildXlsx,
  columnName,
  crc32,
  csvToGrid,
  escapeXml,
  safeSheetName,
  sheetFromCsv,
  XLSX_MIME,
  zipStored,
  type XlsxSheet,
} from '@/lib/xlsx';

/**
 * P-213 — the workbook writer.
 *
 * A .xlsx file is a ZIP of XML parts, so these tests read the archive back with their own minimal
 * reader and assert on the parts. That is the only honest way to check a binary writer: hashing the
 * output proves nothing about whether Excel can open it. The suite watches the three things that
 * actually break in the field — entry CRCs, cell types, and the workbook / relationships /
 * content-types triple naming the same sheets in the same order.
 */

interface ZipEntryRecord {
  name: string;
  data: Uint8Array;
  crc: number;
  method: number;
}

/** Walk the central directory, then pull each entry's bytes out through its local header. */
function readZip(bytes: Uint8Array): ZipEntryRecord[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();

  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('no end-of-central-directory record');

  const count = view.getUint16(eocd + 10, true);
  if (view.getUint16(eocd + 8, true) !== count) throw new Error('EOCD disk records disagree');
  let at = view.getUint32(eocd + 16, true);
  const entries: ZipEntryRecord[] = [];

  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('bad central directory header');
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));

    if (view.getUint32(localAt, true) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const localNameLength = view.getUint16(localAt + 26, true);
    const localExtraLength = view.getUint16(localAt + 28, true);
    const start = localAt + 30 + localNameLength + localExtraLength;

    entries.push({ name, data: bytes.subarray(start, start + size), crc, method });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Every part of the package, keyed by name and decoded to text. */
function parts(bytes: Uint8Array): Map<string, string> {
  const decoder = new TextDecoder();
  return new Map(readZip(bytes).map((entry) => [entry.name, decoder.decode(entry.data)]));
}

const GRID: XlsxSheet = {
  name: 'Register',
  headerRow: 1,
  rows: [
    ['Date', 'Voucher', 'Party', 'Total'],
    ['2026-11-01', 'INV-001', 'Grand, Sons', 118000],
    ['2026-11-02', 'INV-002', 'Sharma & Co', 4500.5],
  ],
};

describe('text, columns and tab names', () => {
  it('escapes markup and drops the control characters Excel rejects', () => {
    expect(escapeXml('Sharma & Sons <the> "best"')).toBe('Sharma &amp; Sons &lt;the&gt; &quot;best&quot;');
    expect(escapeXml('line1\nline2\ttabbed')).toBe('line1\nline2\ttabbed');
    expect(escapeXml('paid\x01already\x02')).toBe('paid already ');
    expect(escapeXml('x'.repeat(40000))).toHaveLength(32767);
  });

  it('names columns the way Excel does, past Z', () => {
    expect([columnName(1), columnName(26), columnName(27), columnName(52), columnName(702), columnName(703)]).toEqual([
      'A',
      'Z',
      'AA',
      'AZ',
      'ZZ',
      'AAA',
    ]);
  });

  it('makes a tab name Excel accepts', () => {
    expect(safeSheetName('Day [Book]: 2026/11')).toBe('Day Book 2026 11');
    expect(safeSheetName("'Leading")).toBe('Leading');
    expect(safeSheetName('')).toBe('Sheet');
    expect(safeSheetName('Balance sheet and P&L for the whole year 2026-27').length).toBeLessThanOrEqual(31);
  });

  it('numbers a repeated tab instead of writing two of them', () => {
    const taken = new Set<string>();
    const first = safeSheetName('Day Book', taken);
    taken.add(first.toLowerCase());
    const second = safeSheetName('Day Book', taken);
    expect([first, second]).toEqual(['Day Book', 'Day Book 2']);
  });
});

describe('the zip layer', () => {
  it('computes the standard CRC-32 check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it('writes stored entries that read back byte for byte', () => {
    const encoder = new TextEncoder();
    const bytes = zipStored(
      [
        { name: 'a.txt', data: encoder.encode('first part') },
        { name: 'dir/b.txt', data: encoder.encode('second part with & symbols é') },
        { name: 'empty.txt', data: new Uint8Array(0) },
      ],
      new Date('2026-11-30T09:15:20Z'),
    );
    const entries = readZip(bytes);
    expect(entries.map((entry) => entry.name)).toEqual(['a.txt', 'dir/b.txt', 'empty.txt']);
    for (const entry of entries) {
      expect(entry.method).toBe(0);
      expect(entry.crc).toBe(crc32(entry.data));
    }
    expect(new TextDecoder().decode(entries[1].data)).toBe('second part with & symbols é');
    expect(entries[2].data).toHaveLength(0);
  });
});

describe('buildXlsx — the package', () => {
  const bytes = buildXlsx([GRID, { name: 'Notes', rows: [['Nothing to add']] }], {
    title: 'Nexora Books · Sales register',
    creator: 'Nexora Books',
    created: new Date('2026-11-30T09:15:20Z'),
  });
  const package_ = parts(bytes);

  it('declares every part a workbook needs', () => {
    expect([...package_.keys()].sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/app.xml',
      'docProps/core.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
  });

  it('keeps content types, relationships and the sheet list in agreement', () => {
    const types = package_.get('[Content_Types].xml') ?? '';
    expect(types).toContain('<Override PartName="/xl/worksheets/sheet1.xml"');
    expect(types).toContain('<Override PartName="/xl/worksheets/sheet2.xml"');
    expect(types).toContain('<Override PartName="/xl/styles.xml"');
    expect(types).toContain('spreadsheetml.sheet.main+xml');

    const workbook = package_.get('xl/workbook.xml') ?? '';
    expect(workbook).toContain('<sheet name="Register" sheetId="1" r:id="rId1"/>');
    expect(workbook).toContain('<sheet name="Notes" sheetId="2" r:id="rId2"/>');

    const rels = package_.get('xl/_rels/workbook.xml.rels') ?? '';
    expect(rels).toContain('Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"');
    expect(rels).toContain('Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"');
    expect(rels).toContain('Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"');

    const root = package_.get('_rels/.rels') ?? '';
    expect(root).toContain('Target="xl/workbook.xml"');
    expect(root).toContain('Target="docProps/core.xml"');
  });

  it('records who produced the file', () => {
    const core = package_.get('docProps/core.xml') ?? '';
    expect(core).toContain('<dc:title>Nexora Books · Sales register</dc:title>');
    expect(core).toContain('<dc:creator>Nexora Books</dc:creator>');
    expect(core).toContain('<dcterms:created xsi:type="dcterms:W3CDTF">2026-11-30T09:15:20Z</dcterms:created>');
    expect(package_.get('docProps/app.xml')).toContain('<Application>Nexora Books</Application>');
  });

  it('ships the number formats and the header band style', () => {
    const styles = package_.get('xl/styles.xml') ?? '';
    expect(styles).toContain('<numFmt numFmtId="164" formatCode="#,##0.00"/>');
    expect(styles).toContain('<numFmt numFmtId="165" formatCode="#,##0"/>');
    expect(styles).toContain('<cellXfs count="6">');
  });

  it('verifies the CRC stored for every entry it wrote', () => {
    for (const entry of readZip(bytes)) {
      expect(entry.crc).toBe(crc32(entry.data));
    }
  });

  it('refuses to write a workbook with nothing in it', () => {
    expect(() => buildXlsx([])).toThrow(TypeError);
  });

  it('gives a repeated sheet name its own tab', () => {
    const workbook = parts(buildXlsx([GRID, { ...GRID, name: 'Register' }])).get('xl/workbook.xml') ?? '';
    expect(workbook).toContain('<sheet name="Register" sheetId="1"');
    expect(workbook).toContain('<sheet name="Register 2" sheetId="2"');
  });

  it('names the MIME type the file is served as', () => {
    expect(XLSX_MIME).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });
});

describe('buildXlsx — the cells', () => {
  const xml = () => parts(buildXlsx([GRID])).get('xl/worksheets/sheet1.xml') ?? '';

  it('keeps figures as numbers and words as text', () => {
    expect(xml()).toContain('<c r="D2" s="5"><v>118000</v></c>');
    expect(xml()).toContain('<c r="D3" s="4"><v>4500.5</v></c>');
    expect(xml()).toContain('<c r="C2" s="0" t="inlineStr"><is><t xml:space="preserve">Grand, Sons</t></is></c>');
    // A date is left as the ISO text it is stored as, so no locale decides how it prints.
    expect(xml()).toContain('t="inlineStr"><is><t xml:space="preserve">2026-11-01</t>');
  });

  it('escapes the text a cell carries', () => {
    const one = parts(buildXlsx([{ name: 'X', rows: [['Sharma & Co <20>']] }])).get('xl/worksheets/sheet1.xml') ?? '';
    expect(one).toContain('Sharma &amp; Co &lt;20&gt;');
  });

  it('writes a formula-looking string as a string', () => {
    const one = parts(buildXlsx([{ name: 'X', rows: [['=SUM(A1:A9)']] }])).get('xl/worksheets/sheet1.xml') ?? '';
    expect(one).toContain('t="inlineStr"><is><t xml:space="preserve">=SUM(A1:A9)</t></is></c>');
    expect(one).not.toContain('<f>');
  });

  it('writes booleans as booleans and skips blank cells', () => {
    const one = parts(
      buildXlsx([{ name: 'X', rows: [[true, false, '', null, 'end']] }]),
    ).get('xl/worksheets/sheet1.xml') ?? '';
    expect(one).toContain('<c r="A1" s="0" t="b"><v>1</v></c>');
    expect(one).toContain('<c r="B1" s="0" t="b"><v>0</v></c>');
    expect(one).toContain('<c r="E1" s="0" t="inlineStr">');
    expect(one).not.toContain('<c r="C1"');
    expect(one).not.toContain('<c r="D1"');
  });

  it('styles and freezes the header row, then filters the data below it', () => {
    expect(xml()).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Date</t></is></c>');
    expect(xml()).toContain('<row r="1" ht="18" customHeight="1">');
    expect(xml()).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(xml()).toContain('<autoFilter ref="A1:D3"/>');
    expect(xml()).toContain('<dimension ref="A1:D3"/>');
  });

  it('pushes the header down one line when the sheet carries a title', () => {
    const titled =
      parts(
        buildXlsx([{ ...GRID, title: 'Nexora Books · Sales register', note: 'Prepared 30 Nov 2026, not a portal file.' }]),
      ).get('xl/worksheets/sheet1.xml') ?? '';
    expect(titled).toContain('<c r="A1" s="2" t="inlineStr"><is><t xml:space="preserve">Nexora Books · Sales register</t>');
    expect(titled).toContain('<pane ySplit="2" topLeftCell="A3"');
    expect(titled).toContain('<autoFilter ref="A2:D4"/>');
    // The note sits two rows past the last data row and never inside the filter range.
    expect(titled).toContain('<c r="A6" s="3" t="inlineStr">');
    expect(titled).toContain('<dimension ref="A1:D6"/>');
  });

  it('sizes a column to its content unless told otherwise', () => {
    // 'Date' / '2026-11-01' → the longest entry plus two characters of padding.
    expect(xml()).toContain('<col min="1" max="1" width="12" customWidth="1"/>');
    const fixed =
      parts(buildXlsx([{ ...GRID, widths: [10, 12, 30, 14] }])).get('xl/worksheets/sheet1.xml') ?? '';
    expect(fixed).toContain('<col min="3" max="3" width="30" customWidth="1"/>');
  });

  it('leaves the filter off a headerless grid', () => {
    const raw = parts(buildXlsx([{ name: 'Log', rows: [['a', 1], ['b', 2]] }])).get('xl/worksheets/sheet1.xml') ?? '';
    expect(raw).not.toContain('autoFilter');
    expect(raw).not.toContain('state="frozen"');
  });

  it('holds a full year of vouchers', () => {
    const rows: (string | number)[][] = [['Voucher', 'Amount']];
    for (let i = 1; i <= 5000; i += 1) rows.push([`INV-${i}`, i * 10.5]);
    const big = parts(buildXlsx([{ name: 'Day Book', headerRow: 1, rows }])).get('xl/worksheets/sheet1.xml') ?? '';
    expect(big).toContain('<dimension ref="A1:B5001"/>');
    expect(big).toContain('<autoFilter ref="A1:B5001"/>');
    // 5000 × 10.5 lands on a whole rupee, so it gets the #,##0 style; the row above it does not.
    expect(big).toContain('<c r="B5001" s="5"><v>52500</v></c>');
    expect(big).toContain('<c r="B5000" s="4"><v>52489.5</v></c>');
  });
});

describe('reading an existing CSV into a sheet', () => {
  it('splits quoted fields and doubled quotes', () => {
    expect(csvToGrid('Party,Amount\n"Grand, Sons",118000\n"he said ""hi""",500')).toEqual([
      ['Party', 'Amount'],
      ['Grand, Sons', 118000],
      ['he said "hi"', 500],
    ]);
  });

  it('survives CRLF line endings and a trailing newline', () => {
    expect(csvToGrid('a,b\r\nc,d\r\n')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('re-types plain figures and leaves code-like text alone', () => {
    expect(csvToGrid('V,GSTIN,Rate,Text\n007,27AABCU9603R1ZX,18.00,INV/2026/01')).toEqual([
      ['V', 'GSTIN', 'Rate', 'Text'],
      ['007', '27AABCU9603R1ZX', 18, 'INV/2026/01'],
    ]);
  });

  it('carries the header position and the caption through', () => {
    const sheet = sheetFromCsv('BRS', 'a,b\n1,2', { title: 'Bank statement', note: 'imported' });
    expect(sheet).toEqual({
      name: 'BRS',
      rows: [
        ['a', 'b'],
        [1, 2],
      ],
      headerRow: 1,
      title: 'Bank statement',
      note: 'imported',
    });
  });

  it('turns a CSV export straight into an openable workbook', () => {
    const csv = ['Date,Party,Taxable', '2026-11-01,"Grand, Sons",100000'].join('\n');
    const bytes = buildXlsx([sheetFromCsv('Register', csv)], { creator: 'Nexora Books' });
    const xml = parts(bytes).get('xl/worksheets/sheet1.xml') ?? '';
    expect(xml).toContain('<sheetView workbookViewId="0"><pane ySplit="1"');
    expect(xml).toContain('<c r="C2" s="5"><v>100000</v></c>');
    expect(xml).toContain('Grand, Sons');
  });
});
