// Return snapshot + ARN register rules (§28.1–§28.3, F-24): the canonical hash that
// makes "did the books move after we filed?" answerable, the delta it reports, the
// ARN shape gate, and the flattening that promotes a month to 'filed'.
import { describe, expect, it } from 'vitest';
import {
  arnProblem,
  booksMoved,
  canonicalJson,
  filingRecords,
  moneyVariance,
  normalizeArn,
  snapshotDelta,
  totalsOf,
  VOLATILE_KEYS,
  type SnapshotTotals,
} from '../returnSnapshot';

function figures(patch: Partial<SnapshotTotals> = {}): SnapshotTotals {
  return {
    documents: 4,
    cancelledDocuments: 0,
    taxable: 100000,
    cgst: 9000,
    sgst: 9000,
    igst: 0,
    cess: 0,
    payable: 12000,
    ...patch,
  };
}

describe('canonical hashing', () => {
  it('sorts object keys so the same figures hash the same whatever built them', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it('keeps array order — a document list is ordered data', () => {
    expect(canonicalJson([2, 1])).toBe('[2,1]');
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });

  it('drops the export stamp so a re-export of unchanged books matches', () => {
    expect(VOLATILE_KEYS).toContain('generatedAt');
    const left = { generatedAt: '2026-11-26T10:00:00Z', gstr1: { taxable: 100 } };
    const right = { generatedAt: '2026-12-04T23:59:59Z', gstr1: { taxable: 100 } };
    expect(canonicalJson(left)).toBe(canonicalJson(right));
  });

  it('separates real movement from clock noise', () => {
    const left = { generatedAt: 'x', gstr1: { taxable: 100 } };
    const right = { generatedAt: 'y', gstr1: { taxable: 110 } };
    expect(canonicalJson(left)).not.toBe(canonicalJson(right));
  });
});

describe('totalsOf', () => {
  it('reads the return tables, not the document subtotals', () => {
    const totals = totalsOf({
      totals: { documents: 3, cancelledDocuments: 1 },
      gstr1: { taxable: 50000, cgst: 4500, sgst: 4500, igst: 1800, cess: 250 },
      gstr3b: { payable: 6000 },
    });
    expect(totals).toEqual({
      documents: 3,
      cancelledDocuments: 1,
      taxable: 50000,
      cgst: 4500,
      sgst: 4500,
      igst: 1800,
      cess: 250,
      payable: 6000,
    });
  });
});

describe('snapshotDelta', () => {
  it('is empty while the books still describe the filed figures', () => {
    expect(snapshotDelta(figures(), figures())).toEqual([]);
    expect(booksMoved(figures(), figures())).toBe(false);
  });

  it('reports each changed figure with its movement', () => {
    const delta = snapshotDelta(figures(), figures({ taxable: 90000, cgst: 8100, sgst: 8100 }));
    expect(delta.map((row) => row.key)).toEqual(['taxable', 'cgst', 'sgst']);
    expect(delta[0]).toMatchObject({ label: 'Table 4 taxable value', before: 100000, after: 90000, diff: -10000 });
    expect(delta[2].diff).toBe(-900);
  });

  it('counts a cancellation that left the money alone', () => {
    const delta = snapshotDelta(figures(), figures({ documents: 3, cancelledDocuments: 1 }));
    expect(delta.map((row) => row.key)).toEqual(['documents', 'cancelledDocuments']);
    expect(moneyVariance(delta)).toBe(0);
    expect(booksMoved(figures(), figures({ documents: 3 }))).toBe(true);
  });

  it('sums the rupee movement without double-counting payable', () => {
    const delta = snapshotDelta(figures(), figures({ taxable: 95000, igst: 3600, payable: 99999 }));
    expect(moneyVariance(delta)).toBe(8600); // 5000 of taxable + 3600 of IGST, payable excluded
  });
});

describe('ARN capture (F-24)', () => {
  it('normalises what the CA typed', () => {
    expect(normalizeArn(' 07-02-26 00004224a ')).toBe('07022600004224A');
  });

  it('refuses an empty ARN — no evidence, no filed status', () => {
    expect(arnProblem('')).toMatch(/acknowledgement/i);
    expect(arnProblem(null)).toMatch(/acknowledgement/i);
  });

  it('refuses the wrong length and impossible characters', () => {
    expect(arnProblem('07022600004224')).toMatch(/14 characters/);
    expect(arnProblem('07022600004224AB')).toMatch(/16 characters/);
    expect(arnProblem('07022 6000-04224A')).toBeNull(); // separators are stripped first
    expect(arnProblem('07022600004224*')).toMatch(/characters the portal never prints/);
    expect(arnProblem('ABCDEFGHIJKLMNO')).toMatch(/no digits/);
  });

  it('accepts a well-formed number', () => {
    expect(arnProblem('07022600004224A')).toBeNull();
  });
});

describe('filingRecords', () => {
  const row = (patch: Partial<{ period: string; form: string; arn: string; status: string }>) => ({
    period: '2026-09',
    form: 'gstr1',
    arn: '07102600004224A',
    status: 'filed',
    ...patch,
  });

  it('promotes a period only when the form has a live ARN', () => {
    const records = filingRecords([row({}), row({ form: 'gstr3b', arn: '07102600004225B' })]);
    expect(records).toEqual([
      { period: '2026-09', gstr1Arn: '07102600004224A', gstr3bArn: '07102600004225B' },
    ]);
  });

  it('drops a reopened row so the calendar goes back to pending/overdue', () => {
    const records = filingRecords([row({}), row({ form: 'gstr3b', status: 'reopened' })]);
    expect(records).toEqual([{ period: '2026-09', gstr1Arn: '07102600004224A' }]);
  });

  it('carries GSTR-9 evidence separately from the monthly rows', () => {
    const records = filingRecords([row({ period: '2026-04', form: 'gstr9', arn: '30052700000123C' })]);
    expect(records).toEqual([{ period: '2026-04', gstr9Arn: '30052700000123C' }]);
  });

  it('orders periods so the calendar scan is deterministic', () => {
    const records = filingRecords([
      row({ period: '2026-10' }),
      row({ period: '2026-04', form: 'gstr3b', arn: '15052600000999D' }),
    ]);
    expect(records.map((entry) => entry.period)).toEqual(['2026-04', '2026-10']);
  });
});
