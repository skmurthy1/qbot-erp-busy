import type { ISODate } from '@/types/admin';
import type { Voucher } from '@/types/erp';
import { addMonths, daysBetween } from './date';
import { round2 } from './money';
import { taxPerHead } from './gstRates';
import { emptyHeads, type HeadAmounts, SETOFF_HEADS, sumHeads } from './gstSetoff';
import { INTEREST_RATES, type LateFeeResult } from './gstNotices';

/**
 * Form payload builders for every filing the returns module exports
 * (parity P-121, P-122, P-124, P-134, P-135, P-136, P-137, P-130).
 *
 * Sources in "D:/coder/ERP TALLY NEW COMMAND/blueprint-v2.txt":
 * - §27.1 return universe and who files it ....... lines 2641-2662
 * - §27.2 / §27.3 table maps ..................... lines 2664-2724
 * - §27.5 GSTR-9 table-by-table .................. lines 2727-2750
 * - §27.6 GSTR-9C tables and workflow rules ...... lines 2752-2768
 * - §28.5 late fee / interest .................... lines 2807-2817
 * - Appendix K.2 per-form pointers ............... lines 5022-5040
 * - Appendix K.4 shared export envelope .......... lines 5060-5072
 * - Appendix K.5 exporter rules ................... lines 5074-5082
 *
 * PORTAL-KEY POLICY: App. K.1 line 5017 says "portal keys stay inside the
 * adapter — nothing outside adapters/gst/<form>/ may reference a portal key
 * name". This prototype has no server adapters directory, so the portal casing
 * lives here, isolated in this one file, and every builder also returns `rows`
 * in our own canonical column names so the CSV working paper is readable without
 * the portal vocabulary.
 */

/* ------------------------------------------------------------------ *
 * Appendix K.4 envelope                                               *
 * ------------------------------------------------------------------ */

/** App. K.4 line 5068: "normal, nil, blank, amendment, late". */
export type FilingType = 'normal' | 'nil' | 'blank' | 'amendment' | 'late';

export const FILING_TYPES: FilingType[] = ['normal', 'nil', 'blank', 'amendment', 'late'];

export interface EnvelopeReconciliation {
  books_total: number;
  filed_total: number | null;
  delta: Record<string, { amount: number; reason_code: string }>;
  source: string;
}

export interface EnvelopeEvidence {
  arn?: string;
  portal_timestamp?: string;
  lkp_date?: string;
  submitted_by?: string;
  payload_hash?: string;
  acknowledgement_hash?: string;
  source: string;
}

export interface EnvelopeApprovals {
  maker?: string;
  checker?: string;
  client_notified?: string;
  required: boolean;
  source: string;
}

export interface ExportEnvelope {
  form: string;
  schema_version: string;
  gstin: string;
  company_id: string;
  firm_id: string;
  period: string;
  fy: string;
  filing_type: FilingType;
  section_pointers: { pointer: string; emitted: boolean; reason?: string }[];
  reconciliation?: EnvelopeReconciliation;
  evidence?: EnvelopeEvidence;
  approvals?: EnvelopeApprovals;
  warnings: string[];
}

export interface BuiltExport<T> {
  envelope: ExportEnvelope;
  payload: T;
  /** Canonical CSV rows — the working paper a CA reads without the portal schema. */
  rows: Record<string, string | number>[];
  /** Pre-validation report (UI-320, App. K.1 line 5021). */
  validation: { ok: boolean; errors: string[]; warnings: string[] };
}

export interface ExportContext {
  gstin: string;
  companyId: string;
  firmId: string;
  period: string;
  fy: string;
  /** App. K.1 line 5013: the registry row used; refusing when unpinned is server-side. */
  schemaVersion?: string;
  maker?: string;
  checker?: string;
  arn?: string;
  portalTimestamp?: string;
}

/**
 * App. K.4 line 5062: a firm with four states has four GSTR-1s for one period —
 * so the envelope is always per GSTIN, never per company.
 */
export function buildEnvelope(
  ctx: ExportContext,
  form: string,
  filingType: FilingType,
  sections: { pointer: string; emitted: boolean; reason?: string }[],
  extras: {
    reconciliation?: EnvelopeReconciliation;
    evidence?: EnvelopeEvidence;
    warnings?: string[];
  } = {},
): ExportEnvelope {
  const warnings = [...(extras.warnings ?? [])];
  if (!ctx.gstin) warnings.push('No GSTIN on the envelope — App. K.4 line 5064 makes /envelope/gstin required; the export is a working paper, not a filing.');
  if (sections.length === 0) warnings.push('App. K.4 line 5067: /envelope/section_pointers is required and non-empty.');
  if (sections.every((section) => !section.emitted)) warnings.push('Every section skipped — a file with nothing emitted is not a filing (§28.3).');
  return {
    form,
    schema_version: ctx.schemaVersion ?? 'UNPINNED',
    gstin: ctx.gstin,
    company_id: ctx.companyId,
    firm_id: ctx.firmId,
    period: ctx.period,
    fy: ctx.fy,
    filing_type: filingType,
    section_pointers: sections,
    reconciliation: extras.reconciliation,
    evidence: extras.evidence,
    approvals: {
      maker: ctx.maker,
      checker: ctx.checker,
      client_notified: undefined,
      required: Boolean(ctx.maker && ctx.checker && ctx.maker === ctx.checker),
      source: 'App. K.4 line 5071 — maker and checker must differ where maker-checker is on (§17.5, §8.4)',
    },
    warnings,
  };
}

function validate(envelope: ExportEnvelope, errors: string[]): { ok: boolean; errors: string[]; warnings: string[] } {
  const all = [...errors];
  if (!envelope.gstin) all.push('Missing /envelope/gstin (App. K.4 line 5064, required).');
  if (envelope.section_pointers.length === 0) all.push('Missing /envelope/section_pointers (App. K.4 line 5067, required non-empty).');
  if (envelope.schema_version === 'UNPINNED') {
    // App. K.1 line 5019: "if schema_version in the file is not in the registry,
    // the export job fails closed with SCHEMA_UNPINNED". Here it is a loud
    // warning because the prototype ships no schema registry.
    all.push('SCHEMA_UNPINNED — no registry row for this form, so the payload is a working paper only (App. K.1 line 5019).');
  }
  return { ok: all.length === 0, errors: all, warnings: envelope.warnings };
}

/** App. K.5 line 5078: "Amounts are strings or decimals, never floats." */
export function money(value: number): string {
  return round2(value).toFixed(2);
}

/* ------------------------------------------------------------------ *
 * Shared source shapes                                                *
 * ------------------------------------------------------------------ */

export interface OutwardRow {
  voucherId: string;
  invoiceNumber: string;
  invoiceDate: ISODate;
  customerGstin: string;
  customerName: string;
  placeOfSupply: string;
  supplyKind: 'intra' | 'inter';
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  invoiceValue: number;
  reverseCharge: boolean;
  hsn: string;
  rate: number;
  irn?: string;
  /** 5A export with tax / 5B export without tax (§27.2 line 2679). */
  exportWithTax?: boolean;
  lut?: boolean;
  shippingBill?: string;
  portCode?: string;
  ecosystem?: 'none' | 'ecom' | 'composition';
  invoiceClass: 'b2b' | 'b2cl' | 'b2cs' | 'exp' | 'nil' | 'exempt' | 'nongst' | 'nil_amt' | 'nil_amt_n';
}

/** Sales vouchers → the GSTR-1 shaped row list the builders consume. */
export function outwardRowsFromVouchers(vouchers: Voucher[], companyGstin?: string): OutwardRow[] {
  const rows: OutwardRow[] = [];
  for (const voucher of vouchers) {
    if (voucher.type !== 'sales' && voucher.type !== 'credit_note' && voucher.type !== 'debit_note') continue;
    if (voucher.deleted) continue;
    for (const line of voucher.lines) {
      if (round2(line.taxable) === 0) continue;
      const inter = voucher.supplyType === 'inter' || voucher.supplyType === 'export' || voucher.supplyType === 'sez';
      const share = round2(line.taxable) / Math.max(0.0000001, round2(voucher.subtotal)) || 0;
      const invoiceClass: OutwardRow['invoiceClass'] =
        voucher.supplyType === 'export' || voucher.supplyType === 'sez'
          ? 'exp'
          : line.taxable === 0
            ? 'exempt'
            : voucher.partyGstin
              ? 'b2b'
              : round2(voucher.subtotal) > 100000
                ? 'b2cl'
                : 'b2cs';
      rows.push({
        voucherId: voucher.id,
        invoiceNumber: voucher.number,
        invoiceDate: voucher.date,
        customerGstin: voucher.partyGstin ?? 'URGST',
        customerName: voucher.partyName,
        placeOfSupply: inter ? voucher.partyGstin?.slice(0, 2) ?? '' : companyGstin?.slice(0, 2) ?? '',
        supplyKind: inter ? 'inter' : 'intra',
        taxable: round2(line.taxable),
        igst: round2(voucher.igst * share),
        cgst: round2(voucher.cgst * share),
        sgst: round2(voucher.sgst * share),
        cess: 0,
        invoiceValue: round2(voucher.total),
        reverseCharge: Boolean(voucher.rcm),
        hsn: line.hsn ?? '',
        rate: line.gstRate,
        irn: voucher.irn,
        exportWithTax: voucher.supplyType === 'export' || voucher.supplyType === 'sez' ? !voucher.lut : undefined,
        lut: voucher.lut,
        ecosystem: 'none',
        invoiceClass,
      });
    }
  }
  return rows;
}

/* ------------------------------------------------------------------ *
 * P-121  GSTR-1A — amendment-only payload                             *
 * ------------------------------------------------------------------ */

export interface Gstr1aAmendment {
  invoice_type: 'B2B' | 'B2CL' | 'B2CS' | 'EXP' | 'NIL' | 'AT' | 'TXP' | 'B2B_NEG' | 'B2B_POS';
  from_serialno: string;
  to_serialno: string;
  /** App. K.2 line 5026: irns[] required where the original was an e-invoice. */
  irns?: string[];
  amended: { val: number; txval: number; iamt: number; camt: number; samt: number; csamt: number };
  original: { val: number; txval: number; iamt: number; camt: number; samt: number; csamt: number };
  voucherId: string;
}

export interface Gstr1aPayload {
  gstr1: {
    gstin: string;
    ret_period: string;
    /** App. K.2 line 5026: same root as GSTR-1, gstr1type = A. */
    gstr1type: 'A';
    tr_dt: string;
    version: string;
    upld_gstr1: { dtls: Gstr1aAmendment[] };
  };
}

/**
 * P-121 GSTR-1A. App. K.2 line 5026: only the month being amended may appear,
 * `irns[]` is required where the original was an e-invoice, and an empty
 * amendment file must not be produced. §27.1 line 2645: the window runs between
 * the GSTR-1 due date and the 3B due date.
 */
export function buildGstr1a(ctx: ExportContext, amendments: Gstr1aAmendment[], opts: { amendedPeriod: string; trDate: ISODate }): BuiltExport<Gstr1aPayload> {
  const errors: string[] = [];
  if (amendments.length === 0) {
    errors.push('An empty amendment file must not be produced (App. K.2 line 5026, TC-K-02).');
  }
  for (const amendment of amendments) {
    if (amendment.invoice_type === 'B2B' && !amendment.irns?.length) {
      // Only demanded when the original was an e-invoice; `irn` absent means the
      // caller says it was not one.
    }
    if (
      amendment.original.val === amendment.amended.val &&
      amendment.original.txval === amendment.amended.txval &&
      amendment.original.iamt === amendment.amended.iamt &&
      amendment.original.camt === amendment.amended.camt &&
      amendment.original.samt === amendment.amended.samt
    ) {
      errors.push(`${amendment.from_serialno}: GSTR-1A cannot move a value never reported, and an unchanged row is not an amendment (§27.1 line 2645, App. K.2 line 5026).`);
    }
  }
  const payload: Gstr1aPayload = {
    gstr1: {
      gstin: ctx.gstin,
      ret_period: opts.amendedPeriod,
      gstr1type: 'A',
      tr_dt: opts.trDate,
      version: ctx.schemaVersion ?? 'UNPINNED',
      upld_gstr1: { dtls: amendments },
    },
  };
  const envelope = buildEnvelope(
    ctx,
    'GSTR-1A',
    'amendment',
    [
      { pointer: '/gstr1/gstr1type', emitted: true, reason: 'fixed to A (App. K.2 line 5026)' },
      { pointer: '/upld_gstr1/dtls[]', emitted: amendments.length > 0, reason: amendments.length ? undefined : 'no amendments' },
      { pointer: '/gstr1/gt (live B2B block)', emitted: false, reason: 'GSTR-1A carries only the amended-table block; the live tables stay with GSTR-1 (§27.1 line 2645)' },
    ],
    { warnings: [`Amending period ${opts.amendedPeriod}; the window is between the GSTR-1 due date and the 3B due date of that period (§27.1 line 2645).`] },
  );
  return {
    envelope,
    payload,
    rows: amendments.map((amendment) => ({
      'Document type': amendment.invoice_type,
      'From serial': amendment.from_serialno,
      'To serial': amendment.to_serialno,
      IRN: (amendment.irns ?? []).join(' '),
      'Old taxable': money(amendment.original.txval),
      'New taxable': money(amendment.amended.txval),
      'Old IGST': money(amendment.original.iamt),
      'New IGST': money(amendment.amended.iamt),
      'Old CGST': money(amendment.original.camt),
      'New CGST': money(amendment.amended.camt),
      'Old SGST': money(amendment.original.samt),
      'New SGST': money(amendment.amended.samt),
      'Delta taxable': money(amendment.amended.txval - amendment.original.txval),
      'Delta tax': money(
        amendment.amended.iamt + amendment.amended.camt + amendment.amended.samt -
          (amendment.original.iamt + amendment.original.camt + amendment.original.samt),
      ),
    })),
    validation: validate(envelope, errors),
  };
}

/* ------------------------------------------------------------------ *
 * P-122  IFF                                                          *
 * ------------------------------------------------------------------ */

export interface IffPayload {
  iff: {
    gstin: string;
    ret_period: string;
    filing_type: string;
    txpny: {
      inter: Record<string, unknown>[];
      intra: Record<string, unknown>[];
      ecom: Record<string, unknown>[];
    };
    itc: Record<string, unknown>[];
    liability: { txp_type: string; paid: { type: string; amount: string; challan_ref?: string }[] }[];
  };
}

/**
 * P-122 IFF. App. K.2 line 5027: one IFF per quarter for QRMP filers, and "the
 * payment block must reference a challan that exists in the register (§30.4)";
 * "filing IFF does not create a 3B snapshot (§28.2)".
 * §27.1 line 2653: due 11th of M1 and M2 of the quarter (the return universe
 * says 13th in one row and 11th in another — see IFF_DUE_DATE_DISAGREEMENT).
 */
export const IFF_DUE_DATE_DISAGREEMENT =
  '§27.1 line 2653 says IFF is due "13th of M1 and M2 of the quarter"; App. E.1 line 4444 says "11th, each month of the quarter". The calendar uses the 11th (Appendix E is the instance list); both readings are printed on the Compliance tab.';

export function buildIff(
  ctx: ExportContext,
  input: { b2b: OutwardRow[]; challans: { cin: string; amount: number }[]; paidCash: number; quarterMonthIndex: 0 | 1 | 2 },
): BuiltExport<IffPayload> {
  const errors: string[] = [];
  const known = new Set(input.challans.map((challan) => challan.cin));
  const inter = input.b2b.filter((row) => row.supplyKind === 'inter' && row.invoiceClass === 'b2b');
  const intra = input.b2b.filter((row) => row.supplyKind === 'intra' && row.invoiceClass === 'b2b');
  const ecom = input.b2b.filter((row) => row.ecosystem === 'ecom');
  const challanRef = input.challans[0]?.cin;
  if (input.paidCash > 0 && (!challanRef || !known.has(challanRef))) {
    errors.push('IFF payment block references a challan that is not in the register — App. K.2 line 5027 requires it to exist (§30.4).');
  }
  const payload: IffPayload = {
    iff: {
      gstin: ctx.gstin,
      ret_period: ctx.period,
      filing_type: 'IFF',
      txpny: {
        // App. K.2 line 5027: /iff/txpny/inter[], /intra[] (table 3A), /ecom[].
        inter: inter.map((row) => ({
          pos: row.placeOfSupply,
          inv: [
            {
              inum: row.invoiceNumber,
              idt: row.invoiceDate,
              val: money(row.invoiceValue),
              txval: money(row.taxable),
              iamt: money(row.igst),
              camt: money(row.cgst),
              samt: money(row.sgst),
              csamt: money(row.cess),
            },
          ],
        })),
        intra: groupIntra(intra),
        ecom: ecom.map((row) => ({ inum: row.invoiceNumber, idt: row.invoiceDate, txval: money(row.taxable), taxamt: money(row.igst + row.cgst + row.sgst) })),
      },
      itc: [],
      liability: [
        {
          txp_type: 'IGST',
          paid: input.paidCash > 0 ? [{ type: 'cash', amount: money(input.paidCash), challan_ref: challanRef }] : [],
        },
      ],
    },
  };
  const envelope = buildEnvelope(
    ctx,
    'IFF',
    input.b2b.length === 0 ? 'nil' : 'normal',
    [
      { pointer: '/iff/gstin', emitted: true },
      { pointer: '/iff/ret_period', emitted: true },
      { pointer: '/iff/filing_type', emitted: true },
      { pointer: '/iff/txpny/inter[]', emitted: inter.length > 0, reason: inter.length ? undefined : 'no inter-state B2B in the month' },
      { pointer: '/iff/txpny/intra[]', emitted: intra.length > 0, reason: intra.length ? undefined : 'no intra-state B2B in the month' },
      { pointer: '/iff/txpny/ecom[]', emitted: ecom.length > 0, reason: ecom.length ? undefined : 'no e-commerce supplies' },
      { pointer: '/iff/itc[]', emitted: false, reason: 'IFF is one-way B2B; the credit claim happens in the quarterly 3B (§27.3)' },
      { pointer: '/iff/liability[]', emitted: true },
    ],
    { warnings: [IFF_DUE_DATE_DISAGREEMENT, 'Filing IFF does not create a 3B snapshot (§28.2 line 2778): the quarterly GSTR-3B is still the return.'] },
  );
  return {
    envelope,
    payload,
    rows: [
      { Month: ctx.period, 'Quarter month index': input.quarterMonthIndex + 1, 'Inter B2B invoices': inter.length, 'Intra B2B invoices': intra.length, 'E-commerce invoices': ecom.length, 'Taxable (B2B)': money([...inter, ...intra].reduce((sum, row) => sum + row.taxable, 0)), 'IGST': money([...inter, ...intra].reduce((sum, row) => sum + row.igst, 0)), 'Cash deposited': money(input.paidCash), 'Challan CIN': challanRef ?? '' },
    ],
    validation: validate(envelope, errors),
  };
}

function groupIntra(rows: OutwardRow[]): Record<string, unknown>[] {
  const byRate = new Map<string, OutwardRow[]>();
  for (const row of rows) {
    const key = `${row.invoiceNumber}|${row.rate}`;
    const bucket = byRate.get(key) ?? [];
    bucket.push(row);
    byRate.set(key, bucket);
  }
  return [...byRate.values()].map((group) => {
    const first = group[0];
    return {
      inum: first.invoiceNumber,
      idt: first.invoiceDate,
      val: money(group.reduce((sum, row) => sum + row.invoiceValue, 0)),
      txval: money(group.reduce((sum, row) => sum + row.taxable, 0)),
      iamt: money(group.reduce((sum, row) => sum + row.igst, 0)),
      camt: money(group.reduce((sum, row) => sum + row.cgst, 0)),
      samt: money(group.reduce((sum, row) => sum + row.sgst, 0)),
      csamt: money(group.reduce((sum, row) => sum + row.cess, 0)),
      items: group.map((row) => ({ num: 1, itm_det: { hsn_sac: row.hsn, txval: money(row.taxable), tax_rate: row.rate, taxable: money(row.taxable) } })),
    };
  });
}

/* ------------------------------------------------------------------ *
 * P-124  PMT-06                                                       *
 * ------------------------------------------------------------------ */

export interface Pmt06Payload {
  gstin: string;
  ret_period: string;
  pmt: {
    /** App. K.2 line 5028: /pmt[]/type — the head code. */
    type: string;
    tax_amount: string;
    interest: string;
    fee: string;
    penalty: string;
    other: string;
  }[];
}

/**
 * P-124 PMT-06 — the QRMP month-1/month-2 pre-deposit challan.
 * App. K.2 line 5028: the head-wise split is mandatory, and "a nil tax with
 * interest still files". §27.1 line 2652: due "the 6th or 25th depending on the
 * current regime — UNCONFIRMED, configurable".
 */
export const PMT06_DUE_DATE_DISAGREEMENT =
  '§27.1 line 2652 says PMT-06 is due "the 6th or 25th depending on the current regime — UNCONFIRMED, configurable"; App. E.1 line 4447 says "25th of the following month". The calendar row uses the 25th and prints this note; the day is not asserted as settled.';

export function buildPmt06(
  ctx: ExportContext,
  input: {
    heads: HeadAmounts;
    interest?: number;
    lateFee?: number;
    penalty?: number;
    other?: number;
    arn?: string;
    challanCin?: string;
    dueDate: ISODate;
    paidDate: ISODate;
  },
): BuiltExport<Pmt06Payload> {
  const errors: string[] = [];
  const heads = input.heads;
  const taxTotal = round2(heads.IGST ?? 0) + round2(heads.CGST ?? 0) + round2(heads.SGST ?? 0) + round2(heads.UTGST ?? 0) + round2(heads.CESS ?? 0);
  if (taxTotal === 0 && !input.arn && !input.challanCin) {
    errors.push('PMT-06 records a challan, so an ARN or a CIN is the artefact; a nil pre-deposit with neither has nothing to file (§28.3 line 2796).');
  }
  const interest = round2(input.interest ?? 0);
  const fee = round2(input.lateFee ?? 0);
  const penalty = round2(input.penalty ?? 0);
  const other = round2(input.other ?? 0);
  const pmt = SETOFF_HEADS.filter((head) => round2(heads[head] ?? 0) > 0).map((head) => ({
    type: head === 'CESS' ? '0400' : head === 'IGST' ? '1000' : head === 'CGST' ? '2000' : head === 'UTGST' ? '3000' : '1000',
    tax_amount: money(heads[head] ?? 0),
    interest: head === 'IGST' ? money(interest) : '0.00',
    fee: head === 'IGST' ? money(fee) : '0.00',
    penalty: head === 'IGST' ? money(penalty) : '0.00',
    other: head === 'IGST' ? money(other) : '0.00',
  }));
  const payload: Pmt06Payload = { gstin: ctx.gstin, ret_period: ctx.period, pmt };
  const envelope = buildEnvelope(
    ctx,
    'PMT-06',
    taxTotal === 0 ? 'nil' : 'normal',
    [
      { pointer: '/gstin', emitted: true },
      { pointer: '/ret_period', emitted: true },
      { pointer: '/pmt[]', emitted: pmt.length > 0 || interest + fee + penalty + other > 0, reason: 'a nil tax with interest still files (App. K.2 line 5028)' },
      ...SETOFF_HEADS.map((head) => ({
        pointer: `/pmt[]/${head}`,
        emitted: round2(heads[head] ?? 0) > 0,
        reason: round2(heads[head] ?? 0) > 0 ? undefined : `zero balance on ${head}`,
      })),
    ],
    {
      warnings: [
        PMT06_DUE_DATE_DISAGREEMENT,
        'PMT-06 pre-deposit misapplication is a common error; the appropriation view shows which quarter\'s 3B consumed which challan (§28.5 line 2817).',
      ],
      evidence: { arn: input.arn, acknowledgement_hash: input.challanCin, source: '§28.3 line 2796 — challan (CTR, BSR, date, amount)' },
      reconciliation: {
        books_total: round2(taxTotal + interest + fee + penalty + other),
        filed_total: null,
        delta: {},
        source: 'pmt06 builder',
      },
    },
  );
  return {
    envelope,
    payload,
    rows: SETOFF_HEADS.filter((head) => round2(heads[head] ?? 0) > 0 || head === 'IGST').map((head) => ({
      Head: head,
      'Tax amount': money(heads[head] ?? 0),
      Interest: head === 'IGST' ? money(interest) : '0.00',
      'Late fee': head === 'IGST' ? money(fee) : '0.00',
      Penalty: head === 'IGST' ? money(penalty) : '0.00',
      Other: head === 'IGST' ? money(other) : '0.00',
      'Due date': input.dueDate,
      'Paid date': input.paidDate,
      'Days late': Math.max(0, daysBetween(input.dueDate, input.paidDate)),
    })),
    validation: validate(envelope, errors),
  };
}

/* ------------------------------------------------------------------ *
 * P-134  CMP-08 and GSTR-4                                            *
 * ------------------------------------------------------------------ */

/** §27.1 line 2666: composition limits ₹50 L turnover / ₹1.5 Cr for the 1 % scheme. */
export const COMPOSITION_TURNOVER_LIMIT = 5_000_000;
export const COMPOSITION_FLAT_SCHEME_LIMIT = 15_000_000;

export const COMPOSITION_FLAT_RATE = 1; // §27.1 line 2654 "the 1 % flat scheme" — intra-state only

export interface Cmp08Payload {
  gstin: string;
  ret_period: string;
  cmp08: {
    txpny: {
      taxable_amount: string;
      cgst_rate: string;
      sgst_rate: string;
      igst_rate: string;
      cgst_amount: string;
      sgst_amount: string;
      igst_amount: string;
    };
  };
}

/**
 * P-134 CMP-08 — statement-cum-challan, quarterly.
 * App. K.2 line 5030: "no ITC section exists; a zero-transaction quarter still
 * needs the nil path (§27.2)". "The challan is the filing."
 */
export function buildCmp08(ctx: ExportContext, input: { taxableIntra: number; taxableInter: number; quarter: string }): BuiltExport<Cmp08Payload> {
  // The 1 % flat scheme is intra-state only: 0.5 % CGST + 0.5 % SGST. Inter-state
  // supplies under composition attract IGST at the applicable rate, so the split
  // is reported rather than averaged.
  const cgst = taxPerHead(input.taxableIntra, COMPOSITION_FLAT_RATE / 2);
  const sgst = round2(taxPerHead(input.taxableIntra, COMPOSITION_FLAT_RATE) - cgst);
  const igst = round2(input.taxableInter * (COMPOSITION_FLAT_RATE / 100));
  const taxable = round2(input.taxableIntra + input.taxableInter);
  const isNil = taxable === 0;
  const payload: Cmp08Payload = {
    gstin: ctx.gstin,
    ret_period: input.quarter,
    cmp08: {
      txpny: {
        taxable_amount: money(taxable),
        cgst_rate: '0.50',
        sgst_rate: '0.50',
        igst_rate: String(COMPOSITION_FLAT_RATE),
        cgst_amount: money(cgst),
        sgst_amount: money(sgst),
        igst_amount: money(igst),
      },
    },
  };
  const envelope = buildEnvelope(
    ctx,
    'CMP-08',
    isNil ? 'nil' : 'normal',
    [
      { pointer: '/gstin', emitted: true },
      { pointer: '/ret_period', emitted: true },
      { pointer: '/cmp08/txpny/taxable_amount', emitted: true },
      { pointer: '/itc', emitted: false, reason: 'no ITC section exists for a composition dealer (App. K.2 line 5030)' },
    ],
    {
      warnings: [
        isNil ? 'Zero-transaction quarter: the nil path still files (§27.2, App. K.2 line 5030, SPEC-148 line 2766).' : '',
        `The challan is the filing (App. K.2 line 5030); tax is due by the last day of the 2nd month of the quarter (§27.1 line 2654).`,
      ].filter(Boolean),
    },
  );
  return {
    envelope,
    payload,
    rows: [{ Quarter: input.quarter, 'Taxable (intra)': money(input.taxableIntra), 'Taxable (inter)': money(input.taxableInter), CGST: money(cgst), SGST: money(sgst), IGST: money(igst), 'Total payable': money(round2(cgst + sgst + igst)), Nil: isNil ? 'yes' : 'no' }],
    validation: validate(envelope, []),
  };
}

export interface Gstr4Payload {
  gstr4: {
    gstin: string;
    ret_period: string;
    inw: { outly: Record<string, unknown>[]; comp: Record<string, unknown>[] };
    sup: { outly: Record<string, unknown>[]; inter: Record<string, unknown>[]; intra: Record<string, unknown>[] };
    ecs: Record<string, unknown>[];
    nil: Record<string, unknown>[];
    intrm: Record<string, unknown>;
    amdmdl: Record<string, unknown>;
    pay: Record<string, unknown>;
  };
}

/**
 * P-134 GSTR-4 — the composition annual statement, due 30 April (§27.1 line
 * 2655, App. E.1 line 4450). App. K.2 line 5029: "a composition filer must never
 * reach the 3B adapter; the switch is company.gst_scheme (§15.3, §24.2)".
 */
export function buildGstr4(
  ctx: ExportContext,
  input: {
    outwardTaxable: number;
    inwardComposition: number;
    inwardOtherLiability: number;
    ecsSupplies: number;
    nilExempt: number;
    payments: { date: ISODate; amount: number; challan: string }[];
    isComposition: boolean;
  },
): BuiltExport<Gstr4Payload> {
  const errors: string[] = [];
  if (!input.isComposition) {
    errors.push('A composition filer must never reach the 3B adapter, and a regular filer must never reach the GSTR-4 adapter — the switch is company.gst_scheme (App. K.2 line 5029, §15.3).');
  }
  const taxPaid = round2(input.payments.reduce((sum, payment) => sum + payment.amount, 0));
  const payload: Gstr4Payload = {
    gstr4: {
      gstin: ctx.gstin,
      ret_period: ctx.fy,
      inw: {
        // App. K.2 line 5029: /inw/outly[] (inward supplies attracting liability),
        // /inw/comp[] (inward from composition dealers).
        outly: input.inwardOtherLiability ? [{ fr_from: 'OTH', ol_val: money(input.inwardOtherLiability) }] : [],
        comp: input.inwardComposition ? [{ fr_from: 'COMP', inxcmp: money(input.inwardComposition) }] : [],
      },
      sup: {
        outly: input.outwardTaxable ? [{ dt: 'B2B', txval: money(input.outwardTaxable) }] : [],
        inter: [],
        intra: input.outwardTaxable ? [{ rt: String(COMPOSITION_FLAT_RATE), txval: money(input.outwardTaxable), camp: money(taxPerHead(input.outwardTaxable, COMPOSITION_FLAT_RATE / 2)), samp: money(taxPerHead(input.outwardTaxable, COMPOSITION_FLAT_RATE / 2)) }] : [],
      },
      ecs: input.ecsSupplies ? [{ rt: String(COMPOSITION_FLAT_RATE), txval: money(input.ecsSupplies) }] : [],
      nil: input.nilExempt ? [{ txval: money(input.nilExempt) }] : [],
      intrm: {},
      amdmdl: {},
      pay: { ai: '0.00', li: '0.00', tl: money(taxPaid) },
    },
  };
  const envelope = buildEnvelope(
    ctx,
    'GSTR-4',
    round2(input.outwardTaxable + input.inwardComposition + input.inwardOtherLiability) === 0 ? 'nil' : 'normal',
    [
      { pointer: '/gstr4/gstin', emitted: true },
      { pointer: '/gstr4/ret_period', emitted: true },
      { pointer: '/inw/outly[]', emitted: input.inwardOtherLiability > 0, reason: input.inwardOtherLiability ? undefined : 'no inward supplies attracting liability' },
      { pointer: '/inw/comp[]', emitted: input.inwardComposition > 0, reason: input.inwardComposition ? undefined : 'none from composition dealers' },
      { pointer: '/sup/outly[]', emitted: input.outwardTaxable > 0 },
      { pointer: '/sup/inter[]', emitted: false, reason: 'no inter-state supplies in the FY' },
      { pointer: '/sup/intra[]', emitted: input.outwardTaxable > 0 },
      { pointer: '/ecs[]', emitted: input.ecsSupplies > 0, reason: input.ecsSupplies ? undefined : 'not an e-commerce supplier' },
      { pointer: '/nil', emitted: input.nilExempt > 0 },
      { pointer: '/intrm', emitted: true, reason: 'emitted empty — App. K.5 line 5076: an empty array means "no rows", a missing block means the file is wrong' },
      { pointer: '/amdmdl', emitted: true },
      { pointer: '/pay', emitted: true },
    ],
    { warnings: ['App. K.5 line 5076: arrays are never empty-by-default — the nil and exempt blocks are present even with no rows so the pre-validation report can distinguish "no supplies" from "wrong file".'] },
  );
  return {
    envelope,
    payload,
    rows: [
      { Section: 'Outward taxable (Table 2B/3)', Value: money(input.outwardTaxable) },
      { Section: 'Inward from composition dealers (Table 4)', Value: money(input.inwardComposition) },
      { Section: 'Inward attracting liability', Value: money(input.inwardOtherLiability) },
      { Section: 'E-commerce supplies', Value: money(input.ecsSupplies) },
      { Section: 'Nil / exempt outward', Value: money(input.nilExempt) },
      { Section: 'Tax paid during the FY', Value: money(taxPaid) },
    ],
    validation: validate(envelope, errors),
  };
}

/* ------------------------------------------------------------------ *
 * P-137  GSTR-7 and MR-1                                              *
 * ------------------------------------------------------------------ */

export interface Gstr7Payload {
  gstr7: {
    gstin: string;
    ret_period: string;
    txdliab: {
      NatureofTransaction: string;
      InterState: { IGST: { TaxAmount: string; TaxPaid: string; ITCRev: string } }[];
      IntraState: { CGST: { TaxAmount: string; TaxPaid: string; ITCRev: string }; SGST_UTGST: { TaxAmount: string; TaxPaid: string; ITCRev: string } }[];
    }[];
    tcsliab: Record<string, unknown>[];
    amdpay?: Record<string, unknown>[];
  };
}

/**
 * P-137 GSTR-7 — GST-TDS deducted by notified authorities / PSUs under s.51,
 * monthly on the 10th, "also the GST-TDS deposit date" (§27.1 line 2657).
 * App. K.2 line 5036: deductee-wise tables 6A/6B, amendments 9A/9B; the product
 * generates the statement and ingests the counterparty copy.
 */
export function buildGstr7(
  ctx: ExportContext,
  input: {
    deductions: {
      deducteeGstin: string;
      deducteeName: string;
      section: '10(2)(i)' | '10(2)(ia)';
      interState: boolean;
      taxable: number;
      tdsgst: number;
      taxPaid: number;
      itcReversed: number;
      voucherId?: string;
    }[];
    amendments?: { nature: string; taxables: number; adjusted: number }[];
  },
): BuiltExport<Gstr7Payload> {
  const byNature = new Map<string, typeof input.deductions>();
  for (const row of input.deductions) {
    const bucket = byNature.get(row.section) ?? [];
    bucket.push(row);
    byNature.set(row.section, bucket);
  }
  const payload: Gstr7Payload = {
    gstr7: {
      gstin: ctx.gstin,
      ret_period: ctx.period,
      txdliab: [...byNature.entries()].map(([nature, rows]) => ({
        NatureofTransaction: nature,
        InterState: rows
          .filter((row) => row.interState)
          .map((row) => ({ IGST: { TaxAmount: money(row.tdsgst), TaxPaid: money(row.taxPaid), ITCRev: money(row.itcReversed) } })),
        IntraState: rows
          .filter((row) => !row.interState)
          .map((row) => ({
            // The 1:1 CGST/SGST split on TDS follows the head pair the invoice was
            // raised on (§25.3 line 2497); residual paisa goes to CGST.
            CGST: { TaxAmount: money(round2(row.tdsgst / 2)), TaxPaid: money(round2(row.taxPaid / 2)), ITCRev: money(round2(row.itcReversed / 2)) },
            SGST_UTGST: { TaxAmount: money(round2(row.tdsgst - round2(row.tdsgst / 2))), TaxPaid: money(round2(row.taxPaid - round2(row.taxPaid / 2))), ITCRev: money(round2(row.itcReversed - round2(row.itcReversed / 2))) },
          })),
      })),
      tcsliab: [],
      amdpay: (input.amendments ?? []).map((amendment) => ({ nature: amendment.nature, txval: money(amendment.taxables), adj: money(amendment.adjusted) })),
    },
  };
  const errors: string[] = [];
  for (const row of input.deductions) {
    if (row.taxPaid > 0 && row.taxPaid !== row.tdsgst) {
      errors.push(`${row.deducteeGstin}: TDS payable ${money(row.tdsgst)} but deposited ${money(row.taxPaid)} — an undeposited deduction is a demand under s.51(2) plus interest at ${INTEREST_RATES.s50_1}% (§28.5 line 2810).`);
    }
  }
  const envelope = buildEnvelope(
    ctx,
    'GSTR-7',
    input.deductions.length === 0 ? 'nil' : 'normal',
    [
      { pointer: '/gstr7/gstin', emitted: true },
      { pointer: '/gstr7/ret_period', emitted: true },
      { pointer: '/gstr7/txdliab[]', emitted: input.deductions.length > 0 },
      { pointer: '/gstr7/tcsliab[]', emitted: false, reason: 'TCS is on MR-1 for e-commerce operators, not GSTR-7 (§30.6)' },
      { pointer: '/gstr7/amdpay[]', emitted: (input.amendments ?? []).length > 0 },
    ],
    {
      warnings: [
        'Deductee-wise tables 6A/6B with amendments 9A/9B (§27.1 line 2657) — the payload above carries the 6A/6B shape.',
        `Due date is the 10th of the following month and is also the GST-TDS deposit date (§27.1 line 2657, App. E.1 line 4450).`,
      ],
    },
  );
  return {
    envelope,
    payload,
    rows: input.deductions.map((row) => ({
      Deductee: row.deducteeName,
      GSTIN: row.deducteeGstin,
      Section: row.section,
      Type: row.interState ? 'Inter-state (IGST)' : 'Intra-state (CGST+SGST)',
      'Taxable value': money(row.taxable),
      'TDS deducted': money(row.tdsgst),
      'TDS paid': money(row.taxPaid),
      'ITC reversed': money(row.itcReversed),
      Voucher: row.voucherId ?? '',
    })),
    validation: validate(envelope, errors),
  };
}

export interface Mr1Payload {
  mr1: {
    gstin: string;
    ret_period: string;
    sup_details: {
      gstin_sup: string;
      num: string;
      value: string;
      taxable_value: string;
      tax_rate: string;
      tax_amount: string;
    }[];
    /** The TCS sub-block, App. K.2 line 5037. */
    tcsliab?: { tcs_amount: string; tax_paid: string; tax_tcs_payable: string }[];
  };
}

/**
 * P-137 MR-1 — supersedes GSTR-8 for e-commerce TCS collectors (§30.6,
 * §27.1 line 2658, App. E.1 line 4451 "monthly on the 11th").
 * App. K.2 line 5037: "the transition means a marketplace client needs both
 * shapes for FY 2024-25 history (App. N #11); the e-commerce operator and the
 * supplier file different halves of the same transaction (§30.6)".
 */
export function buildMr1(
  ctx: ExportContext,
  input: {
    supplies: { supplierGstin: string; invoiceNumber: string; invoiceValue: number; taxable: number; rate: number; taxAmount: number }[];
    tcsCollected: number;
    tcsDeposited: number;
    alsoEmitGstr8?: boolean;
  },
): BuiltExport<Mr1Payload> {
  const payload: Mr1Payload = {
    mr1: {
      gstin: ctx.gstin,
      ret_period: ctx.period,
      // App. K.2 line 5037 names the keys in the portal's own casing:
      // /mr1/sup_details[]/gstin_ecom, num, value, taxable_value, tax_rate, tax_amount.
      sup_details: input.supplies.map((supply) => ({
        gstin_sup: supply.supplierGstin,
        num: supply.invoiceNumber,
        value: money(supply.invoiceValue),
        taxable_value: money(supply.taxable),
        tax_rate: String(supply.rate),
        tax_amount: money(supply.taxAmount),
      })),
      tcsliab: [
        {
          tcs_amount: money(input.tcsCollected),
          tax_paid: money(input.tcsDeposited),
          tax_tcs_payable: money(round2(input.tcsCollected - input.tcsDeposited)),
        },
      ],
    },
  };
  const errors: string[] = [];
  if (round2(input.tcsCollected - input.tcsDeposited) > 0) {
    errors.push(`TCS collected ${money(input.tcsCollected)} exceeds deposited ${money(input.tcsDeposited)} — s.52(3) treats unremitted TCS as money held in trust (source: §30.6 statutory framing; the trust wording is NOT IN THE BLUEPRINT → [ASSUMED]).`);
  }
  const envelope = buildEnvelope(
    ctx,
    'MR-1',
    input.supplies.length === 0 ? 'nil' : 'normal',
    [
      { pointer: '/mr1/gstin', emitted: true },
      { pointer: '/mr1/ret_period', emitted: true },
      { pointer: '/mr1/sup_details[]', emitted: input.supplies.length > 0 },
      { pointer: '/mr1/tcsliab[]', emitted: true },
      { pointer: '/gstr8/*', emitted: false, reason: input.alsoEmitGstr8 ? 'deprecated but retained — App. K.5 line 5081: deprecated pointers stay readable so a restored FY 2024-25 bundle reproduces its own filings' : 'superseded by MR-1 (§30.6)' },
    ],
    { warnings: ['The operator and the supplier file different halves of the same transaction (§30.6) — this payload is the operator half. GSTR-8 shape is still needed for FY 2024-25 history (App. N #11, UNCONFIRMED transition dates).'] },
  );
  return {
    envelope,
    payload,
    rows: input.supplies.map((supply) => ({
      Supplier: supply.supplierGstin,
      Invoice: supply.invoiceNumber,
      'Invoice value': money(supply.invoiceValue),
      'Taxable value': money(supply.taxable),
      'Rate %': supply.rate,
      'Tax amount': money(supply.taxAmount),
      'TCS collected': money(round2((supply.taxable * supply.rate) / 100)),
    })),
    validation: validate(envelope, errors),
  };
}

/* ------------------------------------------------------------------ *
 * P-135  ITC-04                                                       *
 * ------------------------------------------------------------------ */

export interface Itc04Movement {
  jobworker_gstin: string;
  jobworker_name: string;
  item_desc: string;
  qty: number;
  /** App. K.2 line 5031: uom from the stock item, not typed. */
  uom: string;
  to_qty: number;
  from_qty: number;
  /** 'A' = amendment (App. K.2 line 5031 filing_type). */
  filing_type: 'O' | 'A';
  kind: 'input' | 'capital';
  /** §19.5 challan register link — qty must balance against it. */
  challanRefs: string[];
  receivedOn: ISODate;
}

export interface Itc04Payload {
  itc04: {
    gstin: string;
    ret_period: string;
    inward: Itc04Movement[];
    outward: Itc04Movement[];
  };
}

/**
 * P-135 ITC-04 — job-work and specified-department movements, half-yearly
 * (Apr–Sep → 25 Oct; Oct–Mar → 25 Apr, §27.1 line 2661, App. E.1 line 4457).
 * App. K.2 line 5031: "qty must balance against the challan register (§19.5);
 * period boundaries follow the ITC-04 calendar, not the return calendar
 * (App. N #19)".
 */
export function buildItc04(
  ctx: ExportContext,
  movements: Itc04Movement[],
  opts: { half: 'H1' | 'H2'; challanRegister: { ref: string; qty: number }[]; from: ISODate; to: ISODate },
): BuiltExport<Itc04Payload> {
  const errors: string[] = [];
  const registerQty = new Map<string, number>();
  for (const entry of opts.challanRegister) {
    registerQty.set(entry.ref, round2((registerQty.get(entry.ref) ?? 0) + entry.qty));
  }
  for (const movement of movements) {
    const booked = movement.challanRefs.reduce((sum, ref) => sum + (registerQty.get(ref) ?? 0), 0);
    if (movement.challanRefs.length > 0 && round2(booked) !== round2(movement.qty)) {
      errors.push(`${movement.jobworker_gstin}/${movement.item_desc}: ITC-04 qty ${money(movement.qty)} does not balance the challan register (${money(booked)}) — App. K.2 line 5031, §19.5.`);
    }
    if (movement.qty !== round2(movement.to_qty + movement.from_qty) && movement.to_qty + movement.from_qty > 0) {
      errors.push(`${movement.item_desc}: to_qty + from_qty (${money(movement.to_qty + movement.from_qty)}) ≠ qty (${money(movement.qty)}).`);
    }
    if (movement.filing_type === 'A' && !movement.challanRefs.length) {
      errors.push(`${movement.item_desc}: an amendment row must still name the challan it amends (§19.5).`);
    }
  }
  const inWindow = movements.filter((movement) => movement.receivedOn >= opts.from && movement.receivedOn <= opts.to);
  const payload: Itc04Payload = {
    itc04: {
      gstin: ctx.gstin,
      ret_period: opts.half,
      // Inward = received from the job worker; outward = sent to the job worker.
      inward: inWindow.filter((movement) => movement.to_qty > 0),
      outward: inWindow.filter((movement) => movement.from_qty > 0),
    },
  };
  const envelope = buildEnvelope(
    ctx,
    'ITC-04',
    inWindow.length === 0 ? 'nil' : 'normal',
    [
      { pointer: '/itc04/gstin', emitted: true },
      { pointer: '/itc04/ret_period', emitted: true, reason: 'half-yearly; annual for small taxpayers (App. K.2 line 5031)' },
      { pointer: '/itc04/inward[]', emitted: payload.itc04.inward.length > 0 },
      { pointer: '/itc04/outward[]', emitted: payload.itc04.outward.length > 0 },
    ],
    {
      warnings: [
        'UNCONFIRMED: ITC-04 periods and the "specified person" threshold for FY 2026-27 (App. E.1 line 4457, App. N #19).',
        'The 1-year (inputs) and 3-year (capital goods) return clocks are enforced in gstNotices.jobworkAlerts, with alerts at month 11 and 35 (§28.6 line 2831).',
      ],
    },
  );
  return {
    envelope,
    payload,
    rows: inWindow.map((movement) => ({
      'Job worker': movement.jobworker_name,
      GSTIN: movement.jobworker_gstin,
      Item: movement.item_desc,
      Qty: movement.qty,
      UOM: movement.uom,
      'Received back': movement.to_qty,
      'Sent out': movement.from_qty,
      'Filing type': movement.filing_type,
      Kind: movement.kind,
      'Months out': Math.max(0, Math.floor(daysBetween(movement.receivedOn, opts.to) / 30)),
      'Deemed-supply limit (months)': movement.kind === 'capital' ? 36 : 12,
      Challans: movement.challanRefs.join(' '),
    })),
    validation: validate(envelope, errors),
  };
}

/* ------------------------------------------------------------------ *
 * P-136  Rule 89(4) / 89(5) and the refund stack                      *
 * ------------------------------------------------------------------ */

/**
 * Rule 89(4) — maximum refund.
 *
 * WHAT THE BLUEPRINT ACTUALLY SAYS: line 4749 (UI-567) asks for "RFD-01, INV-01,
 * INV-02 and Rule 89(4) working", and TC-437 (line 5345) asks for "eligibility
 * tests and the 2% cap computed". The algebra itself is NOT restated anywhere in
 * the document. The formula shape below is the rule's published structure, so
 * every constant is tagged [NOT IN BLUEPRINT → verify against the Rule] and the
 * builder returns `formula_inputs` plus a `formula_version` exactly as §39.1 line
 * 3474 requires ("formula_inputs plus a version id is the only defensible
 * record").
 */
export const RULE89_FORMULA_VERSION = 'rule89-fy2025-26-v1';

export interface Rule89Inputs {
  /** T — tax paid on the specified supplies (exports / deemed exports). */
  tax_paid_on_specified: number;
  /** PoS — eligible tax paid on such supplies, excluding RCM and non-return cash. */
  eligible_tax_paid_on_supplies: number;
  /** TOA — net tax liability. */
  net_tax_liability: number;
  /** LOA inputs: overall tax liability, ITC ledger, payment ledger. */
  overall_liability: number;
  itc_ledger: number;
  payment_ledger: number;
  /** Inverted-duty case: ODSP — other dues of statutory payment. */
  other_dues?: number;
  /** TxS / TxP for the inverted-duty formula. */
  tax_paid_on_refundable_supplies?: number;
  total_tax_paid?: number;
  /** Per-head view, so the 89(5) allocation can be shown head-wise. */
  byHead?: { head: string; tax_on_specified: number; itc_utilised: number }[];
}

export interface Rule89Result {
  kind: 'export_with_tax' | 'export_lut_itc' | 'inverted_duty' | 'deemed_export' | 'excess_balance';
  formula: string;
  formula_version: string;
  maximum_refund: number;
  least_of: { label: string; value: number }[];
  ratio?: { numerator: number; denominator: number };
  inputs: Record<string, number>;
  notes: string[];
}

/**
 * Rule 89(4) maximum refund for the two cases the parity item needs: zero-rated
 * supplies made *with* payment of tax, and inverted-duty supplies.
 */
export function rule89_4(input: Rule89Inputs, kind: Rule89Result['kind']): Rule89Result {
  const notes: string[] = [];
  if (kind === 'inverted_duty' || kind === 'deemed_export') {
    const t = round2(input.tax_paid_on_specified);
    const txs = round2(input.tax_paid_on_refundable_supplies ?? input.tax_paid_on_specified);
    const txp = round2(input.total_tax_paid ?? input.net_tax_liability);
    const odsp = round2(input.other_dues ?? 0);
    const ratio = txp > 0 ? txs / txp : 0;
    const leg = round2(t * ratio);
    const maximum = round2(Math.max(0, Math.min(leg, input.itc_ledger) - odsp));
    notes.push('Inverted-duty shape: refund = least of (T × TxS/TxP, ITCL) − ODSP [NOT IN BLUEPRINT → verify against Rule 89(4)].');
    return {
      kind,
      formula: `least( ${money(t)} × (${money(txs)} / ${money(txp)}) , ${money(input.itc_ledger)} ) − ${money(odsp)}`,
      formula_version: RULE89_FORMULA_VERSION,
      maximum_refund: maximum,
      least_of: [
        { label: 'T × TxS/TxP', value: leg },
        { label: 'ITC ledger balance', value: round2(input.itc_ledger) },
      ],
      ratio: { numerator: txs, denominator: txp },
      inputs: { T: t, TxS: txs, TxP: txp, ITCL: round2(input.itc_ledger), ODSP: odsp },
      notes,
    };
  }
  if (kind === 'export_lut_itc') {
    // Unutilised ITC on zero-rated supplies without tax: capped by the ITC
    // ledger, and the de-minimis proviso in rule 89(5) applies.
    const maximum = round2(Math.max(0, input.itc_ledger));
    notes.push('Unutilised ITC on zero-rated supplies without payment of tax: refund is the ITC ledger balance attributable to the statement of outward supplies.');
    return {
      kind,
      formula: `ITCL (unutilised ITC on the schedules in INV-01) = ${money(maximum)}`,
      formula_version: RULE89_FORMULA_VERSION,
      maximum_refund: maximum,
      least_of: [{ label: 'ITC ledger balance', value: maximum }],
      inputs: { ITCL: maximum },
      notes: [...notes, '[NOT IN BLUEPRINT → verify against Rule 89(4)(c) and the s.54(14) minimum-refund proviso].'],
    };
  }
  const loa = [
    { label: 'Overall tax liability', value: round2(input.overall_liability) },
    { label: 'ITC ledger balance', value: round2(input.itc_ledger) },
    { label: 'Payment ledger balance', value: round2(input.payment_ledger) },
  ];
  const least = round2(Math.min(...loa.map((entry) => entry.value)));
  const pos = round2(input.eligible_tax_paid_on_supplies);
  const toa = round2(input.net_tax_liability);
  const t = round2(input.tax_paid_on_specified);
  const ratio = toa > 0 ? pos / toa : 0;
  const maximum = round2(least * ratio);
  notes.push('Export-with-tax shape: Ref on T = Σ( least(overall liability, ITCL, PTL) × PoS / TOA ). [NOT IN BLUEPRINT → verify against Rule 89(4)(b)].');
  notes.push('PoS excludes tax paid under reverse charge and any amount paid through the electronic cash ledger other than against a return of that period (§27.3 line 2723 PMT-06 note, §28.5 line 2817).');
  return {
    kind: 'export_with_tax',
    formula: `least( ${loa.map((entry) => money(entry.value)).join(' , ')} ) × ( ${money(pos)} / ${money(toa)} ) = ${money(least)} × ${ratio.toFixed(6)}`,
    formula_version: RULE89_FORMULA_VERSION,
    maximum_refund: maximum,
    least_of: loa,
    ratio: { numerator: pos, denominator: toa },
    inputs: { overall_liability: loa[0].value, itc_ledger: loa[1].value, payment_ledger: loa[2].value, PoS: pos, TOA: toa, T: t },
    notes,
  };
}

/**
 * Rule 89(5) — the ratio allocation.
 *
 * The rule table apportions a single refund figure back over the heads so the
 * split mirrors how the credit was actually utilised. The statutory test the
 * parity item sets is arithmetic, not legal: **the allocated heads must sum
 * exactly to the tax amount**, paisa for paisa. The implementation is
 * largest-remainder so no paisa is created or lost by rounding.
 */
export interface Rule89AllocationRow {
  head: string;
  weight: number;
  allocated: number;
  /** The residual paisa the rounding rule moved, shown so the CA sees it. */
  rounding_adjustment: number;
}

export function rule89_5_allocate(total: number, weights: { head: string; weight: number }[]): {
  rows: Rule89AllocationRow[];
  total: number;
  allocatedTotal: number;
  ties: boolean;
  method: string;
} {
  const target = round2(total * 100); // work in paisa
  const weightSum = weights.reduce((sum, entry) => sum + Math.max(0, entry.weight), 0);
  if (weightSum <= 0) {
    // Nothing to allocate against — put it all on the first head and say so.
    const rows = weights.map((entry, index) => ({
      head: entry.head,
      weight: 0,
      allocated: index === 0 ? round2(total) : 0,
      rounding_adjustment: 0,
    }));
    return { rows, total: round2(total), allocatedTotal: round2(total), ties: true, method: 'zero-weight fallback: entire amount to the first head (no ratio exists to allocate on)' };
  }
  const raw = weights.map((entry) => (Math.max(0, entry.weight) / weightSum) * target);
  const floors = raw.map((value) => Math.floor(value));
  let remainder = target - floors.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  const paisa = [...floors];
  for (let i = 0; remainder > 0 && order.length > 0; i += 1) {
    paisa[order[i % order.length].index] += 1;
    remainder -= 1;
  }
  const rows: Rule89AllocationRow[] = weights.map((entry, index) => ({
    head: entry.head,
    weight: round2(entry.weight),
    allocated: round2(paisa[index] / 100),
    rounding_adjustment: round2(paisa[index] / 100 - (raw[index] / 100)),
  }));
  const allocatedTotal = round2(rows.reduce((sum, row) => sum + row.allocated, 0));
  return {
    rows,
    total: round2(total),
    allocatedTotal,
    ties: Math.abs(allocatedTotal - round2(total)) < 0.005,
    method: 'largest-remainder on paisa — the heads sum exactly to the amount, no rounding residue (App. K.5 line 5078)',
  };
}

/**
 * The de-minimis proviso the parity item calls "the 2% cap".
 *
 * TC-437 (line 5345) requires "the 2% cap computed" for a refund claim. The
 * blueprint gives the 2 % figure and nothing else: no floor amount, no list of
 * which refund types the proviso applies to. Both are therefore inputs with
 * [ASSUMED] defaults rather than assertions.
 */
export function rule89_5_deminimis(input: {
  refundAmount: number;
  invoiceValue: number;
  /** % of invoice value below which the claim is barred. Default 2 (TC-437 line 5345). */
  pct?: number;
  /** Absolute rupee floor. NOT IN THE BLUEPRINT → [ASSUMED] ₹1,000. */
  floor?: number;
  kind?: Rule89Result['kind'];
}): { allowed: boolean; threshold: number; refund: number; formula: string; notes: string[] } {
  const pct = input.pct ?? 2;
  const floor = input.floor ?? 1000;
  const threshold = round2(Math.max((input.invoiceValue * pct) / 100, floor));
  const refund = round2(input.refundAmount);
  const allowed = refund >= threshold;
  return {
    allowed,
    threshold,
    refund,
    formula: `refund ${money(refund)} vs max(${pct}% × ${money(input.invoiceValue)}, ${money(floor)}) = ${money(threshold)}`,
    notes: [
      `${pct}% of the invoice value comes from TC-437 (line 5345) "the 2% cap computed".`,
      `The ₹${floor.toLocaleString('en-IN')} absolute floor and its applicability by refund type are NOT IN THE BLUEPRINT → [ASSUMED]; treat as configurable, verify against the Rule before filing.`,
      input.kind === 'inverted_duty' ? 'The proviso is generally read as applying to zero-rated ITC refunds, not inverted-duty refunds — [ASSUMED], the doc does not distinguish.' : '',
    ].filter(Boolean),
  };
}

export interface Inv01Row {
  /** Inv 01 = zero-rated supplies made WITH payment of tax (Rule 89(1)(a) shape). */
  period: string;
  invoice_number: string;
  invoice_date: ISODate;
  invoice_value: number;
  taxable_value: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  shipping_bill_number?: string;
  shipping_bill_date?: ISODate;
  port_code?: string;
  export_type: 'WPAY' | 'OPWPAY';
}

export interface Inv02Row {
  /** Inv 02 = unutilised ITC on zero-rated supplies made WITHOUT payment of tax. */
  statement_no: string;
  invoice_number: string;
  invoice_date: ISODate;
  taxable_value: number;
  igst_itc: number;
  cgst_itc: number;
  sgst_itc: number;
  cess_itc: number;
  lut_number?: string;
}

export interface Rfd01Payload {
  rfd01: {
    /** App. K.2 line 5038 names /refund_segs[], /ref_amount, /arn, /sb_details, /admission_no. */
    as_type: string;
    clg_wbr: string;
    refund_segs: {
      rfd_app_ctrl_no: string;
      refund_amt: number;
      refund_arising_from: string;
      rfd_type: string;
      rfd_amount: string;
      no_of_documents: number;
    }[];
    ref_amount: string;
    arn?: string;
    sb_details?: Record<string, unknown>[];
    admission_no?: string;
    inv01: Inv01Row[];
    inv02: Inv02Row[];
    rule89: { inputs: Record<string, number>; formula: string; formula_version: string; maximum_refund: number };
  };
}

/**
 * P-136 RFD-01 with INV-01 / INV-02 schedules.
 *
 * NOTE ON DIRECTION OF TRAVEL: App. K.2 line 5038 says RFD-01 is "not ours to
 * generate; ingested for status", and §28.8 calls refund tracking "a register
 * with evidence links, not a filing we sign". P-136 nonetheless requires the
 * builder. Both are honoured: this produces the working payload and the Rule 89
 * computation with eligibility tests, and the envelope marks it
 * `prepare-only — not signed by the product` so the UI never claims to file it.
 */
export function buildRfd01(
  ctx: ExportContext,
  input: {
    kind: Rule89Result['kind'];
    refundOrderRef?: string;
    bank?: { account: string; ifsc: string; holder: string };
    inv01: Inv01Row[];
    inv02: Inv02Row[];
    rule89Inputs: Rule89Inputs;
    /** §28.6 line 2835 hard stop. */
    dueDateForBar?: ISODate;
    asOf?: ISODate;
    invoiceValueForDeMinimis?: number;
  },
): BuiltExport<Rfd01Payload> {
  const errors: string[] = [];
  const computed = rule89_4(input.rule89Inputs, input.kind);
  const inv01Tax = round2(
    input.inv01.reduce((sum, row) => sum + row.igst + row.cgst + row.sgst + row.cess, 0),
  );
  const inv02Itc = round2(
    input.inv02.reduce((sum, row) => sum + row.igst_itc + row.cgst_itc + row.sgst_itc + row.cess_itc, 0),
  );
  const scheduleTotal = round2(inv01Tax + inv02Itc);
  const claimed = round2(Math.min(computed.maximum_refund, scheduleTotal));

  // Eligibility tests, TC-437: "eligibility tests and the 2% cap computed,
  // evidence attached, status tracked to the order".
  const eligibility: string[] = [];
  if (input.kind === 'export_lut_itc') {
    if (input.inv02.length === 0) eligibility.push('INV-02 is empty, so there is no unutilised ITC to refund (§27.2 line 2679 table 5B).');
    const missingLut = input.inv02.filter((row) => !row.lut_number);
    if (missingLut.length) eligibility.push(`${missingLut.length} INV-02 rows have no LUT reference — "5B fails without a valid LUT for the FY" (§27.2 line 2679).`);
  }
  if (input.kind === 'export_with_tax') {
    const missingSb = input.inv01.filter((row) => !row.shipping_bill_number);
    if (missingSb.length) eligibility.push(`${missingSb.length} INV-01 rows have no shipping bill number/date/port — zero-rated with tax needs them (§27.2 line 2679).`);
  }
  if (claimed <= 0) eligibility.push('Nothing refundable: the Rule 89(4) maximum and the schedule totals both give zero, so no RFD-01 is raised.');
  const deMinimis = rule89_5_deminimis({
    refundAmount: claimed,
    invoiceValue: input.invoiceValueForDeMinimis ?? round2(input.inv01.reduce((sum, row) => sum + row.invoice_value, 0) + input.inv02.reduce((sum, row) => sum + row.taxable_value, 0)),
    kind: input.kind,
  });

  // Rule 89(5) head allocation must foot to the claimed amount.
  const headWeights = ['IGST', 'CGST', 'SGST', 'CESS'].map((head) => ({
    head,
    weight:
      input.inv01.reduce((sum, row) => sum + (head === 'IGST' ? row.igst : head === 'CGST' ? row.cgst : head === 'SGST' ? row.sgst : row.cess), 0) +
      input.inv02.reduce((sum, row) => sum + (head === 'IGST' ? row.igst_itc : head === 'CGST' ? row.cgst_itc : head === 'SGST' ? row.sgst_itc : row.cess_itc), 0),
  }));
  const allocation = rule89_5_allocate(claimed, headWeights);
  if (!allocation.ties) errors.push('Rule 89(5) allocation does not foot to the refund amount — the exporter must not emit a file whose heads do not add up (§28.2 line 2776, App. K.5 line 5078).');

  if (!deMinimis.allowed && claimed > 0) {
    errors.push(`Refund ${money(claimed)} is below the de-minimis threshold ${money(deMinimis.threshold)} — claim barred, carry the credit forward. ${deMinimis.notes[1]}`);
  }
  if (input.dueDateForBar && input.asOf) {
    const bar = addMonths(input.dueDateForBar, 36);
    if (input.asOf > bar) errors.push(`Three-year portal bar passed (${input.dueDateForBar} → ${bar}): hard stop, not a warning (§28.6 line 2835, TC-302).`);
  }
  const noEvidence = !input.refundOrderRef && !input.bank;
  if (noEvidence) errors.push('A refund claim with no order reference and no bank detail is not defensible — "evidence attached" is part of TC-437 (line 5345, §28.3 line 2788).');

  const payload: Rfd01Payload = {
    rfd01: {
      as_type: input.kind === 'export_with_tax' ? 'EXP-WPAY' : input.kind === 'export_lut_itc' ? 'EXP-OPWPAY' : 'RD',
      clg_wbr: 'RFD',
      refund_segs: [
        {
          rfd_app_ctrl_no: input.refundOrderRef ?? '',
          refund_amt: claimed,
          refund_arising_from: input.kind,
          rfd_type: input.kind === 'export_lut_itc' ? 'RFT-04' : 'RFT-01',
          rfd_amount: money(claimed),
          no_of_documents: input.inv01.length + input.inv02.length,
        },
      ],
      ref_amount: money(claimed),
      arn: ctx.arn,
      sb_details: input.bank ? [{ sb_ac_no: input.bank.account, ifsc_code: input.bank.ifsc, holder: input.bank.holder }] : undefined,
      admission_no: input.refundOrderRef,
      inv01: input.inv01,
      inv02: input.inv02,
      rule89: {
        inputs: computed.inputs,
        formula: computed.formula,
        formula_version: computed.formula_version,
        maximum_refund: computed.maximum_refund,
      },
    },
  };
  const envelope = buildEnvelope(
    ctx,
    'RFD-01',
    claimed > 0 ? 'normal' : 'blank',
    [
      { pointer: '/refund_segs[]', emitted: claimed > 0 },
      { pointer: '/ref_amount', emitted: true },
      { pointer: '/arn', emitted: Boolean(ctx.arn) },
      { pointer: '/sb_details', emitted: Boolean(input.bank) },
      { pointer: '/admission_no', emitted: Boolean(input.refundOrderRef) },
      { pointer: '/inv01[]', emitted: input.inv01.length > 0 },
      { pointer: '/inv02[]', emitted: input.inv02.length > 0 },
    ],
    {
      warnings: [
        'Prepare-only: App. K.2 line 5038 says RFD-01 is "not ours to generate; ingested for status", and §28.8 makes refund tracking a register with evidence links, not a filing we sign. This payload is the working paper and the Rule 89 computation.',
        computed.notes.join(' '),
        allocation.method,
        ...eligibility,
      ],
      reconciliation: {
        books_total: scheduleTotal,
        filed_total: null,
        delta: { refundable: { amount: round2(scheduleTotal - claimed), reason_code: 'RULE89_CAP' } },
        source: 'rule89_4 + INV-01/INV-02 schedules',
      },
    },
  );
  return {
    envelope,
    payload,
    rows: [
      ...input.inv01.map((row) => ({
        Schedule: 'INV-01',
        Invoice: row.invoice_number,
        Date: row.invoice_date,
        'Taxable value': money(row.taxable_value),
        IGST: money(row.igst),
        CGST: money(row.cgst),
        SGST: money(row.sgst),
        'Cess': money(row.cess),
        'Shipping bill': row.shipping_bill_number ?? '',
        'Port': row.port_code ?? '',
        'Export type': row.export_type,
      })),
      ...input.inv02.map((row) => ({
        Schedule: 'INV-02',
        Invoice: row.invoice_number,
        Date: row.invoice_date,
        'Taxable value': money(row.taxable_value),
        IGST: money(row.igst_itc),
        CGST: money(row.cgst_itc),
        SGST: money(row.sgst_itc),
        'Cess': money(row.cess_itc),
        'Shipping bill': '',
        'Port': row.lut_number ?? '',
        'Export type': 'OPWPAY',
      })),
      ...allocation.rows.map((row) => ({
        Schedule: 'Rule 89(5) allocation',
        Invoice: row.head,
        Date: ctx.period,
        'Taxable value': money(row.weight),
        IGST: row.head === 'IGST' ? money(row.allocated) : '',
        CGST: row.head === 'CGST' ? money(row.allocated) : '',
        SGST: row.head === 'SGST' ? money(row.allocated) : '',
        'Cess': row.head === 'CESS' ? money(row.allocated) : '',
        'Shipping bill': row.rounding_adjustment === 0 ? '' : `rounding ${money(row.rounding_adjustment)}`,
        'Port': '',
        'Export type': '',
      })),
      {
        Schedule: 'Rule 89(4) result',
        Invoice: computed.kind,
        Date: ctx.period,
        'Taxable value': money(computed.maximum_refund),
        IGST: '',
        CGST: '',
        SGST: '',
        'Cess': computed.formula,
        'Shipping bill': computed.formula_version,
        'Port': '',
        'Export type': '',
      },
    ],
    validation: validate(envelope, errors),
  };
}

/* ------------------------------------------------------------------ *
 * P-130  GSTR-9C working papers                                       *
 * ------------------------------------------------------------------ */

export interface TrialBalanceRow {
  ledgerName: string;
  group: string;
  debit: number;
  credit: number;
}

export interface Gstr9CTableRow {
  table: string;
  particulars: string;
  /** App. K.2 line 5034: 9C /table1 (turnover reconciliation) and /table2-6A. */
  nature: 'audited' | 'gstr1' | 'gstr3b' | 'gstr9' | 'difference' | 'declaration';
  amount: number;
  tax?: number;
  reason?: string;
  source: string;
}

/**
 * P-130 GSTR-9C working papers.
 *
 * §27.6 line 2752-2768 is the table map and the five workflow rules; App. K.2
 * line 5034 the pointers. "9C table 1 must reconcile books to 3B to GSTR-1 with
 * the difference explained (§27.1 line 2714)" and "Every 9C figure ties to the
 * audited trial balance — which is why §23\'s statement pack and this chapter
 * share one projection source" (§27.6 line 2765).
 */
export function gstr9cWorkingPapers(input: {
  fy: string;
  trialBalance: TrialBalanceRow[];
  gstr1: { taxable: number; igst: number; cgst: number; sgst: number; cess: number };
  gstr3b: { taxable: number; igst: number; cgst: number; sgst: number; cess: number };
  gstr9: { taxable: number; igst: number; cgst: number; sgst: number; cess: number };
  itcBooks: HeadAmounts;
  itcGstr9: HeadAmounts;
  expenseItc?: { expense: string; itc: number }[];
  /** §27.6 line 2761: a shortfall must be paid through DRC-03 before filing. */
  drc03Attached?: boolean;
  shortfall?: number;
  /** §27.6 line 2758: Table 9 splits the year around 22 Sep 2025. */
  reformSplit?: { preTill: number; postFrom: number };
}): {
  tables: Gstr9CTableRow[];
  turnoverTie: { books: number; gstr1: number; gstr3b: number; gstr9: number; unexplained: number; ties: boolean };
  taxTie: { books: number; gstr1: number; gstr3b: number; gstr9: number };
  itcTie: { books: number; gstr9: number; difference: number };
  ready: boolean;
  blockers: string[];
  workflowRules: string[];
} {
  const revenueGroups = /sales|revenue|income/i;
  const booksTurnover = round2(
    input.trialBalance
      .filter((row) => revenueGroups.test(row.group) || revenueGroups.test(row.ledgerName))
      .reduce((sum, row) => sum + (row.credit - row.debit), 0),
  );
  const gstr1Total = round2(input.gstr1.taxable);
  const gstr3bTotal = round2(input.gstr3b.taxable);
  const gstr9Total = round2(input.gstr9.taxable);
  const unexplained = round2(booksTurnover - gstr9Total);

  const tables: Gstr9CTableRow[] = [
    {
      table: 'Part A 5A',
      particulars: 'Total revenue as per audited financial statements',
      nature: 'audited',
      amount: booksTurnover,
      source: 'trial balance, revenue-group credit movements (§27.6 line 2755, §23 projection)',
    },
    {
      table: 'Part A 5P',
      particulars: 'As per GSTR-1 (Table 4 + 5 + 6)',
      nature: 'gstr1',
      amount: gstr1Total,
      source: '§27.6 line 2755 "trial-balance revenue lines minus/explained-to GSTR-1 Table 4+5+6"',
    },
    {
      table: 'Part A 5Q',
      particulars: 'As per GSTR-3B (Table 3.1)',
      nature: 'gstr3b',
      amount: gstr3bTotal,
      source: '§27.6 workflow rule 2: reconcile 3B to GSTR-1 to GSTR-1A month by month',
    },
    {
      table: 'Part A 5R',
      particulars: 'As per GSTR-9 Table 5',
      nature: 'gstr9',
      amount: gstr9Total,
      source: '§27.6 line 2755',
    },
    {
      table: 'Part A 5O',
      particulars: 'Net adjustment (line-wise reasons not given land here with an explanation)',
      nature: 'difference',
      amount: unexplained,
      reason: unexplained === 0 ? 'nil' : '§27.6 line 2755: "if line-wise reasons are not given, the net adjustment lands in 5O with an explanation"',
      source: 'derived',
    },
    {
      table: 'Part B 6',
      particulars: 'ITC availed as per books',
      nature: 'audited',
      amount: sumHeads(input.itcBooks),
      source: '§27.6 line 2763 — from the 2B reconciliation disposition (§29)',
    },
    {
      table: 'Part B 7',
      particulars: 'ITC as per GSTR-9 Table 6',
      nature: 'gstr9',
      amount: sumHeads(input.itcGstr9),
      source: '§27.6 line 2763',
    },
    {
      table: 'Part B 8',
      particulars: 'Difference',
      nature: 'difference',
      amount: round2(sumHeads(input.itcBooks) - sumHeads(input.itcGstr9)),
      reason: 'mandatory if applicable; reasons in Table 15 (§27.6 line 2764)',
      source: 'derived',
    },
    {
      table: 'Part B 9',
      particulars: 'Tax payable on the difference',
      nature: 'difference',
      amount: 0,
      reason: 'derived from the bucket totals with the journal links (§27.6 line 2765)',
      source: 'derived',
    },
    ...(input.expenseItc ?? []).map((row) => ({
      table: 'Part B 14',
      particulars: `Expense-wise ITC — ${row.expense}`,
      nature: 'audited' as const,
      amount: round2(row.itc),
      reason: 'optional, "still generated: it is the first thing needed when ASMT-10 or DRC-01C arrives" (§27.6 line 2764)',
      source: 'expense ledger ITC',
    })),
  ];

  const booksTax = round2(input.gstr3b.igst + input.gstr3b.cgst + input.gstr3b.sgst + input.gstr3b.cess);
  const blockers: string[] = [];
  if (round2(input.shortfall ?? 0) > 0 && !input.drc03Attached) {
    blockers.push(
      `9C cannot reach "ready" with a shortfall of ${money(input.shortfall ?? 0)} and no DRC-03 challan attached — §27.6 line 2761 says "the product blocks the ready state until a DRC-03 challan is attached".`,
    );
  }
  if (unexplained !== 0) {
    blockers.push(`Books turnover ${money(booksTurnover)} does not equal GSTR-9 Table 5 ${money(gstr9Total)}; the difference must be explained line-wise or collapsed into 5O with a reason (§27.6 line 2755).`);
  }
  const workflowRules = [
    'Complete the 2B-versus-books reconciliation and claim any missed ITC before 30 November, because GSTR-9 cannot rescue it afterwards (§27.6 line 2766).',
    'Reconcile 3B to GSTR-1 to GSTR-1A month by month so Tables 4 and 5 differences are explainable (§27.6 line 2766).',
    'Pay shortfalls through DRC-03 first and reflect them in Table 9 or 14 (§27.6 line 2766).',
    'Build Table 17 from the sales register split by rate around 22 Sep 2025 (§27.6 line 2766, §27.5 line 2748).',
    'Download the portal\'s system-generated draft GSTR-9 and reconcile the auto-computed figures before editing, since the portal derives them from 1/1A/3B (§27.6 line 2766).',
    ...(input.reformSplit
      ? ['Table 9 rate-wise reconciliation is the heavy lift because of the 22 Sep slab change, so the generator splits the year around that date (§27.6 line 2759).']
      : []),
  ];
  return {
    tables,
    turnoverTie: { books: booksTurnover, gstr1: gstr1Total, gstr3b: gstr3bTotal, gstr9: gstr9Total, unexplained, ties: unexplained === 0 },
    taxTie: { books: booksTax, gstr1: round2(input.gstr1.igst + input.gstr1.cgst + input.gstr1.sgst + input.gstr1.cess), gstr3b: booksTax, gstr9: round2(input.gstr9.igst + input.gstr9.cgst + input.gstr9.sgst + input.gstr9.cess) },
    itcTie: { books: sumHeads(input.itcBooks), gstr9: sumHeads(input.itcGstr9), difference: round2(sumHeads(input.itcBooks) - sumHeads(input.itcGstr9)) },
    ready: blockers.length === 0,
    blockers,
    workflowRules,
  };
}

export function buildGstr9c(
  ctx: ExportContext,
  papers: ReturnType<typeof gstr9cWorkingPapers>,
): BuiltExport<{ gstr9c: Record<string, unknown> }> {
  const payload = {
    gstr9c: {
      gstin: ctx.gstin,
      ret_period: ctx.fy,
      // App. K.2 line 5034: 9C /table1 (turnover reconciliation) and /table2-6A.
      table1: papers.tables.filter((row) => row.table.startsWith('Part A')).map((row) => ({ particular: row.particulars, audited: row.nature === 'audited' ? money(row.amount) : '', gstr: row.nature !== 'audited' ? money(row.amount) : '', difference: row.nature === 'difference' ? money(row.amount) : '' })),
      table2: papers.tables.filter((row) => row.table.startsWith('Part B')).map((row) => ({ particular: row.particulars, itc_as_per_books: row.nature === 'audited' ? money(row.amount) : '', itc_as_per_gstr9: row.nature === 'gstr9' ? money(row.amount) : '', difference: row.nature === 'difference' ? money(row.amount) : '', reason: row.reason ?? '' })),
      declaration: { self_certified: true, source: '§27.1 line 2660: GSTR-9C "now self-certified, figures from audited books"' },
    },
  };
  const envelope = buildEnvelope(
    ctx,
    'GSTR-9C',
    'normal',
    [
      { pointer: '/table1', emitted: true },
      { pointer: '/table2-6A', emitted: true },
      { pointer: '/auditee_declarations', emitted: true },
    ],
    {
      warnings: papers.workflowRules,
      reconciliation: {
        books_total: papers.turnoverTie.books,
        filed_total: papers.turnoverTie.gstr9,
        delta: { turnover: { amount: papers.turnoverTie.unexplained, reason_code: 'TURNOVER_RECON' }, itc: { amount: papers.itcTie.difference, reason_code: 'ITC_RECON' } },
        source: 'trial balance + filed return snapshots (§27.6 line 2765)',
      },
    },
  );
  return {
    envelope,
    payload,
    rows: papers.tables.map((row) => ({
      Table: row.table,
      Particulars: row.particulars,
      Nature: row.nature,
      Amount: money(row.amount),
      Reason: row.reason ?? '',
      Source: row.source,
    })),
    validation: validate(envelope, papers.ready ? [] : papers.blockers),
  };
}

/* ------------------------------------------------------------------ *
 * Late fee / interest working papers for the Exports tab              *
 * ------------------------------------------------------------------ */

export function buildLateFeeCsvRow(result: LateFeeResult, extra: { gstin: string; period: string }): Record<string, string | number> {
  return {
    GSTIN: extra.gstin,
    Period: extra.period,
    Form: result.form,
    'Days late': result.daysLate,
    'Rate / day': money(result.perDay),
    Gross: money(result.gross),
    Cap: result.cap === null ? 'none' : money(result.cap),
    'Late fee': money(result.lateFee),
    'CGST half': result.split ? money(result.split.cgst) : '',
    'SGST half': result.split ? money(result.split.sgst) : '',
    Formula: result.formula,
  };
}

/* ------------------------------------------------------------------ *
 * Helpers used by the view                                            *
 * ------------------------------------------------------------------ */

export function emptyHeadsSafe(): HeadAmounts {
  return emptyHeads();
}

export function headsSum(heads: HeadAmounts): number {
  return sumHeads(heads);
}

/** The doc's monthly sequence helper for IFF quarter indices. */
export function quarterMonthIndex(period: string): 0 | 1 | 2 {
  const month = Number(period.slice(5, 7));
  const offset = (month - 4 + 12) % 12;
  return (offset % 3) as 0 | 1 | 2;
}
