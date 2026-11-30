// Dev harness for the return snapshot + ARN evidence register (§28.1–§28.3, F-24).
// Drives snapshot → ARN capture → drift after a posting → undo filed against the demo
// database, and checks that the compliance calendar actually closes.
// Usage: npx tsx scripts/check-filings.ts [firmCode] [period]
// The rows it creates (voucher, snapshots, filings) are deleted at the end; audit
// events stay, because the trail is append-only by design.
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../src/db';
import {
  auditEvents,
  clientFirms,
  items,
  ledgers,
  postings as postingsTable,
  returnFilings,
  returnSnapshots,
  users,
  voucherLines,
  vouchers,
} from '../src/db/schema';
import { createVoucher, type InvoiceLineInput } from '../src/lib/server/voucherService';
import {
  FilingError,
  buildFilingView,
  createSnapshot,
  loadFilingRecords,
  loadFilingRows,
  loadSnapshotRows,
  recordFiling,
  reopenFiling,
} from '../src/lib/server/filingService';
import { buildReturnsBundle, loadReturnVouchers, periodTotals, returnsCsv } from '../src/lib/server/returnsService';
import { dueDate } from '../src/lib/domain/gstFiling';
import { todayLocal } from '../src/lib/domain/date';
import { verifyAuditChain } from '../src/lib/server/audit';

const NOTE = 'FILING-TEST';
const ARN_1 = '11102600004224A';
const ARN_3B = '20102600004225B';

let failures = 0;
let checks = 0;

function check(label: string, ok: boolean, extra = ''): void {
  checks += 1;
  if (ok) console.log(`  PASS  ${label}${extra ? ` — ${extra}` : ''}`);
  else {
    failures += 1;
    console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

const money = (value: number) => value.toFixed(2);

async function expectError(label: string, fn: () => Promise<unknown>, pattern: RegExp): Promise<void> {
  try {
    await fn();
    check(label, false, 'no error was thrown');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    check(label, error instanceof FilingError && pattern.test(message), message);
  }
}

async function main() {
  const codeArg = process.argv[2] ?? 'sharma-electronics-pvt-ltd';
  const [firm] = await db.select().from(clientFirms).where(eq(clientFirms.code, codeArg));
  if (!firm) {
    console.error(`Unknown firm code ${codeArg}`);
    process.exit(1);
  }
  // The month with the most outward documents is not necessarily the month with
  // outward *money*: a period whose credit notes exactly match its invoices nets to
  // zero in the summary the snapshot freezes. Sort the candidates by the figures
  // themselves so a snapshot always has a taxable value to prove the maths.
  const returnsFirm = {
    id: firm.id,
    name: firm.name,
    code: firm.code,
    gstin: firm.gstin,
    stateCode: firm.stateCode,
    isUtgst: firm.isUtgst === 1,
  };
  const candidatePeriods =
    process.argv[3] !== undefined
      ? [process.argv[3]]
      : (
          await db
            .select({ month: sql<string>`substr(${vouchers.date}, 1, 7)` })
            .from(vouchers)
            .where(and(eq(vouchers.clientFirmId, firm.id), inArray(vouchers.type, ['sales', 'credit_note'])))
            .groupBy(sql`substr(${vouchers.date}, 1, 7)`)
        ).map((row) => row.month);
  const bookVouchers = await loadReturnVouchers(firm.id);
  const period = candidatePeriods
    .map((month) => ({ month, figures: periodTotals(returnsFirm, bookVouchers, month) }))
    .sort(
      (left, right) =>
        right.figures.taxable - left.figures.taxable ||
        right.figures.documents - left.figures.documents ||
        right.month.localeCompare(left.month),
    )[0]?.month;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period ?? '')) {
    console.error(`No outward vouchers found for ${firm.name} — pass a period explicitly.`);
    process.exit(1);
  }
  // Filing dates come from the period's statutory due dates so the calendar probes
  // behave; today caps them because the register refuses a future ARN date.
  const today = todayLocal();
  const cap = (iso: string) => (iso > today ? today : iso);
  const filedOn1 = cap(dueDate(period, 11));
  const filedOn3b = cap(dueDate(period, 20));
  const probeDay = cap(dueDate(period, 25));
  const [party] = await db
    .select({ id: ledgers.id, name: ledgers.name })
    .from(ledgers)
    .where(and(eq(ledgers.clientFirmId, firm.id), eq(ledgers.group, 'debtor')))
    .orderBy(asc(ledgers.name));
  const itemRows = await db
    .select({ id: items.id, name: items.name })
    .from(items)
    .where(eq(items.clientFirmId, firm.id))
    .orderBy(asc(items.name))
    .limit(1);
  const [actorRow] = await db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(and(eq(users.caFirmId, firm.caFirmId), ne(users.role, 'firm_viewer')))
    .limit(1);
  if (!party || !actorRow) {
    console.error('This firm needs a debtor ledger and a write-capable user to run the register check.');
    process.exit(1);
  }
  const actor = { userId: actorRow.id, name: actorRow.name, role: actorRow.role };

  // Re-runnable: drop what an earlier (possibly crashed) run left behind.
  const staleSnapshots = await db
    .select({ id: returnSnapshots.id })
    .from(returnSnapshots)
    .where(and(eq(returnSnapshots.clientFirmId, firm.id), eq(returnSnapshots.note, NOTE)));
  if (staleSnapshots.length) {
    const ids = staleSnapshots.map((row) => row.id);
    await db.delete(returnFilings).where(inArray(returnFilings.snapshotId, ids));
    await db.delete(returnFilings).where(and(eq(returnFilings.clientFirmId, firm.id), inArray(returnFilings.arn, [ARN_1, ARN_3B])));
    await db.delete(returnSnapshots).where(inArray(returnSnapshots.id, ids));
    console.log(`  cleanup  dropped ${ids.length} leftover snapshot rows`);
  }
  const staleVouchers = await db
    .select({ id: vouchers.id })
    .from(vouchers)
    .where(and(eq(vouchers.clientFirmId, firm.id), eq(vouchers.refNumber, 'FILING-TEST-DOC')));
  for (const stale of staleVouchers) {
    await db.delete(voucherLines).where(eq(voucherLines.voucherId, stale.id));
    await db.delete(postingsTable).where(eq(postingsTable.voucherId, stale.id));
    await db.delete(vouchers).where(eq(vouchers.id, stale.id));
    console.log(`  cleanup  dropped leftover voucher #${stale.id}`);
  }

  console.log(`\nFiling register check on ${firm.name} (${firm.code}) · period ${period} · as ${actor.name}/${actor.role}`);

  // ---- an ARN needs evidence in front of it -------------------------------
  await expectError(
    'recording an ARN before any snapshot is refused',
    () => recordFiling({ firm: returnsFirm, period, form: 'gstr1', arn: ARN_1, filedOn: filedOn1 }, actor),
    /No snapshot exists/,
  );

  // ---- snapshot -----------------------------------------------------------
  const first = await createSnapshot(returnsFirm, period, actor, NOTE);
  check('snapshot stored the period figures', first.figures.taxable > 0, `taxable ${money(first.figures.taxable)} · payable ${money(first.figures.payable)}`);
  check('book hash is a sha256 hex string', /^[0-9a-f]{64}$/.test(first.bookHash), first.bookHash.slice(0, 16));
  check('first snapshot has nothing to compare against', first.sequence === 1 && first.delta.length === 0);

  const [stored] = await db.select().from(returnSnapshots).where(eq(returnSnapshots.id, first.id));
  const payload = JSON.parse(stored.payload) as Record<string, unknown>;
  check(
    'retained payload is the whole bundle (§28.3 filed JSON)',
    payload.kind === 'nexora-returns' && payload.snapshotHash === first.bookHash && Boolean(payload.gstr1) && Boolean(payload.gstr3b),
    `${stored.payload.length} bytes kept`,
  );
  check('payload dropped nothing the screen shows', JSON.stringify((payload as { figures: unknown }).figures) === JSON.stringify(first.figures));

  const again = await createSnapshot(returnsFirm, period, actor, NOTE);
  check(
    'unchanged books re-hash to the same value',
    again.bookHash === first.bookHash && again.sequence === 2 && again.delta.length === 0,
    `snapshot #${again.sequence}`,
  );

  // ---- ARN guards ---------------------------------------------------------
  await expectError(
    'a 14-character ARN is refused',
    () => recordFiling({ firm: returnsFirm, period, form: 'gstr1', arn: '11102600004224', filedOn: filedOn1 }, actor),
    /is 14 characters/,
  );
  await expectError(
    'an ARN with impossible characters is refused',
    () => recordFiling({ firm: returnsFirm, period, form: 'gstr1', arn: '11102600004224*', filedOn: filedOn1 }, actor),
    /characters the portal never prints/,
  );
  await expectError(
    'a future filing date is refused',
    () => recordFiling({ firm: returnsFirm, period, form: 'gstr1', arn: ARN_1, filedOn: '2099-01-01' }, actor),
    /cannot be filed in the future/,
  );
  await expectError(
    'an unknown return form is refused',
    () => recordFiling({ firm: returnsFirm, period, form: 'gstr7', arn: ARN_1, filedOn: filedOn1 }, actor),
    /Record one of/,
  );
  await expectError(
    'a malformed period is refused',
    () => recordFiling({ firm: returnsFirm, period: 'June 2026', form: 'gstr1', arn: ARN_1, filedOn: filedOn1 }, actor),
    /Pick a tax period/,
  );

  // ---- GSTR-1 ARN ---------------------------------------------------------
  const filed1 = await recordFiling(
    { firm: returnsFirm, period, form: 'gstr1', arn: ` ${ARN_1.slice(0, 6)}-${ARN_1.slice(6)} `, filedOn: filedOn1, remarks: 'portal took two tries' },
    actor,
  );
  check('separators are stripped before storing', filed1.arn === ARN_1);
  check('the ARN links to a snapshot and its hash', filed1.snapshotId === again.id && filed1.bookHash === again.bookHash);
  check('no drift was reported while the books matched', filed1.variance === 0 && filed1.varianceNote === null);

  let records = await loadFilingRecords(firm.id);
  let bundle = buildReturnsBundle(returnsFirm, await loadReturnVouchers(firm.id), period, records, probeDay);
  const gstr1Row = bundle.calendar.find((row) => row.period === period);
  check('the compliance calendar now reads GSTR-1 filed', gstr1Row?.gstr1 === 'filed', `status ${gstr1Row?.gstr1}`);
  check('GSTR-3B stays open until its own ARN', gstr1Row?.gstr3b !== 'filed', `status ${gstr1Row?.gstr3b}`);

  const filed3b = await recordFiling(
    { firm: returnsFirm, period, form: 'gstr3b', arn: ARN_3B, filedOn: filedOn3b },
    actor,
  );
  check('3B defaults its liability from the snapshot', Math.abs(filed3b.variance) < 0.005);
  records = await loadFilingRecords(firm.id);
  const view = buildFilingView(
    returnsFirm,
    await loadReturnVouchers(firm.id),
    period,
    await loadSnapshotRows(firm.id),
    await loadFilingRows(firm.id),
  );
  check('both returns filed closes the period', view.periodClosed && view.filedForms.length === 2);
  check('the period is not marked as drift while the books are untouched', !view.drift && view.latest?.delta.length === 0);

  bundle = buildReturnsBundle(returnsFirm, await loadReturnVouchers(firm.id), period, records, probeDay);
  const bothRow = bundle.calendar.find((row) => row.period === period);
  check('calendar shows both filed', bothRow?.gstr1 === 'filed' && bothRow?.gstr3b === 'filed');
  check('GSTR-9 counts the months filed', bundle.annual.monthsFiledGstr1 >= 1 && bundle.annual.monthsFiledGstr3b >= 1, `${bundle.annual.monthsFiledGstr1}/${bundle.annual.monthsFiledGstr3b} months`);

  const csv = returnsCsv(bundle, 'all', view);
  check('CSV export carries the ARN register', csv.includes('ARN register') && csv.includes(ARN_1) && csv.includes(ARN_3B));
  check('CSV export carries the snapshot hash', csv.includes(view.latest?.bookHash.slice(0, 24) ?? '###'));

  // ---- drift: a voucher posted after the ARN ------------------------------
  const invoiceLines: InvoiceLineInput[] = itemRows[0]
    ? [{ itemId: itemRows[0].id, quantity: 3, rate: 2500 }]
    : [{ ledgerId: party.id, ledgerName: party.name, taxable: 7500, gstRate: 18 }];
  const late = await createVoucher(
    {
      clientFirmId: firm.id,
      type: 'sales',
      date: `${period}-15`,
      refNumber: 'FILING-TEST-DOC',
      narration: `posted after the ${period} return was filed`,
      partyLedgerId: party.id,
      invoiceLines,
    },
    actor,
  );
  const drifted = buildFilingView(
    returnsFirm,
    await loadReturnVouchers(firm.id),
    period,
    await loadSnapshotRows(firm.id),
    await loadFilingRows(firm.id),
  );
  const taxableMove = drifted.latest?.delta.find((row) => row.key === 'taxable');
  check('the register notices the books moved', drifted.drift === true && drifted.latest?.variance !== 0, `₹${money(drifted.latest?.variance ?? 0)}`);
  check(
    'the delta names the figure and both sides',
    Boolean(taxableMove) && taxableMove!.after > taxableMove!.before,
    taxableMove ? `${taxableMove.label} ${money(taxableMove.before)} → ${money(taxableMove.after)}` : '',
  );
  check('the filed ARN still points at the old snapshot', drifted.latest?.filings.every((row) => row.snapshotId !== null) === true);

  const refile = await recordFiling(
    { firm: returnsFirm, period, form: 'gstr1', arn: ARN_1, filedOn: filedOn1 },
    actor,
  );
  check('re-recording over a drifted snapshot warns instead of blocking', refile.refiled === true && refile.variance > 0, refile.varianceNote?.slice(0, 80));
  check('the warning names the movement', Boolean(refile.varianceNote?.includes('Books moved after snapshot')));
  check(
    'the warning numbers the snapshot as the register lists it',
    refile.varianceNote?.includes('snapshot #2') === true,
    refile.varianceNote?.match(/snapshot #\d+/)?.[0] ?? '',
  );

  const third = await createSnapshot(returnsFirm, period, actor, NOTE);
  check('a fresh snapshot reports the movement it is correcting', third.sequence === 3 && third.delta.length > 0, third.delta.map((row) => row.key).join(', '));
  const settled = buildFilingView(
    returnsFirm,
    await loadReturnVouchers(firm.id),
    period,
    await loadSnapshotRows(firm.id),
    await loadFilingRows(firm.id),
  );
  check('drift clears once the current figures are frozen', settled.drift === false && settled.latest?.sequence === 3);

  // ---- undo filed (P-144) -------------------------------------------------
  const [gstr3bRow] = await db
    .select({ id: returnFilings.id })
    .from(returnFilings)
    .where(and(eq(returnFilings.clientFirmId, firm.id), eq(returnFilings.period, period), eq(returnFilings.form, 'gstr3b')));
  await expectError(
    'undo without a reason is refused',
    () => reopenFiling(gstr3bRow.id, firm.id, '   ', actor),
    /undo reason is required/i,
  );
  await expectError(
    'undo with a one-word reason is refused',
    () => reopenFiling(gstr3bRow.id, firm.id, 'oops', actor),
    /longer undo reason/i,
  );
  const undone = await reopenFiling(gstr3bRow.id, firm.id, 'ARN belonged to the July filing', actor);
  check('undo returns the row it closed', undone.id === gstr3bRow.id);
  records = await loadFilingRecords(firm.id);
  const reopenedView = buildFilingView(
    returnsFirm,
    await loadReturnVouchers(firm.id),
    period,
    await loadSnapshotRows(firm.id),
    await loadFilingRows(firm.id),
  );
  check('a reopened row no longer counts as filed', reopenedView.filedForms.includes('gstr3b') === false && reopenedView.periodClosed === false);
  check('the ARN is kept on the row as evidence', reopenedView.filings.find((row) => row.form === 'gstr3b')?.arn === ARN_3B);
  check(
    'the register still exposes both events',
    reopenedView.filings.some((row) => row.status === 'reopened' && (row.reopenReason ?? '').includes('July')) &&
      reopenedView.filings.some((row) => row.status === 'filed'),
  );
  const afterReopen = buildReturnsBundle(returnsFirm, await loadReturnVouchers(firm.id), period, records, probeDay).calendar.find(
    (row) => row.period === period,
  );
  check('the calendar reopens for the undone return', afterReopen?.gstr1 === 'filed' && afterReopen?.gstr3b !== 'filed', `1=${afterReopen?.gstr1} 3B=${afterReopen?.gstr3b}`);
  await expectError(
    'undoing twice is refused',
    () => reopenFiling(gstr3bRow.id, firm.id, 'trying to undo it again', actor),
    /already reopened/,
  );
  await expectError(
    'undoing another firm’s row is refused',
    () => reopenFiling(gstr3bRow.id, firm.id === 4 ? 5 : 4, 'cross-tenant attempt', actor),
    /no longer exists/,
  );

  // ---- audit --------------------------------------------------------------
  const events = await db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.clientFirmId, firm.id), inArray(auditEvents.action, ['return.snapshot', 'return.mark_filed', 'return.undo_filed'])))
    .orderBy(asc(auditEvents.id));
  check('snapshot events are audited with the hash', events.filter((row) => row.action === 'return.snapshot').length >= 3);
  check(
    'mark-filed events carry the ARN, the snapshot and the variance',
    events
      .filter((row) => row.action === 'return.mark_filed')
      .every((row) => (row.detail ?? '').includes('"arn"') && (row.detail ?? '').includes('"bookHash"') && (row.detail ?? '').includes('"variance"')),
  );
  check(
    'the undo event records the reason',
    events.some((row) => row.action === 'return.undo_filed' && (row.detail ?? '').includes('July filing')),
    `${events.filter((row) => row.action === 'return.undo_filed').length} undo event(s)`,
  );
  const chain = verifyAuditChain();
  check('audit hash chain still verifies', chain.ok, chain.brokenAtId ? `broken at #${chain.brokenAtId}` : '');

  // ---- cleanup (audit rows stay) -----------------------------------------
  const firmSnapshots = await db
    .select({ id: returnSnapshots.id })
    .from(returnSnapshots)
    .where(and(eq(returnSnapshots.clientFirmId, firm.id), eq(returnSnapshots.note, NOTE)));
  await db.delete(returnFilings).where(and(eq(returnFilings.clientFirmId, firm.id), inArray(returnFilings.arn, [ARN_1, ARN_3B])));
  await db.delete(returnFilings).where(inArray(returnFilings.snapshotId, firmSnapshots.map((row) => row.id)));
  await db.delete(returnSnapshots).where(inArray(returnSnapshots.id, firmSnapshots.map((row) => row.id)));
  await db.delete(voucherLines).where(eq(voucherLines.voucherId, late.id));
  await db.delete(postingsTable).where(eq(postingsTable.voucherId, late.id));
  await db.delete(vouchers).where(eq(vouchers.id, late.id));
  console.log(
    `  cleanup  removed ${firmSnapshots.length} snapshots, the ${period} filings and voucher ${late.number}; audit rows kept`,
  );

  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
