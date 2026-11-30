// R-028 — Voucher-wise register. The day book shows what happened today; this is
// the auditor's list: every document in a range, filterable by type, party and
// status, with a per-type roll-up that treats a cancelled document the way the
// journals do (it keeps its number, loses its money).
import Link from 'next/link';
import { and, count, desc, eq, gte, isNotNull, like, lte, or } from 'drizzle-orm';
import { db } from '@/db';
import { vouchers } from '@/db/schema';
import { requireFirmAccess } from '@/lib/server/session';
import { voucherTypeRollup, type RegisterVoucherRow } from '@/lib/domain/books';
import { VOUCHER_META, type VoucherType } from '@/lib/domain/types';
import { formatDate, fyBounds, isoDateOr, todayLocal } from '@/lib/domain/date';
import { formatAmount } from '@/lib/domain/money';
import PeriodForm from '@/components/PeriodForm';
import ReportNav from '@/components/ReportNav';

const PAGE_SIZE = 100;
const TYPES = Object.keys(VOUCHER_META) as VoucherType[];

export default async function VoucherRegisterPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{
    from?: string;
    to?: string;
    type?: string;
    party?: string;
    status?: string;
    q?: string;
    page?: string;
  }>;
}) {
  const { code } = await params;
  const { firm } = await requireFirmAccess(code);
  const query = await searchParams;

  const fy = fyBounds(todayLocal());
  const from = isoDateOr(query.from, fy.from);
  const to = isoDateOr(query.to, todayLocal());
  const type = TYPES.includes(query.type as VoucherType) ? (query.type as VoucherType) : undefined;
  const party = (query.party ?? '').trim();
  const needle = (query.q ?? '').trim();
  const status = ['live', 'cancelled', 'altered'].includes(query.status ?? '') ? query.status! : 'all';
  const page = Math.max(1, Number(query.page) || 1);

  const conditions = [eq(vouchers.clientFirmId, firm.id), gte(vouchers.date, from), lte(vouchers.date, to)];
  if (type) conditions.push(eq(vouchers.type, type));
  if (party) conditions.push(like(vouchers.partyName, `%${party}%`));
  if (status === 'cancelled') conditions.push(eq(vouchers.status, 'cancelled'));
  if (status === 'live') conditions.push(eq(vouchers.status, 'saved'));
  if (status === 'altered') conditions.push(isNotNull(vouchers.alteredAt));
  if (needle) {
    conditions.push(
      or(like(vouchers.number, `%${needle}%`), like(vouchers.refNumber, `%${needle}%`), like(vouchers.narration, `%${needle}%`))!,
    );
  }
  // 'altered' is a state on top of a saved voucher, so the status filter must not
  // quietly exclude it: an altered row is still status='saved'.
  const where = and(...conditions);

  const [totalRow] = await db.select({ value: count() }).from(vouchers).where(where);
  const total = totalRow?.value ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(page, pages);

  const rows = await db
    .select({
      id: vouchers.id,
      number: vouchers.number,
      type: vouchers.type,
      date: vouchers.date,
      partyName: vouchers.partyName,
      refNumber: vouchers.refNumber,
      narration: vouchers.narration,
      placeOfSupplyCode: vouchers.placeOfSupplyCode,
      supplyType: vouchers.supplyType,
      subtotal: vouchers.subtotal,
      cgst: vouchers.cgst,
      sgst: vouchers.sgst,
      igst: vouchers.igst,
      cess: vouchers.cess,
      roundOff: vouchers.roundOff,
      total: vouchers.total,
      status: vouchers.status,
      version: vouchers.version,
      fyLabel: vouchers.fyLabel,
      alteredAt: vouchers.alteredAt,
      cancelReason: vouchers.cancelReason,
    })
    .from(vouchers)
    .where(where)
    .orderBy(desc(vouchers.date), desc(vouchers.id))
    .limit(PAGE_SIZE)
    .offset((current - 1) * PAGE_SIZE);

  // RegisterVoucherRow is a subset of the selected columns, so the rows pass
  // straight into the roll-up (alteredAt/cancelReason stay on `rows` for the badges).
  const registerRows: RegisterVoucherRow[] = rows;
  const rollup = voucherTypeRollup(registerRows);
  const shownCancelled = registerRows.filter((row) => row.status === 'cancelled').length;

  const href = (overrides: Record<string, string | number | undefined>) => {
    const search = new URLSearchParams({ from, to });
    const merged = { type, party: party || undefined, status: status === 'all' ? undefined : status, q: needle || undefined, page: current, ...overrides };
    for (const [key, value] of Object.entries(merged)) {
      if (value !== undefined && value !== '' && value !== null) search.set(key, String(value));
    }
    return `/firm/${code}/reports/register?${search.toString()}`;
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Voucher register</h1>
          <p className="muted">
            R-028 · {firm.name} · {total} {total === 1 ? 'document' : 'documents'} in range · page {current} of {pages}
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`/firm/${code}/vouchers`}>
            Day book
          </Link>
        </div>
      </div>

      <ReportNav code={code} active="/reports/register" />

      <PeriodForm
        from={from}
        to={to}
        extra={{
          ...(type ? { type } : {}),
          ...(party ? { party } : {}),
          ...(status !== 'all' ? { status } : {}),
          ...(needle ? { q: needle } : {}),
        }}
      />

      <form method="get" className="row-grid" style={{ marginBottom: 12 }}>
        <input type="hidden" name="from" value={from} />
        <input type="hidden" name="to" value={to} />
        <label>
          Party
          <input name="party" defaultValue={party} placeholder="Acme Traders" />
        </label>
        <label>
          Voucher no / ref / narration
          <input name="q" defaultValue={needle} placeholder="SAL-0042" />
        </label>
        <label>
          Type
          <select name="type" defaultValue={type ?? ''}>
            <option value="">All types</option>
            {TYPES.map((item) => (
              <option key={item} value={item}>
                {VOUCHER_META[item].label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select name="status" defaultValue={status}>
            <option value="all">Saved + cancelled</option>
            <option value="live">Saved only</option>
            <option value="cancelled">Cancelled only</option>
            <option value="altered">Altered after posting</option>
          </select>
        </label>
        <div>
          <button type="submit">Apply filters</button>
        </div>
      </form>

      <nav className="chips" aria-label="Type filter">
        <Link className={type ? 'chip' : 'chip active'} href={href({ type: undefined, page: 1 })}>
          All
        </Link>
        {TYPES.map((item) => (
          <Link
            key={item}
            className={type === item ? 'chip active' : 'chip'}
            href={href({ type: item, page: 1 })}
          >
            {VOUCHER_META[item].label}
          </Link>
        ))}
      </nav>

      <h2>Roll-up for the filtered set</h2>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Type</th>
              <th className="num">Docs</th>
              <th className="num">Cancelled</th>
              <th className="num">Taxable</th>
              <th className="num">Tax</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {rollup.byType.map((row) => (
              <tr key={row.type}>
                <td>
                  <Link href={href({ type: row.type, page: 1 })}>{row.label}</Link>
                </td>
                <td className="num">{row.count}</td>
                <td className="num">{row.cancelled ? <span className="badge warn">{row.cancelled}</span> : '—'}</td>
                <td className="num">{formatAmount(row.subtotal)}</td>
                <td className="num">{formatAmount(row.tax)}</td>
                <td className="num strong">{formatAmount(row.total)}</td>
              </tr>
            ))}
            {rollup.byType.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted">
                  Nothing matches these filters.
                </td>
              </tr>
            ) : null}
          </tbody>
          <tfoot>
            <tr>
              <td>
                Total ({rollup.totals.count} {rollup.totals.count === 1 ? 'document' : 'documents'}
                {shownCancelled ? `, ${shownCancelled} cancelled` : ''})
              </td>
              <td className="num">{rollup.totals.count}</td>
              <td className="num">{rollup.totals.cancelled || '—'}</td>
              <td className="num">{formatAmount(rollup.totals.subtotal)}</td>
              <td className="num">{formatAmount(rollup.totals.tax)}</td>
              <td className="num">{formatAmount(rollup.totals.total)}</td>
            </tr>
          </tfoot>
        </table>
        <p className="small muted">
          Money columns exclude cancelled documents; the doc count keeps them so a GSTR-1 Table 10 difference is
          visible rather than missing.
        </p>
      </div>

      <h2>Documents</h2>
      <div className="card table-scroll">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Voucher</th>
              <th>Type</th>
              <th>Party</th>
              <th>Ref</th>
              <th>POS</th>
              <th className="num">Taxable</th>
              <th className="num">CGST</th>
              <th className="num">SGST/UT</th>
              <th className="num">IGST</th>
              <th className="num">Cess</th>
              <th className="num">Round</th>
              <th className="num">Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const cancelled = row.status === 'cancelled';
              return (
                <tr key={row.id}>
                  <td>{formatDate(row.date)}</td>
                  <td>
                    <Link href={`/firm/${code}/vouchers/${row.id}`}>{row.number}</Link>
                    {row.version > 1 ? <span className="small muted"> v{row.version}</span> : null}
                  </td>
                  <td>{VOUCHER_META[row.type as VoucherType]?.label ?? row.type}</td>
                  <td>{row.partyName ?? '—'}</td>
                  <td className="small muted">{row.refNumber ?? '—'}</td>
                  <td className="small muted">
                    {row.placeOfSupplyCode ?? '—'}
                    {row.supplyType === 'inter' ? <span className="badge">inter</span> : null}
                  </td>
                  <td className="num">{cancelled ? <s>{formatAmount(row.subtotal)}</s> : formatAmount(row.subtotal)}</td>
                  <td className="num">{row.cgst ? formatAmount(row.cgst) : '—'}</td>
                  <td className="num">{row.sgst ? formatAmount(row.sgst) : '—'}</td>
                  <td className="num">{row.igst ? formatAmount(row.igst) : '—'}</td>
                  <td className="num">{row.cess ? formatAmount(row.cess) : '—'}</td>
                  <td className="num">{row.roundOff ? formatAmount(row.roundOff) : '—'}</td>
                  <td className="num strong">{cancelled ? <s>{formatAmount(row.total)}</s> : formatAmount(row.total)}</td>
                  <td>
                    {cancelled ? (
                      <span className="badge danger" title={row.cancelReason ?? ''}>
                        cancelled
                      </span>
                    ) : row.alteredAt ? (
                      <span className="badge warn">altered</span>
                    ) : (
                      <span className="badge ok">saved</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={14} className="muted">
                  No documents match these filters.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {pages > 1 ? (
        <nav className="chips" aria-label="Pages">
          {current > 1 ? (
            <Link className="chip" href={href({ page: current - 1 })}>
              ← Previous
            </Link>
          ) : null}
          <span className="chip">
            page {current} / {pages}
          </span>
          {current < pages ? (
            <Link className="chip" href={href({ page: current + 1 })}>
              Next →
            </Link>
          ) : null}
          {Array.from({ length: pages }, (_, index) => index + 1)
            .filter((item) => Math.abs(item - current) <= 2)
            .map((item) => (
              <Link key={item} className={item === current ? 'chip active' : 'chip'} href={href({ page: item })}>
                {item}
              </Link>
            ))}
        </nav>
      ) : null}
    </div>
  );
}
