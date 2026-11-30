// The single write path for vouchers — used by server actions and the seeder
// alike, so the demo books are built through exactly the same engine the UI
// uses (blueprint ch38: derived postings, atomic series, audit on every write).
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  clientFirms,
  items,
  ledgers,
  postings as postingsTable,
  voucherLines,
  voucherSeries,
  vouchers,
} from '@/db/schema';
import {
  VOUCHER_META,
  type ISODate,
  type LedgerGroup,
  type TaxLine,
  type Taxability,
  type VoucherTaxTotals,
  type VoucherType,
} from '@/lib/domain/types';
import { computeVoucherTax, resolveSupplyType } from '@/lib/domain/gst';
import {
  invoicePostings,
  ledgerPostings,
  type LedgerLineInput,
  type PostingDraft,
} from '@/lib/domain/postings';
import { voucherNumberFormat } from '@/lib/domain/numbering';
import {
  canApply,
  checkReason,
  crossFinancialYearBlocker,
  describeChange,
  type VoucherSnapshot,
} from '@/lib/domain/voucherLifecycle';
import { financialYearLabel, nowISO } from '@/lib/domain/date';
import { round2, toNumber } from '@/lib/domain/money';
import { recordAudit } from './audit';

export interface Actor {
  userId: number | null;
  name: string;
  role: string;
}

export interface InvoiceLineInput {
  itemId?: number;
  ledgerId?: number;
  ledgerName?: string;
  description?: string;
  quantity?: number;
  rate?: number;
  taxable?: number;
  gstRate?: number;
  cessRate?: number;
  taxability?: Taxability;
  unitId?: number;
  godown?: string;
  batchNumber?: string;
  expDate?: string;
  serialNumbers?: string[];
}

export interface CreateVoucherInput {
  clientFirmId: number;
  type: VoucherType;
  date: ISODate;
  refNumber?: string;
  narration?: string;
  /** Invoice mode (sales / purchase / credit_note / debit_note). */
  partyLedgerId?: number;
  invoiceLines?: InvoiceLineInput[];
  placeOfSupplyCode?: string;
  /** Accounting mode (receipt / payment / contra / journal). */
  ledgerLines?: LedgerLineInput[];
}

export class VoucherError extends Error {}

const TRADE_LEDGER_BY_TYPE: Partial<Record<VoucherType, string>> = {
  sales: 'Sales',
  credit_note: 'Sales Returns',
  purchase: 'Purchases',
  debit_note: 'Purchase Returns',
};

export function tradeLedgerName(type: VoucherType): string {
  const name = TRADE_LEDGER_BY_TYPE[type];
  if (!name) throw new VoucherError(`${VOUCHER_META[type].label} is not an invoice-mode voucher`);
  return name;
}

/** Atomic per-firm/FY/type sequence — UPDATE ... RETURNING, insert-on-miss.
 *  Numbering is legally load-bearing (GSTR-1 Table 10) and must never collide. */
export async function nextSeriesNumber(
  clientFirmId: number,
  type: VoucherType,
  date: ISODate,
): Promise<number> {
  const fyLabel = financialYearLabel(date);
  const scope = and(
    eq(voucherSeries.clientFirmId, clientFirmId),
    eq(voucherSeries.type, type),
    eq(voucherSeries.fyLabel, fyLabel),
  );
  const advanced = await db
    .update(voucherSeries)
    .set({ lastSeq: sql`${voucherSeries.lastSeq} + 1` })
    .where(scope)
    .returning({ lastSeq: voucherSeries.lastSeq });
  if (advanced.length > 0) return advanced[0].lastSeq;

  await db
    .insert(voucherSeries)
    .values({ clientFirmId, type, fyLabel, lastSeq: 1 })
    .onConflictDoUpdate({
      target: [voucherSeries.clientFirmId, voucherSeries.type, voucherSeries.fyLabel],
      set: { lastSeq: sql`${voucherSeries.lastSeq} + 1` },
    });
  const [row] = await db
    .select({ lastSeq: voucherSeries.lastSeq })
    .from(voucherSeries)
    .where(scope);
  return row.lastSeq;
}

interface PreparedLine {
  itemId: number | null;
  ledgerId: number | null;
  ledgerName: string;
  description: string | null;
  quantity: number | null;
  unitId: number | null;
  rate: number | null;
  taxable: number;
  gstRate: number;
  cessRate: number;
  taxability: Taxability;
  godown: string | null;
  batchNumber: string | null;
  expDate: string | null;
  serialNumbers: string | null;
}

interface PreparedInvoice {
  totals: VoucherTaxTotals;
  lines: PreparedLine[];
  postings: PostingDraft[];
}

async function prepareInvoice(
  input: CreateVoucherInput,
  firm: { stateCode: string; isUtgst: boolean },
): Promise<PreparedInvoice> {
  const type = input.type;
  const taxLines: TaxLine[] = [];
  const preparedLines: PreparedLine[] = [];
  const supply = resolveSupplyType(firm.stateCode, input.placeOfSupplyCode ?? firm.stateCode);
  const intraState = supply === 'intra';

  for (const raw of input.invoiceLines ?? []) {
    const item = raw.itemId
      ? (
          await db
            .select()
            .from(items)
            .where(and(eq(items.id, raw.itemId), eq(items.clientFirmId, input.clientFirmId)))
        )[0]
      : undefined;
    if (raw.itemId && !item) throw new VoucherError(`Stock item ${raw.itemId} not found in this firm`);

    const quantity = raw.quantity != null ? toNumber(raw.quantity) : undefined;
    const rate = raw.rate != null ? toNumber(raw.rate) : undefined;
    const taxable =
      raw.taxable != null
        ? round2(toNumber(raw.taxable))
        : quantity != null && rate != null
          ? round2(quantity * rate)
          : 0;
    if (taxable <= 0) throw new VoucherError('Every invoice line needs an amount (qty × rate)');

    const gstRate = raw.gstRate ?? item?.gstRate ?? 18;
    const cessRate = raw.cessRate ?? item?.cessRate ?? 0;
    const taxability: Taxability = raw.taxability ?? (item?.taxability as Taxability) ?? 'RATE';
    const resolvedRate =
      quantity != null && quantity > 0 && rate == null ? round2(taxable / quantity) : (rate ?? null);

    taxLines.push({ taxable, gstRate, cessRate, taxability });
    preparedLines.push({
      itemId: item?.id ?? null,
      ledgerId: raw.ledgerId ?? null,
      ledgerName: raw.ledgerName ?? item?.name ?? '',
      description: raw.description ?? null,
      quantity: quantity ?? null,
      unitId: raw.unitId ?? item?.unitId ?? null,
      rate: resolvedRate,
      taxable,
      gstRate,
      cessRate,
      taxability,
      godown: raw.godown ?? item?.godown ?? null,
      batchNumber: raw.batchNumber ?? null,
      expDate: raw.expDate ?? null,
      serialNumbers: raw.serialNumbers?.length ? JSON.stringify(raw.serialNumbers) : null,
    });
  }
  if (preparedLines.length === 0) throw new VoucherError('A voucher needs at least one line');

  const totals = computeVoucherTax(taxLines, intraState, firm.isUtgst);
  const utgst = firm.isUtgst && intraState;

  const partyLedger = input.partyLedgerId
    ? (
        await db
          .select()
          .from(ledgers)
          .where(and(eq(ledgers.id, input.partyLedgerId), eq(ledgers.clientFirmId, input.clientFirmId)))
      )[0]
    : undefined;
  if (!partyLedger) throw new VoucherError('Party ledger not found in this firm');

  const tradeName = tradeLedgerName(type);
  const tradeLedger = (
    await db
      .select()
      .from(ledgers)
      .where(and(eq(ledgers.clientFirmId, input.clientFirmId), eq(ledgers.name, tradeName)))
  )[0];
  if (!tradeLedger)
    throw new VoucherError(`System ledger "${tradeName}" is missing — masters are incomplete`);

  const side = type === 'sales' || type === 'credit_note' ? 'Output' : 'Input';
  const gstLedgerNames = {
    cgst: `${side} CGST`,
    sgst: utgst ? `${side} UTGST` : `${side} SGST`,
    igst: `${side} IGST`,
    cess: `${side} Cess`,
  };
  const gstLedgers: Record<'cgst' | 'sgst' | 'igst' | 'cess', (typeof tradeLedger | undefined)> = {
    cgst: undefined,
    sgst: undefined,
    igst: undefined,
    cess: undefined,
  };
  for (const key of ['cgst', 'sgst', 'igst', 'cess'] as const) {
    const [row] = await db
      .select()
      .from(ledgers)
      .where(and(eq(ledgers.clientFirmId, input.clientFirmId), eq(ledgers.name, gstLedgerNames[key])));
    gstLedgers[key] = row;
    if (!row) throw new VoucherError(`System ledger "${gstLedgerNames[key]}" is missing`);
  }
  const [roundOffLedger] = await db
    .select()
    .from(ledgers)
    .where(and(eq(ledgers.clientFirmId, input.clientFirmId), eq(ledgers.name, 'Round Off')));
  if (!roundOffLedger) throw new VoucherError('System ledger "Round Off" is missing');

  const drafts = invoicePostings({
    type,
    partyLedgerId: partyLedger.id,
    partyLedgerName: partyLedger.name,
    totals,
    tradeLedgerId: tradeLedger.id,
    tradeLedgerName: tradeLedger.name,
    gstLedgers: {
      cgst: gstLedgers.cgst!.id,
      sgst: gstLedgers.sgst!.id,
      igst: gstLedgers.igst!.id,
      cess: gstLedgers.cess!.id,
    },
    gstLedgerNames,
    gstLedgerGroups: {
      cgst: gstLedgers.cgst!.group as LedgerGroup,
      sgst: gstLedgers.sgst!.group as LedgerGroup,
      igst: gstLedgers.igst!.group as LedgerGroup,
      cess: gstLedgers.cess!.group as LedgerGroup,
    },
    roundOffLedgerId: roundOffLedger.id,
  });

  return { totals, lines: preparedLines, postings: drafts };
}

interface DerivedVoucher {
  totals: VoucherTaxTotals;
  lines: PreparedLine[];
  postings: PostingDraft[];
  partyName: string | null;
  placeOfSupplyCode: string | null;
  supplyType: 'intra' | 'inter' | null;
}

/** One derivation path for create and alter: the numbers, the line rows and the
 *  double entry all come from the same engine, so an altered voucher is posted
 *  exactly the way a fresh one is (blueprint ch38). */
async function derive(input: CreateVoucherInput, firm: typeof clientFirms.$inferSelect): Promise<DerivedVoucher> {
  const meta = VOUCHER_META[input.type];
  const invoiceMode = meta.gst === true;
  let totals: VoucherTaxTotals;
  let preparedLines: PreparedLine[];
  let drafts: PostingDraft[];

  if (invoiceMode) {
    if (!input.partyLedgerId) throw new VoucherError(`${meta.label} needs a party`);
    const prepared = await prepareInvoice(input, {
      stateCode: firm.stateCode,
      isUtgst: firm.isUtgst === 1,
    });
    totals = prepared.totals;
    preparedLines = prepared.lines;
    drafts = prepared.postings;
  } else {
    drafts = ledgerPostings(input.type, input.ledgerLines ?? []);
    if (drafts.length === 0) throw new VoucherError(`${meta.label} needs at least one line`);
    const debitSum = round2(drafts.reduce((sum, draft) => sum + draft.debit, 0));
    totals = {
      subtotal: debitSum,
      cgst: 0,
      sgst: 0,
      igst: 0,
      cess: 0,
      rawTotal: debitSum,
      total: debitSum,
      roundOff: 0,
    };
    preparedLines = drafts.map((draft) => ({
      itemId: null,
      ledgerId: draft.ledgerId,
      ledgerName: draft.ledgerName,
      description: draft.narration ?? null,
      quantity: null,
      unitId: null,
      rate: null,
      taxable: draft.debit > 0 ? draft.debit : draft.credit,
      gstRate: 0,
      cessRate: 0,
      taxability: 'RATE' as Taxability,
      godown: null,
      batchNumber: null,
      expDate: null,
      serialNumbers: null,
    }));
  }

  let partyName: string | null = null;
  if (input.partyLedgerId) {
    const [party] = await db
      .select({ name: ledgers.name })
      .from(ledgers)
      .where(eq(ledgers.id, input.partyLedgerId));
    partyName = party?.name ?? null;
  }

  return {
    totals,
    lines: preparedLines,
    postings: drafts,
    partyName,
    placeOfSupplyCode: invoiceMode ? (input.placeOfSupplyCode ?? firm.stateCode) : null,
    supplyType: invoiceMode
      ? resolveSupplyType(firm.stateCode, input.placeOfSupplyCode ?? firm.stateCode)
      : null,
  };
}

function lineRows(voucherId: number, lines: PreparedLine[]) {
  return lines.map((line, index) => ({
    voucherId,
    seq: index + 1,
    itemId: line.itemId,
    ledgerId: line.ledgerId,
    ledgerName: line.ledgerName,
    description: line.description,
    quantity: line.quantity,
    unitId: line.unitId,
    rate: line.rate,
    taxable: line.taxable,
    gstRate: line.gstRate,
    cessRate: line.cessRate,
    taxability: line.taxability,
    godown: line.godown,
    batchNumber: line.batchNumber,
    expDate: line.expDate,
    serialNumbers: line.serialNumbers,
  }));
}

function postingRows(clientFirmId: number, voucherId: number, date: ISODate, drafts: PostingDraft[]) {
  return drafts.map((draft) => ({
    voucherId,
    clientFirmId,
    date,
    ledgerId: draft.ledgerId,
    ledgerName: draft.ledgerName,
    ledgerGroup: draft.group,
    debit: draft.debit,
    credit: draft.credit,
    narration: draft.narration ?? null,
  }));
}

/** The posting engine must never write an unbalanced leg — create and alter both
 *  assert here so a partial set of journals can't reach the books. */
function assertBalanced(drafts: PostingDraft[], label: string): void {
  const debit = round2(drafts.reduce((sum, draft) => sum + draft.debit, 0));
  const credit = round2(drafts.reduce((sum, draft) => sum + draft.credit, 0));
  if (Math.abs(debit - credit) >= 0.005) {
    throw new VoucherError(`${label}: derived entries do not balance (Dr ${debit} / Cr ${credit}).`);
  }
}

export async function createVoucher(
  input: CreateVoucherInput,
  actor: Actor,
): Promise<{ id: number; number: string; totals: VoucherTaxTotals }> {
  const meta = VOUCHER_META[input.type];
  if (!meta) throw new VoucherError(`Unknown voucher type ${input.type}`);
  if (!meta.posting) throw new VoucherError(`${meta.label} is not a posting voucher in R1`);

  const [firm] = await db.select().from(clientFirms).where(eq(clientFirms.id, input.clientFirmId));
  if (!firm) throw new VoucherError('Client firm not found');
  if (!firm.isActive) throw new VoucherError('Client firm is inactive');

  const derived = await derive(input, firm);
  assertBalanced(derived.postings, meta.label);

  const seq = await nextSeriesNumber(input.clientFirmId, input.type, input.date);
  const number = voucherNumberFormat(input.type, input.date, seq);
  const totals = derived.totals;

  const inserted = await db
    .insert(vouchers)
    .values({
      clientFirmId: input.clientFirmId,
      type: input.type,
      number,
      date: input.date,
      fyLabel: financialYearLabel(input.date),
      refNumber: input.refNumber ?? null,
      partyLedgerId: input.partyLedgerId ?? null,
      partyName: derived.partyName,
      narration: input.narration ?? null,
      placeOfSupplyCode: derived.placeOfSupplyCode,
      supplyType: derived.supplyType,
      subtotal: totals.subtotal,
      cgst: totals.cgst,
      sgst: totals.sgst,
      igst: totals.igst,
      cess: totals.cess,
      roundOff: totals.roundOff,
      total: totals.total,
      status: 'saved',
      version: 1,
      createdByUserId: actor.userId,
      createdAt: nowISO(),
    })
    .returning({ id: vouchers.id });
  const voucherId = inserted[0].id;

  await db.insert(voucherLines).values(lineRows(voucherId, derived.lines));
  await db.insert(postingsTable).values(postingRows(input.clientFirmId, voucherId, input.date, derived.postings));

  recordAudit({
    clientFirmId: input.clientFirmId,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'voucher.create',
    entityType: 'voucher',
    entityId: voucherId,
    detail: { type: input.type, number, total: totals.total, date: input.date, lines: derived.lines.length },
  });

  return { id: voucherId, number, totals };
}

// ---------------------------------------------------------------------------
// Lifecycle: alter with reason, cancel with reason (blueprint §17.4, P-075)
// ---------------------------------------------------------------------------

export interface ReviseVoucherInput extends CreateVoucherInput {
  /** Optional reason field kept on the voucher itself; the full history lives in
   *  audit_events. */
  reason: string;
}

async function loadLiveVoucher(clientFirmId: number, voucherId: number) {
  const [voucher] = await db
    .select()
    .from(vouchers)
    .where(and(eq(vouchers.id, voucherId), eq(vouchers.clientFirmId, clientFirmId)));
  if (!voucher) throw new VoucherError('Voucher not found in this firm');
  return voucher;
}

async function snapshotOf(voucherId: number, fallback: VoucherSnapshot): Promise<VoucherSnapshot> {
  const [row] = await db
    .select({ lines: sql<number>`count(*)` })
    .from(voucherLines)
    .where(eq(voucherLines.voucherId, voucherId));
  return { ...fallback, lineCount: row?.lines ?? 0 };
}

/** Re-post an existing voucher. Lines and journals are rebuilt from scratch
 *  through the same engine as a create, inside one transaction, so the books can
 *  never sit between two versions. */
export async function reviseVoucher(
  voucherId: number,
  input: ReviseVoucherInput,
  actor: Actor,
): Promise<{ number: string; version: number; totals: VoucherTaxTotals; changes: string[] }> {
  const voucher = await loadLiveVoucher(input.clientFirmId, voucherId);
  const meta = VOUCHER_META[voucher.type as VoucherType];
  if (!meta) throw new VoucherError(`Unknown voucher type ${voucher.type}`);

  const reason = checkReason(input.reason, 'alter');
  if (!reason.ok) throw new VoucherError(reason.message);
  const status = canApply(voucher.status, 'alter');
  if (!status.ok) throw new VoucherError(status.message);
  if (input.type !== voucher.type) {
    throw new VoucherError('Voucher type cannot be changed after posting — cancel it and enter a new one.');
  }
  const fy = crossFinancialYearBlocker(voucher.date, input.date);
  if (!fy.ok) throw new VoucherError(fy.message);

  const [firm] = await db.select().from(clientFirms).where(eq(clientFirms.id, input.clientFirmId));
  if (!firm) throw new VoucherError('Client firm not found');
  if (!firm.isActive) throw new VoucherError('Client firm is inactive');

  const before = await snapshotOf(voucherId, {
    number: voucher.number,
    date: voucher.date,
    subtotal: voucher.subtotal,
    cgst: voucher.cgst,
    sgst: voucher.sgst,
    igst: voucher.igst,
    cess: voucher.cess,
    total: voucher.total,
    lineCount: 0,
  });

  const derived = await derive({ ...input, type: voucher.type }, firm);
  assertBalanced(derived.postings, meta.label);

  const after: VoucherSnapshot = {
    number: voucher.number,
    date: input.date,
    subtotal: derived.totals.subtotal,
    cgst: derived.totals.cgst,
    sgst: derived.totals.sgst,
    igst: derived.totals.igst,
    cess: derived.totals.cess,
    total: derived.totals.total,
    lineCount: derived.lines.length,
  };
  const changes = describeChange(before, after);
  const version = voucher.version + 1;

  // better-sqlite3 transactions are synchronous — `.run()` on every statement.
  await db.transaction((tx) => {
    tx.delete(postingsTable).where(eq(postingsTable.voucherId, voucherId)).run();
    tx.delete(voucherLines).where(eq(voucherLines.voucherId, voucherId)).run();
    tx.update(vouchers)
      .set({
        date: input.date,
        refNumber: input.refNumber ?? null,
        partyLedgerId: input.partyLedgerId ?? null,
        partyName: derived.partyName,
        narration: input.narration ?? null,
        placeOfSupplyCode: derived.placeOfSupplyCode,
        supplyType: derived.supplyType,
        subtotal: derived.totals.subtotal,
        cgst: derived.totals.cgst,
        sgst: derived.totals.sgst,
        igst: derived.totals.igst,
        cess: derived.totals.cess,
        roundOff: derived.totals.roundOff,
        total: derived.totals.total,
        version,
        alteredByUserId: actor.userId,
        alteredAt: nowISO(),
        alterReason: reason.message,
      })
      .where(eq(vouchers.id, voucherId))
      .run();
    tx.insert(voucherLines).values(lineRows(voucherId, derived.lines)).run();
    tx
      .insert(postingsTable)
      .values(postingRows(input.clientFirmId, voucherId, input.date, derived.postings))
      .run();
  });

  recordAudit({
    clientFirmId: input.clientFirmId,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'voucher.alter',
    entityType: 'voucher',
    entityId: voucherId,
    detail: {
      type: voucher.type,
      number: voucher.number,
      version,
      reason: reason.message,
      changes,
      before,
      after,
    },
  });

  return { number: voucher.number, version, totals: derived.totals, changes };
}

/** Cancel = the R1 word for "delete". The document keeps its number and lines as
 *  evidence (GSTR-1 Table 10 must still report it), only the journals go. */
export async function cancelVoucher(
  voucherId: number,
  clientFirmId: number,
  reason: string,
  actor: Actor,
): Promise<{ number: string; changes: string[] }> {
  const voucher = await loadLiveVoucher(clientFirmId, voucherId);

  const reasonGuard = checkReason(reason, 'cancel');
  if (!reasonGuard.ok) throw new VoucherError(reasonGuard.message);
  const statusGuard = canApply(voucher.status, 'cancel');
  if (!statusGuard.ok) throw new VoucherError(statusGuard.message);

  const before = await snapshotOf(voucherId, {
    number: voucher.number,
    date: voucher.date,
    subtotal: voucher.subtotal,
    cgst: voucher.cgst,
    sgst: voucher.sgst,
    igst: voucher.igst,
    cess: voucher.cess,
    total: voucher.total,
    lineCount: 0,
  });

  await db.transaction((tx) => {
    tx.delete(postingsTable).where(eq(postingsTable.voucherId, voucherId)).run();
    tx.update(vouchers)
      .set({
        status: 'cancelled',
        cancelledByUserId: actor.userId,
        cancelledAt: nowISO(),
        cancelReason: reasonGuard.message,
      })
      .where(eq(vouchers.id, voucherId))
      .run();
  });

  recordAudit({
    clientFirmId,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'voucher.cancel',
    entityType: 'voucher',
    entityId: voucherId,
    detail: {
      type: voucher.type,
      number: voucher.number,
      reason: reasonGuard.message,
      removed: { total: voucher.total, taxable: voucher.subtotal, lines: before.lineCount },
    },
  });

  return {
    number: voucher.number,
    changes: [`journals removed (${before.lineCount} line${before.lineCount === 1 ? '' : 's'} kept as evidence)`],
  };
}
