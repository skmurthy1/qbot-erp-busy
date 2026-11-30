// GST computation engine — REWRITTEN from the prototype per blueprint §11 (REUSE verdict:
// gst.ts:computeVoucherTotals kept the signature but had no cess, no taxability, no
// effective-dated rates, no UTGST and no rounding policy). This file implements §25 of
// the blueprint:
//   · effective-dated slab sets (rate rationalisation effective 22 Sep 2025)
//   · per-line taxability codes (RATE / NIL / EXEMPT / NON_GST / ZERO_RATED)
//   · place-of-supply → tax-head split (CGST+SGST / UTGST / IGST), §25.4 matrix
//   · compensation cess per line, split like the tax it rides with
//   · one rounding policy: line tax rounds to the paisa, voucher total rounds to the
//     rupee through a Round Off posting, never silently (§25.8)
import { round2 } from './money';
import type { ISODate, TaxLine, Taxability, VoucherTaxTotals } from './types';

export const RATE_RATIONALISATION_DATE: ISODate = '2025-09-22';

/** Special low rates (restaurant service, precious metals) stay in force across periods. */
const SPECIAL_LOW_RATES = [1, 1.5, 3, 5];

/** Slab sets by period (blueprint App. D.2). UNCONFIRMED items (App. N) are not
 *  encoded here: this is the in-force set, items map to rates via master data. */
export function allowedRates(date: ISODate): number[] {
  if (date >= RATE_RATIONALISATION_DATE) {
    return [0, ...SPECIAL_LOW_RATES, 18, 40];
  }
  return [0, 0.25, 1, 1.5, 3, 5, 12, 18, 28];
}

export function isRateAllowed(date: ISODate, rate: number): boolean {
  return allowedRates(date).includes(Number(rate));
}

export function isCessApplicableDate(date: ISODate): boolean {
  return date >= RATE_RATIONALISATION_DATE;
}

/** Tax head split. Union territories without a legislature use UTGST; the
 *  distinction is a firm-level configuration, so intra-state callers pass
 *  `utgst` when the supplier state is such a UT (§24.2). */
export function taxHeads(
  intraState: boolean,
  utgst = false,
): { headA: 'CGST' | 'UTGST'; headB: 'SGST' | 'UTGST' } | { headA: 'IGST'; headB: null } {
  if (intraState) return utgst ? { headA: 'CGST', headB: 'UTGST' } : { headA: 'CGST', headB: 'SGST' };
  return { headA: 'IGST', headB: null };
}

const TAXED: Taxability[] = ['RATE'];

/** Per-line computation. Returns the line's tax split in rupees. */
export function computeLineTax(
  line: TaxLine,
  intraState: boolean,
  utgst = false,
): { taxable: number; tax: number; cess: number; a: number; b: number } {
  const taxable = round2(line.taxable || 0);
  const taxBase = TAXED.includes(line.taxability) ? taxable : 0;
  const tax = round2((taxBase * (Number(line.gstRate) || 0)) / 100);
  const cess = round2((taxBase * (Number(line.cessRate) || 0)) / 100);
  if (intraState) {
    return { taxable, tax, cess, a: round2(tax / 2), b: round2(tax - round2(tax / 2)) };
  }
  return { taxable, tax, cess, a: tax, b: 0 };
}

/** Voucher-level totals. `intraState` comes from supplier state vs place of supply;
 *  `utgst` only matters when intraState. Non-GST taxabilities contribute zero tax. */
export function computeVoucherTax(
  lines: TaxLine[],
  intraState: boolean,
  utgst = false,
): VoucherTaxTotals {
  const subtotal = round2(lines.reduce((sum, line) => sum + (Number(line.taxable) || 0), 0));

  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  let cess = 0;
  let cessA = 0;
  let cessB = 0;

  for (const line of lines) {
    const result = computeLineTax(line, intraState, utgst);
    if (intraState) {
      cgst = round2(cgst + result.a);
      sgst = round2(sgst + result.b); // head B is SGST or UTGST — the caller maps names via taxHeads()
      cessA = round2(cessA + round2(result.cess / 2));
      cessB = round2(cessB + round2(result.cess - round2(result.cess / 2)));
    } else {
      igst = round2(igst + result.tax);
      cessA = round2(cessA + result.cess);
    }
    cess = round2(cess + result.cess);
  }

  const rawTotal = round2(subtotal + cgst + sgst + igst + cess);
  const total = Math.round(rawTotal);
  return {
    subtotal,
    cgst,
    sgst,
    igst,
    cess,
    rawTotal,
    total,
    roundOff: round2(total - rawTotal),
  };
}

/** Place of supply → supply type per the §25.4 matrix. Unknown POS behaves as
 *  inter-state (the conservative default: IGST). */
export function resolveSupplyType(
  firmStateCode: string,
  placeOfSupplyCode: string,
): 'intra' | 'inter' {
  return firmStateCode === placeOfSupplyCode ? 'intra' : 'inter';
}

/** Total invoice amount in words on the Indian scale — used on printed artefacts (§34). */
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`;
}

function threeDigits(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  return `${hundreds ? ONES[hundreds] + ' Hundred' : ''}${rest ? (hundreds ? ' ' : '') + twoDigits(rest) : ''}`;
}

export function amountInWords(amount: number): string {
  const value = Math.abs(Math.round(amount));
  if (value === 0) return 'Zero Rupees Only';
  const crore = Math.floor(value / 10_000_000);
  const lakh = Math.floor((value % 10_000_000) / 100_000);
  const thousand = Math.floor((value % 100_000) / 1_000);
  const rest = value % 1_000;
  const parts: string[] = [];
  if (crore) parts.push(`${threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${threeDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${threeDigits(thousand)} Thousand`);
  if (rest) parts.push(threeDigits(rest));
  return `${parts.join(' ')} Rupees Only`;
}
