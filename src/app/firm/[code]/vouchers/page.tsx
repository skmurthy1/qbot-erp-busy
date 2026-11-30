// Day book — the voucher list (blueprint UI-2x). Dense grid, type filter,
// New-voucher shortcuts for the eight R1 posting types.
import Link from 'next/link';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { vouchers } from '@/db/schema';
import { requireFirmAccess } from '@/lib/server/session';
import { VOUCHER_META, canWrite, type VoucherType } from '@/lib/domain/types';
import { formatDate } from '@/lib/domain/date';
import { formatAmount, formatINR } from '@/lib/domain/money';
import ReportNav from '@/components/ReportNav';

const POSTING_TYPES = Object.entries(VOUCHER_META)
  .filter(([, meta]) => meta.posting)
  .map(([type, meta]) => ({ type: type as VoucherType, label: meta.label }));

export default async function DayBookPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ type?: string; error?: string }>;
}) {
  const { code } = await params;
  const { user, firm } = await requireFirmAccess(code);
  const { type, error } = await searchParams;
  const filter = POSTING_TYPES.find((t) => t.type === type)?.type;

  const where = filter
    ? and(eq(vouchers.clientFirmId, firm.id), eq(vouchers.type, filter))
    : eq(vouchers.clientFirmId, firm.id);

  const rows = await db
    .select({
      id: vouchers.id,
      number: vouchers.number,
      type: vouchers.type,
      date: vouchers.date,
      partyName: vouchers.partyName,
      subtotal: vouchers.subtotal,
      cgst: vouchers.cgst,
      sgst: vouchers.sgst,
      igst: vouchers.igst,
      cess: vouchers.cess,
      total: vouchers.total,
      status: vouchers.status,
      version: vouchers.version,
    })
    .from(vouchers)
    .where(where)
    .orderBy(desc(vouchers.date), desc(vouchers.id))
    .limit(500);

  const [{ count: totalCount }] = await db
    .select({ count: sql<number>`count(*)` })
    .from(vouchers)
    .where(eq(vouchers.clientFirmId, firm.id));

  // Cancelled documents keep their number but not their money (blueprint §17.4).
  const liveRows = rows.filter((row) => row.status !== 'cancelled');
  const cancelledCount = rows.length - liveRows.length;
  const shownTotal = liveRows.reduce((sum, row) => sum + row.total, 0);

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Day book</h1>
          <p className="muted">
            {rows.length} of {totalCount} vouchers{filter ? ` · ${VOUCHER_META[filter].label}` : ''} ·
            shown total {formatINR(shownTotal)}
            {cancelledCount > 0 ? ` · ${cancelledCount} cancelled` : ''}
          </p>
        </div>
        <div className="actions">
          <Link className="btn primary" href={`/firm/${code}/vouchers/new?type=sales`}>
            + Sales (F8)
          </Link>
          <Link className="btn" href={`/firm/${code}/vouchers/new?type=purchase`}>
            + Purchase (F9)
          </Link>
          <Link className="btn" href={`/firm/${code}/vouchers/new?type=receipt`}>
            + Receipt (F6)
          </Link>
          <Link className="btn" href={`/firm/${code}/vouchers/new?type=payment`}>
            + Payment (F5)
          </Link>
        </div>
      </div>

      {error ? <div className="error-box">{error}</div> : null}

      <ReportNav code={code} active="/vouchers" />

      <nav className="chips" aria-label="Voucher type filter">
        <Link href={`/firm/${code}/vouchers`} className={!filter ? 'chip active' : 'chip'}>
          All
        </Link>
        {POSTING_TYPES.map((t) => (
          <Link
            key={t.type}
            href={`/firm/${code}/vouchers?type=${t.type}`}
            className={filter === t.type ? 'chip active' : 'chip'}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <div className="card empty">
          <p>
            No vouchers yet. {canWrite(user.role) ? 'Post the first one with the buttons above.' : 'Your role is read-only — ask your CA or an accountant to post vouchers.'}
          </p>
        </div>
      ) : (
        <div className="card">
          <table>
            <thead>
              <tr>
                <th>Voucher no</th>
                <th>Date</th>
                <th>Type</th>
                <th>Party</th>
                <th className="num">Taxable</th>
                <th className="num">GST</th>
                <th className="num">Total</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const gst = row.cgst + row.sgst + row.igst + row.cess;
                return (
                  <tr key={row.id}>
                    <td>
                      <Link href={`/firm/${code}/vouchers/${row.id}`}>{row.number}</Link>
                      {row.version > 1 ? <span className="small muted"> v{row.version}</span> : null}
                    </td>
                    <td>{formatDate(row.date)}</td>
                    <td>{VOUCHER_META[row.type as VoucherType]?.label ?? row.type}</td>
                    <td>{row.partyName ?? '—'}</td>
                    <td className="num">
                      {row.status === 'cancelled' ? <s>{formatAmount(row.subtotal)}</s> : formatAmount(row.subtotal)}
                    </td>
                    <td className="num">{gst > 0 && row.status !== 'cancelled' ? formatAmount(gst) : '—'}</td>
                    <td className="num strong">
                      {row.status === 'cancelled' ? <s>{formatAmount(row.total)}</s> : formatAmount(row.total)}
                    </td>
                    <td>
                      <span className={row.status === 'cancelled' ? 'badge warn' : 'badge ok'}>{row.status}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
