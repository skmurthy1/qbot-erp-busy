// Dev harness for the migration importers (§11.2, §11.3, F-11).
//
// It reads the sample legacy exports exactly the way /ca/import does — preview first, then
// commit — and checks what the engine produced: the journal totals, the per-FY series numbers,
// the variance report, the audit trail, and how the migrated books reach the GST returns
// screen. Then it deletes the imported firms again (the audit rows stay: the trail is
// append-only, and removing rows from it breaks the hash chain).
//
// Usage: npx tsx scripts/check-imports.ts [--keep]
//   --keep  leave the imported firms in the database so they can be opened in the browser.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db';
import {
  accountGroups,
  auditEvents,
  clientFirms,
  items as itemsTable,
  ledgers,
  postings,
  sessions,
  units as unitsTable,
  users,
  voucherLines,
  voucherSeries,
  vouchers,
} from '../src/db/schema';
import { commitMigration, previewMigration, type CommitResult, type PreviewResult } from '../src/lib/server/importService';
import { loadReturnVouchers } from '../src/lib/server/returnsService';
import { verifyAuditChain } from '../src/lib/server/audit';
import type { VoucherType } from '../src/lib/domain/types';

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

function money(value: number): string {
  return value.toFixed(2);
}

interface Sample {
  file: string;
  source: 'busy' | 'tally';
  firmName: string;
  stateCode: string;
  /** Voucher types the preview must show, and the count the commit must post. */
  expectPosted: number;
  expectNotImported: VoucherType[];
  /** One document the file cannot deliver, named so the failed list can be matched. */
  expectFailed?: string;
  /** Does the file contain a row the reader has to refuse or re-shape? */
  expectRefusals: boolean;
  /** Does the file name ledgers the standard chart already creates (Cash, Capital A/c)? */
  expectAdopted: boolean;
}

const SAMPLES: Sample[] = [
  {
    file: 'sharma-traders-busy.dat',
    source: 'busy',
    firmName: 'Sharma Traders',
    stateCode: '27',
    expectPosted: 9,
    expectNotImported: ['delivery_challan', 'quotation'],
    expectFailed: 'Ceiling Fan',
    expectRefusals: true,
    expectAdopted: true,
  },
  {
    file: 'patna-kirana-tally.xml',
    source: 'tally',
    firmName: 'Patna Kirana Bazar',
    stateCode: '10',
    expectPosted: 8,
    expectNotImported: ['quotation'],
    expectRefusals: true,
    expectAdopted: false,
  },
  {
    file: 'mumbai-household-tally-import.xml',
    source: 'tally',
    firmName: 'Mumbai Household Store',
    stateCode: '27',
    expectPosted: 4,
    expectNotImported: [],
    expectRefusals: false,
    expectAdopted: false,
  },
];

const GST_TYPES: VoucherType[] = ['sales', 'purchase', 'credit_note', 'debit_note'];

async function removeFirm(firmId: number): Promise<void> {
  const voucherIds = (await db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.clientFirmId, firmId))).map((row) => row.id);
  if (voucherIds.length) {
    await db.delete(voucherLines).where(inArray(voucherLines.voucherId, voucherIds));
    await db.delete(postings).where(inArray(postings.voucherId, voucherIds));
  }
  await db.delete(vouchers).where(eq(vouchers.clientFirmId, firmId));
  await db.delete(postings).where(eq(postings.clientFirmId, firmId));
  await db.delete(itemsTable).where(eq(itemsTable.clientFirmId, firmId));
  await db.delete(ledgers).where(eq(ledgers.clientFirmId, firmId));
  await db.delete(unitsTable).where(eq(unitsTable.clientFirmId, firmId));
  await db.delete(accountGroups).where(eq(accountGroups.clientFirmId, firmId));
  await db.delete(voucherSeries).where(eq(voucherSeries.clientFirmId, firmId));
  await db.update(users).set({ defaultClientFirmId: null }).where(eq(users.defaultClientFirmId, firmId));
  await db.update(sessions).set({ activeClientFirmId: null }).where(eq(sessions.activeClientFirmId, firmId));
  await db.delete(clientFirms).where(eq(clientFirms.id, firmId));
}

function checkPreview(sample: Sample, preview: PreviewResult): void {
  const { summary, draft } = preview;
  check(`${sample.file}: format detected`, draft.source === sample.source, draft.source);
  check(`${sample.file}: company read`, draft.company.name === sample.firmName, `${draft.company.name} · GSTIN ${draft.company.gstin ?? 'none'}`);
  check(`${sample.file}: state code`, preview.stateCode === sample.stateCode, `${preview.stateCode} UT=${preview.isUtgst}`);
  const importable = draft.vouchers.filter((voucher) => ['sales', 'purchase', 'credit_note', 'debit_note', 'receipt', 'payment', 'contra', 'journal'].includes(voucher.type));
  check(`${sample.file}: importable documents counted`, summary.counts.vouchers >= importable.length, `${summary.counts.vouchers} read`);
  check(`${sample.file}: masters read`, summary.counts.ledgers > 3 && summary.counts.items > 0, `${summary.counts.ledgers} ledgers / ${summary.counts.items} items / ${summary.counts.units} units`);
  const types = new Map(summary.byType.map((row) => [row.type, row]));
  check(`${sample.file}: sales present`, (types.get('sales')?.count ?? 0) > 0, `sales taxable ${money(types.get('sales')?.taxable ?? 0)}`);
  for (const type of sample.expectNotImported) {
    const row = preview.notImported.find((entry) => entry.type === type);
    check(`${sample.file}: ${type} listed as not imported`, Boolean(row), row?.reason ?? 'missing');
  }
  const messages = draft.issues.map((issue) => issue.message).join(' | ');
  if (sample.expectRefusals) {
    check(`${sample.file}: refusals are explained`, summary.errors + summary.warnings > 0, `${summary.errors} errors / ${summary.warnings} warnings`);
    check(`${sample.file}: nothing is dropped quietly`, messages.length > 0);
  } else {
    check(`${sample.file}: a clean file invents no complaints`, summary.errors + summary.warnings === 0, messages || 'no issues');
  }
  console.log(`         tax the file printed ${money(summary.sourceTax)} vs Nexora projection ${money(summary.projectedTax)} (Δ ${money(summary.taxDelta)})`);
}

async function checkCommit(sample: Sample, preview: PreviewResult, result: CommitResult): Promise<void> {
  const importable = preview.draft.vouchers.filter((voucher) =>
    ['sales', 'purchase', 'credit_note', 'debit_note', 'receipt', 'payment', 'contra', 'journal'].includes(voucher.type),
  ).length;
  const parked = result.notImported.reduce((sum, row) => sum + row.count, 0);
  check(
    `${sample.file}: every importable document is posted, refused or parked`,
    result.counts.vouchers + result.failed.length + parked >= importable,
    `${result.counts.vouchers} posted + ${result.failed.length} failed + ${parked} non-posting of ${importable}`,
  );
  const firmId = result.firmId;
  check(`${sample.file}: firm created`, result.firmName === sample.firmName, `${result.firmCode} · ${result.firmName}`);
  check(`${sample.file}: expected documents posted`, result.counts.vouchers === sample.expectPosted, `${result.counts.vouchers} of ${sample.expectPosted}`);
  if (sample.expectFailed) {
    const hit = result.failed.find((row) => row.message.includes(sample.expectFailed!));
    check(`${sample.file}: the unusable document failed with a reason`, Boolean(hit), hit?.message ?? 'no failure recorded');
  } else {
    check(`${sample.file}: no document failed`, result.failed.length === 0, result.failed.map((row) => row.message).join('; '));
  }
  for (const row of result.failed) console.log(`         refused ${row.where} (${row.type}): ${row.message}`);
  if (sample.expectAdopted) {
    check(
      `${sample.file}: openings land on the standard ledgers the firm already had`,
      result.adopted.length > 0,
      result.adopted.map((row) => `${row.name} (${row.detail})`).join(', ') || 'nothing adopted',
    );
  }

  const rows = await db
    .select({
      id: vouchers.id,
      number: vouchers.number,
      status: vouchers.status,
      fyLabel: vouchers.fyLabel,
      debit: postings.debit,
      credit: postings.credit,
    })
    .from(vouchers)
    .innerJoin(postings, eq(postings.voucherId, vouchers.id))
    .where(eq(vouchers.clientFirmId, firmId));

  const perVoucher = new Map<number, { number: string; debit: number; credit: number }>();
  for (const row of rows) {
    const acc = perVoucher.get(row.id) ?? { number: row.number, debit: 0, credit: 0 };
    acc.debit += row.debit;
    acc.credit += row.credit;
    perVoucher.set(row.id, acc);
  }
  const unbalanced = [...perVoucher.values()].filter((entry) => Math.abs(entry.debit - entry.credit) > 0.01);
  check(`${sample.file}: every voucher's journals balance`, unbalanced.length === 0, `${perVoucher.size} vouchers`);

  const firmDebit = [...perVoucher.values()].reduce((sum, entry) => sum + entry.debit, 0);
  const firmCredit = [...perVoucher.values()].reduce((sum, entry) => sum + entry.credit, 0);
  check(`${sample.file}: firm postings balance end to end`, Math.abs(firmDebit - firmCredit) < 0.02, `Dr ${money(firmDebit)} / Cr ${money(firmCredit)}`);

  const numbers = await db.select({ number: vouchers.number, type: vouchers.type }).from(vouchers).where(eq(vouchers.clientFirmId, firmId));
  const shaped = numbers.filter((row) => /^[A-Z]+\/2026-27\/\d{4}$/.test(row.number));
  check(`${sample.file}: numbers follow the per-FY series`, shaped.length === numbers.length, numbers.slice(0, 3).map((row) => row.number).join(', '));
  const duplicate = numbers.map((row) => row.number).filter((number, index, all) => all.indexOf(number) !== index);
  check(`${sample.file}: no two documents share a number`, duplicate.length === 0, duplicate.join(', '));

  check(`${sample.file}: variance report has one row per posting`, result.variances.length === result.counts.vouchers, `${result.variances.length} rows`);
  const numbered = result.variances.filter((row) => row.nexoraNumber && row.legacyNumber);
  check(`${sample.file}: every variance carries the legacy and the Nexora number`, numbered.length === result.variances.length);
  const worst = [...result.variances].sort((a, b) => Math.abs(b.taxDelta) - Math.abs(a.taxDelta))[0];
  console.log(`         file tax ${money(result.sourceTax)} vs posted ${money(result.projectedTax)} (Δ ${money(result.taxDelta)}); worst line Δ ${money(worst?.taxDelta ?? 0)} on ${worst?.legacyNumber ?? '—'}`);

  const ledgerRows = await db
    .select({ name: ledgers.name, group: ledgers.group, opening: ledgers.openingBalance, credit: ledgers.openingIsCredit })
    .from(ledgers)
    .where(eq(ledgers.clientFirmId, firmId));
  const openingDebit = ledgerRows.filter((row) => !row.credit).reduce((sum, row) => sum + row.opening, 0);
  const openingCredit = ledgerRows.filter((row) => row.credit).reduce((sum, row) => sum + row.opening, 0);
  check(`${sample.file}: opening balances carry the side the file meant`, Math.abs(openingDebit - openingCredit) < 0.02, `Dr ${money(openingDebit)} / Cr ${money(openingCredit)}`);

  const returnVouchers = await loadReturnVouchers(firmId);
  const gstDocs = result.variances.filter((row) => GST_TYPES.includes(row.type)).length;
  check(
    `${sample.file}: the returns screen sees the migrated tax invoices`,
    returnVouchers.length >= gstDocs,
    `${returnVouchers.length} documents loaded for ${gstDocs} invoices`,
  );

  const audit = await db
    .select({ action: auditEvents.action })
    .from(auditEvents)
    .where(eq(auditEvents.clientFirmId, firmId));
  const actions = new Set(audit.map((row) => row.action));
  check(`${sample.file}: audit trail records the import`, actions.has('import.commit') && actions.has('firm.create'), [...actions].join(', '));
}

async function main() {
  const keep = process.argv.includes('--keep');
  const [anchor] = await db.select().from(clientFirms).where(eq(clientFirms.code, 'sharma-electronics-pvt-ltd'));
  if (!anchor) {
    console.error('Run `npm run db:seed` first — the harness imports into the demo CA firm.');
    process.exit(1);
  }
  const [actorRow] = await db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(and(eq(users.caFirmId, anchor.caFirmId), eq(users.role, 'ca_admin')))
    .limit(1);
  if (!actorRow) {
    console.error('No ca_admin user on the demo CA firm.');
    process.exit(1);
  }
  const actor = { userId: actorRow.id, name: actorRow.name, role: actorRow.role };

  // Re-runnable: an earlier --keep run would otherwise create sharma-traders-2. Match the exact
  // firm name only — a prefix would happily delete the seeded "Sharma Electronics Pvt Ltd" that
  // this harness imports beside, and the demo books are not ours to drop.
  const stale = await db.select({ id: clientFirms.id, code: clientFirms.code, name: clientFirms.name }).from(clientFirms);
  for (const firm of stale) {
    if (firm.id === anchor.id || firm.code === anchor.code) continue;
    if (SAMPLES.some((sample) => firm.name === sample.firmName)) {
      await removeFirm(firm.id);
      console.log(`  cleanup  dropped ${firm.code} from an earlier run`);
    }
  }

  console.log(`\nImport check as ${actor.name}/${actor.role} into CA firm ${anchor.caFirmId}`);

  for (const sample of SAMPLES) {
    const path = resolve(process.cwd(), 'samples', sample.file);
    const content = readFileSync(path, 'utf8');
    console.log(`\n── ${sample.file} (${(content.length / 1024).toFixed(1)} KB)`);

    const preview = previewMigration(content);
    checkPreview(sample, preview);
    const result = await commitMigration({ actor, caFirmId: anchor.caFirmId, content });
    await checkCommit(sample, preview, result);

    if (keep) console.log(`  kept     /firm/${result.firmCode}`);
    else await removeFirm(result.firmId);
  }

  const chain = verifyAuditChain();
  check('audit hash chain still verifies', chain.ok, chain.brokenAtId ? `broken at #${chain.brokenAtId}` : '');

  const left = await db.select({ code: clientFirms.code, name: clientFirms.name }).from(clientFirms);
  const demo = ['sharma-electronics-pvt-ltd', 'patna-wholesale-traders', 'goa-beach-resorts'];
  check(
    'the seeded demo firms survived the run',
    demo.every((code) => left.some((row) => row.code === code)),
    left.map((row) => row.code).join(', '),
  );
  console.log(`\n${checks - failures}/${checks} checks passed · ${left.length} client firms in the database`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
