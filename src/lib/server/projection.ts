// SQL → ErpDataset projection. The lifted accounts maths (accounts.ts) keeps
// its prototype signatures and runs over this projection — blueprint §11's
// "lift-and-shift behind projections" verdict. Also derives stock movements
// with weighted-average cost at the time of each outward movement.
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { items, ledgers, postings, voucherLines, vouchers } from '@/db/schema';
import type { LedgerGroup } from '@/lib/domain/types';
import { round2 } from '@/lib/domain/money';
import type { ErpDataset, ProjectedEntry, ProjectedStockMovement } from '@/lib/domain/accounts';

// Which voucher types move stock, and in which direction, for the derived
// movement ledger. stock_journal is deliberately absent: it is a transfer
// between godowns, so it nets to zero quantity and R1 does not post it.
const STOCK_IN = ['purchase', 'credit_note'];
const STOCK_OUT = ['sales', 'debit_note'];

// Derived ids for the opening-stock entry (negative → can never collide with
// SQLite rowids). Item masters carry openingQty/openingRate, but the GL never
// sees that value: capital ends up understated by the contributed stock and
// the balance sheet is out by exactly the opening stock value. Tally carries
// stock opening balances inside the books — the projection does the same with
// two derived accounts (the stock asset and the equity that funded it), so no
// stored ledger can drift out of sync with the item masters.
const OPENING_STOCK_ID = -1;
const OPENING_STOCK_CAPITAL_ID = -2;

export async function projectDataset(clientFirmId: number): Promise<ErpDataset> {
  const [ledgerRows, postingRows, itemRows, voucherRows, lineRows] = await Promise.all([
    db.select().from(ledgers).where(eq(ledgers.clientFirmId, clientFirmId)),
    db
      .select()
      .from(postings)
      .where(eq(postings.clientFirmId, clientFirmId))
      .orderBy(postings.date, postings.id),
    db.select().from(items).where(eq(items.clientFirmId, clientFirmId)),
    db
      .select()
      .from(vouchers)
      .where(eq(vouchers.clientFirmId, clientFirmId))
      .orderBy(vouchers.date, vouchers.id),
    db
      .select({
        voucherId: voucherLines.voucherId,
        itemId: voucherLines.itemId,
        quantity: voucherLines.quantity,
        rate: voucherLines.rate,
      })
      .from(voucherLines)
      .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
      .where(eq(vouchers.clientFirmId, clientFirmId)),
  ]);

  const accounts = ledgerRows.map((ledger) => ({
    id: ledger.id,
    name: ledger.name,
    group: ledger.group as LedgerGroup,
    openingBalance: ledger.openingBalance,
    openingIsCredit: ledger.openingIsCredit === 1,
    isSystem: ledger.isSystem === 1,
  }));

  const openingStockValue = round2(
    itemRows.reduce((sum, item) => sum + item.openingQty * item.openingRate, 0),
  );
  if (openingStockValue !== 0) {
    accounts.push(
      {
        id: OPENING_STOCK_ID,
        name: 'Opening Stock',
        group: 'asset',
        openingBalance: openingStockValue,
        openingIsCredit: false,
        isSystem: true,
      },
      {
        id: OPENING_STOCK_CAPITAL_ID,
        name: 'Capital — Opening Stock',
        group: 'capital',
        openingBalance: openingStockValue,
        openingIsCredit: true,
        isSystem: true,
      },
    );
  }

  // A cancelled voucher has its number kept for GSTR-1 Table 10 but its postings
  // deleted (§17.4). It must not move stock or be counted as a document either,
  // so the whole projection works on the live set.
  const liveVoucherRows = voucherRows.filter((v) => v.status !== 'cancelled');
  const liveVoucherIds = new Set(liveVoucherRows.map((v) => v.id));
  const voucherById = new Map(liveVoucherRows.map((v) => [v.id, v]));

  const entries: ProjectedEntry[] = postingRows
    .filter((row) => liveVoucherIds.has(row.voucherId))
    .map((row) => {
      const voucher = voucherById.get(row.voucherId);
      return {
        date: row.date,
        ledgerId: row.ledgerId,
        ledgerName: row.ledgerName,
        group: row.ledgerGroup as LedgerGroup,
        debit: row.debit,
        credit: row.credit,
        voucherId: row.voucherId,
        voucherType: voucher?.type ?? '',
        voucherNumber: voucher?.number ?? '',
        partyName: voucher?.partyName ?? null,
        refNumber: voucher?.refNumber ?? null,
        narration: voucher?.narration ?? null,
      };
    });

  const stockItems = itemRows.map((item) => ({
    id: item.id,
    name: item.name,
    openingQty: item.openingQty,
    openingRate: item.openingRate,
  }));

  const stockMovements = deriveStockMovements(
    liveVoucherRows.map((v) => ({ id: v.id, type: v.type, date: v.date })),
    lineRows,
    stockItems,
  );

  return {
    accounts,
    entries,
    vouchers: liveVoucherRows.map((v) => ({ id: v.id, type: v.type, date: v.date })),
    stockItems,
    stockMovements,
  };
}

/** Outward movements are valued at the weighted-average cost on that day,
 *  mirroring the prototype's inventory valuation. */
function deriveStockMovements(
  voucherRows: { id: number; type: string; date: string }[],
  lineRows: { voucherId: number; itemId: number | null; quantity: number | null; rate: number | null }[],
  stockItems: { id: number; openingQty: number; openingRate: number }[],
): ProjectedStockMovement[] {
  const voucherById = new Map(voucherRows.map((v) => [v.id, v]));
  const candidates: { itemId: number; date: string; voucherId: number; qty: number; rate: number; direction: 'in' | 'out' }[] = [];

  for (const line of lineRows) {
    if (!line.itemId) continue;
    const voucher = voucherById.get(line.voucherId);
    if (!voucher) continue;
    const qty = line.quantity ?? 0;
    if (qty <= 0) continue;
    const direction = STOCK_IN.includes(voucher.type) ? 'in' : STOCK_OUT.includes(voucher.type) ? 'out' : null;
    if (!direction) continue;
    const rate = line.rate ?? 0;
    candidates.push({ itemId: line.itemId, date: voucher.date, voucherId: voucher.id, qty, rate, direction });
  }

  candidates.sort(
    (a, b) => a.date.localeCompare(b.date) || a.voucherId - b.voucherId,
  );

  // Running weighted average per item.
  const state = new Map<number, { qty: number; value: number }>();
  for (const item of stockItems) {
    state.set(item.id, { qty: item.openingQty, value: round2(item.openingQty * item.openingRate) });
  }

  const movements: ProjectedStockMovement[] = [];
  for (const candidate of candidates) {
    const running = state.get(candidate.itemId);
    if (!running) continue;
    if (candidate.direction === 'in') {
      const value = round2(candidate.qty * candidate.rate);
      running.qty = round2(running.qty + candidate.qty);
      running.value = round2(running.value + value);
      movements.push({ itemId: candidate.itemId, date: candidate.date, qty: candidate.qty, value });
    } else {
      const costRate = running.qty > 0 ? running.value / running.qty : candidate.rate;
      const value = round2(candidate.qty * costRate);
      running.qty = round2(running.qty - candidate.qty);
      running.value = round2(Math.max(0, running.value - value));
      movements.push({ itemId: candidate.itemId, date: candidate.date, qty: -candidate.qty, value: -value });
    }
  }
  return movements;
}
