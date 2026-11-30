// Migration service (blueprint ch11 §11.3, F-11): turns a parsed BUSY/Tally draft into a
// real client firm whose books are produced by the SAME engine the UI uses. Nothing here
// writes postings directly — a migrated voucher is created through createVoucher, so its
// GST split, rounding, journals, series number and audit row are identical to a voucher
// typed by hand. That is what makes the variance report honest: the delta it shows is
// legacy-software maths versus Nexora maths, not two different code paths.
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { accountGroups, clientFirms, items as itemsTable, ledgers, units as unitsTable } from '@/db/schema';
import { computeVoucherTax, resolveSupplyType } from '@/lib/domain/gst';
import { round2 } from '@/lib/domain/money';
import { nowISO } from '@/lib/domain/date';
import { VOUCHER_META, type ISODate, type LedgerGroup, type TaxLine, type Taxability, type VoucherType } from '@/lib/domain/types';
import { blockingIssues, detectImportSource, normaliseUqc, type ImportDraft, type ImportLedger, type ImportVoucher } from '@/lib/domain/importModel';
import { parseBusyDat } from '@/lib/domain/importBusy';
import { parseTallyXml } from '@/lib/domain/importTally';
import { createVoucher, tradeLedgerName, type Actor, type CreateVoucherInput, type InvoiceLineInput } from './voucherService';
import { createClientFirmWithMasters } from './firmService';
import { recordAudit } from './audit';

export class MigrationError extends Error {}

/** R1 posts eight types. Orders and challans exist in the type system but have no
 *  posting engine yet, and a stock journal needs item-transfer lines the file cannot give. */
const IMPORTABLE_TYPES: VoucherType[] = ['sales', 'purchase', 'credit_note', 'debit_note', 'receipt', 'payment', 'contra', 'journal'];

const UT_STATE_CODES = new Set(['01', '04', '07', '20', '21', '26', '35', '38']);

export interface VarianceRow {
  where: string;
  type: VoucherType;
  legacyNumber: string;
  nexoraNumber: string;
  date: ISODate;
  sourceTax: number;
  postedTax: number;
  taxDelta: number;
  sourceTotal: number | null;
  postedTotal: number;
  totalDelta: number;
}

export interface ImportSummary {
  counts: { ledgers: number; items: number; units: number; vouchers: number; skippedRows: number };
  byType: { type: VoucherType; label: string; count: number; taxable: number; tax: number }[];
  sourceTax: number;
  projectedTax: number;
  taxDelta: number;
  errors: number;
  warnings: number;
}

export interface CommitResult extends ImportSummary {
  firmId: number;
  firmCode: string;
  firmName: string;
  variances: VarianceRow[];
  failed: { where: string; type: VoucherType; message: string }[];
  notImported: { type: VoucherType; count: number; reason: string }[];
  /** Standard ledgers the template already created (Cash, Capital A/c, the GST heads) that took
   *  their opening balance or GSTIN from the file instead of being re-created. */
  adopted: { name: string; detail: string }[];
}

function parseDraft(content: string, source?: 'busy' | 'tally'): ImportDraft {
  const kind = source ?? detectImportSource(content);
  return kind === 'tally' ? parseTallyXml(content) : parseBusyDat(content);
}

/** Per-voucher GST as Nexora's engine would compute it — used for the preview and then
 *  compared with what the file actually printed. */
function projectVoucherTax(voucher: ImportVoucher, stateCode: string, isUtgst: boolean) {
  const meta = VOUCHER_META[voucher.type];
  const taxableLines: TaxLine[] = [];
  let taxable = 0;
  let amount = 0;
  for (const line of voucher.lines) {
    taxable += line.taxable;
    amount += line.taxable;
    if (meta.gst) {
      taxableLines.push({
        taxable: line.taxable,
        gstRate: line.gstRate ?? 0,
        cessRate: line.cessRate ?? 0,
        taxability: (line.taxability ?? 'RATE') as Taxability,
      });
    }
  }
  if (!meta.gst) return { taxable, tax: 0, total: amount, taxLines: taxableLines.length };
  const place = voucher.placeOfSupplyCode ?? voucher.partyGstin?.slice(0, 2) ?? stateCode;
  const intra = resolveSupplyType(stateCode, place) === 'intra';
  const totals = computeVoucherTax(taxableLines, intra, isUtgst);
  return { taxable, tax: round2(totals.cgst + totals.sgst + totals.igst + totals.cess), total: totals.total, taxLines: taxableLines.length };
}

/** What the file itself printed as tax for a voucher (its own cgst+sgst+igst+cess). */
function sourceTaxOf(voucher: ImportVoucher): number {
  if (!voucher.sourceTax) return 0;
  const { cgst, sgst, igst, cess } = voucher.sourceTax;
  return round2(Math.abs(cgst) + Math.abs(sgst) + Math.abs(igst) + Math.abs(cess));
}

function summarise(draft: ImportDraft, stateCode: string, isUtgst: boolean): ImportSummary {
  const byType = new Map<VoucherType, { count: number; taxable: number; tax: number }>();
  let sourceTax = 0;
  let projectedTax = 0;
  for (const voucher of draft.vouchers) {
    if (!IMPORTABLE_TYPES.includes(voucher.type)) continue;
    const projection = projectVoucherTax(voucher, stateCode, isUtgst);
    sourceTax += sourceTaxOf(voucher);
    projectedTax += projection.tax;
    const bucket = byType.get(voucher.type) ?? { count: 0, taxable: 0, tax: 0 };
    bucket.count += 1;
    bucket.taxable = round2(bucket.taxable + projection.taxable);
    bucket.tax = round2(bucket.tax + projection.tax);
    byType.set(voucher.type, bucket);
  }
  return {
    counts: {
      ledgers: draft.ledgers.length,
      items: draft.items.length,
      units: draft.units.length,
      vouchers: draft.vouchers.length,
      skippedRows: draft.stats.skipped,
    },
    byType: [...byType.entries()].map(([type, row]) => ({ type, label: VOUCHER_META[type].label, ...row })),
    sourceTax: round2(sourceTax),
    projectedTax: round2(projectedTax),
    taxDelta: round2(projectedTax - sourceTax),
    errors: blockingIssues(draft).length,
    warnings: draft.issues.filter((issue) => issue.severity === 'warning').length,
  };
}

export interface PreviewResult {
  draft: ImportDraft;
  source: 'busy' | 'tally';
  stateCode: string;
  isUtgst: boolean;
  summary: ImportSummary;
  /** The eight types R1 posts, minus what the file actually contains. */
  notImported: { type: VoucherType; count: number; reason: string }[];
}

export interface PreviewOverrides {
  /** The CA picked a state the file did not carry (or got it wrong) — the preview must
   *  project the heads the way the commit will post them, so the override goes both places. */
  stateCode?: string;
  isUtgst?: boolean;
}

export function previewMigration(content: string, source?: 'busy' | 'tally', overrides?: PreviewOverrides): PreviewResult {
  const draft = parseDraft(content, source);
  const fileState = draft.company.stateCode ?? draft.company.gstin?.slice(0, 2) ?? '';
  const stateCode = overrides?.stateCode || fileState;
  const isUtgst = overrides?.isUtgst ?? UT_STATE_CODES.has(stateCode);
  const counts = new Map<VoucherType, number>();
  for (const voucher of draft.vouchers) counts.set(voucher.type, (counts.get(voucher.type) ?? 0) + 1);
  const notImported = [...counts.entries()]
    .filter(([type]) => !IMPORTABLE_TYPES.includes(type))
    .map(([type, count]) => ({
      type,
      count,
      reason: VOUCHER_META[type].posting
        ? `${VOUCHER_META[type].label} has no Nexora posting engine in R1`
        : `${VOUCHER_META[type].label} is a non-posting document in R1`,
    }));
  return {
    draft,
    source: draft.source,
    stateCode,
    isUtgst,
    summary: summarise(draft, stateCode || '27', isUtgst),
    notImported,
  };
}

/** What the firm's own ledger row already carries — the file may still add to it. */
interface LedgerRef {
  id: number;
  opening: number;
  gstin: string | null;
  stateCode: string | null;
  alias: string | null;
  registrationType: string | null;
}

type LedgerInput = {
  name: string;
  group: LedgerGroup;
  opening?: number;
  openingIsCredit?: boolean;
  gstin?: string;
  stateCode?: string;
  alias?: string;
  registrationType?: ImportLedger['registrationType'];
};

/** Every new firm is seeded with Cash, Capital A/c, Sales, Purchases and the GST heads at zero,
 *  and a real BUSY/Tally file names those same ledgers with a real opening. Adopting the row and
 *  dropping its opening leaves the imported trial balance short by exactly that amount, so write
 *  what the file knows onto the existing ledger and return what was taken (F-11 sign-off). */
async function adoptInto(ref: LedgerRef, input: LedgerInput): Promise<string[]> {
  const patch: Record<string, string | number> = {};
  const adopted: string[] = [];
  const opening = round2(input.opening ?? 0);
  if (opening !== 0 && ref.opening === 0) {
    patch.openingBalance = opening;
    patch.openingIsCredit = input.openingIsCredit ? 1 : 0;
    ref.opening = opening;
    adopted.push(`opening ${opening.toFixed(2)} ${input.openingIsCredit ? 'Cr' : 'Dr'}`);
  }
  if (input.gstin && !ref.gstin) {
    patch.gstin = input.gstin;
    ref.gstin = input.gstin;
    adopted.push(`GSTIN ${input.gstin}`);
  }
  if (input.stateCode && !ref.stateCode) {
    patch.stateCode = input.stateCode;
    ref.stateCode = input.stateCode;
    adopted.push('state');
  }
  if (input.alias && !ref.alias) {
    patch.alias = input.alias;
    ref.alias = input.alias;
  }
  if (input.registrationType && !ref.registrationType) {
    patch.registrationType = input.registrationType;
    ref.registrationType = input.registrationType;
  }
  if (Object.keys(patch).length) await db.update(ledgers).set(patch).where(eq(ledgers.id, ref.id));
  return adopted;
}

async function ensureLedger(
  firmId: number,
  cache: Map<string, LedgerRef>,
  input: LedgerInput,
): Promise<{ id: number; created: boolean; adopted: string[] }> {
  const key = input.name.toLowerCase();
  const cached = cache.get(key);
  if (cached) return { id: cached.id, created: false, adopted: await adoptInto(cached, input) };
  const [existing] = await db
    .select({
      id: ledgers.id,
      opening: ledgers.openingBalance,
      gstin: ledgers.gstin,
      stateCode: ledgers.stateCode,
      alias: ledgers.alias,
      registrationType: ledgers.registrationType,
    })
    .from(ledgers)
    .where(and(eq(ledgers.clientFirmId, firmId), eq(ledgers.name, input.name)));
  if (existing) {
    const ref: LedgerRef = {
      id: existing.id,
      opening: existing.opening,
      gstin: existing.gstin,
      stateCode: existing.stateCode,
      alias: existing.alias,
      registrationType: existing.registrationType,
    };
    cache.set(key, ref);
    return { id: ref.id, created: false, adopted: await adoptInto(ref, input) };
  }
  const [group] = await db
    .select({ id: accountGroups.id })
    .from(accountGroups)
    .where(and(eq(accountGroups.clientFirmId, firmId), eq(accountGroups.group, input.group)));
  if (!group) throw new MigrationError(`Account group ${input.group} is missing on the new firm — masters are incomplete.`);
  const inserted = await db
    .insert(ledgers)
    .values({
      clientFirmId: firmId,
      name: input.name,
      alias: input.alias ?? null,
      groupId: group.id,
      group: input.group,
      openingBalance: round2(input.opening ?? 0),
      openingIsCredit: input.openingIsCredit ? 1 : 0,
      gstin: input.gstin ?? null,
      stateCode: input.stateCode ?? null,
      registrationType: input.registrationType ?? null,
      isSystem: 0,
      createdAt: nowISO(),
    })
    .returning({ id: ledgers.id });
  const id = inserted[0].id;
  cache.set(key, {
    id,
    opening: round2(input.opening ?? 0),
    gstin: input.gstin ?? null,
    stateCode: input.stateCode ?? null,
    alias: input.alias ?? null,
    registrationType: input.registrationType ?? null,
  });
  return { id, created: true, adopted: [] };
}

async function ensureUnit(firmId: number, cache: Map<string, number>, name: string, uqc?: string): Promise<number> {
  const key = name.toLowerCase();
  const cached = cache.get(key);
  if (cached) return cached;
  const [existing] = await db
    .select({ id: unitsTable.id })
    .from(unitsTable)
    .where(and(eq(unitsTable.clientFirmId, firmId), eq(unitsTable.name, name)));
  if (existing) {
    cache.set(key, existing.id);
    return existing.id;
  }
  const inserted = await db
    .insert(unitsTable)
    .values({ clientFirmId: firmId, name, uqc: normaliseUqc(name, uqc) ?? uqc ?? null })
    .returning({ id: unitsTable.id });
  cache.set(key, inserted[0].id);
  return inserted[0].id;
}

function partyGroupFor(type: VoucherType): LedgerGroup {
  if (type === 'sales' || type === 'credit_note') return 'debtor';
  if (type === 'purchase' || type === 'debit_note') return 'creditor';
  return 'liability';
}

/** Fallback group for an account name the draft never described. */
function guessGroup(name: string): LedgerGroup {
  const token = name.toLowerCase();
  if (/debtor|receivable|customer/.test(token)) return 'debtor';
  if (/creditor|payable|supplier|vendor/.test(token)) return 'creditor';
  if (/^cash/.test(token)) return 'cash';
  if (/bank/.test(token)) return 'bank';
  if (/gst|tax|cess|duty|duties/.test(token)) return 'gst';
  if (/sales|service|turnover/.test(token)) return 'sales';
  if (/purchase|buying/.test(token)) return 'purchase';
  if (/capital|partner|proprietor/.test(token)) return 'capital';
  if (/stock|inventory/.test(token)) return 'stock';
  if (/asset|machin|furniture|comput|building|equip/.test(token)) return 'asset';
  if (/income|interest|commission|discount received/.test(token)) return 'income';
  if (/loan|borrow|provision|deposit|reserve|liabilit/.test(token)) return 'liability';
  return 'expense';
}

export interface CommitInput {
  actor: Actor;
  caFirmId: number;
  content: string;
  source?: 'busy' | 'tally';
  /** Overrides the firm name / state the file carried (the CA fixes a blank header here). */
  firmName?: string;
  stateCode?: string;
  isUtgst?: boolean;
}

export async function commitMigration(input: CommitInput): Promise<CommitResult> {
  const draft = parseDraft(input.content, input.source);
  const stateCode = (input.stateCode || draft.company.stateCode || draft.company.gstin?.slice(0, 2) || '').padStart(2, '0');
  if (!/^\d{2}$/.test(stateCode)) {
    throw new MigrationError('The file has no GST state code. Pick the state before importing — every GST head split depends on it.');
  }
  const firmName = (input.firmName || draft.company.name || '').trim();
  if (!firmName || /imported (busy|tally) company/i.test(firmName)) {
    throw new MigrationError('The file has no usable company name. Type the firm name before importing.');
  }
  if (!draft.vouchers.length && !draft.ledgers.length && !draft.items.length) {
    throw new MigrationError('Nothing in the file could be read. Check that it is an export of masters and transactions, not a report.');
  }
  const isUtgst = input.isUtgst ?? UT_STATE_CODES.has(stateCode);

  const firm = await createClientFirmWithMasters(
    {
      caFirmId: input.caFirmId,
      name: firmName,
      gstin: draft.company.gstin,
      pan: draft.company.pan,
      stateCode,
      address: draft.company.address,
      email: draft.company.email,
      phone: draft.company.phone,
      isUtgst,
      booksBeginFrom: draft.company.booksBeginFrom ?? '2026-04-01',
    },
    input.actor,
  );
  const firmId = firm.id;

  const ledgerRows = await db
    .select({
      id: ledgers.id,
      name: ledgers.name,
      opening: ledgers.openingBalance,
      gstin: ledgers.gstin,
      stateCode: ledgers.stateCode,
      alias: ledgers.alias,
      registrationType: ledgers.registrationType,
    })
    .from(ledgers)
    .where(eq(ledgers.clientFirmId, firmId));
  const ledgerCache = new Map<string, LedgerRef>(
    ledgerRows.map((row) => [
      row.name.toLowerCase(),
      { id: row.id, opening: row.opening, gstin: row.gstin, stateCode: row.stateCode, alias: row.alias, registrationType: row.registrationType },
    ]),
  );
  const unitCache = new Map<string, number>();
  for (const row of await db.select({ id: unitsTable.id, name: unitsTable.name }).from(unitsTable).where(eq(unitsTable.clientFirmId, firmId))) {
    unitCache.set(row.name.toLowerCase(), row.id);
  }

  let createdUnits = 0;
  for (const unit of draft.units) {
    const before = unitCache.get(unit.name.toLowerCase());
    await ensureUnit(firmId, unitCache, unit.name, unit.uqc);
    if (!before) createdUnits += 1;
  }

  let createdLedgers = 0;
  const adopted: { name: string; detail: string }[] = [];
  for (const ledger of draft.ledgers) {
    const result = await ensureLedger(firmId, ledgerCache, {
      name: ledger.name,
      group: ledger.group,
      opening: ledger.openingBalance,
      openingIsCredit: ledger.openingIsCredit,
      gstin: ledger.gstin,
      stateCode: ledger.stateCode,
      alias: ledger.alias,
      registrationType: ledger.registrationType,
    });
    if (result.created) createdLedgers += 1;
    if (result.adopted.length) adopted.push({ name: ledger.name, detail: result.adopted.join(' · ') });
  }

  const itemCache = new Map<string, number>();
  /** The ledger a receipt/payment/contra is completed against when the register printed
   *  only one side. Bank first (that is what a voucher register normally means), then cash. */
  const defaultCash =
    draft.ledgers.find((row) => row.group === 'bank')?.name ??
    draft.ledgers.find((row) => row.group === 'cash')?.name ??
    'Cash';
  let createdItems = 0;
  for (const item of draft.items) {
    const key = item.name.toLowerCase();
    if (itemCache.has(key)) continue;
    const unitId = item.unit ? await ensureUnit(firmId, unitCache, item.unit) : undefined;
    const inserted = await db
      .insert(itemsTable)
      .values({
        clientFirmId: firmId,
        name: item.name,
        alias: item.alias ?? null,
        unitId: unitId ?? null,
        hsn: item.hsn ?? null,
        gstRate: item.gstRate || 0,
        cessRate: item.cessRate || 0,
        taxability: item.taxability,
        openingQty: item.openingQty || 0,
        openingRate: item.openingRate || 0,
        createdAt: nowISO(),
      })
      .returning({ id: itemsTable.id });
    itemCache.set(key, inserted[0].id);
    createdItems += 1;
  }

  const variances: VarianceRow[] = [];
  const failed: { where: string; type: VoucherType; message: string }[] = [];
  const notImported = new Map<VoucherType, number>();
  let postedTax = 0;
  let sourceTax = 0;

  for (const voucher of draft.vouchers) {
    if (!IMPORTABLE_TYPES.includes(voucher.type)) {
      notImported.set(voucher.type, (notImported.get(voucher.type) ?? 0) + 1);
      continue;
    }
    const meta = VOUCHER_META[voucher.type];
    try {
      const partyName = (voucher.party || '').trim();
      if (!partyName) throw new MigrationError('No party ledger named on the voucher.');
      const party = await ensureLedger(firmId, ledgerCache, { name: partyName, group: partyGroupFor(voucher.type) });
      const build: CreateVoucherInput = {
        clientFirmId: firmId,
        type: voucher.type,
        date: voucher.date,
        refNumber: voucher.refNumber || voucher.number || undefined,
        narration: voucher.narration || (voucher.number ? `Imported from ${draft.source.toUpperCase()} ${voucher.number}` : undefined),
        partyLedgerId: party.id,
        placeOfSupplyCode: voucher.placeOfSupplyCode ?? voucher.partyGstin?.slice(0, 2) ?? stateCode,
      };

      if (meta.gst) {
        const invoiceLines: InvoiceLineInput[] = [];
        for (const line of voucher.lines) {
          if (line.item) {
            const itemId = itemCache.get(line.item.toLowerCase());
            if (!itemId && draft.items.length) throw new MigrationError(`Stock item "${line.item}" is on a voucher but is not in the item masters.`);
            invoiceLines.push({
              itemId,
              ledgerName: line.item,
              quantity: line.quantity,
              rate: line.rate,
              taxable: line.taxable,
              gstRate: line.gstRate,
              cessRate: line.cessRate,
              taxability: line.taxability,
            });
          } else {
            const name = (line.ledger || tradeLedgerName(voucher.type)).trim();
            const resolved = await ensureLedger(firmId, ledgerCache, { name, group: guessGroup(name) });
            invoiceLines.push({ ledgerId: resolved.id, ledgerName: name, taxable: line.taxable, gstRate: line.gstRate, cessRate: line.cessRate, taxability: line.taxability });
          }
        }
        build.invoiceLines = invoiceLines;
      } else {
        // Money vouchers: receipt/payment/contra arrive from a voucher register as a single
        // amount. Complete the leg the file never printed; journals must already balance.
        let sourceLines = voucher.lines;
        if (sourceLines.length < 2 && voucher.type !== 'journal') {
          const amount = round2(voucher.sourceTotal ?? sourceLines[0]?.taxable ?? 0);
          if (amount <= 0) throw new MigrationError('Money voucher has no amount in the file.');
          const cashName = (voucher.cashBank || defaultCash).trim();
          if (voucher.type === 'contra' && cashName.toLowerCase() === partyName.toLowerCase()) {
            throw new MigrationError('Contra needs two different cash/bank ledgers; the file names only one.');
          }
          const partyOnCredit = voucher.type === 'receipt';
          // Contra reads as "Dr the ledger named on the voucher, Cr the firm's cash ledger".
          sourceLines = [
            { ledger: partyName, taxable: amount, isCredit: partyOnCredit },
            { ledger: cashName, taxable: amount, isCredit: !partyOnCredit },
          ];
        }
        const ledgerLines: CreateVoucherInput['ledgerLines'] = [];
        for (const line of sourceLines) {
          const name = (line.ledger || (line.isCredit === false ? partyName : voucher.cashBank) || partyName).trim();
          const group = guessGroup(name);
          const resolved = await ensureLedger(firmId, ledgerCache, { name, group });
          ledgerLines.push({
            ledgerId: resolved.id,
            ledgerName: name,
            group,
            debit: line.isCredit ? 0 : round2(line.taxable),
            credit: line.isCredit ? round2(line.taxable) : 0,
            narration: line.description ?? undefined,
          });
        }
        const debit = round2(ledgerLines.reduce((sum, line) => sum + line.debit, 0));
        const credit = round2(ledgerLines.reduce((sum, line) => sum + line.credit, 0));
        if (debit <= 0 || credit <= 0 || Math.abs(debit - credit) > 0.01) {
          throw new MigrationError(`Entries do not balance in the source file (Dr ${debit} / Cr ${credit}).`);
        }
        build.ledgerLines = ledgerLines;
      }

      const created = await createVoucher(build, input.actor);
      const tax = round2(created.totals.cgst + created.totals.sgst + created.totals.igst + created.totals.cess);
      const fileTax = sourceTaxOf(voucher);
      postedTax += tax;
      sourceTax += fileTax;
      const fileTotal = voucher.sourceTotal != null ? round2(voucher.sourceTotal) : null;
      variances.push({
        where: voucher.where,
        type: voucher.type,
        legacyNumber: voucher.number ?? '—',
        nexoraNumber: created.number,
        date: voucher.date,
        sourceTax: fileTax,
        postedTax: tax,
        taxDelta: round2(tax - fileTax),
        sourceTotal: fileTotal,
        postedTotal: round2(created.totals.total),
        totalDelta: fileTotal == null ? 0 : round2(created.totals.total - fileTotal),
      });
    } catch (error) {
      failed.push({ where: voucher.where, type: voucher.type, message: error instanceof Error ? error.message : String(error) });
    }
  }

  const summary = summarise(draft, stateCode, isUtgst);
  const result: CommitResult = {
    ...summary,
    counts: {
      ledgers: createdLedgers,
      items: createdItems,
      units: createdUnits,
      vouchers: variances.length,
      skippedRows: draft.stats.skipped,
    },
    firmId,
    firmCode: firm.code,
    firmName: firm.name,
    sourceTax: round2(sourceTax),
    projectedTax: round2(postedTax),
    taxDelta: round2(postedTax - sourceTax),
    variances,
    failed,
    adopted,
    notImported: [...notImported.entries()].map(([type, count]) => ({
      type,
      count,
      reason: VOUCHER_META[type].posting
        ? `${VOUCHER_META[type].label} has no Nexora posting engine in R1`
        : `${VOUCHER_META[type].label} is a non-posting document in R1`,
    })),
  };

  if (!variances.length && !createdLedgers && !createdItems) {
    await db.delete(clientFirms).where(eq(clientFirms.id, firmId));
    throw new MigrationError('Nothing could be imported, so the new firm was removed. Fix the file and try again.');
  }

  recordAudit({
    clientFirmId: firmId,
    actorUserId: input.actor.userId,
    actorName: input.actor.name,
    actorRole: input.actor.role,
    action: 'import.commit',
    entityType: 'client_firm',
    entityId: firmId,
    detail: {
      source: draft.source,
      ledgers: createdLedgers,
      items: createdItems,
      units: createdUnits,
      vouchers: variances.length,
      failed: failed.length,
      sourceTax: result.sourceTax,
      postedTax: result.projectedTax,
      taxDelta: result.taxDelta,
    },
  });

  return result;
}

