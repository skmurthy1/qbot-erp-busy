// Truncate-based reset — works while the dev server holds the SQLite file open
// (Windows locks deleted files; DELETE FROM does not).
import { sqlite } from './index';

const tables = [
  'postings',
  'voucher_lines',
  'vouchers',
  'voucher_series',
  // Added with the returns register (#21) and the F-10 favourites (#23): both point
  // at client_firms, so leaving them out made `db:reset` fail on the firm rows for
  // any database that had ever prepared a return.
  'return_filings',
  'return_snapshots',
  'company_pins',
  'audit_events',
  'items',
  'ledgers',
  'account_groups',
  'units',
  'sessions',
  'users',
  'client_firms',
  'ca_firms',
  'gst_rates',
];

for (const table of tables) {
  sqlite.prepare(`DELETE FROM ${table}`).run();
}
sqlite.exec('VACUUM');
console.log('Cleared all tables.');
