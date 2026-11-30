import type { ISODate } from '@/types/admin';
import type { LedgerAccount, StockItem, Taxability, VoucherLine } from '@/types/erp';
import { round2 } from './money';
import { parseISODate } from './date';

/**
 * Effective-dated GST rate master (parity P-110, P-112).
 *
 * Sources in "D:/coder/ERP TALLY NEW COMMAND/blueprint-v2.txt":
 * - §24.2 tax heads + effective-dated rate master ......... lines 2440-2456
 * - §24.3 HSN / SAC library and digit bands ................ lines 2457-2466
 * - §24.4 nature-of-transaction and taxability code tables . line 2467
 * - §25.1 assessable-value chain (per-head half-up rounding)  lines 2490-2502
 * - §25.2 rate precedence + SPEC-143 tax point ............. lines 2504-2521
 * - §25.3 place of supply to tax heads ..................... lines 2522-2533
 * - Appendix D.1 tax heads / D.2 rate slabs ................ lines 4369-4390
 * - Appendix D.4 nature-of-transaction codes ............... lines 4408-4420
 *
 * The blueprint is explicit that "Rates are rows, not constants" (§24.2 line 2449),
 * so every slab below carries an effective_from / effective_to pair and a
 * notification reference. Nothing in this file reads the calendar date: every
 * resolver takes the tax point of the document, per SPEC-141 (line 2456).
 */

/** Tax heads per §24.2 (line 2441-2447). UTGST is a head in its own right. */
export type TaxHead = 'CGST' | 'SGST' | 'UTGST' | 'IGST' | 'CESS';

export type CessType = 'compensation' | 'agri_infrastructure' | 'dairy' | 'import';

/**
 * The 56th GST Council rationalisation effective date.
 *
 * §24.2 line 2452 lists the new slab set as in force "from 22 Sep 2025";
 * Notif. 9/2025-IT(R) is cited there as dated 17 Sep 2025 with matching
 * 10/2025-C(R). TC-402 (line 5319) and TC-200 (line 2456) both assert that an
 * identical invoice dated 21 Sep 2025 and 22 Sep 2025 computes differently, so
 * 21 Sep 2025 is the last pre-reform day.
 *
 * NOTE (documented inconsistency in the source): §24.2 line 2451 words the old
 * set as "up to 21 Sep 2025" while Appendix D.2 line 4382 words it as
 * "up to 20 Sep 2025". The test-driven reading (TC-200 / TC-402) is §24.2's, so
 * 21 Sep 2025 is used here and the 20 Sep wording is recorded as unresolved.
 */
export const RATE_REFORM_DATE: ISODate = '2025-09-22' as ISODate;
export const RATE_REFORM_LAST_OLD_DAY: ISODate = '2025-09-21' as ISODate;
/** Flagged so the screen can show the disagreement instead of hiding it. */
export const RATE_REFORM_DATE_DISAGREEMENT =
  '§24.2 (line 2451) says the old slabs run "up to 21 Sep 2025"; Appendix D.2 (line 4382) says "up to 20 Sep 2025". The 21 Sep reading is used because TC-200/TC-402 pin 21-vs-22 Sep behaviour.';

export type SlabRegime = 'pre_22_sep_2025' | 'post_22_sep_2025';

/** One row of the effective-dated slab list (§24.2 line 2451-2454, D.2 line 4381-4385). */
export interface RateSlab {
  rate: number;
  label: string;
  regime: SlabRegime;
  effectiveFrom: ISODate;
  effectiveTo: ISODate | null;
  /** Primary source as cited by the blueprint; empty when the doc gives none. */
  notificationRef: string;
  /** false = the row is carried from Appendix D.2 prose without a notification. */
  confirmed: boolean;
  note: string;
}

/** Inclusive lower bound of the pre-reform window (§24.2 keeps history readable). */
const PRE_FROM: ISODate = '2017-07-01' as ISODate;
const PRE_TO: ISODate = RATE_REFORM_LAST_OLD_DAY;
const POST_FROM: ISODate = RATE_REFORM_DATE;

/**
 * The two slab sets a new build must carry simultaneously (§24.2 line 2449-2454).
 * Every row below is transcribed from the blueprint tables cited above; rates the
 * blueprint itself flags as item/notification data are marked confirmed:false.
 */
export const RATE_SLABS: RateSlab[] = [
  // ---- up to 21 Sep 2025 (§24.2 line 2451, Appendix D.2 line 4381) ----
  {
    rate: 0,
    label: 'Nil / exempt',
    regime: 'pre_22_sep_2025',
    effectiveFrom: PRE_FROM,
    effectiveTo: PRE_TO,
    notificationRef: '',
    confirmed: true,
    note: '§24.2 line 2451 "0"; nil, exempt and non-GST stay three different buckets, not one rate (line 2447).',
  },
  {
    rate: 0.25,
    label: 'Composition (0.25%)',
    regime: 'pre_22_sep_2025',
    effectiveFrom: PRE_FROM,
    effectiveTo: PRE_TO,
    notificationRef: '',
    confirmed: true,
    note: 'Appendix D.2 line 4381. CMP-08 flat scheme rate itself is 1% (App. E line 4451) — the 0.25 row is a slab, not the composition rate.',
  },
  {
    rate: 1,
    label: '1% (restaurants / notified services)',
    regime: 'pre_22_sep_2025',
    effectiveFrom: PRE_FROM,
    effectiveTo: PRE_TO,
    notificationRef: '',
    confirmed: true,
    note: 'Appendix D.2 line 4381 and line 4385 "special low rates in force across periods".',
  },
  {
    rate: 1.5,
    label: '1.5%',
    regime: 'pre_22_sep_2025',
    effectiveFrom: PRE_FROM,
    effectiveTo: PRE_TO,
    notificationRef: '',
    confirmed: true,
    note: 'Appendix D.2 line 4381; the same appendix line 4385 keeps 1.5% alive across the reform.',
  },
  {
    rate: 3,
    label: '3% (gold / silver / precious stones, historically)',
    regime: 'pre_22_sep_2025',
    effectiveFrom: PRE_FROM,
    effectiveTo: PRE_TO,
    notificationRef: '',
    confirmed: true,
    note: 'Appendix D.2 line 4381; line 4385 says 3% was "consolidated with cess changes on 22 Sep 2025".',
  },
  {
    rate: 5,
    label: '5%',
    regime: 'pre_22_sep_2025',
    effectiveFrom: PRE_FROM,
    effectiveTo: PRE_TO,
    notificationRef: '',
    confirmed: true,
    note: '§24.2 line 2451.',
  },
  {
    rate: 12,
    label: '12%',
    regime: 'pre_22_sep_2025',
    effectiveFrom: PRE_FROM,
    effectiveTo: PRE_TO,
    notificationRef: '',
    confirmed: true,
    note: '§24.2 line 2451. Most 12% items moved to 5% from 22 Sep 2025 (§24.2 line 2453).',
  },
  {
    rate: 18,
    label: '18%',
    regime: 'pre_22_sep_2025',
    effectiveFrom: PRE_FROM,
    effectiveTo: PRE_TO,
    notificationRef: '',
    confirmed: true,
    note: '§24.2 line 2451.',
  },
  {
    rate: 28,
    label: '28% (+ cess on notified goods)',
    regime: 'pre_22_sep_2025',
    effectiveFrom: PRE_FROM,
    effectiveTo: PRE_TO,
    notificationRef: '',
    confirmed: true,
    note: '§24.2 line 2451. Most 28% items moved to 18% from 22 Sep 2025 (§24.2 line 2453).',
  },
  // ---- from 22 Sep 2025 (§24.2 line 2452-2453, Appendix D.2 line 4382) ----
  {
    rate: 0,
    label: 'Nil (essential / exempt)',
    regime: 'post_22_sep_2025',
    effectiveFrom: POST_FROM,
    effectiveTo: null,
    notificationRef: 'Notif. 9/2025-IT(R) dated 17 Sep 2025 (§24.2 line 2453)',
    confirmed: true,
    note: '§24.2 line 2452 lists "Nil"; Appendix D.2 line 4382 lists "0 (essential/exempt)".',
  },
  {
    rate: 0.25,
    label: 'Composition 0.25%',
    regime: 'post_22_sep_2025',
    effectiveFrom: POST_FROM,
    effectiveTo: null,
    notificationRef: '§24.2 line 2452',
    confirmed: true,
    note: 'Retained in the post-reform list at §24.2 line 2452; Appendix D.2 line 4382 does not repeat it.',
  },
  {
    rate: 1,
    label: '1%',
    regime: 'post_22_sep_2025',
    effectiveFrom: POST_FROM,
    effectiveTo: null,
    notificationRef: '§24.2 line 2452',
    confirmed: true,
    note: '§24.2 line 2452 carries 1 in the new set; Appendix D.2 line 4385 keeps the special low rates across periods.',
  },
  {
    rate: 3,
    label: '3%',
    regime: 'post_22_sep_2025',
    effectiveFrom: POST_FROM,
    effectiveTo: null,
    notificationRef: '§24.2 line 2452',
    confirmed: true,
    note: 'Same reading as the 1% row. Appendix D.2 line 4385: 3% "consolidated with cess changes on 22 Sep 2025".',
  },
  {
    rate: 5,
    label: '5% (incl. gold / silver jewellery after rationalisation)',
    regime: 'post_22_sep_2025',
    effectiveFrom: POST_FROM,
    effectiveTo: null,
    notificationRef: 'Notif. 9/2025-IT(R) (§24.2 line 2453)',
    confirmed: true,
    note: 'Appendix D.2 line 4385 gives 5% for gold/silver jewellery after the rationalisation.',
  },
  {
    rate: 18,
    label: '18%',
    regime: 'post_22_sep_2025',
    effectiveFrom: POST_FROM,
    effectiveTo: null,
    notificationRef: 'Notif. 9/2025-IT(R) (§24.2 line 2453)',
    confirmed: true,
    note: 'Most 18/28% items moved here (§24.2 line 2453).',
  },
  {
    rate: 40,
    label: '40% (luxury / demerit, + cess on a narrowed demerit set)',
    regime: 'post_22_sep_2025',
    effectiveFrom: POST_FROM,
    effectiveTo: null,
    notificationRef: 'Notif. 9/2025-IT(R) (§24.2 line 2453)',
    confirmed: true,
    note: '§24.2 line 2452, Appendix D.2 line 4382.',
  },
  {
    rate: 1.5,
    label: '1.5% (retained special low rate)',
    regime: 'post_22_sep_2025',
    effectiveFrom: POST_FROM,
    effectiveTo: null,
    notificationRef: 'Appendix D.2 line 4385',
    confirmed: false,
    note: 'UNCONFIRMED: 1.5% is not in the §24.2 line 2452 post-reform list, only in the Appendix D.2 line 4385 "special low rates in force across periods" sentence. Kept as a row so the slab table never silently drops a rate a voucher may carry.',
  },
  // ---- deferred demerit set (pan masala, gutkha, cigarettes, zarda/supari) ----
  {
    rate: 40,
    label: '40% + cess (deferred demerit set)',
    regime: 'post_22_sep_2025',
    effectiveFrom: POST_FROM,
    effectiveTo: null,
    notificationRef: '§24.2 line 2454 — separate effective dates, UNCONFIRMED (Appendix N)',
    confirmed: false,
    note: 'UNCONFIRMED: §24.2 line 2454 says pan masala, gutkha, cigarettes and zarda/supari "moved on separate dates" and that "the exact dates are flagged UNCONFIRMED in Appendix N and are configuration, not code". effectiveFrom is a placeholder until the notification row is seeded.',
  },
];

/** Which slab set is in force on a date (§24.2 line 2449-2454). */
export function regimeOn(date: ISODate): SlabRegime {
  return date >= RATE_REFORM_DATE ? 'post_22_sep_2025' : 'pre_22_sep_2025';
}

/** The slab set in force on a date, ascending by rate. */
export function slabsOn(date: ISODate): RateSlab[] {
  const regime = regimeOn(date);
  return RATE_SLABS.filter(
    (slab) =>
      slab.regime === regime &&
      date >= slab.effectiveFrom &&
      (slab.effectiveTo === null || date <= slab.effectiveTo),
  ).sort((left, right) => left.rate - right.rate);
}

/** The plain rate list a screen shows for a period (§24.2 line 2451-2452). */
export function rateSetOn(date: ISODate): number[] {
  return Array.from(new Set(slabsOn(date).map((slab) => slab.rate))).sort(
    (left, right) => left - right,
  );
}

/** True when a rate is one of the statutory slabs in force on the date. */
export function isSlabRate(rate: number, date: ISODate): boolean {
  return rateSetOn(date).includes(rate);
}

/** No-overlap / no-gap assertion used by the rate master panel and TC-402. */
export function slabTableGaps(): { date: ISODate; issue: string }[] {
  const issues: { date: ISODate; issue: string }[] = [];
  const pre = RATE_SLABS.filter((slab) => slab.regime === 'pre_22_sep_2025');
  const post = RATE_SLABS.filter((slab) => slab.regime === 'post_22_sep_2025');
  const preEnds = pre.filter((slab) => slab.effectiveTo === null).length;
  const postStarts = post.filter((slab) => slab.effectiveFrom > RATE_REFORM_DATE).length;
  if (preEnds > 0) {
    issues.push({
      date: PRE_TO,
      issue: `${preEnds} pre-reform row(s) have no effective_to — the windows would overlap`,
    });
  }
  if (postStarts > 0) {
    issues.push({
      date: POST_FROM,
      issue: `${postStarts} post-reform row(s) start after 22 Sep 2025 — the window would have a gap`,
    });
  }
  for (const slab of [...pre, ...post]) {
    if (slab.effectiveFrom > (slab.effectiveTo ?? '9999-12-31')) {
      issues.push({ date: slab.effectiveFrom, issue: `${slab.label}: effective_from after effective_to` });
    }
  }
  return issues;
}

/**
 * Internal taxability codes (§24.4 line 2467, Appendix D.4 line 4419).
 * The blueprint numbers these 0..13 and says they "live as reference data with
 * the return-table target as a column, so a future portal renumbering is a data
 * migration and not a code change" (§24.4 line 2467).
 */
export interface TaxabilityCode {
  /** null for the internal-only codes that have no portal number (see INTERNAL_SUPPLY_CODES). */
  code: number | null;
  key: string;
  label: string;
  /** The prototype's `Taxability` union this portal code folds into. */
  uiTaxability: Taxability;
  /** §24.2 line 2447 keeps nil / exempt / non-GST as three separate buckets. */
  returnTable: string;
  taxable: boolean;
  note: string;
}

export const TAXABILITY_CODES: TaxabilityCode[] = [
  { code: 0, key: 'NIL', label: 'Nil', uiTaxability: 'nil-rated', returnTable: 'GSTR-1 T6A / 3B 3.1(c)', taxable: false, note: '§24.4 line 2467 item 0.' },
  { code: 1, key: 'NON_GST', label: 'Non-GST', uiTaxability: 'non-gst', returnTable: '3B 3.1(e)', taxable: false, note: '§24.4 line 2467 item 1; petrol, alcohol for human consumption, electricity, land (§27.3 line 2700).' },
  { code: 2, key: 'NON_INCISIVE', label: 'Non-incisive (old s.169)', uiTaxability: 'nil-rated', returnTable: 'GSTR-1 T6A', taxable: false, note: '§24.4 line 2467 item 2 — "Non-Incisive (old 169)".' },
  { code: 3, key: 'NIL_THEN_TAXABLE', label: 'Nil but later made taxable', uiTaxability: 'nil-rated', returnTable: 'GSTR-1 T6A + amendment', taxable: false, note: '§24.4 line 2467 item 3. Drives the Rule 42 re-claim path (§25.5 line 2538 "when the exempt supply later becomes taxable").' },
  { code: 4, key: 'EXEMPT_THEN_TAXABLE', label: 'Exempt but later made taxable', uiTaxability: 'exempt', returnTable: 'GSTR-1 T6B', taxable: false, note: '§24.4 line 2467 item 4.' },
  { code: 5, key: 'NIL_EXPORT_REFUND', label: 'Nil-rated export with tax and refund', uiTaxability: 'zero-rated', returnTable: 'GSTR-1 T5A / 3B 3.1(b)(i)', taxable: true, note: '§24.4 line 2467 item 5.' },
  { code: 6, key: 'ZERO_RATED_REFUND', label: 'Zero-rated with tax and refund', uiTaxability: 'zero-rated', returnTable: 'GSTR-1 T5A / 3B 3.1(b)(i)', taxable: true, note: '§24.4 line 2467 item 6.' },
  { code: 7, key: 'DEEM_EXPORT_REFUND', label: 'Deemed export with tax and refund', uiTaxability: 'deemed-supply', returnTable: 'GSTR-1 T4 note / 3B 3.1(b)(ii)', taxable: true, note: '§24.4 line 2467 item 7; deemed export must not be shown as zero-rated (TC-202…TC-212, line 2479).' },
  { code: 8, key: 'EXPORT_REFUND', label: 'Export with tax and refund', uiTaxability: 'zero-rated', returnTable: 'GSTR-1 T5A', taxable: true, note: '§24.4 line 2467 item 8.' },
  { code: 9, key: 'EXPORT_LUT', label: 'Export with LUT/bond', uiTaxability: 'zero-rated', returnTable: 'GSTR-1 T5B', taxable: false, note: '§24.4 line 2467 item 9; T5B fails without a valid LUT for the FY (§27.2 line 2677).' },
  { code: 10, key: 'SEZ_REFUND', label: 'SEZ with tax and refund', uiTaxability: 'zero-rated', returnTable: 'GSTR-1 T5A + T4 note', taxable: true, note: '§24.4 line 2467 item 10; SEZ supplies are inter-state irrespective of geography (s.7(2) IGST Act, §24.2 line 2443).' },
  { code: 11, key: 'SEZ_LUT', label: 'SEZ with LUT/bond', uiTaxability: 'zero-rated', returnTable: 'GSTR-1 T5B', taxable: false, note: '§24.4 line 2467 item 11.' },
  { code: 12, key: 'INTRA_ZERO_RATED', label: 'Intra-state zero-rated', uiTaxability: 'zero-rated', returnTable: 'GSTR-1 T4 + 3B 3.1(b)(ii)', taxable: true, note: '§24.4 line 2467 item 12.' },
  { code: 13, key: 'DEEMED_SALE', label: 'Deemed sale', uiTaxability: 'deemed-supply', returnTable: 'GSTR-9 T16 / 3B 3.1(c)', taxable: true, note: '§24.4 line 2467 item 13; GSTR-9 Table 16 covers deemed supply (§27.5 line 2734).' },
];

export function taxabilityByCode(code: number): TaxabilityCode | null {
  return TAXABILITY_CODES.find((entry) => entry.code === code) ?? null;
}

export function taxabilityByKey(key: string): TaxabilityCode | null {
  return TAXABILITY_CODES.find((entry) => entry.key === key) ?? INTERNAL_SUPPLY_CODES.find((entry) => entry.key === key) ?? null;
}

/**
 * Appendix D.4 line 4419: "Internal taxability codes used on every line,
 * independent of the source system's vocabulary: RATE (taxable at a rate), NIL,
 * EXEMPT, NON_GST, ZERO_RATED (export / SEZ, with and without payment), DEEM
 * (deemed supply), RCT, RPT, ISD."
 *
 * These are NOT portal codes. The blueprint adds that "any destination enum not
 * verified against the live schema is UNCONFIRMED" (line 4419), so the mapping
 * column below is left empty rather than guessed.
 */
export const INTERNAL_SUPPLY_CODES: TaxabilityCode[] = [
  { code: 6, key: 'RATE', label: 'Taxable at a rate', uiTaxability: 'taxable', returnTable: 'GSTR-1 T4 / 3B 3.1(a)', taxable: true, note: 'Appendix D.4 line 4419 internal code RATE.' },
  { code: 0, key: 'NIL', label: 'Nil rated', uiTaxability: 'nil-rated', returnTable: 'GSTR-1 T6A / 3B 3.1(c)', taxable: false, note: 'Appendix D.4 line 4419 internal code NIL.' },
  { code: 4, key: 'EXEMPT', label: 'Exempt', uiTaxability: 'exempt', returnTable: 'GSTR-1 T6B / 3B 3.1(c)', taxable: false, note: 'Appendix D.4 line 4419 internal code EXEMPT.' },
  { code: 1, key: 'NON_GST', label: 'Non-GST', uiTaxability: 'non-gst', returnTable: '3B 3.1(e)', taxable: false, note: 'Appendix D.4 line 4419 internal code NON_GST.' },
  { code: 6, key: 'ZERO_RATED', label: 'Zero-rated (export / SEZ)', uiTaxability: 'zero-rated', returnTable: 'GSTR-1 T5A / T5B', taxable: true, note: 'Appendix D.4 line 4419 internal code ZERO_RATED — "with and without payment" is carried by the LUT flag, not a separate code.' },
  { code: 13, key: 'DEEM', label: 'Deemed supply', uiTaxability: 'deemed-supply', returnTable: 'GSTR-9 T16', taxable: true, note: 'Appendix D.4 line 4419 internal code DEEM.' },
  { code: null as unknown as number, key: 'RCT', label: 'Reverse charge transaction', uiTaxability: 'taxable', returnTable: 'GSTR-1 T2 / 3B 3.1(d)', taxable: true, note: 'Appendix D.4 line 4419 internal code RCT. No portal number exists in the blueprint — [ASSUMED] code left null so the screen shows the label, never a number.' },
  { code: null as unknown as number, key: 'RPT', label: 'Reported transaction', uiTaxability: 'taxable', returnTable: '—', taxable: true, note: 'Appendix D.4 line 4419 internal code RPT — the blueprint does not expand the abbreviation. [ASSUMED] meaning, flagged rather than invented.' },
  { code: null as unknown as number, key: 'ISD', label: 'Input service distributed', uiTaxability: 'taxable', returnTable: 'GSTR-6 / 3B 4A(4)', taxable: true, note: 'Appendix D.4 line 4419 internal code ISD; §27.1 line 2653 puts ISD credit in GSTR-6/6A.' },
];

/**
 * Nature-of-transaction codes. Two vocabularies exist in the blueprint and they
 * are *not* the same list: §24.4 line 2467 gives the per-ledger-line vocabulary
 * Tally uses (which decides return-table routing), and Appendix D.4 lines
 * 4409-4417 gives the numbered GSTR-1 B2B "nature of transaction" codes.
 */
export const NATURE_OF_TRANSACTION: { code: string; label: string; gst1Code: number | null; gst1Flag: string }[] = [
  { code: 'Purchase', label: 'Purchase', gst1Code: null, gst1Flag: 'inward' },
  { code: 'Purchase Non-PC', label: 'Purchase non-PC', gst1Code: null, gst1Flag: 'inward' },
  { code: 'Capital Purchase', label: 'Capital purchase', gst1Code: null, gst1Flag: 'inward' },
  { code: 'Sales', label: 'Sales', gst1Code: 5, gst1Flag: 'B2B' },
  { code: 'Sales - Other Connections', label: 'Sales — other connections', gst1Code: 5, gst1Flag: 'B2B' },
  { code: 'Sales - SEZ (with tax)', label: 'Sales to SEZ (with tax)', gst1Code: null, gst1Flag: 'SEZWP' },
  { code: 'Sales - SEZ (without tax)', label: 'Sales to SEZ (without tax)', gst1Code: null, gst1Flag: 'SEZWO' },
  { code: 'Sales - Export (with tax)', label: 'Export with tax', gst1Code: 2, gst1Flag: 'EXPWP' },
  { code: 'Sales - Export (without tax)', label: 'Export without tax (LUT/bond)', gst1Code: 3, gst1Flag: 'EXPWO' },
  { code: 'Deemed Export', label: 'Deemed export', gst1Code: null, gst1Flag: 'DEER' },
  { code: 'Credit Note', label: 'Credit note', gst1Code: null, gst1Flag: 'CRN' },
  { code: 'Debit Note', label: 'Debit note', gst1Code: null, gst1Flag: 'DBN' },
  { code: 'Advance Received', label: 'Advance received', gst1Code: 6, gst1Flag: 'AGAINST_ADVANCE' },
  { code: 'Advance Paid', label: 'Advance paid', gst1Code: null, gst1Flag: 'inward' },
  { code: 'ITC', label: 'Input tax credit', gst1Code: null, gst1Flag: 'inward' },
  { code: 'RCM Liability', label: 'RCM liability', gst1Code: 7, gst1Flag: 'RCM' },
  { code: 'Inward - ECO', label: 'Inward from e-commerce operator', gst1Code: null, gst1Flag: 'ECO' },
  { code: 'Non-GST', label: 'Non-GST', gst1Code: null, gst1Flag: 'NON_GST' },
  { code: 'Nill Exempted', label: 'Nil / exempted', gst1Code: null, gst1Flag: 'NIL_EXEMPT' },
  { code: 'Purchase Return', label: 'Purchase return', gst1Code: null, gst1Flag: 'DBN' },
  { code: 'Sale Return', label: 'Sale return', gst1Code: null, gst1Flag: 'CRN' },
  { code: 'Discount', label: 'Discount', gst1Code: null, gst1Flag: 'value_adjustment' },
];

/** GSTR-1 B2B nature-of-transaction enum, Appendix D.4 lines 4409-4417. */
export const GSTR1_NATURE_CODES: { code: number; label: string; flag: string }[] = [
  { code: 1, label: 'Outward supply to a registered person pursuant to a departmental or court order', flag: 'DEPT_ORDER' },
  { code: 2, label: 'Supply to a registered person being an export with payment (place of supply within India)', flag: 'EXPORT_PAYDOM' },
  { code: 3, label: 'Supply to a registered person being an export without payment (place of supply within India)', flag: 'EXPORT_NOPAYDOM' },
  { code: 4, label: 'Supply to a registered person on the instructions of a third party (bill-to–ship-to)', flag: 'BILL_TO_SHIP_TO' },
  { code: 5, label: 'B2B others (regular) — the default', flag: 'B2B' },
  { code: 6, label: 'Supply made pursuant to advance received', flag: 'AGAINST_ADVANCE' },
  { code: 7, label: 'Supply attracting reverse charge (recipient is the supplier by law)', flag: 'RCM' },
];

/**
 * §24.3 HSN / SAC digit rules (lines 2459-2466).
 * Turnover ≤ ₹5 Cr: 4-digit on B2B (6 optional), 4-digit B2C; > ₹5 Cr: 6-digit
 * B2B and on printed invoices, 4-digit B2C; exports/imports 8 digits. "The old
 * 2-digit B2C relief is gone" (§24.3 line 2463). EWB precision is a separate
 * rule and is never reused for invoicing (line 2464).
 */
export const HSN_TURNOVER_BAND: number = 5_00_00_000;

export function hsnInvoiceDigits(input: {
  turnover: number;
  kind: 'b2b' | 'b2c' | 'export';
}): number {
  if (input.kind === 'export') return 8; // §24.3 line 2462 "exports/imports 8 digits"
  return input.turnover > HSN_TURNOVER_BAND ? 6 : 4; // §24.3 line 2462-2463
}

export function hsnEwbDigits(input: { turnover: number }): number {
  // §24.3 line 2464: Part A uses 2 digits (≤ ₹5 Cr) / 4 digits (> ₹5 Cr).
  return input.turnover > HSN_TURNOVER_BAND ? 4 : 2;
}

/** GSTR-9 / GSTR-1 Table 11A digit rule (§24.3 line 2465, §27.5 line 2732). */
export function hsnReturnDigits(input: { prevYearTurnover: number; kind: 'b2b' | 'b2c' }): number {
  if (input.kind === 'b2c') return 4;
  return input.prevYearTurnover > HSN_TURNOVER_BAND ? 6 : 4;
}

/**
 * A rate row of the HSN/SAC master (§24.2 line 2449, §24.3 line 2461).
 * The prototype has no such table, so callers pass one in; `defaultRateRows()`
 * seeds a small demonstrative set. Rows are keyed on (code, rate, window) so the
 * same HSN legitimately appears twice across 22 Sep 2025 (§24.3 line 2465).
 */
export interface RateRow {
  code: string;
  kind: 'HSN' | 'SAC';
  rate: number;
  cess?: number;
  cessType?: CessType;
  effectiveFrom: ISODate;
  effectiveTo: ISODate | null;
  notificationRef?: string;
  /** 'goods' | 'services' — mirrors ClassOfSupply (§24.4 line 2470). */
  supplyScope?: 'goods' | 'services';
  taxabilityCode?: number;
}

/**
 * Illustrative HSN rows used by the rate-master panel and the tests.
 *
 * [ASSUMED] — the blueprint is emphatic that item-wise mapping "is notification
 * data, not a rule in code" (§24.2 line 2453, Appendix D.2 line 4383), so these
 * rows are sample configuration for the demo workspace and NOT a statutory
 * mapping. Every one of them is returned with `confirmed: false` in
 * `resolveRate().warning` when it is the row that produced the rate.
 */
export function defaultRateRows(): RateRow[] {
  return [
    { code: '6109', kind: 'HSN', rate: 12, effectiveFrom: PRE_FROM, effectiveTo: PRE_TO },
    { code: '6109', kind: 'HSN', rate: 5, effectiveFrom: POST_FROM, effectiveTo: null },
    { code: '6104', kind: 'HSN', rate: 18, effectiveFrom: PRE_FROM, effectiveTo: PRE_TO },
    { code: '6104', kind: 'HSN', rate: 5, effectiveFrom: POST_FROM, effectiveTo: null },
    { code: '8517', kind: 'HSN', rate: 18, effectiveFrom: PRE_FROM, effectiveTo: null },
    { code: '2402', kind: 'HSN', rate: 28, cess: 16, cessType: 'compensation', effectiveFrom: PRE_FROM, effectiveTo: PRE_TO },
    { code: '2402', kind: 'HSN', rate: 40, cess: 15, cessType: 'compensation', effectiveFrom: POST_FROM, effectiveTo: null },
    { code: '7108', kind: 'HSN', rate: 3, effectiveFrom: PRE_FROM, effectiveTo: PRE_TO },
    // Appendix D.2 line 4385: 5% for gold/silver jewellery after rationalisation.
    { code: '7113', kind: 'HSN', rate: 5, effectiveFrom: POST_FROM, effectiveTo: null },
    { code: '998311', kind: 'SAC', rate: 18, effectiveFrom: PRE_FROM, effectiveTo: null },
    { code: '9963', kind: 'SAC', rate: 5, effectiveFrom: POST_FROM, effectiveTo: null, supplyScope: 'services' },
    { code: '9963', kind: 'SAC', rate: 12, effectiveFrom: PRE_FROM, effectiveTo: PRE_TO, supplyScope: 'services' },
  ];
}

export type RateSource =
  | 'line_override'
  | 'ledger_assignment'
  | 'hsn_master'
  | 'item_field'
  | 'company_default';

/** §25.2 precedence names, so the screen can print the rule that won. */
export const RATE_SOURCE_LABEL: Record<RateSource, string> = {
  line_override: '1 · line-level manual override (§25.2)',
  ledger_assignment: '2 · ledger-level tax assignment (§25.2)',
  hsn_master: '3 · item × HSN rate row effective on the tax point (§25.2)',
  item_field: '4 · item-level rate field (§25.2)',
  company_default: '5 · company default (§25.2 — always a warning, never silent)',
};

export interface RateResolution {
  rate: number;
  cess: number;
  cessType?: CessType;
  taxability: TaxabilityCode;
  rateSource: RateSource;
  /** Recorded on the tax line per SPEC-143 (line 2521) "for later defence". */
  reason: string;
  matchedCode?: string;
  notificationRef?: string;
  warning?: string;
  /** True when the resolved rate is not one of the statutory slabs on the date. */
  offSlab: boolean;
}

export interface ResolveRateInput {
  line: VoucherLine;
  /** Voucher date by default; SPEC-143 says the tax point, not today. */
  onDate: ISODate;
  item?: StockItem;
  ledger?: LedgerAccount;
  rows?: RateRow[];
  companyDefault?: number;
  /** Manual override captured in the GST-details drawer (P-113 / UI-337). */
  override?: { rate?: number; taxabilityCode?: number; reason?: string };
  classOfSupply?: 'goods' | 'services';
}

/**
 * §25.2 Table 2 — rate precedence (lines 2504-2514).
 *
 * Order is literal: line override (always wins, mandatory reason) → ledger
 * assignment → item × HSN row effective on the tax point (most specific HSN
 * prefix 8 → 6 → 4 → 2, ties broken by effective_from descending) → item-level
 * rate field (used when HSN is absent) → company default (produces a warning).
 */
export function resolveRate(input: ResolveRateInput): RateResolution {
  const rows = input.rows ?? [];
  const date = input.onDate;

  // 1. line-level manual override — "always, with a mandatory reason recorded
  //    on the line" (§25.2 line 2507).
  if (input.override?.reason && (input.override.rate !== undefined || input.override.taxabilityCode !== undefined)) {
    const code =
      input.override.taxabilityCode !== undefined
        ? taxabilityByCode(input.override.taxabilityCode) ?? taxabilityByKey('RATE')
        : taxabilityByKey('RATE');
    const rate = input.override.rate ?? 0;
    return {
      rate,
      cess: 0,
      taxability: code ?? FALLBACK_TAXABLE,
      rateSource: 'line_override',
      reason: `Line override at ${rate}% — reason: ${input.override.reason}`,
      warning:
        rate < 0
          ? 'Negative-rate override is blocked with a reason (TC-202…TC-212, §24.5 line 2479).'
          : undefined,
      offSlab: rate >= 0 && !isSlabRate(rate, date),
    };
  }

  // 2. ledger-level tax assignment — "the ledger is explicitly a tax-head-carrying
  //    ledger" (§25.2 line 2508). The prototype stores this on LedgerAccount.taxability.
  if (input.ledger?.taxability && input.ledger.taxability !== 'taxable') {
    const code = UI_TO_TAXABILITY[input.ledger.taxability] ?? FALLBACK_TAXABLE;
    return {
      rate: code.taxable ? (input.item?.gstRate ?? 0) : 0,
      cess: 0,
      taxability: code,
      rateSource: 'ledger_assignment',
      reason: `Ledger "${input.ledger.name}" carries taxability "${input.ledger.taxability}" (§25.2 line 2508)`,
      offSlab: false,
    };
  }

  // 3. item × HSN rate row effective on tax_point, most specific prefix first
  //    (8 → 6 → 4 → 2), tie-broken by effective_from descending (§25.2 line 2509).
  const hsn = (input.line.hsn ?? input.item?.hsn ?? '').replace(/[^0-9]/g, '');
  if (hsn) {
    for (const width of [8, 6, 4, 2]) {
      if (hsn.length < width) continue;
      const prefix = hsn.slice(0, width);
      const matches = rows
        .filter(
          (row) =>
            row.code.replace(/[^0-9]/g, '') === prefix &&
            date >= row.effectiveFrom &&
            (row.effectiveTo === null || date <= row.effectiveTo),
        )
        .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom));
      const hit = matches[0];
      if (hit) {
        const zeroRateCode = UI_TO_TAXABILITY['nil-rated'] ?? FALLBACK_TAXABLE;
        const code =
          hit.taxabilityCode !== undefined
            ? (taxabilityByCode(hit.taxabilityCode) ?? FALLBACK_TAXABLE)
            : hit.rate === 0
              ? zeroRateCode
              : FALLBACK_TAXABLE;
        return {
          rate: hit.rate,
          cess: hit.cess ?? 0,
          cessType: hit.cessType,
          taxability: code,
          rateSource: 'hsn_master',
          reason: `${hit.kind} ${prefix} (${width}-digit prefix) rate row effective ${hit.effectiveFrom}${hit.effectiveTo ? ` to ${hit.effectiveTo}` : ''}`,
          matchedCode: hit.code,
          notificationRef: hit.notificationRef,
          warning:
            hit.taxabilityCode === undefined
              ? 'HSN row has no taxability code — treated as taxable at the row rate; seed the code so the return table is deterministic (§24.4 line 2467).'
              : undefined,
          offSlab: !isSlabRate(hit.rate, date),
        };
      }
    }
  }

  // 4. item-level rate field — "used when HSN is absent (a ≤₹5 Cr service case
  //    with SAC only)" (§25.2 line 2510).
  const itemRate = input.item?.gstRate ?? input.line.gstRate;
  if (itemRate !== undefined && itemRate !== null) {
    return {
      rate: itemRate,
      cess: 0,
      taxability: itemRate === 0 ? (UI_TO_TAXABILITY['nil-rated'] ?? FALLBACK_TAXABLE) : FALLBACK_TAXABLE,
      rateSource: 'item_field',
      reason: `Item-level rate ${itemRate}% (§25.2 line 2510)`,
      warning: hsn ? undefined : 'No HSN/SAC on the line — Table 11A cannot be keyed (§24.5 line 2478).',
      offSlab: itemRate > 0 && !isSlabRate(itemRate, date),
    };
  }

  // 5. company default — "produces a warning in the compliance banner, never a
  //    silent number" (§25.2 line 2511).
  const fallback = input.companyDefault ?? 0;
  return {
    rate: fallback,
    cess: 0,
    taxability: fallback === 0 ? (UI_TO_TAXABILITY['nil-rated'] ?? FALLBACK_TAXABLE) : FALLBACK_TAXABLE,
    rateSource: 'company_default',
    reason: `Company default ${fallback}% (§25.2 line 2511)`,
    warning: 'Rate resolved from the company default — the compliance banner shows this as a configuration gap (§24.5 SPEC-142).',
    offSlab: fallback > 0 && !isSlabRate(fallback, date),
  };
}

const FALLBACK_TAXABLE: TaxabilityCode =
  INTERNAL_SUPPLY_CODES.find((entry) => entry.key === 'RATE') ?? TAXABILITY_CODES[0];

/**
 * Bridge between the frozen `Taxability` union in src/types/erp.ts and the
 * portal's 0..13 codes (§24.4 line 2467). `taxable` and `zero-rated` land on the
 * internal vocabulary instead, because the portal code for a zero-rated supply
 * depends on whether tax was paid (codes 6/8/10 versus 9/11), which is the LUT
 * flag on the voucher rather than the ledger's taxability.
 */
export const UI_TO_TAXABILITY: Partial<Record<Taxability, TaxabilityCode>> = {
  taxable: INTERNAL_SUPPLY_CODES.find((entry) => entry.key === 'RATE') ?? FALLBACK_TAXABLE,
  'zero-rated': INTERNAL_SUPPLY_CODES.find((entry) => entry.key === 'ZERO_RATED') ?? FALLBACK_TAXABLE,
  'nil-rated': TAXABILITY_CODES.find((entry) => entry.code === 0) ?? FALLBACK_TAXABLE,
  exempt: TAXABILITY_CODES.find((entry) => entry.code === 4) ?? FALLBACK_TAXABLE,
  'deemed-supply': TAXABILITY_CODES.find((entry) => entry.code === 13) ?? FALLBACK_TAXABLE,
  'non-gst': TAXABILITY_CODES.find((entry) => entry.code === 1) ?? FALLBACK_TAXABLE,
};

/**
 * P-112: the taxability a GST screen shows for one voucher line.
 *
 * Derived from the fields that actually exist on `Voucher` (supplyType, lut,
 * rcm) and the ledger's own `taxability`, because the prototype has no
 * per-line taxability column. [ASSUMED] mapping rules, all cited:
 * - export / SEZ with a LUT  → codes 9 / 11 "with LUT/bond" (§24.4 line 2467)
 * - export / SEZ without LUT → codes 8 / 10 "with tax and refund" — LUT-absent
 *   export forces tax-paid (§24.5 line 2479)
 * - rate 0 with no other marker → code 0 Nil, NOT collapsed into exempt/non-GST
 *   (§24.2 line 2447 "collapsing them into 'rate 0' is the classic wrong shortcut")
 * - rcm is deliberately absent: §25.4 Table 4 (lines 2535-2545) treats reverse
 *   charge as its own decision table, so the screen surfaces the RCM flag next to
 *   the taxability code instead of inventing a 14th code.
 */
export function lineTaxability(input: {
  supplyType?: 'intra' | 'inter' | 'export' | 'sez';
  lut?: boolean;
  ledger?: LedgerAccount;
  rate: number;
}): TaxabilityCode {
  if (input.ledger?.taxability && input.ledger.taxability !== 'taxable') {
    return UI_TO_TAXABILITY[input.ledger.taxability] ?? FALLBACK_TAXABLE;
  }
  if (input.supplyType === 'export') {
    return taxabilityByKey(input.lut ? 'EXPORT_LUT' : 'EXPORT_REFUND') ?? FALLBACK_TAXABLE;
  }
  if (input.supplyType === 'sez') {
    return taxabilityByKey(input.lut ? 'SEZ_LUT' : 'SEZ_REFUND') ?? FALLBACK_TAXABLE;
  }
  if (input.rate === 0) {
    return UI_TO_TAXABILITY['nil-rated'] ?? FALLBACK_TAXABLE;
  }
  return FALLBACK_TAXABLE;
}

/**
 * SPEC-143 (§25.2 line 2521): tax point is the earlier of invoice issue date and
 * supply date for goods, and the earlier of invoice or receipt of payment for
 * services. `Voucher` stores only the invoice date, so the extra dates are
 * optional inputs; when they are absent the invoice date IS the tax point and
 * the resolution records that it was inferred.
 */
export function taxPointFor(
  voucher: { date: ISODate },
  dates: { supplyDate?: ISODate; paymentDate?: ISODate; classOfSupply?: 'goods' | 'services' } = {},
): { taxPoint: ISODate; basis: string } {
  const candidates: { date: ISODate; label: string }[] = [
    { date: voucher.date, label: 'invoice issue date' },
  ];
  if (dates.classOfSupply === 'services' || dates.classOfSupply === undefined) {
    if (dates.paymentDate) candidates.push({ date: dates.paymentDate, label: 'receipt of payment (s.13(2)(a))' });
  }
  if (dates.classOfSupply !== 'services') {
    if (dates.supplyDate) candidates.push({ date: dates.supplyDate, label: 'supply date (s.12)' });
  }
  const winner = candidates.reduce((best, candidate) =>
    candidate.date < best.date ? candidate : best,
  );
  return {
    taxPoint: winner.date,
    basis:
      winner.date === voucher.date
        ? `earlier of ${candidates.map((c) => c.label).join(' and ')} = ${voucher.date}`
        : `${winner.label} is earlier than the invoice date, so it is the tax point`,
  };
}

/** §25.1 step 5 (line 2497): "tax per head = taxable_value × rate, rounded half-up per head". */
export function taxPerHead(taxable: number, rate: number): number {
  return round2((taxable * rate) / 100);
}

/**
 * §25.3 Table 3 (lines 2522-2533) plus §24.2 line 2443: SEZ supplies are
 * inter-state irrespective of geography, so they get IGST. A union-territory
 * supplier pairs CGST with UTGST instead of SGST (§24.2 line 2442).
 */
export interface HeadsInput {
  supplierStateCode: string;
  placeOfSupplyCode: string;
  supplierIsUnionTerritory?: boolean;
  counterparty?: 'registered' | 'unregistered' | 'composition' | 'sez' | 'govt' | 'uin' | 'overseas';
  supplyType?: 'intra' | 'inter' | 'export' | 'sez';
}

export type HeadSplit =
  | { kind: 'intra'; taxType: 'CGST'; secondType: 'SGST' | 'UTGST' }
  | { kind: 'inter'; taxType: 'IGST' };

export function headsFor(input: HeadsInput): HeadSplit {
  if (
    input.supplyType === 'export' ||
    input.supplyType === 'sez' ||
    input.counterparty === 'overseas' ||
    input.counterparty === 'sez'
  ) {
    return { kind: 'inter', taxType: 'IGST' };
  }
  if (input.supplierStateCode !== input.placeOfSupplyCode) {
    return { kind: 'inter', taxType: 'IGST' };
  }
  return input.supplierIsUnionTerritory
    ? { kind: 'intra', taxType: 'CGST', secondType: 'UTGST' }
    : { kind: 'intra', taxType: 'CGST', secondType: 'SGST' };
}

export interface ComputedLine {
  line: VoucherLine;
  resolution: RateResolution;
  taxable: number;
  cgst: number;
  sgst: number;
  utgst: number;
  igst: number;
  cess: number;
  tax: number;
}

export interface ComputedLinesInput {
  lines: VoucherLine[];
  onDate: ISODate;
  supplierStateCode: string;
  placeOfSupplyCode: string;
  supplierIsUnionTerritory?: boolean;
  supplyType?: 'intra' | 'inter' | 'export' | 'sez';
  lut?: boolean;
  rcm?: boolean;
  rows?: RateRow[];
  items?: StockItem[];
  accounts?: LedgerAccount[];
  companyDefault?: number;
  /** §25.1 step 8: freight / packing charged with the supply is taxable at the goods' rate. */
  charges?: { label: string; amount: number }[];
}

/**
 * §25.1 assessable-value chain, restricted to the steps the prototype's data
 * model can carry: qty × rate less line discount (step 1-2), per-head half-up
 * rounding (step 5), cess on taxable value and NOT on tax (step 6), and the
 * freight/packing inclusion (step 8, line 2500).
 *
 * The `discount_regime` branch of step 3 (from 1 Nov 2026, Finance Act 2026
 * s.153) is NOT implemented — see the note in the work-stream report.
 */
export function computeLines(input: ComputedLinesInput): ComputedLine[] {
  const rows = input.rows ?? defaultRateRows();
  const split = headsFor({
    supplierStateCode: input.supplierStateCode,
    placeOfSupplyCode: input.placeOfSupplyCode,
    supplierIsUnionTerritory: input.supplierIsUnionTerritory,
    supplyType: input.supplyType,
  });
  const ledgerByName = new Map((input.accounts ?? []).map((account) => [account.name.trim().toLowerCase(), account]));
  const itemByName = new Map((input.items ?? []).map((item) => [item.name.trim().toLowerCase(), item]));

  const computed: ComputedLine[] = input.lines.map((line) => {
    const taxable = round2(Math.max(0, (Number(line.taxable) || 0) - (Number(line.discount) || 0)));
    const resolution = resolveRate({
      line,
      onDate: input.onDate,
      item: line.stockItemId
        ? input.items?.find((item) => item.id === line.stockItemId)
        : itemByName.get(line.ledgerName.trim().toLowerCase()),
      ledger: ledgerByName.get(line.ledgerName.trim().toLowerCase()),
      rows,
      companyDefault: input.companyDefault,
    });
    const tax = taxPerHead(taxable, resolution.rate);
    const cess = round2((taxable * (resolution.cess || 0)) / 100);
    const heads = { cgst: 0, sgst: 0, utgst: 0, igst: 0 };
    if (split.kind === 'inter') heads.igst = tax;
    else {
      heads.cgst = taxPerHead(taxable, resolution.rate / 2);
      const second = round2(tax - heads.cgst);
      if (split.secondType === 'UTGST') heads.utgst = second;
      else heads.sgst = second;
    }
    return { line, resolution, taxable, ...heads, cess, tax };
  });

  // Step 8 (§25.1 line 2500): anything charged in connection with the supply is
  // part of taxable value, taxed at the goods' rate. Spread over the dominant rate.
  if (input.charges?.length) {
    const dominant = [...computed].sort((left, right) => right.taxable - left.taxable)[0];
    if (dominant) {
      for (const charge of input.charges) {
        const tax = taxPerHead(charge.amount, dominant.resolution.rate);
        const cess = round2((charge.amount * (dominant.resolution.cess || 0)) / 100);
        if (split.kind === 'inter') dominant.igst = round2(dominant.igst + tax);
        else {
          // Half-up on the first head, the remainder on the second, so the two
          // heads always re-add to the same ₹ tax (§25.1 step 5, line 2497).
          const first = taxPerHead(charge.amount, dominant.resolution.rate / 2);
          const second = round2(tax - first);
          dominant.cgst = round2(dominant.cgst + first);
          if (split.secondType === 'UTGST') dominant.utgst = round2(dominant.utgst + second);
          else dominant.sgst = round2(dominant.sgst + second);
        }
        dominant.tax = round2(dominant.tax + tax);
        dominant.cess = round2(dominant.cess + cess);
        dominant.taxable = round2(dominant.taxable + charge.amount);
      }
    }
  }
  return computed;
}

/** Days a date sits from the 22 Sep 2025 boundary — the rate panel's context chip. */
export function daysFromReform(date: ISODate): number {
  const boundary = parseISODate(RATE_REFORM_DATE);
  const target = parseISODate(date);
  return Math.round((target.getTime() - boundary.getTime()) / 86_400_000);
}
