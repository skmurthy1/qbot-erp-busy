import { describe, expect, it } from 'vitest';
import type { AttributeDimension, StockItem, UnitOfMeasure, Voucher, VoucherLine } from '@/types/erp';
import {
  attributeSummary,
  attributeValueFor,
  baseToOrder,
  decimalsFor,
  dimensionErrors,
  filterByAttributes,
  findUnit,
  formatQuantity,
  fromBase,
  GST_UNIT_CODES,
  isKnownUqc,
  orderLineToStock,
  orderRateToBase,
  orderToBase,
  toBase,
  unitErrors,
  unitNameOptions,
  unitUsage,
  usedAttributeValues,
  uqcFor,
  uqcLabel,
  defaultUnits,
} from './units';

/**
 * P-025 / P-158 / P-166 — the unit and attribute seam, tested at the seam rather than the
 * screen. The important cases are the ones a live company hits without noticing: a workspace
 * saved before the master existed, a unit typed in a different case, a conversion chain that
 * loops back on itself.
 */

function units(): UnitOfMeasure[] {
  return [
    { id: 'u-nos', name: 'Nos', uqc: 'NOS', decimals: 0 },
    { id: 'u-kg', name: 'Kg', uqc: 'KGS', decimals: 3 },
    { id: 'u-mtr', name: 'Metre', uqc: 'MTR', decimals: 2 },
    { id: 'u-box', name: 'Box', uqc: 'BOX', decimals: 0, baseUnit: 'Nos', factor: 12 },
    { id: 'u-carton', name: 'Carton', uqc: 'CTN', decimals: 0, baseUnit: 'Box', factor: 6 },
    { id: 'u-case', name: 'Case', uqc: 'BOX', decimals: 0, baseUnit: 'Pallet', factor: 4 },
    { id: 'u-pallet', name: 'Pallet', uqc: 'BOX', decimals: 0, baseUnit: 'Case', factor: 2 },
    { id: 'u-odd', name: 'Drum', uqc: 'DRM', decimals: 2, baseUnit: 'Kg', factor: 0 },
  ];
}

function item(patch: Partial<StockItem> = {}): StockItem {
  return {
    id: 'stk-1',
    name: 'Cotton shirt',
    sku: 'CS-1',
    hsn: '6205',
    unit: 'Nos',
    gstRate: 18,
    openingQty: 10,
    openingRate: 100,
    reorderLevel: 5,
    godown: 'Main godown',
    ...patch,
  };
}

function voucher(lines: VoucherLine[], patch: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-11-10',
    partyName: 'Mehta Garments',
    lines,
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: '2026-11-10T10:00:00.000Z',
    ...patch,
  };
}

describe('uqcFor and decimalsFor (P-025)', () => {
  it('reads the master, whatever case the bill line used', () => {
    const master = units();
    expect(uqcFor('Kg', master)).toBe('KGS');
    expect(uqcFor('kg', master)).toBe('KGS');
    expect(uqcFor(' Carton ', master)).toBe('CTN');
    expect(decimalsFor('carton', master)).toBe(0);
    expect(decimalsFor('Kg', master)).toBe(3);
  });

  it('falls back to the built-in list when the company has no master row', () => {
    // A workspace saved before the unit master exists must print the same return it did before.
    expect(uqcFor('Kg', [])).toBe('KGS');
    expect(uqcFor('Roll', undefined)).toBe('ROL');
    expect(decimalsFor('Litre')).toBe(2);
    expect(decimalsFor('Nos')).toBe(0);
  });

  it('keeps an unknown unit as the word itself rather than an empty UQC column', () => {
    expect(uqcFor('Bundles', [])).toBe('BUNDLES');
    expect(uqcFor('', [])).toBe('NOS');
    expect(decimalsFor('Bundles', [])).toBe(0);
  });

  it('caps decimals at what a quantity box can hold', () => {
    const master = [{ id: 'x', name: 'Carat', uqc: 'GMS', decimals: 9 }];
    expect(decimalsFor('Carat', master)).toBe(4);
  });
});

describe('GST_UNIT_CODES (P-025)', () => {
  it('carries the portal spellings, not the words we would have chosen', () => {
    // einvoice1.gst.gov.in → Master Codes → UQC Codes. These six are the ones a return rejects
    // when a developer types the human abbreviation instead of the code.
    expect(GST_UNIT_CODES.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(['KGS', 'GMS', 'MTS', 'CMS', 'SQF', 'YDS', 'CTN']),
    );
    expect(isKnownUqc('KGS')).toBe(true);
    expect(isKnownUqc('kg')).toBe(false); // the bare abbreviation is not a UQC
    expect(isKnownUqc('GRM')).toBe(false);
    expect(isKnownUqc('RUN')).toBe(false); // running metres has to go out as MTR or OTH
    expect(isKnownUqc(' BBL ')).toBe(false);
  });

  it('is a clean, unique, labelled table', () => {
    const codes = GST_UNIT_CODES.map((entry) => entry.code);
    expect(codes).toEqual([...new Set(codes)]);
    expect(codes.every((code) => /^[A-Z]{3}$/.test(code))).toBe(true);
    expect(GST_UNIT_CODES.every((entry) => entry.label.trim().length > 1)).toBe(true);
    expect(uqcLabel('kgs')).toBe('Kilograms');
    expect(uqcLabel('XX')).toBe('');
  });

  it('covers every code the built-in master ships with', () => {
    defaultUnits().forEach((unit) => {
      expect(isKnownUqc(unit.uqc)).toBe(true);
    });
  });
});

describe('formatQuantity', () => {
  it('shows a tenth of a gram differently from a hundred numbers', () => {
    const master = units();
    expect(formatQuantity(2, 'Nos', master)).toBe('2');
    expect(formatQuantity(2.5, 'Kg', master)).toBe('2.500');
    expect(formatQuantity(2.5, 'Carton', master)).toBe('3');
    expect(formatQuantity(2, 'Unknown', [])).toBe('2');
  });
});

describe('toBase and fromBase (P-158)', () => {
  it('walks a compound unit down to the unit at the bottom', () => {
    const master = units();
    expect(toBase('Box', 1, master)).toBe(12);
    expect(toBase('Carton', 3, master)).toBe(216); // 3 × 6 boxes × 12 numbers
    expect(toBase('Nos', 5, master)).toBe(5);
    expect(fromBase('Carton', 216, master)).toBe(3);
    expect(fromBase('Nos', 5, master)).toBe(5);
  });

  it('refuses a circular definition without looping', () => {
    const master = units();
    expect(toBase('Case', 2, master)).toBe(2);
    expect(toBase('Pallet', 2, master)).toBe(2);
    const self = [{ id: 'a', name: 'Set', uqc: 'SET', decimals: 0, baseUnit: 'Set', factor: 3 }];
    expect(toBase('Set', 4, self)).toBe(4);
  });

  it('leaves a broken factor alone instead of zeroing the stock figure', () => {
    expect(toBase('Drum', 5, units())).toBe(5);
  });

  it('tolerates a missing master and a non-numeric quantity', () => {
    expect(toBase('Box', 2, [])).toBe(2);
    expect(toBase('Box', Number.NaN, units())).toBe(0);
  });
});

describe('unitNameOptions', () => {
  it('offers the master when there is one and the old seven when there is not', () => {
    expect(unitNameOptions([])).toEqual(['Nos', 'Pcs', 'Kg', 'Metre', 'Litre', 'Box', 'Roll']);
    expect(unitNameOptions(units())).toEqual([
      'Nos',
      'Kg',
      'Metre',
      'Box',
      'Carton',
      'Case',
      'Pallet',
      'Drum',
    ]);
    expect(unitNameOptions(undefined)).toEqual(expect.arrayContaining(['Nos']));
  });
});

describe('unitErrors (P-025)', () => {
  const master = units();

  it('needs a name, and a name nobody else already has', () => {
    expect(unitErrors({ name: '  ' }, master)).toHaveLength(1);
    expect(unitErrors({ name: 'box' }, master)[0]).toContain('already called');
    expect(unitErrors({ name: 'Box', uqc: 'BOX', decimals: 0 }, master, 'u-box')).toEqual([]);
  });

  it('needs a GST unit code the portal will accept', () => {
    expect(unitErrors({ name: 'Bundle', uqc: '' }, master)).toContain(
      'Every unit needs the GST unit code a return prints, such as NOS or KGS.',
    );
    expect(unitErrors({ name: 'Bundle', uqc: 'BNDL' }, master)[0]).toContain('not on the GST unit-code list');
    expect(unitErrors({ name: 'Bundle', uqc: 'bag' }, master)).toEqual([]);
  });

  it('will not define a unit in itself or in a unit that does not exist', () => {
    expect(unitErrors({ name: 'Box', uqc: 'BOX', decimals: 0, baseUnit: 'Box', factor: 12 }, master, 'u-box')).toContain(
      '"Box" cannot be defined in itself.',
    );
    const errors = unitErrors({ name: 'Skip', uqc: 'BOX', decimals: 0, baseUnit: 'Pallett', factor: 4 }, master);
    expect(errors[0]).toContain('There is no unit called "Pallett"');
  });

  it('needs how many of the base unit one compound unit holds', () => {
    expect(
      unitErrors({ name: 'Skip', uqc: 'BOX', decimals: 0, baseUnit: 'Pallet', factor: 0 }, master),
    ).toContain('A compound unit needs how many of the base unit one of it holds.');
    expect(unitErrors({ name: 'Kg', uqc: 'KGS', decimals: 7 }, master)).toContain(
      'Decimal places are a whole number between 0 and 4.',
    );
  });
});

describe('unitUsage', () => {
  it('counts the item masters and the live vouchers that name a unit', () => {
    const items = [
      item({ id: 'a', unit: 'box' }),
      item({ id: 'b', unit: 'Nos', orderUnit: 'Box', orderFactor: 12 }),
      item({ id: 'c', unit: 'Kg' }),
    ];
    const vouchers = [
      voucher([{ ledgerName: 'Cotton shirt', taxable: 1000, gstRate: 18, quantity: 2, unit: 'Box' }]),
      voucher(
        [{ ledgerName: 'Cotton shirt', taxable: 500, gstRate: 18, quantity: 1, unit: 'Box' }],
        { id: 'v-optional', deleted: true },
      ),
      voucher([{ ledgerName: 'Cotton shirt', taxable: 500, gstRate: 18, quantity: 1, unit: 'Nos' }]),
    ];
    expect(unitUsage(items, vouchers, 'Box')).toEqual({ items: 2, vouchers: 1 });
    expect(unitUsage(items, vouchers, 'Nos')).toEqual({ items: 1, vouchers: 1 });
    expect(unitUsage(items, vouchers, 'Kg')).toEqual({ items: 1, vouchers: 0 });
    expect(unitUsage(items, vouchers, 'Litre')).toEqual({ items: 0, vouchers: 0 });
  });
});

describe('order units on the item master (P-158)', () => {
  const carton = item({ orderUnit: 'Carton', orderFactor: 24, unit: 'Nos' });

  it('converts a quantity typed in the supplier unit', () => {
    expect(orderToBase(carton, 3)).toBe(72);
    expect(baseToOrder(carton, 72)).toBe(3);
    expect(orderRateToBase(carton, 480)).toBe(20);
  });

  it('leaves an item with no order unit exactly as typed', () => {
    const plain = item();
    expect(orderToBase(plain, 7)).toBe(7);
    expect(baseToOrder(plain, 7)).toBe(7);
    expect(orderRateToBase(plain, 100)).toBe(100);
  });

  it('does not divide by a factor someone typed as zero', () => {
    const broken = item({ orderUnit: 'Carton', orderFactor: 0 });
    expect(orderToBase(broken, 3)).toBe(3);
    expect(baseToOrder(broken, 72)).toBe(72);
    expect(orderRateToBase(broken, 480)).toBe(480);
  });
});

describe('orderLineToStock (P-158)', () => {
  const items = [item({ id: 'stk-1', name: 'Cotton shirt', unit: 'Nos', orderUnit: 'Carton', orderFactor: 24 })];
  // 12 cartons at 480 each is the order the supplier quoted.
  const orderLine: VoucherLine = {
    ledgerName: 'Cotton shirt',
    taxable: 5760,
    gstRate: 18,
    stockItemId: 'stk-1',
    quantity: 12,
    rate: 480,
    unit: 'Carton',
    hsn: '6205',
  };

  it('re-expresses the billed line in the unit the shelf counts, keeping the amount', () => {
    const line = orderLineToStock(items, orderLine);
    expect(line.quantity).toBe(288);
    expect(line.unit).toBe('Nos');
    expect(line.taxable).toBe(5760);
    expect(line.rate).toBe(20);
  });

  it('leaves a line already in the stock unit untouched', () => {
    const line = orderLineToStock(items, { ...orderLine, unit: 'Nos', quantity: 288, rate: 20 });
    expect(line.quantity).toBe(288);
    expect(line.rate).toBe(20);
  });

  it('leaves an item with no order unit untouched', () => {
    const line = orderLineToStock(
      [item({ orderUnit: undefined, orderFactor: undefined })],
      { ...orderLine, unit: 'Carton' },
    );
    expect(line.unit).toBe('Carton');
    expect(line.quantity).toBe(12);
  });

  it('matches the item by name when the line carries no item id', () => {
    const line = orderLineToStock(items, { ...orderLine, stockItemId: undefined });
    expect(line.quantity).toBe(288);
    expect(line.unit).toBe('Nos');
  });

  it('is harmless on a service line with no item at all', () => {
    const line = orderLineToStock(items, { ledgerName: 'Freight', taxable: 900, gstRate: 5, unit: undefined });
    expect(line.taxable).toBe(900);
    expect(line.quantity).toBeUndefined();
  });
});

describe('attribute groups (P-166)', () => {
  const size: AttributeDimension = { id: 'd-size', name: 'Size', values: ['38', '40', '42'] };
  const brand: AttributeDimension = { id: 'd-brand', name: 'Brand', values: ['Nexora', 'Kanchi'] };
  const dimensions = [size, brand];
  const items = [
    item({ id: 'i-1', name: 'Shirt M', attributes: { Size: '40', Brand: 'Nexora' } }),
    item({ id: 'i-2', name: 'Shirt L', attributes: { size: '42', Brand: 'Nexora' } }),
    item({ id: 'i-3', name: 'Saree', attributes: { Size: '40', Brand: 'Kanchi' } }),
    item({ id: 'i-4', name: 'Loose thread', unit: 'Metre' }),
  ];

  it('reads an answer across spellings of the group name', () => {
    expect(attributeValueFor(items[1], size)).toBe('42');
    expect(attributeValueFor(items[3], size)).toBe('');
    expect(attributeSummary(items[0], dimensions)).toBe('40 · Nexora');
  });

  it('filters a pick list on every chosen dimension at once', () => {
    expect(filterByAttributes(items, dimensions, {}).map((row) => row.id)).toEqual([
      'i-1',
      'i-2',
      'i-3',
      'i-4',
    ]);
    expect(filterByAttributes(items, dimensions, { Size: '40' }).map((row) => row.id)).toEqual([
      'i-1',
      'i-3',
    ]);
    expect(
      filterByAttributes(items, dimensions, { Size: '40', Brand: 'Nexora' }).map((row) => row.id),
    ).toEqual(['i-1']);
    expect(filterByAttributes(items, dimensions, { Size: '  ' }).map((row) => row.id)).toEqual([
      'i-1',
      'i-2',
      'i-3',
      'i-4',
    ]);
  });

  it('lists only the values the firm has actually used, most used first', () => {
    expect(usedAttributeValues(items, size)).toEqual([
      { value: '40', items: 2 },
      { value: '42', items: 1 },
    ]);
    expect(usedAttributeValues(items, brand)).toEqual([
      { value: 'Nexora', items: 2 },
      { value: 'Kanchi', items: 1 },
    ]);
    expect(usedAttributeValues([items[3]], size)).toEqual([]);
  });

  it('needs a name nobody uses and a value list worth offering', () => {
    expect(dimensionErrors({ name: '' }, dimensions)).toHaveLength(1);
    expect(dimensionErrors({ name: 'size', values: ['X'] }, dimensions)[0]).toContain(
      'already called "size"',
    );
    expect(dimensionErrors({ name: 'Gauge', values: [] }, dimensions)).toContain(
      'Give the group at least one value, or the item screen has nothing to offer.',
    );
    expect(dimensionErrors({ name: 'Gauge', values: ['18', ' 18 '] }, dimensions)).toContain(
      'Two values in this group are the same word spelled twice.',
    );
    expect(dimensionErrors({ name: 'Gauge', values: ['18', '20'] }, dimensions)).toEqual([]);
    expect(dimensionErrors({ name: 'Size', values: ['38'] }, dimensions, 'd-size')).toEqual([]);
  });
});

describe('defaultUnits', () => {
  it('seeds the statutory code and the pack conversions a trading firm keeps', () => {
    const master = defaultUnits();
    expect(findUnit(master, 'dozen')?.uqc).toBe('DOZ');
    expect(toBase('Dozen', 2, master)).toBe(24);
    expect(toBase('Roll', 1, master)).toBe(100);
    expect(master.every((unit) => unit.id.startsWith('unit'))).toBe(true);
  });
});
