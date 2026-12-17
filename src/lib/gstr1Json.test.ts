import { describe, expect, it } from 'vitest';
import type { Voucher, VoucherLine } from '@/types/erp';
import { buildGstr1Json } from './gstr1Json';

const COMPANY_GSTIN = '29AABCN1234K1Z5';
const INTRA_GSTIN = '29AABCM1234K1Z5';
const INTER_GSTIN = '27AABCM1234K1Z5';

function line(patch: Partial<VoucherLine> = {}): VoucherLine {
  return { ledgerName: 'Cotton shirts', taxable: 1000, gstRate: 18, hsn: '6109', quantity: 10, unit: 'Nos', ...patch };
}

function voucher(patch: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-12-10',
    partyName: 'Mehta Garments',
    partyGstin: INTRA_GSTIN,
    lines: [line()],
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: '2026-12-10T10:00:00.000Z',
    ...patch,
  };
}

function build(vouchers: Voucher[]) {
  return buildGstr1Json({
    gstin: COMPANY_GSTIN,
    stateCode: '29',
    month: '2026-12',
    from: '2026-12-01',
    to: '2026-12-31',
    vouchers,
  });
}

function buildIff(vouchers: Voucher[]) {
  return buildGstr1Json({
    gstin: COMPANY_GSTIN,
    stateCode: '29',
    month: '2026-11',
    from: '2026-11-01',
    to: '2026-11-30',
    vouchers,
    iff: true,
  });
}

describe('buildGstr1Json', () => {
  it('writes the portal envelope and an intra-state B2B invoice', () => {
    const { file, fileName } = build([voucher()]);
    expect(file.gstin).toBe(COMPANY_GSTIN);
    expect(file.fp).toBe('122026');
    expect(fileName).toBe(`GSTR1_${COMPANY_GSTIN}_122026.json`);

    const b2b = file.b2b as Array<{ ctin: string; inv: Array<Record<string, any>> }>;
    expect(b2b).toHaveLength(1);
    expect(b2b[0].ctin).toBe(INTRA_GSTIN);
    const invoice = b2b[0].inv[0];
    expect(invoice.inum).toBe('SAL/2026-27/0001');
    expect(invoice.idt).toBe('10-12-2026');
    expect(invoice.pos).toBe('29');
    expect(invoice.rchrg).toBe('N');
    expect(invoice.inv_typ).toBe('R');
    expect(invoice.val).toBe(1180);
    expect(invoice.itms[0].itm_det).toEqual({
      rt: 18,
      txval: 1000,
      iamt: 0,
      camt: 90,
      samt: 90,
      csamt: 0,
    });
  });

  it('puts an inter-state registered invoice in B2B at the buyer state with IGST', () => {
    const { file } = build([
      voucher({
        partyGstin: INTER_GSTIN,
        supplyType: 'inter',
        cgst: 0,
        sgst: 0,
        igst: 180,
        total: 1180,
      }),
    ]);
    const invoice = (file.b2b as any[])[0].inv[0];
    expect(invoice.pos).toBe('27');
    expect(invoice.itms[0].itm_det).toEqual({
      rt: 18,
      txval: 1000,
      iamt: 180,
      camt: 0,
      samt: 0,
      csamt: 0,
    });
  });

  it('aggregates B2C small supplies by place and rate, not per invoice', () => {
    const { file, summary } = build([
      voucher({ id: 'v-1', number: 'SAL/2026-27/0001', partyGstin: undefined }),
      voucher({ id: 'v-2', number: 'SAL/2026-27/0002', partyGstin: undefined, subtotal: 500, cgst: 45, sgst: 45, total: 590, lines: [line({ taxable: 500 })] }),
    ]);
    const rows = file.b2cs as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sply_ty: 'INTRA',
      pos: '29',
      typ: 'OE',
      rt: 18,
      txval: 1500,
      iamt: 0,
      camt: 135,
      samt: 135,
      csamt: 0,
    });
    expect(summary.b2csRows).toBe(1);
  });

  it('files an inter-state unregistered invoice above one lakh in B2CL', () => {
    const { file } = build([
      voucher({
        partyGstin: undefined,
        supplyType: 'inter',
        lines: [line({ taxable: 150000 })],
        subtotal: 150000,
        cgst: 0,
        sgst: 0,
        igst: 27000,
        total: 177000,
      }),
    ]);
    const groups = file.b2cl as any[];
    expect(groups).toHaveLength(1);
    expect(groups[0].pos).toBe('29');
    const invoice = groups[0].inv[0];
    expect(invoice.val).toBe(177000);
    expect(invoice.itms[0].itm_det).toMatchObject({ rt: 18, txval: 150000, iamt: 27000 });
  });

  it('writes a registered credit note to CDNR and an unregistered one to CDNUR', () => {
    const { file } = build([
      voucher({ id: 'c-1', number: 'CN/2026-27/0001', type: 'credit_note' }),
      voucher({
        id: 'c-2',
        number: 'CN/2026-27/0002',
        type: 'credit_note',
        partyGstin: undefined,
        lines: [line({ taxable: 100 })],
        subtotal: 100,
        cgst: 9,
        sgst: 9,
        total: 118,
      }),
    ]);
    const cdnr = file.cdnr as any[];
    expect(cdnr[0].ctin).toBe(INTRA_GSTIN);
    expect(cdnr[0].nt[0]).toMatchObject({
      ntty: 'C',
      nt_num: 'CN/2026-27/0001',
      nt_dt: '10-12-2026',
      pos: '29',
      rchrg: 'N',
      inv_typ: 'R',
      val: 1180,
    });
    expect(cdnr[0].nt[0].itms[0].itm_det).toMatchObject({ rt: 18, txval: 1000, camt: 90, samt: 90 });

    const cdnur = file.cdnur as any[];
    expect(cdnur[0]).toMatchObject({ typ: 'B2CS', ntty: 'C', nt_num: 'CN/2026-27/0002', pos: '29', val: 118 });
    expect(cdnur[0].itms[0].itm_det).toMatchObject({ rt: 18, txval: 100, camt: 9, samt: 9 });
  });

  it('files exports under EXP with flat item lines and no B2B copy', () => {
    const { file } = build([
      voucher({
        partyGstin: undefined,
        supplyType: 'export',
        lut: true,
        lines: [line({ taxable: 5000, gstRate: 0 })],
        subtotal: 5000,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: 5000,
      }),
    ]);
    expect(file.b2b).toBeUndefined();
    const exp = file.exp as any[];
    expect(exp[0].exp_typ).toBe('WOPAY');
    expect(exp[0].inv[0].itms[0]).toEqual({ rt: 0, txval: 5000, iamt: 0, csamt: 0 });
  });

  it('splits HSN into B2B and B2C lists and numbers the rows', () => {
    const { file } = build([
      voucher({ id: 'v-1', number: 'SAL/2026-27/0001' }),
      voucher({ id: 'v-2', number: 'SAL/2026-27/0002', partyGstin: undefined }),
    ]);
    const hsn = file.hsn as { hsn_b2b: any[]; hsn_b2c: any[] };
    expect(hsn.hsn_b2b).toHaveLength(1);
    expect(hsn.hsn_b2b[0]).toMatchObject({ hsn_sc: '6109', rt: 18, uqc: 'NOS', txval: 1000, camt: 90, samt: 90 });
    expect(hsn.hsn_b2b[0].num).toBe(1);
    expect(hsn.hsn_b2c).toHaveLength(1);
    expect(hsn.hsn_b2c[0].num).toBe(1);
  });

  it('writes the document series for invoices and credit notes', () => {
    const { file } = build([
      voucher({ id: 'v-1', number: 'SAL/2026-27/0001' }),
      voucher({ id: 'v-2', number: 'SAL/2026-27/0002' }),
      voucher({ id: 'c-1', number: 'CN/2026-27/0001', type: 'credit_note' }),
    ]);
    const docDet = (file.doc_issue as any).doc_det as any[];
    const sales = docDet.find((entry) => entry.doc_num === 1);
    expect(sales.docs[0]).toEqual({
      num: 1,
      from: 'SAL/2026-27/0001',
      to: 'SAL/2026-27/0002',
      totnum: 2,
      cancel: 0,
      net_issue: 2,
    });
    const credit = docDet.find((entry) => entry.doc_num === 5);
    expect(credit.docs[0]).toMatchObject({ from: 'CN/2026-27/0001', to: 'CN/2026-27/0001', totnum: 1 });
  });

  it('keeps the mandatory keys for a month with no outward supplies', () => {
    const { file } = build([]);
    expect(file.gstin).toBe(COMPANY_GSTIN);
    expect(file.fp).toBe('122026');
    expect(file.b2b).toBeUndefined();
    expect(file.b2cl).toBeUndefined();
    expect(file.b2cs).toBeUndefined();
    expect(file.hsn).toEqual({ hsn_b2b: [], hsn_b2c: [] });
    expect(file.doc_issue).toEqual({ doc_det: [] });
  });

  it('warns on a document number the portal cannot accept and on a missing HSN', () => {
    const { warnings } = build([
      voucher({
        number: 'SAL/2026-27/0001/EXTRA-LONG',
        lines: [line({ hsn: undefined })],
      }),
    ]);
    expect(warnings.join(' ')).toContain('longer than 16 characters');
    expect(warnings.join(' ')).toContain('no HSN/SAC code');
  });

  it('warns when the buyer state and the tax heads disagree', () => {
    const otherState = build([voucher({ partyGstin: INTER_GSTIN })]);
    expect(otherState.warnings.join(' ')).toContain('registered in state 27 but the invoice carries CGST + SGST');

    const igstAtHome = build([voucher({ partyGstin: INTRA_GSTIN, cgst: 0, sgst: 0, igst: 180 })]);
    expect(igstAtHome.warnings.join(' ')).toContain('buyer is in your own state 29 but the invoice carries IGST');

    const consistent = build([voucher({ partyGstin: INTER_GSTIN, cgst: 0, sgst: 0, igst: 180 })]);
    expect(consistent.warnings).toEqual([]);
  });

  it('moves nil-rated domestic lines to Table 8 instead of B2B', () => {
    const { file } = build([
      voucher({
        lines: [line({ gstRate: 0, taxable: 1000 })],
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: 1000,
      }),
    ]);
    expect(file.b2b).toBeUndefined();
    expect((file.nil as any).inv).toEqual([
      { sply_ty: 'INTRAB2B', expt_amt: 0, nil_amt: 1000, ngsup_amt: 0 },
    ]);
  });

  it('writes an IFF file with only the tables the IFF page accepts', () => {
    const { file, fileName } = buildIff([
      voucher({ date: '2026-11-05' }),
      voucher({ id: 'v-2', number: 'SAL/2026-27/0002', date: '2026-11-06', partyGstin: undefined }),
    ]);
    expect(fileName).toBe(`IFF_${COMPANY_GSTIN}_112026.json`);
    expect(Object.keys(file).sort()).toEqual(['b2b', 'fp', 'gstin']);
    expect(file.hsn).toBeUndefined();
    expect(file.doc_issue).toBeUndefined();
    expect(file.b2cs).toBeUndefined();
    expect((file.b2b as any[])[0].ctin).toBe(INTRA_GSTIN);
  });

  it('tells the operator what the IFF leaves for the quarterly return', () => {
    const { warnings } = buildIff([
      voucher({ date: '2026-11-05' }),
      voucher({ id: 'v-2', number: 'SAL/2026-27/0002', date: '2026-11-06', partyGstin: undefined }),
    ]);
    const text = warnings.join(' ');
    expect(text).toContain('B2C supplies');
    expect(text).toContain('quarterly GSTR-1');
    expect(text).toContain('no HSN table');
  });

  it('refuses to pretend an IFF with no B2B can be uploaded', () => {
    const { file, warnings } = buildIff([]);
    expect(Object.keys(file).sort()).toEqual(['fp', 'gstin']);
    expect(warnings.join(' ')).toContain('portal refuses an empty IFF');
  });

  it('rounds item totals back to the invoice tax heads', () => {
    const { file } = build([
      voucher({
        lines: [line({ taxable: 333.33 }), line({ taxable: 666.67 })],
        subtotal: 1000,
        cgst: 90,
        sgst: 90,
        total: 1180,
      }),
    ]);
    const itms = (file.b2b as any[])[0].inv[0].itms as any[];
    const camt = itms.reduce((carry, item) => carry + item.itm_det.camt, 0);
    const samt = itms.reduce((carry, item) => carry + item.itm_det.samt, 0);
    expect(camt + samt).toBe(180);
  });
});
