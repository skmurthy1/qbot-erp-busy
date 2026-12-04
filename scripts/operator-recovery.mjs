#!/usr/bin/env node
// Owner break-glass for the permission mechanism (phase 2). It never deletes books:
// it reports the stored state, and with --release it turns enforcement OFF for one
// named account + company and revokes that company's operator sessions, so the owner
// can sign in on the company password and repair the roster.
//
//   node scripts/operator-recovery.mjs --db data/nexora-books.db --list
//   node scripts/operator-recovery.mjs --db data/nexora-books.db --release owner c1
//
// Both values are required; there is no "all accounts" switch on purpose.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function usage(code) {
  console.error('usage: operator-recovery.mjs [--db <path>] --list');
  console.error('       operator-recovery.mjs [--db <path>] --release <account> <clientId>');
  process.exit(code);
}

const args = process.argv.slice(2);
let dbPath = process.env.NEXORA_DB_PATH || resolve(process.cwd(), 'data', 'nexora-books.db');
const rest = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--db') {
    if (!args[i + 1]) usage(2);
    dbPath = resolve(args[i + 1]);
    i += 1;
  } else {
    rest.push(args[i]);
  }
}

if (!existsSync(dbPath)) {
  console.error(`database not found: ${dbPath}`);
  process.exit(2);
}

const db = new DatabaseSync(dbPath);
const now = new Date().toISOString();

if (rest[0] === '--list') {
  const accounts = db.prepare('SELECT id, username FROM users ORDER BY username').all();
  for (const account of accounts) {
    const suites = db.prepare(`
      SELECT s.client_id, s.enforce_operators, s.idle_minutes,
        (SELECT COUNT(*) FROM operator_credentials c
          WHERE c.user_id = s.user_id AND c.client_id = s.client_id AND c.active = 1) AS operators
      FROM client_security s WHERE s.user_id = ? ORDER BY s.client_id
    `).all(account.id);
    if (suites.length === 0) {
      console.log(`${account.username}  (no stored company security rows)`);
      continue;
    }
    for (const row of suites) {
      console.log(`${account.username}  ${row.client_id}  enforce=${row.enforce_operators ? 'on' : 'off'}`
        + `  idle=${row.idle_minutes}m  active_operators=${row.operators}`);
    }
  }
  db.close();
  process.exit(0);
}

if (rest[0] !== '--release' || !rest[1] || !rest[2]) usage(2);
const [, accountName, clientId] = rest;
const user = db.prepare('SELECT id, username FROM users WHERE username = ?').get(accountName.trim().toLowerCase());
if (!user) {
  console.error(`no such account: ${accountName}`);
  process.exit(3);
}

const revoked = db.prepare(`
  UPDATE operator_sessions SET revoked_at = ?
  WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL
`).run(now, user.id, clientId);

db.prepare(`
  INSERT INTO client_security (user_id, client_id, enforce_operators, idle_minutes, fresh_auth_minutes, updated_at)
  VALUES (?, ?, 0, 15, 5, ?)
  ON CONFLICT (user_id, client_id) DO UPDATE SET enforce_operators = 0, updated_at = excluded.updated_at
`).run(user.id, clientId, now);

console.log(`released ${user.username} / ${clientId}: enforcement off, ${revoked.changes} operator session(s) revoked.`);
console.log('The owner can now sign in with the company password, open Security control and fix PINs/roles.');
db.close();
