/**
 * P-213 — a real .xlsx workbook writer, with no dependency.
 *
 * Every export in this app used to end in `downloadText(…, csv)`. That opens in Excel, but Excel
 * then runs the file through its text importer: leading zeros vanish from GSTIN-like codes, the
 * ₹ column arrives as text, the date column follows the operator's regional settings, and nothing
 * about the sheet survives the close. A CA who mails that file back has a spreadsheet, not a
 * report. This module writes the Office Open XML package Excel actually reads.
 *
 * The package is a ZIP of XML parts. The archive entries are written *stored* (method 0) rather
 * than deflated, on purpose: `DeflateRaw` is not available synchronously in a browser, and a
 * report of a few thousand rows is a few hundred kilobytes either way. Stored entries are the one
 * compression method every ZIP reader is required to support, so Excel, LibreOffice, Numbers and
 * `openpyxl` all open the result.
 *
 * Cells keep their type. A number goes in as `<c><v>` and is styled `#,##0.00` or `#,##0` so
 * Indian reporting reads with lakh/group separators; text goes in as `inlineStr`, which needs no
 * shared-string table to be maintained; a boolean goes in as `t="b"`. Nothing is pre-formatted
 * with `formatINR` — the rupee symbol belongs to the display, and putting it in the cell would turn
 * the figure back into text.
 */

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type XlsxCell = string | number | boolean | null | undefined;

export interface XlsxSheet {
  /** Tab name. Clipped to 31 characters and stripped of the five characters Excel forbids. */
  name: string;
  /** Grid, top row first. Ragged rows are allowed; a short row simply stops early. */
  rows: XlsxCell[][];
  /** 1-based row number of the column header, styled and frozen. Omit for a headerless grid. */
  headerRow?: number;
  /** Column widths in characters, index 0 = column A. Estimated from the content when omitted. */
  widths?: number[];
  /** Turn on Excel's autofilter across the header row. Defaults to true when `headerRow` is set. */
  filter?: boolean;
  /** Bold line 1 — "Nexora Books · Sales register". `headerRow` shifts down by one to match. */
  title?: string;
  /** Italic grey line after the table. This is where the provenance note belongs. */
  note?: string;
}

export interface XlsxMeta {
  title?: string;
  subject?: string;
  /** Written as the document creator and the last-modified-by author. */
  creator?: string;
  /** Stamped into the archive entries and the core properties. Defaults to now. */
  created?: Date;
}

/** Cell styles, matching the `cellXfs` block written by {@link stylesXml}. */
const STYLE = {
  body: 0,
  header: 1,
  title: 2,
  note: 3,
  amount: 4,
  whole: 5,
} as const;

const HEADER_FILL = 'FFEDF2F9';
const HEADER_RULE = 'FF9AA5B1';

/* ------------------------------------------------------------------ text ---- */

/**
 * XML-escape a cell, and drop the control characters that are illegal in OOXML. Excel shows a
 * repair prompt for a stray 0x01 rather than failing quietly, which matters because the text this
 * writer receives comes from typed narration and from imported files.
 */
export function escapeXml(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 9 || code === 10 || code === 13) {
      out += ch;
    } else if (
      code < 32 ||
      (code >= 127 && code <= 159) ||
      code === 0xfffe ||
      code === 0xffff ||
      code > 0x10ffff
    ) {
      out += ' ';
    } else if (ch === '&') {
      out += '&amp;';
    } else if (ch === '<') {
      out += '&lt;';
    } else if (ch === '>') {
      out += '&gt;';
    } else if (ch === '"') {
      out += '&quot;';
    } else {
      out += ch;
    }
  }
  // Excel refuses a literal longer than 32,767 characters.
  return out.length > 32767 ? out.slice(0, 32767) : out;
}

/** Column number (1-based) to its Excel letter: 1 → A, 27 → AA. */
export function columnName(index: number): string {
  let n = index;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * A tab name Excel accepts: no `[ ] : * ? / \`, at most 31 characters, never empty, never starting
 * or ending with an apostrophe. Two sheets called "Day Book" become "Day Book" and "Day Book 2".
 */
export function safeSheetName(raw: string, taken: Set<string> = new Set()): string {
  let base = (raw ?? '')
    .replace(/[[\]:*?/\\]/g, ' ')
    .replace(/^'+|'+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31);
  if (!base) base = 'Sheet';
  let name = base;
  let n = 2;
  while (taken.has(name.toLowerCase())) {
    const suffix = ` ${n}`;
    name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    n += 1;
  }
  return name;
}

/* ------------------------------------------------------------------- zip ---- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function dosStamp(when: Date): { time: number; date: number } {
  const year = Math.max(1980, when.getFullYear());
  return {
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
  };
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** Minimal ZIP archive writer, stored entries only. Exported for the test's own reader. */
export function zipStored(entries: ZipEntry[], when: Date = new Date()): Uint8Array {
  const encoder = new TextEncoder();
  const { time, date } = dosStamp(when);
  const body: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed to extract
    lv.setUint16(6, 0x0800, true); // bit 11 — the entry name is UTF-8
    lv.setUint16(8, 0, true); // method 0 — stored
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true); // no extra field
    local.set(name, 30);
    body.push(local, entry.data);

    const head = new Uint8Array(46 + name.length);
    const hv = new DataView(head.buffer);
    hv.setUint32(0, 0x02014b50, true);
    hv.setUint16(4, 20, true); // made by: 2.0, DOS compatibility
    hv.setUint16(6, 20, true);
    hv.setUint16(8, 0x0800, true);
    hv.setUint16(10, 0, true);
    hv.setUint16(12, time, true);
    hv.setUint16(14, date, true);
    hv.setUint32(16, crc, true);
    hv.setUint32(20, size, true);
    hv.setUint32(24, size, true);
    hv.setUint16(28, name.length, true);
    hv.setUint32(42, offset, true);
    head.set(name, 46);
    central.push(head);

    offset += local.length + size;
  }

  const directory = concat(central);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, directory.length, true);
  ev.setUint32(16, offset, true);

  return concat([...body, directory, end]);
}

/* ------------------------------------------------------------ xml parts ---- */

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function stylesXml(): string {
  return [
    XML_DECL,
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<numFmts count="2">',
    '<numFmt numFmtId="164" formatCode="#,##0.00"/>',
    '<numFmt numFmtId="165" formatCode="#,##0"/>',
    '</numFmts>',
    '<fonts count="4">',
    '<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>',
    '<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>',
    '<font><b/><sz val="13"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>',
    '<font><i/><sz val="9"/><color rgb="FF666666"/><name val="Calibri"/><family val="2"/></font>',
    '</fonts>',
    '<fills count="3">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    `<fill><patternFill patternType="solid"><fgColor rgb="${HEADER_FILL}"/><bgColor indexed="64"/></patternFill></fill>`,
    '</fills>',
    '<borders count="2">',
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    `<border><left/><right/><top/><bottom style="thin"><color rgb="${HEADER_RULE}"/></bottom><diagonal/></border>`,
    '</borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="6">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '</styleSheet>',
  ].join('');
}

/** One `<c>` element, or an empty string for a cell with nothing in it. */
function cellXml(ref: string, value: XlsxCell, style: number): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return `<c r="${ref}" s="${style}"><v>0</v></c>`;
    const numStyle = Number.isInteger(value) ? STYLE.whole : STYLE.amount;
    return `<c r="${ref}" s="${numStyle}"><v>${value}</v></c>`;
  }
  if (typeof value === 'boolean') {
    return `<c r="${ref}" s="${style}" t="b"><v>${value ? 1 : 0}</v></c>`;
  }
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(
    String(value),
  )}</t></is></c>`;
}

function estimateWidths(rows: XlsxCell[][]): number[] {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      const length =
        typeof cell === 'number'
          ? String(Math.round(cell * 100) / 100).length + 2
          : typeof cell === 'string'
            ? Math.max(...cell.split('\n').map((line) => line.length))
            : 0;
      widths[index] = Math.min(48, Math.max(widths[index] ?? 0, length + 2));
    });
  }
  return widths.map((width) => (width < 8 ? 8 : width));
}

function sheetXml(sheet: XlsxSheet): string {
  const widths = sheet.widths?.length ? sheet.widths : estimateWidths(sheet.rows);
  // The title is line 1, so the header the caller named moves down one. Everything downstream
  // works on the finished grid, which is why the shift happens here and nowhere else.
  const shift = sheet.title ? 1 : 0;
  const headerRow = sheet.headerRow && sheet.headerRow > 0 ? sheet.headerRow + shift : 0;

  const grid: { cells: XlsxCell[]; style: number }[] = [];
  if (sheet.title) grid.push({ cells: [sheet.title], style: STYLE.title });
  for (const row of sheet.rows) {
    grid.push({ cells: row, style: STYLE.body });
  }
  if (sheet.note) {
    grid.push({ cells: [], style: STYLE.body });
    grid.push({ cells: [sheet.note], style: STYLE.note });
  }
  const styled = grid.map((row, index) =>
    headerRow > 0 && index + 1 === headerRow ? { ...row, style: STYLE.header } : row,
  );

  const maxCol = styled.reduce((max, row) => Math.max(max, row.cells.length), 1);
  const lastRef = `${columnName(Math.max(maxCol, 1))}${Math.max(styled.length, 1)}`;
  // The filter must stop where the data stops, or Excel offers the note line as a filter row.
  const dataEnd = shift + sheet.rows.length;

  const parts: string[] = [
    XML_DECL,
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<dimension ref="A1:${lastRef}"/>`,
    '<sheetViews><sheetView workbookViewId="0"',
  ];
  // Freeze the header band so a 5,000-row register still names its columns at the bottom.
  if (headerRow) {
    parts.push(
      `><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/>`,
    );
  } else {
    parts.push('>');
  }
  parts.push('</sheetView></sheetViews>');
  parts.push('<sheetFormatPr defaultRowHeight="15"/>');

  if (widths.length) {
    parts.push('<cols>');
    widths.forEach((width, index) => {
      const col = index + 1;
      parts.push(`<col min="${col}" max="${col}" width="${width}" customWidth="1"/>`);
    });
    parts.push('</cols>');
  }

  parts.push('<sheetData>');
  styled.forEach((row, rowIndex) => {
    const rowNum = rowIndex + 1;
    const cells: string[] = [];
    row.cells.forEach((cell, colIndex) => {
      const xml = cellXml(`${columnName(colIndex + 1)}${rowNum}`, cell, row.style);
      if (xml) cells.push(xml);
    });
    parts.push(
      row.style === STYLE.header
        ? `<row r="${rowNum}" ht="18" customHeight="1">${cells.join('')}</row>`
        : `<row r="${rowNum}">${cells.join('')}</row>`,
    );
  });
  parts.push('</sheetData>');

  if (headerRow > 0 && (sheet.filter ?? true) && dataEnd > headerRow) {
    parts.push(`<autoFilter ref="A${headerRow}:${columnName(Math.max(maxCol, 1))}${dataEnd}"/>`);
  }
  // Page margins are one of the few elements Excel expects after sheetData; giving them real
  // values keeps a 20-column register from printing as a landscape poster.
  parts.push('<pageMargins left="0.4" right="0.4" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>');
  parts.push('</worksheet>');
  return parts.join('');
}

function workbookXml(sheets: { name: string; sheetId: number }[]): string {
  return [
    XML_DECL,
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<fileVersion appName="Nexora Books"/>',
    '<bookViews><workbookView activeTab="0" windowWidth="20000" windowHeight="12000"/></bookViews>',
    '<sheets>',
    ...sheets.map((sheet) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${sheet.sheetId}" r:id="rId${sheet.sheetId}"/>`),
    '</sheets>',
    '<calcPr calcId="0" fullCalcOnLoad="1"/>',
    '</workbook>',
  ].join('');
}

function workbookRelsXml(count: number): string {
  const rels: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    rels.push(
      `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`,
    );
  }
  rels.push(
    `<Relationship Id="rId${count + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  );
  return [
    XML_DECL,
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ...rels,
    '</Relationships>',
  ].join('');
}

function rootRelsXml(): string {
  return [
    XML_DECL,
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>',
    '</Relationships>',
  ].join('');
}

function contentTypesXml(count: number): string {
  const overrides: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    overrides.push(
      `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    );
  }
  return [
    XML_DECL,
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    ...overrides,
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    '</Types>',
  ].join('');
}

function iso(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(
    2,
    '0',
  )}:${String(d.getUTCSeconds()).padStart(2, '0')}Z`;
}

function coreXml(meta: XlsxMeta, when: Date): string {
  const creator = escapeXml(meta.creator ?? 'Nexora Books');
  return [
    XML_DECL,
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `<dc:title>${escapeXml(meta.title ?? 'Nexora Books report')}</dc:title>`,
    `<dc:subject>${escapeXml(meta.subject ?? '')}</dc:subject>`,
    `<dc:creator>${creator}</dc:creator>`,
    `<cp:lastModifiedBy>${creator}</cp:lastModifiedBy>`,
    `<dcterms:created xsi:type="dcterms:W3CDTF">${iso(when)}</dcterms:created>`,
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${iso(when)}</dcterms:modified>`,
    '</cp:coreProperties>',
  ].join('');
}

function appXml(sheets: { name: string }[]): string {
  return [
    XML_DECL,
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">',
    '<Application>Nexora Books</Application>',
    '<DocSecurity>0</DocSecurity>',
    `<Company>${escapeXml(sheets.length === 1 ? sheets[0].name : 'Nexora Books')}</Company>`,
    '</Properties>',
  ].join('');
}

/* ------------------------------------------------------------------ api ---- */

/**
 * Write the workbook. Returns the finished file bytes — the caller wraps them in a Blob, because
 * this module stays free of the DOM so it can be unit-tested.
 */
export function buildXlsx(sheets: XlsxSheet[], meta: XlsxMeta = {}): Uint8Array {
  const usable = sheets.filter((sheet) => sheet && Array.isArray(sheet.rows));
  if (!usable.length) throw new TypeError('buildXlsx needs at least one sheet');

  const when = meta.created ?? new Date();
  const encoder = new TextEncoder();
  const text = (value: string) => encoder.encode(value);

  // Names are sanitised in order so the dedupe sees every tab already handed out.
  const seen = new Set<string>();
  const named = usable.map((sheet, index) => {
    const name = safeSheetName(sheet.name || `Sheet${index + 1}`, seen);
    seen.add(name.toLowerCase());
    return { ...sheet, name, sheetId: index + 1 };
  });

  const entries: ZipEntry[] = [
    { name: '[Content_Types].xml', data: text(contentTypesXml(named.length)) },
    { name: '_rels/.rels', data: text(rootRelsXml()) },
    { name: 'docProps/core.xml', data: text(coreXml(meta, when)) },
    { name: 'docProps/app.xml', data: text(appXml(named)) },
    { name: 'xl/workbook.xml', data: text(workbookXml(named)) },
    { name: 'xl/_rels/workbook.xml.rels', data: text(workbookRelsXml(named.length)) },
    { name: 'xl/styles.xml', data: text(stylesXml()) },
    ...named.map((sheet, index) => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: text(sheetXml({ ...sheet, headerRow: sheet.headerRow })),
    })),
  ];

  return zipStored(entries, when);
}

/** Split one CSV export back into a grid, so an existing `toCsv` call site can also write xlsx. */
export function csvToGrid(text: string): XlsxCell[][] {
  const rows: XlsxCell[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const pushField = () => {
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      pushField();
    } else if (ch === '\n') {
      pushRow();
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length) pushRow();
  // A CSV grid is text by construction. Numbers are re-typed here so an Excel sheet built from an
  // existing CSV string still gets real figures. A leading zero is the one pattern that stays
  // text — '007' and '05-11' style codes lose their padding the moment Excel sees a number.
  return rows.map((cells) =>
    cells.map((cell) => {
      if (typeof cell !== 'string' || cell === '' || !/^-?(0|[1-9]\d*)(\.\d+)?$/.test(cell)) return cell;
      const value = Number(cell);
      return Number.isFinite(value) ? value : cell;
    }),
  );
}

/** Build one sheet from a CSV string, so an existing `toCsv` call site can also write xlsx. */
export function sheetFromCsv(
  name: string,
  text: string,
  opts: { headerRow?: number; title?: string; note?: string } = {},
): XlsxSheet {
  return { name, rows: csvToGrid(text), headerRow: opts.headerRow ?? 1, title: opts.title, note: opts.note };
}
