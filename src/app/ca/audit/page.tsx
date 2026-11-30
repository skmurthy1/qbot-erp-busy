// R-031 — the audit trail screen. INSERT-only, hash-chained (audit.ts), so the
// banner is a real verification: prevHash links and the recomputed sha256 of every
// row are checked before the page prints anything. Filters are prefix-based on the
// action ('voucher' catches voucher.create / .alter / .cancel) and always scoped to
// this practice — firms in it, or events whose actor is one of its users.
import Link from 'next/link';
import { Brand } from '@/components/Brand';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { clientFirms } from '@/db/schema';
import { requireCaUser } from '@/lib/server/session';
import { logoutAction } from '@/app/actions';
import { verifyAuditChain, auditCount } from '@/lib/server/audit';
import { listAuditActions, listAuditEvents, type AuditEventRow } from '@/lib/server/rollupService';
import { isoDateOr, formatDate, formatDateTime, fyBounds, todayLocal } from '@/lib/domain/date';
import CaNav from '@/components/CaNav';

function summary(detail: string | null): { short: string; full: string } {
  if (!detail) return { short: '—', full: '' };
  try {
    const parsed = JSON.parse(detail) as Record<string, unknown>;
    const interesting = Object.entries(parsed).filter(
      ([key, value]) => value != null && !['clientFirmId', 'actorUserId', 'at', 'action', 'actorName', 'actorRole'].includes(key),
    );
    const full = JSON.stringify(parsed, null, 2);
    const short = interesting.length
      ? interesting.map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`).join(' · ')
      : 'no payload';
    return { short: short.length > 220 ? `${short.slice(0, 220)}…` : short, full };
  } catch {
    return { short: detail.slice(0, 220), full: detail };
  }
}

export default async function CaAuditPage({
  searchParams,
}: {
  searchParams: Promise<{
    firm?: string;
    action?: string;
    actor?: string;
    from?: string;
    to?: string;
    limit?: string;
  }>;
}) {
  const session = await requireCaUser();
  const query = await searchParams;

  const fy = fyBounds(todayLocal());
  const from = isoDateOr(query.from, fy.from);
  const to = isoDateOr(query.to, todayLocal());
  const firmId = Number(query.firm) || null;
  const action = (query.action ?? '').trim();
  const actor = (query.actor ?? '').trim();
  const limit = Math.min(Math.max(Number(query.limit) || 200, 10), 1000);

  const firms = await db
    .select({ id: clientFirms.id, name: clientFirms.name })
    .from(clientFirms)
    .where(eq(clientFirms.caFirmId, session.caFirmId))
    .orderBy(clientFirms.name);

  const [events, actions, chain] = await Promise.all([
    listAuditEvents({ caFirmId: session.caFirmId, firmId, action: action || null, actor: actor || null, from, to, limit }),
    listAuditActions(session.caFirmId),
    // verifyAuditChain() is sync (better-sqlite3) — wrapped so Promise.all stays uniform.
    // It walks the practice's whole trail, not the page on screen.
    Promise.resolve(verifyAuditChain()),
  ]);
  const totalEvents = auditCount(firmId ?? undefined);

  const counts = events.reduce<Record<string, number>>((acc, row) => {
    const key = row.action.split('.')[0] ?? row.action;
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});

  const href = (overrides: Record<string, string | number>) => {
    const search = new URLSearchParams({
      ...(firmId ? { firm: String(firmId) } : {}),
      ...(action ? { action } : {}),
      ...(actor ? { actor } : {}),
      from,
      to,
      limit: String(limit),
      ...Object.fromEntries(Object.entries(overrides).map(([key, value]) => [key, String(value)])),
    });
    return `/ca/audit?${search.toString()}`;
  };

  return (
    <>
      <header className="topbar">
        <Brand name="Nexora Books" />
        <span className="badge">Audit trail</span>
        <span className="spacer" />
        <form action={logoutAction}>
          <button type="submit">Sign out</button>
        </form>
      </header>
      <main className="page">
        <div className="page-head">
          <div>
            <h1>Audit trail</h1>
            <p className="muted">
              R-031 · {events.length} events shown of {totalEvents} {firmId ? 'for this firm' : 'in the practice'} ·{' '}
              {formatDate(from)} → {formatDate(to)}
            </p>
          </div>
          <div className="actions">
            <Link className="btn" href="/ca/users">
              Users &amp; access
            </Link>
          </div>
        </div>

        <CaNav active="/ca/audit" />

        {chain.ok ? (
          <p className="ok-box">
            Hash chain intact — {chain.checked} events recomputed from the genesis row{chain.truncated ? ' (chain longer than the check window; only the first block was walked)' : ''}. Each row commits
            to the previous row's hash, so an edited or deleted entry breaks here rather than silently.
          </p>
        ) : (
          <p className="error-box">
            Hash chain broken at event #{chain.brokenAtId}. Treat the trail as suspect: an entry was edited or
            removed outside the application.
          </p>
        )}

        <form method="get" className="row-grid" style={{ marginBottom: 12, alignItems: 'end' }}>
          <label>
            Firm
            <select name="firm" defaultValue={firmId ?? ''}>
              <option value="">All firms + CA side</option>
              {firms.map((firm) => (
                <option key={firm.id} value={firm.id}>
                  {firm.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Action
            <input name="action" defaultValue={action} placeholder="voucher, user, return…" list="audit-actions" />
            <datalist id="audit-actions">
              {actions.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </label>
          <label>
            Actor
            <input name="actor" defaultValue={actor} placeholder="name" />
          </label>
          <label>
            From
            <input type="date" name="from" defaultValue={from} />
          </label>
          <label>
            To
            <input type="date" name="to" defaultValue={to} />
          </label>
          <label>
            Rows
            <select name="limit" defaultValue={String(limit)}>
              {[100, 200, 500, 1000].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <div>
            <button type="submit" className="primary">
              Apply
            </button>
          </div>
        </form>

        <nav className="chips" aria-label="Action filter">
          <Link className={action ? 'chip' : 'chip active'} href={href({ action: '' })}>
            All ({events.length})
          </Link>
          {Object.entries(counts)
            .sort((a, b) => b[1] - a[1])
            .map(([prefix, count]) => (
              <Link key={prefix} className={action === prefix ? 'chip active' : 'chip'} href={href({ action: prefix })}>
                {prefix} ({count})
              </Link>
            ))}
        </nav>

        <div className="card table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>When</th>
                <th>Firm</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {events.map((row: AuditEventRow) => {
                const detail = summary(row.detail);
                return (
                  <tr key={row.id}>
                    <td className="small">{formatDateTime(row.createdAt)}</td>
                    <td>{row.firmName ?? <span className="muted">CA side</span>}</td>
                    <td>
                      {row.actorName}
                      <div className="small muted">{row.actorRole}</div>
                    </td>
                    <td>
                      <span className="badge">{row.action}</span>
                    </td>
                    <td className="small muted">
                      {row.entityType ?? '—'}
                      {row.entityId ? ` #${row.entityId}` : ''}
                    </td>
                    <td className="small" title={detail.full}>
                      {detail.short}
                    </td>
                  </tr>
                );
              })}
              {events.length === 0 ? (
                <tr>
                  <td colSpan={6} className="muted">
                    Nothing recorded for these filters.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <p className="small muted">
          The trail is append-only: altering or cancelling a voucher adds events, it never rewrites the original
          one. Hover a detail cell for the full JSON payload, including the reason the user typed.
        </p>
      </main>
    </>
  );
}
