import { describe, expect, it } from 'vitest';
import type { DepreciationEntry, ErpDataset, FixedAsset } from '@/types/erp';
import { emptyDataset } from './dataset';
import {
  ASSET_CLASSES,
  DEPRECIATION_LEDGER,
  SCHEDULE_II_LIVES,
  annualRatePercent,
  assetClassFor,
  assetRegister,
  assetSchedule,
  blockTotals,
  depreciationForYear,
  depreciationYears,
  disposalEffect,
  firstYearMonths,
  fyLabelYear,
  fyStartYear,
  journeyWarnings,
  normalizeFyLabel,
  openingValueFor,
  postDepreciationJourney,
  registerTotals,
  residualWarning,
  sameFy,
  scheduleIIForCategory,
  usefulLifeForCategory,
  yearIndex,
} from './assets';
import { financialYearLabel } from './date';

function asset(patch: Partial<FixedAsset> = {}): FixedAsset {
  return {
    id: 'ast-1',
    name: 'CNC machine',
    category: 'Plant & machinery',
    purchaseDate: '2026-04-01',
    cost: 100000,
    salvageValue: 10000,
    usefulYears: 5,
    method: 'slm',
    depreciation: [],
    ...patch,
  };
}

function datasetWith(assets: FixedAsset[]): ErpDataset {
  const dataset = emptyDataset('2026-11-01');
  return { ...dataset, fixedAssets: assets };
}

function posted(overrides: Partial<DepreciationEntry> & { year: string }): DepreciationEntry {
  return {
    opening: 100000,
    charge: 20000,
    closing: 80000,
    method: 'wdv',
    posted: true,
    ...overrides,
  };
}

describe('financial-year plumbing', () => {
  it('splits the Indian financial year at 1 April', () => {
    expect(fyStartYear('2026-04-01')).toBe(2026);
    expect(fyStartYear('2027-03-31')).toBe(2026);
    expect(fyStartYear('2026-01-15')).toBe(2025);
    expect(financialYearLabel('2026-04-01')).toBe('2026-27');
  });

  it('counts the months of use in the year of put-to-use', () => {
    expect(firstYearMonths('2026-04-01')).toBe(12);
    expect(firstYearMonths('2026-10-01')).toBe(6);
    expect(firstYearMonths('2026-07-01')).toBe(9);
    expect(firstYearMonths('2026-01-15')).toBe(3);
    expect(firstYearMonths('')).toBe(12);
  });

  it('lists one label per financial year the asset was held', () => {
    expect(depreciationYears(asset(), '2031-03-31')).toEqual([
      '2026-27',
      '2027-28',
      '2028-29',
      '2029-30',
      '2030-31',
    ]);
    expect(depreciationYears(asset(), '2026-11-30')).toEqual(['2026-27']);
    expect(yearIndex(asset(), '2028-29')).toBe(2);
    expect(yearIndex(asset(), '2025-26')).toBe(-1);
  });
});

describe('straight line depreciation', () => {
  it('spreads cost less residual over the useful life and closes on residual', () => {
    const rows = ['2026-27', '2027-28', '2028-29', '2029-30', '2030-31'].map(
      (year) => depreciationForYear(asset(), year)!,
    );
    expect(rows.map((row) => row.charge)).toEqual([18000, 18000, 18000, 18000, 18000]);
    expect(rows.map((row) => row.closing)).toEqual([82000, 64000, 46000, 28000, 10000]);
    expect(rows.reduce((sum, row) => sum + row.charge, 0)).toBe(90000);
    expect(rows[rows.length - 1].closing).toBe(10000);
  });

  it('pro-rates the first year and lets the last year absorb the residue', () => {
    const late = asset({ purchaseDate: '2026-10-01' });
    const rows = ['2026-27', '2027-28', '2028-29', '2029-30', '2030-31'].map(
      (year) => depreciationForYear(late, year)!,
    );
    expect(rows.map((row) => row.charge)).toEqual([9000, 18000, 18000, 18000, 27000]);
    expect(rows[rows.length - 1].closing).toBe(10000);
    // The absorbing final entry is 9,000 heavier than the regular charge.
    expect(rows[4].charge - rows[3].charge).toBe(9000);
    expect(rows.reduce((sum, row) => sum + row.charge, 0)).toBe(90000);
  });

  it('never lets the block close below its residual', () => {
    expect(depreciationForYear(asset(), '2031-32')).toBeNull();
    const highSalvage = asset({ salvageValue: 95000 });
    // (100,000 − 95,000) / 5 = 1,000 a year for five years.
    const rows = ['2026-27', '2027-28', '2028-29', '2029-30', '2030-31'].map(
      (year) => depreciationForYear(highSalvage, year)!,
    );
    expect(rows.map((row) => row.charge)).toEqual([1000, 1000, 1000, 1000, 1000]);
    expect(rows[rows.length - 1].closing).toBe(95000);
  });

  it('charges nothing on an asset with no useful life (CWIP)', () => {
    expect(depreciationForYear(asset({ usefulYears: 0 }), '2026-27')).toBeNull();
    expect(annualRatePercent(asset({ usefulYears: 0 }))).toBe(0);
  });
});

describe('written down value depreciation', () => {
  it('applies the block rate to the opening book value each year', () => {
    const wdv = asset({ method: 'wdv' });
    const rows = ['2026-27', '2027-28', '2028-29', '2029-30', '2030-31'].map(
      (year) => depreciationForYear(wdv, year)!,
    );
    expect(rows.map((row) => row.charge)).toEqual([20000, 16000, 12800, 10240, 30960]);
    expect(rows.map((row) => row.closing)).toEqual([80000, 64000, 51200, 40960, 10000]);
    expect(rows.reduce((sum, row) => sum + row.charge, 0)).toBe(90000);
  });

  it('matches the reducer one-click charge when the truing entry is switched off', () => {
    const wdv = asset({ method: 'wdv' });
    const plain = depreciationForYear(wdv, '2030-31', undefined, { trueUpFinalYear: false });
    expect(plain?.charge).toBe(8192); // 40,960 × 20%, exactly what asset/depreciate posts
  });

  it('reads the opening value back from posted entries', () => {
    const wdv = asset({ method: 'wdv', depreciation: [posted({ year: '2026-27' })] });
    expect(openingValueFor(wdv, '2027-28')).toBe(80000);
    expect(depreciationForYear(wdv, '2026-27')?.posted).toBe(true);
    expect(depreciationForYear(wdv, '2026-27')?.charge).toBe(20000);
    expect(depreciationForYear(wdv, '2027-28')?.charge).toBe(16000);
  });
});

describe('depreciation for a dataset', () => {
  it('prefers the posted row the books already carry', () => {
    const master = asset({ method: 'wdv', depreciation: [posted({ year: '2026-27', charge: 19500, closing: 80500 })] });
    const dataset = datasetWith([master]);
    const entry = depreciationForYear(master, '2026-27', dataset);
    expect(entry).toMatchObject({ charge: 19500, closing: 80500, posted: true });
    expect(depreciationForYear(master, '2027-28', dataset)?.opening).toBe(80500);
  });
});

describe('asset register (UI-603)', () => {
  const machine = asset({ id: 'a1', name: 'CNC machine', ledgerName: 'Plant & Machinery' });
  const laptop = asset({
    id: 'a2',
    name: 'Laptops',
    category: 'Computers',
    block: 'Fixed Assets › Tangible Assets',
    purchaseDate: '2026-10-01',
    cost: 60000,
    salvageValue: 3000,
    usefulYears: 3,
    method: 'wdv',
    ledgerName: 'Computers',
  });
  const dataset = datasetWith([machine, laptop]);
  const rows = assetRegister(dataset, '2027-03-31');

  it('reports cost, accumulated and written-down value per asset', () => {
    expect(rows).toHaveLength(2);
    const [first] = rows;
    expect(first).toMatchObject({
      cost: 100000,
      accumulated: 18000,
      wdv: 82000,
      ratePercent: 20,
      usefulYears: 5,
      fullyDepreciated: false,
      monthsInFirstYear: 12,
    });
    expect(first.ledgerName).toBe('Plant & Machinery');
    expect(first.nextYear).toBe('2027-28');
    expect(first.nextCharge).toBe(18000);
    expect(first.block).toBe('Fixed Assets › Tangible Assets');
  });

  it('pro-rates the part-year asset and keeps the block totals tying', () => {
    const [, portable] = rows;
    // 60,000 at 1/3 on the WDV, half a year: 60,000 / 3 × 6 / 12 = 10,000.
    expect(portable.schedule.map((row) => row.charge)).toEqual([10000]);
    expect(portable.accumulated).toBe(10000);
    expect(portable.wdv).toBe(50000);
    expect(portable.monthsInFirstYear).toBe(6);

    const totals = blockTotals(rows);
    const total = registerTotals(rows);
    expect(total.cost).toBe(160000);
    expect(total.accumulated).toBe(28000);
    expect(total.wdv).toBe(132000);
    expect(totals).toHaveLength(1);
    expect(totals[0]).toMatchObject({ count: 2, cost: 160000, accumulated: 28000, wdv: 132000 });
    expect(totals.reduce((sum, block) => sum + block.wdv, 0)).toBe(132000);
    for (const block of totals) {
      expect(block.cost - block.accumulated).toBe(block.wdv);
    }
  });

  it('every row ties: cost less accumulated equals the last closing value', () => {
    for (const row of rows) {
      const last = row.schedule[row.schedule.length - 1];
      expect(row.cost - row.accumulated).toBe(row.wdv);
      if (last) expect(last.closing).toBe(row.wdv);
      expect(row.accumulated).toBeLessThanOrEqual(row.cost - row.salvageValue + 0.01);
    }
  });
});

describe('the depreciation journal', () => {
  it('computes Dr Depreciation / Cr the asset ledger without touching state', () => {
    const machine = asset({ ledgerName: 'Plant & Machinery' });
    const journey = postDepreciationJourney(machine, '2026-27', {
      clientId: 'cl-1',
      date: '2027-03-31',
    });
    expect(journey).not.toBeNull();
    expect(journey?.charge).toBe(18000);
    expect(journey?.debitLedger).toBe(DEPRECIATION_LEDGER);
    expect(journey?.creditLedger).toBe('Plant & Machinery');
    expect(journey?.voucher.type).toBe('journal');
    expect(journey?.voucher.lines.map((line) => line.ledgerName)).toEqual([
      'Depreciation',
      'Plant & Machinery',
    ]);
    expect(journey?.voucher.total).toBe(18000);
    const [debit, credit] = journey?.entries ?? [];
    expect(debit).toMatchObject({ ledgerName: 'Depreciation', debit: 18000, credit: 0 });
    expect(credit).toMatchObject({ ledgerName: 'Plant & Machinery', debit: 0, credit: 18000 });
    expect(journey?.entries.reduce((sum, entry) => sum + entry.debit, 0)).toBe(
      journey?.entries.reduce((sum, entry) => sum + entry.credit, 0),
    );
  });

  it('returns null for a year with no charge and warns about a missing asset ledger', () => {
    expect(postDepreciationJourney(asset(), '2031-32', { clientId: 'cl-1', date: '2031-03-31' })).toBeNull();
    const journey = postDepreciationJourney(asset(), '2026-27', { clientId: 'cl-1', date: '2026-11-01' });
    expect(journeyWarnings(journey!, asset(), emptyDataset('2026-11-01'))).toEqual([
      '“CNC machine” is not a ledger master — create it under Fixed Assets first.',
    ]);
  });
});

describe('Schedule II reference data', () => {
  it('defaults the useful life from the class', () => {
    expect(usefulLifeForCategory('Computers')).toBe(3);
    expect(usefulLifeForCategory('computer')).toBe(3);
    expect(usefulLifeForCategory('Building')).toBe(30);
    expect(usefulLifeForCategory('Plant & machinery')).toBe(15);
    expect(usefulLifeForCategory('Furniture & fixtures')).toBe(10);
    expect(usefulLifeForCategory('Motor vehicle')).toBe(8);
    expect(usefulLifeForCategory('Intangible asset')).toBe(5);
    expect(usefulLifeForCategory('Unknown thing', 7)).toBe(7);
  });

  it('exposes the rows the register cites', () => {
    expect(SCHEDULE_II_LIVES.length).toBeGreaterThan(15);
    expect(SCHEDULE_II_LIVES.find((life) => life.id === 'computers')?.years).toBe(6);
    expect(scheduleIIForCategory('Motor vehicle').map((life) => life.years).sort((l, r) => l - r)).toEqual([
      6, 8, 10,
    ]);
    expect(ASSET_CLASSES.map((profile) => profile.id)).toEqual([
      'building',
      'plant',
      'furniture',
      'vehicle',
      'computer',
      'intangible',
      'cwip',
    ]);
    expect(assetClassFor('Capital work-in-progress')?.years).toBe(0);
  });

  it('flags a residual above the Schedule II 5% cap', () => {
    expect(residualWarning(asset({ salvageValue: 5000 }))).toBe('');
    expect(residualWarning(asset({ salvageValue: 0 }))).toBe('');
    expect(residualWarning(asset())).toMatch(/caps it at 5%/);
    expect(residualWarning({ cost: 0, salvageValue: 100 })).toBe('');
  });
});

describe('disposal', () => {
  it('computes the written-down value and the gain or loss at a date', () => {
    const effect = disposalEffect(asset(), 70000, '2028-09-30');
    // Through FY 2028-29 that is three SLM years: 100,000 − 54,000 = 46,000 book value.
    expect(effect.wdv).toBe(46000);
    expect(effect.gain).toBe(24000);
    expect(effect.loss).toBe(0);
    const scrapped = disposalEffect(asset(), 40000, '2027-09-30');
    expect(scrapped.wdv).toBe(64000);
    expect(scrapped.gain).toBe(0);
    expect(scrapped.loss).toBe(24000);
  });
});

describe('the same financial year written different ways', () => {
  it('reads one year out of every label form', () => {
    expect(sameFy('FY 2026-27', '2026-27')).toBe(true);
    // The first four digits are the year of use, whatever follows is the label's tail.
    expect(sameFy('fy 2026-27', '2027-28')).toBe(false);
    expect(fyLabelYear('FY 2026-27')).toBe(2026);
    expect(fyLabelYear('no year here')).toBeNaN();
    expect(normalizeFyLabel('FY 2026-27')).toBe('2026-27');
    expect(normalizeFyLabel(' 2026-27 ')).toBe('2026-27');
    expect(normalizeFyLabel('2026')).toBe('2026-27');
  });

  it('never posts a year twice because the stored label carries the FY prefix', () => {
    const record = asset({
      depreciation: [
        posted({ year: 'FY 2026-27', charge: 18000, closing: 82000, method: 'slm' }),
      ],
    });
    const schedule = assetSchedule(record, ['2026-27', '2027-28']);
    expect(schedule[0].posted).toBe(true);
    expect(schedule[0].charge).toBe(18000);
    // FY 2027-28 opens on the posted closing, not on a fresh cost.
    expect(schedule[1].opening).toBe(82000);
    expect(schedule[1].posted).toBe(false);
    const again = depreciationForYear(record, 'FY 2026-27', datasetWith([record]));
    expect(again?.posted).toBe(true);
    expect(again?.charge).toBe(18000);
  });
});
