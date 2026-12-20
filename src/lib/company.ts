import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpDataset, ErpPeriod } from '@/types/erp';
import { gstinError } from './accountMaster';
import { addDays, financialYearLabel, parseISODate, toISODate } from './date';
import { INDIAN_STATES } from './states';

/** A short code the F3 list can print: letters and digits, no spaces. */
export function normalizeCompanyCode(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

/**
 * The code a company name suggests: the initials of its first words, or the first
 * letters of a one-word name, then a number until it is free inside the account.
 */
export function suggestCompanyCode(name: string, taken: string[]): string {
  const words = (name.toUpperCase().match(/[A-Z0-9]+/g) ?? []).filter(Boolean);
  const base =
    words.length >= 2
      ? words
          .slice(0, 3)
          .map((word) => word[0])
          .join('')
      : (words[0] ?? 'CO').slice(0, 3);
  const used = new Set(taken.map((code) => normalizeCompanyCode(code)));
  let candidate = base || 'CO';
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 4)}${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function companyCodeProblem(code: string, taken: string[]): string | null {
  const value = normalizeCompanyCode(code);
  if (!value) return 'Enter a short code.';
  if (value.length < 2) return 'A short code is at least two characters.';
  if (taken.some((entry) => normalizeCompanyCode(entry) === value)) {
    return `${value} is already used by another company.`;
  }
  return null;
}

/** The FY start the form opens on: 1 April of the current financial year. */
export function defaultFinancialYearStart(today: ISODate): ISODate {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return `${month >= 4 ? year : year - 1}-04-01`;
}

/** A year that starts on `start` and ends the day before the same date next year. */
export function periodFromFinancialYear(start: ISODate): ErpPeriod {
  const next = parseISODate(start);
  next.setUTCFullYear(next.getUTCFullYear() + 1);
  return {
    from: start,
    to: addDays(toISODate(next), -1),
    label: `FY ${financialYearLabel(start)}`,
  };
}

const PAN_SHAPE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/**
 * A firm that signed up before the check-digit rule may carry a GSTIN that no
 * longer validates. It stays acceptable while untouched so its other profile
 * details can still be saved; any new or edited GSTIN gets the strict check.
 */
export function profileGstinError(input: string, saved: string): string | null {
  const value = input.trim().toUpperCase();
  if (value === saved.trim().toUpperCase()) return null;
  return gstinError(input);
}

export function normalizePan(input: string): string {
  return input.trim().toUpperCase();
}

/** Blank is allowed for a firm without a PAN; anything typed must look like a PAN. */
export function panError(input: string): string | null {
  const value = input.trim().toUpperCase();
  if (!value || PAN_SHAPE.test(value)) return null;
  return 'PAN must be 10 characters: five letters, four digits, then one letter (e.g. AAPFU0939F).';
}

/** The financial years the Books year picker offers: the current one, past years, then the years ahead. */
export function financialYearChoices(
  today: ISODate,
  selectedStart?: ISODate,
): { start: ISODate; label: string }[] {
  const current = Number(defaultFinancialYearStart(today).slice(0, 4));
  const years: number[] = [current];
  for (let year = current - 1; year >= current - 10; year -= 1) years.push(year);
  for (let year = current + 1; year <= current + 4; year += 1) years.push(year);
  const starts: ISODate[] = years.map((year) => `${year}-04-01` as ISODate);
  if (selectedStart && /^\d{4}-\d{2}-\d{2}$/.test(selectedStart) && !starts.includes(selectedStart)) {
    starts.unshift(selectedStart);
  }
  return starts.map((start) => ({ start, label: periodFromFinancialYear(start).label }));
}

/** The company's address as one line for letterheads, from whatever profile parts are filled. */
export function companyAddressLine(
  client: Pick<TenantClient, 'address' | 'addressLine2' | 'city' | 'pincode' | 'stateCode'>,
): string {
  const state = INDIAN_STATES.find((entry) => entry.code === client.stateCode)?.name ?? '';
  const statePin = [state, client.pincode?.trim()].filter(Boolean).join(' ');
  return [client.address?.trim(), client.addressLine2?.trim(), client.city?.trim(), statePin]
    .filter(Boolean)
    .join(', ');
}

/**
 * "Copy masters from the company that is open" copies the master data a firm would
 * otherwise retype — ledgers, items, units, godowns and the picker values — and
 * nothing transactional. The new company keeps its own system accounts and no
 * vouchers, so its books start empty while its masters are ready to use.
 */
export function copyMastersInto(target: ErpDataset, source: ErpDataset): ErpDataset {
  const systemAccounts = target.accounts.filter((account) => account.isSystem);
  const ownAccounts = source.accounts.filter((account) => !account.isSystem);
  return {
    ...target,
    accounts: [...systemAccounts, ...ownAccounts.map((account) => ({ ...account }))],
    stockItems: source.stockItems.map((item) => ({ ...item })),
    units: source.units.map((unit) => ({ ...unit })),
    godowns: source.godowns.map((godown) => ({ ...godown })),
    attributes: source.attributes.map((dimension) => ({ ...dimension })),
    masterLists: {
      ledgerGroups: (source.masterLists?.ledgerGroups ?? []).map((group) => ({ ...group })),
      itemGroups: [...(source.masterLists?.itemGroups ?? [])],
      taxCategories: [...(source.masterLists?.taxCategories ?? [])],
      priceLists: [...(source.masterLists?.priceLists ?? [])],
      dealerTypes: [...(source.masterLists?.dealerTypes ?? [])],
    },
  };
}
