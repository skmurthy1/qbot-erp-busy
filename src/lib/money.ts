/**
 * P-007 — the books of a company are kept in one currency, and every amount on the screens is
 * formatted in that currency and at that many decimal places. `formatINR` keeps its name because
 * most of the app calls it, but the symbol, the grouping and the decimals come from the active
 * company's configuration, which `datasetFor` installs before a screen renders.
 */

interface MoneyState {
  code: string;
  decimals: number;
}

const DEFAULT_STATE: MoneyState = { code: 'INR', decimals: 2 };

let current: MoneyState = { ...DEFAULT_STATE };
let whole = makeWhole(current.code);
let decimal = makeDecimal(current.code, current.decimals);

/** Indian grouping for the rupee; the other catalogues use their ordinary grouping. */
function localeFor(code: string): string {
  switch (code) {
    case 'INR':
      return 'en-IN';
    case 'AED':
      return 'en-AE';
    case 'GBP':
      return 'en-GB';
    case 'EUR':
      return 'en-IE';
    default:
      return 'en-US';
  }
}

function makeWhole(code: string): Intl.NumberFormat {
  return new Intl.NumberFormat(localeFor(code), {
    style: 'currency',
    currency: code,
    maximumFractionDigits: 0,
  });
}

function makeDecimal(code: string, decimals: number): Intl.NumberFormat {
  return new Intl.NumberFormat(localeFor(code), {
    style: 'currency',
    currency: code,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/**
 * Install the active company's money settings. Called by the dataset selector on every read;
 * a no-op when nothing moved, so the formatters are rebuilt only when the company changes.
 */
export function setMoneyBase(code: string, decimals: number): void {
  const next = {
    code: (code || DEFAULT_STATE.code).toUpperCase(),
    decimals: Math.max(0, Math.min(3, Math.floor(Number(decimals) || 0))),
  };
  if (next.code === current.code && next.decimals === current.decimals) return;
  current = next;
  whole = makeWhole(next.code);
  decimal = makeDecimal(next.code, next.decimals);
}

export function moneyBase(): MoneyState {
  return { ...current };
}

export function formatINR(value: number): string {
  return whole.format(Number.isFinite(value) ? value : 0);
}

export function formatINRDecimal(value: number): string {
  return decimal.format(Number.isFinite(value) ? value : 0);
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function toNumber(value: string, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
