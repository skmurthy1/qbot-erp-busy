import type {
  AttributeDimension,
  CompanyConfig,
  CompanyFeatures,
  CostCentre,
  CurrencyMaster,
  ErpDataset,
  Godown,
  InterestScheme,
  LedgerAccount,
  PrintTemplate,
  StockItem,
  UnitOfMeasure,
  VoucherDefaultAllocation,
} from '@/types/erp';
import { uid } from './id';

/**
 * P-214 — reusing one company's masters in another.
 *
 * A CA who sets up a second company for the same family of clients retypes the same
 * fourteen ledgers, the same stock list and the same default entries. Tally answers that
 * with "select a company to copy masters from". Ours is deliberately narrower than a
 * company copy: no vouchers, no orders, no audit trail, no fiscal state. Only the masters
 * a firm would retypes by hand, and only the rows the target does not already hold.
 *
 * Two rules make this safe enough to run against a live company:
 *
 *  1. Identity is the name. A ledger, item, godown, cost centre, currency, unit, attribute
 *     group, scheme or sheet whose trimmed lower-case name already exists in the target is
 *     skipped, never merged and never renamed. Editing an existing master is the master
 *     screen's job.
 *  2. Money and account numbers stay behind. Opening balances and bank a/c details are
 *     dropped unless the operator asks for them by name, because the second company has
 *     its own bank and its own opening position.
 *
 * Ids are always regenerated, and cross-references (`stockItem.godown`,
 * `defaults.costCentreId`, `account.interestSchemeId`) are re-pointed by *name* against the
 * pool the target will hold after the clone — the row that was already there or the row
 * being added now. That is what keeps a cloned default entry from pointing at a cost centre
 * id that only ever existed in the source company.
 */

export type CloneTable =
  | 'godowns'
  | 'costCentres'
  | 'interestSchemes'
  | 'currencies'
  | 'units'
  | 'attributes'
  | 'accounts'
  | 'stockItems'
  | 'defaults'
  | 'printTemplates'
  | 'features'
  | 'config';

export interface CloneOption {
  table: CloneTable;
  label: string;
  note: string;
}

/** Offer order matters: the reference tables come before the rows that point at them. */
export const CLONE_TABLES: CloneOption[] = [
  { table: 'godowns', label: 'Godowns', note: 'Storage locations, including which one is primary.' },
  { table: 'costCentres', label: 'Cost centres', note: 'Project, branch and department heads.' },
  { table: 'interestSchemes', label: 'Interest schemes', note: 'Rate slabs used by loan and partner ledgers.' },
  { table: 'currencies', label: 'Currencies', note: 'The extra currencies the company trades in.' },
  // P-025 — both of these are read by the item master, so they have to land before it.
  { table: 'units', label: 'Units of measure', note: 'Unit name, GST UQC code, decimals and pack conversion.' },
  { table: 'attributes', label: 'Attribute groups', note: 'Brand / size / colour groups and the values each offers.' },
  { table: 'accounts', label: 'Ledger accounts', note: 'Parties, expenses, incomes, banks and asset heads.' },
  { table: 'stockItems', label: 'Stock items', note: 'Item masters with HSN, unit and GST rate.' },
  { table: 'defaults', label: 'Default entries', note: 'The Dr/Cr a voucher type starts with (P-072).' },
  { table: 'printTemplates', label: 'Print sheets', note: 'Saved invoice layouts, as editable copies.' },
  { table: 'features', label: 'F11 features', note: 'Which modules this company switches on.' },
  { table: 'config', label: 'F12 config', note: 'Entry mode, numbering and printing defaults.' },
];

export const ALL_CLONE_TABLES: CloneTable[] = CLONE_TABLES.map((row) => row.table);

export interface CloneSwitches {
  /** Copy opening balances on ledgers and opening stock on items. Off by default. */
  carryOpening: boolean;
  /** Copy bank account numbers, IFSC and cheque-book start. Off by default. */
  carryBank: boolean;
}

export const DEFAULT_CLONE_SWITCHES: CloneSwitches = { carryOpening: false, carryBank: false };

export interface CloneRow {
  table: CloneTable;
  label: string;
  /** Rows the source company holds for this table (a switch-set counts as one). */
  total: number;
  /** Rows the clone would add. */
  add: number;
  /** Rows skipped because the target already holds them. */
  skip: number;
}

export interface ClonePlan {
  rows: CloneRow[];
  addTotal: number;
  skipTotal: number;
  warnings: string[];
}

export interface CloneOutcome {
  dataset: ErpDataset;
  plan: ClonePlan;
}

/** Every candidate is judged against this key, so the preview and the write cannot drift. */
function nameKey(value: string): string {
  return value.trim().toLowerCase();
}

function row(table: CloneTable, total: number, add: number): CloneRow {
  const meta = CLONE_TABLES.find((option) => option.table === table);
  return { table, label: meta?.label ?? table, total, add, skip: total - add };
}

function differs(left: Record<string, unknown>, right: Record<string, unknown>): number {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  let count = 0;
  for (const key of keys) {
    if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) count += 1;
  }
  return count;
}

interface Diff {
  rows: CloneRow[];
  godowns: Godown[];
  costCentres: CostCentre[];
  interestSchemes: InterestScheme[];
  currencies: CurrencyMaster[];
  units: UnitOfMeasure[];
  attributes: AttributeDimension[];
  accounts: LedgerAccount[];
  stockItems: StockItem[];
  defaults: VoucherDefaultAllocation[];
  printTemplates: PrintTemplate[];
  features: CompanyFeatures | null;
  config: CompanyConfig | null;
  warnings: string[];
}

/**
 * Work out what a clone would carry, without writing anything. `planClone` reads the rows,
 * `applyClone` reads the lists — both from this single pass.
 */
function diffClone(
  source: ErpDataset,
  target: ErpDataset,
  tables: CloneTable[],
  switches: CloneSwitches,
  now: string,
): Diff {
  const picked = new Set(tables);
  const wants = (table: CloneTable) => picked.has(table);
  const out: Diff = {
    rows: [],
    godowns: [],
    costCentres: [],
    interestSchemes: [],
    currencies: [],
    units: [],
    attributes: [],
    accounts: [],
    stockItems: [],
    defaults: [],
    printTemplates: [],
    features: null,
    config: null,
    warnings: [],
  };
  const skip = (table: CloneTable) => {
    const meta = CLONE_TABLES.find((option) => option.table === table);
    out.rows.push({ table, label: meta?.label ?? table, total: 0, add: 0, skip: 0 });
  };

  // --- Godowns. Only the first new primary survives, so the target keeps exactly one. ---
  if (wants('godowns')) {
    let primaryTaken = target.godowns.some((godown) => godown.isPrimary);
    for (const godown of source.godowns) {
      if (target.godowns.some((candidate) => nameKey(candidate.name) === nameKey(godown.name))) continue;
      const isPrimary = Boolean(godown.isPrimary) && !primaryTaken;
      if (isPrimary) primaryTaken = true;
      out.godowns.push({ id: uid('god'), name: godown.name.trim(), isPrimary });
    }
    out.rows.push(row('godowns', source.godowns.length, out.godowns.length));
  } else skip('godowns');

  // --- Cost centres. ---
  if (wants('costCentres')) {
    for (const centre of source.costCentres) {
      if (target.costCentres.some((candidate) => nameKey(candidate.name) === nameKey(centre.name))) continue;
      out.costCentres.push({ id: uid('cc'), name: centre.name.trim(), category: centre.category, notes: centre.notes });
    }
    out.rows.push(row('costCentres', source.costCentres.length, out.costCentres.length));
  } else skip('costCentres');

  // --- Interest schemes. ---
  if (wants('interestSchemes')) {
    for (const scheme of source.interestSchemes) {
      if (target.interestSchemes.some((candidate) => nameKey(candidate.name) === nameKey(scheme.name))) continue;
      out.interestSchemes.push({ ...scheme, id: uid('int') });
    }
    out.rows.push(row('interestSchemes', source.interestSchemes.length, out.interestSchemes.length));
  } else skip('interestSchemes');

  // --- Currencies, keyed on the code rather than a name. ---
  if (wants('currencies')) {
    for (const currency of source.currencies) {
      if (target.currencies.some((candidate) => nameKey(candidate.code) === nameKey(currency.code))) continue;
      out.currencies.push({ ...currency, code: currency.code.toUpperCase().trim() });
    }
    out.rows.push(row('currencies', source.currencies.length, out.currencies.length));
  } else skip('currencies');

  // --- Units of measure (P-025). A compound unit only means something if its base unit
  //     exists in the target too, so a dangling conversion is dropped rather than cloned. ---
  if (wants('units')) {
    let droppedBases = 0;
    for (const unit of source.units) {
      if (target.units.some((candidate) => nameKey(candidate.name) === nameKey(unit.name))) continue;
      const clone: UnitOfMeasure = {
        ...unit,
        id: uid('unit'),
        name: unit.name.trim(),
        uqc: String(unit.uqc || 'NOS').trim().toUpperCase(),
      };
      if (clone.baseUnit) {
        const known =
          target.units.some((candidate) => nameKey(candidate.name) === nameKey(clone.baseUnit ?? '')) ||
          out.units.some((candidate) => nameKey(candidate.name) === nameKey(clone.baseUnit ?? ''));
        if (!known) {
          droppedBases += 1;
          delete clone.baseUnit;
          delete clone.factor;
        }
      }
      out.units.push(clone);
    }
    if (droppedBases) {
      out.warnings.push(
        `${droppedBases} unit ${droppedBases === 1 ? 'loses its' : 'lose their'} conversion because the base unit was not cloned.`,
      );
    }
    out.rows.push(row('units', source.units.length, out.units.length));
  } else skip('units');

  // --- Attribute groups (P-166). Values travel with the group; an item's saved answers are
  //     keyed by group name, so they keep working once the group lands in the target. ---
  if (wants('attributes')) {
    for (const dimension of source.attributes) {
      if (target.attributes.some((candidate) => nameKey(candidate.name) === nameKey(dimension.name))) {
        continue;
      }
      out.attributes.push({
        id: uid('att'),
        name: dimension.name.trim(),
        values: [...new Set(dimension.values.map((value) => value.trim()).filter(Boolean))],
      });
    }
    out.rows.push(row('attributes', source.attributes.length, out.attributes.length));
  } else skip('attributes');

  // Pools the target will hold once the clone lands — existing rows first, then new ones.
  const centrePool: CostCentre[] = [...target.costCentres, ...out.costCentres];
  const schemePool: InterestScheme[] = [...target.interestSchemes, ...out.interestSchemes];
  const godownPool: Godown[] = [...target.godowns, ...out.godowns];
  const primaryGodown =
    godownPool.find((godown) => godown.isPrimary)?.name ?? godownPool[0]?.name ?? '';

  // --- Ledger accounts. ---
  if (wants('accounts')) {
    let droppedOpenings = 0;
    let droppedBank = 0;
    let droppedInterest = 0;
    for (const account of source.accounts) {
      if (target.accounts.some((candidate) => nameKey(candidate.name) === nameKey(account.name))) continue;
      const clone: LedgerAccount = { ...account, id: uid('acc'), name: account.name.trim() };
      if (!switches.carryOpening) {
        if (clone.openingBalance !== 0) droppedOpenings += 1;
        clone.openingBalance = 0;
        clone.openingType = 'dr';
      }
      if (!switches.carryBank && clone.bank) {
        droppedBank += 1;
        delete clone.bank;
      }
      if (clone.interestSchemeId) {
        // Re-point by name. A scheme that was neither cloned nor already present is dropped
        // rather than left pointing at an id from the other company.
        const sourceScheme = source.interestSchemes.find(
          (scheme) => scheme.id === clone.interestSchemeId,
        );
        const match = sourceScheme
          ? schemePool.find((scheme) => nameKey(scheme.name) === nameKey(sourceScheme.name))
          : undefined;
        if (match) clone.interestSchemeId = match.id;
        else {
          delete clone.interestSchemeId;
          droppedInterest += 1;
        }
      }
      out.accounts.push(clone);
    }
    if (droppedOpenings) {
      out.warnings.push(
        `${droppedOpenings} ledger ${droppedOpenings === 1 ? 'opening balance is' : 'opening balances are'} left at zero — tick carry openings to copy them.`,
      );
    }
    if (droppedBank) {
      out.warnings.push(
        `${droppedBank} bank ${droppedBank === 1 ? 'ledger stays' : 'ledgers stay'} without an account number or IFSC; enter them in the target company.`,
      );
    }
    if (droppedInterest) {
      out.warnings.push(
        `${droppedInterest} ledger ${droppedInterest === 1 ? 'loses its' : 'lose their'} interest scheme because that scheme was not cloned.`,
      );
    }
    out.rows.push(row('accounts', source.accounts.length, out.accounts.length));
  } else skip('accounts');

  // --- Stock items. ---
  if (wants('stockItems')) {
    let movedGodowns = 0;
    for (const item of source.stockItems) {
      if (target.stockItems.some((candidate) => nameKey(candidate.name) === nameKey(item.name))) continue;
      const clone: StockItem = { ...item, id: uid('stk'), name: item.name.trim() };
      if (!switches.carryOpening) {
        clone.openingQty = 0;
        clone.openingRate = 0;
      }
      const godown = clone.godown?.trim();
      if (!godown || !godownPool.some((candidate) => nameKey(candidate.name) === nameKey(godown))) {
        if (godown) movedGodowns += 1;
        clone.godown = primaryGodown;
      }
      out.stockItems.push(clone);
    }
    if (movedGodowns) {
      out.warnings.push(
        `${movedGodowns} stock ${movedGodowns === 1 ? 'item uses' : 'items use'} the primary godown because the source godown was not cloned.`,
      );
    }
    out.rows.push(row('stockItems', source.stockItems.length, out.stockItems.length));
  } else skip('stockItems');

  // --- Default entries (P-072). ---
  if (wants('defaults')) {
    let droppedCentres = 0;
    const keyOf = (entry: VoucherDefaultAllocation) =>
      `${nameKey(entry.voucherType)}|${nameKey(entry.debitLedger)}|${nameKey(entry.creditLedger)}`;
    const held = new Set(target.defaults.map(keyOf));
    for (const entry of source.defaults) {
      const key = keyOf(entry);
      if (held.has(key)) continue;
      held.add(key);
      const clone: VoucherDefaultAllocation = { ...entry };
      if (clone.costCentreId) {
        const sourceCentre = source.costCentres.find((centre) => centre.id === clone.costCentreId);
        const match = sourceCentre
          ? centrePool.find((centre) => nameKey(centre.name) === nameKey(sourceCentre.name))
          : undefined;
        if (match) clone.costCentreId = match.id;
        else {
          delete clone.costCentreId;
          droppedCentres += 1;
        }
      }
      out.defaults.push(clone);
    }
    if (droppedCentres) {
      out.warnings.push(
        `${droppedCentres} default ${droppedCentres === 1 ? 'entry loses its' : 'entries lose their'} cost centre because that centre was not cloned.`,
      );
    }
    out.rows.push(row('defaults', source.defaults.length, out.defaults.length));
  } else skip('defaults');

  // --- Print sheets (P-217). They arrive as firm sheets, never as built-ins. ---
  if (wants('printTemplates')) {
    let demoted = 0;
    for (const template of source.printTemplates) {
      if (
        target.printTemplates.some((candidate) => nameKey(candidate.name) === nameKey(template.name))
      ) {
        continue;
      }
      if (template.builtIn === true) demoted += 1;
      out.printTemplates.push({ ...template, id: uid('tpl'), name: template.name.trim(), builtIn: false, createdAt: now, updatedAt: undefined });
    }
    if (demoted) {
      out.warnings.push(
        `${demoted} built-in ${demoted === 1 ? 'sheet arrives as' : 'sheets arrive as'} a firm sheet in the target company, where it can be edited or deleted.`,
      );
    }
    out.rows.push(row('printTemplates', source.printTemplates.length, out.printTemplates.length));
  } else skip('printTemplates');

  // --- F11 feature switches. ---
  if (wants('features')) {
    const changed = differs(
      source.features as unknown as Record<string, unknown>,
      target.features as unknown as Record<string, unknown>,
    );
    if (changed) out.features = { ...source.features };
    out.rows.push(row('features', 1, changed ? 1 : 0));
  } else skip('features');

  // --- F12 config. The base currency only travels with an empty company. ---
  if (wants('config')) {
    const proposal: CompanyConfig = { ...source.config };
    let keptBase = false;
    if (target.vouchers.length > 0) {
      if (nameKey(proposal.baseCurrency) !== nameKey(target.config.baseCurrency)) {
        proposal.baseCurrency = target.config.baseCurrency;
        keptBase = true;
      }
      if (proposal.amountDecimals !== target.config.amountDecimals) {
        proposal.amountDecimals = target.config.amountDecimals;
        keptBase = true;
      }
    }
    if (keptBase) {
      out.warnings.push(
        `Base currency and decimal places stay as the target company has them — it already holds ${target.vouchers.length} ${target.vouchers.length === 1 ? 'voucher' : 'vouchers'}.`,
      );
    }
    const changed = differs(
      proposal as unknown as Record<string, unknown>,
      target.config as unknown as Record<string, unknown>,
    );
    if (changed) out.config = proposal;
    out.rows.push(row('config', 1, changed ? 1 : 0));
  } else skip('config');

  return out;
}

/** The preview the clone screen shows before anything is written. */
export function planClone(
  source: ErpDataset,
  target: ErpDataset,
  tables: CloneTable[] = ALL_CLONE_TABLES,
  switches: CloneSwitches = DEFAULT_CLONE_SWITCHES,
  now: string = new Date().toISOString(),
): ClonePlan {
  const diff = diffClone(source, target, tables, switches, now);
  return {
    rows: diff.rows,
    addTotal: diff.rows.reduce((sum, entry) => sum + entry.add, 0),
    skipTotal: diff.rows.reduce((sum, entry) => sum + entry.skip, 0),
    warnings: diff.warnings,
  };
}

/** A clone that adds nothing still returns the target dataset untouched, so the caller
 *  can decide whether an audit entry is worth writing. */
export function isCloneEmpty(plan: ClonePlan): boolean {
  return plan.addTotal === 0;
}

/**
 * Build the cloned dataset. The target's transactions, fiscal period, personnel and
 * compliance state are never part of the diff, so they pass through untouched.
 */
export function buildClone(
  source: ErpDataset,
  target: ErpDataset,
  tables: CloneTable[] = ALL_CLONE_TABLES,
  switches: CloneSwitches = DEFAULT_CLONE_SWITCHES,
  now: string = new Date().toISOString(),
): CloneOutcome {
  const diff = diffClone(source, target, tables, switches, now);
  const dataset: ErpDataset = {
    ...target,
    godowns: [...target.godowns, ...diff.godowns],
    costCentres: [...target.costCentres, ...diff.costCentres],
    interestSchemes: [...target.interestSchemes, ...diff.interestSchemes],
    currencies: [...target.currencies, ...diff.currencies],
    units: [...target.units, ...diff.units],
    attributes: [...target.attributes, ...diff.attributes],
    accounts: [...target.accounts, ...diff.accounts],
    stockItems: [...target.stockItems, ...diff.stockItems],
    defaults: [...target.defaults, ...diff.defaults],
    printTemplates: [...target.printTemplates, ...diff.printTemplates],
  };
  if (diff.features) dataset.features = diff.features;
  if (diff.config) dataset.config = diff.config;
  return {
    dataset,
    plan: {
      rows: diff.rows,
      addTotal: diff.rows.reduce((sum, entry) => sum + entry.add, 0),
      skipTotal: diff.rows.reduce((sum, entry) => sum + entry.skip, 0),
      warnings: diff.warnings,
    },
  };
}
