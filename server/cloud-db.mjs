// SQLite adapter for the Nexora Books cloud application.
//
// The application code under `server/cloud/` was written against a PostgREST-style
// builder (`db.from(t).select(cols).eq(k, v).limit(1)`, `insertIfAbsent`, `update`,
// `delete`). This module implements exactly that small surface on top of Node's
// built-in SQLite driver, so the same router runs on the VPS without a rewrite and
// without a cloud database.
//
// Every builder returns an awaitable object of the shape `{ data, error }`; the
// router's `rows()` helper turns `error`/non-array data into `database_unavailable`.
import { DatabaseSync } from 'node:sqlite';

const IDENT = /^[a-z_][a-z0-9_]*$/i;

function ident(name) {
  if (typeof name !== 'string' || !IDENT.test(name)) throw new Error(`unsafe identifier: ${name}`);
  return `"${name}"`;
}

function columnList(columns) {
  if (columns == null || columns === '*') return '*';
  return String(columns)
    .split(',')
    .map((column) => ident(column.trim()))
    .join(', ');
}

function whereClause(filters) {
  if (filters.length === 0) return { sql: '', params: [] };
  const parts = [];
  const params = [];
  for (const [key, op, value] of filters) {
    if (op === 'eq') parts.push(`${ident(key)} = ?`);
    else if (op === 'lt') parts.push(`${ident(key)} < ?`);
    else if (op === 'is' && value === null) {
      parts.push(`${ident(key)} IS NULL`);
      continue;
    } else if (op === 'is') parts.push(`${ident(key)} IS ?`);
    else throw new Error(`unsupported filter: ${op}`);
    params.push(value === undefined ? null : value);
  }
  return { sql: ` WHERE ${parts.join(' AND ')}`, params };
}

function pick(row, columns) {
  if (columns == null || columns === '*') return { ...row };
  const out = {};
  for (const column of String(columns).split(',')) {
    const key = column.trim();
    out[key] = row[key];
  }
  return out;
}

function normalise(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = value === undefined ? null : typeof value === 'boolean' ? (value ? 1 : 0) : value;
  }
  return out;
}

function builder(db, table, mode, payload) {
  const filters = [];
  let columns = null;
  let maxRows = null;
  let orderBy = null;
  let execution;

  const run = () => {
    const { sql: where, params } = whereClause(filters);

    if (mode === 'read') {
      let sql = `SELECT ${columnList(columns)} FROM ${ident(table)}${where}`;
      if (orderBy) sql += ` ORDER BY ${ident(orderBy)}`;
      if (maxRows != null) sql += ` LIMIT ${Math.max(0, Math.trunc(maxRows))}`;
      return { data: db.prepare(sql).all(...params), error: null };
    }

    if (mode === 'insert') {
      const row = normalise(payload.row);
      const keys = Object.keys(row);
      const sql = `INSERT OR IGNORE INTO ${ident(table)} (${keys.map(ident).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
      const result = db.prepare(sql).run(...keys.map((key) => row[key]));
      if (result.changes === 0) return { data: [], error: null };
      const unique = String(payload.onConflict ?? '')
        .split(',')
        .map((column) => column.trim())
        .filter(Boolean);
      const lookup = unique.length
        ? unique.map((column) => [column, row[column]])
        : keys.map((key) => [key, row[key]]);
      const { sql: lookupWhere, params: lookupParams } = whereClause(lookup.map(([key, value]) => [key, 'eq', value]));
      const stored = db
        .prepare(`SELECT ${columnList(columns)} FROM ${ident(table)}${lookupWhere} LIMIT 1`)
        .all(...lookupParams);
      if (stored.length === 1) return { data: stored, error: null };
      return { data: [pick(row, columns)], error: null };
    }

    if (mode === 'delete') {
      const result = db.prepare(`DELETE FROM ${ident(table)}${where}`).run(...params);
      return { data: result.changes ? [] : [], error: null };
    }

    // update: capture the rows the predicate matched, then write them by rowid, so the
    // response reflects the values that were actually stored (a version bump included).
    const matched = db.prepare(`SELECT rowid AS "__rowid", * FROM ${ident(table)}${where}`).all(...params);
    if (matched.length === 0) return { data: [], error: null };
    const patch = normalise(payload.row);
    const keys = Object.keys(patch);
    if (keys.length === 0) return { data: matched.map((row) => pick(row, columns)), error: null };
    const sets = keys.map((key) => `${ident(key)} = ?`).join(', ');
    const update = db.prepare(
      `UPDATE ${ident(table)} SET ${sets} WHERE rowid IN (${matched.map(() => '?').join(', ')})`,
    );
    update.run(...keys.map((key) => patch[key]), ...matched.map((row) => row.__rowid));
    return { data: matched.map((row) => pick({ ...row, ...patch }, columns)), error: null };
  };

  const chain = {
    eq(key, value) {
      filters.push([key, 'eq', value]);
      return chain;
    },
    lt(key, value) {
      filters.push([key, 'lt', value]);
      return chain;
    },
    is(key, value) {
      filters.push([key, 'is', value]);
      return chain;
    },
    limit(count) {
      maxRows = count;
      return chain;
    },
    order(name) {
      orderBy = String(name);
      return chain;
    },
    select(names) {
      if (typeof names === 'string') columns = names;
      return chain;
    },
    then(resolve, reject) {
      execution ??= new Promise((done) => done(run()));
      return execution.then(resolve, reject);
    },
  };
  return chain;
}

/**
 * Open (or create) the application database and apply the schema. The path is the
 * caller's business: the deploy kit keeps it outside the release directory so a new
 * release never touches the books.
 */
export function createSqliteDb(path, schemaSql) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  if (schemaSql) db.exec(schemaSql);

  return {
    from(table) {
      if (!IDENT.test(table)) throw new Error(`unsafe table: ${table}`);
      return {
        select: (columns) => builder(db, table, 'read', null).select(columns),
        insertIfAbsent: (row, options) => builder(db, table, 'insert', { row, onConflict: options?.onConflict }),
        update: (row) => builder(db, table, 'update', { row }),
        delete: () => builder(db, table, 'delete', null),
      };
    },
    raw: db,
    close: () => db.close(),
  };
}
