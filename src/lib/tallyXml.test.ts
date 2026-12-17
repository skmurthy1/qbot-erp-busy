import { describe, expect, it } from 'vitest';
import type { ErpDataset, LedgerAccount, StockItem, Voucher } from '@/types/erp';
import { emptyDataset } from '@/lib/dataset';
import {
  buildTallyXml,
  dutyHeadLabel,
  escapeXml,
  groupKeyFromTally,
  parseTallyXml,
  planTallyImport,
  tallyGroup,
  tallyImportSummary,
  voucherTypeLabel,
} from './tallyXml';

function account(patch: Partial<LedgerAccount>): LedgerAccount {
  return {
    id: 'acc-1',
    name: 'Mehta Garments',
    group: 'debtor',
    openingBalance: 12500,
    openingType: 'dr',
    gstin: '27AAACM1234F1Z5',
    address: 'Plot 4, MG Road\nIndore',
    ...patch,
  };
}

function item(patch: Partial<StockItem>): StockItem {
  return {
    id: 'stk-1',
    name: 'Cotton shirts',
    sku: 'CS-001',
    hsn: '620520',
    unit: 'pcs',
    gstRate: 5,
    openingQty: 20,
    openingRate: 300,
    reorderLevel: 5,
    godown: 'Main godown',
    batchTracking: true,
    ...patch,
  };
}

function voucher(patch: Partial<Voucher>): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-11-05',
    partyName: 'Mehta Garments',
    lines: [],
    subtotal: 20000,
    cgst: 500,
    sgst: 500,
    igst: 0,
    total: 21000,
    createdAt: '2026-11-05T10:00:00.000Z',
    ...patch,
  };
}

function fixture(): ErpDataset {
  return {
    ...emptyDataset('2026-11-26'),
    accounts: [
      account({}),
      account({ id: 'acc-2', name: 'Sales', group: 'sales', openingBalance: 0, gstin: undefined }),
      account({ id: 'acc-3', name: 'HDFC 0043', group: 'bank', openingBalance: 84500, gstin: undefined }),
    ],
    stockItems: [item({}), item({ id: 'stk-2', name: 'Silk sarees', hsn: '5007', unit: 'mtrs', gstRate: 18 })],
    vouchers: [
      voucher({}),
      voucher({
        id: 'v-2',
        number: 'PUR/2026-27/0007',
        type: 'purchase',
        partyName: 'Sharma Mills',
        total: 47200,
        lines: [{ ledgerName: 'Cotton shirts', taxable: 40000, gstRate: 5, stockItemId: 'stk-1', quantity: 100, rate: 400, unit: 'pcs', batchNumber: 'B-11' }],
      }),
      voucher({ id: 'v-3', number: 'DEL/2026-27/0002', type: 'quotation', total: 0, deleted: true }),
    ],
  };
}

describe('Tally XML writer (P-213)', () => {
  it('escapes the five XML entities', () => {
    expect(escapeXml(`A & B < C > D "E" 'F'`)).toBe('A &amp; B &lt; C &gt; D &quot;E&quot; &apos;F&apos;');
  });

  it('writes a well-formed envelope with the company GSTIN', () => {
    const xml = buildTallyXml(fixture(), { companyName: 'Nexora Demo', gstin: '27AAACN1234F1Z9' });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8" ?>')).toBe(true);
    expect(xml).toContain('<COMPANY');
    expect(xml).toContain('<GSTNUMBER>27AAACN1234F1Z9</GSTNUMBER>');
    expect(xml.match(/<LEDGER /g)).toHaveLength(3);
    expect(xml.match(/<STOCKITEM /g)).toHaveLength(2);
  });

  it('skips deleted vouchers and keeps the live ones', () => {
    const xml = buildTallyXml(fixture(), { companyName: 'Nexora Demo' });
    expect(xml).toContain('SAL/2026-27/0001');
    expect(xml).not.toContain('DEL/2026-27/0002');
  });

  it('carries the Tally group name and our short key side by side', () => {
    const xml = buildTallyXml(fixture(), { companyName: 'Nexora Demo' });
    expect(xml).toContain('<PARENT>Sundry Debtors</PARENT>');
    expect(xml).toContain('<GID>debtor</GID>');
    expect(xml).toContain('<PARENT>Bank Accounts</PARENT>');
  });

  it('maps GST slabs to the duty-head labels Tally expects', () => {
    expect(dutyHeadLabel(0)).toBe('Exempt');
    expect(dutyHeadLabel(5)).toBe('Rate 5%');
    expect(dutyHeadLabel(18)).toBe('Rate 18%');
    expect(dutyHeadLabel(4)).toBe('Rate 4%');
  });

  it('writes batch, HSN and UQC onto the inventory entry', () => {
    const xml = buildTallyXml(fixture(), { companyName: 'Nexora Demo' });
    expect(xml).toContain('<BATCHNAME>B-11</BATCHNAME>');
    expect(xml).toContain('<QTY>100 pcs</QTY>');
    expect(xml).toContain('<TAXABLEAMT>40000</TAXABLEAMT>');
  });

  it('names voucher types the way Tally does', () => {
    expect(voucherTypeLabel('sales')).toBe('Sales');
    expect(voucherTypeLabel('memorandum')).toBe('Memo');
    expect(voucherTypeLabel('unknown-thing')).toBe('Journal');
    // P-181 — a firm that raises its salary document in the payroll module keeps its type.
    expect(voucherTypeLabel('payroll')).toBe('Pay Voucher');
    expect(voucherTypeLabel('attendance')).toBe('Attendance Voucher');
  });
});

describe('Tally XML reader (P-212)', () => {
  it('reads its own export back without losing masters', () => {
    const xml = buildTallyXml(fixture(), { companyName: 'Nexora Demo', gstin: '27AAACN1234F1Z9' });
    const result = parseTallyXml(xml);
    expect(result.errors).toEqual([]);
    expect(result.companyName).toBe('Nexora Demo');
    expect(result.ledgers.map((l) => l.name)).toEqual(['Mehta Garments', 'Sales', 'HDFC 0043']);
    expect(result.ledgers[0]).toMatchObject({ group: 'debtor', tallyGroup: 'Sundry Debtors', openingBalance: 12500 });
    expect(result.stockItems[0]).toMatchObject({ hsn: '620520', unit: 'PCS', gstRate: 5, openingQty: 20, openingRate: 300 });
    expect(result.vouchers.map((v) => v.type)).toEqual(['sales', 'purchase']);
    expect(result.vouchers[1].total).toBe(47200);
  });

  it('keeps the narration and party on an imported voucher', () => {
    const xml = buildTallyXml(
      { ...fixture(), vouchers: [voucher({ narration: 'Job work batch A & B', partyName: 'R & Co' })] },
      { companyName: 'Nexora Demo' },
    );
    const [row] = parseTallyXml(xml).vouchers;
    expect(row.narration).toBe('Job work batch A & B');
    expect(row.partyName).toBe('R & Co');
  });

  it('reads a Tally-shaped file that has no GID and an 8-digit date', () => {
    const foreign = [
      '<ENVELOPE><HEADER><TALLYMESSAGE>',
      '<COMPANY><NAME>Old Firm</NAME></COMPANY>',
      '<LEDGER><NAME>ABC Traders</NAME><PARENT>Sundry Creditors</PARENT><OPENINGBALANCE>5000.00</OPENINGBALANCE></LEDGER>',
      '<STOCKITEM><NAME>Wool</NAME><HSN>5101</HSN><UQC>KGS</UQC><GSTRATEOF>Rate 12%</GSTRATEOF></STOCKITEM>',
      '<VOUCHER VCHTYPE="Sales"><DATE>20260415</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>S-9</VOUCHERNUMBER><DEBITAMT>1770</DEBITAMT></VOUCHER>',
      '</TALLYMESSAGE></HEADER></ENVELOPE>',
    ].join('');
    const result = parseTallyXml(foreign);
    expect(result.errors).toEqual([]);
    expect(result.ledgers[0]).toMatchObject({ name: 'ABC Traders', group: 'creditor', openingBalance: 5000 });
    expect(result.stockItems[0]).toMatchObject({ hsn: '5101', unit: 'KGS', gstRate: 12 });
    expect(result.vouchers[0]).toMatchObject({ type: 'sales', date: '2026-04-15', number: 'S-9', total: 1770 });
  });

  it('refuses a file that is not a Tally envelope', () => {
    const result = parseTallyXml('<html><body>not xml</body></html>');
    expect(result.errors).toEqual(['No ENVELOPE or TALLYMESSAGE root — this is not a Tally XML export.']);
    expect(result.ledgers).toEqual([]);
  });

  it('reports an envelope with nothing usable inside', () => {
    const result = parseTallyXml('<ENVELOPE><BODY></BODY></ENVELOPE>');
    expect(result.errors).toEqual(['The envelope held no ledgers, stock items or vouchers — nothing to import.']);
  });

  it('skips a voucher whose type Tally does not recognise and says so', () => {
    const result = parseTallyXml(
      '<ENVELOPE><TALLYMESSAGE><VOUCHER><VOUCHERTYPENAME>Payroll Voucher</VOUCHERTYPENAME><VOUCHERNUMBER>P-1</VOUCHERNUMBER></VOUCHER></TALLYMESSAGE></ENVELOPE>',
    );
    expect(result.vouchers).toEqual([]);
    expect(result.errors[0]).toContain('unknown type "Payroll Voucher"');
  });

  it('summarises an import for the confirmation dialog', () => {
    expect(tallyImportSummary(parseTallyXml(buildTallyXml(fixture(), { companyName: 'Nexora Demo' })))).toBe(
      '3 ledgers · 2 stock items · 2 vouchers',
    );
  });
});

describe('group name mapping (P-212)', () => {
  it('round-trips both directions', () => {
    expect(tallyGroup('debtor')).toBe('Sundry Debtors');
    expect(tallyGroup('unknown-group')).toBe('Bank Accounts');
    expect(groupKeyFromTally('Sundry Creditors')).toBe('creditor');
    expect(groupKeyFromTally('bank')).toBe('bank');
    expect(groupKeyFromTally('Something Else')).toBe('income');
  });
});

describe('import planning (P-212)', () => {
  it('appends only what the company does not already have', () => {
    const plan = planTallyImport(parseTallyXml(buildTallyXml(fixture(), { companyName: 'Nexora Demo' })), fixture(), {
      clientId: 'cl-1',
    });
    expect(plan.accounts).toEqual([]);
    expect(plan.stockItems).toEqual([]);
    expect(plan.vouchers).toEqual([]);
    expect(plan.skipped).toEqual({ accounts: 3, stockItems: 2, vouchers: 2 });
  });

  it('creates a balanced single-line voucher from a Tally row', () => {
    const empty = emptyDataset('2026-11-26');
    const plan = planTallyImport(
      parseTallyXml(buildTallyXml(fixture(), { companyName: 'Nexora Demo' })),
      { ...empty, accounts: [], stockItems: [] },
      { clientId: 'cl-9', now: '2026-11-26T10:00:00.000Z' },
    );
    expect(plan.accounts).toHaveLength(3);
    expect(plan.stockItems).toHaveLength(2);
    expect(plan.vouchers).toHaveLength(2);
    const [first] = plan.vouchers;
    expect(first.clientId).toBe('cl-9');
    expect(first.lines[0]).toMatchObject({ ledgerName: 'Mehta Garments', taxable: 21000 });
    expect(first.subtotal + first.cgst + first.sgst + first.igst).toBeCloseTo(first.total, 2);
  });

  it('maps an imported ledger name back to its CloudBills group', () => {
    const plan = planTallyImport(
      parseTallyXml(buildTallyXml(fixture(), { companyName: 'Nexora Demo' })),
      { ...emptyDataset('2026-11-26'), accounts: [], stockItems: [] },
      { clientId: 'cl-1' },
    );
    expect(plan.accounts.map((a) => a.group)).toEqual(['debtor', 'sales', 'bank']);
    expect(plan.accounts[0].openingBalance).toBe(12500);
  });
});
