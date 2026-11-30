// M5 restore drill: take a consistent online copy of the live database, gzip it,
// restore it into a separate directory, and prove the restored file is usable.
//
//   node scripts/restore-drill.mjs            # drills data/nexora.db
//   NEXORA_DB_PATH=/srv/nexora/nexora.db node scripts/restore-drill.mjs
//
// Exit codes: 0 = all checks passed, 1 = a check failed, 2 = the drill could not run.
// The JSON report is written to backups/drill-<stamp>/report.json and echoed to stdout.
import Database from 'better-sqlite3';
import { gzipSync, gunzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const TABLES = [
  'ca_firms', 'client_firms', 'users', 'sessions', 'account_groups', 'ledgers', 'units',
  'items', 'voucher_series', 'vouchers', 'voucher_lines', 'postings', 'return_snapshots',
  'return_filings', 'audit_events', 'company_pins', 'gst_rates',
];

const source = process.env.NEXORA_DB_PATH ?? path.join('data', 'nexora.db');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dir = path.join('backups', `drill-${stamp}`);

function countsOf(handle) {
  const counts = {};
  for (const table of TABLES) {
    counts[table] = handle.prepare(`select count(*) c from "${table}"`).get().c;
  }
  return counts;
}

mkdirSync(dir, { recursive: true });

let src;
try {
  src = new Database(source, { readonly: true });
} catch (error) {
  console.error(`Cannot open ${source}: ${error.message}`);
  process.exit(2);
}

const copyPath = path.join(dir, 'nexora.db');
src.exec(`VACUUM INTO '${copyPath.replace(/\\/g, '/')}'`);
const sourceCounts = countsOf(src);
const sourceIntegrity = src.pragma('integrity_check')[0].integrity_check;
src.close();

const raw = readFileSync(copyPath);
const gzPath = `${copyPath}.gz`;
writeFileSync(gzPath, gzipSync(raw, { level: 9 }));

const restoredPath = path.join(dir, 'restored.db');
writeFileSync(restoredPath, gunzipSync(readFileSync(gzPath)));

const restored = new Database(restoredPath, { readonly: true });
const restoredCounts = countsOf(restored);
const restoredIntegrity = restored.pragma('integrity_check')[0].integrity_check;
const foreignKeyViolations = restored.pragma('foreign_key_check').length;
const postings = restored
  .prepare('select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from postings')
  .get();
restored.close();

const mismatches = TABLES.filter((t) => restoredCounts[t] !== sourceCounts[t]);
const report = {
  ranAt: new Date().toISOString(),
  source,
  sourceIntegrity,
  restoredIntegrity,
  foreignKeyViolations,
  copyBytes: raw.length,
  gzipBytes: statSync(gzPath).size,
  restoredBytes: statSync(restoredPath).size,
  rowMismatches: mismatches,
  sourceCounts,
  restoredCounts,
  postingsDr: postings.d,
  postingsCr: postings.c,
  postingsBalanced: Math.abs(postings.d - postings.c) < 0.005,
};
writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

const passed =
  sourceIntegrity === 'ok' &&
  restoredIntegrity === 'ok' &&
  foreignKeyViolations === 0 &&
  mismatches.length === 0 &&
  report.postingsBalanced;
process.exit(passed ? 0 : 1);