#!/usr/bin/env node
// Assert that a deployed SQLite file carries the columns and tables this release needs.
//
//   node deploy/check-schema.mjs /srv/nexora/data/nexora-books.db
//
// The Node host applies server/schema.sql and the additive ALTERs at boot, so a healthy
// release should already satisfy this. Running it as a deploy gate turns a silent,
// half-migrated database into a failed deploy. Read-only; safe while the app is running.
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

const REQUIRED = [
  ['users', ['email', 'email_verified_at']],
  ['password_resets', ['used_at']],
  ['email_verifications', ['token_digest', 'user_id', 'email', 'expires_at', 'used_at']],
  ['account_masters', ['user_id', 'client_id', 'id', 'name', 'ledger_group', 'updated_at']],
  // Live gateway checkout fails at order creation, not at boot, if this table is absent.
  ['billing_orders', ['order_id', 'user_id', 'amount', 'currency', 'status']],
];

const target = process.argv[2] ?? process.env.DB_PATH;
if (!target) {
  console.error('usage: node deploy/check-schema.mjs <db-path>');
  process.exit(2);
}

let db;
try {
  db = new DatabaseSync(resolve(target), { readOnly: true });
} catch (error) {
  console.error(`schema: cannot open ${resolve(target)}: ${error.message}`);
  process.exit(1);
}

const missing = [];
for (const [table, columns] of REQUIRED) {
  const exists = db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?')
    .get('table', table);
  if (!exists) {
    missing.push(`${table} (table)`);
    continue;
  }
  const present = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
  for (const column of columns) {
    if (!present.has(column)) missing.push(`${table}.${column}`);
  }
}
db.close();

if (missing.length > 0) {
  console.error(`schema: missing ${missing.join(', ')}`);
  process.exit(1);
}

console.log(`schema: ok (${REQUIRED.map(([table]) => table).join(', ')})`);
