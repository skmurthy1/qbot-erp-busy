import type { ISODate } from '@/types/admin';
import type {
  DepreciationEntry,
  ErpDataset,
  FixedAsset,
  LedgerEntry,
  Voucher,
} from '@/types/erp';
import { round2 } from './money';
import { financialYearLabel } from './date';
import { voucherToLedgerEntries, nextVoucherNumber } from './gst';
import { uid } from './id';

/**
 * Fixed-asset register and depreciation (blueprint §31.5 / UI-603).
 *
 * ASSUMPTION, stated because the blueprint does not reproduce the table: it
 * cites "Companies Act Schedule II life is the default for books" (line 3038)
 * without listing the lives, so SCHEDULE_II_LIVES below is Companies Act 2013
 * Schedule II Part C as amended (GSR 27(E) dated 31-03-2014). Verify against the
 * Gazette before this ships to a real client.
 *
 * ASSUMPTION, stated because the blueprint does not state it: no "last year
 * absorbs" sentence exists in §31.5 or §40.3 (the word "absorb" appears there
 * only for aliases absorbing an old name). The final-year truing entry below is
 * the standard Companies Act behaviour — depreciation is limited to cost less
 * residual, so the last year of the useful life absorbs whatever the pro-rata and
 * rounding of the earlier years left — and it is what makes Σ charge tie to
 * cost − salvage to the paisa.
 */

export interface ScheduleIILife {
  id: string;
  /** Verbatim Schedule II Part C description. */
  description: string;
  years: number;
  /** Schedule II WDA-equivalent block used by the tax panel. */
  itBlock: string;
}

/** Companies Act 2013 Schedule II Part C — the rows the register defaults from. */
export const SCHEDULE_II_LIVES: ScheduleIILife[] = [
  { id: 'building-factory', description: 'Factory buildings', years: 30, itBlock: 'Building (factory) 10%' },
  {
    id: 'building-office',
    description: 'Buildings (other than factory buildings) RCC frame structure',
    years: 60,
    itBlock: 'Building (other than factory) 5%',
  },
  {
    id: 'building-other',
    description: 'Buildings (other than factory buildings) other than RCC frame structure',
    years: 30,
    itBlock: 'Building (other than factory) 5%',
  },
  { id: 'plant-general', description: 'Plant and machinery other than continuous process', years: 15, itBlock: 'Plant & machinery 15%' },
  { id: 'plant-continuous', description: 'Continuous process plant [NESD]', years: 25, itBlock: 'Plant & machinery 15%' },
  { id: 'furniture', description: 'General furniture and fittings', years: 10, itBlock: 'Furniture & fixtures 10%' },
  { id: 'furniture-hotel', description: 'Furniture used in hotels, restaurants, schools, cinemas and on hire', years: 8, itBlock: 'Furniture & fixtures 10%' },
  { id: 'vehicle-hire', description: 'Motor buses, lorries, cars and taxis used in the business of running them on hire', years: 6, itBlock: 'Motor vehicles (hire) 15%' },
  { id: 'vehicle-owned', description: 'Motor buses, motor lorries and motor cars other than on hire', years: 8, itBlock: 'Motor vehicles 15%' },
  { id: 'vehicle-twowheeler', description: 'Motor cycles, scooters and other mopeds', years: 10, itBlock: 'Motor vehicles 15%' },
  { id: 'computers', description: 'Computers — servers and networks', years: 6, itBlock: 'Computers (block of the year) 40%' },
  { id: 'computer-end-user', description: 'Computers — end user devices such as desktops, laptops', years: 3, itBlock: 'Computers (block of the year) 40%' },
  { id: 'office-equipment', description: 'Office equipment', years: 5, itBlock: 'Furniture & fixtures 10%' },
  { id: 'laboratory', description: 'General laboratory equipment', years: 10, itBlock: 'Plant & machinery 15%' },
  { id: 'electrical', description: 'Electrical installations and equipment', years: 10, itBlock: 'Plant & machinery 15%' },
  { id: 'aircraft', description: 'Aircraft or helicopters', years: 20, itBlock: 'Ships / aircraft 15%' },
  { id: 'ships', description: 'Ships [NESD]', years: 25, itBlock: 'Ships (hull) 15%' },
  { id: 'railways', description: 'Railways sidings, locomotives, rolling stock and tramways', years: 15, itBlock: 'Plant & machinery 15%' },
  { id: 'intangible-software', description: 'Intangible — computer software', years: 5, itBlock: 'Intangibles (other) 25%' },
  { id: 'intangible-patent', description: 'Intangible — patents', years: 20, itBlock: 'Intangibles (know-how) 25%' },
  { id: 'intangible-copyright', description: 'Intangible — copyrights', years: 60, itBlock: 'Intangibles (other) 25%' },
];

/** The register's class picker: one row per depreciation-driving class (UI-603). */
export interface AssetClassProfile {
  id: string;
  label: string;
  /** Appendix A / UI-603 block the class rolls into. */
  block: string;
  /** Schedule II default useful life applied when the master leaves it blank. */
  years: number;
  /** Income-tax WDA percentage, shown for the tax block reference only. */
  wdaPercent: number;
  /** Schedule III line the class reports under. */
  scheduleIII: string;
  livesIds: string[];
}

export const ASSET_CLASSES: AssetClassProfile[] = [
  {
    id: 'building',
    label: 'Building',
    block: 'Fixed Assets › Tangible Assets',
    years: 30,
    wdaPercent: 10,
    scheduleIII: 'PPE',
    livesIds: ['building-factory', 'building-office', 'building-other'],
  },
  {
    id: 'plant',
    label: 'Plant & machinery',
    block: 'Fixed Assets › Tangible Assets',
    years: 15,
    wdaPercent: 15,
    scheduleIII: 'PPE',
    livesIds: ['plant-general', 'plant-continuous', 'electrical'],
  },
  {
    id: 'furniture',
    label: 'Furniture & fixtures',
    block: 'Fixed Assets › Tangible Assets',
    years: 10,
    wdaPercent: 10,
    scheduleIII: 'PPE',
    livesIds: ['furniture', 'furniture-hotel', 'office-equipment'],
  },
  {
    id: 'vehicle',
    label: 'Motor vehicle',
    block: 'Fixed Assets › Tangible Assets',
    years: 8,
    wdaPercent: 15,
    scheduleIII: 'PPE',
    livesIds: ['vehicle-owned', 'vehicle-hire', 'vehicle-twowheeler'],
  },
  {
    id: 'computer',
    label: 'Computers',
    block: 'Fixed Assets › Tangible Assets',
    years: 3,
    wdaPercent: 40,
    scheduleIII: 'PPE',
    livesIds: ['computer-end-user', 'computers'],
  },
  {
    id: 'intangible',
    label: 'Intangible asset',
    block: 'Fixed Assets › Intangible Assets',
    years: 5,
    wdaPercent: 25,
    scheduleIII: 'Intangibles',
    livesIds: ['intangible-software', 'intangible-patent', 'intangible-copyright'],
  },
  {
    id: 'cwip',
    label: 'Capital work-in-progress',
    block: 'Fixed Assets › Capital Work-in-Progress',
    years: 0,
    wdaPercent: 0,
    scheduleIII: 'CWIP',
    livesIds: [],
  },
];

/** Category free-text on the frozen schema — resolve it to a class profile. */
export function assetClassFor(category: string): AssetClassProfile | null {
  const needle = (category ?? '').trim().toLowerCase();
  if (!needle) return null;
  const direct = ASSET_CLASSES.find(
    (profile) => profile.id === needle || profile.label.toLowerCase() === needle,
  );
  if (direct) return direct;
  const life = SCHEDULE_II_LIVES.find((entry) => entry.id === needle);
  if (life) return ASSET_CLASSES.find((profile) => profile.livesIds.includes(life.id)) ?? null;
  const partial = ASSET_CLASSES.find((profile) => needle.includes(profile.id));
  return partial ?? null;
}

/** Schedule II default life for a category, falling back to the master's own. */
export function usefulLifeForCategory(category: string, fallback = 5): number {
  const profile = assetClassFor(category);
  return profile && profile.years > 0 ? profile.years : fallback;
}

export function scheduleIIForCategory(category: string): ScheduleIILife[] {
  const profile = assetClassFor(category);
  if (!profile) return SCHEDULE_II_LIVES;
  return SCHEDULE_II_LIVES.filter((life) => profile.livesIds.includes(life.id));
}

/** Schedule II para 3(i): residual is ordinarily capped at 5% of cost. */
export function residualWarning(asset: Pick<FixedAsset, 'cost' | 'salvageValue'>): string {
  if (asset.cost <= 0) return '';
  const percent = (asset.salvageValue / asset.cost) * 100;
  if (percent > 5) return `Residual is ${percent.toFixed(1)}% of cost — Schedule II caps it at 5% without a disclosure.`;
  return '';
}

/** FY start year for a date (April–March). */
export function fyStartYear(iso: ISODate): number {
  const [yearString, monthString] = (iso ?? '').split('-');
  const year = Number(yearString);
  const month = Number(monthString);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return 0;
  return month >= 4 ? year : year - 1;
}

/**
 * First year inside an FY label, however it was written. The register, the
 * reducer and the blueprint's UI all say different things — `2026-27`,
 * `FY 2026-27`, `fy 2026-27` — and a schedule that only understands one of them
 * silently posts nothing for the same year twice.
 */
export function fyLabelYear(value: string): number {
  const found = String(value ?? '').match(/\d{4}/);
  return found ? Number(found[0]) : NaN;
}

/** Canonical `2026-27` label from any of its written forms. */
export function normalizeFyLabel(value: string): string {
  const year = fyLabelYear(value);
  if (!Number.isFinite(year)) return String(value ?? '').trim();
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
}

/** Two labels naming the same financial year. */
export function sameFy(left: string, right: string): boolean {
  const a = fyLabelYear(left);
  const b = fyLabelYear(right);
  return Number.isFinite(a) && a === b;
}

/**
 * Months of use inside the financial year in which the asset was put to use.
 * Schedule II note 2 charges depreciation pro rata "from the date of such
 * addition", so the month of put-to-use counts as a whole month.
 */
export function firstYearMonths(purchaseDate: ISODate): number {
  const month = Number((purchaseDate ?? '').split('-')[1]);
  if (!Number.isFinite(month) || month < 1 || month > 12) return 12;
  return month >= 4 ? 16 - month : 4 - month;
}

export interface DepreciationOptions {
  /** Charge the first year for the part of the year the asset was in use. */
  partYearFirstYear?: boolean;
  /** Final year of the useful life absorbs the residue down to salvage. */
  trueUpFinalYear?: boolean;
}

const DEFAULT_OPTIONS: Required<DepreciationOptions> = {
  partYearFirstYear: true,
  trueUpFinalYear: true,
};

/**
 * The percentage the block applies each year. The frozen `FixedAsset` schema has
 * no rate column, so the rate is the reciprocal of the useful life — which is
 * exactly what `asset/depreciate` in the reducer applies. Documented as an
 * assumption: a real rate master would be effective-dated per assessment year
 * (SPEC-159) and needs a schema change.
 */
export function annualRatePercent(asset: FixedAsset): number {
  const life = Number(asset.usefulYears) || 0;
  if (life <= 0) return 0;
  return round2((1 / life) * 100);
}

/** Sequence of FY labels from the year of put-to-use through `asOf`. */
export function depreciationYears(asset: FixedAsset, asOf: ISODate): string[] {
  const start = fyStartYear(asset.purchaseDate);
  const end = fyStartYear(asOf);
  if (!start || end < start) return [];
  const years: string[] = [];
  for (let year = start; year <= end; year += 1) {
    years.push(financialYearLabel(`${year}-04-01`));
  }
  return years;
}

/** All FY labels from put-to-use up to and including `year`. */
function assetScheduleYears(asset: FixedAsset, year: string): string[] {
  const start = fyStartYear(asset.purchaseDate);
  const labelYear = fyLabelYear(year);
  const end = Number.isFinite(labelYear) && labelYear >= start ? labelYear : start;
  const years: string[] = [];
  for (let entry = start; entry <= end; entry += 1) {
    years.push(financialYearLabel(`${entry}-04-01`));
  }
  return years;
}

/** Index of a FY label relative to the year the asset was put to use. */
export function yearIndex(asset: FixedAsset, year: string): number {
  const labelYear = fyLabelYear(year);
  const start = fyStartYear(asset.purchaseDate);
  if (!Number.isFinite(labelYear) || !start) return -1;
  return labelYear - start;
}

/** Charge for one year against a known opening book value. */
function chargeFor(
  asset: FixedAsset,
  year: string,
  opening: number,
  options: Required<DepreciationOptions>,
): number {
  const index = yearIndex(asset, year);
  const life = Math.round(Number(asset.usefulYears) || 0);
  if (life <= 0) return 0; // CWIP and un-life-assigned assets do not depreciate
  if (index < 0 || index > life - 1) return 0;
  const depreciable = Math.max(0, round2(asset.cost - asset.salvageValue));
  const rate = 1 / life;
  let charge = asset.method === 'wdv' ? opening * rate : depreciable * rate;
  if (index === 0 && options.partYearFirstYear) {
    charge *= Math.min(12, Math.max(1, firstYearMonths(asset.purchaseDate))) / 12;
  }
  charge = round2(charge);
  const headroom = round2(Math.max(0, opening - asset.salvageValue));
  if (index === life - 1 && options.trueUpFinalYear) {
    // The last year absorbs the pro-rata and rounding residue of the earlier
    // years so the block closes at cost less residual exactly.
    return round2(Math.max(0, Math.min(opening, headroom)));
  }
  return round2(Math.max(0, Math.min(charge, headroom)));
}

/**
 * Walk a year list keeping the running book value. Years already posted in
 * `posted` contribute their stored charge, so the register agrees with the books
 * even when a one-click run posted the flat block rate.
 */
function walkSchedule(
  asset: FixedAsset,
  years: string[],
  options: Required<DepreciationOptions>,
  posted: DepreciationEntry[] = [],
): DepreciationEntry[] {
  const postedMap = new Map(posted.map((entry) => [fyLabelYear(entry.year), entry]));
  let opening = round2(asset.cost);
  const rows: DepreciationEntry[] = [];
  for (const year of years) {
    const stored = postedMap.get(fyLabelYear(year));
    if (stored) {
      rows.push({ ...stored, posted: true });
      opening = round2(stored.closing);
      continue;
    }
    const charge = chargeFor(asset, year, opening, options);
    if (charge <= 0) continue;
    const closing = round2(opening - charge);
    rows.push({ year, opening, charge, closing, method: asset.method, posted: false });
    opening = closing;
  }
  return rows;
}

/** Book value at the start of `year` (the closing of the preceding year). */
export function openingValueFor(asset: FixedAsset, year: string, dataset?: ErpDataset): number {
  const source: FixedAsset = dataset
    ? (dataset.fixedAssets.find((entry) => entry.id === asset.id) ?? asset)
    : asset;
  const years = assetScheduleYears(source, year).filter((entry) => entry !== year);
  const rows = walkSchedule(source, years, DEFAULT_OPTIONS, source.depreciation ?? []);
  return rows.length > 0 ? rows[rows.length - 1].closing : round2(source.cost);
}

/**
 * Depreciation for one asset in one year.
 *
 * When `dataset` carries the asset and that year is already posted, the stored
 * (posted) row is returned verbatim so the register never disagrees with the
 * books. Otherwise the charge is computed from the asset master.
 */
export function depreciationForYear(
  asset: FixedAsset,
  year: string,
  dataset?: ErpDataset,
  options: DepreciationOptions = {},
): DepreciationEntry | null {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const source: FixedAsset = dataset
    ? (dataset.fixedAssets.find((entry) => entry.id === asset.id) ?? asset)
    : asset;
  const posted = (source.depreciation ?? []).find((row) => sameFy(row.year, year));
  if (posted) return { ...posted, posted: true };

  const index = yearIndex(source, year);
  if (index < 0) return null;
  const opening = openingValueFor(source, year, dataset);
  const charge = chargeFor(source, year, opening, opts);
  if (charge <= 0) return null;
  return {
    year,
    opening: round2(opening),
    charge,
    closing: round2(opening - charge),
    method: source.method,
    posted: false,
  };
}

/** Year-wise schedule for a list of FY labels (the register's WDV table). Posted
 * rows win so the table matches the books; `posted` overrides them.
 */
export function assetSchedule(
  asset: FixedAsset,
  years: string[],
  options: DepreciationOptions = {},
  posted?: DepreciationEntry[],
): DepreciationEntry[] {
  return walkSchedule(
    asset,
    years,
    { ...DEFAULT_OPTIONS, ...options },
    posted ?? asset.depreciation ?? [],
  );
}

export interface AssetRegisterRow {
  asset: FixedAsset;
  name: string;
  category: string;
  block: string;
  ledgerName: string;
  method: 'slm' | 'wdv';
  ratePercent: number;
  usefulYears: number;
  cost: number;
  salvageValue: number;
  accumulated: number;
  wdv: number;
  years: string[];
  schedule: DepreciationEntry[];
  postedYears: string[];
  nextYear: string | null;
  nextCharge: number;
  fullyDepreciated: boolean;
  putToUse: ISODate;
  monthsInFirstYear: number;
}

/**
 * Block-wise register as at `asOf`: gross cost, accumulated and written-down
 * value per asset (UI-603). Accumulated comes from the computed schedule so a
 * re-run and the ledger agree, capped at cost less residual.
 */
export function assetRegister(dataset: ErpDataset, asOf: ISODate): AssetRegisterRow[] {
  return (dataset.fixedAssets ?? []).map((asset) => {
    const years = depreciationYears(asset, asOf);
    const schedule = assetSchedule(asset, years);
    const cost = round2(Number(asset.cost) || 0);
    const salvageValue = round2(Number(asset.salvageValue) || 0);
    const accumulated = round2(
      Math.min(Math.max(0, cost - salvageValue), schedule.reduce((sum, row) => sum + row.charge, 0)),
    );
    const wdv = round2(cost - accumulated);
    const lastYear = years[years.length - 1] ?? financialYearLabel(asOf);
    const nextYearLabel = financialYearLabel(
      `${fyLabelYear(lastYear) + 1}-04-01`,
    );
    const next = depreciationForYear(asset, nextYearLabel, dataset);
    return {
      asset,
      name: asset.name,
      category: asset.category,
      block: asset.block || assetClassFor(asset.category)?.block || 'Fixed Assets › Tangible Assets',
      ledgerName: (asset.ledgerName || asset.name).trim(),
      method: asset.method,
      ratePercent: annualRatePercent(asset),
      usefulYears: asset.usefulYears,
      cost,
      salvageValue,
      accumulated,
      wdv,
      years,
      schedule,
      postedYears: (asset.depreciation ?? []).map((entry) => entry.year),
      nextYear: next ? nextYearLabel : null,
      nextCharge: next ? next.charge : 0,
      fullyDepreciated: wdv <= salvageValue + 0.01,
      putToUse: asset.purchaseDate,
      monthsInFirstYear: Math.min(12, Math.max(1, firstYearMonths(asset.purchaseDate))),
    };
  });
}

export interface BlockTotal {
  block: string;
  count: number;
  cost: number;
  accumulated: number;
  wdv: number;
}

/** Totals by depreciation block — the Schedule II disclosure and return table. */
export function blockTotals(rows: AssetRegisterRow[]): BlockTotal[] {
  const map = new Map<string, BlockTotal>();
  for (const row of rows) {
    const entry = map.get(row.block) ?? {
      block: row.block,
      count: 0,
      cost: 0,
      accumulated: 0,
      wdv: 0,
    };
    entry.count += 1;
    entry.cost = round2(entry.cost + row.cost);
    entry.accumulated = round2(entry.accumulated + row.accumulated);
    entry.wdv = round2(entry.wdv + row.wdv);
    map.set(row.block, entry);
  }
  return Array.from(map.values()).sort((left, right) => left.block.localeCompare(right.block));
}

export function registerTotals(rows: AssetRegisterRow[]): BlockTotal {
  return {
    block: 'All blocks',
    count: rows.length,
    cost: round2(rows.reduce((sum, row) => sum + row.cost, 0)),
    accumulated: round2(rows.reduce((sum, row) => sum + row.accumulated, 0)),
    wdv: round2(rows.reduce((sum, row) => sum + row.wdv, 0)),
  };
}

/** The expense head and the asset ledger the depreciation journal uses. */
export const DEPRECIATION_LEDGER = 'Depreciation';

export interface DepreciationJourney {
  year: string;
  assetId: string;
  charge: number;
  opening: number;
  closing: number;
  debitLedger: string;
  creditLedger: string;
  voucher: Voucher;
  entries: LedgerEntry[];
}

/**
 * Compute the depreciation journal — Dr Depreciation / Cr the asset ledger
 * (UI-603, §17 "Journal … is the engine for … depreciation"). This function
 * builds no state: the screen decides whether to dispatch `asset/depreciate`
 * (which posts the block charge) or the returned voucher payload itself.
 */
export function postDepreciationJourney(
  asset: FixedAsset,
  year: string,
  context: { clientId: string; date: ISODate; dataset?: ErpDataset; actor?: string; createdAt?: string },
): DepreciationJourney | null {
  const entry = depreciationForYear(asset, year, context.dataset);
  if (!entry || entry.charge <= 0) return null;
  const debitLedger = DEPRECIATION_LEDGER;
  const creditLedger = (asset.ledgerName || asset.name).trim() || asset.name;
  const createdAt = context.createdAt ?? new Date(`${context.date}T00:00:00.000Z`).toISOString();
  const existing = context.dataset
    ? (context.dataset.vouchers ?? []).filter((voucher) => !voucher.deleted)
    : [];
  const voucher: Voucher = {
    id: uid('vch'),
    clientId: context.clientId,
    number: nextVoucherNumber(existing, 'journal', context.date),
    type: 'journal',
    date: context.date,
    partyName: asset.name,
    narration: `Depreciation ${year} · ${asset.name}`,
    lines: [
      { ledgerName: debitLedger, taxable: entry.charge, gstRate: 0, narration: `Dr ${debitLedger}` },
      { ledgerName: creditLedger, taxable: entry.charge, gstRate: 0, narration: `Cr ${creditLedger}` },
    ],
    subtotal: entry.charge,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: entry.charge,
    createdAt,
    status: 'posted',
    postedAt: createdAt,
  };
  return {
    year,
    assetId: asset.id,
    charge: entry.charge,
    opening: entry.opening,
    closing: entry.closing,
    debitLedger,
    creditLedger,
    voucher,
    entries: voucherToLedgerEntries(voucher, context.dataset?.accounts),
  };
}

/**
 * Sanity notes for a depreciation journal before it is dispatched: the credit
 * side must be a Fixed Assets master or `voucherToLedgerEntries` files it under
 * its fallback group, and the block cannot be charged below its residual.
 */
export function journeyWarnings(
  journey: DepreciationJourney,
  asset: FixedAsset,
  dataset?: ErpDataset,
): string[] {
  const warnings: string[] = [];
  const master = (dataset?.accounts ?? []).find(
    (account) => account.name.trim().toLowerCase() === journey.creditLedger.toLowerCase(),
  );
  if (!master) warnings.push(`“${journey.creditLedger}” is not a ledger master — create it under Fixed Assets first.`);
  else if (master.group !== 'asset') warnings.push(`“${master.name}” sits under ${master.group}, not Fixed Assets.`);
  if (journey.closing < round2(asset.salvageValue) - 0.01) {
    warnings.push('Charge takes the block below its residual value.');
  }
  return warnings;
}

/** Gain or loss on disposal at the written-down value on a date (§31.5 "Disposal"). */
export function disposalEffect(
  asset: FixedAsset,
  saleProceeds: number,
  asOf: ISODate,
): { wdv: number; gain: number; loss: number } {
  const years = depreciationYears(asset, asOf);
  const schedule = assetSchedule(asset, years);
  const cost = round2(Number(asset.cost) || 0);
  const salvage = round2(Number(asset.salvageValue) || 0);
  const accumulated = round2(
    Math.min(Math.max(0, cost - salvage), schedule.reduce((sum, row) => sum + row.charge, 0)),
  );
  const wdv = round2(cost - accumulated);
  const delta = round2((Number(saleProceeds) || 0) - wdv);
  return {
    wdv,
    gain: delta > 0 ? delta : 0,
    loss: delta < 0 ? round2(Math.abs(delta)) : 0,
  };
}
