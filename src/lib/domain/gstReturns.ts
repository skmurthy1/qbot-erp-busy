// GSTR-1 / GSTR-3B preparation — lifted from the prototype
// (`D:/coder/src/lib/gstReturns.ts`) and adapted for R1:
//   · cess is carried in every table (R1 computes cess per line);
//   · the state split comes from the voucher's stored `supplyType`, not from an
//     IGST-amount heuristic — a nil-rated intra invoice has zero tax in all heads;
//   · zero-rated and nil/exempt/non-GST values are derived from the lines'
//     taxability codes instead of hardcoded 0;
//   · B2C is split into 6B (large) and 6C (other) on the Rule 46B test.
// Set-off follows Rule 88A (see applySetOff in gstFiling.ts). GSTR-2B eligibility and
// the Rule 42/43 reversals land in R3 (ch28/29): these are the prepare-and-export
// working figures, not a filed return.
import { computeLineTax } from './gst';
import { round2 } from './money';
import {
  addToHead,
  applySetOff,
  emptyHead,
  isZeroRatedVoucher,
  nonTaxableValue,
  zeroRatedValue,
} from './gstFiling';
import type { FilingHead, ReturnVoucher } from './gstFiling';
import type { ISODate } from './types';

export type { FilingHead };
export { applySetOff };
export type { SetOffResult } from './gstFiling';

/** Rule 46B: an invoice to an unregistered buyer is "large" B2C when it is
 *  inter-state (place of supply differs) and exceeds ₹2.5 lakh. */
export const LARGE_B2C_THRESHOLD = 250000;

function inRange(voucher: ReturnVoucher, from: ISODate, to: ISODate): boolean {
  return voucher.date >= from && voucher.date <= to;
}

export interface Gstr1Section extends FilingHead {
  key: 'b2b' | 'b2c_large' | 'b2c_other' | 'credit_note';
  label: string;
  table: string;
  documents: number;
}

export interface Gstr1RateRow {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  tax: number;
  lines: number;
}

export interface Gstr1Summary {
  from: ISODate;
  to: ISODate;
  sections: Gstr1Section[];
  rates: Gstr1RateRow[];
  zeroRated: { withLut: CountValue; withoutLut: CountValue };
  nonTaxable: CountValue;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  totalTax: number;
  invoiceCount: number;
  creditNoteCount: number;
}

export interface CountValue {
  documents: number;
  taxable: number;
  igst?: number;
}

/** GSTR-1 outward statement: Table 4 (rate-wise), 5/6 (B2B, B2C 6B/6C),
 *  6A-zero-rated, 7 (nil/exempt/non-GST), 9B (credit notes) and Table 10/11
 *  series live in gstFiling.documentSummary. Debit notes are treated as inward
 *  (Table 6D) because R1 does not yet link a note to its original invoice. */
export function gstr1Summary(
  vouchers: ReturnVoucher[],
  from: ISODate,
  to: ISODate,
  utgst = false,
): Gstr1Summary {
  const section = (key: Gstr1Section['key'], label: string, table: string): Gstr1Section => ({
    key,
    label,
    table,
    documents: 0,
    ...emptyHead(),
  });
  const sections: Record<Gstr1Section['key'], Gstr1Section> = {
    b2b: section('b2b', 'Outward taxable supplies — registered (B2B)', '4'),
    b2c_large: section('b2c_large', 'B2C large — inter-state over ₹2.5 lakh', '6B'),
    b2c_other: section('b2c_other', 'B2C other — unregistered / consumers', '6C'),
    credit_note: section('credit_note', 'Credit notes on sales (returns)', '9B'),
  };
  const rates = new Map<number, Gstr1RateRow>();
  const zeroRated: Gstr1Summary['zeroRated'] = {
    withLut: { documents: 0, taxable: 0 },
    withoutLut: { documents: 0, taxable: 0, igst: 0 },
  };
  const nonTaxable: CountValue = { documents: 0, taxable: 0 };
  const totals = emptyHead();
  let invoiceCount = 0;
  let creditNoteCount = 0;

  for (const voucher of vouchers) {
    const isSales = voucher.type === 'sales';
    const isReturn = voucher.type === 'credit_note';
    if (!isSales && !isReturn) continue;
    if (!inRange(voucher, from, to)) continue;
    const sign = isReturn ? -1 : 1;
    if (isReturn) creditNoteCount += 1;
    else invoiceCount += 1;
    addToHead(totals, voucher, sign);

    const zrValue = zeroRatedValue(voucher);
    if (zrValue !== 0) {
      const bucket = voucher.lut ? zeroRated.withLut : zeroRated.withoutLut;
      bucket.documents += 1;
      bucket.taxable = round2(bucket.taxable + sign * zrValue);
      if (!voucher.lut) bucket.igst = round2((bucket.igst ?? 0) + sign * voucher.igst);
    }
    const ntValue = nonTaxableValue(voucher);
    if (ntValue !== 0) {
      nonTaxable.documents += 1;
      nonTaxable.taxable = round2(nonTaxable.taxable + sign * ntValue);
    }

    // A wholly zero-rated document (an export, an SEZ supply) is a Table 6A/5 document:
    // it never appears in the B2B/B2C taxable tables, so it is not attributed there.
    const whollyZeroRated = isZeroRatedVoucher(voucher);
    if (!whollyZeroRated) {
      const target = isReturn
        ? sections.credit_note
        : voucher.partyGstin
          ? sections.b2b
          : voucher.supplyType === 'inter' && round2(voucher.total) >= LARGE_B2C_THRESHOLD
            ? sections.b2c_large
            : sections.b2c_other;
      target.documents += 1;
      addToHead(target, voucher, sign);
      // Section taxable value = rate-bearing lines only; the rest is Table 6A/7.
      target.taxable = round2(target.taxable - sign * (zrValue + ntValue));
    }

    const intra = voucher.supplyType !== 'inter';
    for (const line of voucher.lines) {
      if (line.taxability !== 'RATE') continue; // Table 4/5/6 carry the rest
      const rate = Number(line.gstRate) || 0;
      const row =
        rates.get(rate) ?? { rate, taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0, tax: 0, lines: 0 };
      const tax = computeLineTax(line, intra, utgst);
      row.lines += 1;
      row.taxable = round2(row.taxable + sign * line.taxable);
      if (intra) {
        row.cgst = round2(row.cgst + sign * tax.a);
        row.sgst = round2(row.sgst + sign * tax.b);
      } else {
        row.igst = round2(row.igst + sign * tax.tax);
      }
      row.cess = round2(row.cess + sign * tax.cess);
      row.tax = round2((intra ? row.cgst + row.sgst : row.igst) + row.cess);
      rates.set(rate, row);
    }
  }

  const rateRows = Array.from(rates.values()).sort((left, right) => left.rate - right.rate);

  return {
    from,
    to,
    sections: [sections.b2b, sections.b2c_large, sections.b2c_other, sections.credit_note],
    rates: rateRows,
    zeroRated,
    nonTaxable,
    // Table 4 total: the rate-bearing taxable value, so the summary adds up to the
    // rate table and to sections + zero-rated + non-taxable.
    taxable: round2(rateRows.reduce((sum, row) => sum + row.taxable, 0)),
    cgst: totals.cgst,
    sgst: totals.sgst,
    igst: totals.igst,
    cess: totals.cess,
    totalTax: totals.total,
    invoiceCount,
    creditNoteCount,
  };
}


export interface Gstr3bSummary {
  from: ISODate;
  to: ISODate;
  outwardTaxable: number;
  outward: FilingHead;
  zeroRatedTaxable: number;
  inwardTaxable: number;
  itc: FilingHead;
  net: FilingHead;
  payable: number;
  rcm: FilingHead;
  payableRcm: number;
  creditsLeft: FilingHead;
  carriedForward: number;
  setOffSteps: string[];
  /** Rule 88A explanation when cash is due even though credit remains idle. */
  cashDue: string | null;
  exemptNil: number;
  documents: { sales: number; creditNotes: number; purchases: number; debitNotes: number };
}

/** GSTR-3B for one tax period: 3.1 outward, 3.2 inward (RCM), 4 ITC, 5 nil/exempt,
 *  6 RCM liability, then the Rule 88A set-off that splits net payable / carried forward. */
export function gstr3bSummary(
  vouchers: ReturnVoucher[],
  from: ISODate,
  to: ISODate,
  utgst = false,
): Gstr3bSummary {
  let outwardTaxable = 0;
  let zeroRatedTaxable = 0;
  let inwardTaxable = 0;
  let exemptNil = 0;
  const outward = emptyHead();
  const itc = emptyHead();
  const rcm = emptyHead();
  const documents = { sales: 0, creditNotes: 0, purchases: 0, debitNotes: 0 };

  for (const voucher of vouchers) {
    if (!inRange(voucher, from, to)) continue;
    exemptNil = round2(exemptNil + nonTaxableValue(voucher));

    if (voucher.type === 'sales' || voucher.type === 'credit_note') {
      const sign = voucher.type === 'credit_note' ? -1 : 1;
      if (voucher.type === 'credit_note') documents.creditNotes += 1;
      else documents.sales += 1;
      addToHead(outward, voucher, sign);
      const zr = sign * zeroRatedValue(voucher);
      zeroRatedTaxable = round2(zeroRatedTaxable + zr);
      outwardTaxable = round2(
        outwardTaxable + sign * (voucher.subtotal - zeroRatedValue(voucher) - nonTaxableValue(voucher)),
      );
    } else if (voucher.type === 'purchase') {
      documents.purchases += 1;
      inwardTaxable = round2(inwardTaxable + voucher.subtotal);
      addToHead(itc, voucher, 1);
      if (voucher.rcm) addToHead(rcm, voucher, 1);
    } else if (voucher.type === 'debit_note') {
      documents.debitNotes += 1;
      inwardTaxable = round2(inwardTaxable - voucher.subtotal);
      addToHead(itc, voucher, -1);
    }
  }

  outward.taxable = outwardTaxable;
  // Rule 88A set-off runs on the regular outward liability. RCM tax is paid by
  // challan against Table 6 and is reported separately (payableRcm), not netted
  // into this figure, because Rule 61(2) treats it as its own demand.
  const setOff = applySetOff(outward, itc, utgst);

  return {
    from,
    to,
    outwardTaxable,
    outward,
    zeroRatedTaxable,
    inwardTaxable,
    itc,
    net: setOff.net,
    payable: round2(setOff.payable),
    rcm,
    payableRcm: rcm.total,
    creditsLeft: setOff.credits,
    carriedForward: setOff.carriedForward,
    setOffSteps: setOff.steps,
    cashDue: setOff.cashDue,
    exemptNil,
    documents,
  };
}

/** Whole-document zero-rated flag, re-exported so the UI can label an invoice. */
export { isZeroRatedVoucher };
