import { describe, expect, it } from 'vitest';
import type { StockItem } from '@/types/erp';
import {
  EMPTY_ITEM_DRAFT,
  draftFromItem,
  hsnError,
  itemErrors,
  itemFromDraft,
  itemGroups,
  itemMatches,
  itemRateFor,
  lookupHsn,
  type ItemDraft,
} from './itemMaster';

const item = (patch: Partial<StockItem>): StockItem => ({
  id: 'item-1',
  name: 'Cotton greige fabric',
  sku: 'COTTON',
  hsn: '5208',
  unit: 'Metre',
  gstRate: 5,
  openingQty: 100,
  openingRate: 120,
  openingValue: 12000,
  reorderLevel: 10,
  godown: 'Main godown',
  ...patch,
});

const draft = (patch: Partial<ItemDraft>): ItemDraft => ({ ...EMPTY_ITEM_DRAFT, ...patch });

describe('hsnError', () => {
  it('accepts a blank code and the three GST lengths', () => {
    expect(hsnError('')).toBeNull();
    expect(hsnError('5208')).toBeNull();
    expect(hsnError('520811')).toBeNull();
    expect(hsnError('52081100')).toBeNull();
  });

  it('rejects letters and lengths GST does not use', () => {
    expect(hsnError('52A8')).toBe('HSN / SAC is digits only.');
    expect(hsnError('52')).toBe('HSN / SAC is 4, 6 or 8 digits under GST.');
    expect(hsnError('52081')).toBe('HSN / SAC is 4, 6 or 8 digits under GST.');
  });
});

describe('lookupHsn', () => {
  it('checks codes and descriptions offline, capped at six rows', () => {
    expect(lookupHsn('5208')).toEqual([{ code: '5208', label: 'Woven fabrics of cotton' }]);
    expect(lookupHsn('fabric').map((row) => row.code)).toContain('5208');
    expect(lookupHsn('').length).toBe(6);
  });
});

describe('itemFromDraft', () => {
  it('turns typed boxes into the stored item and drops blank optionals', () => {
    const built = itemFromDraft(
      draft({
        name: '  Cotton greige fabric ',
        sku: ' gf-01 ',
        hsn: ' 5208 ',
        unit: 'Metre',
        gstRate: '5',
        openingQty: '100',
        openingRate: '120',
        openingValue: '12000',
        salesPrice: '199.456',
        aliasesText: 'Grey cloth, Lot fabric, ',
        optionalFields: [
          { label: ' Count ', value: ' 40s ' },
          { label: '', value: 'orphan' },
        ],
      }),
    );

    expect(built.name).toBe('Cotton greige fabric');
    expect(built.sku).toBe('GF-01');
    expect(built.hsn).toBe('5208');
    expect(built.gstRate).toBe(5);
    expect(built.openingValue).toBe(12000);
    expect(built.salesPrice).toBe(199.46);
    expect(built.purchasePrice).toBeUndefined();
    expect(built.aliases).toEqual(['Grey cloth', 'Lot fabric']);
    expect(built.optionalFields).toEqual([{ label: 'Count', value: '40s' }]);
    expect(built.description).toBeUndefined();
  });

  it('derives a SKU and falls back for a blank HSN', () => {
    const built = itemFromDraft(draft({ name: 'Rice bag', hsn: '' }));
    expect(built.sku).toBe('RICE B');
    expect(built.hsn).toBe('0000');
    expect(built.salesAccount).toBe('Not reqd.');
  });

  it('keeps the GST category the operator chose', () => {
    expect(itemFromDraft(draft({ name: 'AMC', gstCategory: 'SAC', hsn: '9983' })).gstCategory).toBe(
      'SAC',
    );
    expect(itemFromDraft(draft({ name: 'Shirt', gstCategory: 'HSN' })).gstCategory).toBe('HSN');
  });

  it('keeps the packaging conversion only when a package is named', () => {
    expect(
      itemFromDraft(draft({ name: 'Boxed', packagingUnit: 'Box', conversionFactor: '12' })),
    ).toMatchObject({ packagingUnit: 'Box', conversionFactor: 12, orderUnit: 'Box', orderFactor: 12 });
    const loose = itemFromDraft(draft({ name: 'Loose', packagingUnit: '', conversionFactor: '12' }));
    expect(loose.packagingUnit).toBeUndefined();
    expect(loose.conversionFactor).toBeUndefined();
  });
});

describe('draftFromItem', () => {
  it('round-trips the fields the editor shows', () => {
    const source = item({
      alias: 'Grey cloth',
      itemGroup: 'Fabric',
      description: '40s combed cotton',
      taxCategory: 'GST 5%',
      salesPrice: 199,
      purchasePrice: 150,
      mrp: 249,
      batchWise: true,
      notes: 'Buy in winter',
      aliases: ['Grey cloth', 'Lot fabric'],
    });
    const again = itemFromDraft(draftFromItem(source));

    expect(again.name).toBe(source.name);
    expect(again.alias).toBe('Grey cloth');
    expect(again.itemGroup).toBe('Fabric');
    expect(again.description).toBe('40s combed cotton');
    expect(again.salesPrice).toBe(199);
    expect(again.purchasePrice).toBe(150);
    expect(again.batchWise).toBe(true);
    expect(again.aliases).toEqual(['Grey cloth', 'Lot fabric']);
  });

  it('reads the category off old items from their code', () => {
    expect(draftFromItem(item({ hsn: '9983' })).gstCategory).toBe('SAC');
    expect(draftFromItem(item({ hsn: '5208' })).gstCategory).toBe('HSN');
    expect(draftFromItem(item({ hsn: '9983', gstCategory: 'HSN' })).gstCategory).toBe('HSN');
  });
});

describe('itemErrors', () => {
  const existing = [{ id: 'item-1', name: 'Cotton greige fabric' }];

  it('lets a complete draft through', () => {
    expect(itemErrors(draft({ name: 'Silk scarf', hsn: '5208' }), existing)).toEqual([]);
  });

  it('requires a name and refuses a duplicate, ignoring the row being altered', () => {
    expect(itemErrors(draft({ name: '  ' }), existing)).toContain('Item name is required.');
    expect(
      itemErrors(draft({ name: 'cotton GREIGE fabric' }), existing),
    ).toContain('A stock item with this name already exists.');
    expect(
      itemErrors(draft({ id: 'item-1', name: 'Cotton greige fabric' }), existing),
    ).toEqual([]);
  });

  it('checks HSN, GST rate and the numeric boxes', () => {
    const problems = itemErrors(
      draft({ name: 'X', hsn: '12', gstRate: '40', openingQty: 'ten', mrp: '-5' }),
      [],
    );
    expect(problems).toContain('HSN / SAC is 4, 6 or 8 digits under GST.');
    expect(problems).toContain('GST rate is between 0 and 28%.');
    expect(problems).toContain('Opening stock qty must be a number.');
    expect(problems).toContain('M.R.P. must be a number.');
  });

  it('caps discounts at 100% and ties the conversion factor to a package', () => {
    expect(itemErrors(draft({ name: 'X', saleDiscount: '120' }), [])).toContain(
      'Sale discount cannot exceed 100.',
    );
    expect(itemErrors(draft({ name: 'X', conversionFactor: '12' }), [])).toContain(
      'A conversion factor needs a packaging unit.',
    );
    expect(
      itemErrors(draft({ name: 'X', packagingUnit: 'Box', conversionFactor: '0' }), []),
    ).toContain('Conversion factor must be greater than zero.');
  });

  it('keeps expiry and author counts whole and bounded', () => {
    expect(itemErrors(draft({ name: 'X', expiryDays: '4000' }), [])).toContain(
      'Expiry days cannot exceed 3650.',
    );
    expect(itemErrors(draft({ name: 'X', authorCount: '2.5' }), [])).toContain(
      'Total no. of authors must be a whole number.',
    );
  });
});

describe('itemRateFor', () => {
  it('uses the price for the voucher type, falling back to the opening rate', () => {
    expect(itemRateFor(item({ salesPrice: 199, purchasePrice: 150 }), 'sales')).toBe(199);
    expect(itemRateFor(item({ salesPrice: 199, purchasePrice: 150 }), 'purchase')).toBe(150);
    expect(itemRateFor(item({ salesPrice: undefined }), 'sales')).toBe(120);
  });

  it('takes GST out of a tax-inclusive price', () => {
    expect(
      itemRateFor(item({ salesPrice: 118, gstRate: 18, taxInclusiveSale: true }), 'sales'),
    ).toBe(100);
    expect(
      itemRateFor(item({ purchasePrice: 105, gstRate: 5, taxInclusivePurchase: true }), 'purchase'),
    ).toBe(100);
  });
});

describe('itemGroups and itemMatches', () => {
  it('lists distinct groups sorted', () => {
    expect(
      itemGroups([
        item({ itemGroup: 'Fabric' }),
        item({ id: '2', itemGroup: 'Garments' }),
        item({ id: '3', itemGroup: 'Fabric' }),
        item({ id: '4' }),
      ]),
    ).toEqual(['Fabric', 'Garments']);
  });

  it('finds an item by any searchable field', () => {
    const row = item({
      alias: 'Grey cloth',
      aliases: ['Greige cloth', 'Lot fabric'],
      itemGroup: 'Fabric',
      description: '40s count',
    });
    expect(itemMatches(row, '')).toBe(true);
    expect(itemMatches(row, 'greige')).toBe(true);
    expect(itemMatches(row, 'lot fabric')).toBe(true);
    expect(itemMatches(row, '5208')).toBe(true);
    expect(itemMatches(row, '40s')).toBe(true);
    expect(itemMatches(row, 'silk')).toBe(false);
  });
});
