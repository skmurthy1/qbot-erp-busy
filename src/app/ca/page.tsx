// F-10 — the practice command grid (blueprint §6.3). One row per client firm, with
// the columns a CA actually uses to decide who to chase this week: books status,
// last entry date, activity and sales for the return period, receivables, GSTIN,
// the two return cells, tax payable and who last logged in. Sorting, searching and
// the shortlist live in the URL (SPEC-135), so a filtered view is shareable and a
// reload lands where the CA left it.
import Link from 'next/link';
import { Brand } from '@/components/Brand';
import { requireCaUser } from '@/lib/server/session';
import { logoutAction } from '../actions';
import { issueUserAction, togglePinAction } from './actions';
import {
  BOOKS_STATUS_LABEL,
  buildCompanyRollup,
  defaultReturnPeriod,
  summariseRollup,
  type BooksStatus,
  type CompanyRollupRow,
  type ReturnCell,
  type ReturnCellStatus,
} from '@/lib/server/rollupService';
import { stateName } from '@/lib/domain/states';
import { formatDate, formatDateTime, todayLocal } from '@/lib/domain/date';
import { formatAmount, formatINR } from '@/lib/domain/money';
import { FIRM_CAP } from '@/lib/server/firmService';
import { ROLE_LABEL, type Role } from '@/lib/domain/types';
import CaNav from '@/components/CaNav';

const SORTS = {
  name: (row: CompanyRollupRow) => row.name.toLowerCase(),
  booksStatus: (row: CompanyRollupRow) => ['locked', 'never', 'current', 'behind', 'stale'].indexOf(row.booksStatus),
  lastEntryDate: (row: CompanyRollupRow) => row.lastEntryDate ?? '',
  vouchersInPeriod: (row: CompanyRollupRow) => row.vouchersInPeriod,
  salesInPeriod: (row: CompanyRollupRow) => row.salesInPeriod,
  receivables: (row: CompanyRollupRow) => row.receivables,
  taxPayable: (row: CompanyRollupRow) => row.taxPayable,
  gstr1: (row: CompanyRollupRow) => row.gstr1.status,
  gstr3b: (row: CompanyRollupRow) => row.gstr3b.status,
  gstin: (row: CompanyRollupRow) => row.gstin ?? '',
  users: (row: CompanyRollupRow) => row.userCount,
  lastLoginAt: (row: CompanyRollupRow) => row.lastLoginAt ?? '',
} as const;

type SortKey = keyof typeof SORTS;

const RETURN_BADGE: Record<ReturnCellStatus, string> = {
  filed: 'ok',
  reopened: 'warn',
  exported: '',
  overdue: 'danger',
  not_started: '',
};

function ReturnCellView({ cell, form }: { cell: ReturnCell; form: string }) {
  return (
    <td className="nowrap" title={`${form} due ${formatDate(cell.due)}${cell.arn ? ` · ARN ${cell.arn}` : ''}`}>
      <span className={RETURN_BADGE[cell.status] ? `badge ${RETURN_BADGE[cell.status]}` : 'badge'}>
        {cell.label}
      </span>
      {cell.arn ? <div className="small muted">{cell.arn}</div> : null}
    </td>
  );
}

export default async function CaConsolePage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    q?: string;
    period?: string;
    books?: string;
    filing?: string;
    pinned?: string;
    sort?: string;
    dir?: string;
  }>;
}) {
  const session = await requireCaUser();
  const query = await searchParams;

  const today = todayLocal();
  const period = query.period && /^\d{4}-(0[1-9]|1[0-2])$/.test(query.period) ? query.period : defaultReturnPeriod();
  const needle = (query.q ?? '').trim().toLowerCase();
  const booksFilter = (query.books ?? '') as BooksStatus | '';
  const filing = query.filing ?? '';
  const pinnedOnly = query.pinned === '1';
  const sortKey = (query.sort && query.sort in SORTS ? query.sort : 'name') as SortKey;
  const ascending = query.dir !== 'desc';

  const rollup = await buildCompanyRollup(session.caFirmId, { period, userId: session.userId, today });
  const firmsAll = rollup.rows;

  const filtered = firmsAll.filter((row) => {
    if (pinnedOnly && !row.pinned) return false;
    if (booksFilter && row.booksStatus !== booksFilter) return false;
    if (filing === 'filed' && row.gstr1.status !== 'filed' && row.gstr3b.status !== 'filed') return false;
    if (filing === 'open' && (row.gstr1.status === 'filed' || row.gstr3b.status === 'filed')) return false;
    if (filing === 'overdue' && row.gstr1.status !== 'overdue' && row.gstr3b.status !== 'overdue') return false;
    if (
      needle &&
      !`${row.name} ${row.code} ${row.gstin ?? ''} ${row.ownerName ?? ''} ${row.ownerEmail ?? ''} ${row.stateCode}`
        .toLowerCase()
        .includes(needle)
    ) {
      return false;
    }
    return true;
  });

  const pick = SORTS[sortKey];
  const sorted = filtered.slice().sort((a, b) => {
    // The shortlist floats to the top regardless of the column being sorted — that
    // is the whole point of pinning.
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const left = pick(a);
    const right = pick(b);
    const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right));
    return ascending ? order : -order;
  });
  const totals = summariseRollup(filtered);
  const pinnedCount = firmsAll.filter((row) => row.pinned).length;

  const back = `/ca?${new URLSearchParams({
    ...(needle ? { q: needle } : {}),
    period,
    ...(booksFilter ? { books: booksFilter } : {}),
    ...(filing ? { filing } : {}),
    ...(pinnedOnly ? { pinned: '1' } : {}),
    sort: sortKey,
    dir: ascending ? 'asc' : 'desc',
  }).toString()}`;

  const hrefFor = (overrides: Record<string, string>) => {
    const search = new URLSearchParams({
      ...(needle ? { q: needle } : {}),
      period,
      ...(booksFilter ? { books: booksFilter } : {}),
      ...(filing ? { filing } : {}),
      ...(pinnedOnly ? { pinned: '1' } : {}),
      sort: sortKey,
      dir: ascending ? 'asc' : 'desc',
      ...overrides,
    });
    for (const [key, value] of Object.entries(search)) if (!value) search.delete(key);
    return `/ca?${search.toString()}`;
  };

  const header = (key: SortKey, label: string, className = '') => {
    const isCurrent = sortKey === key;
    const href = hrefFor({ sort: key, dir: isCurrent && ascending ? 'desc' : 'asc' });
    return (
      <th className={className ? `sortable ${className}` : 'sortable'}>
        <a href={href}>
          {label}
          {isCurrent ? <span className="dir">{ascending ? ' ▲' : ' ▼'}</span> : null}
        </a>
      </th>
    );
  };

  return (
    <>
      <header className="topbar">
        <Brand name="Nexora Books" />
        <span className="badge">{session.name} · {ROLE_LABEL[session.role as Role] ?? session.role}</span>
        <span className="spacer" />
        <form action={logoutAction}>
          <button type="submit">Sign out</button>
        </form>
      </header>
      <main className="page">
        <div className="page-head">
          <div>
            <h1>Practice grid</h1>
            <p className="muted">
              {totals.companies} of {firmsAll.length} firms shown for {period} · {totals.current} current ·{' '}
              {totals.behind} behind · {totals.stale} stale · {totals.never} with no entries
            </p>
          </div>
          <div className="actions">
            <Link className="btn primary" href="/ca/firms/new">
              + New client firm
            </Link>
            <Link className="btn" href="/ca/import">
              Import BUSY / Tally
            </Link>
            <Link className="btn" href="/ca/restore">
              Restore backup
            </Link>
          </div>
        </div>

        <CaNav />

        {query.error ? <div className="error-box">{query.error}</div> : null}

        <form method="get" className="row-grid" style={{ marginBottom: 12, alignItems: 'end' }}>
          <input type="hidden" name="sort" value={sortKey} />
          <input type="hidden" name="dir" value={ascending ? 'asc' : 'desc'} />
          <label>
            Search
            <input name="q" defaultValue={query.q ?? ''} placeholder="firm, code, GSTIN or owner" />
          </label>
          <label>
            Return period
            <input type="month" name="period" defaultValue={period} />
          </label>
          <label>
            Books status
            <select name="books" defaultValue={booksFilter}>
              <option value="">Any</option>
              {(Object.keys(BOOKS_STATUS_LABEL) as BooksStatus[]).map((status) => (
                <option key={status} value={status}>
                  {BOOKS_STATUS_LABEL[status]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Returns
            <select name="filing" defaultValue={filing}>
              <option value="">Any</option>
              <option value="open">Not filed</option>
              <option value="overdue">Overdue</option>
              <option value="filed">Filed</option>
            </select>
          </label>
          <label style={{ flexDirection: 'row', alignItems: 'center', display: 'flex', gap: 6 }}>
            {/* defaultChecked, not checked: this is a plain GET form, so the box must
                start in the state the URL says and then stay user-controlled. A
                `checked` prop with no onChange is React's read-only warning — and it
                would fight the user who clicks it before pressing Apply. */}
            <input type="checkbox" name="pinned" value="1" defaultChecked={pinnedOnly} style={{ width: 'auto' }} />
            Shortlist only ({pinnedCount})
          </label>
          <div>
            <button type="submit" className="primary">
              Apply
            </button>
          </div>
          {(needle || booksFilter || filing || pinnedOnly) && (
            <div>
              <a className="btn" href="/ca">
                Clear filters
              </a>
            </div>
          )}
        </form>

        <div className="cards">
          <div className="card"><div className="label">Firms shown</div><div className="value">{totals.companies}</div></div>
          <div className="card"><div className="label">Vouchers {period}</div><div className="value">{totals.vouchersInPeriod}</div></div>
          <div className="card"><div className="label">Net sales {period}</div><div className="value">₹{formatAmount(totals.salesInPeriod, 0)}</div></div>
          <div className="card"><div className="label">Receivables</div><div className="value">₹{formatAmount(totals.receivables, 0)}</div></div>
          <div className="card"><div className="label">GST payable</div><div className="value">₹{formatAmount(totals.taxPayable, 0)}</div></div>
          <div className="card">
            <div className="label">Filed GSTR-1 / 3B</div>
            <div className="value">
              {totals.gstr1Filed} / {totals.gstr3bFiled}
            </div>
          </div>
        </div>

        <div className="card table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th title="Your shortlist">★</th>
                {header('name', 'Firm')}
                {header('booksStatus', 'Books')}
                {header('lastEntryDate', 'Last entry')}
                {header('vouchersInPeriod', 'Vouchers', 'num')}
                {header('salesInPeriod', `Sales ${period}`, 'num')}
                {header('receivables', 'Receivables', 'num')}
                {header('gstr1', 'GSTR-1')}
                {header('gstr3b', 'GSTR-3B')}
                {header('taxPayable', 'Tax payable', 'num')}
                <th>GSTIN</th>
                <th>State</th>
                {header('users', 'Users', 'num')}
                {header('lastLoginAt', 'Last login')}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={row.firmId}>
                  <td>
                    <form action={togglePinAction} className="inline">
                      <input type="hidden" name="firmId" value={row.firmId} />
                      <input type="hidden" name="__back" value={back} />
                      <button type="submit" className="pin" aria-pressed={row.pinned} title={row.pinned ? 'Remove from shortlist' : 'Add to shortlist'}>
                        {row.pinned ? '★' : '☆'}
                      </button>
                    </form>
                  </td>
                  <td className="col-firm">
                    <Link href={`/firm/${row.code}`}>{row.name}</Link>
                    <span className="small muted"> · {row.code}</span>
                    {!row.isActive ? <span className="badge danger">locked</span> : null}
                    {row.isUtgst ? <span className="badge warn">UT</span> : null}
                    <div className="small muted">
                      {row.ownerName ?? 'no owner user'}
                      {row.booksBeginFrom ? ` · books from ${formatDate(row.booksBeginFrom)}` : ''}
                    </div>
                  </td>
                  <td className="nowrap">
                    <span className={`badge status-${row.booksStatus}`}>{BOOKS_STATUS_LABEL[row.booksStatus]}</span>
                    {row.daysSinceEntry != null ? (
                      <span className="small muted"> {row.daysSinceEntry}d</span>
                    ) : null}
                  </td>
                  <td className="nowrap">{row.lastEntryDate ? formatDate(row.lastEntryDate) : <span className="muted">never</span>}</td>
                  <td className="num">{row.vouchersInPeriod || '—'}</td>
                  <td className="num">{row.salesInPeriod ? formatAmount(row.salesInPeriod, 0) : '—'}</td>
                  <td className="num">{row.receivables ? formatAmount(row.receivables, 0) : '—'}</td>
                  <ReturnCellView cell={row.gstr1} form="GSTR-1" />
                  <ReturnCellView cell={row.gstr3b} form="GSTR-3B" />
                  <td className="num">{row.taxPayable ? formatINR(row.taxPayable) : '—'}</td>
                  <td className="small muted nowrap">{row.gstin ?? '—'}</td>
                  <td className="small muted nowrap">
                    {row.stateCode} · {stateName(row.stateCode)}
                  </td>
                  <td className="num">
                    {row.userCount}
                    {row.activeUserCount !== row.userCount ? <span className="small muted"> ({row.activeUserCount} active)</span> : null}
                  </td>
                  <td className="small muted nowrap">{row.lastLoginAt ? formatDateTime(row.lastLoginAt) : 'never'}</td>
                  <td>
                    <a className="btn" href={`/firm/${row.code}`}>
                      Open
                    </a>
                  </td>
                </tr>
              ))}
              {sorted.length === 0 ? (
                <tr>
                  <td colSpan={15} className="muted">
                    {firmsAll.length === 0
                      ? 'No client firms yet — create the first one.'
                      : 'No firm matches these filters.'}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <p className="small muted">
          Books status compares the last posted voucher with the end of {period} (current ≤ 7 days behind, behind ≤ 30,
          stale beyond that; a firm with no entries at all is shown separately). Return cells read the filing register:
          filed carries the ARN, exported means the JSON is prepared but no ARN recorded yet.
        </p>
        <p className="small muted">
          Columns from the blueprint that R1 cannot source are deliberately absent rather than faked: ITC at risk
          (needs 2B purchase-side matching), last backup (no backup history is kept, only downloads), plan /
          entitlement (billing is not built), tag and notes (R2).
        </p>

        <h2 id="credentials">
          Issue credentials{' '}
          <span className="small muted">
            · full list with last login on <Link href="/ca/users">Users &amp; access</Link>
          </span>
        </h2>
        <p className="muted small">
          The password is generated for you and shown exactly once — hand it over out-of-band.
          Client users see only their own firm; CA users see every client firm.{' '}
          {firmsAll.length} of {FIRM_CAP} firm slots used.
        </p>
        <form action={issueUserAction} className="row-grid">
          <input type="hidden" name="__back" value="/ca/users" />
          <label>
            Name
            <input name="name" required placeholder="Kavita Joshi" />
          </label>
          <label>
            Email
            <input name="email" type="email" required placeholder="kavita@sharma.test" />
          </label>
          <label>
            Role
            <select name="role" defaultValue="firm_owner">
              {(Object.keys(ROLE_LABEL) as Role[]).map((role) => (
                <option key={role} value={role}>
                  {ROLE_LABEL[role]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Home firm (client users only)
            <select name="defaultClientFirmId" defaultValue="">
              <option value="">— CA side / none —</option>
              {firmsAll.map((firm) => (
                <option key={firm.firmId} value={firm.firmId}>
                  {firm.name}
                </option>
              ))}
            </select>
          </label>
          <div>
            <button type="submit" className="primary">
              Issue credentials
            </button>
          </div>
        </form>
      </main>
    </>
  );
}
