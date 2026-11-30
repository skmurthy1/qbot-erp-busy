import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';

// The database is the one piece of state a deploy must never touch. Default is
// <cwd>/data/nexora.db; NEXORA_DB_PATH lets the host point at a shared volume
// outside the release directory (see deploy/RUNBOOK.md).
//
// turbopackIgnore keeps the build from tracing this dynamic path. Turbopack's
// whole-project trace runs once the app imports static assets and resolves any
// statically-known path under process.cwd(); the database is runtime state, not
// a build input.
const dbPath =
  process.env.NEXORA_DB_PATH ??
  path.join(/* turbopackIgnore: true */ process.cwd(), 'data', 'nexora.db');
mkdirSync(path.dirname(path.resolve(/* turbopackIgnore: true */ dbPath)), { recursive: true });

// timeout makes concurrent opens wait instead of failing: `next build` evaluates
// this module in ~19 workers at once, and switching a brand-new file to WAL needs
// a brief exclusive lock (SQLITE_BUSY otherwise — seen on a fresh build DB).
const sqlite = new Database(dbPath, { timeout: 15000 });
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');

export const db = drizzle(sqlite, { schema });
export { sqlite, schema, dbPath };