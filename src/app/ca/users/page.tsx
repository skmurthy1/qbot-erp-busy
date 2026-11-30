// R-032 — who has access, and who last used it. A CA practice is judged on this:
// an ex-accountant's login on a client firm is the finding, and "did the client
// even look at the books we filed?" is answered from the same row. Password resets
// are recorded in the audit trail, which is why the last-action column sits next to
// the login column.
import Link from 'next/link';
import { Brand } from '@/components/Brand';
import { requireCaUser } from '@/lib/server/session';
import { logoutAction } from '@/app/actions';
import { resetPasswordAction } from '../actions';
import { listUserActivity } from '@/lib/server/rollupService';
import { formatDateTime, todayLocal } from '@/lib/domain/date';
import { ROLE_LABEL, type Role } from '@/lib/domain/types';
import CaNav from '@/components/CaNav';

const STALE_DAYS = 60;

export default async function CaUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ role?: string; status?: string; q?: string; error?: string; ok?: string }>;
}) {
  const session = await requireCaUser();
  const query = await searchParams;
  const rows = await listUserActivity(session.caFirmId, todayLocal());

  const needle = (query.q ?? '').trim().toLowerCase();
  const filtered = rows.filter((row) => {
    if (query.role && row.role !== query.role) return false;
    if (query.status === 'disabled' && row.isActive) return false;
    if (query.status === 'active' && !row.isActive) return false;
    if (query.status === 'never' && row.lastLoginAt) return false;
    // 'stale' means idle in literal days, so it must not swallow the credential
    // nobody has ever used — that crowd has its own option above.
    if (query.status === 'stale' && !(row.daysSinceLogin != null && row.daysSinceLogin > STALE_DAYS)) return false;
    if (needle && !`${row.name} ${row.email} ${row.firmName ?? ''}`.toLowerCase().includes(needle)) return false;
    return true;
  });

  // Two different findings, and the table prints them in different cells: a
  // credential nobody has ever used has no idle figure at all (the Idle column is
  // a dash), while an idle one has a number. Counting them together made the
  // header say "6 idle for more than 60 days" over rows that showed no 60-day
  // figure anywhere, so the sentence could not be checked against the table.
  const neverCount = rows.filter((row) => row.isActive && !row.lastLoginAt).length;
  const idleCount = rows.filter(
    (row) => row.isActive && row.daysSinceLogin != null && row.daysSinceLogin > STALE_DAYS,
  ).length;
  const disabledCount = rows.filter((row) => !row.isActive).length;
  const roles = Array.from(new Set(rows.map((row) => row.role)));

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
            <h1>Users &amp; access</h1>
            <p className="muted">
              R-032 · {filtered.length} of {rows.length} users · {disabledCount} disabled · {neverCount} never
              signed in · {idleCount} idle for more than {STALE_DAYS} days
            </p>
          </div>
          <div className="actions">
            <Link className="btn primary" href="/ca">
              Issue credentials
            </Link>
          </div>
        </div>

        <CaNav active="/ca/users" />

        {query.error ? <div className="error-box">{query.error}</div> : null}
        {query.ok ? <div className="ok-box">{query.ok}</div> : null}

        <form method="get" className="row-grid" style={{ marginBottom: 12, alignItems: 'end' }}>
          <label>
            Search
            <input name="q" defaultValue={query.q ?? ''} placeholder="name, email or firm" />
          </label>
          <label>
            Role
            <select name="role" defaultValue={query.role ?? ''}>
              <option value="">Any role</option>
              {roles.map((role) => (
                <option key={role} value={role}>
                  {ROLE_LABEL[role as Role] ?? role}
                </option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select name="status" defaultValue={query.status ?? ''}>
              <option value="">Anyone</option>
              <option value="active">Enabled</option>
              <option value="disabled">Disabled</option>
              <option value="never">Never logged in</option>
              <option value="stale">Idle {STALE_DAYS}+ days</option>
            </select>
          </label>
          <div>
            <button type="submit" className="primary">
              Apply
            </button>
          </div>
        </form>

        <div className="card table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Home firm</th>
                <th>Last login</th>
                <th className="num">Idle</th>
                <th className="num">Sessions</th>
                <th>Last action</th>
                <th className="num">Access changes</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={row.userId}>
                  <td>
                    {row.name}
                    <div className="small muted">{row.email}</div>
                  </td>
                  <td>
                    <span className="badge">{ROLE_LABEL[row.role as Role] ?? row.role}</span>
                  </td>
                  <td>
                    {row.firmName ?? <span className="muted">— CA side</span>}
                  </td>
                  <td className="small">{row.lastLoginAt ? formatDateTime(row.lastLoginAt) : <span className="muted">never</span>}</td>
                  <td className="num">
                    {row.daysSinceLogin == null ? '—' : `${row.daysSinceLogin}d`}
                    {row.isActive && row.daysSinceLogin != null && row.daysSinceLogin > STALE_DAYS ? (
                      <span className="badge warn">idle</span>
                    ) : null}
                  </td>
                  <td className="num">{row.sessions || '—'}</td>
                  <td className="small">
                    {row.lastAction ?? <span className="muted">—</span>}
                    {row.lastActionAt ? <div className="small muted">{formatDateTime(row.lastActionAt)}</div> : null}
                  </td>
                  <td className="num">
                    {row.permissionChanges ? (
                      <Link href={`/ca/audit?action=user.&actor=${encodeURIComponent(row.name)}`} title="user.create / user.password_reset">
                        {row.permissionChanges}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    {row.isActive ? <span className="badge ok">enabled</span> : <span className="badge danger">disabled</span>}
                  </td>
                  <td>
                    <form action={resetPasswordAction} className="inline">
                      <input type="hidden" name="userId" value={row.userId} />
                      <input type="hidden" name="email" value={row.email} />
                      <input type="hidden" name="name" value={row.name} />
                      <input type="hidden" name="__back" value="/ca/users" />
                      <button type="submit" className="danger">
                        Reset password
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="muted">
                    No user matches these filters.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <p className="small muted">
          A reset generates a new one-time password and shows it once; the old credential stops working at that
          moment. Sessions are 30-day sliding cookies, so “sessions” counts logins rather than open tabs. Every
          reset and every role issue is in the{' '}
          <Link href="/ca/audit?action=user.">audit trail</Link>.
        </p>
      </main>
    </>
  );
}
