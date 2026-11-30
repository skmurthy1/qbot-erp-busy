import { describe, expect, it } from 'vitest';
import { createSeedState } from '@/services/seed';
import { reducer } from '@/state/reducer';
import { emptyDataset } from '@/lib/dataset';
import { gstr2bMatching } from '@/lib/gstReturns';
import { sectionForEntry } from '@/lib/gstReconcile';
import type { Gstr2bEntry, Voucher } from '@/types/erp';
import {
  docTypeFor,
  gstr2bGstinNotice,
  gstr2bImportSummary,
  isAmendedSection,
  isSelfAssessed,
  parse2bAmount,
  parse2bDate,
  parseGstr2b,
  parseGstr2bCsv,
  parseGstr2bJson,
  periodBounds,
  periodLabel,
  planGstr2bImport,
  sectionLabel,
} from '@/lib/gstr2bImport';

/**
 * P-125 — the GSTR-2B importer.
 *
 * The statement is a downloaded file, so the fixtures below are transcriptions of the
 * shapes the portal and the GSP APIs actually return rather than inventions: the static
 * file with `invoiceDetails` tables, the supplier-grouped file with `ctin` and `inv[]`,
 * and a header-driven CSV re-saved from the portal's Excel download. Where a rule comes
 * from the return rather than from the file — bills of entry are self-assessed, cess is
 * part of the credit, a re-import covers one month — the test states it as a number so
 * a later change is deliberate.
 */

const TODAY = '2026-11-30';

/** The GSTN static-INFO download: one array of documents per portal table. */
const PORTAL_FILE = JSON.stringify({
  gstin: '29AABCS1234A1Z9',
  rtnprd: '112026',
  filingDate: '14-11-2026',
  invoiceDetails: {
    B2B: [
      {
        gstin: '29AAACG5678B1Z2',
        suprdn: 'Grand Textiles',
        inum: 'GR-204',
        dt: '02-11-2026',
        val: 118000,
        txval: 100000,
        camt: 4500,
        samt: 4500,
        iamt: 0,
        csamt: 1000,
        pos: '29',
      },
    ],
    IMPG: [{ inum: 'BOE/4471/0012', dt: '09-11-2026', txval: 250000, iamt: 45000, rchrg: 'N' }],
    CDNR: [
      {
        gstin: '29AAACG5678B1Z2',
        inum: 'CD/18',
        dt: '20-11-2026',
        txval: 20000,
        camt: 900,
        samt: 900,
      },
    ],
    B2BA: [
      {
        gstin: '29AAACP9876Q1Z3',
        inum: 'P-118',
        dt: '15-11-2026',
        txval: 40000,
        camt: 1800,
        samt: 1800,
        amdnf: { oxamt: 40000 },
      },
    ],
    NI: [
      { gstin: '29AAACG5678B1Z2', inum: 'EX-9', dt: '11-11-2026', txval: 15000, camt: 0, samt: 0, iamt: 0 },
    ],
  },
});

/** The GSP variant: the supplier GSTIN sits on the parent, documents hang off `inv[]`. */
const GSP_FILE = JSON.stringify({
  data: {
    data: {
      gstin: '29AABCS1234A1Z9',
      rtnprd: '112026',
      B2B: [
        {
          ctin: '29AAACG5678B1Z2',
          suprdn: 'Grand Textiles',
          inv: [
            { inum: 'GR-204', idt: '02-11-2026', txval: 100000, camt: 4500, samt: 4500 },
            { inum: 'GR-211', idt: '18-11-2026', txval: 50000, iamt: 9000 },
          ],
        },
      ],
    },
  },
});

const PORTAL_CSV = [
  'GSTIN of Supplier,Supplier Name,Invoice Number,Invoice Date,Invoice Value,Taxable Value,Integrated Tax,Central Tax,State Tax,Cess and State Cess,Table,Reverse Charge,ITC Available',
  '29AAACG5678B1Z2,"Grand, Sons",GR-204,02-11-2026,118000,100000,0,4500,4500,1000,B2B,N,Y',
  '29AAACP9876Q1Z3,Prime Alloys,P-118,05-11-2026,47200,40000,0,1800,1800,0,B2B,N,Y',
].join('\n');

describe('the portal tables', () => {
  it('names a table the way the 2B dropdown does', () => {
    expect(sectionLabel('IMPG')).toContain('bill of entry');
    expect(sectionLabel('ISD')).toContain('input service distributor');
  });

  it('keeps an unknown table rather than dropping the row', () => {
    expect(sectionLabel('XYZ')).toBe('XYZ — as reported in the statement');
  });

  it('knows which tables leave the tax for the recipient to assess', () => {
    expect(isSelfAssessed('IMPG')).toBe(true);
    expect(isSelfAssessed('ECO')).toBe(true);
    expect(isSelfAssessed('B2B')).toBe(false);
    expect(isSelfAssessed('CDNR')).toBe(false);
  });

  it('types a document by the table it arrived in', () => {
    expect(docTypeFor('IMPG')).toBe('bill_of_entry');
    expect(docTypeFor('IMPGSEZ')).toBe('bill_of_entry');
    expect(docTypeFor('ECO')).toBe('eco_document');
    expect(docTypeFor('CDNR')).toBe('note');
    expect(docTypeFor('ISD')).toBe('isd');
    expect(docTypeFor('NI')).toBe('nil');
    expect(docTypeFor('B2B')).toBe('invoice');
    expect(docTypeFor('B2B', true)).toBe('rcm_invoice');
  });

  it('reads an amendment table by its trailing A', () => {
    expect(isAmendedSection('B2BA')).toBe(true);
    expect(isAmendedSection('CDNRA')).toBe(true);
    expect(isAmendedSection('B2B')).toBe(false);
    // IMPGSEZ ends in a Z, and B2CL keeps its digits out of the way.
    expect(isAmendedSection('IMPGSEZ')).toBe(false);
    expect(isAmendedSection('B2CL')).toBe(false);
  });
});

describe('periods, dates and amounts as the file prints them', () => {
  it('turns MMYYYY into the month the operator reads', () => {
    expect(periodLabel('112026')).toBe('November 2026');
    expect(periodLabel('202611')).toBe('November 2026');
    expect(periodLabel('2026-11')).toBe('November 2026');
    expect(periodLabel('  ')).toBe('');
    expect(periodLabel('abcd')).toBe('abcd');
  });

  it('bounds a return period to its own calendar month', () => {
    expect(periodBounds('112026')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(periodBounds('2026-11')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(periodBounds('022028')?.to).toBe('2028-02-29');
    expect(periodBounds('132026')).toBeNull();
    expect(periodBounds('')).toBeNull();
  });

  it('reads every date style a 2B export carries', () => {
    expect(parse2bDate('2026-11-02')).toBe('2026-11-02');
    expect(parse2bDate('02-11-2026')).toBe('2026-11-02');
    expect(parse2bDate('02/11/2026')).toBe('2026-11-02');
    expect(parse2bDate('02-Apr-2026')).toBe('2026-04-02');
    // Day-first is the portal convention, so an unambiguous 25th settles the order.
    expect(parse2bDate('25-04-26')).toBe('2026-04-25');
    expect(parse2bDate('last tuesday')).toBeNull();
    expect(parse2bDate('')).toBeNull();
    expect(parse2bDate(undefined)).toBeNull();
  });

  it('strips the separators an Excel re-save leaves behind', () => {
    expect(parse2bAmount('1,18,000.50')).toBe(118000.5);
    expect(parse2bAmount('₹4500')).toBe(4500);
    expect(parse2bAmount(-900)).toBe(-900);
    expect(parse2bAmount('')).toBe(0);
    expect(parse2bAmount(null)).toBe(0);
  });
});

describe('the GSTN static-INFO file', () => {
  const result = parseGstr2bJson(PORTAL_FILE);

  it('reads the header the statement carries', () => {
    expect(result.ok).toBe(true);
    expect(result.source).toBe('json');
    expect(result.recipientGstin).toBe('29AABCS1234A1Z9');
    expect(result.period).toBe('112026');
    expect(result.periodLabel).toBe('November 2026');
    expect(result.filingDate).toBe('14-11-2026');
    expect(result.skipped).toBe(0);
  });

  it('keeps one row per document and buckets them by portal table', () => {
    expect(result.totals.count).toBe(5);
    expect(result.sections.map((bucket) => bucket.key)).toEqual(['IMPG', 'B2B', 'B2BA', 'CDNR', 'NI']);
    expect(result.sections[0]).toMatchObject({ count: 1, taxable: 250000, tax: 45000 });
  });

  it('adds the heads up, cess included', () => {
    expect(result.totals).toMatchObject({
      taxable: 425000,
      igst: 45000,
      cgst: 7200,
      sgst: 7200,
      cess: 1000,
      tax: 60400,
      itcAvailable: 60400,
      itcBlocked: 0,
    });
  });

  it('carries the flags the matcher needs, not just the money', () => {
    const byNumber = new Map(result.drafts.map((draft) => [draft.invoiceNumber, draft]));
    expect(byNumber.get('GR-204')).toMatchObject({
      section: 'B2B',
      supplierGstin: '29AAACG5678B1Z2',
      supplierName: 'Grand Textiles',
      docType: 'invoice',
      cess: 1000,
      total: 118000,
      placeOfSupply: '29',
      reverseCharge: false,
    });
    // A bill of entry has no supplier GSTIN in the file; the name falls back so the row is legible.
    expect(byNumber.get('BOE/4471/0012')).toMatchObject({
      supplierGstin: '',
      supplierName: 'Customs / self-assessed',
      docType: 'bill_of_entry',
    });
    expect(byNumber.get('CD/18')).toMatchObject({ taxable: 20000, docType: 'note' });
    expect(byNumber.get('P-118')?.amended).toBe(true);
    expect(byNumber.get('EX-9')?.docType).toBe('nil');
  });
});

describe('the supplier-grouped GSP file', () => {
  const result = parseGstr2bJson(GSP_FILE);

  it('walks the data/data envelope and inherits the supplier from the parent', () => {
    expect(result.ok).toBe(true);
    expect(result.totals.count).toBe(2);
    expect(result.drafts.every((draft) => draft.supplierGstin === '29AAACG5678B1Z2')).toBe(true);
    expect(result.drafts.map((draft) => draft.invoiceNumber)).toEqual(['GR-204', 'GR-211']);
    expect(result.drafts[1]).toMatchObject({ igst: 9000, taxable: 50000, date: '2026-11-18' });
  });

  it('reads the header off the inner node', () => {
    expect(result.recipientGstin).toBe('29AABCS1234A1Z9');
    expect(result.periodLabel).toBe('November 2026');
  });
});

describe('rows the statement does not spell out', () => {
  it('sums line-level tax when a document only carries itms', () => {
    const result = parseGstr2bJson(
      JSON.stringify({
        invoiceDetails: {
          B2B: [
            {
              gstin: '29AAACG5678B1Z2',
              inum: 'LINE-1',
              dt: '2026-11-05',
              itms: [
                { itm_det: { txval: 10000, camt: 900, samt: 900, rt: 18 } },
                { itm_det: { txval: 5000, iamt: 600, rt: 12 } },
              ],
            },
          ],
        },
      }),
    );
    expect(result.drafts[0]).toMatchObject({ taxable: 15000, cgst: 900, sgst: 900, igst: 600 });
    // No document-level rate exists, so the row does not invent one.
    expect(result.drafts[0].rate).toBeUndefined();
  });

  it('reports a row it cannot use instead of guessing', () => {
    const result = parseGstr2bJson(
      JSON.stringify({
        invoiceDetails: {
          B2B: [
            { gstin: '29AAACG5678B1Z2', dt: '2026-11-05', txval: 10000 },
            { gstin: '29AAACG5678B1Z2', inum: 'NO-DATE', txval: 10000 },
            { gstin: '29AAACG5678B1Z2', inum: 'ZERO-1', dt: '2026-11-06', txval: 0, camt: 0 },
            { gstin: '29AAACG5678B1Z2', inum: 'GOOD-1', dt: '2026-11-07', txval: 20000, camt: 900, samt: 900 },
          ],
        },
      }),
    );
    expect(result.totals.count).toBe(1);
    expect(result.skipped).toBe(3);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/no document number/);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/no readable date/);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/no value and no tax/);
  });

  it('keeps the later row when the portal repeats a document', () => {
    const result = parseGstr2bJson(
      JSON.stringify({
        invoiceDetails: {
          B2B: [
            { gstin: '29AAACG5678B1Z2', inum: 'GR-204', dt: '2026-11-02', txval: 100000, camt: 4500, samt: 4500 },
            { gstin: '29AAACG5678B1Z2', inum: 'GR 204', dt: '2026-11-02', txval: 105000, camt: 4725, samt: 4725 },
          ],
        },
      }),
    );
    expect(result.totals.count).toBe(1);
    expect(result.drafts[0].taxable).toBe(105000);
    expect(result.skipped).toBe(1);
    expect(result.issues.some((issue) => /appears twice/.test(issue.message))).toBe(true);
  });

  it('says so when the file holds no document tables at all', () => {
    const result = parseGstr2bJson(JSON.stringify({ gstin: '29AABCS1234A1Z9', rtnprd: '112026' }));
    expect(result.ok).toBe(false);
    expect(result.issues[0]).toMatchObject({ severity: 'error', message: /No document tables/ });
  });

  it('warns when the header is missing rather than failing the import', () => {
    const result = parseGstr2bJson(
      JSON.stringify({ B2B: [{ gstin: '29AAACG5678B1Z2', inum: 'A-1', dt: '2026-11-02', txval: 1000, camt: 90, samt: 90 }] }),
    );
    expect(result.ok).toBe(true);
    expect(result.period).toBe('');
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/does not name a return period/);
    expect(result.issues.map((issue) => issue.message).join(' ')).toMatch(/does not name the recipient GSTIN/);
  });
});

describe('flags on the document', () => {
  const draft = (row: Record<string, unknown>) =>
    parseGstr2bJson(JSON.stringify({ invoiceDetails: { B2B: [row] } })).drafts[0];

  it('marks a reverse-charge supply', () => {
    expect(draft({ gstin: '29AAACG5678B1Z2', inum: 'RC-1', dt: '2026-11-02', txval: 50000, iamt: 9000, rchrg: 'Y' })).toMatchObject({
      reverseCharge: true,
      docType: 'rcm_invoice',
    });
  });

  it('reads an RE supply type as self-charge too', () => {
    expect(draft({ gstin: '29AAACG5678B1Z2', inum: 'RE-1', dt: '2026-11-02', txval: 50000, iamt: 9000, smsttyp: 'RE' }).reverseCharge).toBe(true);
  });

  it('keeps the portal’s own credit denial', () => {
    expect(draft({ gstin: '29AAACG5678B1Z2', inum: 'ND-1', dt: '2026-11-02', txval: 10000, camt: 900, samt: 900, itcavl: 'N' }).itcAvailable).toBe(false);
    expect(draft({ gstin: '29AAACG5678B1Z2', inum: 'OK-1', dt: '2026-11-02', txval: 10000, camt: 900, samt: 900, itcavl: 'Y' }).itcAvailable).toBe(true);
    // A file that says nothing is not a refusal.
    expect(draft({ gstin: '29AAACG5678B1Z2', inum: 'UN-1', dt: '2026-11-02', txval: 10000, camt: 900, samt: 900 }).itcAvailable).toBeUndefined();
  });

  it('blocks the credit in the totals, not only on the row', () => {
    const result = parseGstr2bJson(
      JSON.stringify({
        invoiceDetails: {
          B2B: [
            { gstin: '29AAACG5678B1Z2', inum: 'ND-1', dt: '2026-11-02', txval: 10000, camt: 900, samt: 900, itcavl: 'N' },
            { gstin: '29AAACG5678B1Z2', inum: 'OK-1', dt: '2026-11-03', txval: 20000, camt: 1800, samt: 1800 },
          ],
        },
      }),
    );
    expect(result.totals.itcBlocked).toBe(1800);
    expect(result.totals.itcAvailable).toBe(3600);
  });
});

describe('the CSV re-save', () => {
  const result = parseGstr2bCsv(PORTAL_CSV);

  it('finds its columns by header rather than by position', () => {
    expect(result.ok).toBe(true);
    expect(result.source).toBe('csv');
    expect(result.totals.count).toBe(2);
    expect(result.drafts[0]).toMatchObject({
      supplierGstin: '29AAACG5678B1Z2',
      supplierName: 'Grand, Sons',
      invoiceNumber: 'GR-204',
      date: '2026-11-02',
      cess: 1000,
      section: 'B2B',
      itcAvailable: true,
    });
  });

  it('totals the file the same way it totals the JSON', () => {
    expect(result.totals.taxable).toBe(140000);
    expect(result.totals.tax).toBe(13600);
  });

  it('routes an unrecognised table name to B2B instead of losing the row', () => {
    const csv = [
      'GSTIN,Invoice Number,Date,Taxable Value,Table',
      '29AAACG5678B1Z2,A-1,02-11-2026,1000,B2B Regular',
    ].join('\n');
    expect(parseGstr2bCsv(csv).drafts[0].section).toBe('B2B');
  });

  it('names a CSV it cannot read', () => {
    expect(parseGstr2bCsv('GSTIN,Supplier Name,Taxable Value').issues[0].message).toMatch(
      /has a header but no document rows/,
    );
    // A header without the two columns the match needs is the more common mistake — an
    // accounting export, not a statement export.
    expect(parseGstr2bCsv('GSTIN,Invoice Number\nX,1').issues[0].message).toMatch(
      /document number and a taxable value/,
    );
    expect(parseGstr2bCsv('Name,Amount\nGrand,1000').issues[0].message).toMatch(
      /document number and a taxable value/,
    );
  });
});

describe('parseGstr2b picks the reader', () => {
  it('sniffs JSON out of a paste', () => {
    expect(parseGstr2b(`\n  ${PORTAL_FILE}\n`).source).toBe('json');
    expect(parseGstr2b(PORTAL_FILE).totals.count).toBe(5);
  });

  it('falls through to the CSV reader', () => {
    expect(parseGstr2b(PORTAL_CSV).source).toBe('csv');
  });

  it('refuses an empty box and a broken file without throwing', () => {
    expect(parseGstr2b('   ').ok).toBe(false);
    expect(parseGstr2b('   ').issues[0].message).toMatch(/Nothing was pasted/);
    expect(parseGstr2b('{ "data": ').ok).toBe(false);
    expect(parseGstr2b('{ "data": ').issues[0].message).toMatch(/not readable JSON/);
  });
});

describe('planGstr2bImport covers one period at a time', () => {
  const portal = parseGstr2bJson(PORTAL_FILE);

  const existing = (patch: Partial<Gstr2bEntry> = {}): Gstr2bEntry => ({
    id: 'seed-1',
    supplierName: 'Old Supplier',
    supplierGstin: '29AAACG5678B1Z2',
    invoiceNumber: 'OLD-1',
    date: '2026-11-10',
    taxable: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    matched: false,
    ...patch,
  });

  it('drops the rows for the imported month and carries the rest', () => {
    const plan = planGstr2bImport(portal, [existing(), existing({ id: 'seed-2', date: '2026-10-10' })], {
      sourceFile: 'gstr2b.json',
    });
    expect(plan).toMatchObject({ added: 5, replaced: 1, carried: 1 });
    expect(plan.entries).toHaveLength(6);
    expect(plan.entries.some((entry) => entry.id === 'seed-2')).toBe(true);
    expect(plan.entries.some((entry) => entry.id === 'seed-1')).toBe(false);
  });

  it('stamps provenance on every imported row', () => {
    const plan = planGstr2bImport(portal, [], { sourceFile: 'GSTR2B-29AABCS1234A1Z9-112026.json' });
    const b2b = plan.entries.find((entry) => entry.section === 'B2B');
    expect(b2b).toMatchObject({
      importedFrom: 'GSTR2B-29AABCS1234A1Z9-112026.json',
      period: '112026',
      docType: 'invoice',
      matched: false,
      cess: 1000,
    });
    expect(b2b?.importedAt).toBeTruthy();
    expect(new Set(plan.entries.map((entry) => entry.id)).size).toBe(plan.entries.length);
  });

  it('scopes a file that names no period by whole months of its own document dates', () => {
    const noPeriod = parseGstr2bJson(
      JSON.stringify({
        invoiceDetails: {
          B2B: [{ gstin: '29AAACG5678B1Z2', inum: 'A-1', dt: '2026-11-04', txval: 1000, camt: 90, samt: 90 }],
        },
      }),
    );
    const plan = planGstr2bImport(noPeriod, [existing(), existing({ id: 'seed-2', date: '2026-10-10' })], {
      sourceFile: 'untitled.json',
    });
    // The single document is dated the 4th, but a re-import replaces a month rather than
    // the handful of days a file happens to span.
    expect(plan).toMatchObject({ added: 1, replaced: 1, carried: 1 });
    expect(plan.entries.some((entry) => entry.id === 'seed-2')).toBe(true);
    expect(plan.entries.some((entry) => entry.id === 'seed-1')).toBe(false);
  });

  it('brings nothing when the file was unusable', () => {
    const plan = planGstr2bImport(parseGstr2b('   '), [existing()], { sourceFile: 'blank' });
    expect(plan).toMatchObject({ added: 0, replaced: 0, carried: 1 });
    expect(plan.entries).toHaveLength(1);
  });
});

describe('the summary line and the ownership check', () => {
  it('says what the file was and what it brought', () => {
    const portal = parseGstr2bJson(PORTAL_FILE);
    const plan = planGstr2bImport(portal, [], { sourceFile: 'gstr2b.json' });
    const summary = gstr2bImportSummary(portal, plan);
    expect(summary).toContain('November 2026');
    expect(summary).toContain('5 documents');
    expect(summary).toContain('IMPG 1');
    expect(summary).toContain('0 earlier rows for the period replaced');
  });

  it('stays quiet when the statement belongs to this company', () => {
    const portal = parseGstr2bJson(PORTAL_FILE);
    expect(gstr2bGstinNotice(portal, '29AABCS1234A1Z9')).toBe('');
    expect(gstr2bGstinNotice(portal, '29AABCS1234A1Z9'.toLowerCase())).toBe('');
  });

  it('warns before importing another taxpayer’s credit', () => {
    const portal = parseGstr2bJson(PORTAL_FILE);
    expect(gstr2bGstinNotice(portal, '33AABCS1234A1Z9')).toMatch(/generated for 29AABCS1234A1Z9/);
    // A client or a file with no GSTIN recorded cannot be compared.
    expect(gstr2bGstinNotice(portal, '')).toBe('');
  });
});

describe('3B sections derived from the portal table', () => {
  it('sends each table to its own line of the return', () => {
    expect(sectionForEntry({ section: 'IMPG' } as Gstr2bEntry)).toBe('3A');
    expect(sectionForEntry({ section: 'IMPGSEZ' } as Gstr2bEntry)).toBe('3A');
    expect(sectionForEntry({ section: 'IMPS' } as Gstr2bEntry)).toBe('3B');
    expect(sectionForEntry({ section: 'ISD' } as Gstr2bEntry)).toBe('5B');
    expect(sectionForEntry({ section: 'NI' } as Gstr2bEntry)).toBe('6');
    expect(sectionForEntry({ section: 'CDNR' } as Gstr2bEntry)).toBe('7A');
    expect(sectionForEntry({ section: 'CDNRA' } as Gstr2bEntry)).toBe('7B');
    expect(sectionForEntry({ section: 'ECO' } as Gstr2bEntry)).toBe('4');
    expect(sectionForEntry({ reverseCharge: true } as Gstr2bEntry)).toBe('4');
  });

  it('reads an untagged row as ordinary B2B credit', () => {
    expect(sectionForEntry({ invoiceNumber: 'OLD-1' } as Gstr2bEntry)).toBe('5A');
  });
});

function purchase(patch: Partial<Voucher> = {}): Voucher {
  return {
    id: 'vch-p1',
    clientId: 'client-0',
    number: 'PUR/2026-27/041',
    type: 'purchase',
    date: '2026-11-03',
    partyName: 'Grand Textiles',
    partyGstin: '29AAACG5678B1Z2',
    lines: [],
    subtotal: 100000,
    cgst: 4500,
    sgst: 4500,
    igst: 0,
    total: 109000,
    createdAt: '2026-11-03T10:00:00.000Z',
    status: 'posted',
    ...patch,
  } as Voucher;
}

describe('the 2B table read against the books', () => {
  const portal = parseGstr2bJson(PORTAL_FILE);
  const plan = planGstr2bImport(portal, [], { sourceFile: 'gstr2b.json' });

  const datasetWith = (vouchers: Voucher[], gstr2b: Gstr2bEntry[]) => ({
    ...emptyDataset(TODAY),
    vouchers,
    gstr2b,
  });

  it('matches a supplier bill on GSTIN and value, and counts cess as credit', () => {
    const match = gstr2bMatching(datasetWith([purchase()], plan.entries), '2026-11-01', '2026-11-30');
    const row = match.rows.find((entry) => entry.invoiceNumber === 'GR-204');
    expect(row?.status).toBe('matched');
    expect(row?.matchedVoucherNumber).toBe('PUR/2026-27/041');
    expect(row?.tax).toBe(10000);
    expect(match.itcAvailable).toBe(10000);
  });

  it('does not report a bill of entry as missing from the books', () => {
    const match = gstr2bMatching(datasetWith([purchase()], plan.entries), '2026-11-01', '2026-11-30');
    const boe = match.rows.find((entry) => entry.invoiceNumber === 'BOE/4471/0012');
    expect(boe?.selfAssessed).toBe(true);
    expect(boe?.status).toBe('self_assessed');
    expect(match.missingCount).toBe(3);
    expect(match.selfAssessedCount).toBe(1);
    expect(match.itcFromImports).toBe(45000);
  });

  it('matches a bill of entry by document number alone once the BoE is booked', () => {
    const match = gstr2bMatching(
      datasetWith(
        [purchase(), purchase({ id: 'vch-p2', number: 'BOE/4471/0012', partyGstin: '', subtotal: 250000, igst: 45000, cgst: 0, sgst: 0 })],
        plan.entries,
      ),
      '2026-11-01',
      '2026-11-30',
    );
    expect(match.rows.find((entry) => entry.invoiceNumber === 'BOE/4471/0012')?.status).toBe('matched');
    expect(match.selfAssessedCount).toBe(0);
  });

  it('reports a row the statement denies as denied, not as credit waiting', () => {
    const entries = plan.entries.map((entry) =>
      entry.invoiceNumber === 'P-118' ? { ...entry, itcAvailable: false } : entry,
    );
    const match = gstr2bMatching(datasetWith([], entries), '2026-11-01', '2026-11-30');
    expect(match.rows.find((entry) => entry.invoiceNumber === 'P-118')?.status).toBe('denied');
    expect(match.deniedCount).toBe(1);
    expect(match.itcDenied).toBe(3600);
    expect(match.itcAtRisk).toBe(11800);
  });

  it('matches a books debit note against the CDNR row', () => {
    const match = gstr2bMatching(
      datasetWith(
        [
          purchase({
            id: 'vch-d1',
            number: 'DN/2026-27/06',
            type: 'debit_note',
            date: '2026-11-20',
            subtotal: 20000,
            cgst: 900,
            sgst: 900,
            igst: 0,
            total: 21800,
          }),
        ],
        plan.entries,
      ),
      '2026-11-01',
      '2026-11-30',
    );
    const cdnr = match.rows.find((entry) => entry.invoiceNumber === 'CD/18');
    expect(cdnr?.status).toBe('matched');
    expect(cdnr?.matchedVoucherNumber).toBe('DN/2026-27/06');
    expect(match.taxableTotal).toBe(425000);
  });

  it('keeps the table breakdown and the file it came from', () => {
    const match = gstr2bMatching(datasetWith([purchase()], plan.entries), '2026-11-01', '2026-11-30');
    expect(match.imported).toBe(true);
    expect(match.sourceFile).toBe('gstr2b.json');
    expect(match.sections.map((bucket) => bucket.key)).toEqual(['IMPG', 'B2B', 'B2BA', 'CDNR', 'NI']);
    expect(match.sections[0].label).toContain('bill of entry');
  });

  it('still reads a seeded, untagged extract as plain B2B', () => {
    const seeded: Gstr2bEntry[] = [
      {
        id: 'seed-1',
        supplierName: 'Grand Textiles',
        supplierGstin: '29AAACG5678B1Z2',
        invoiceNumber: 'GR-204',
        date: '2026-11-02',
        taxable: 100000,
        cgst: 4500,
        sgst: 4500,
        igst: 0,
        matched: false,
      },
    ];
    const match = gstr2bMatching(datasetWith([purchase()], seeded), '2026-11-01', '2026-11-30');
    expect(match.rows[0].section).toBeUndefined();
    expect(match.rows[0].status).toBe('matched');
    expect(match.imported).toBe(false);
    expect(match.sourceFile).toBe('');
    expect(match.sections).toHaveLength(1);
    expect(match.sections[0].key).toBe('B2B');
  });

  it('leaves an out-of-period row out of the month', () => {
    const match = gstr2bMatching(
      datasetWith([purchase()], [...plan.entries, { ...plan.entries[0], id: 'x-1', date: '2026-10-02' }]),
      '2026-11-01',
      '2026-11-30',
    );
    expect(match.rows).toHaveLength(5);
  });
});

describe('reducer: gstr2b/import', () => {
  const seeded = createSeedState(TODAY);
  const client = seeded.clients[0];
  const portal = parseGstr2bJson(PORTAL_FILE);
  const plan = planGstr2bImport(portal, [], { sourceFile: 'gstr2b.json' });

  const importInto = (entries: Gstr2bEntry[]) =>
    reducer(seeded, {
      type: 'gstr2b/import',
      clientId: client.id,
      entries,
      sourceFile: 'gstr2b.json',
      periodLabel: portal.periodLabel,
      added: plan.added,
      replaced: plan.replaced,
      carried: plan.carried,
      actor: 'Accountant',
    });

  it('replaces the statement slice and records where it came from', () => {
    const next = importInto(plan.entries);
    const dataset = next.erpData[client.id];
    expect(dataset.gstr2b).toHaveLength(plan.added);
    expect(dataset.gstr2b.every((entry) => entry.importedFrom === 'gstr2b.json')).toBe(true);
    expect(dataset.audit[0]).toMatchObject({
      action: 'GSTR-2B statement imported',
      entity: 'gstr2b.json',
      actor: 'Accountant',
    });
    expect(dataset.audit[0].detail).toContain('November 2026');
  });

  it('refuses an import that would wipe the month with nothing', () => {
    expect(importInto([])).toBe(seeded);
    expect(
      reducer(seeded, {
        type: 'gstr2b/import',
        clientId: client.id,
        entries: seeded.erpData[client.id].gstr2b,
        sourceFile: 'gstr2b.json',
        periodLabel: 'November 2026',
        added: 0,
        replaced: 0,
        carried: 3,
      }),
    ).toBe(seeded);
  });
});
