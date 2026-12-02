// Credential-free fake database for local rehearsal only.
// It mirrors the semantics the real adapter exposes: from().select()/insertIfAbsent()/
// update()/delete() return chainable, awaitable builders, and order() takes a plain
// column name. eq(), lt() and is() compose, and lt() skips NULL the way SQL does.
// Write outcomes are steerable (one-shot): control.mode = 'reject' | 'drop';
// control.dropTable = '<table>' makes only that table's next write "committed but the
// response was lost"; control.rejectTable rejects a write that never committed.
// control.writes records every attempted table so "no replay" can be asserted, and
// control.deletes records { table, filters } for each delete attempt.
// Never package this file into the Function directory.
export function createFakeDb(control = { mode: 'ok', dropTable: null, rejectTable: null, writes: [] }) {
  if (!Array.isArray(control.writes)) control.writes = [];
  if (!Array.isArray(control.deletes)) control.deletes = [];
  const tables = new Map();
  const rows = (table) => {
    if (!tables.has(table)) tables.set(table, []);
    return tables.get(table);
  };
  const pick = (row, columns) => (columns === '*' || columns === null
    ? { ...row }
    : Object.fromEntries(columns.split(',').map((c) => [c.trim(), row[c.trim()]])));

  const takeMode = (table) => {
    if (control.dropTable === table) { control.dropTable = null; return 'drop'; }
    if (control.rejectTable === table) { control.rejectTable = null; return 'reject'; }
    const mode = control.mode ?? 'ok';
    control.mode = 'ok';
    return mode;
  };

  function builder(table, mode, values) {
    const filters = [];
    let columns = null;
    let orderBy = null, maxRows = Infinity, execution;
    const run = () => {
      const list = rows(table);
      const match = (row) => filters.every(([key, op, value]) => {
        if (op === 'eq') return row[key] === value;
        // SQL compares against NULL with IS, and a missing column is NULL here.
        if (op === 'is') return value === null ? row[key] == null : row[key] === value;
        // SQL compares against NULL are never true, so a missing value never matches.
        if (op === 'lt') return row[key] != null && row[key] < value;
        return false;
      });

      if (mode === 'read') {
        const selected = list.filter(match);
        if (orderBy) selected.sort((a, b) => String(a[orderBy]).localeCompare(String(b[orderBy])));
        return { data: selected.slice(0, maxRows).map((row) => pick(row, columns ?? '*')), error: null };
      }

      control.writes.push(table);

      if (mode === 'insert') {
        const unique = (values.onConflict ?? '').split(',').map((c) => c.trim()).filter(Boolean);
        if (unique.length && list.some((row) => unique.every((key) => row[key] === values.row[key]))) {
          return { data: [], error: null };
        }
        const writeMode = takeMode(table);
        if (writeMode === 'reject') return { data: null, error: { code: 'write_failed', status: 409 } };
        // 'drop': the row is committed, only the response is lost.
        list.push({ ...values.row });
        if (writeMode === 'drop') throw new Error('simulated response loss');
        return { data: [pick(values.row, columns ?? '*')], error: null };
      }

      const writeMode = takeMode(table);
      if (mode === 'delete') {
        control.deletes.push({ table, filters: filters.map(([key, op, value]) => `${key} ${op} ${value}`) });
        // A delete-only switch: an expired row can survive because the provider refused
        // the statement, which is a different fault from a lost write.
        if (control.rejectDeletes) return { data: null, error: { code: 'delete_failed', status: 400 } };
        if (writeMode === 'reject') return { data: null, error: { code: 'delete_failed', status: 400 } };
        const doomed = list.filter(match);
        for (const row of doomed) list.splice(list.indexOf(row), 1);
        if (writeMode === 'drop') throw new Error('simulated response loss');
        // PostgREST answers a filtered DELETE with 204 No Content: data is null
        // unless the caller asked for the removed rows.
        return { data: columns ? doomed.map((row) => pick(row, columns)) : null, error: null };
      }

      if (writeMode === 'reject') return { data: null, error: { code: 'write_failed', status: 409 } };
      const matched = list.filter(match);
      for (const row of matched) Object.assign(row, values.row);
      if (writeMode === 'drop') throw new Error('simulated response loss');
      return { data: matched.map((row) => pick(row, columns ?? '*')), error: null };
    };

    const chain = {
      eq(key, value) { filters.push([key, 'eq', value]); return chain; },
      lt(key, value) { filters.push([key, 'lt', value]); return chain; },
      is(key, value) { filters.push([key, 'is', value]); return chain; },
      limit(count) { maxRows = count; return chain; },
      order(name) { orderBy = String(name); return chain; },
      select(names) { if (typeof names === 'string') columns = names; return chain; },
      then(resolve, reject) { execution ??= Promise.resolve().then(run); return execution.then(resolve, reject); },
    };
    return chain;
  }

  return {
    from(table) {
      return {
        select: (columns) => builder(table, 'read', null).select(columns),
        insertIfAbsent: (row, options) => builder(table, 'insert', { row, onConflict: options?.onConflict }),
        update: (row) => builder(table, 'update', { row }),
        delete: () => builder(table, 'delete', null),
      };
    },
    dump: (table) => rows(table).map((row) => ({ ...row })),
  };
}
