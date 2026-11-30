// Voucher view — print-friendly artefact (blueprint ch34: the printed invoice
// is an output of the stored voucher, never recomputed) plus the derived
// double-entry postings for drill-through verification.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { items, postings, units, users, voucherLines, vouchers } from '@/db/schema';
import { requireFirmAccess } from '@/lib/server/session';
import { VOUCHER_META, canWrite, type VoucherType } from '@/lib/domain/types';
import { formatDate, formatDateTime } from '@/lib/domain/date';
import { formatAmount, formatINRDecimal } from '@/lib/domain/money';
import { amountInWords } from '@/lib/domain/gst';
import { cancelVoucherAction } from '../../actions';

const GROUP_LABEL: Record<string, string> = {
  debtor: 'Sundry debtors',
  creditor: 'Sundry creditors',
  sales: 'Sales accounts',
  purchase: 'Purchase accounts',
  cash: 'Cash-in-hand',
  bank: 'Bank accounts',
  gst: 'Duties & taxes',
  expense: 'Indirect expenses',
  income: 'Other income',
  asset: 'Fixed assets',
  liability: 'Current liabilities',
  capital: 'Capital account',
  stock: 'Stock-in-hand',
};

export default async function VoucherViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string; id: string }>;
  searchParams: Promise<{ created?: string; altered?: string; cancelled?: string; error?: string }>;
}) {
  const { code, id } = await params;
  const { created, altered, cancelled, error } = await searchParams;
  const { user, firm } = await requireFirmAccess(code);
  const voucherId = Number(id);
  if (!Number.isInteger(voucherId) || voucherId <= 0) notFound();

  const [voucher] = await db
    .select()
    .from(vouchers)
    .where(and(eq(vouchers.id, voucherId), eq(vouchers.clientFirmId, firm.id)));
  if (!voucher) notFound();

  const lines = await db
    .select({
      seq: voucherLines.seq,
      itemName: items.name,
      ledgerName: voucherLines.ledgerName,
      description: voucherLines.description,
      quantity: voucherLines.quantity,
      unitName: units.name,
      rate: voucherLines.rate,
      taxable: voucherLines.taxable,
      gstRate: voucherLines.gstRate,
      cessRate: voucherLines.cessRate,
      taxability: voucherLines.taxability,
    })
    .from(voucherLines)
    .leftJoin(items, eq(items.id, voucherLines.itemId))
    .leftJoin(units, eq(units.id, voucherLines.unitId))
    .where(eq(voucherLines.voucherId, voucher.id))
    .orderBy(asc(voucherLines.seq));

  const postingRows = await db
    .select({
      ledgerName: postings.ledgerName,
      ledgerGroup: postings.ledgerGroup,
      debit: postings.debit,
      credit: postings.credit,
    })
    .from(postings)
    .where(eq(postings.voucherId, voucher.id))
    .orderBy(asc(postings.id));

  const meta = VOUCHER_META[voucher.type as VoucherType];
  const gstTotal = voucher.cgst + voucher.sgst + voucher.igst + voucher.cess;
  const debitSum = postingRows.reduce((sum, p) => sum + p.debit, 0);
  const creditSum = postingRows.reduce((sum, p) => sum + p.credit, 0);
  const balanced = Math.abs(debitSum - creditSum) < 0.005;
  const isCancelled = voucher.status === 'cancelled';

  const actorIds = [voucher.createdByUserId, voucher.alteredByUserId, voucher.cancelledByUserId].filter(
    (value): value is number => typeof value === 'number',
  );
  const actorRows = actorIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, actorIds))
    : [];
  const actorName = (value?: number | null) =>
    value == null ? null : (actorRows.find((row) => row.id === value)?.name ?? null);
  const editable = canWrite(user.role) && !isCancelled;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>
            {meta?.label ?? voucher.type} {voucher.number}
          </h1>
          <p className="muted">
            {formatDate(voucher.date)} · FY {voucher.fyLabel} · version {voucher.version} · created{' '}
            {formatDateTime(voucher.createdAt)}
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`/firm/${code}/vouchers`}>
            ← Day book
          </Link>
          {editable ? (
            <Link className="btn primary" href={`/firm/${code}/vouchers/${voucher.id}/edit`}>
              Alter (with reason)
            </Link>
          ) : null}
          {canWriteLink(code, user.role)}
        </div>
      </div>

      {error ? <div className="error-box">{error}</div> : null}
      {created ? <div className="ok-box">Voucher {voucher.number} saved and posted to the books.</div> : null}
      {altered ? (
        <div className="ok-box">
          Voucher {voucher.number} re-posted as version {voucher.version}. The change is in the audit trail.
        </div>
      ) : null}
      {cancelled ? (
        <div className="ok-box">
          Voucher {voucher.number} cancelled. Its journals are out of the books; the document still counts in the
          series for GSTR-1 Table 10.
        </div>
      ) : null}
      {isCancelled ? (
        <div className="error-box">
          Cancelled — {voucher.cancelReason}
          {voucher.cancelledAt ? ` · ${formatDateTime(voucher.cancelledAt)}` : ''}
          {actorName(voucher.cancelledByUserId) ? ` by ${actorName(voucher.cancelledByUserId)}` : ''}
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="row-grid" style={{ maxWidth: 'none' }}>
          <div>
            <div className="label">Party</div>
            <div className="strong">{voucher.partyName ?? '—'}</div>
          </div>
          <div>
            <div className="label">Place of supply</div>
            <div>
              {voucher.placeOfSupplyCode ?? '—'} ·{' '}
              {voucher.supplyType === 'intra' ? 'Intra-state' : voucher.supplyType === 'inter' ? 'Inter-state' : '—'}
            </div>
          </div>
          <div>
            <div className="label">Reference</div>
            <div>{voucher.refNumber ?? '—'}</div>
          </div>
          <div>
            <div className="label">Status</div>
            <div>
              <span className={isCancelled ? 'badge warn' : 'badge ok'}>{voucher.status}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Item / ledger</th>
              <th>Qty</th>
              <th className="num">Rate</th>
              <th className="num">Taxable</th>
              <th className="num">GST%</th>
              <th className="num">Cess%</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.seq}>
                <td>{line.seq}</td>
                <td>{line.itemName ?? line.ledgerName}</td>
                <td>
                  {line.quantity != null ? `${line.quantity}${line.unitName ? ` ${line.unitName}` : ''}` : '—'}
                </td>
                <td className="num">{line.rate != null ? formatAmount(line.rate) : '—'}</td>
                <td className="num">{formatAmount(line.taxable)}</td>
                <td className="num">{line.gstRate > 0 ? `${line.gstRate}%` : line.itemName ? line.taxability : '—'}</td>
                <td className="num">{line.cessRate > 0 ? `${line.cessRate}%` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="total-strip">
        <span>
          Taxable <strong>{formatAmount(voucher.subtotal)}</strong>
        </span>
        {voucher.cgst > 0 ? (
          <span>
            CGST <strong>{formatAmount(voucher.cgst)}</strong>
          </span>
        ) : null}
        {voucher.sgst > 0 ? (
          <span>
            SGST/UTGST <strong>{formatAmount(voucher.sgst)}</strong>
          </span>
        ) : null}
        {voucher.igst > 0 ? (
          <span>
            IGST <strong>{formatAmount(voucher.igst)}</strong>
          </span>
        ) : null}
        {voucher.cess > 0 ? (
          <span>
            Cess <strong>{formatAmount(voucher.cess)}</strong>
          </span>
        ) : null}
        {voucher.roundOff !== 0 ? (
          <span>
            Round off <strong>{formatAmount(voucher.roundOff)}</strong>
          </span>
        ) : null}
        <span className="grand">Total ₹{formatAmount(voucher.total)}</span>
      </div>
      <p className="small muted" style={{ textAlign: 'right' }}>
        {amountInWords(voucher.total)}
      </p>

      <h2>Double entry</h2>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Ledger</th>
              <th>Group</th>
              <th className="num">Debit</th>
              <th className="num">Credit</th>
            </tr>
          </thead>
          <tbody>
            {postingRows.map((p, index) => (
              <tr key={index}>
                <td>{p.ledgerName}</td>
                <td className="small muted">{GROUP_LABEL[p.ledgerGroup] ?? p.ledgerGroup}</td>
                <td className="num">{p.debit > 0 ? formatAmount(p.debit) : '—'}</td>
                <td className="num">{p.credit > 0 ? formatAmount(p.credit) : '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>Total</td>
              <td className="num">{formatAmount(debitSum)}</td>
              <td className="num">{formatAmount(creditSum)}</td>
            </tr>
          </tfoot>
        </table>
        {!balanced && postingRows.length > 0 ? (
          <p className="error-box">This voucher is not balanced — ledger statement will not reconcile. Report it to your CA.</p>
        ) : null}
        {isCancelled ? (
          <p className="small muted">
            The journals were removed on cancellation. The line detail above stays as the evidence for the audit
            trail and for GSTR-1 Table 10 (cancelled documents).
          </p>
        ) : null}
      </div>

      {voucher.narration ? (
        <p className="muted" style={{ marginTop: 10 }}>
          <strong>Narration:</strong> {voucher.narration}
        </p>
      ) : null}

      {!isCancelled ? (
        <p className="small muted" style={{ marginTop: 16 }}>
          GST booked on this voucher: {formatINRDecimal(gstTotal)}
        </p>
      ) : null}

      <h2>Lifecycle</h2>
      <div className="card">
        <div className="row-grid" style={{ maxWidth: 'none' }}>
          <div>
            <div className="label">Created</div>
            <div className="small">
              {formatDateTime(voucher.createdAt)}
              {actorName(voucher.createdByUserId) ? ` by ${actorName(voucher.createdByUserId)}` : ''}
            </div>
          </div>
          <div>
            <div className="label">Version</div>
            <div className="strong">{voucher.version}</div>
          </div>
          <div>
            <div className="label">Last altered</div>
            <div className="small">
              {voucher.alteredAt
                ? `${formatDateTime(voucher.alteredAt)}${
                    actorName(voucher.alteredByUserId) ? ` by ${actorName(voucher.alteredByUserId)}` : ''
                  }`
                : 'Never'}
            </div>
          </div>
          <div>
            <div className="label">{isCancelled ? 'Cancellation reason' : 'Reason on record'}</div>
            <div className="small">
              {isCancelled
                ? (voucher.cancelReason ?? '—')
                : (voucher.alterReason ?? '—')}
            </div>
          </div>
        </div>
        {voucher.alterReason && !isCancelled ? (
          <p className="small muted" style={{ marginTop: 8 }}>
            Earlier versions are in the audit trail (hash-chained) — every alteration stores its own before/after
            figures.
          </p>
        ) : null}
      </div>

      {editable ? (
        <form action={cancelVoucherAction} className="card">
          <input type="hidden" name="code" value={code} />
          <input type="hidden" name="voucherId" value={voucher.id} />
          <label>
            Delete / cancel this voucher — reason is mandatory
            <input
              name="reason"
              minLength={5}
              required
              placeholder="e.g. issued to the wrong party; correct invoice posted as SAL/…/0012"
            />
          </label>
          <div className="actions" style={{ marginTop: 8 }}>
            <button type="submit" className="danger">
              Cancel voucher
            </button>
            <span className="small muted" style={{ alignSelf: 'center' }}>
              Removes the journals, keeps the document in the series. Undo is not available — re-enter the voucher
              instead.
            </span>
          </div>
        </form>
      ) : null}
    </div>
  );
}

function canWriteLink(code: string, role: string) {
  // viewers get no "new voucher" shortcut; write roles do
  return role === 'firm_viewer' ? null : (
    <Link className="btn primary" href={`/firm/${code}/vouchers/new`}>
      + New voucher
    </Link>
  );
}
