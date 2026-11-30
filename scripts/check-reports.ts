// Dev harness for the R1 report registers and the F-10 grid (#23). It runs the same
// pure functions the screens call against the demo database and cross-checks every
// new register against a number that already exists elsewhere in the books — the
// trial balance for the money books, the debtor ledgers for the grid's receivables,
// the stored journals for the register roll-up. Usage: npx tsx scripts/check-reports.ts [firmCode]
// Read-only apart from the favourite toggle, which is switched back before exiting.
import { and, asc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import { db } from '../src/db';
import { clientFirms, postings, users, vouchers } from '../src/db/schema';
import { projectDataset } from '../src/lib/server/projection';
import {
  bankBook,
  cashBook,
  groupSummary,
  ledgerUsage,
  voucherTypeRollup,
  type RegisterVoucherRow,
} from '../src/lib/domain/books';
import { accountBalances, trialBalance } from '../src/lib/domain/accounts';
import {
  BOOKS_LAG_DAYS,
  BOOKS_STATUS_LABEL,
  BOOKS_STALE_DAYS,
  buildCompanyRollup,
  defaultReturnPeriod,
  listAuditActions,
  listAuditEvents,
  listUserActivity,
  summariseRollup,
  toggleCompanyPin,
  type BooksStatus,
} from '../src/lib/server/rollupService';
import { verifyAuditChain } from '../src/lib/server/audit';
import { fyBounds, isoDateOr, monthBounds, todayLocal } from '../src/lib/domain/date';
import { round2 } from '../src/lib/domain/money';

let failures = 0;
let checks = 0;

function check(label: string, ok: boolean, extra = ''): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${label}${extra ? ` — ${extra}` : ''}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

function money(value: number): string {
  return value.toFixed(2);
}

/** The register screen's column list — selecting it here means the harness totals
 *  exactly the rows the page hands to voucherTypeRollup(). */
const registerColumns = {
  id: vouchers.id,
  number: vouchers.number,
  type: vouchers.type,
  date: vouchers.date,
  partyName: vouchers.partyName,
  refNumber: vouchers.refNumber,
  narration: vouchers.narration,
  placeOfSupplyCode: vouchers.placeOfSupplyCode,
  supplyType: vouchers.supplyType,
  subtotal: vouchers.subtotal,
  cgst: vouchers.cgst,
  sgst: vouchers.sgst,
  igst: vouchers.igst,
  cess: vouchers.cess,
  roundOff: vouchers.roundOff,
  total: vouchers.total,
  status: vouchers.status,
  version: vouchers.version,
  fyLabel: vouchers.fyLabel,
} as const;

async function main() {
  const codeArg = process.argv[2] ?? 'sharma-electronics-pvt-ltd';
  const [firm] = await db.select().from(clientFirms).where(eq(clientFirms.code, codeArg));
  if (!firm) {
    console.error(`Unknown firm code ${codeArg}`);
    process.exit(1);
  }

  // The grid's favourite column is per-user, so the harness needs a real CA-side id:
  // company_pins has a foreign key on user_id, which a made-up id would trip.
  const [caUser] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(eq(users.caFirmId, firm.caFirmId), inArray(users.role, ['ca_admin', 'ca_staff'])))
    .orderBy(asc(users.id))
    .limit(1);
  if (!caUser) {
    console.error('This practice needs a CA-side user to run the grid and trail checks.');
    process.exit(1);
  }

  const dataset = await projectDataset(firm.id);
  const fy = fyBounds(todayLocal());
  const from = fy.from;
  const to = todayLocal();

  console.log(
    `\n${firm.name} (${firm.code}) · ${dataset.entries.length} postings · ${dataset.vouchers.length} live documents`,
  );

  // ---- R-004 cash book -------------------------------------------------------
  const cash = cashBook(dataset, from, to);
  check(
    'cash book ties (opening + receipts − payments = closing)',
    Math.abs(cash.opening + cash.receipts - cash.payments - cash.closing) < 0.005,
    `${money(cash.opening)} + ${money(cash.receipts)} − ${money(cash.payments)} = ${money(cash.closing)}`,
  );
  const groupNet = (groups: string[], asOf: string) =>
    round2(
      accountBalances(dataset, { to: asOf })
        .filter((row) => groups.includes(row.group))
        .reduce((sum, row) => sum + row.net, 0),
    );
  const tbCash = groupNet(['cash'], to);
  check(
    'cash book closing equals the trial-balance cash net',
    Math.abs(cash.closing - tbCash) < 0.005,
    `${money(cash.closing)} vs ${money(tbCash)}`,
  );
  const dayReceipts = round2(cash.days.reduce((sum, day) => sum + day.receipts, 0));
  const dayPayments = round2(cash.days.reduce((sum, day) => sum + day.payments, 0));
  check(
    'day-wise summary adds to the book totals',
    Math.abs(dayReceipts - cash.receipts) < 0.005 && Math.abs(dayPayments - cash.payments) < 0.005,
    `${money(dayReceipts)} in / ${money(dayPayments)} out over ${cash.days.length} days`,
  );
  const lineCount = cash.sections.reduce((sum, section) => sum + section.lines.length, 0);
  const postingsIntoCash = dataset.entries.filter(
    (entry) => entry.group === 'cash' && entry.date >= from && entry.date <= to,
  ).length;
  check(
    'every cash posting prints as a book line',
    lineCount === postingsIntoCash,
    `${lineCount} lines / ${postingsIntoCash} postings`,
  );
  const sectionClosing = round2(cash.sections.reduce((sum, section) => sum + section.closing, 0));
  check(
    'per-ledger closings add to the book closing',
    Math.abs(sectionClosing - cash.closing) < 0.005,
    money(sectionClosing),
  );
  const runningOk = cash.sections.every((section) =>
    section.lines.every(
      (line, index) =>
        Math.abs(
          line.running -
            round2(section.opening + section.lines.slice(0, index + 1).reduce((s, l) => s + l.in - l.out, 0)),
        ) < 0.005,
    ),
  );
  check('the running balance column is a real running total', runningOk, `${cash.sections.length} cash ledger(s)`);
  // Particulars is the column that says whose money moved. A voucher with no
  // stored party must still name the ledger on the other side, or the book reads
  // as a list of rupee amounts with no counterparties — which is what the seeded
  // receipts and payments looked like on screen.
  const bookLines = cash.sections.flatMap((section) =>
    section.lines.map((line) => ({ ledgerId: section.ledgerId, line })),
  );
  const otherSide = new Map<number, string[]>();
  for (const entry of dataset.entries) {
    const legs = otherSide.get(entry.voucherId) ?? [];
    if (!legs.includes(entry.ledgerName)) legs.push(entry.ledgerName);
    otherSide.set(entry.voucherId, legs);
  }
  const blankParticulars = bookLines.filter(({ line }) => !line.particulars);
  const overruledParty = bookLines.filter(({ line }) => line.party && line.particulars !== line.party);
  check(
    'every book line names a party or the ledger on the other side',
    blankParticulars.length === 0 && overruledParty.length === 0,
    `${bookLines.length} line(s), ${bookLines.filter(({ line }) => !line.party).length} without a stored party` +
      (blankParticulars.length ? ` — blank: ${blankParticulars.map((x) => x.line.voucherNumber).join(', ')}` : ''),
  );
  const derivedParticulars = bookLines.every(({ line }) => {
    if (line.party) return true;
    const legs = otherSide.get(line.voucherId) ?? [];
    return legs.some((name) => line.particulars.includes(name));
  });
  check('a derived particular is a real ledger name from that voucher', derivedParticulars);
  check(
    'contra is a memo, not extra money',
    cash.transfers <= cash.receipts && cash.transfers <= cash.payments,
    `contra ${money(cash.transfers)}`,
  );

  // ---- R-005 / R-006 bank book ----------------------------------------------
  const bankAll = bankBook(dataset, from, to);
  const tbBank = groupNet(['bank'], to);
  check(
    'bank book (all accounts) closing equals the trial-balance bank net',
    Math.abs(bankAll.closing - tbBank) < 0.005,
    `${money(bankAll.closing)} vs ${money(tbBank)}`,
  );
  const perAccount = bankAll.sections.map((section) => bankBook(dataset, from, to, section.ledgerId));
  const singleSum = round2(perAccount.reduce((sum, book) => sum + book.closing, 0));
  check(
    'single-account books (R-006) sum to the all-accounts book (R-005)',
    Math.abs(singleSum - bankAll.closing) < 0.005,
    `${perAccount.length} account(s) → ${money(singleSum)}`,
  );
  check(
    'each single-account book ties on its own',
    perAccount.every((book) => Math.abs(book.opening + book.receipts - book.payments - book.closing) < 0.005),
  );
  // Which bank ledgers deserve a page is decided by the balance brought forward to
  // `from`, so assert the selection against the same rule read straight off the data.
  const expectedBankSections = dataset.accounts
    .filter((account) => account.group === 'bank')
    .filter((account) => {
      const signed = account.openingIsCredit
        ? -Math.abs(account.openingBalance)
        : Math.abs(account.openingBalance);
      const brought = round2(
        signed +
          dataset.entries
            .filter((entry) => entry.ledgerId === account.id && entry.date < from)
            .reduce((sum, entry) => sum + entry.debit - entry.credit, 0),
      );
      const lines = dataset.entries.filter(
        (entry) => entry.ledgerId === account.id && entry.date >= from && entry.date <= to,
      ).length;
      return Math.abs(brought) > 0 || lines > 0;
    })
    .map((account) => account.id)
    .sort((a, b) => a - b);
  check(
    'a bank ledger with nothing brought forward and no movement is not shown',
    JSON.stringify(bankAll.sections.map((section) => section.ledgerId).sort((a, b) => a - b)) ===
      JSON.stringify(expectedBankSections),
    `${bankAll.sections.length} of ${dataset.accounts.filter((a) => a.group === 'bank').length} bank ledgers listed`,
  );

  // ---- R-020 group summary ---------------------------------------------------
  const summary = groupSummary(dataset, from, to);
  const parentEqualsChildren = summary.sides.every(
    (side) =>
      Math.abs(side.closing - round2(side.groups.reduce((sum, group) => sum + group.closing, 0))) < 0.005 &&
      Math.abs(side.debit - round2(side.groups.reduce((sum, group) => sum + group.debit, 0))) < 0.005 &&
      side.groups.every(
        (group) =>
          Math.abs(group.closing - round2(group.ledgers.reduce((sum, ledger) => sum + ledger.closing, 0))) < 0.005 &&
          group.ledgerCount === group.ledgers.length,
      ),
  );
  check('group summary: every parent equals the sum of its children', parentEqualsChildren);
  const tb = trialBalance(dataset, to);
  const tbClosing = round2(tb.rows.reduce((sum, row) => sum + row.debitBalance - row.creditBalance, 0));
  check(
    'group summary closings equal the trial-balance Dr−Cr',
    Math.abs(summary.closing - tbClosing) < 0.005,
    `${money(summary.closing)} vs ${money(tbClosing)}`,
  );
  // The period columns must be the journals, not the projection's arithmetic:
  // straight SQL over the postings table for the same range.
  const moved = await db
    .select({
      debit: sql<number>`sum(${postings.debit})`.mapWith(Number),
      credit: sql<number>`sum(${postings.credit})`.mapWith(Number),
    })
    .from(postings)
    .where(and(eq(postings.clientFirmId, firm.id), gte(postings.date, from), lte(postings.date, to)));
  check(
    'group summary period Dr/Cr equal the postings table for the same range',
    Math.abs(summary.debit - round2(moved[0]?.debit ?? 0)) < 0.005 &&
      Math.abs(summary.credit - round2(moved[0]?.credit ?? 0)) < 0.005,
    `${money(summary.debit)} / ${money(summary.credit)}`,
  );
  check(
    'group summary ledger count equals the trial-balance row count',
    summary.sides.reduce((sum, side) => sum + side.groups.reduce((n, group) => n + group.ledgerCount, 0), 0) ===
      tb.rows.length,
    `${tb.rows.length} ledgers`,
  );
  check(
    'a balanced chart nets to nil, and the screen reports the same figure',
    Math.abs(summary.difference - tbClosing) < 0.005 && Math.abs(tb.difference) < 0.005,
    `difference ${money(summary.difference)} · TB ${money(tb.debitTotal)} = ${money(tb.creditTotal)}`,
  );

  // ---- R-021 / R-022 masters usage ------------------------------------------
  const usage = ledgerUsage(dataset);
  check(
    'usage rows cover every non-derived account',
    usage.length === dataset.accounts.filter((account) => !(account.isSystem && account.id < 0)).length,
    `${usage.length} ledgers`,
  );
  const neverUsed = usage.filter((row) => row.unused);
  check(
    'a ledger is only "never used" when it has neither postings nor an opening',
    neverUsed.every((row) => !row.hasOpening && row.postings === 0),
    `${neverUsed.length} never used · ${usage.filter((r) => r.postings === 0 && r.hasOpening).length} opening-only · ${
      usage.filter((r) => r.postings > 0).length
    } live`,
  );
  const lastDates = new Map<number, string>();
  const firstDates = new Map<number, string>();
  for (const entry of dataset.entries) {
    const last = lastDates.get(entry.ledgerId);
    if (!last || entry.date > last) lastDates.set(entry.ledgerId, entry.date);
    const first = firstDates.get(entry.ledgerId);
    if (!first || entry.date < first) firstDates.set(entry.ledgerId, entry.date);
  }
  check(
    'last-used / first-used equal the newest and oldest posting dates',
    usage.every(
      (row) =>
        (row.lastUsed ?? null) === (lastDates.get(row.ledgerId) ?? null) &&
        (row.firstUsed ?? null) === (firstDates.get(row.ledgerId) ?? null),
    ),
  );
  check(
    'debit and credit columns are the postings, not invented figures',
    usage.every((row) => {
      const rows = dataset.entries.filter((entry) => entry.ledgerId === row.ledgerId);
      return (
        row.postings === rows.length &&
        Math.abs(row.debit - round2(rows.reduce((sum, e) => sum + e.debit, 0))) < 0.005 &&
        Math.abs(row.credit - round2(rows.reduce((sum, e) => sum + e.credit, 0))) < 0.005 &&
        row.vouchers === new Set(rows.map((e) => e.voucherId)).size
      );
    }),
  );

  // ---- R-028 voucher register -----------------------------------------------
  const registerRows: RegisterVoucherRow[] = await db
    .select(registerColumns)
    .from(vouchers)
    .where(and(eq(vouchers.clientFirmId, firm.id), gte(vouchers.date, from), lte(vouchers.date, to)));
  const rollup = voucherTypeRollup(registerRows);
  const live = registerRows.filter((row) => row.status !== 'cancelled');
  const cancelled = registerRows.length - live.length;
  check(
    'register doc count includes cancelled documents',
    rollup.totals.count === registerRows.length,
    `${rollup.totals.count} docs · ${cancelled} cancelled`,
  );
  check(
    'register money excludes cancelled documents',
    Math.abs(rollup.totals.total - round2(live.reduce((sum, row) => sum + row.total, 0))) < 0.005 &&
      rollup.totals.cancelled === cancelled,
    money(rollup.totals.total),
  );
  check(
    'per-type rows add up to the footer',
    Math.abs(round2(rollup.byType.reduce((sum, row) => sum + row.total, 0)) - rollup.totals.total) < 0.005 &&
      rollup.byType.reduce((sum, row) => sum + row.count, 0) === rollup.totals.count,
    `${rollup.byType.length} types`,
  );
  const salesRow = rollup.byType.find((row) => row.type === 'sales');
  const salesDocs = registerRows.filter((row) => row.type === 'sales');
  const salesLive = salesDocs.filter((row) => row.status !== 'cancelled');
  check(
    'the sales row matches a hand count of the same rows',
    (salesRow?.count ?? 0) === salesDocs.length &&
      Math.abs((salesRow?.total ?? 0) - round2(salesLive.reduce((sum, row) => sum + row.total, 0))) < 0.005 &&
      (salesRow?.cancelled ?? 0) === salesDocs.length - salesLive.length,
    `${salesRow?.count} docs · ${money(salesRow?.total ?? 0)}`,
  );
  check(
    'tax column is the four heads, not the invoice total',
    Math.abs(
      rollup.totals.tax - round2(live.reduce((sum, row) => sum + row.cgst + row.sgst + row.igst + row.cess, 0)),
    ) < 0.005,
    `${money(rollup.totals.tax)} tax on ${money(rollup.totals.subtotal)} taxable`,
  );

  // ---- cancelled documents must not move anything ---------------------------
  const cancelledRows = await db
    .select({ id: vouchers.id, number: vouchers.number })
    .from(vouchers)
    .where(and(eq(vouchers.clientFirmId, firm.id), eq(vouchers.status, 'cancelled')));
  check(
    'cancelled documents are out of the projection (journals + document list)',
    dataset.entries.every((entry) => !cancelledRows.some((row) => row.id === entry.voucherId)) &&
      dataset.vouchers.every((row) => !cancelledRows.some((cancelled) => cancelled.id === row.id)),
    `${cancelledRows.length} cancelled in the firm (${cancelledRows.map((r) => r.number).join(', ') || 'none'})`,
  );

  // ---- F-10 company grid -----------------------------------------------------
  const period = defaultReturnPeriod();
  const grid = await buildCompanyRollup(firm.caFirmId, { period, userId: caUser.id, today: to });
  const firmCount = (
    await db.select({ id: clientFirms.id }).from(clientFirms).where(eq(clientFirms.caFirmId, firm.caFirmId))
  ).length;
  check(
    'grid has one row per client firm in the practice',
    grid.rows.length === firmCount && grid.period === period,
    `${grid.rows.length} rows for ${period} (${grid.from} → ${grid.to})`,
  );
  check(
    'every row carries a books status and two return cells with due dates',
    grid.rows.every(
      (row) =>
        Boolean(BOOKS_STATUS_LABEL[row.booksStatus]) &&
        /^\d{4}-\d{2}-\d{2}$/.test(row.gstr1.due) &&
        /^\d{4}-\d{2}-\d{2}$/.test(row.gstr3b.due) &&
        (row.booksStatus === 'never' ? row.lastEntryDate === null : Boolean(row.lastEntryDate)),
    ),
    grid.rows.map((row) => `${row.code}:${row.booksStatus}`).join(' '),
  );
  const thisFirm = grid.rows.find((row) => row.firmId === firm.id);
  check('the demo firm is in the grid', Boolean(thisFirm), thisFirm?.lastEntryDate ?? '');
  const periodVouchers = await db
    .select({ total: vouchers.total, type: vouchers.type, status: vouchers.status })
    .from(vouchers)
    .where(
      and(
        eq(vouchers.clientFirmId, firm.id),
        gte(vouchers.date, grid.from),
        lte(vouchers.date, grid.to),
        ne(vouchers.status, 'cancelled'),
      ),
    );
  const manualSales = round2(
    periodVouchers.reduce(
      (sum, row) => sum + (row.type === 'sales' ? row.total : row.type === 'credit_note' ? -row.total : 0),
      0,
    ),
  );
  check(
    'grid sales column equals invoices minus credit notes for the period',
    Math.abs((thisFirm?.salesInPeriod ?? 0) - manualSales) < 0.005,
    `${money(thisFirm?.salesInPeriod ?? 0)} vs ${money(manualSales)}`,
  );
  check(
    'grid voucher count equals the live documents in the period',
    (thisFirm?.vouchersInPeriod ?? -1) === periodVouchers.length,
    `${thisFirm?.vouchersInPeriod} vs ${periodVouchers.length}`,
  );
  const debtorClosing = round2(
    accountBalances(dataset, { to: grid.to })
      .filter((row) => row.group === 'debtor')
      .reduce((sum, row) => sum + row.net, 0),
  );
  check(
    'grid receivables equal the debtor group closing at the period end',
    Math.abs((thisFirm?.receivables ?? 0) - debtorClosing) < 0.005,
    `${money(thisFirm?.receivables ?? 0)} vs ${money(debtorClosing)}`,
  );
  check(
    'header totals can be recomputed over a filtered subset',
    summariseRollup(grid.rows.filter((row) => row.booksStatus === 'current')).companies ===
      grid.rows.filter((row) => row.booksStatus === 'current').length &&
      summariseRollup([]).companies === 0,
    `${grid.totals.current} current of ${grid.totals.companies}`,
  );

  // The demo practice's journals sit in April–June, so the default grid (last complete
  // month) is legitimately empty and the two checks above pass against zeros. Read the
  // firm's first billing month too, so the sales and voucher columns meet real numbers.
  const [firstSale] = await db
    .select({ date: vouchers.date })
    .from(vouchers)
    .where(and(eq(vouchers.clientFirmId, firm.id), eq(vouchers.type, 'sales'), ne(vouchers.status, 'cancelled')))
    .orderBy(asc(vouchers.date))
    .limit(1);
  const busyPeriod = firstSale ? firstSale.date.slice(0, 7) : period;
  const trading = await buildCompanyRollup(firm.caFirmId, { period: busyPeriod, userId: caUser.id, today: to });
  const tradingRow = trading.rows.find((row) => row.firmId === firm.id);
  const tradingDocs: RegisterVoucherRow[] = await db
    .select(registerColumns)
    .from(vouchers)
    .where(
      and(
        eq(vouchers.clientFirmId, firm.id),
        gte(vouchers.date, trading.from),
        lte(vouchers.date, trading.to),
      ),
    );
  const manualNet = (rows: RegisterVoucherRow[]) =>
    round2(
      rows
        .filter((row) => row.status !== 'cancelled')
        .reduce((sum, row) => sum + (row.type === 'sales' ? row.total : row.type === 'credit_note' ? -row.total : 0), 0),
    );
  check(
    `the billing month (${busyPeriod}) reports non-zero sales and voucher columns`,
    (tradingRow?.salesInPeriod ?? 0) > 0 && (tradingRow?.vouchersInPeriod ?? 0) > 0,
    `${money(tradingRow?.salesInPeriod ?? 0)} over ${tradingRow?.vouchersInPeriod} documents`,
  );
  check(
    'the sales column is invoices minus credit notes in that period',
    Math.abs((tradingRow?.salesInPeriod ?? 0) - manualNet(tradingDocs)) < 0.005,
    `${money(tradingRow?.salesInPeriod ?? 0)} vs ${money(manualNet(tradingDocs))}`,
  );
  // §6.3 column 6, re-derived here instead of imported: the gap is measured to the
  // period end (or today, if the period is in the future), and an entry after the
  // period end reads as zero days.
  const expectedStatus = (lastEntryDate: string | null, isActive: boolean, periodEnd: string): BooksStatus => {
    if (!isActive) return 'locked';
    if (!lastEntryDate) return 'never';
    const reference = periodEnd < to ? periodEnd : to;
    const days = Math.round(
      (Date.parse(`${reference}T00:00:00Z`) - Date.parse(`${lastEntryDate}T00:00:00Z`)) / 86_400_000,
    );
    return days <= BOOKS_LAG_DAYS ? 'current' : days <= BOOKS_STALE_DAYS ? 'behind' : 'stale';
  };
  const statusOk = grid.rows.every(
    (row) => row.booksStatus === expectedStatus(row.lastEntryDate, row.isActive, grid.period),
  );
  check(
    'every books status is the gap to the period end, bucketed as the contract says',
    statusOk && tradingRow?.booksStatus === expectedStatus(tradingRow?.lastEntryDate ?? null, tradingRow?.isActive ?? true, trading.to),
    `default ${grid.rows.map((r) => `${r.code}:${r.booksStatus}/${r.daysSinceEntry}`).join(' ')} · ${busyPeriod} ${tradingRow?.booksStatus}`,
  );
  const tradingDebtors = round2(
    accountBalances(dataset, { to: trading.to })
      .filter((row) => row.group === 'debtor')
      .reduce((sum, row) => sum + row.net, 0),
  );
  check(
    'the receivables column reads as at the chosen period end',
    Math.abs((tradingRow?.receivables ?? 0) - tradingDebtors) < 0.005 &&
      (tradingRow?.vouchersInPeriod ?? 0) !== (thisFirm?.vouchersInPeriod ?? 0),
    `${money(tradingRow?.receivables ?? 0)} at ${trading.to} vs ${money(thisFirm?.receivables ?? 0)} at ${grid.to}`,
  );

  // Favourite toggle writes, then writes back.
  const wasPinned = thisFirm?.pinned ?? false;
  const toggled = await toggleCompanyPin(caUser.id, firm.caFirmId, firm.id);
  const afterToggle = await buildCompanyRollup(firm.caFirmId, { period, userId: caUser.id, today: to });
  check(
    'shortlist star toggles and the grid sees it',
    toggled.pinned === !wasPinned && (afterToggle.rows.find((row) => row.firmId === firm.id)?.pinned ?? false) === !wasPinned,
    `pinned=${!wasPinned}`,
  );
  await toggleCompanyPin(caUser.id, firm.caFirmId, firm.id);
  const afterRevert = await buildCompanyRollup(firm.caFirmId, { period, userId: caUser.id, today: to });
  check(
    'toggle is idempotent in both directions',
    (afterRevert.rows.find((row) => row.firmId === firm.id)?.pinned ?? !wasPinned) === wasPinned,
    'restored',
  );

  // ---- R-031 audit trail / R-032 users --------------------------------------
  const chain = verifyAuditChain();
  check(
    'audit hash chain verifies',
    chain.ok,
    chain.ok ? `${chain.checked} events${chain.truncated ? ' (cap reached)' : ''}` : `broken at #${chain.brokenAtId}`,
  );
  const events = await listAuditEvents({ caFirmId: firm.caFirmId, limit: 50 });
  check(
    'trail returns scoped rows, newest first',
    events.length > 0 &&
      events.length <= 50 &&
      events.every((row, index) => index === 0 || events[index - 1].id >= row.id),
    `${events.length} events, newest ${events[0]?.action ?? '—'}`,
  );
  const actions = await listAuditActions(firm.caFirmId);
  const prefixes = new Set(events.map((row) => row.action.split('.')[0]));
  check(
    'the action filter offers every prefix the trail contains',
    actions.length > 0 && Array.from(prefixes).every((prefix) => actions.some((action) => action.startsWith(prefix))),
    `${actions.length} distinct actions`,
  );
  const voucherEvents = await listAuditEvents({ caFirmId: firm.caFirmId, action: 'voucher', limit: 10 });
  check(
    'the prefix filter narrows without breaking scope',
    voucherEvents.length > 0 && voucherEvents.every((row) => row.action.startsWith('voucher')),
    `${voucherEvents.length} voucher events`,
  );
  const foreign = await listAuditEvents({ caFirmId: -1, limit: 10 });
  check('a foreign caFirmId sees nothing', foreign.length === 0, `${foreign.length} rows`);

  const practiceUsers = await listUserActivity(firm.caFirmId, to);
  check(
    'user register reports every practice user with a sane idle count',
    practiceUsers.length > 0 &&
      practiceUsers.every((row) => row.daysSinceLogin == null || row.daysSinceLogin >= 0),
    `${practiceUsers.length} users · ${practiceUsers.filter((row) => !row.lastLoginAt).length} never logged in · ${
      practiceUsers.filter((row) => row.permissionChanges > 0).length
    } with permission changes`,
  );
  // R-032's header splits "never signed in" from "idle N+ days", and the Idle
  // column prints a dash for the first and a number for the second. That only
  // reads true if the two flags agree row by row — a user with a login date but
  // no idle figure, or the other way round, would make the sentence wrong.
  check(
    'a user either has a last login with an idle figure, or has neither',
    practiceUsers.every((row) => Boolean(row.lastLoginAt) === (row.daysSinceLogin != null)),
    `${practiceUsers.filter((row) => !row.lastLoginAt).length} never signed in · ${
      practiceUsers.filter((row) => row.lastLoginAt).length
    } with a login date`,
  );
  check(
    'seeded users are all in the practice',
    practiceUsers.some((row) => row.role === 'firm_owner') &&
      practiceUsers.some((row) => row.role === 'firm_viewer') &&
      practiceUsers.some((row) => row.role === 'ca_admin'),
    Array.from(new Set(practiceUsers.map((row) => row.role))).join(', '),
  );

  // ---- period scoping sanity -------------------------------------------------
  const month = monthBounds(to);
  const monthBook = cashBook(dataset, month.from, month.to);
  const monthCashLines = dataset.entries.filter(
    (entry) => entry.group === 'cash' && entry.date >= month.from && entry.date <= month.to,
  ).length;
  check(
    'a quiet month still shows the cash ledger with its balance brought forward',
    Math.abs(monthBook.opening + monthBook.receipts - monthBook.payments - monthBook.closing) < 0.005 &&
      Math.abs(monthBook.closing - groupNet(['cash'], month.to)) < 0.005 &&
      (monthCashLines > 0 || monthBook.sections.length === cash.sections.length),
    `${month.from} → ${month.to}: ${money(monthBook.closing)} over ${monthBook.sections.length} ledger(s), ${monthCashLines} lines`,
  );
  const groupMonth = groupSummary(dataset, month.from, month.to);
  check(
    'group summary opening for a mid-year period equals the prior closing',
    Math.abs(groupMonth.opening - groupSummary(dataset, from, monthBounds(to, -1).to).closing) < 0.005,
    `${money(groupMonth.opening)}`,
  );
  check('a malformed query-string date falls back to the fiscal year', isoDateOr('2026-13-45', from) === from);
  check('a well-formed query-string date is kept', isoDateOr('2026-04-01', from) === '2026-04-01');

  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
