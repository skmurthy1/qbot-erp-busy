/**
 * TDS / TCS engine — blueprint-v2 §30 (lines 2894-2995) and Appendix J
 * (lines 4913-5005).
 *
 * Pure module: no DOM, no clock, no reducer. Every statutory figure below is
 * transcribed from the blueprint with the line it came from, and every figure
 * the blueprint itself hedges carries `confidence: 'folklore'` plus the App. N
 * register label so the screen can show the flag instead of shipping a silent
 * number (App. J.5, line 4991+).
 *
 * The one rule the whole module is built around (§30.1, line 2898): the
 * applicable law is fixed by the period of deduction, never the filing date.
 */
import type { ISODate } from '@/types/admin';
import type {
  ErpDataset,
  LedgerAccount,
  TdsChallan,
  TdsDeduction,
  Voucher,
} from '@/types/erp';
import { activeVouchers, isPostingVoucher } from './dataset';
import { daysBetween } from './date';
import { round2 } from './money';

/** §30.1 line 2898 — the Income-tax Act, 2025 applies from 1 April 2026. */
export const ACT_CUTOVER: ISODate = '2026-04-01';

/** §30.2 line 2933 — u/s 206AA escalates to 20% when PAN is not on file. */
export const HIGHER_PAN_RATE = 20;
/** §30.2 line 2933 / App. J.2 line 4958-4959 — 194O and 194Q cap at 5%. */
export const PAN_UPLIFT_EXCEPTION_CEILING = 5;
/** §30.3 line 2949 / line 2815 — late fee ₹200 per day, capped at statement tax. */
export const LATE_FEE_PER_DAY = 200;
/** §30.3 line 2940 — 1% p.a. per month-or-part for failure to deduct. */
export const INTEREST_NON_DEDUCTION_PERCENT = 1;
/** §30.3 line 2940 — 1.5% per month for failure to deposit. */
export const INTEREST_NON_DEPOSIT_PERCENT = 1.5;
/** §30.2 line 2931 — 194Q bites once FY purchases from a supplier cross ₹50 lakh. */
export const THRESHOLD_194Q = 5_000_000;
/** §30.2 line 2935 — 206C(1H) tested the seller's prior-year turnover at ₹1 crore. */
export const SELLER_TURNOVER_206C_1H = 10_000_000;
/** §30.2 line 2936 — the ₹10 lakh value ladder for codes L, K, MA-MJ, O, T, Q. */
export const TCS_VALUE_TEST = 1_000_000;
/** §30.2 line 2935 — 206C(1H) withdrawn with effect from 1 April 2025. */
export const WITHDRAWAL_206C_1H: ISODate = '2025-04-01';
/**
 * The 206C(1H) per-buyer FY test. App. J.3 line 4978 records the withdrawal but no
 * figure, so this is [ASSUMED] at ₹50 lakh (the buyer-side figure every practitioner
 * desk used) and sits in the UNCONFIRMED list with App. N #23 — change the number in
 * reference data, not in code.
 */
export const GOODS_1H_PARTY_TEST = 5_000_000;
/** §30.2 line 2935 — the rate code R carried before the withdrawal. */
export const GOODS_1H_PRIOR_RATE = 0.5;

export type ActVersion = '1961' | '2025';
export type QuarterId = 'Q1' | 'Q2' | 'Q3' | 'Q4';
/**
 * Party class per §30.2 line 2932: "class comes from the party master, is
 * required before saving a TDS-applicable line, and cannot be inferred from the
 * GSTIN". The frozen schema has no party-class column, so the voucher panel
 * makes the operator pick it and `partyClassHint()` only pre-fills.
 */
export type PartyClass =
  | 'individual'
  | 'huf'
  | 'company'
  | 'firm'
  | 'government'
  | 'non_resident';

/** §30.2 line 2933 — pan_status on the party master. */
export type PanStatus = 'valid' | 'inoperative' | 'missing' | 'unverified';

/** §30.3 line 2950 — the payment state machine. */
export type PaymentState =
  | 'expected'
  | 'challan_uploaded'
  | 'verified'
  | 'short'
  | 'excess'
  | 'unmatched';

export type RateBasis =
  | 'taxable_value' // base = taxable value excluding GST (UI-601 line 2923)
  | 'on_cost' // 194R — cost of the benefit
  | 'slab' // salary — the payroll engine owns the rate (§31)
  | 'notified' // rate ships as reference data, no flat figure in App. J.2
  | 'rule'; // 206AA / 197 style overrides, not selectable on a voucher

export type AggregateMode =
  | 'none'
  | 'fy'
  | 'fy_party'
  | 'fy_and_single'
  | 'month'
  | 'annual_income';

export interface TdsSection {
  key: string;
  legacySection: string;
  act2025: string;
  /**
   * App. J.5 line 4995: "payment_code ... UNCONFIRMED values are seeded as null
   * and the UI shows the legacy section until filled". App. N #1 blocks the
   * export for affected types.
   */
  paymentCode: string | null;
  subject: string;
  typicalVouchers: string;
  rate: number | null;
  /** Non-Ind/HUF rate for the rows App. J.2 splits by party class (194C 2%). */
  rateOther: number | null;
  rateBasis: RateBasis;
  thresholdSingle: number | null;
  /** 194A: ₹10,000 for others against ₹5,000 for individuals and HUFs. */
  thresholdOther: number | null;
  /** §30.2 line 2928 — bank interest ₹50,000, ₹1 lakh for senior citizens. */
  thresholdSenior: number | null;
  thresholdAggregate: number | null;
  aggregate: AggregateMode;
  payeeScope: 'resident' | 'non_resident' | 'both';
  payerScope: 'all' | 'individual_huf';
  formLegacy: string;
  form: string;
  challanHead: string;
  challanSubHead: string;
  certificateLegacy: string;
  certificate: string;
  challanCumStatement: boolean;
  payeePanMandatory: boolean;
  /** 5 for 194O / 194Q, null for the ordinary 20% ceiling (§30.2 line 2933). */
  panUpliftCeiling: number | null;
  effectiveFrom: ISODate;
  effectiveTo: ISODate | null;
  withdrawnOn: ISODate | null;
  flags: string[];
  sourceRef: string;
  confidence: 'primary' | 'secondary' | 'folklore';
  unconfirmed: string | null;
  selectable: boolean;
}

/** App. J.4 line 4985-4987 — the deposit register's head list. */
export interface ChallanHead {
  major: string;
  label: string;
  subHeads: { code: string; pays: string }[];
  sourceRef: string;
  unconfirmed: string | null;
}

export const CHALLAN_HEADS: ChallanHead[] = [
  {
    major: '0020',
    label: 'Income-tax (other than companies)',
    subHeads: [
      { code: '00201', pays: 'Salary TDS' },
      { code: '00202', pays: 'Other-than-salary TDS' },
      { code: '00241', pays: 'TCS on goods' },
      { code: '00242', pays: 'TCS on services and other' },
    ],
    sourceRef: 'App. J.4 line 4985',
    // App. N #5 — "whether challan 281 sub-heads 00201/00202/00241/00242 survive
    // verbatim in the 2026 rules" is UNCONFIRMED; both strings are stored.
    unconfirmed: 'UNCONFIRMED (App. N #5): 2026 Rules may not keep these sub-heads verbatim',
  },
  {
    major: '281',
    label: 'Current corp / other income (OLTAS-era)',
    subHeads: [
      { code: '00201', pays: 'Salary TDS' },
      { code: '00202', pays: 'Other-than-salary TDS' },
      { code: '00241', pays: 'TCS on goods' },
      { code: '00242', pays: 'TCS on services and other' },
    ],
    sourceRef: 'App. J.4 line 4986',
    unconfirmed: 'UNCONFIRMED (App. N #5): stored as the legacy string clerks recognise',
  },
  {
    major: '0005',
    label: 'Property transactions (challan-cum-statement)',
    subHeads: [
      { code: '0005 + 2', pays: '194-IA transfer of immovable property' },
      { code: '0005 + 3', pays: '194-IB rent (Form 141 ex-26QC)' },
      { code: '0005 + 4', pays: '194-IC JDA (Form 141 ex-26QD)' },
      { code: '0005 + 5', pays: 'VDA (Form 141 ex-26QE)' },
    ],
    sourceRef: 'App. J.4 line 4987',
    unconfirmed: null,
  },
];

interface SectionSeed {
  key: string;
  legacySection: string;
  act2025: string;
  subject: string;
  sourceRef: string;
  typicalVouchers?: string;
  rate?: number | null;
  rateOther?: number | null;
  rateBasis?: RateBasis;
  paymentCode?: string | null;
  thresholdSingle?: number | null;
  thresholdOther?: number | null;
  thresholdSenior?: number | null;
  thresholdAggregate?: number | null;
  aggregate?: AggregateMode;
  payeeScope?: 'resident' | 'non_resident' | 'both';
  payerScope?: 'all' | 'individual_huf';
  formLegacy?: string;
  form?: string;
  challanHead?: string;
  challanSubHead?: string;
  certificateLegacy?: string;
  certificate?: string;
  challanCumStatement?: boolean;
  payeePanMandatory?: boolean;
  panUpliftCeiling?: number | null;
  withdrawnOn?: ISODate | null;
  flags?: string[];
  confidence?: 'primary' | 'secondary' | 'folklore';
  unconfirmed?: string | null;
  selectable?: boolean;
}

/** Every row is effective-dated from the 2026 cutover unless stated (App. J.5 line 4991). */
function sec(seed: SectionSeed): TdsSection {
  return {
    key: seed.key,
    legacySection: seed.legacySection,
    act2025: seed.act2025,
    paymentCode: seed.paymentCode ?? null,
    subject: seed.subject,
    typicalVouchers: seed.typicalVouchers ?? '',
    rate: seed.rate ?? null,
    rateOther: seed.rateOther ?? null,
    rateBasis: seed.rateBasis ?? 'taxable_value',
    thresholdSingle: seed.thresholdSingle ?? null,
    thresholdOther: seed.thresholdOther ?? null,
    thresholdSenior: seed.thresholdSenior ?? null,
    thresholdAggregate: seed.thresholdAggregate ?? null,
    aggregate: seed.aggregate ?? 'none',
    payeeScope: seed.payeeScope ?? 'resident',
    payerScope: seed.payerScope ?? 'all',
    formLegacy: seed.formLegacy ?? '26Q',
    form: seed.form ?? '140',
    challanHead: seed.challanHead ?? '0020',
    challanSubHead: seed.challanSubHead ?? '00202',
    certificateLegacy: seed.certificateLegacy ?? '16A',
    certificate: seed.certificate ?? '131',
    challanCumStatement: seed.challanCumStatement ?? false,
    payeePanMandatory: seed.payeePanMandatory ?? false,
    panUpliftCeiling: seed.panUpliftCeiling ?? null,
    effectiveFrom: '2000-04-01',
    effectiveTo: null,
    withdrawnOn: seed.withdrawnOn ?? null,
    flags: seed.flags ?? [],
    sourceRef: seed.sourceRef,
    confidence: seed.confidence ?? 'secondary',
    unconfirmed: seed.unconfirmed ?? null,
    selectable: seed.selectable ?? true,
  };
}

/**
 * Appendix J.2 (lines 4941-4963), one row per payment type. Rates are the
 * position entering FY 2026-27 (App. J line 4910). payment_code is seeded null
 * for every 393 row — App. N #1 blocks the export until the schedule publishes.
 */
export const TDS_SECTIONS: TdsSection[] = [
  sec({
    key: '192',
    legacySection: '192',
    act2025: '392',
    subject: 'Salary',
    typicalVouchers: 'Payroll run, arrears, ex-gratia',
    rate: null,
    rateBasis: 'slab',
    aggregate: 'annual_income',
    formLegacy: '24Q',
    form: '138',
    challanSubHead: '00201',
    certificateLegacy: '16',
    certificate: '130',
    flags: ['aggregate=annual_income', 'challan=00201'],
    sourceRef: 'App. J.2 line 4941 / App. J.1 line 4919',
    // App. J.2 line 4941 writes "certificate=131" for salary while App. J.1
    // line 4927 and §30.1 line 2907 both map the salary certificate 16 → 130.
    // J.1's timing table wins; the divergence is recorded, not hidden.
    unconfirmed:
      'App. J.2 line 4941 labels the salary certificate 131; App. J.1 line 4927 says 16 → 130. 130 used.',
  }),
  sec({
    key: '193',
    legacySection: '193',
    act2025: '393',
    subject: 'Interest on securities',
    typicalVouchers: 'Debenture and bond interest',
    rate: 5,
    thresholdSingle: 5_000,
    aggregate: 'fy',
    flags: ['aggregate=fy', 'challan=00202'],
    sourceRef: 'App. J.2 line 4942',
    unconfirmed: 'retail-debt threshold "per applicable rules" (App. J.2 line 4942)',
  }),
  sec({
    key: '194',
    legacySection: '194',
    act2025: '393',
    subject: 'Interest other than securities',
    typicalVouchers: 'Loans from directors, deposits',
    rate: 10,
    thresholdSingle: 5_000,
    thresholdOther: 10_000,
    aggregate: 'fy',
    flags: ['payee_type_sensitive=true', 'exempt_form=15G/15H'],
    sourceRef: 'App. J.2 line 4943',
    unconfirmed: 'post-office and company deposits UNCONFIRMED (App. N #22)',
  }),
  sec({
    key: '194A',
    legacySection: '194A',
    act2025: '393',
    subject: 'Interest on bank deposits',
    typicalVouchers: 'Bank interest, fixed deposits',
    rate: 10,
    thresholdSingle: 50_000,
    thresholdSenior: 100_000,
    aggregate: 'fy',
    flags: ['senior_citizen_threshold=true', 'payee_type_sensitive=true'],
    sourceRef: 'App. J.2 line 4943 / §30.2 line 2928 (bank interest ₹50,000 / ₹1 lakh senior)',
    unconfirmed: 'App. N #22 — 194A thresholds for post-office and company deposits',
  }),
  sec({
    key: '194C',
    legacySection: '194C',
    act2025: '393',
    subject: 'Contracts / work',
    typicalVouchers: 'Purchase with receipt, journal, contractor bills',
    rate: 1,
    rateOther: 2,
    thresholdSingle: 30_000,
    thresholdAggregate: 100_000,
    aggregate: 'fy_and_single',
    flags: ['aggregate=fy_and_single', 'pan_exception=false'],
    sourceRef: 'App. J.2 line 4944',
  }),
  sec({
    key: '194H',
    legacySection: '194H',
    act2025: '393',
    subject: 'Commission or brokerage',
    typicalVouchers: 'Agent and distributor payouts',
    rate: 2,
    thresholdSingle: 15_000,
    aggregate: 'fy',
    flags: ['aggregate=fy', 'stock_brokerage_per_transaction_limit=true'],
    sourceRef: 'App. J.2 line 4945',
  }),
  sec({
    key: '194I',
    legacySection: '194I',
    act2025: '393',
    subject: 'Rent — plant, machinery, equipment',
    typicalVouchers: 'Equipment hire',
    rate: 2,
    thresholdSingle: 50_000,
    aggregate: 'month',
    flags: ['asset_class=true', 'per_period_aggregate=month'],
    sourceRef: 'App. J.2 line 4946 / §30.2 line 2928 (2% for plant)',
    // App. J.2 line 4946 seeds 10% on the plant row while §30.2 line 2928 reads
    // "rent 10% for land and building, 2% for plant". The prose matches the Act,
    // so the engine deducts 2% and the 10% figure is surfaced as a seed dispute
    // rather than silently over-deducting eight points on every hire bill.
    unconfirmed: 'App. J.2 line 4946 tabulates 10% for machinery hire (marked UNCONFIRMED); §30.2 line 2928 and u/s 194I give plant 2%',
  }),
  sec({
    key: '194-I',
    legacySection: '194-I',
    act2025: '393',
    subject: 'Rent — land, building, furniture',
    typicalVouchers: 'Property rent vouchers',
    rate: 10,
    // Not a party-class rate: App. J.2 line 4947's "2% where the payee uses IT
    // §194-I" is a payee-election condition, so it is carried as a flag and the
    // operator overrides the rate rather than the engine guessing.
    rateOther: null,
    thresholdSingle: 20_000,
    aggregate: 'month',
    flags: ['per_period_aggregate=month', 'conditional_rate_2pc_where_payee_uses_194_I'],
    sourceRef: 'App. J.2 line 4947 / §30.2 line 2928 (rent 10% for land and building)',
    unconfirmed:
      '2% where the payee uses IT §194-I, otherwise the 10% plant rule; ₹20,000 monthly-aggregate test UNCONFIRMED (App. J.2 line 4947)',
  }),
  sec({
    key: '194-IB',
    legacySection: '194-IB',
    act2025: '393',
    subject: 'Rent — housing paid by an individual',
    typicalVouchers: 'Rent ledgers on a proprietor firm',
    rate: 2,
    thresholdSingle: 50_000,
    aggregate: 'month',
    payerScope: 'individual_huf',
    formLegacy: '26QC',
    form: '141',
    challanHead: '0005',
    challanSubHead: '0005 + 3',
    challanCumStatement: true,
    payeePanMandatory: true,
    flags: ['challan_cum_statement=true', 'payee_pan_mandatory=true'],
    sourceRef: 'App. J.2 line 4948',
  }),
  sec({
    key: '194-IA',
    legacySection: '194-IA',
    act2025: '393',
    subject: 'Transfer of immovable property',
    typicalVouchers: 'Asset purchase above threshold',
    rate: 1,
    thresholdSingle: 500_000,
    formLegacy: '26QB',
    form: '141',
    challanHead: '0005',
    challanSubHead: '0005 + 2',
    challanCumStatement: true,
    payeePanMandatory: true,
    flags: ['challan_cum_statement=true', 'registration_details=true'],
    sourceRef: 'App. J.2 line 4949',
  }),
  sec({
    key: '194-IC',
    legacySection: '194-IC',
    act2025: '393',
    subject: 'JDA / transferable development rights',
    typicalVouchers: 'Land-pooling settlements',
    rate: 10,
    formLegacy: '26QD',
    form: '141',
    challanHead: '0005',
    challanSubHead: '0005 + 4',
    challanCumStatement: true,
    payeePanMandatory: true,
    flags: ['challan_cum_statement=true'],
    sourceRef: 'App. J.2 line 4950',
    unconfirmed: 'rate per applicable notification UNCONFIRMED (App. N #24)',
  }),
  sec({
    key: '194-ID',
    legacySection: '194-ID',
    act2025: '393',
    subject: 'VDA / specified securities (challan-cum-statement route)',
    typicalVouchers: 'Exchange settlements',
    rate: 1,
    formLegacy: '26QE',
    form: '141',
    challanHead: '0005',
    challanSubHead: '0005 + 5',
    challanCumStatement: true,
    payeePanMandatory: true,
    flags: ['spec_securities_flag=true', 'challan_cum_statement=true'],
    sourceRef: 'App. J.2 line 4951 / App. J.1 line 4918',
    unconfirmed: '194-ID row is the J.1 "JD/VDA-type payments" grouping (line 4918)',
  }),
  sec({
    key: '194S',
    legacySection: '194S',
    act2025: '393',
    subject: 'VDA transferred through a specified person',
    typicalVouchers: 'Exchange settlements',
    rate: 1,
    formLegacy: '26Q',
    form: '140',
    flags: ['spec_securities_flag=true'],
    sourceRef: 'App. J.2 line 4951 / App. J.1 line 4926',
  }),
  sec({
    key: '194J',
    legacySection: '194J',
    act2025: '393',
    subject: 'Professional or technical services',
    typicalVouchers: 'CA, doctor, consultant fees',
    rate: 10,
    thresholdSingle: 50_000,
    aggregate: 'fy',
    flags: ['sub_rate_schedule=true', 'old_synonym=194J'],
    sourceRef: 'App. J.2 line 4952 (rate) / §30.2 line 2928 (₹50,000)',
    unconfirmed:
      'lower remit-fee band for specified services and the 2025 royalty split UNCONFIRMED (App. J.2 line 4952); §30.2 line 2928 quotes 10% / 2%, the 2% being the specified-services band rather than a party-class rate',
  }),
  sec({
    key: '194D',
    legacySection: '194D',
    act2025: '393',
    subject: 'Insurance premium',
    typicalVouchers: 'Claim payouts',
    rate: null,
    rateBasis: 'notified',
    flags: ['single_use=true'],
    sourceRef: 'App. J.2 line 4953',
    unconfirmed: '"Per applicable rule" — no rate seeded in App. J.2 (App. N #22)',
  }),
  sec({
    key: '194DA',
    legacySection: '194DA',
    act2025: '393',
    subject: 'Mutual fund payout',
    typicalVouchers: 'Exit payouts',
    rate: null,
    rateBasis: 'notified',
    flags: ['single_use=true'],
    sourceRef: 'App. J.2 line 4953',
    unconfirmed: '194D/194DA rates post-rationalisation UNCONFIRMED (App. N #22)',
  }),
  sec({
    key: '194E',
    legacySection: '194E',
    act2025: '393',
    subject: 'NPS payout (non-salary)',
    typicalVouchers: 'Pension fund exit',
    rate: null,
    rateBasis: 'notified',
    flags: ['single_use=true'],
    sourceRef: 'App. J.2 line 4953',
  }),
  sec({
    key: '194EE',
    legacySection: '194EE',
    act2025: '393',
    subject: 'NPS withdrawal on superannuation',
    typicalVouchers: 'Pension fund exit',
    rate: null,
    rateBasis: 'notified',
    flags: ['single_use=true'],
    sourceRef: 'App. J.2 line 4953',
  }),
  sec({
    key: '194F',
    legacySection: '194F',
    act2025: '393',
    subject: 'NPS / annuity distribution',
    typicalVouchers: 'Annuity payout',
    rate: null,
    rateBasis: 'notified',
    formLegacy: '24Q',
    form: '138',
    challanSubHead: '00201',
    flags: ['single_use=true', 'salary_side_nps_to_138=true'],
    sourceRef: 'App. J.2 line 4953 / App. J.1 line 4925 ("salary-side NPS to 138")',
  }),
  sec({
    key: '194B',
    legacySection: '194B',
    act2025: '393',
    subject: 'Lotteries and puzzles',
    typicalVouchers: 'Prize vouchers',
    rate: 30,
    flags: ['single_use=true'],
    sourceRef: 'App. J.2 line 4954',
  }),
  sec({
    key: '194BB',
    legacySection: '194BB',
    act2025: '393',
    subject: 'Horse races',
    typicalVouchers: 'Prize vouchers',
    rate: 30,
    flags: ['single_use=true'],
    sourceRef: 'App. J.2 line 4954',
  }),
  sec({
    key: '194BD',
    legacySection: '194BD',
    act2025: '393',
    subject: 'Card games and other gaming',
    typicalVouchers: 'Prize vouchers',
    rate: 30,
    flags: ['single_use=true'],
    sourceRef: 'App. J.2 line 4954',
  }),
  sec({
    key: '194BE',
    legacySection: '194BE',
    act2025: '393',
    subject: 'Income from lotteries / prizes (notified band)',
    typicalVouchers: 'Prize vouchers',
    rate: 30,
    flags: ['single_use=true'],
    sourceRef: 'App. J.2 line 4954',
  }),
  sec({
    key: '194BG',
    legacySection: '194BG',
    act2025: '393',
    subject: 'Prizes and winnings (notified)',
    typicalVouchers: 'Prize vouchers',
    rate: 30,
    flags: ['single_use=true', 'one_percent_option_where_notified=true'],
    sourceRef: 'App. J.2 line 4954 ("the 1% option applies where notified")',
  }),
  sec({
    key: '194BA',
    legacySection: '194BA',
    act2025: '393',
    subject: 'Online gaming net winnings',
    typicalVouchers: 'Prize vouchers',
    rate: 30,
    rateBasis: 'on_cost',
    flags: ['single_use=true', 'basis=net_operative'],
    sourceRef: 'App. J.2 line 4954 / App. J.1 line 4924',
    unconfirmed: 'online-gaming deduction basis changed in 2025; the rate row is date-bounded',
  }),
  sec({
    key: '194LA',
    legacySection: '194LA',
    act2025: '393',
    subject: 'Compensation on acquisition',
    typicalVouchers: 'Land acquisition journals',
    rate: 10,
    flags: ['exemption_input=true'],
    sourceRef: 'App. J.2 line 4955',
    unconfirmed: 'statutory exemption limit is an input, not seeded (App. J.2 line 4955)',
  }),
  sec({
    key: '194LB',
    legacySection: '194LB',
    act2025: '393',
    subject: 'Business trust distribution',
    typicalVouchers: 'Investor distributions',
    rate: null,
    rateBasis: 'notified',
    payeeScope: 'both',
    formLegacy: '26Q',
    form: '140',
    flags: ['residency_split=true'],
    sourceRef: 'App. J.2 line 4956',
  }),
  sec({
    key: '194LBA',
    legacySection: '194LBA',
    act2025: '393',
    subject: 'RIIO income',
    typicalVouchers: 'Investor distributions',
    rate: null,
    rateBasis: 'notified',
    payeeScope: 'both',
    flags: ['residency_split=true'],
    sourceRef: 'App. J.2 line 4956',
  }),
  sec({
    key: '194LBB',
    legacySection: '194LBB',
    act2025: '393',
    subject: 'InvIT income',
    typicalVouchers: 'Investor distributions',
    rate: null,
    rateBasis: 'notified',
    payeeScope: 'both',
    flags: ['residency_split=true'],
    sourceRef: 'App. J.2 line 4956',
  }),
  sec({
    key: '194LBC',
    legacySection: '194LBC',
    act2025: '393',
    subject: 'InvIT specified SPV income',
    typicalVouchers: 'Investor distributions',
    rate: null,
    rateBasis: 'notified',
    payeeScope: 'both',
    flags: ['residency_split=true'],
    sourceRef: 'App. J.2 line 4956',
  }),
  sec({
    key: '194M',
    legacySection: '194M',
    act2025: '393',
    subject: 'CSR / specified payments',
    typicalVouchers: 'Donation outflow vouchers',
    rate: 10,
    aggregate: 'fy',
    flags: ['aggregate=fy'],
    sourceRef: 'App. J.2 line 4957',
    // §30.2 line 2932 describes 194M as "2% above ₹50 lakh replaces 194C/H/J for
    // those payers" while App. J.2 line 4957 seeds it as CSR at 10%. The seed
    // follows J.2 verbatim; the party-class rule is recorded here.
    unconfirmed:
      'exemption window UNCONFIRMED (App. J.2 line 4957); §30.2 line 4932 reads 194M 2% above ₹50 lakh for individuals/HUFs',
  }),
  sec({
    key: '194O',
    legacySection: '194O',
    act2025: '393',
    subject: 'E-commerce participation',
    typicalVouchers: 'Marketplace settlement bills',
    rate: 1,
    thresholdAggregate: null,
    panUpliftCeiling: PAN_UPLIFT_EXCEPTION_CEILING,
    flags: ['pan_exception_ceiling=5', 'lattice_settlement=true'],
    sourceRef: 'App. J.2 line 4958',
    // App. J.2 line 4958: "the earlier ₹1 crore seller threshold is removed".
    unconfirmed: '₹1 crore seller threshold removed — no aggregate test seeded',
  }),
  sec({
    key: '194Q',
    legacySection: '194Q',
    act2025: '393',
    subject: 'Purchase of goods',
    typicalVouchers: 'Purchase vouchers, debit notes netted',
    rate: 0.5,
    thresholdAggregate: THRESHOLD_194Q,
    aggregate: 'fy_party',
    panUpliftCeiling: PAN_UPLIFT_EXCEPTION_CEILING,
    flags: ['aggregate=fy_party (cache required)', 'pan_exception_ceiling=5'],
    sourceRef: 'App. J.2 line 4959',
  }),
  sec({
    key: '194R',
    legacySection: '194R',
    act2025: '393',
    subject: 'Benefits and perquisites',
    typicalVouchers: 'Gifts, customer incentives, FPS to employees',
    rate: 10,
    rateBasis: 'on_cost',
    thresholdAggregate: 20_000,
    aggregate: 'fy',
    flags: ['double_mapping=true (salary vs books)'],
    sourceRef: 'App. J.2 line 4960',
    unconfirmed: '₹20,000 per recipient per year needs confirmation (App. N #24)',
  }),
  sec({
    key: '195',
    legacySection: '195',
    act2025: '195',
    subject: 'Payments to non-residents',
    typicalVouchers: 'Foreign purchase invoices, F&B charges',
    rate: 10,
    rateBasis: 'notified',
    payeeScope: 'non_resident',
    formLegacy: '27Q',
    form: '144',
    certificateLegacy: '16A',
    certificate: '131',
    flags: ['dtaa_override=true', 'traces_certificate_link=true', 'form_15ca=true'],
    sourceRef: 'App. J.2 line 4961 / App. J.1 line 4927',
    // App. J.2 line 4961: "Rate per section or DTAA, whichever is favourable; no
    // PAN-based uplift". The 10% is the default only — DTAA override wins.
    unconfirmed: 'rate is per section or DTAA; seeded 10% is a default, not the law',
  }),
  sec({
    key: '206AA',
    legacySection: '206AA',
    act2025: '206AA-equivalent',
    subject: 'Higher rate for missing PAN',
    typicalVouchers: 'any of the above',
    rate: HIGHER_PAN_RATE,
    rateBasis: 'rule',
    flags: ['rate_override_rule=206AA', 'exception_ceiling'],
    sourceRef: 'App. J.2 line 4962 / App. J.1 line 4928',
    selectable: false,
  }),
  sec({
    key: '197',
    legacySection: '197',
    act2025: '197',
    subject: 'Nil or lower deduction certificate',
    typicalVouchers: 'any of the above',
    rate: null,
    rateBasis: 'rule',
    flags: ['certificate_number_required=true'],
    sourceRef: 'App. J.2 line 4963',
    selectable: false,
  }),
];

/** App. J.1 lines 4919-4934 — the old→new transition pairs the doc lists. */
export const ACT_TRANSITION: {
  old: string;
  subject: string;
  neo: string;
  formOld: string;
  formNew: string;
  sourceRef: string;
}[] = [
  { old: '192', subject: 'Salary', neo: '392', formOld: '24Q', formNew: '138', sourceRef: 'App. J.1 line 4919' },
  { old: '193', subject: 'Interest on securities', neo: '393 + payment code', formOld: '26Q', formNew: '140', sourceRef: 'App. J.1 line 4920' },
  { old: '194', subject: 'Interest other than securities', neo: '393 + payment code', formOld: '26Q', formNew: '140', sourceRef: 'App. J.1 line 4921' },
  { old: '194C', subject: 'Contracts', neo: '393 + payment code', formOld: '26Q', formNew: '140 / 141', sourceRef: 'App. J.1 line 4925' },
  { old: '194H', subject: 'Commission or brokerage', neo: '393 + payment code', formOld: '26Q', formNew: '140', sourceRef: 'App. J.1 line 4926' },
  { old: '194J', subject: 'Professional and technical fees', neo: '393 + payment code', formOld: '26Q', formNew: '140', sourceRef: 'App. J.1 line 4926' },
  { old: '194-IA', subject: 'Immovable property', neo: '393 + payment code', formOld: '26QB', formNew: '141', sourceRef: 'App. J.1 line 4922' },
  { old: '194-IB', subject: 'Rent (individual)', neo: '393 + payment code', formOld: '26QC', formNew: '141', sourceRef: 'App. J.1 line 4922' },
  { old: '194-IC', subject: 'JDA', neo: '393 + payment code', formOld: '26QD', formNew: '141', sourceRef: 'App. J.1 line 4922' },
  { old: '194-ID', subject: 'VDA-type payments', neo: '393 + payment code', formOld: '26QE', formNew: '141', sourceRef: 'App. J.1 line 4922' },
  { old: '195', subject: 'Payments to non-residents', neo: '195 (retained)', formOld: '27Q', formNew: '144', sourceRef: 'App. J.1 line 4927' },
  { old: '206C', subject: 'TCS', neo: '394', formOld: '27EQ', formNew: '143', sourceRef: 'App. J.1 line 4932' },
  { old: '26AS', subject: 'Annual tax statement', neo: '168', formOld: '26AS', formNew: '168', sourceRef: 'App. J.1 line 4933' },
];

/** §30.1 lines 2900-2911 — the form-pair table, printed in tooltips. */
export const FORM_TRANSITION: {
  label: string;
  legacy: string;
  next: string;
  timing: string;
  sourceRef: string;
}[] = [
  { label: 'Quarterly TDS — salary', legacy: 'Form 24Q', next: 'Form 138', timing: '31 Jul / 31 Oct / 31 Jan / 31 May', sourceRef: '§30.1 line 2901' },
  { label: 'Quarterly TDS — resident non-salary', legacy: 'Form 26Q', next: 'Form 140', timing: 'same quarterly cycle', sourceRef: '§30.1 line 2902' },
  { label: 'Quarterly TDS — non-resident', legacy: 'Form 27Q', next: 'Form 144', timing: '15 Apr for Q4, else quarterly cycle', sourceRef: '§30.1 line 2903' },
  { label: 'Quarterly TCS', legacy: 'Form 27EQ', next: 'Form 143', timing: 'moved off the old 15 July date onto the 31st cycle', sourceRef: '§30.1 line 2904' },
  { label: 'Challan-cum-statement (property, rent, JDA, VDA)', legacy: '26QB / 26QC / 26QD / 26QE', next: 'Form 141', timing: 'within 30 days of the month-end — not quarterly', sourceRef: '§30.1 line 2905' },
  { label: 'VDA exchange quarterly statement', legacy: 'Form 26QF', next: 'Form 142', timing: 'quarterly', sourceRef: '§30.1 line 2906' },
  { label: 'TDS certificate — salary', legacy: 'Form 16', next: 'Form 130', timing: '15 June following the Tax Year', sourceRef: '§30.1 line 2907' },
  { label: 'TDS certificate — non-salary', legacy: 'Form 16A', next: 'Form 131', timing: 'within 15 days of the statement due date', sourceRef: '§30.1 line 2908' },
  { label: 'TCS certificate', legacy: 'Form 27D', next: 'Form 133', timing: 'same 15-day rule', sourceRef: '§30.1 line 2909' },
  { label: 'Employee investment declaration', legacy: 'Form 12BB', next: 'Form 124', timing: 'before the financial year', sourceRef: '§30.1 line 2910' },
  { label: 'Annual tax credit statement', legacy: 'Form 26AS', next: 'Form 168', timing: 'imported, not filed', sourceRef: '§30.1 line 2911' },
];

/**
 * §30.1 line 2913 — governing provisions for the UI tooltips. The old-number
 * equivalents are shown because practitioners still search by them.
 */
export const GOVERNING_CITES: { label: string; cite: string; note: string }[] = [
  { label: 'Statement filing', cite: 's.397(3)(b) read with Rule 219', note: 'ex-200; statements u/s 397' },
  { label: 'Payment timing', cite: 'Rule 218', note: 'deposit by the 7th, March up to 30 April (§30.3 line 2940)' },
  { label: 'Certificates', cite: 'Rule 215', note: '16/16A/27D → 130/131/133' },
  { label: 'Interest', cite: 's.398(3)(a)', note: 'ex-201(1A): 1% non-deduction, 1.5% non-deposit per month-or-part' },
  { label: 'Late fee', cite: 's.427', note: 'ex-234E: ₹200 per day capped at the tax deductible in that statement' },
];

export type CollectionCode =
  | 'A' | 'B' | 'C' | 'D' | 'E' | 'H' | 'I' | 'J' | 'K' | 'L' | 'O' | 'P' | 'Q' | 'R' | 'T'
  | 'MA' | 'MB' | 'MC' | 'MD' | 'ME' | 'MF' | 'MG' | 'MH' | 'MI' | 'MJ';

export interface TcsType {
  code: CollectionCode | null;
  key: string;
  legacyCite: string;
  event: string;
  /** §30.1 line 2904 — 27EQ up to 31.03.2026, Form 143 from 01.04.2026. */
  formLegacy: string;
  form: string;
  act2025: string;
  rate: number | null;
  /**
   * §30.2 line 2935 — "the rate master is effective-dated so historical vouchers
   * still compute the old rate". On a withdrawn row this is the rate in force on and
   * before `withdrawnOn`; `rate` is the post-withdrawal 0% the doc insists R shows.
   */
  priorRate: number | null;
  /** O steps from 5% to 20% above the ₹10 lakh test (§30.2 line 2936). */
  rateHigh: number | null;
  rateHighAbove: number | null;
  /** Value test on the invoice, e.g. ₹10 lakh for L / K / MA-MJ / O / T / Q. */
  valueThreshold: number | null;
  /** Prior-year gross-turnover floor. Only 1H's ₹1 crore is stated (§30.2 line 2935). */
  sellerTurnoverThreshold: number | null;
  aggregate: 'none' | 'fy' | 'fy_party';
  challanHead: string;
  challanSubHead: string;
  certificateLegacy: string;
  certificate: string;
  withdrawnOn: ISODate | null;
  active: boolean;
  itemCategories: string[];
  hsnPrefixes: string[];
  flags: string[];
  sourceRef: string;
  confidence: 'primary' | 'secondary' | 'folklore';
  unconfirmed: string | null;
}

type TcsSeed = Partial<TcsType> & Pick<TcsType, 'key' | 'legacyCite' | 'event' | 'sourceRef'>;

function tcs(seed: TcsSeed): TcsType {
  const base: TcsType = {
    key: seed.key,
    code: null,
    legacyCite: seed.legacyCite,
    event: seed.event,
    formLegacy: '27EQ',
    form: '143',
    act2025: '394',
    rate: null,
    priorRate: null,
    rateHigh: null,
    rateHighAbove: null,
    valueThreshold: null,
    sellerTurnoverThreshold: null,
    aggregate: 'none',
    challanHead: '0020',
    challanSubHead: '00242',
    certificateLegacy: '27D',
    certificate: '133',
    withdrawnOn: null,
    active: true,
    itemCategories: [],
    hsnPrefixes: [],
    flags: [],
    sourceRef: seed.sourceRef,
    confidence: 'secondary',
    unconfirmed: null,
  };
  return { ...base, ...seed };
}

/**
 * App. J.3 (lines 4969-4979) for the events and the seeded bands, and §30.2 line
 * 2936 for the collection-code / rate pairs the doc tabulates. Where the two
 * disagree (forest produce: J.3 line 4971 "0.5% band" against §30.2 line 2936
 * "other forest produce (C, 2%)") the §30.2 code rate is seeded because it is the
 * only row carrying a code, and the J.3 figure is recorded in `unconfirmed`.
 */
export const TCS_TYPES: TcsType[] = [
  tcs({
    key: 'liquor',
    code: 'A',
    legacyCite: '206C(1)',
    event: 'Sale of liquor for human consumption',
    rate: 1,
    itemCategories: ['liquor', 'excise', 'bonded'],
    hsnPrefixes: ['2203', '2204', '2205', '2206', '2207', '2208'],
    flags: ['per_notification'],
    sourceRef: '§30.2 line 2936 (A, 1%) / App. J.3 line 4969',
    confidence: 'folklore',
    unconfirmed: 'App. J.3 line 4969: "Per notification; 1% band retained where no newer rate applies — UNCONFIRMED"',
  }),
  tcs({
    key: 'timber',
    code: 'B',
    legacyCite: '206C(1)',
    event: 'Sale of timber',
    rate: 2,
    itemCategories: ['timber'],
    hsnPrefixes: ['4403', '4404', '4407'],
    flags: ['seller_must_trade_in_class'],
    sourceRef: '§30.2 line 2936 (timber B) / App. J.3 line 4971 (0.5% band)',
    confidence: 'folklore',
    unconfirmed: '§30.2 line 2936 gives B no rate; the 2% is taken from the same row\'s "other forest produce (C, 2%)" and App. J.3 line 4971 says 0.5% band',
  }),
  tcs({
    key: 'forest_produce',
    code: 'C',
    legacyCite: '206C(1)',
    event: 'Sale of other forest produce',
    rate: 2,
    itemCategories: ['forest produce', 'bamboo', 'lac', 'tendu'],
    hsnPrefixes: ['1401', '1211'],
    flags: ['seller_must_trade_in_class'],
    sourceRef: '§30.2 line 2936 (C, 2%) / App. J.3 line 4971',
    unconfirmed: 'App. J.3 line 4971 seeds a 0.5% band for forest produce',
  }),
  tcs({
    key: 'tendu_leaves',
    code: 'I',
    legacyCite: '206C(1)',
    event: 'Sale of tendu leaves',
    rate: 5,
    itemCategories: ['tendu leaves'],
    hsnPrefixes: ['1404'],
    flags: [],
    sourceRef: '§30.2 line 2936 (I, 5%)',
  }),
  tcs({
    key: 'mining',
    code: 'H',
    legacyCite: '206C(1)',
    event: 'Mining',
    rate: 2,
    itemCategories: ['mining', 'ore'],
    hsnPrefixes: ['2601', '2603', '2609', '2610'],
    flags: [],
    sourceRef: '§30.2 line 2936 (H, 2%)',
  }),
  tcs({
    key: 'minerals',
    code: 'J',
    legacyCite: '206C(1)',
    event: 'Sale of minerals specified',
    rate: 1,
    itemCategories: ['minerals', 'concentrate'],
    hsnPrefixes: ['2517', '2518', '2519', '2521'],
    flags: ['distinguish_coal_and_iron_ore_notifications'],
    sourceRef: '§30.2 line 2936 (J, 1%) / App. J.3 line 4972 (1%)',
  }),
  tcs({
    key: 'scrap',
    code: 'E',
    legacyCite: '206C(1)',
    event: 'Sale of scrap',
    rate: 1,
    itemCategories: ['scrap'],
    hsnPrefixes: ['7204'],
    flags: ['item_class_flag_on_stock'],
    sourceRef: '§30.2 line 2936 (E, 1%) / App. J.3 line 4970 (1%)',
  }),
  tcs({
    key: 'motor_vehicle',
    code: 'L',
    legacyCite: '206C(1F)',
    event: 'Sale of a motor vehicle',
    rate: 1,
    valueThreshold: TCS_VALUE_TEST,
    itemCategories: ['motor vehicle'],
    hsnPrefixes: ['8703', '8704', '8705', '8711'],
    flags: ['chassis_and_registration_on_line'],
    sourceRef: '§30.2 line 2936 (L, 1% above ₹10 lakh) / App. J.3 line 4974',
    // App. J.3 line 4974 writes "₹10,000,000 (₹10 lakh)" — the digits and the
    // parenthetical disagree. The parenthetical (₹10 lakh) is seeded, matching
    // §30.2 line 2936.
    unconfirmed: 'App. J.3 line 4974 writes ₹10,000,000 against "(₹10 lakh)"; ₹10,00,000 seeded',
  }),
  tcs({
    key: 'bullion',
    code: 'K',
    legacyCite: '206C(1)',
    event: 'Sale of bullion — gold, silver, artefacts',
    rate: 1,
    valueThreshold: TCS_VALUE_TEST,
    itemCategories: ['bullion', 'gold', 'silver'],
    hsnPrefixes: ['7106', '7108', '7110', '7112', '7115'],
    flags: ['item_level_flag'],
    sourceRef: '§30.2 line 2936 (K, above ₹10 lakh) / App. J.3 line 4973',
    confidence: 'folklore',
    unconfirmed: 'Code K after the 2025 amendment is UNCONFIRMED (§30.2 line 2936, App. N #15); excluded trade bands matter (App. N #13)',
  }),
  ...(['MA', 'MB', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MI', 'MJ'] as CollectionCode[]).map(
    (code, index) => {
      // §30.2 line 2936 names eight items against ten codes MA–MJ. The ordering
      // of the doc's list onto the codes is [ASSUMED]; the rate and the ₹10 lakh
      // test are quoted, the labels are marked.
      const named = ['art work', 'watches', 'yachts', 'sunglasses', 'bags', 'shoes', 'sportswear', 'home theatre'];
      return tcs({
        key: `luxury_${code.toLowerCase()}`,
        code,
        legacyCite: '206C(1)',
        event: index < named.length ? `Sale of ${named[index]} (MA–MJ family)` : `MA–MJ family slot ${code} (label not listed in §30.2 line 2936)`,
        rate: 1,
        valueThreshold: TCS_VALUE_TEST,
        itemCategories: index < named.length ? [named[index]] : [],
        hsnPrefixes: [],
        flags: ['item_level_flag'],
        sourceRef: '§30.2 line 2936 (MA–MJ, 1% above ₹10 lakh)',
        confidence: 'folklore',
        unconfirmed: 'the doc lists eight items against ten codes; the item-to-code ordering is [ASSUMED]',
      });
    },
  ),
  tcs({
    key: 'overseas_tour',
    code: 'O',
    legacyCite: '206C(1G)',
    event: 'Outward remittance / overseas tour package',
    rate: 5,
    rateHigh: 20,
    rateHighAbove: TCS_VALUE_TEST,
    valueThreshold: TCS_VALUE_TEST,
    itemCategories: ['overseas tour', 'tour package'],
    hsnPrefixes: ['9964'],
    flags: ['collected_on_package_value'],
    sourceRef: '§30.2 line 2936 (O, 5% and 20% above ₹10 lakh) / App. J.3 line 4976',
    unconfirmed: 'App. J.3 line 4976: "Higher band post-2023; the 2025 position is UNCONFIRMED" (App. N #24)',
  }),
  tcs({
    key: 'lrs_education_medical',
    code: 'T',
    legacyCite: '206C(1C) / 206C(1G)',
    event: 'LRS remittance for education or medical',
    rate: 5,
    valueThreshold: TCS_VALUE_TEST,
    itemCategories: [],
    hsnPrefixes: [],
    flags: ['purpose_code_drives_rate', 'pairs_with_form_15ca'],
    sourceRef: '§30.2 line 2936 (T, 5% above ₹10 lakh) / App. J.3 line 4975',
    unconfirmed: 'App. J.3 line 4975 mentions a ₹700,000 annual per-remitter test and a UNCONFIRMED 2025 restructuring',
  }),
  tcs({
    key: 'lrs_other',
    code: 'Q',
    legacyCite: '206C(1G)',
    event: 'LRS remittance for other purpose',
    rate: 20,
    valueThreshold: TCS_VALUE_TEST,
    itemCategories: [],
    hsnPrefixes: [],
    flags: ['purpose_code_drives_rate'],
    sourceRef: '§30.2 line 2936 (Q, 20% above ₹10 lakh)',
  }),
  tcs({
    key: 'forex_card',
    code: null,
    legacyCite: '206C(1G)',
    event: 'Prepaid e-transaction cards and foreign currency',
    rate: 1,
    itemCategories: ['forex', 'foreign currency'],
    hsnPrefixes: [],
    flags: ['authorised_dealer'],
    sourceRef: 'App. J.3 line 4977 ("1% band on money changing")',
    // §30.2 line 2935 withdraws codes P and D from 1 Apr 2025, so no code is
    // assigned to the forex row here — the doc does not name one.
    unconfirmed: 'collection code for 206C(1G) money changing is not tabulated in the doc',
  }),
  tcs({
    key: 'goods_1h',
    code: 'R',
    legacyCite: '206C(1H)',
    event: 'Sale of goods above the turnover threshold',
    rate: 0,
    priorRate: GOODS_1H_PRIOR_RATE,
    sellerTurnoverThreshold: SELLER_TURNOVER_206C_1H,
    aggregate: 'fy_party',
    challanSubHead: '00241',
    itemCategories: [],
    hsnPrefixes: [],
    flags: ['withdrawn', 'historical_quarters_only'],
    withdrawnOn: WITHDRAWAL_206C_1H,
    active: false,
    sourceRef: '§30.2 line 2935 / App. J.3 line 4978',
    unconfirmed: 'App. N #23 — the exact 206C(1H) withdrawal date and last covered quarter',
  }),
  tcs({
    key: 'withdrawn_p',
    code: 'P',
    legacyCite: '206C(1)',
    event: 'Withdrawn collection code P',
    rate: 0,
    itemCategories: [],
    hsnPrefixes: [],
    flags: ['withdrawn'],
    withdrawnOn: WITHDRAWAL_206C_1H,
    active: false,
    sourceRef: '§30.2 line 2935 ("codes P and D withdrawn the same date")',
  }),
  tcs({
    key: 'withdrawn_d',
    code: 'D',
    legacyCite: '206C(1)',
    event: 'Withdrawn collection code D',
    rate: 0,
    itemCategories: [],
    hsnPrefixes: [],
    flags: ['withdrawn'],
    withdrawnOn: WITHDRAWAL_206C_1H,
    active: false,
    sourceRef: '§30.2 line 2935',
  }),
  tcs({
    key: 'non_collection',
    code: null,
    legacyCite: '206CC',
    event: 'Failure to collect TCS',
    rate: null,
    itemCategories: [],
    hsnPrefixes: [],
    flags: ['blocking_validation'],
    active: false,
    sourceRef: 'App. J.3 line 4979 / §30.2 line 2933',
    unconfirmed: 'App. J.3 line 4979 says "higher of prescribed or 5%"; §30.2 line 2933 says "twice the rate or 5%, whichever higher"',
  }),
];

/**
 * §30.2 line 2936 — "TCS is driven by an item category → collection code map on
 * the stock item". StockItem has no category column in the frozen schema, so the
 * map keys on the item name and the HSN prefix (§19's item classes flatten into
 * those two fields). [ASSUMED] prefix list — the doc names the classes but not
 * the HSN ranges.
 */
export function tcsCodeForItem(item: { name?: string; hsn?: string; sku?: string }): TcsType | null {
  const name = (item.name ?? '').toLowerCase();
  const sku = (item.sku ?? '').toLowerCase();
  const hsn = (item.hsn ?? '').replace(/[^0-9]/g, '');
  for (const type of TCS_TYPES) {
    if (!type.active || type.withdrawnOn) continue;
    for (const category of type.itemCategories) {
      if (name.includes(category) || sku.includes(category)) return type;
    }
    for (const prefix of type.hsnPrefixes) {
      if (hsn.startsWith(prefix)) return type;
    }
  }
  return null;
}

/** 206CC consequence — §30.2 line 2933 (twice the rate or 5%) against App. J.3 line 4979. */
export function tcsNonCollectionRate(rate: number): { rate: number; basis: string } {
  const doubled = round2(rate * 2);
  const applied = Math.max(doubled, 5);
  return {
    rate: applied,
    basis: 'u/s 206CC — twice the rate or 5%, whichever is higher (§30.2 line 2933); App. J.3 line 4979 words it as "higher of prescribed or 5%"',
  };
}

/* ------------------------------------------------------------------ *
 * Period arithmetic — §30.1 line 2898, SPEC-155 line 2914
 * ------------------------------------------------------------------ */

const pad2 = (value: number) => String(value).padStart(2, '0');

/** Q1 Apr–Jun, Q2 Jul–Sep, Q3 Oct–Dec, Q4 Jan–Mar (§30.1 line 2901). */
export const QUARTER_MONTHS: Record<QuarterId, number[]> = {
  Q1: [4, 5, 6],
  Q2: [7, 8, 9],
  Q3: [10, 11, 12],
  Q4: [1, 2, 3],
};

export function financialYearStartYear(date: ISODate): number {
  const [year, month] = date.split('-').map(Number);
  return month >= 4 ? year : year - 1;
}

/** §30.1 line 2913 — "an April 2026 deposit is tagged Tax Year 2026-27". */
export function taxYearOf(date: ISODate): string {
  const start = financialYearStartYear(date);
  return `${start}-${pad2((start + 1) % 100)}`;
}

/** Pre-2026 statements are tagged by assessment year (FY 2025-26 → AY 2026-27). */
export function assessmentYearOf(date: ISODate): string {
  const start = financialYearStartYear(date) + 1;
  return `${start}-${pad2((start + 1) % 100)}`;
}

export function actVersionFor(date: ISODate): ActVersion {
  return date >= ACT_CUTOVER ? '2025' : '1961';
}

/** SPEC-155 line 2914 — the label the challan and header carry. */
export function periodTag(date: ISODate): { version: ActVersion; label: string; value: string } {
  const version = actVersionFor(date);
  return version === '2025'
    ? { version, label: 'Tax Year', value: taxYearOf(date) }
    : { version, label: 'Assessment Year', value: assessmentYearOf(date) };
}

export function quarterOf(date: ISODate): QuarterId {
  const month = Number(date.split('-')[1]);
  const entry = (Object.keys(QUARTER_MONTHS) as QuarterId[]).find((id) =>
    QUARTER_MONTHS[id].includes(month),
  );
  return entry ?? 'Q1';
}

/** Calendar window a (quarter, FY start) pair covers. Q4 sits in the next year. */
export function quarterWindow(quarter: QuarterId, fyStartYear: number): { from: ISODate; to: ISODate } {
  const months = QUARTER_MONTHS[quarter];
  const yearOf = (month: number) => (month >= 4 ? fyStartYear : fyStartYear + 1);
  const fromYear = yearOf(months[0]);
  const toYear = yearOf(months[months.length - 1]);
  const lastMonth = months[months.length - 1];
  const lastDay = new Date(toYear, lastMonth, 0).getDate();
  return {
    from: `${fromYear}-${pad2(months[0])}-01`,
    to: `${toYear}-${pad2(lastMonth)}-${pad2(lastDay)}`,
  };
}

/** §30.3 line 2940 — deposit by the 7th; March deductions may go to 30 April. */
export function depositDueDate(deductionDate: ISODate): ISODate {
  const [year, month] = deductionDate.split('-').map(Number);
  // March 2026 tax is deposited by 30 April 2026 — the extension is into the
  // April that follows the month, not the next financial year.
  if (month === 3) return `${year}-04-30`;
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return `${next.year}-${pad2(next.month)}-07`;
}

/** §30.1 line 2905 — Form 141 is due within 30 days of the month-end. */
export function form141DueDate(deductionDate: ISODate): ISODate {
  const [year, month] = deductionDate.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  const endOfMonth = new Date(year, month - 1, lastDay);
  endOfMonth.setDate(endOfMonth.getDate() + 30);
  return `${endOfMonth.getFullYear()}-${pad2(endOfMonth.getMonth() + 1)}-${pad2(endOfMonth.getDate())}`;
}

/**
 * Statement due dates per §30.1 lines 2901-2905. The old 27EQ cycle keeps the
 * "15 July" family the doc says was moved off (line 2904); everything else runs
 * on the 31st cycle. [ASSUMED] the pre-2026 TCS quarters other than Q1 follow the
 * same 15th pattern — the doc only names 15 July.
 */
export function statementDueDate(input: {
  form: string;
  quarter: QuarterId;
  fyStartYear: number;
  actVersion: ActVersion;
}): ISODate {
  const { form, quarter, fyStartYear, actVersion } = input;
  const nextYear = fyStartYear + 1;
  if (form === '141' || ['26QB', '26QC', '26QD', '26QE'].includes(form)) {
    return `${nextYear}-04-30`;
  }
  if (form === '27Q' || form === '144') {
    if (quarter === 'Q4') return `${nextYear}-04-15`;
  }
  if ((form === '27EQ' || form === '143') && actVersion === '1961') {
    const legacy: Record<QuarterId, string> = {
      Q1: `${fyStartYear}-07-15`,
      Q2: `${fyStartYear}-10-15`,
      Q3: `${nextYear}-01-15`,
      Q4: `${nextYear}-04-30`,
    };
    return legacy[quarter];
  }
  // [ASSUMED] App. J.1 line 4919 tabulates 138 (ex-24Q) as "31 Jul / 31 Oct /
  // 31 Jan / 31 May" and lines 4902-4904 say the others follow the "same quarterly
  // cycle". The doc does not restate the pre-2026 30 April date for 26Q Q4, so one
  // cycle is applied to every quarterly form and the 27Q/144 Q4 exception stands.
  const modern: Record<QuarterId, string> = {
    Q1: `${fyStartYear}-07-31`,
    Q2: `${fyStartYear}-10-31`,
    Q3: `${nextYear}-01-31`,
    Q4: `${nextYear}-05-31`,
  };
  if ((form === '27Q' || form === '144') && quarter === 'Q4') return `${nextYear}-04-15`;
  return modern[quarter];
}

/* ------------------------------------------------------------------ *
 * PAN / TAN discipline — §30.2 line 2933, §30.4 challan validation
 * ------------------------------------------------------------------ */

export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
/** TAN is 4 letters + 5 digits + 1 letter — a different shape from a PAN (App. J.4 line 4985). */
export const TAN_PATTERN = /^[A-Z]{4}[0-9]{5}[A-Z]$/;

export function isValidPan(pan: string | undefined | null): boolean {
  return !!pan && PAN_PATTERN.test(pan.trim().toUpperCase());
}

export function isValidTan(tan: string | undefined | null): boolean {
  return !!tan && TAN_PATTERN.test(tan.trim().toUpperCase());
}

/**
 * A GSTIN embeds the holder's PAN at positions 3-12, so a party carrying a GSTIN
 * has a PAN on file even though the frozen LedgerAccount schema has no pan column.
 * [ASSUMED] derivation — schema gap, not a statutory claim.
 */
export function panFromGstin(gstin: string | undefined | null): string | null {
  const value = (gstin ?? '').trim().toUpperCase();
  if (value.length < 14) return null;
  const candidate = value.slice(2, 12);
  return isValidPan(candidate) ? candidate : null;
}

export function panStatusFor(input: {
  pan?: string | null;
  gstin?: string | null;
  declared?: PanStatus;
}): { pan: string | null; status: PanStatus; malformed: boolean } {
  if (input.declared) {
    return { pan: (input.pan ?? '').trim().toUpperCase() || null, status: input.declared, malformed: false };
  }
  const raw = (input.pan ?? '').trim().toUpperCase();
  const pan = raw || panFromGstin(input.gstin);
  if (!pan) return { pan: null, status: 'missing', malformed: false };
  // A malformed PAN is treated as no PAN for u/s 206AA (§30.2 line 2933) and is
  // reported separately so the operator fixes the master rather than the rate.
  if (!isValidPan(pan)) return { pan, status: 'missing', malformed: true };
  return { pan, status: 'valid', malformed: false };
}

/** §30.2 line 2933 — an inoperative PAN counts as no PAN. */
export function panCountsAsMissing(status: PanStatus): boolean {
  return status === 'missing' || status === 'inoperative';
}

/**
 * Party class per §30.2 line 2932 — the class must be chosen by the operator.
 * This only pre-fills the dialog; it is a name heuristic, never a statutory call.
 */
export function partyClassHint(name: string, account?: LedgerAccount): PartyClass {
  const haystack = `${name} ${account?.subGroup ?? ''} ${account?.natureOfTransaction ?? ''}`.toLowerCase();
  if (/(non-resident|nri|foreign|pvt ltd \(uk\)|ltd \(sing\))/.test(haystack)) return 'non_resident';
  if (/(govt|government|municipal|state of|central|psu|public sector)/.test(haystack)) return 'government';
  if (/(llp|partners|associates|\bco\b)/.test(haystack)) return 'firm';
  if (/(pvt|private limited|\bltd\b|limited|corporation|inc\b)/.test(haystack)) return 'company';
  if (/huf|hindu undivided/.test(haystack)) return 'huf';
  return 'individual';
}

/** §30.2 line 2932 — 194C is 1% for Ind/HUF and 2% for everybody else. */
export function isIndividualClass(partyClass: PartyClass): boolean {
  return partyClass === 'individual' || partyClass === 'huf';
}

/* ------------------------------------------------------------------ *
 * Master lookup — the old section is a synonym, never the key (App. J.5 line 4991)
 * ------------------------------------------------------------------ */

export function sectionByKey(key: string): TdsSection | null {
  return TDS_SECTIONS.find((row) => row.key === key) ?? null;
}

/** §30.2 line 2920 — a clerk typing "194J" must find 393 plus the right code. */
/**
 * The blueprint writes some new-act numbers as prose: App. J.1 line 4922 lists
 * them as "393 + payment codes", and a search box pasted with that string still
 * means section 393. The tail is trimmed before the exact lookups run so an
 * operator copying from the document lands on a row instead of nothing.
 */
function normalizeSectionQuery(query: string): string {
  return query
    .trim()
    .toLowerCase()
    .replace(/\s*[+(].*$/, '')
    .trim();
}

export function resolveSection(query: string): TdsSection | null {
  const needle = normalizeSectionQuery(query);
  if (!needle) return null;
  return (
    TDS_SECTIONS.find((row) => row.key.toLowerCase() === needle) ??
    TDS_SECTIONS.find((row) => row.legacySection.toLowerCase() === needle) ??
    TDS_SECTIONS.find((row) => row.act2025.toLowerCase() === needle) ??
    TDS_SECTIONS.find((row) => row.legacySection.toLowerCase().includes(needle)) ??
    TDS_SECTIONS.find((row) => row.subject.toLowerCase().includes(needle)) ??
    null
  );
}

export function searchSections(query: string, includeRules = false): TdsSection[] {
  const needle = normalizeSectionQuery(query);
  return TDS_SECTIONS.filter((row) => {
    if (!includeRules && !row.selectable) return false;
    if (!needle) return true;
    return (
      row.key.toLowerCase().includes(needle) ||
      row.legacySection.toLowerCase().includes(needle) ||
      row.act2025.toLowerCase().includes(needle) ||
      row.subject.toLowerCase().includes(needle) ||
      (row.paymentCode ?? '').toLowerCase().includes(needle)
    );
  });
}

/**
 * §30.1 line 2898 — the form is a function of the period of deduction, never the
 * filing date. A Q4 FY 2025-26 correction filed in December 2026 still emits 26Q.
 */
export function formFor(
  sectionKeyOrRow: string | TdsSection,
  onDate: ISODate,
): { form: string; formLegacy: string; actVersion: ActVersion; challanCumStatement: boolean } | null {
  const row = typeof sectionKeyOrRow === 'string' ? sectionByKey(sectionKeyOrRow) : sectionKeyOrRow;
  if (!row) return null;
  const actVersion = actVersionFor(onDate);
  return {
    form: actVersion === '2025' ? row.form : row.formLegacy,
    formLegacy: row.formLegacy,
    actVersion,
    challanCumStatement: row.challanCumStatement,
  };
}

/** SPEC-155 line 2914 — a record whose act_version disagrees with its date is an error. */
export function actVersionIssue(
  onDate: ISODate,
  storedVersion?: ActVersion | null,
): string | null {
  if (!storedVersion) return null;
  const derived = actVersionFor(onDate);
  return derived === storedVersion
    ? null
    : `act_version ${storedVersion} disagrees with deduction date ${onDate} (derives ${derived}) — SPEC-155 line 2914 treats this as an error, not a warning`;
}

/* ------------------------------------------------------------------ *
 * Rate resolution — §30.2 line 2927, UI-601 lines 2919-2924
 * ------------------------------------------------------------------ */

export interface TdsThresholdTest {
  kind: 'single' | 'aggregate' | 'month' | 'senior';
  limit: number;
  used: number;
  label: string;
  crossed: boolean;
}

export interface TdsComputation {
  sectionKey: string;
  legacySection: string;
  actSection: string;
  actVersion: ActVersion;
  paymentCode: string | null;
  subject: string;
  form: string;
  formLegacy: string;
  quarter: QuarterId;
  quarterLabel: string;
  /** "Tax Year 2026-27" or "Assessment Year 2026-27" — §30.3 line 2946. */
  periodLabel: string;
  dueDate: ISODate;
  depositDue: ISODate;
  challanHead: string;
  challanSubHead: string;
  challanString: string;
  certificateForm: string;
  certificateLegacy: string;
  base: number;
  rate: number;
  rateBeforeEscalation: number | null;
  amount: number;
  applicable: boolean;
  escalated: boolean;
  escalationReason: string | null;
  tests: TdsThresholdTest[];
  aggregateUsed: number | null;
  aggregateLimit: number | null;
  issues: string[];
  notes: string[];
  natureOfPayment: string;
  sourceRef: string;
  confidence: 'primary' | 'secondary' | 'folklore';
  unconfirmed: string | null;
  requires15CA: boolean;
}

export interface TdsComputeInput {
  sectionKey: string;
  /** Taxable value excluding GST, always (UI-601 line 2923). */
  amount: number;
  panAvailable: boolean;
  deducteeClass?: PartyClass;
  onDate: ISODate;
  isCompany?: boolean;
  panStatus?: PanStatus;
  seniorCitizen?: boolean;
  /** UI-601 line 2923 — the rare gross-rate case, logged when ticked. */
  grossRate?: boolean;
  /** Per-party FY total before this bill (§30.2 line 2931 cache). */
  runningAggregate?: number;
  monthAggregate?: number;
  /** 192 has no flat rate — the payroll engine supplies the effective rate (§31). */
  slabRate?: number;
  /** 195 / DTAA lower rate with the proof attached (§30.2 line 2928). */
  treatyRate?: number;
  /** u/s 197 lower or nil deduction certificate (§30.2 line 2934). */
  certificate?: { number: string; rate: number; validTo: ISODate } | null;
}

const QUARTER_LABEL: Record<QuarterId, string> = {
  Q1: 'Q1 (Apr-Jun)',
  Q2: 'Q2 (Jul-Sep)',
  Q3: 'Q3 (Oct-Dec)',
  Q4: 'Q4 (Jan-Mar)',
};

export function computeTds(input: TdsComputeInput): TdsComputation {
  const row = sectionByKey(input.sectionKey) ?? resolveSection(input.sectionKey);
  if (!row) {
    throw new Error(`Unknown TDS section "${input.sectionKey}"`);
  }
  const partyClass: PartyClass =
    input.deducteeClass ?? (input.isCompany ? 'company' : 'individual');
  const onDate = input.onDate;
  const actVersion = actVersionFor(onDate);
  const quarter = quarterOf(onDate);
  const fyStart = financialYearStartYear(onDate);
  const forms = { form: actVersion === '2025' ? row.form : row.formLegacy, legacy: row.formLegacy };
  const tag = periodTag(onDate);
  const issues: string[] = [];
  const notes: string[] = [];

  if (!row.selectable) {
    issues.push(`${row.legacySection} is an override rule, not a payment type (§30.2 line 2933)`);
  }
  if (row.withdrawnOn && onDate > row.withdrawnOn) {
    issues.push(
      `${row.legacySection} was withdrawn on ${row.withdrawnOn} — the engine refuses to apply it to ${onDate} (§30.2 line 2935)`,
    );
  }
  if (row.payerScope === 'individual_huf' && partyClass !== 'individual' && partyClass !== 'huf') {
    issues.push(
      `${row.legacySection} applies only to individuals and HUFs as payer (§30.2 line 2932) — party class is ${partyClass}`,
    );
  }
  if (row.payeeScope === 'non_resident' && partyClass !== 'non_resident') {
    notes.push(`${row.legacySection} is a non-resident provision; a resident payee routes to 140 (ex-26Q)`);
  }
  if (row.payeeScope === 'resident' && partyClass === 'non_resident') {
    issues.push(
      `Resident payment type ${row.legacySection} on a non-resident payee — re-route to 144 (ex-27Q) (§30.1 line 2903)`,
    );
  }
  if (input.grossRate) {
    notes.push('Gross-rate base ticked — the override is logged on the working paper (UI-601 line 2923)');
  }

  // ---- base rate -------------------------------------------------------
  let base = round2(Math.max(0, input.amount));
  let rate: number;
  if (row.rateBasis === 'slab') {
    if (typeof input.slabRate !== 'number') {
      issues.push(
        `${row.legacySection} has no flat rate — salary TDS comes from the payroll engine (§31), pass slabRate`,
      );
      rate = 0;
    } else {
      rate = input.slabRate;
      notes.push(`Effective salary rate ${rate}% from the payroll run (App. J.2 line 4941)`);
    }
  } else if (row.rate === null) {
    if (typeof input.treatyRate === 'number') {
      rate = input.treatyRate;
      notes.push(`Rate taken from the DTAA lower-rate proof (§30.2 line 2928)`);
    } else {
      issues.push(
        `${row.legacySection} has no seeded rate ("${row.unconfirmed ?? 'per applicable rule'}") — the export is blocked for this type until App. N #1/#22 resolves`,
      );
      rate = 0;
    }
  } else if (row.rateOther !== null && !isIndividualClass(partyClass)) {
    rate = row.rateOther;
  } else {
    rate = row.rate;
  }
  const rateBeforeEscalation = rate;

  // ---- 194Q crossing ---------------------------------------------------
  if (row.key === '194Q') {
    const prior = Math.max(0, input.runningAggregate ?? 0);
    const crossing = requires194Q({ priorAggregate: prior, amount: base });
    if (crossing.taxableBase !== null) base = crossing.taxableBase;
    notes.push(crossing.note);
  }

  // ---- u/s 197 certificate --------------------------------------------
  if (input.certificate) {
    const cert = input.certificate;
    if (cert.validTo < onDate) {
      notes.push(
        `197 certificate ${cert.number} expired on ${cert.validTo}; the certificate rate stopped applying that day (§30.2 line 2934)`,
      );
    } else {
      const before = rate;
      rate = Math.min(rate, cert.rate);
      notes.push(
        `197 certificate ${cert.number} (valid to ${cert.validTo}) reduces ${before}% → ${rate}%; the shortfall is a deposit-on-own-account line (§30.5)`,
      );
      if (!cert.number.trim()) {
        issues.push('A 197 lower-deduction rate requires the certificate number (App. J.2 line 4963)');
      }
    }
  }

  // ---- u/s 206AA ------------------------------------------------------
  const panMissing =
    !input.panAvailable || panCountsAsMissing(input.panStatus ?? 'valid');
  let escalated = false;
  let escalationReason: string | null = null;
  if (panMissing && row.key !== '195' && row.rateBasis !== 'rule') {
    const ceiling = row.panUpliftCeiling;
    const escalatedRate =
      ceiling !== null ? Math.max(rate, ceiling) : Math.max(rate, HIGHER_PAN_RATE);
    if (escalatedRate !== rate) {
      escalated = true;
      escalationReason =
        ceiling !== null
          ? `20% — PAN not on file, capped at ${ceiling}% for ${row.legacySection} (§30.2 line 2933)`
          : `20% — PAN not on file (u/s 206AA, §30.2 line 2933)`;
      notes.push(escalationReason);
      rate = escalatedRate;
    }
  }
  if (row.payeePanMandatory && panMissing) {
    issues.push(`${row.legacySection} requires the deductee PAN (App. J.2 line 4948/4949 — payee_pan_mandatory)`);
  }

  // ---- threshold tests ------------------------------------------------
  const runningAggregate = Math.max(0, input.runningAggregate ?? 0);
  const tests: TdsThresholdTest[] = [];
  const residentIndividual = isIndividualClass(partyClass);
  // 194A-style rows carry a second limit for payers other than individuals/HUFs
  // (App. J.2 line 4943); when it applies the single limit is not tested twice.
  const otherLimitApplies = row.thresholdOther !== null && !residentIndividual;
  const seniorLimit = input.seniorCitizen ? row.thresholdSenior : null;
  const singleEffective = seniorLimit ?? row.thresholdSingle;
  if (singleEffective !== null && !otherLimitApplies) {
    tests.push({
      kind: seniorLimit !== null ? 'senior' : 'single',
      limit: singleEffective,
      used: round2(base),
      label:
        seniorLimit !== null
          ? `₹${singleEffective.toLocaleString('en-IN')} senior-citizen bank-deposit limit (§30.2 line 2928)`
          : `₹${singleEffective.toLocaleString('en-IN')} single-bill limit`,
      crossed: round2(base) >= singleEffective,
    });
  }
  if (otherLimitApplies) {
    tests.push({
      kind: 'aggregate',
      limit: row.thresholdOther as number,
      used: round2(runningAggregate + base),
      label: `₹${(row.thresholdOther as number).toLocaleString('en-IN')} limit for payers other than individuals/HUFs (App. J.2 line 4943)`,
      crossed: round2(runningAggregate + base) > (row.thresholdOther as number),
    });
  }
  if (row.aggregate === 'month' && row.thresholdSingle !== null) {
    const used = round2((input.monthAggregate ?? 0) + base);
    tests.push({
      kind: 'month',
      limit: row.thresholdSingle,
      used,
      label: `₹${row.thresholdSingle.toLocaleString('en-IN')} monthly aggregate (App. J.2 line 4947)`,
      crossed: used > row.thresholdSingle,
    });
  }
  if (row.thresholdAggregate !== null && row.aggregate !== 'annual_income') {
    tests.push({
      kind: 'aggregate',
      limit: row.thresholdAggregate,
      used: round2(runningAggregate + base),
      label: `₹${row.thresholdAggregate.toLocaleString('en-IN')} FY aggregate (${row.legacySection})`,
      crossed: round2(runningAggregate + base) > row.thresholdAggregate,
    });
  }

  // App. J.2 line 4944's "single bill above ₹30,000 or FY aggregate above
  // ₹1,00,000" is an OR; every other row tests the limit it declares.
  const applicable =
    row.rateBasis === 'slab' ? base > 0 : tests.length === 0 ? base > 0 : tests.some((test) => test.crossed);

  const amount = applicable ? round2((base * rate) / 100) : 0;

  if (row.challanCumStatement) {
    notes.push(
      `Challan-cum-statement: deposit and statement are one Form ${actVersion === '2025' ? '141' : forms.legacy} filed within 30 days of the month-end (§30.1 line 2905)`,
    );
  }
  if (row.paymentCode === null && actVersion === '2025') {
    notes.push(
      's.393 payment code is UNCONFIRMED (App. N #1) — the legacy section is printed until the schedule publishes',
    );
  }

  const dueDate = statementDueDate({ form: forms.form, quarter, fyStartYear: fyStart, actVersion });

  return {
    sectionKey: row.key,
    legacySection: row.legacySection,
    actSection: row.act2025,
    actVersion,
    paymentCode: row.paymentCode,
    subject: row.subject,
    form: forms.form,
    formLegacy: forms.legacy,
    quarter,
    quarterLabel: QUARTER_LABEL[quarter],
    periodLabel: `${tag.label} ${tag.value}`,
    dueDate,
    depositDue: depositDueDate(onDate),
    challanHead: row.challanHead,
    challanSubHead: row.challanSubHead,
    challanString: `${row.challanHead}/${row.challanSubHead}`,
    certificateForm: row.certificate,
    certificateLegacy: row.certificateLegacy,
    base: round2(base),
    rate,
    rateBeforeEscalation,
    amount,
    applicable,
    escalated,
    escalationReason,
    tests,
    aggregateUsed: row.thresholdAggregate !== null ? round2(runningAggregate + base) : null,
    aggregateLimit: row.thresholdAggregate,
    issues,
    notes,
    natureOfPayment: natureTag(row, actVersion, forms.form),
    sourceRef: row.sourceRef,
    confidence: row.confidence,
    unconfirmed: row.unconfirmed,
    requires15CA: row.flags.includes('form_15ca=true'),
  };
}

/** Human-readable nature-of-payment tag stored in TdsDeduction.natureOfPayment. */
export function natureTag(row: TdsSection, actVersion: ActVersion, form: string): string {
  const section =
    actVersion === '2025'
      ? `${row.legacySection}→${row.act2025}${row.paymentCode ? ` code ${row.paymentCode}` : ''}`
      : row.legacySection;
  return `${row.subject} · ${section} · ${form}`;
}

/* ------------------------------------------------------------------ *
 * Aggregate / turnover trigger tests — §30.2 lines 2931-2936
 * ------------------------------------------------------------------ */

export interface AggregateTrigger {
  applies: boolean;
  /** True on the bill that crosses the line — earlier bills stay as filed. */
  crossing: boolean;
  threshold: number;
  priorAggregate: number;
  runningTotal: number;
  /** The portion of THIS bill the deduction is computed on. */
  taxableBase: number | null;
  note: string;
}

/**
 * 194Q — 0.5% "once FY purchases from a supplier exceed ₹50,00,000"
 * (App. J.2 line 4959, §30.2 line 2931). The deduction starts on the bill that
 * crosses the line and is limited to the portion above it; the earlier bills stay
 * as they were filed.
 */
export function requires194Q(input: {
  priorAggregate: number;
  amount: number;
  threshold?: number;
}): AggregateTrigger {
  const threshold = input.threshold ?? THRESHOLD_194Q;
  const prior = round2(Math.max(0, input.priorAggregate));
  const amount = round2(Math.max(0, input.amount));
  const runningTotal = round2(prior + amount);
  const applies = runningTotal > threshold;
  const crossing = applies && prior <= threshold;
  const taxableBase = applies
    ? crossing
      ? round2(runningTotal - threshold)
      : amount
    : null;
  return {
    applies,
    crossing,
    threshold,
    priorAggregate: prior,
    runningTotal,
    taxableBase,
    note: applies
      ? crossing
        ? `194Q triggers on this bill: ₹${runningTotal.toLocaleString('en-IN')} of ₹${threshold.toLocaleString('en-IN')} used this FY — deduction on the ₹${(runningTotal - threshold).toLocaleString('en-IN')} above the line (§30.2 line 2931)`
        : `194Q already active for this party: ₹${prior.toLocaleString('en-IN')} of ₹${threshold.toLocaleString('en-IN')} crossed earlier this FY`
      : `194Q not yet: ₹${runningTotal.toLocaleString('en-IN')} of ₹${threshold.toLocaleString('en-IN')} used this FY (§30.2 line 2931)`,
  };
}

export interface TcsTrigger {
  applies: boolean;
  code: CollectionCode | null;
  rate: number;
  reason: string;
  sellerTurnoverThreshold: number | null;
  valueThreshold: number | null;
  notes: string[];
  sourceRef: string;
  /** For a party-aggregate code, the portion of this invoice the tax is computed on. */
  collectOn?: number | null;
}

/**
 * The seller-turnover test (§30.2 line 2936: "TCS is driven by an item category →
 * collection code map on the stock item, a seller-turnover test, and the FY
 * aggregate"). Only 206C(1H)'s ₹1 crore prior-year floor is tabulated in the doc
 * (§30.2 line 2935), so every other code carries `sellerTurnoverThreshold: null`,
 * which the engine reads as "no turnover floor stated" rather than inventing one.
 */
export function requires206C(input: {
  typeKey: string;
  amount: number;
  onDate: ISODate;
  sellerTurnoverPriorFY?: number | null;
  fyAggregate?: number;
  purpose?: 'education' | 'medical' | 'other' | 'tour' | 'forex';
}): TcsTrigger {
  const type = TCS_TYPES.find((row) => row.key === input.typeKey || row.code === input.typeKey);
  const amount = round2(Math.max(0, input.amount));
  if (!type) {
    return {
      applies: false,
      code: null,
      rate: 0,
      reason: `Unknown TCS type "${input.typeKey}"`,
      sellerTurnoverThreshold: null,
      valueThreshold: null,
      notes: [],
      sourceRef: 'App. J.3 lines 4969-4979',
    };
  }
  const notes: string[] = [];
  if (type.withdrawnOn && input.onDate > type.withdrawnOn) {
    return {
      applies: false,
      code: type.code,
      rate: 0,
      reason: `${type.legacyCite ?? type.event} withdrawn with effect from ${type.withdrawnOn} — the UI refuses it on a later invoice (§30.2 line 2935)`,
      sellerTurnoverThreshold: type.sellerTurnoverThreshold,
      valueThreshold: type.valueThreshold,
      notes,
      sourceRef: type.sourceRef,
    };
  }
  if (type.sellerTurnoverThreshold !== null) {
    const turnover = input.sellerTurnoverPriorFY;
    if (typeof turnover !== 'number') {
      notes.push(
        `Prior-year gross turnover is required for ${type.code ?? type.key} (test ₹${type.sellerTurnoverThreshold.toLocaleString('en-IN')}, §30.2 line 2935) — no turnover cached, so collection is held off`,
      );
      return {
        applies: false,
        code: type.code,
        rate: 0,
        reason: 'Seller-turnover test unresolvable',
        sellerTurnoverThreshold: type.sellerTurnoverThreshold,
        valueThreshold: type.valueThreshold,
        notes,
        sourceRef: type.sourceRef,
      };
    }
    if (turnover <= type.sellerTurnoverThreshold) {
      return {
        applies: false,
        code: type.code,
        rate: 0,
        reason: `Seller turnover ₹${turnover.toLocaleString('en-IN')} does not cross the ₹${type.sellerTurnoverThreshold.toLocaleString('en-IN')} prior-year test (§30.2 line 2935)`,
        sellerTurnoverThreshold: type.sellerTurnoverThreshold,
        valueThreshold: type.valueThreshold,
        notes,
        sourceRef: type.sourceRef,
      };
    }
  }
  let collectOn: number | null = null;
  if (type.aggregate === 'fy_party') {
    if (typeof input.fyAggregate !== 'number') {
      notes.push(
        `Code ${type.code ?? type.key} is a per-buyer FY test (§30.2 line 2931) — no aggregate cache was passed, so the crossing cannot be resolved [UNCONFIRMED App. N #23]`,
      );
    } else {
      const running = round2(input.fyAggregate + amount);
      if (running <= GOODS_1H_PARTY_TEST) {
        return {
          applies: false,
          code: type.code,
          rate: 0,
          reason: `FY purchases from this buyer total ₹${running.toLocaleString('en-IN')} — below the ₹${GOODS_1H_PARTY_TEST.toLocaleString('en-IN')} party test (§30.2 line 2931)`,
          sellerTurnoverThreshold: type.sellerTurnoverThreshold,
          valueThreshold: type.valueThreshold,
          notes,
          sourceRef: type.sourceRef,
        };
      }
      collectOn = round2(input.fyAggregate < GOODS_1H_PARTY_TEST ? running - GOODS_1H_PARTY_TEST : amount);
      notes.push(
        `Collection starts on the bill that crosses ₹${GOODS_1H_PARTY_TEST.toLocaleString('en-IN')}: ₹${collectOn.toLocaleString('en-IN')} of this invoice is above the line; earlier bills stay as filed (§30.2 line 2931)`,
      );
    }
  }
  let rate = type.rate ?? 0;
  if (type.withdrawnOn && type.priorRate !== null && input.onDate <= type.withdrawnOn) {
    rate = type.priorRate;
    notes.push(
      `${type.legacyCite}: the effective-dated rate ${type.priorRate}% applies on and before ${type.withdrawnOn}; the row shows 0% afterwards (§30.2 line 2935)`,
    );
  }
  if (type.code === 'O' && input.purpose === 'tour' && amount > TCS_VALUE_TEST) {
    notes.push('Overseas tour steps from 5% to 20% above ₹10 lakh (§30.2 line 2936)');
  }
  if (type.rateHigh !== null && type.rateHighAbove !== null && amount > type.rateHighAbove) {
    notes.push(`${type.code}: ${type.rate}% up to ₹${type.rateHighAbove.toLocaleString('en-IN')}, ${type.rateHigh}% above (§30.2 line 2936)`);
    rate = type.rateHigh;
  }
  if (type.valueThreshold !== null && amount <= type.valueThreshold) {
    return {
      applies: false,
      code: type.code,
      rate,
      reason: `₹${amount.toLocaleString('en-IN')} is at or below the ₹${type.valueThreshold.toLocaleString('en-IN')} value test for ${type.code ?? type.key} (§30.2 line 2936)`,
      sellerTurnoverThreshold: type.sellerTurnoverThreshold,
      valueThreshold: type.valueThreshold,
      notes,
      sourceRef: type.sourceRef,
    };
  }
  if (typeof input.fyAggregate === 'number' && type.aggregate === 'fy') {
    notes.push(`FY aggregate for this party is ₹${input.fyAggregate.toLocaleString('en-IN')}`);
  }
  return {
    applies: true,
    code: type.code,
    rate,
    reason: `${type.event} — ${type.legacyCite} at ${rate}% (§30.2 line 2936)`,
    sellerTurnoverThreshold: type.sellerTurnoverThreshold,
    valueThreshold: type.valueThreshold,
    notes,
    sourceRef: type.sourceRef,
    collectOn,
  };
}

/** TCS collected on a sale line, ready for the 27EQ / 143 register. */
export function computeTcs(input: {
  typeKey: string;
  amount: number;
  onDate: ISODate;
  buyerName: string;
  buyerPan?: string | null;
  buyerGstin?: string | null;
  sellerTurnoverPriorFY?: number | null;
  fyAggregate?: number;
}): {
  trigger: TcsTrigger;
  base: number;
  amount: number;
  quarter: QuarterId;
  form: string;
  formLegacy: string;
  actVersion: ActVersion;
  challanString: string;
  dueDate: ISODate;
  certificate: string;
  certificateLegacy: string;
} {
  const trigger = requires206C(input);
  const base = round2(Math.max(0, trigger.collectOn ?? input.amount));
  const actVersion = actVersionFor(input.onDate);
  const quarter = quarterOf(input.onDate);
  const fyStart = financialYearStartYear(input.onDate);
  const form = actVersion === '2025' ? '143' : '27EQ';
  const type = TCS_TYPES.find((row) => row.key === input.typeKey || row.code === input.typeKey);
  return {
    trigger,
    base,
    amount: trigger.applies ? round2((base * trigger.rate) / 100) : 0,
    quarter,
    form,
    formLegacy: '27EQ',
    actVersion,
    challanString: `0020/${type?.challanSubHead ?? '00242'}`,
    dueDate: statementDueDate({ form, quarter, fyStartYear: fyStart, actVersion }),
    certificate: '133',
    certificateLegacy: '27D',
  };
}

/** §30.3 line 2933 — non-collection consequence, shown as a blocking validation. */
export function tcsCollectionBlock(input: {
  typeKey: string;
  amount: number;
  onDate: ISODate;
  collected: number;
  buyerClass?: PartyClass;
}): { blocked: boolean; message: string } {
  const trigger = requires206C(input);
  if (!trigger.applies) return { blocked: false, message: '' };
  const required = round2((Math.max(0, input.amount) * trigger.rate) / 100);
  if (input.collected + 0.5 >= required) return { blocked: false, message: '' };
  if (input.buyerClass === 'non_resident') {
    return {
      blocked: false,
      message: 'Non-resident without a PE is outside 206CC uplift (§30.2 line 2933) — collect at the scheduled rate',
    };
  }
  const escalated = tcsNonCollectionRate(trigger.rate);
  return {
    blocked: true,
    message: `TCS of ₹${required.toFixed(2)} not collected. Non-collection escalates to ${escalated.rate}% under 206CC — a blocking validation at the voucher, not a silent gross-up (§30.2 line 2933)`,
  };
}

/* ------------------------------------------------------------------ *
 * The challan register — §30.3 lines 2939-2952
 * ------------------------------------------------------------------ */

/** Month-or-part (§30.3 line 2940: 2 June → 8 July attracts two months). */
export function interestMonths(from: ISODate, to: ISODate): number {
  if (!from || !to || to <= from) return 0;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  let completed = (ty - fy) * 12 + (tm - fm);
  if (Number(to.split('-')[2]) < fd) completed -= 1;
  completed = Math.max(0, completed);
  const monthIndex = fm - 1 + completed;
  const anniversaryYear = fy + Math.floor(monthIndex / 12);
  const normalised = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(anniversaryYear, normalised + 1, 0).getDate();
  const anniversary = `${anniversaryYear}-${pad2(normalised + 1)}-${pad2(Math.min(fd, lastDay))}`;
  return completed + (anniversary < to ? 1 : 0);
}

/** 1.5% per month for failure to deposit (§30.3 line 2940). */
export function depositInterest(amount: number, from: ISODate, to: ISODate): number {
  return round2((amount * INTEREST_NON_DEPOSIT_PERCENT * interestMonths(from, to)) / 100);
}

/** 1% per month for failure to deduct (§30.3 line 2940). */
export function nonDeductionInterest(amount: number, from: ISODate, to: ISODate): number {
  return round2((amount * INTEREST_NON_DEDUCTION_PERCENT * interestMonths(from, to)) / 100);
}

/** s.427 (ex-234E) late fee at ₹200/day capped at the statement's tax. */
export function lateFee(daysLate: number, statementTax: number): number {
  if (daysLate <= 0) return 0;
  return round2(Math.min(daysLate * LATE_FEE_PER_DAY, Math.max(0, statementTax)));
}

export interface ChallanValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

/** App. J.4 line 4983-4988 / §30.3 lines 2943-2946 — the register's field rules. */
export function validateChallan(challan: Partial<TdsChallan>): ChallanValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const bsr = (challan.bsr ?? '').trim();
  const cin = (challan.cin ?? '').trim();
  if (!bsr) {
    errors.push('BSR code is required — a statement row without a challan cannot be matched (§30.3 line 2943)');
  } else if (!/^[0-9]+$/.test(bsr)) {
    errors.push('BSR code must be digits taken from the bank branch master');
  } else if (bsr.length !== 7) {
    warnings.push(`BSR is 7 digits per App. J.4 line 4983; this one has ${bsr.length} — TRACES will reject the statement`);
  }
  if (!cin) errors.push('Challan serial (CIN) is required');
  else if (!/^[0-9]+$/.test(cin)) errors.push('CIN must be digits');
  else if (cin.length < 7) warnings.push(`CIN is shorter than the 7-digit serial in §30.3 line 2944 (${cin.length} characters)`);
  if (bsr && cin && /^\d+$/.test(cin) && !cin.startsWith(bsr)) {
    warnings.push('CIN does not start with the BSR code — the (BSR, date, serial) triple is the TRACES join key (§30.3 line 2944)');
  }
  if (!(challan.amount && challan.amount > 0)) errors.push('Deposit amount must be greater than zero');
  if (!challan.depositDate) errors.push('Deposit date is required');
  if (!challan.head) errors.push('Major/minor head is required (§30.3 line 2945)');
  if (!challan.quarter) errors.push('Quarter is required');
  if (challan.depositDate && !['Q1', 'Q2', 'Q3', 'Q4'].includes(challan.quarter ?? '')) {
    errors.push(`Quarter "${challan.quarter ?? ''}" is not Q1-Q4`);
  }
  return { ok: errors.length === 0, errors, warnings };
}

/** §30.3 line 2946 — a challan whose Tax-Year tag disagrees with its date is refused. */
export function challanTagIssue(challan: Pick<TdsChallan, 'depositDate'>, taggedAs?: string): string | null {
  if (!challan.depositDate) return 'No deposit date to test the Tax Year tag against (§30.3 line 2946)';
  const expected = periodTag(challan.depositDate);
  if (!taggedAs) return null;
  return taggedAs.trim().toLowerCase() === expected.label.toLowerCase()
    ? null
    : `Challan is tagged ${taggedAs} but ${challan.depositDate} falls in ${expected.label} ${expected.value} — an AY-tagged deposit after 1 Apr 2026 posts against the wrong year and generates a phantom short-payment demand (§30.1 line 2913)`;
}

/** Which deduction period a challan belongs to, derived from its quarter + date. */
export function challanPeriod(challan: Pick<TdsChallan, 'quarter' | 'depositDate'>): {
  quarter: QuarterId;
  fyStartYear: number;
  window: { from: ISODate; to: ISODate };
  actVersion: ActVersion;
  periodLabel: string;
} | null {
  const quarter = challan.quarter as QuarterId;
  const months = QUARTER_MONTHS[quarter];
  if (!months) return null;
  const [depositYear, depositMonth] = challan.depositDate.split('-').map(Number);
  // A deposit can land weeks after its window closes — the 31 Jan date for a Q3
  // deduction, the 30 April date for March (§30.3 line 2940) — so the challan is
  // anchored to the most recent calendar year whose middle quarter-month has
  // already started. Q4 then maps Jan-Mar 2026 onto FY 2025-26 instead of
  // sliding a year back and stranding the deposit in the wrong statement.
  const midMonth = months[Math.floor((months.length - 1) / 2)];
  const anchorYear = midMonth > depositMonth + 2 ? depositYear - 1 : depositYear;
  const fyStartYear = months[0] >= 4 ? anchorYear : anchorYear - 1;
  const window = quarterWindow(quarter, fyStartYear);
  const tag = periodTag(window.to);
  return {
    quarter,
    fyStartYear,
    window,
    actVersion: actVersionFor(window.to),
    periodLabel: `${tag.label} ${tag.value}`,
  };
}

/** '194C - Contracts' → '194C'; a head that is not a section stays as typed. */
export function challanSectionOf(head: string): string {
  const match = head.trim().match(/^([0-9A-Za-z()/-]+)\s*[-–:]/);
  return (match ? match[1] : head).trim();
}

export function challanSubHeadOf(head: string): string {
  const match = head.trim().match(/(0020[12]|0024[12]|0020|281|0005)/);
  // App. J.4 line 4987: head 0005 is "0005 plus the transaction-type digit" — the
  // digit is a payment-type choice, so the register stores the 4-digit major head
  // until the challan-cum-statement row picks it (UI-601 line 2924).
  if (match) return match[1].length === 5 ? match[1] : match[1] === '0005' ? '0005' : '00202';
  return /salary/i.test(head) ? '00201' : /tcs/i.test(head) ? '00242' : '00202';
}

export function challanMajorHeadOf(head: string): string {
  if (/^0005|property/i.test(head)) return '0005';
  if (/^281/.test(head.trim())) return '281';
  return '0020';
}

export interface DeductionLike {
  id: string;
  voucherId?: string;
  voucherNumber?: string;
  section: string;
  quarter: string;
  date: ISODate;
  amount: number;
  base?: number;
  rate?: number;
  deducteeName?: string;
  deducteePan?: string | null;
  natureOfPayment?: string;
  source: 'recorded' | 'implied';
}

export interface ChallanBalanceRow {
  key: string;
  section: string;
  head: string;
  majorHead: string;
  subHead: string;
  quarter: QuarterId;
  fyStartYear: number;
  periodLabel: string;
  dueDate: ISODate;
  deducted: number;
  deposited: number;
  attributable: number;
  shortfall: number;
  excess: number;
  challans: number;
  orphanChallans: number;
  interestMonths: number;
  depositInterest: number;
  nonDeductionInterest: number;
  lateFeeAmount: number;
  daysLate: number;
  state: PaymentState;
  lines: {
    id: string;
    voucherNumber?: string;
    deducteeName?: string;
    date: ISODate;
    amount: number;
    deposited: number;
    unpaid: number;
    paidOn: ISODate | null;
    months: number;
    interest: number;
  }[];
}

/**
 * §30.3: the deposit is apportioned to deductee rows oldest-first (FIFO default,
 * "the allocation is what 'TDS as % of challan' means in the file"), the balance
 * per head is deducted against attributable, and interest is recomputed on every
 * view rather than stored (SPEC-156 line 2952).
 */
export function challanBalance(input: {
  deductions: DeductionLike[];
  challans: TdsChallan[];
  quarter: QuarterId;
  fyStartYear: number;
  today: ISODate;
  verifiedChallanIds?: string[];
}): {
  rows: ChallanBalanceRow[];
  allocations: { challanId: string; allocated: number; orphan: number; deductedIds: string[] }[];
  totals: { deducted: number; deposited: number; attributable: number; shortfall: number; excess: number; interest: number; lateFee: number };
} {
  const { quarter, fyStartYear, today } = input;
  const window = quarterWindow(quarter, fyStartYear);
  const verified = new Set(input.verifiedChallanIds ?? []);
  const deductions = input.deductions
    .filter((row) => row.quarter === quarter && row.date >= window.from && row.date <= window.to)
    .slice()
    .sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date < b.date ? -1 : 1));

  const challansFor = input.challans
    .map((challan) => ({ challan, period: challanPeriod(challan) }))
    .filter((entry) => entry.period && entry.period.quarter === quarter && entry.period.fyStartYear === fyStartYear)
    .sort((a, b) =>
      a.challan.depositDate === b.challan.depositDate
        ? a.challan.cin.localeCompare(b.challan.cin)
        : a.challan.depositDate < b.challan.depositDate
          ? -1
          : 1,
    );

  const grouped = new Map<string, DeductionLike[]>();
  for (const row of deductions) {
    const bucket = grouped.get(row.section) ?? [];
    bucket.push(row);
    grouped.set(row.section, bucket);
  }

  const allocations = new Map<string, { amount: number; paidOn: ISODate }>();
  const challanAlloc = new Map<string, { allocated: number; ids: string[] }>();
  for (const entry of challansFor) {
    const section = challanSectionOf(entry.challan.head);
    const rows = grouped.get(section) ?? [];
    let remaining = round2(entry.challan.amount);
    let allocatedTotal = 0;
    const ids: string[] = [];
    for (const row of rows) {
      if (remaining <= 0) break;
      const already = allocations.get(row.id)?.amount ?? 0;
      const unpaid = round2(row.amount - already);
      if (unpaid <= 0) continue;
      const take = round2(Math.min(unpaid, remaining));
      allocations.set(row.id, { amount: round2(already + take), paidOn: entry.challan.depositDate });
      remaining = round2(remaining - take);
      allocatedTotal = round2(allocatedTotal + take);
      ids.push(row.id);
    }
    challanAlloc.set(entry.challan.id, { allocated: allocatedTotal, ids });
  }

  const sections = Array.from(
    new Set([...grouped.keys(), ...challansFor.map((entry) => challanSectionOf(entry.challan.head))]),
  ).sort();

  const rows: ChallanBalanceRow[] = sections.map((section) => {
    const lines = grouped.get(section) ?? [];
    const sectionChallans = challansFor.filter((entry) => challanSectionOf(entry.challan.head) === section);
    const deducted = round2(lines.reduce((sum, row) => sum + row.amount, 0));
    const challanTotal = round2(sectionChallans.reduce((sum, entry) => sum + entry.challan.amount, 0));
    const lineRows = lines.map((row) => {
      const allocation = allocations.get(row.id);
      const deposited = round2(allocation?.amount ?? 0);
      const unpaid = round2(Math.max(0, row.amount - deposited));
      const paidOn = allocation?.paidOn ?? null;
      const measuredTo = unpaid > 0 ? today : paidOn ?? today;
      const months = interestMonths(row.date, measuredTo);
      return {
        id: row.id,
        voucherNumber: row.voucherNumber,
        deducteeName: row.deducteeName,
        date: row.date,
        amount: round2(row.amount),
        deposited,
        unpaid,
        paidOn,
        months,
        interest: depositInterest(row.amount, row.date, measuredTo),
      };
    });
    const attributable = round2(lineRows.reduce((sum, line) => sum + line.deposited, 0));
    const shortfall = round2(Math.max(0, deducted - attributable));
    const excess = round2(Math.max(0, challanTotal - deducted));
    const dueDate = statementDueDate({
      form: '140',
      quarter,
      fyStartYear,
      actVersion: actVersionFor(window.to),
    });
    const daysLate = Math.max(0, daysBetween(dueDate, today));
    const maxMonths = lineRows.reduce((max, line) => Math.max(max, line.months), 0);
    const unrecorded = lines.filter((row) => row.source === 'implied');
    const orphan = challansFor.filter((entry) => (challanAlloc.get(entry.challan.id)?.allocated ?? 0) === 0).length;
    let state: PaymentState;
    if (sectionChallans.length === 0) state = deducted > 0 ? 'expected' : 'unmatched';
    else if (shortfall > 0) state = 'short';
    else if (excess > 0) state = 'excess';
    else if (verified.size > 0 && sectionChallans.some((entry) => !verified.has(entry.challan.id))) state = 'challan_uploaded';
    else state = 'verified';
    return {
      key: `${section}|${quarter}|${fyStartYear}`,
      section,
      head: sectionChallans[0]?.challan.head ?? section,
      majorHead: sectionChallans[0] ? challanMajorHeadOf(sectionChallans[0].challan.head) : '0020',
      subHead: sectionChallans[0] ? challanSubHeadOf(sectionChallans[0].challan.head) : '00202',
      quarter,
      fyStartYear,
      periodLabel: `${periodTag(window.to).label} ${periodTag(window.to).value}`,
      dueDate,
      deducted,
      deposited: challanTotal,
      attributable,
      shortfall,
      excess,
      challans: sectionChallans.length,
      orphanChallans: orphan,
      interestMonths: maxMonths,
      depositInterest: round2(lineRows.reduce((sum, line) => sum + line.interest, 0)),
      nonDeductionInterest: round2(
        unrecorded.reduce((sum, row) => sum + nonDeductionInterest(row.amount, row.date, today), 0),
      ),
      lateFeeAmount: lateFee(daysLate, deducted),
      daysLate,
      state,
      lines: lineRows,
    };
  });

  const totals = rows.reduce(
    (acc, row) => ({
      deducted: round2(acc.deducted + row.deducted),
      deposited: round2(acc.deposited + row.deposited),
      attributable: round2(acc.attributable + row.attributable),
      shortfall: round2(acc.shortfall + row.shortfall),
      excess: round2(acc.excess + row.excess),
      interest: round2(acc.interest + row.depositInterest + row.nonDeductionInterest),
      lateFee: round2(acc.lateFee + row.lateFeeAmount),
    }),
    { deducted: 0, deposited: 0, attributable: 0, shortfall: 0, excess: 0, interest: 0, lateFee: 0 },
  );

  return {
    rows,
    totals,
    allocations: challansFor.map((entry) => ({
      challanId: entry.challan.id,
      allocated: challanAlloc.get(entry.challan.id)?.allocated ?? 0,
      orphan: round2(entry.challan.amount - (challanAlloc.get(entry.challan.id)?.allocated ?? 0)),
      deductedIds: challanAlloc.get(entry.challan.id)?.ids ?? [],
    })),
  };
}

/* ------------------------------------------------------------------ *
 * What the books imply — UI-601 lines 2919-2924
 * ------------------------------------------------------------------ */

export interface VoucherAccountish {
  ledgerName: string;
  taxable: number;
  hsn?: string;
  stockItemId?: string;
}

const NATURE_RULES: { pattern: RegExp; key: string; reason: string }[] = [
  { pattern: /jda|development right|land pooling|joint development/i, key: '194-IC', reason: 'ledger names a JDA / development-right settlement (App. J.2 line 4950)' },
  { pattern: /vda|crypto|virtual digital|token/i, key: '194-ID', reason: 'ledger names a VDA settlement (App. J.2 line 4951)' },
  { pattern: /plot|immovable|property purchase|land purchase|flat purchase/i, key: '194-IA', reason: 'asset purchase above the ₹5 lakh property test (App. J.2 line 4949)' },
  { pattern: /contract|work order|erection|fabrication|installation|civil|repairs|maintenance|freight|transport/i, key: '194C', reason: 'work-contract ledger (App. J.2 line 4944)' },
  { pattern: /commission|brokerage|dealer incentive/i, key: '194H', reason: 'commission or brokerage (App. J.2 line 4945)' },
  { pattern: /professional|consultant|consultancy|doctor|advocate|legal|audit|ca fee|architect|technical|design|copy edit/i, key: '194J', reason: 'professional or technical services (App. J.2 line 4952)' },
  { pattern: /rent|lease|hire/i, key: '__rent', reason: 'rent ledger — plant against property decides 194I vs 194-I (App. J.2 lines 4946-4947)' },
  { pattern: /interest/i, key: '__interest', reason: 'interest paid (App. J.2 lines 4942-4943, §30.2 line 2928)' },
  { pattern: /dividend/i, key: '194', reason: 'dividend at 10% over ₹10,000 (§30.2 line 2928)' },
  { pattern: /insurance|claim payout/i, key: '194D', reason: 'insurance premium (App. J.2 line 4953)' },
  { pattern: /mutual fund/i, key: '194DA', reason: 'mutual fund payout (App. J.2 line 4953)' },
  { pattern: /\bnps\b|pension fund|annuity/i, key: '194E', reason: 'NPS payout (App. J.2 line 4953)' },
  { pattern: /lottery|prize|gaming|races|puzzle/i, key: '194B', reason: 'lottery, prizes, races, gaming (App. J.2 line 4954)' },
  { pattern: /compensation|acquisition|rehabilitation/i, key: '194LA', reason: 'compensation on acquisition (App. J.2 line 4955)' },
  { pattern: /\bcsr\b|donation/i, key: '194M', reason: 'CSR / specified payment (App. J.2 line 4957)' },
  { pattern: /marketplace|ecommerce|e-commerce|settlement fee|platform fee/i, key: '194O', reason: 'e-commerce participation (App. J.2 line 4958)' },
  { pattern: /perquisite|gift|free sample|customer incentive/i, key: '194R', reason: 'benefits and perquisites on cost (App. J.2 line 4960)' },
  { pattern: /security interest|debenture|bond interest/i, key: '193', reason: 'interest on securities (App. J.2 line 4942)' },
];

const PLANT_WORDS = /plant|machinery|machine|equipment|furniture|fixture|vehicle|crane|generator/i;
const BANK_WORDS = /bank|deposit|fixed deposit|rd|savings/i;

export interface SectionSuggestion {
  section: TdsSection;
  reason: string;
}

/** UI-601 line 2920 — the old section number is a synonym the clerk can find. */
export function suggestSectionsForVoucher(voucher: Voucher, partyClass: PartyClass): SectionSuggestion[] {
  if (partyClass === 'non_resident') {
    const row = sectionByKey('195');
    if (row) return [{ section: row, reason: 'non-resident payee — 144 (ex-27Q) with the DTAA proof attached (§30.6 line 2989)' }];
  }
  const out: SectionSuggestion[] = [];
  const seen = new Set<string>();
  const push = (key: string, reason: string) => {
    const row = sectionByKey(key);
    if (row && !seen.has(row.key)) {
      seen.add(row.key);
      out.push({ section: row, reason });
    }
  };
  const haystack = [voucher.partyName, voucher.narration ?? '', ...voucher.lines.map((line) => line.ledgerName)].join(' ');
  for (const rule of NATURE_RULES) {
    if (!rule.pattern.test(haystack)) continue;
    if (rule.key === '__rent') {
      const plant = PLANT_WORDS.test(haystack);
      push(plant ? '194I' : '194-I', plant ? 'rent for plant/machinery (App. J.2 line 4946)' : 'rent for land/building (App. J.2 line 4947)');
      continue;
    }
    if (rule.key === '__interest') {
      push(BANK_WORDS.test(haystack) ? '194A' : '194', BANK_WORDS.test(haystack) ? 'bank interest — ₹50,000 / ₹1 lakh senior (§30.2 line 2928)' : 'interest other than securities (App. J.2 line 4943)');
      continue;
    }
    push(rule.key, rule.reason);
  }
  const goodsLike = voucher.type === 'purchase' || voucher.lines.some((line) => !!line.stockItemId || !!line.quantity);
  if (goodsLike) push('194Q', 'purchase of goods above the ₹50 lakh FY aggregate (App. J.2 line 4959)');
  if (voucher.lines.some((line) => line.taxable > 0) && partyClass === 'government') {
    // §30.7 line 2992 — a government payer also withholds 1% under s.51 CGST; the
    // income-tax panel stays on the same voucher with a separate payable ledger.
    push('194C', 'government party — s.51 CGST TDS runs alongside s.393 on the same voucher (§30.7 line 2992)');
  }
  return out;
}

/** Per-party FY aggregate cache (§30.2 line 2931) over the taxable value. */
export function fyAggregateFor(input: {
  dataset: ErpDataset;
  partyName: string;
  section?: string;
  beforeDate: ISODate;
  mode?: 'base' | 'purchase';
}): number {
  const fyStart = financialYearStartYear(input.beforeDate);
  const from = `${fyStart}-04-01`;
  const to = `${fyStart + 1}-03-31`;
  let total = 0;
  for (const voucher of activeVouchers(input.dataset)) {
    if (voucher.date < from || voucher.date > to) continue;
    if (voucher.date >= input.beforeDate) continue;
    if (voucher.partyName !== input.partyName) continue;
    const sign = voucher.type === 'credit_note' || voucher.type === 'debit_note' ? -1 : 1;
    if (input.mode === 'purchase') {
      if (voucher.type !== 'purchase' && voucher.type !== 'debit_note') continue;
      total += sign * voucher.subtotal;
      continue;
    }
    if (!input.section) continue;
    for (const deduction of voucher.tds ?? []) {
      if (deduction.section !== input.section) continue;
      total += deduction.base ?? 0;
    }
    const matches = suggestSectionsForVoucher(voucher, partyClassFor(input.dataset, input.partyName)).some(
      (suggestion) => suggestion.section.legacySection === input.section,
    );
    if (matches) total += sign * voucher.subtotal;
  }
  return round2(Math.max(0, total));
}

export function partyAccountFor(dataset: ErpDataset, name: string): LedgerAccount | undefined {
  const needle = name.trim().toLowerCase();
  return dataset.accounts.find(
    (account) => account.name.toLowerCase() === needle || (account.alias ?? '').toLowerCase() === needle,
  );
}

export function partyClassFor(dataset: ErpDataset, name: string): PartyClass {
  return partyClassHint(name, partyAccountFor(dataset, name));
}

export function partyPanFor(dataset: ErpDataset, name: string): { pan: string | null; status: PanStatus; malformed: boolean } {
  const account = partyAccountFor(dataset, name);
  return panStatusFor({ gstin: account?.gstin });
}

export interface DeductionRow extends DeductionLike {
  voucherId: string;
  voucherNumber: string;
  voucherType: Voucher['type'];
  partyName: string;
  partyClass: PartyClass;
  record?: TdsDeduction;
  computation?: TdsComputation;
  reason: string;
  status: 'recorded' | 'missing' | 'not_triggered';
}

const POSTING_STATES = new Set([undefined, 'posted']);

export function postingVouchers(dataset: ErpDataset): Voucher[] {
  return activeVouchers(dataset).filter(
    (voucher) => isPostingVoucher(voucher.type) && POSTING_STATES.has(voucher.status),
  );
}

/** TDS lines already stamped on vouchers (Voucher.tds, schema 9). */
export function recordedDeductions(dataset: ErpDataset): DeductionRow[] {
  const rows: DeductionRow[] = [];
  for (const voucher of postingVouchers(dataset)) {
    for (const deduction of voucher.tds ?? []) {
      rows.push({
        id: deduction.id,
        voucherId: voucher.id,
        voucherNumber: voucher.number,
        voucherType: voucher.type,
        partyName: voucher.partyName,
        partyClass: partyClassFor(dataset, voucher.partyName),
        section: deduction.section,
        quarter: deduction.quarter,
        date: voucher.date,
        base: deduction.base,
        rate: deduction.rate,
        amount: deduction.amount,
        deducteeName: deduction.deducteeName,
        deducteePan: deduction.deducteePan,
        natureOfPayment: deduction.natureOfPayment,
        source: 'recorded',
        record: deduction,
        reason: 'Deduction recorded on the voucher',
        status: 'recorded',
      });
    }
  }
  return rows;
}

/**
 * Every TDS/TCS line the books imply. A voucher whose `tds` array already carries
 * the section is honoured; otherwise the engine proposes one from party class +
 * ledger nature + the running FY aggregate (UI-601 line 2919) and the row is
 * flagged `missing` so the CA sees the exposure before the statement is built.
 */
export function impliedDeductions(dataset: ErpDataset): DeductionRow[] {
  const rows: DeductionRow[] = [];
  for (const voucher of postingVouchers(dataset)) {
    if (voucher.type !== 'purchase' && voucher.type !== 'journal' && voucher.type !== 'expense_report' && voucher.type !== 'credit_note' && voucher.type !== 'receipt' && voucher.type !== 'payment') {
      continue;
    }
    if (voucher.type === 'purchase' || voucher.type === 'journal' || voucher.type === 'expense_report' || voucher.type === 'payment') {
      const partyClass = partyClassFor(dataset, voucher.partyName);
      const pan = partyPanFor(dataset, voucher.partyName);
      const recorded = new Set((voucher.tds ?? []).map((entry) => entry.section));
      const suggestions = suggestSectionsForVoucher(voucher, partyClass);
      for (const suggestion of suggestions) {
        const running =
          suggestion.section.aggregate === 'fy_party'
            ? fyAggregateFor({ dataset, partyName: voucher.partyName, beforeDate: voucher.date, mode: 'purchase' })
            : fyAggregateFor({ dataset, partyName: voucher.partyName, section: suggestion.section.legacySection, beforeDate: voucher.date });
        const computation = computeTds({
          sectionKey: suggestion.section.key,
          amount: voucher.subtotal,
          panAvailable: pan.status === 'valid' && !pan.malformed,
          panStatus: pan.status,
          deducteeClass: partyClass,
          onDate: voucher.date,
          runningAggregate: running,
          monthAggregate: monthAggregateFor(dataset, voucher, suggestion.section.legacySection),
        });
        const isRecorded = recorded.has(suggestion.section.legacySection);
        if (!isRecorded && computation.applicable && computation.amount > 0) {
          rows.push({
            id: `implied-${voucher.id}-${suggestion.section.key}`,
            voucherId: voucher.id,
            voucherNumber: voucher.number,
            voucherType: voucher.type,
            partyName: voucher.partyName,
            partyClass,
            section: suggestion.section.legacySection,
            quarter: computation.quarter,
            date: voucher.date,
            base: computation.base,
            rate: computation.rate,
            amount: computation.amount,
            deducteeName: voucher.partyName,
            deducteePan: pan.pan,
            natureOfPayment: computation.natureOfPayment,
            source: 'implied',
            computation,
            reason: suggestion.reason,
            status: 'missing',
          });
        }
      }
    }
  }
  return rows.sort((a, b) => (a.date === b.date ? a.voucherNumber.localeCompare(b.voucherNumber) : a.date < b.date ? -1 : 1));
}

function monthAggregateFor(dataset: ErpDataset, voucher: Voucher, section: string): number {
  const month = voucher.date.slice(0, 7);
  let total = 0;
  for (const entry of postingVouchers(dataset)) {
    if (entry.date.slice(0, 7) !== month || entry.partyName !== voucher.partyName) continue;
    if (entry.date >= voucher.date) continue;
    const partyClass = partyClassFor(dataset, entry.partyName);
    const hit = suggestSectionsForVoucher(entry, partyClass).some((suggestion) => suggestion.section.legacySection === section);
    if (hit) total += entry.subtotal;
  }
  return round2(total);
}

export function allDeductions(dataset: ErpDataset): DeductionRow[] {
  const recorded = recordedDeductions(dataset);
  const recordedKeys = new Set(recorded.map((row) => `${row.voucherId}|${row.section}`));
  const implied = impliedDeductions(dataset).filter((row) => !recordedKeys.has(`${row.voucherId}|${row.section}`));
  return [...recorded, ...implied].sort((a, b) => (a.date === b.date ? a.voucherNumber.localeCompare(b.voucherNumber) : a.date < b.date ? -1 : 1));
}

/** TCS the sales books imply, driven by the item → collection-code map. */
export interface CollectionRow {
  id: string;
  voucherId: string;
  voucherNumber: string;
  date: ISODate;
  quarter: QuarterId;
  buyerName: string;
  buyerPan: string | null;
  code: CollectionCode | null;
  event: string;
  rate: number;
  base: number;
  amount: number;
  form: string;
  formLegacy: string;
  challanString: string;
  note: string;
  source: 'recorded' | 'implied';
}

export function impliedCollections(dataset: ErpDataset): CollectionRow[] {
  const rows: CollectionRow[] = [];
  for (const voucher of postingVouchers(dataset)) {
    if (voucher.type !== 'sales' && voucher.type !== 'receipt') continue;
    for (const line of voucher.lines) {
      const item = dataset.stockItems.find((entry) => entry.id === line.stockItemId || entry.name === line.ledgerName);
      if (!item) continue;
      const type = tcsCodeForItem(item);
      if (!type) continue;
      const trigger = requires206C({
        typeKey: type.key,
        amount: line.taxable,
        onDate: voucher.date,
      });
      if (!trigger.applies) continue;
      const computed = computeTcs({
        typeKey: type.key,
        amount: line.taxable,
        onDate: voucher.date,
        buyerName: voucher.partyName,
      });
      rows.push({
        id: `tcs-${voucher.id}-${item.id}`,
        voucherId: voucher.id,
        voucherNumber: voucher.number,
        date: voucher.date,
        quarter: computed.quarter,
        buyerName: voucher.partyName,
        buyerPan: panFromGstin(voucher.partyGstin),
        code: type.code,
        event: type.event,
        rate: computed.trigger.rate,
        base: computed.base,
        amount: computed.amount,
        form: computed.form,
        formLegacy: computed.formLegacy,
        challanString: computed.challanString,
        note: computed.trigger.reason,
        source: 'implied',
      });
    }
  }
  return rows;
}

/* ------------------------------------------------------------------ *
 * Reading the department back — §30.5 lines 2979-2988
 * ------------------------------------------------------------------ */

/** §30.4 line 2967 — TRACES statuses, plus the local dispositions. */
export type TracesDisposition =
  | 'matched'
  | 'challan_mismatch'
  | 'tds_mismatch'
  | 'invalid_pan'
  | 'orphan_challan'
  | 'unmatched'
  | 'high_value'
  | 'format_rejected'
  | 'department_only';

export interface TracesRow {
  kind: 'challan' | 'deductee';
  ref: string;
  bsr?: string;
  cin?: string;
  depositDate?: string;
  pan?: string;
  name?: string;
  section?: string;
  quarter?: string;
  tax?: number;
  interest?: number;
  fee?: number;
  amount?: number;
}

const TRACES_COLUMNS: Record<keyof TracesRow | string, string[]> = {
  kind: ['kind', 'type', 'record', 'part'],
  ref: ['ref', 'book_id', 'bookid', 'voucher', 'voucher_no', 'reference'],
  bsr: ['bsr', 'bsr_code'],
  cin: ['cin', 'challan_no', 'challan_number', 'serial'],
  depositDate: ['deposit_date', 'challan_date', 'date', 'dop'],
  pan: ['pan', 'deductee_pan', 'tin'],
  name: ['name', 'deductee_name', 'party'],
  section: ['section', 'payment_code', 'nature'],
  quarter: ['quarter', 'qtr'],
  tax: ['tax', 'tax_deducted', 'tds', 'amount'],
  interest: ['interest', 'interest_201'],
  fee: ['fee', 'late_fee', 'penalty'],
  amount: ['amount', 'gross', 'deposit_amount'],
};

/** The CA workflow is download → compare → book the shortfall (§30.5 line 2981). */
export function parseTracesCsv(text: string): { rows: TracesRow[]; errors: string[] } {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { rows: [], errors: ['Nothing pasted — export the challan-wise or deductee-wise report from TRACES first'] };
  const split = (line: string) => {
    const out: string[] = [];
    let current = '';
    let quoted = false;
    for (const char of line) {
      if (char === '"') quoted = !quoted;
      else if (char === ',' && !quoted) {
        out.push(current.trim());
        current = '';
      } else current += char;
    }
    out.push(current.trim());
    return out;
  };
  const header = split(lines[0]).map((value) => value.toLowerCase().replace(/[^a-z0-9_]/g, ''));
  const indexFor = (field: keyof typeof TRACES_COLUMNS) =>
    header.findIndex((cell) => (TRACES_COLUMNS[field] ?? []).includes(cell));
  const kindIndex = indexFor('kind');
  if (kindIndex < 0) return { rows: [], errors: ['No "kind" or "type" column — the file must say challan or deductee per row'] };
  const errors: string[] = [];
  const rows: TracesRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = split(lines[i]);
    const read = (field: keyof typeof TRACES_COLUMNS) => {
      const index = indexFor(field);
      return index >= 0 ? cells[index] : undefined;
    };
    const kind = (read('kind') ?? '').toLowerCase();
    if (kind !== 'challan' && kind !== 'deductee') {
      errors.push(`Row ${i}: kind "${kind}" is not challan or deductee — quarantined, not defaulted (§30.4 fail-closed rule)`);
      continue;
    }
    const numeric = (value?: string) => (value && value.trim() ? Number(value.replace(/[^0-9.-]/g, '')) : undefined);
    rows.push({
      kind,
      ref: read('ref') ?? `row-${i}`,
      bsr: read('bsr'),
      cin: read('cin'),
      depositDate: read('depositDate'),
      pan: read('pan')?.toUpperCase(),
      name: read('name'),
      section: read('section'),
      quarter: read('quarter')?.toUpperCase(),
      tax: numeric(read('tax')),
      interest: numeric(read('interest')),
      fee: numeric(read('fee')),
      amount: numeric(read('amount')),
    });
  }
  return { rows, errors };
}

export interface DeducteeReconRow {
  id: string;
  bookId: string;
  voucherNumber: string;
  partyName: string;
  pan: string | null;
  panStatus: PanStatus;
  section: string;
  quarter: string;
  gross: number;
  tax: number;
  deposited: number;
  disposition: TracesDisposition;
  note: string;
}

export interface ChallanReconRow {
  challanId: string;
  bsr: string;
  cin: string;
  depositDate: ISODate;
  head: string;
  quarter: string;
  amount: number;
  mapped: number;
  departmentAmount: number | null;
  state: PaymentState;
  disposition: TracesDisposition;
  note: string;
}

/**
 * §30.5 — department read-back. Without a pasted file the engine reconciles our
 * own challans against the deductions; with one, every difference becomes an
 * exception with an owner rather than a warning that scrolls past (R-122).
 */
export function matchDeductees(
  dataset: ErpDataset,
  challanRows: TracesRow[] = [],
): {
  deductees: DeducteeReconRow[];
  challans: ChallanReconRow[];
  summary: Record<TracesDisposition, number>;
  journalDrafts: { reason: string; amount: number; ledger: string }[];
} {
  const deductions = allDeductions(dataset);
  const challans = dataset.tdsChallans ?? [];
  const quarterKeys = Array.from(new Set([...deductions.map((row) => row.quarter), ...challans.map((row) => row.quarter)]));
  const balances = new Map<string, ChallanBalanceRow>();
  for (const quarter of quarterKeys) {
    const asQuarter = quarter as QuarterId;
    if (!QUARTER_MONTHS[asQuarter]) continue;
    for (const fyStartYear of [financialYearStartYear(dataset.period.from), financialYearStartYear(dataset.period.to)]) {
      const result = challanBalance({ deductions, challans, quarter: asQuarter, fyStartYear, today: dataset.period.to });
      for (const row of result.rows) {
        if (row.deducted > 0 || row.deposited > 0) balances.set(`${row.section}|${asQuarter}|${fyStartYear}`, row);
      }
    }
  }

  const challanDept = new Map<string, TracesRow>();
  const deducteeDept = new Map<string, TracesRow>();
  for (const row of challanRows) {
    if (row.kind === 'challan') challanDept.set((row.cin ?? row.bsr ?? row.ref).replace(/\s/g, ''), row);
    else deducteeDept.set(`${(row.pan ?? '').toUpperCase()}|${row.section ?? ''}|${row.ref}`, row);
  }

  const deductees: DeducteeReconRow[] = deductions.map((row) => {
    const balance = balances.get(`${row.section}|${row.quarter}|${financialYearStartYear(row.date)}`);
    const allocated = balance?.lines.find((line) => line.id === row.id);
    const department = [...deducteeDept.values()].find(
      (entry) => entry.ref === row.voucherNumber || entry.name === row.deducteeName,
    );
    let disposition: TracesDisposition = 'matched';
    let note = 'Deductee row ties to a challan deposit';
    const pan = row.deducteePan ?? null;
    if (pan && !isValidPan(pan)) {
      disposition = 'invalid_pan';
      note = 'PAN is malformed — TRACES rejects the row as invalid/missing PAN (§30.4 line 2967)';
    } else if (!pan) {
      disposition = 'invalid_pan';
      note = 'No PAN on the deductee row — a statement row without PAN cannot be credited (§30.5 line 2983)';
    } else if (!allocated || allocated.deposited + 0.5 < row.amount) {
      disposition = 'tds_mismatch';
      note = `Tax deducted ₹${row.amount.toFixed(2)} against ₹${(allocated?.deposited ?? 0).toFixed(2)} attributable to this challan deposit`;
    } else if (department && typeof department.tax === 'number' && Math.abs(department.tax - row.amount) > 1) {
      disposition = 'tds_mismatch';
      note = `Department shows ₹${department.tax.toFixed(2)} against our ₹${row.amount.toFixed(2)} (₹1 tolerance, §29 idiom)`;
    } else if ((row.base ?? 0) > 5_000_000) {
      disposition = 'high_value';
      note = 'High-value transaction flag — the department asks for the source voucher (§30.4 line 2967)';
    } else if (row.source === 'implied') {
      disposition = 'unmatched';
      note = 'Deduction the books imply but no voucher carries it — nothing to file until it is posted';
    }
    return {
      id: row.id,
      bookId: row.voucherId,
      voucherNumber: row.voucherNumber,
      partyName: row.deducteeName ?? row.partyName,
      pan,
      panStatus: pan ? (isValidPan(pan) ? 'valid' : 'missing') : partyPanFor(dataset, row.partyName).status,
      section: row.section,
      quarter: row.quarter,
      gross: row.base ?? 0,
      tax: row.amount,
      deposited: allocated?.deposited ?? 0,
      disposition,
      note,
    };
  });

  const challanRowsOut: ChallanReconRow[] = challans.map((challan) => {
    const period = challanPeriod(challan);
    const balance = period ? balances.get(`${challanSectionOf(challan.head)}|${period.quarter}|${period.fyStartYear}`) : undefined;
    const department = challanDept.get(challan.cin.replace(/\s/g, ''));
    let disposition: TracesDisposition = 'matched';
    let note = 'Challan matched to deductee rows';
    if (!balance) {
      disposition = 'orphan_challan';
      note = 'No deductee rows mapped to this challan — the classic paid-under-the-wrong-section (UI-602 line 2960)';
    } else if (balance.shortfall > 0) {
      disposition = 'challan_mismatch';
      note = `Short by ₹${balance.shortfall.toFixed(2)} — interest and late fee due (§30.3 line 2949)`;
    } else if (department && typeof department.tax === 'number' && Math.abs(department.tax - challan.amount) > 1) {
      disposition = 'challan_mismatch';
      note = `Department shows ₹${department.tax.toFixed(2)} against our ₹${challan.amount.toFixed(2)}`;
    } else if (!isValidBsr(challan.bsr)) {
      disposition = 'format_rejected';
      note = 'BSR is not 7 digits — the format check rejects the file (§30.3 line 2943)';
    }
    return {
      challanId: challan.id,
      bsr: challan.bsr,
      cin: challan.cin,
      depositDate: challan.depositDate,
      head: challan.head,
      quarter: challan.quarter,
      amount: challan.amount,
      mapped: balance?.attributable ?? 0,
      departmentAmount: department?.tax ?? null,
      state: balance?.state ?? 'unmatched',
      disposition,
      note,
    };
  });

  const departmentOnly = challanRows.filter(
    (row) => row.kind === 'challan' && !challans.some((challan) => challan.cin.replace(/\s/g, '') === (row.cin ?? '').replace(/\s/g, '')),
  );
  for (const row of departmentOnly) {
    challanRowsOut.push({
      challanId: `dept-${row.ref}`,
      bsr: row.bsr ?? '',
      cin: row.cin ?? row.ref,
      depositDate: (row.depositDate ?? dataset.period.from) as ISODate,
      head: row.section ?? 'Department-side challan',
      quarter: row.quarter ?? '',
      amount: row.tax ?? row.amount ?? 0,
      mapped: 0,
      departmentAmount: row.tax ?? row.amount ?? 0,
      state: 'unmatched',
      disposition: 'department_only',
      note: 'The department shows a deposit we never booked — 168/AIS credit with no challan (§30.5 line 2983)',
    });
  }

  const summary = {
    matched: 0,
    challan_mismatch: 0,
    tds_mismatch: 0,
    invalid_pan: 0,
    orphan_challan: 0,
    unmatched: 0,
    high_value: 0,
    format_rejected: 0,
    department_only: 0,
  } as Record<TracesDisposition, number>;
  for (const row of [...deductees.map((entry) => entry.disposition), ...challanRowsOut.map((entry) => entry.disposition)]) {
    summary[row] += 1;
  }

  const journalDrafts = challanRowsOut
    .filter((row) => row.disposition === 'challan_mismatch' && row.departmentAmount !== null)
    .map((row) => ({
      reason: `TRACES challan difference on CIN ${row.cin}`,
      amount: round2(Math.abs((row.departmentAmount ?? 0) - row.amount)),
      ledger: 'TDS interest payable',
    }));

  return { deductees, challans: challanRowsOut, summary, journalDrafts };
}

/** BSR is 7 digits (App. J.4 line 4983); anything else still displays but fails format. */
export function isValidBsr(bsr: string): boolean {
  return /^[0-9]{7}$/.test((bsr ?? '').trim());
}

/* ------------------------------------------------------------------ *
 * Compliance event log — SPEC-158 line 2914 (every override writes an event)
 * ------------------------------------------------------------------ */

export type ComplianceEventKind =
  | 'tds/15ca-ack'
  | 'tds/challan-status'
  | 'tds/statement-filed'
  | 'tds/correction-filed'
  | 'tds/traces-import'
  | 'tds/override'
  | 'tds/deductor-identity'
  | 'tds/remittance';

export const COMPLIANCE_EVENT_ACTION: Record<ComplianceEventKind, string> = {
  'tds/15ca-ack': 'Form 15CA/15CB acknowledgement',
  'tds/challan-status': 'TDS challan status set',
  'tds/statement-filed': 'TDS statement generated',
  'tds/correction-filed': 'TDS correction statement generated',
  'tds/traces-import': 'TRACES read-back imported',
  'tds/override': 'TDS override recorded',
  'tds/deductor-identity': 'Deductor identity saved',
  'tds/remittance': 'Foreign remittance recorded',
};

export interface ComplianceEvent<T> {
  marker: 'nexora.tds.v1';
  kind: ComplianceEventKind;
  payload: T;
}

/**
 * The frozen schema has no table for SRNs, statement tokens or TRACES imports, so
 * these ride the audit trail as JSON: the entry is durable, `dataset/patch` stamps
 * actor and time, and a restore keeps it (App. K.3 evidence rules).
 */
export function complianceEvent<T>(kind: ComplianceEventKind, payload: T): { detail: string; label: string; entity: string } {
  const event: ComplianceEvent<T> = { marker: 'nexora.tds.v1', kind, payload };
  return {
    detail: JSON.stringify(event),
    label: COMPLIANCE_EVENT_ACTION[kind],
    entity: kind,
  };
}

export function readComplianceEvents<T>(dataset: ErpDataset, kind: ComplianceEventKind): T[] {
  const out: T[] = [];
  for (const entry of dataset.audit ?? []) {
    if (entry.action !== COMPLIANCE_EVENT_ACTION[kind]) continue;
    try {
      const parsed = JSON.parse(entry.detail) as ComplianceEvent<T>;
      if (parsed?.marker === 'nexora.tds.v1' && parsed.kind === kind) out.push(parsed.payload);
    } catch {
      // An audit row written by another work-stream is not ours to parse.
    }
  }
  return out;
}

// __APPEND__
