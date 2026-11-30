// Dev harness for the voucher lifecycle (§17.4): drives create → alter → cancel
// through the real service against the demo database, checks the guards, the
// re-derived journals, the audit trail, and how a cancelled document shows up in
// the returns bundle. Usage: npx tsx scripts/check-lifecycle.ts [firmCode]
// The voucher it posts is deleted again at the end; the audit rows stay (the
// trail is append-only by design).
import { and, asc, eq, ne } from 'drizzle-orm';
import { db } from '../src/db';
import {
  auditEvents,
  clientFirms,
  items,
  ledgers,
  postings as postingsTable,
  users,
  voucherLines,
  vouchers,
} from '../src/db/schema';
import {
  VoucherError,
  cancelVoucher,
  createVoucher,
  reviseVoucher,
  type InvoiceLineInput,
} from '../src/lib/server/voucherService';
import { buildReturnsBundle, loadReturnVouchers } from '../src/lib/server/returnsService';
import { verifyAuditChain } from '../src/lib/server/audit';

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

async function expectError(label: string, fn: () => Promise<unknown>, pattern: RegExp): Promise<void> {
  try {
    await fn();
    check(label, false, 'no error was thrown');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    check(label, error instanceof VoucherError && pattern.test(message), message);
  }
}

async function main() {
  const codeArg = process.argv[2] ?? 'sharma-electronics-pvt-ltd';
  const [firm] = await db.select().from(clientFirms).where(eq(clientFirms.code, codeArg));
  if (!firm) {
    console.error(`Unknown firm code ${codeArg}`);
    process.exit(1);
  }
  const [party] = await db
    .select({ id: ledgers.id, name: ledgers.name })
    .from(ledgers)
    .where(and(eq(ledgers.clientFirmId, firm.id), eq(ledgers.group, 'debtor')))
    .orderBy(asc(ledgers.name));
  const itemRows = await db
    .select({ id: items.id, name: items.name, gstRate: items.gstRate })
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
    console.error('This firm needs at least one debtor ledger and one user to run the lifecycle check.');
    process.exit(1);
  }

  const actor = { userId: actorRow.id, name: actorRow.name, role: actorRow.role };

  // Re-runnable: drop the rows an earlier crashed run left behind (audit kept).
  const leftovers = await db
    .select({ id: vouchers.id, number: vouchers.number })
    .from(vouchers)
    .where(and(eq(vouchers.clientFirmId, firm.id), eq(vouchers.refNumber, 'LIFECYCLE-TEST')));
  for (const stale of leftovers) {
    await db.delete(voucherLines).where(eq(voucherLines.voucherId, stale.id));
    await db.delete(postingsTable).where(eq(postingsTable.voucherId, stale.id));
    await db.delete(vouchers).where(eq(vouchers.id, stale.id));
    console.log(`  cleanup  dropped leftover ${stale.number} from an earlier run`);
  }
  const invoiceLines: InvoiceLineInput[] = itemRows[0]
    ? [{ itemId: itemRows[0].id, quantity: 2, rate: 1500 }]
    : [{ ledgerId: party.id, ledgerName: party.name, taxable: 3000, gstRate: 18 }];

  console.log(`\nLifecycle check on ${firm.name} (${firm.code}) as ${actor.name}/${actor.role}`);

  // ---- create ------------------------------------------------------------
  const created = await createVoucher(
    {
      clientFirmId: firm.id,
      type: 'sales',
      date: '2026-06-15',
      refNumber: 'LIFECYCLE-TEST',
      narration: 'lifecycle harness',
      partyLedgerId: party.id,
      invoiceLines,
    },
    actor,
  );
  const voucherId = created.id;
  check('voucher posted', created.totals.total > 0, `${created.number} total ${money(created.totals.total)}`);

  let rows = await db.select().from(vouchers).where(eq(vouchers.id, voucherId));
  check('version starts at 1 and status is saved', rows[0].version === 1 && rows[0].status === 'saved');

  const journals = async () =>
    db
      .select({ debit: postingsTable.debit, credit: postingsTable.credit })
      .from(postingsTable)
      .where(eq(postingsTable.voucherId, voucherId));

  const beforePostings = await journals();
  const beforeDebit = beforePostings.reduce((sum, row) => sum + row.debit, 0);
  const beforeCredit = beforePostings.reduce((sum, row) => sum + row.credit, 0);
  check('created journals balance', Math.abs(beforeDebit - beforeCredit) < 0.005, `Dr ${money(beforeDebit)}`);

  // ---- guards ------------------------------------------------------------
  await expectError(
    'alter without a reason is refused',
    () =>
      reviseVoucher(
        voucherId,
        {
          clientFirmId: firm.id,
          type: 'sales',
          date: '2026-06-15',
          partyLedgerId: party.id,
          invoiceLines,
          reason: '   ',
        },
        actor,
      ),
    /reason is required/i,
  );
  await expectError(
    'alter across the financial year is refused',
    () =>
      reviseVoucher(
        voucherId,
        {
          clientFirmId: firm.id,
          type: 'sales',
          date: '2026-03-20',
          partyLedgerId: party.id,
          invoiceLines,
          reason: 'trying to move the FY',
        },
        actor,
      ),
    /cannot move a voucher from FY/i,
  );
  await expectError(
    'alter that changes the voucher type is refused',
    () =>
      reviseVoucher(
        voucherId,
        {
          clientFirmId: firm.id,
          type: 'purchase',
          date: '2026-06-15',
          partyLedgerId: party.id,
          invoiceLines,
          reason: 'trying to change the type',
        },
        actor,
      ),
    /type cannot be changed/i,
  );
  await expectError(
    'alter from another firm is refused',
    () =>
      reviseVoucher(
        voucherId,
        {
          clientFirmId: firm.id === 4 ? 5 : 4,
          type: 'sales',
          date: '2026-06-15',
          partyLedgerId: party.id,
          invoiceLines,
          reason: 'cross-tenant attempt',
        },
        actor,
      ),
    /not found in this firm/i,
  );

  rows = await db.select().from(vouchers).where(eq(vouchers.id, voucherId));
  const afterFailedAlters = await journals();
  check(
    'refused alters left the voucher untouched',
    rows[0].version === 1 && afterFailedAlters.length === beforePostings.length,
    `${afterFailedAlters.length} journals`,
  );

  // ---- alter -------------------------------------------------------------
  const revised = await reviseVoucher(
    voucherId,
    {
      clientFirmId: firm.id,
      type: 'sales',
      date: '2026-06-18',
      refNumber: 'LIFECYCLE-TEST-R2',
      narration: 'lifecycle harness — quantity corrected',
      partyLedgerId: party.id,
      invoiceLines: itemRows[0]
        ? [{ itemId: itemRows[0].id, quantity: 5, rate: 1500 }]
        : [{ ledgerId: party.id, ledgerName: party.name, taxable: 7500, gstRate: 18 }],
      reason: 'Customer returned 3 qty; corrected the invoice before billing cut-off',
    },
    actor,
  );
  check('alter kept the number and bumped the version', revised.number === created.number && revised.version === 2);
  check(
    'alter recomputed the tax',
    Math.abs(revised.totals.total - created.totals.total * 2.5) < 0.01,
    `${money(created.totals.total)} → ${money(revised.totals.total)}`,
  );

  rows = await db.select().from(vouchers).where(eq(vouchers.id, voucherId));
  check(
    'header stores the reason and the actor',
    rows[0].alterReason?.includes('returned 3 qty') === true && rows[0].alteredByUserId === actor.userId,
    rows[0].alteredAt ?? '',
  );
  check('date moved inside the same FY', rows[0].date === '2026-06-18' && rows[0].fyLabel === '2026-27');

  const lineCount = await db
    .select({ id: voucherLines.id })
    .from(voucherLines)
    .where(eq(voucherLines.voucherId, voucherId));
  check('lines were rebuilt, not appended', lineCount.length === 1, `${lineCount.length} line`);

  const alteredPostings = await journals();
  const alteredDebit = alteredPostings.reduce((sum, row) => sum + row.debit, 0);
  const alteredCredit = alteredPostings.reduce((sum, row) => sum + row.credit, 0);
  check(
    're-derived journals balance and match the new total',
    Math.abs(alteredDebit - alteredCredit) < 0.005 && Math.abs(alteredDebit - revised.totals.total) < 0.005,
    `Dr ${money(alteredDebit)} / Cr ${money(alteredCredit)}`,
  );

  const alterAudit = await db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.entityType, 'voucher'), eq(auditEvents.entityId, String(voucherId))))
    .orderBy(asc(auditEvents.id));
  const alterRow = alterAudit.find((event) => event.action === 'voucher.alter');
  check('audit trail recorded the alteration', Boolean(alterRow));
  check(
    'audit detail carries before/after and the reason',
    Boolean(alterRow) &&
      (alterRow!.detail ?? '').includes('returned 3 qty') &&
      (alterRow!.detail ?? '').includes('"before"') &&
      (alterRow!.detail ?? '').includes('"after"'),
  );

  // firm-wide balance after the re-post
  const firmSum = await db
    .select({
      debit: postingsTable.debit,
      credit: postingsTable.credit,
    })
    .from(postingsTable)
    .where(eq(postingsTable.clientFirmId, firm.id));
  const totalDebit = firmSum.reduce((sum, row) => sum + row.debit, 0);
  const totalCredit = firmSum.reduce((sum, row) => sum + row.credit, 0);
  check(
    'the firm still balances end to end',
    Math.abs(totalDebit - totalCredit) < 0.02,
    `Dr ${money(totalDebit)} / Cr ${money(totalCredit)}`,
  );

  // ---- cancel ------------------------------------------------------------
  await expectError(
    'cancel with a one-word reason is refused',
    () => cancelVoucher(voucherId, firm.id, 'oops', actor),
    /longer cancel reason/i,
  );
  const cancelled = await cancelVoucher(voucherId, firm.id, 'Issued to the wrong party; re-billed as a new note', actor);
  check('cancel returns the same number', cancelled.number === created.number);

  rows = await db.select().from(vouchers).where(eq(vouchers.id, voucherId));
  check('status is cancelled with the reason stored', rows[0].status === 'cancelled' && Boolean(rows[0].cancelReason));

  const afterCancel = await journals();
  check('journals are gone', afterCancel.length === 0, `${afterCancel.length} rows`);
  const keptLines = await db
    .select({ id: voucherLines.id })
    .from(voucherLines)
    .where(eq(voucherLines.voucherId, voucherId));
  check('line detail survives as evidence', keptLines.length === 1);

  await expectError(
    'a cancelled voucher cannot be altered',
    () =>
      reviseVoucher(
        voucherId,
        {
          clientFirmId: firm.id,
          type: 'sales',
          date: '2026-06-18',
          partyLedgerId: party.id,
          invoiceLines,
          reason: 'trying to alter a cancelled document',
        },
        actor,
      ),
    /cancelled voucher cannot be altered/i,
  );
  await expectError(
    'a cancelled voucher cannot be cancelled twice',
    () => cancelVoucher(voucherId, firm.id, 'cancelling it again', actor),
    /already cancelled/i,
  );

  const firmSumAfter = await db
    .select({ debit: postingsTable.debit, credit: postingsTable.credit })
    .from(postingsTable)
    .where(eq(postingsTable.clientFirmId, firm.id));
  const debitAfter = firmSumAfter.reduce((sum, row) => sum + row.debit, 0);
  const creditAfter = firmSumAfter.reduce((sum, row) => sum + row.credit, 0);
  check(
    'cancelling removed an equal amount from both sides',
    Math.abs(debitAfter - creditAfter) < 0.02 && Math.abs(debitAfter - (totalDebit - alteredDebit)) < 0.02,
    `Dr ${money(debitAfter)} / Cr ${money(creditAfter)}`,
  );

  // ---- returns projection ------------------------------------------------
  const returnVouchers = await loadReturnVouchers(firm.id);
  const projected = returnVouchers.find((voucher) => voucher.id === voucherId);
  check('the returns load marks the document cancelled', projected?.cancelled === true);

  const bundle = buildReturnsBundle(
    {
      id: firm.id,
      name: firm.name,
      code: firm.code,
      gstin: firm.gstin,
      stateCode: firm.stateCode,
      isUtgst: firm.isUtgst === 1,
    },
    returnVouchers,
    '2026-06',
    [],
    '2026-11-26',
  );
  const inInvoiceList = bundle.invoices.some((row) => row.number === created.number);
  check('cancelled document is out of the invoice workings', !inInvoiceList);
  const series = bundle.documents.find((row) => row.kind === 'sales');
  check(
    'Table 10 reports the cancelled count and keeps the range',
    Boolean(series) && (series?.cancelledCount ?? 0) >= 1 && (series?.toNumber ?? '') >= created.number,
    `count ${series?.count} cancelled ${series?.cancelledCount} range ${series?.fromNumber} → ${series?.toNumber}`,
  );
  check(
    'bundle totals carry the cancelled document',
    bundle.totals.cancelledDocuments >= 1,
    `${bundle.totals.cancelledDocuments} cancelled in June`,
  );

  const chain = verifyAuditChain();
  check('audit hash chain still verifies', chain.ok, chain.brokenAtId ? `broken at #${chain.brokenAtId}` : '');

  // ---- cleanup (audit rows stay: the trail is append-only) ---------------
  await db.delete(voucherLines).where(eq(voucherLines.voucherId, voucherId));
  await db.delete(postingsTable).where(eq(postingsTable.voucherId, voucherId));
  await db.delete(vouchers).where(eq(vouchers.id, voucherId));
  console.log(`  cleanup  removed test voucher ${created.number} (#${voucherId}); audit rows kept`);

  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
