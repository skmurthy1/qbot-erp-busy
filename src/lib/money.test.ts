import { afterEach, describe, expect, it } from 'vitest';
import type { ISODate } from '@/types/admin';
import type { CurrencyMaster, Voucher } from '@/types/erp';
import { emptyDataset, normalizeDataset } from './dataset';
import {
  baseCurrencyOf,
  currencySymbol,
  isForeign,
  rateOn,
  validateRateInput,
} from './fx';
import { formatINR, formatINRDecimal, moneyBase, setMoneyBase } from './money';
import { reducer } from '@/state/reducer';
import { datasetFor } from '@/state/selectors';
import { createSeedState } from '@/services/seed';

/**
 * P-007 — one company, one base currency.
 *
 * The config has always carried `baseCurrency` and `amountDecimals`; until this pass the screens
 * ignored both and printed rupees. These cases pin the three places the pair now acts: the money
 * formatters every screen calls, the forex curve (which quotes against the base), and the F12
 * write that may only move the base while the books are empty.
 */

const TODAY = '2026-11-25' as ISODate;

afterEach(() => {
  // The formatter is module state; every case starts from the rupee.
  setMoneyBase('INR', 2);
});

function voucher(over: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: TODAY,
    partyName: 'Coastal Exports LLC',
    lines: [],
    subtotal: 1000,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 1000,
    createdAt: '2026-11-25T09:00:00.000Z',
    ...over,
  } as Voucher;
}

function store(dataset = emptyDataset(TODAY)) {
  const seed = createSeedState(TODAY);
  const clientId = seed.clients[0]!.id;
  return { clientId, state: { ...seed, erpData: { ...seed.erpData, [clientId]: dataset } } };
}

const dataOf = (state: ReturnType<typeof createSeedState>, clientId: string) => state.erpData[clientId]!;

describe('the money formatter follows the company', () => {
  it('prints the code it was given, at the decimals it was given', () => {
    setMoneyBase('USD', 2);
    expect(moneyBase()).toEqual({ code: 'USD', decimals: 2 });
    expect(formatINRDecimal(1234.56)).toBe('$1,234.56');
    expect(formatINR(1234.56)).toBe('$1,235');
  });

  it('accepts the code in any case and clamps the decimals to zero…three', () => {
    setMoneyBase('gbp', 9);
    expect(moneyBase()).toEqual({ code: 'GBP', decimals: 3 });
    expect(formatINRDecimal(1)).toBe('£1.000');

    setMoneyBase('', -4);
    expect(moneyBase()).toEqual({ code: 'INR', decimals: 0 });
    expect(formatINR(1234.56)).toBe('₹1,235');
  });

  it('hands back a copy, so a screen cannot change the base by accident', () => {
    setMoneyBase('USD', 2);
    const held = moneyBase();
    held.code = 'EUR';
    expect(moneyBase().code).toBe('USD');
  });
});

describe('the dataset installs the base before a screen reads it', () => {
  it('sets the formatter from the company config and repairs an unusable pair', () => {
    const dataset = {
      ...emptyDataset(TODAY),
      config: { ...emptyDataset(TODAY).config, baseCurrency: 'GBP', amountDecimals: 0 },
    };
    const { clientId, state } = store(dataset);
    const read = datasetFor(state, clientId);
    expect(read.config.baseCurrency).toBe('GBP');
    expect(moneyBase()).toEqual({ code: 'GBP', decimals: 0 });
    expect(formatINRDecimal(1234.5)).toBe('£1,235');
  });

  it('falls back to the rupee for a code outside the catalogue and caps the decimals', () => {
    const normalized = normalizeDataset({
      ...emptyDataset(TODAY),
      config: { ...emptyDataset(TODAY).config, baseCurrency: 'zzz', amountDecimals: 9 },
    });
    expect(normalized.config.baseCurrency).toBe('INR');
    expect(normalized.config.amountDecimals).toBe(3);
  });

  it('keeps the base in the currency list a picker reads', () => {
    const onlyDollar: CurrencyMaster[] = [{ code: 'USD', name: 'US Dollar', symbol: '$' }];
    const normalized = normalizeDataset({
      ...emptyDataset(TODAY),
      currencies: onlyDollar,
      config: { ...emptyDataset(TODAY).config, baseCurrency: 'AED' },
    });
    expect(normalized.currencies[0]?.code).toBe('AED');
    expect(normalized.currencies.some((entry) => entry.code === 'USD')).toBe(true);
  });
});

describe('the forex curve quotes against the base', () => {
  it('reads the base from the config, not from a constant', () => {
    expect(baseCurrencyOf({})).toBe('INR');
    expect(baseCurrencyOf({ config: { baseCurrency: ' usd ' } })).toBe('USD');
    expect(currencySymbol('aed').trim()).toBe('AED');
    expect(currencySymbol('ZZZ').trim()).toBe('ZZZ');
  });

  it('treats the configured base as rate one and a foreign code as needing the curve', () => {
    const dirhams = { fxRates: [], config: { baseCurrency: 'AED' } };
    expect(rateOn(dirhams, 'AED', TODAY)).toEqual({ rate: 1, asOf: TODAY, fallback: false });
    expect(rateOn(dirhams, 'INR', TODAY)).toBeNull();
  });

  it('decides foreignness against the base it is told', () => {
    const bill = voucher({ currency: { code: 'USD', rate: 84.45, foreignAmount: 100 } });
    expect(isForeign(bill, 'USD')).toBe(false);
    expect(isForeign(bill, 'INR')).toBe(true);
    expect(isForeign(bill)).toBe(true);
  });

  it('will not publish a rate for the base itself', () => {
    expect(validateRateInput({ code: 'AED', date: '2026-11-25', rate: 1 }, 'AED')).toEqual({
      ok: false,
      error: 'base_currency_rate',
    });
    expect(validateRateInput({ code: 'INR', date: '2026-11-25', rate: 0.232 }, 'AED')).toEqual({
      ok: true,
      code: 'INR',
      date: '2026-11-25',
      rate: 0.232,
    });
  });
});

describe('the base may only move while the books are empty', () => {
  it('moves the base on an empty company and clears the curve quoted in the old base', () => {
    const { clientId, state } = store();
    expect(dataOf(state, clientId).fxRates.length).toBeGreaterThan(0);

    const next = reducer(state, {
      type: 'config/set',
      clientId,
      patch: { baseCurrency: 'aed' },
      actor: 'Owner',
    });
    const saved = dataOf(next, clientId);
    expect(saved.config.baseCurrency).toBe('AED');
    expect(saved.fxRates).toEqual([]);
    expect(saved.audit[0]?.action).toBe('Configuration changed');
    expect(saved.audit[0]?.detail).toContain('rate curve was cleared');
  });

  it('refuses to relabel the base once vouchers exist', () => {
    const { clientId, state } = store({ ...emptyDataset(TODAY), vouchers: [voucher()] });
    expect(
      reducer(state, { type: 'config/set', clientId, patch: { baseCurrency: 'AED' }, actor: 'Owner' }),
    ).toBe(state);
  });

  it('refuses to relabel the base once an opening balance is carried', () => {
    const withOpening = emptyDataset(TODAY);
    withOpening.accounts = withOpening.accounts.map((account, index) =>
      index === 0 ? { ...account, openingBalance: 50000 } : account,
    );
    const { clientId, state } = store(withOpening);
    expect(
      reducer(state, { type: 'config/set', clientId, patch: { baseCurrency: 'AED' }, actor: 'Owner' }),
    ).toBe(state);
  });

  it('refuses a code outside the catalogue and keeps a whole-number decimal policy', () => {
    const { clientId, state } = store();
    expect(
      reducer(state, { type: 'config/set', clientId, patch: { baseCurrency: 'ZWL' }, actor: 'Owner' }),
    ).toBe(state);

    const next = reducer(state, {
      type: 'config/set',
      clientId,
      patch: { amountDecimals: 0 },
      actor: 'Owner',
    });
    expect(dataOf(next, clientId).config.amountDecimals).toBe(0);
    expect(
      reducer(next, { type: 'config/set', clientId, patch: { amountDecimals: 9 }, actor: 'Owner' }),
    ).toBe(next);
  });
});
