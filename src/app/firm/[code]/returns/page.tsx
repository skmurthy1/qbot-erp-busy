// GST Returns (blueprint ch26–ch28, prepare-and-export model): pick a tax period —
// monthly or QRMP quarterly — and see the GSTR-1 outward tables, the GSTR-3B
// summary, the HSN/SAC summary, the 12-month compliance calendar and the annual
// GSTR-9 working figures, all recomputed from posted vouchers on every load.
// Nothing is transmitted: the export buttons hand the CA a JSON/CSV working file
// to key into the GST portal.
import Link from 'next/link';
import { requireFirmAccess } from '@/lib/server/session';
import { canWrite } from '@/lib/domain/types';
import { buildReturnsBundle, loadReturnVouchers } from '@/lib/server/returnsService';
import { buildFilingView, loadFilingRows, loadSnapshotRows } from '@/lib/server/filingService';
import { FORM_LABEL, normalizeArn } from '@/lib/domain/returnSnapshot';
import { fyPeriods, isQuarterPeriod, resolvePeriod } from '@/lib/domain/gstFiling';
import { formatDate, formatDateTime, todayLocal } from '@/lib/domain/date';
import { formatAmount } from '@/lib/domain/money';
import { stateName } from '@/lib/domain/states';
import { recordFilingAction, reopenFilingAction, snapshotReturnAction } from '../actions';
import type { FilingMonth, FilingStatus } from '@/lib/domain/gstFiling';

const STATUS_BADGE: Record<FilingStatus, string> = {
  filed: 'ok',
  pending: 'warn',
  overdue: 'danger',
};

function num(value: number): string {
  return formatAmount(value);
}

/** One badge for the period: filed only when both returns have an ARN. */
function overallStatus(month: FilingMonth | null): FilingStatus {
  if (!month) return 'pending';
  if (month.gstr1 === 'filed' && month.gstr3b === 'filed') return 'filed';
  if (month.gstr1 === 'overdue' || month.gstr3b === 'overdue') return 'overdue';
  return 'pending';
}

export default async function ReturnsPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ period?: string; ok?: string; error?: string; form?: string; arn?: string }>;
}) {
  const { code } = await params;
  const { firm, user } = await requireFirmAccess(code);
  const query = await searchParams;
  const today = todayLocal();

  const vouchers = await loadReturnVouchers(firm.id);
  const fyStart = Number(today.slice(0, 4));
  const fallback = `${today.slice(0, 7)}`;
  const requested = query.period ?? fallback;
  const periodId = /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) || isQuarterPeriod(requested) ? requested : fallback;

  // The ARN register (§28.2) is what makes a calendar row read 'filed' instead of
  // 'pending' — it used to be an empty list, so nothing ever closed.
  const [snapshotRows, filingRows] = await Promise.all([
    loadSnapshotRows(firm.id),
    loadFilingRows(firm.id),
  ]);
  const evidence = buildFilingView(
    { ...firm },
    vouchers,
    periodId,
    snapshotRows,
    filingRows,
  );

  const bundle = buildReturnsBundle(
    {
      id: firm.id,
      name: firm.name,
      code: firm.code,
      gstin: firm.gstin,
      stateCode: firm.stateCode,
      isUtgst: firm.isUtgst,
    },
    vouchers,
    periodId,
    evidence.records,
    today,
  );
  const { gstr1, gstr3b, hsn, period, due, calendar, annual } = bundle;
  const monthRow = calendar.find((row) => row.period === periodId) ?? null;
  const quarterRows = period.quarterly
    ? calendar.filter((row) => period.months.includes(row.period))
    : [];
  const status = overallStatus(monthRow);
  const b2cLabel = firm.isUtgst ? 'UTGST' : 'SGST';

  // Reconciliation: rate table + zero-rated + non-taxable must equal the signed
  // invoice subtotal, otherwise a line has no taxability/HSN story.
  const outwardSubtotal = bundle.invoices
    .filter((row) => row.type === 'sales' || row.type === 'credit_note')
    .reduce((sum, row) => sum + (row.type === 'credit_note' ? -row.taxable : row.taxable), 0);
  const accounted =
    gstr1.taxable +
    gstr1.zeroRated.withLut.taxable +
    gstr1.zeroRated.withoutLut.taxable +
    gstr1.nonTaxable.taxable;
  const reconciles = Math.abs(Math.round((outwardSubtotal - accounted) * 100) / 100) < 0.01;
  const exportBase = `/api/firms/${code}/returns?period=${periodId}`;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>GST Returns</h1>
          <p className="muted">
            {firm.name} · {firm.gstin ?? 'GSTIN not captured'} · {stateName(firm.stateCode)} (
            {firm.stateCode})
            {firm.isUtgst ? ' · UTGST regime' : ''}
          </p>
        </div>
        <div className="actions">
          <a className="btn" href={`${exportBase}&format=json`} download>
            ⬇ Return JSON
          </a>
          <a className="btn" href={`${exportBase}&return=gstr1&format=csv`} download>
            ⬇ GSTR-1 CSV
          </a>
          <a className="btn" href={`${exportBase}&return=gstr3b&format=csv`} download>
            ⬇ GSTR-3B CSV
          </a>
          <a className="btn" href={`${exportBase}&return=hsn&format=csv`} download>
            ⬇ HSN CSV
          </a>
          <a className="btn" href={`${exportBase}&return=b2b&format=csv`} download>
            ⬇ Invoice CSV
          </a>
        </div>
      </div>

      <p className="error-box" style={{ marginBottom: 14 }}>
        Prepare-and-export: Nexora computes the figures and exports them; the return is filed on
        the GST portal by your CA. These are working totals, not an IRN/ARN-validated filing.
      </p>

      <div className="card" style={{ marginBottom: 14 }}>
        <form method="get" className="row-grid" style={{ maxWidth: 'none', alignItems: 'end' }}>
          <label>
            Tax period
            <input type="month" name="period" defaultValue={period.quarterly ? '' : periodId} />
          </label>
          <div>
            <button type="submit" className="primary">
              Apply
            </button>
          </div>
        </form>
        <div className="chips">
          <span className="small muted">FY {bundle.annual.fyLabel.replace('FY ', '')} months:</span>
          {fyPeriods(fyStart).map((month) => (
            <Link
              key={month}
              className={`chip${month === periodId ? ' active' : ''}`}
              href={`/firm/${code}/returns?period=${month}`}
            >
              {resolvePeriod(month).label}
            </Link>
          ))}
        </div>
        <div className="chips">
          <span className="small muted">QRMP quarters:</span>
          {[1, 2, 3, 4].map((quarter) => {
            const id = `${fyStart}-Q${quarter}`;
            return (
              <Link
                key={id}
                className={`chip${id === periodId ? ' active' : ''}`}
                href={`/firm/${code}/returns?period=${id}`}
              >
                {resolvePeriod(id).label}
              </Link>
            );
          })}
        </div>
      </div>

      <div className="cards">
        <div className="card">
          <div className="label">Period</div>
          <div className="value">{period.label}</div>
          <div className="small muted">
            {formatDate(period.from)} → {formatDate(period.to)}
          </div>
        </div>
        <div className="card">
          <div className="label">Outward taxable (Table 4)</div>
          <div className="value">₹{num(gstr1.taxable)}</div>
          <div className="small muted">
            {gstr1.invoiceCount} invoices · {gstr1.creditNoteCount} credit notes
          </div>
        </div>
        <div className="card">
          <div className="label">Output tax</div>
          <div className="value">₹{num(gstr1.totalTax)}</div>
          <div className="small muted">
            CGST {num(gstr1.cgst)} · {b2cLabel} {num(gstr1.sgst)} · IGST {num(gstr1.igst)} · Cess{' '}
            {num(gstr1.cess)}
          </div>
        </div>
        <div className="card">
          <div className="label">ITC claimed</div>
          <div className="value">₹{num(gstr3b.itc.total)}</div>
          <div className="small muted">
            {gstr3b.documents.purchases} purchases · {gstr3b.documents.debitNotes} debit notes
          </div>
        </div>
        <div className="card">
          <div className="label">Net payable</div>
          <div className="value" style={{ color: gstr3b.payable > 0 ? 'var(--danger)' : 'var(--ok)' }}>
            ₹{num(gstr3b.payable)}
          </div>
          <div className="small muted">
            {gstr3b.carriedForward > 0 ? `Credit carried forward ₹${num(gstr3b.carriedForward)}` : 'No credit carried forward'}
          </div>
        </div>
        <div className="card">
          <div className="label">Due dates</div>
          <div className="value">
            <span className={`badge ${STATUS_BADGE[status]}`}>{status}</span>
          </div>
          <div className="small muted">
            GSTR-1 {formatDate(due.gstr1)} · 3B {formatDate(due.gstr3b)}
          </div>
        </div>
      </div>

      {query.error ? <div className="error-box">{query.error}</div> : null}
      {query.ok ? <div className="ok-box">{query.ok}</div> : null}

      <h2>Filing evidence — {period.label}</h2>
      <div className="card">
        <div className="row-grid" style={{ maxWidth: 'none' }}>
          <div>
            <div className="label">Register state</div>
            <div>
              {evidence.periodClosed ? (
                <span className="badge ok">filed</span>
              ) : evidence.filedForms.length ? (
                <span className="badge warn">part filed</span>
              ) : evidence.latest ? (
                <span className="badge warn">exported, not filed</span>
              ) : (
                <span className="badge">not exported yet</span>
              )}
            </div>
          </div>
          <div>
            <div className="label">ARNs on record</div>
            <div className="small">
              {evidence.filings.filter((row) => row.status === 'filed').length
                ? evidence.filings
                    .filter((row) => row.status === 'filed')
                    .map((row) => `${FORM_LABEL[row.form] ?? row.form} ${row.arn}`)
                    .join(' · ')
                : 'none — the calendar keeps this period open until an ARN is recorded'}
            </div>
          </div>
          <div>
            <div className="label">Snapshots</div>
            <div className="small">
              {evidence.snapshots.length
                ? `${evidence.snapshots.length} for ${periodId} · latest ${formatDateTime(evidence.latest!.createdAt)}`
                : 'none yet'}
            </div>
          </div>
          <div>
            <div className="label">Books vs last export</div>
            <div className="small">
              {evidence.latest
                ? evidence.drift
                  ? `moved ₹${num(evidence.latest.variance)} since snapshot #${evidence.latest.sequence}`
                  : 'identical — the export still describes the ledger'
                : 'no export to compare'}
            </div>
          </div>
        </div>

        {evidence.latest && evidence.latest.delta.length > 0 ? (
          <div className="error-box" style={{ marginTop: 10 }}>
            The books changed after the figures were frozen. Anything filed from snapshot #
            {evidence.latest.sequence} does not match these screens:
            <table style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th>Figure</th>
                  <th className="num">In the snapshot</th>
                  <th className="num">In the books now</th>
                  <th className="num">Movement</th>
                </tr>
              </thead>
              <tbody>
                {evidence.latest.delta.map((row) => (
                  <tr key={row.key}>
                    <td>{row.label}</td>
                    <td className="num">{row.kind === 'money' ? num(row.before) : row.before}</td>
                    <td className="num">{row.kind === 'money' ? num(row.after) : row.after}</td>
                    <td className="num strong">
                      {row.kind === 'money' ? `${row.diff > 0 ? '+' : '−'}${num(Math.abs(row.diff))}` : row.diff}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="small" style={{ marginTop: 6 }}>
              Snapshot the figures again and file the amended return (GSTR-1A / the next period’s
              Table 9B) — do not key these screens into a period that already has an ARN.
            </p>
          </div>
        ) : null}

        {canWrite(user.role) ? (
          <form action={snapshotReturnAction} className="row-grid" style={{ maxWidth: 'none', alignItems: 'end', marginTop: 12 }}>
            <input type="hidden" name="code" value={code} />
            <input type="hidden" name="period" value={periodId} />
            <label>
              Note on this export (optional)
              <input name="note" placeholder={`e.g. sent to ${firm.name} for approval`} />
            </label>
            <div>
              <button type="submit" className="primary">
                Snapshot these figures
              </button>
            </div>
          </form>
        ) : (
          <p className="small muted">
            Your role is read-only — snapshotting and ARN capture are done by the CA or the accountant.
          </p>
        )}

        <table style={{ marginTop: 12 }}>
          <thead>
            <tr>
              <th>#</th>
              <th>Exported</th>
              <th>Book hash (sha256)</th>
              <th className="num">Docs</th>
              <th className="num">Taxable</th>
              <th className="num">Payable</th>
              <th>Books now</th>
              <th>ARN</th>
            </tr>
          </thead>
          <tbody>
            {evidence.snapshots.map((snap) => (
              <tr key={snap.id}>
                <td>{snap.sequence}</td>
                <td className="small">
                  {formatDateTime(snap.createdAt)}
                  {snap.note ? <span className="muted"> · {snap.note}</span> : null}
                </td>
                <td className="small">{snap.bookHash.slice(0, 16)}…</td>
                <td className="num">{snap.stored.documents}</td>
                <td className="num">{num(snap.stored.taxable)}</td>
                <td className="num">{num(snap.stored.payable)}</td>
                <td>
                  {snap.delta.length === 0 ? (
                    <span className="badge ok">unchanged</span>
                  ) : (
                    <span className="badge warn">₹{num(snap.variance)} moved</span>
                  )}
                </td>
                <td className="small">
                  {snap.filings.length
                    ? snap.filings
                        .map((row) => `${FORM_LABEL[row.form] ?? row.form} ${row.arn}${row.status === 'reopened' ? ' (reopened)' : ''}`)
                        .join(' · ')
                    : '—'}
                </td>
              </tr>
            ))}
            {evidence.snapshots.length === 0 ? (
              <tr>
                <td colSpan={8} className="empty">
                  Nothing exported for {periodId} yet. The JSON/CSV download above is the working file; a
                  snapshot is the retained copy that an ARN can be tied to (§28.3).
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>

        <h3 style={{ marginTop: 14 }}>Record an ARN</h3>
        <p className="small muted">
          Type the acknowledgement number the portal prints after filing (15 characters, e.g. 07022600004224A).
          Nexora checks the shape and links it to the latest snapshot — it never talks to GSTN, so this row is a
          named human assertion with an artefact behind it.
        </p>
        <div className="grid2" style={{ marginTop: 8 }}>
          {(['gstr1', 'gstr3b', 'gstr9'] as const).map((form) => {
            const existing = evidence.filings.find((row) => row.form === form);
            const alreadyFiled = existing?.status === 'filed';
            return (
              <div className="card" key={form}>
                <div className="label">{FORM_LABEL[form]}</div>
                {!evidence.latest ? (
                  <p className="small muted">Snapshot the {periodId} figures first.</p>
                ) : alreadyFiled && canWrite(user.role) ? (
                  <form action={reopenFilingAction}>
                    <input type="hidden" name="code" value={code} />
                    <input type="hidden" name="period" value={periodId} />
                    <input type="hidden" name="filingId" value={existing!.id} />
                    <label>
                      Undo “filed” — reason is mandatory
                      <input name="reason" minLength={5} required placeholder="e.g. ARN was for the wrong period" />
                    </label>
                    <p className="small muted" style={{ marginTop: 6 }}>
                      Filed {formatDate(existing!.filedOn)} · ARN {existing!.arn} · liability ₹{num(existing!.liability)}
                      {existing!.isNil ? ' · nil' : ''}
                      {existing!.remarks ? ` · ${existing!.remarks}` : ''}
                    </p>
                    <button type="submit" className="danger" style={{ marginTop: 6 }}>
                      Undo filed
                    </button>
                  </form>
                ) : alreadyFiled ? (
                  <p className="small">
                    Filed {formatDate(existing!.filedOn)} · ARN {existing!.arn} · liability ₹{num(existing!.liability)}
                  </p>
                ) : canWrite(user.role) ? (
                  <form action={recordFilingAction}>
                    <input type="hidden" name="code" value={code} />
                    <input type="hidden" name="period" value={periodId} />
                    <input type="hidden" name="form" value={form} />
                    <label>
                      ARN
                      <input
                        name="arn"
                        defaultValue={query.form === form && query.arn ? normalizeArn(query.arn) : ''}
                        placeholder="15 characters from the acknowledgement"
                        required
                      />
                    </label>
                    <label>
                      Filed on
                      <input type="date" name="filedOn" defaultValue={today} required />
                    </label>
                    <div className="row-grid" style={{ maxWidth: 'none' }}>
                      <label>
                        Liability filed (₹)
                        <input
                          name="liability"
                          type="number"
                          step="0.01"
                          defaultValue={evidence.latest.stored.payable.toFixed(2)}
                        />
                      </label>
                      <label className="small" style={{ alignSelf: 'center' }}>
                        <input name="isNil" type="checkbox" /> Nil return
                      </label>
                    </div>
                    <label>
                      Remarks
                      <input name="remarks" placeholder="e.g. paid by challan 01234, CTR 00098" />
                    </label>
                    <button type="submit" className="primary" style={{ marginTop: 8 }}>
                      Mark {FORM_LABEL[form]} as filed
                    </button>
                    {existing ? (
                      <p className="small muted" style={{ marginTop: 6 }}>
                        A previous ARN ({existing.arn}) was reopened{' '}
                        {existing.reopenedAt ? `on ${formatDate(existing.reopenedAt)}` : '— the reopen was recorded before dates were kept'}.
                        Recording again replaces the live status and keeps both events in the audit trail.
                      </p>
                    ) : null}
                  </form>
                ) : null}
              </div>
            );
          })}
        </div>

        {evidence.history.filter((row) => row.period !== periodId).length ? (
          <>
            <h3 style={{ marginTop: 14 }}>Other periods</h3>
            <table>
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Return</th>
                  <th>ARN</th>
                  <th>Filed on</th>
                  <th className="num">Liability</th>
                  <th>Status</th>
                  <th>Remarks</th>
                </tr>
              </thead>
              <tbody>
                {evidence.history
                  .filter((row) => row.period !== periodId)
                  .map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link href={`/firm/${code}/returns?period=${row.period}`}>{row.period}</Link>
                      </td>
                      <td>{FORM_LABEL[row.form] ?? row.form}</td>
                      <td className="small">{row.arn}</td>
                      <td className="small">{formatDate(row.filedOn)}</td>
                      <td className="num">{num(row.liability)}</td>
                      <td>
                        <span className={row.status === 'filed' ? 'badge ok' : 'badge warn'}>{row.status}</span>
                        {row.isNil ? <span className="small muted"> nil</span> : null}
                      </td>
                      <td className="small muted">{row.reopenReason ?? row.remarks ?? '—'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </>
        ) : null}
      </div>

      <h2>GSTR-1 — outward supplies</h2>
      <div className="grid2">
        <div className="card">
          <table>
            <thead>
              <tr>
                <th>Section</th>
                <th>Table</th>
                <th className="num">Docs</th>
                <th className="num">Taxable</th>
                <th className="num">Tax</th>
              </tr>
            </thead>
            <tbody>
              {gstr1.sections.map((row) => (
                <tr key={row.key}>
                  <td>{row.label}</td>
                  <td className="small muted">{row.table}</td>
                  <td className="num">{row.documents}</td>
                  <td className="num">{num(row.taxable)}</td>
                  <td className="num">{num(row.total)}</td>
                </tr>
              ))}
              <tr>
                <td>Zero-rated with LUT</td>
                <td className="small muted">6A</td>
                <td className="num">{gstr1.zeroRated.withLut.documents}</td>
                <td className="num">{num(gstr1.zeroRated.withLut.taxable)}</td>
                <td className="num">0.00</td>
              </tr>
              <tr>
                <td>Zero-rated without LUT</td>
                <td className="small muted">5</td>
                <td className="num">{gstr1.zeroRated.withoutLut.documents}</td>
                <td className="num">{num(gstr1.zeroRated.withoutLut.taxable)}</td>
                <td className="num">{num(gstr1.zeroRated.withoutLut.igst ?? 0)}</td>
              </tr>
              <tr>
                <td>Nil-rated / exempt / non-GST</td>
                <td className="small muted">7</td>
                <td className="num">{gstr1.nonTaxable.documents}</td>
                <td className="num">{num(gstr1.nonTaxable.taxable)}</td>
                <td className="num">0.00</td>
              </tr>
            </tbody>
          </table>
          {reconciles ? (
            <p className="ok-box">
              Tables add up to ₹{num(outwardSubtotal)} of outward document value.
            </p>
          ) : (
            <p className="error-box">
              Tables total ₹{num(accounted)} against ₹{num(outwardSubtotal)} of documents — check
              line taxability codes.
            </p>
          )}
        </div>
        <div className="card">
          <table>
            <thead>
              <tr>
                <th>Rate</th>
                <th className="num">Taxable</th>
                <th className="num">CGST</th>
                <th className="num">{b2cLabel}</th>
                <th className="num">IGST</th>
                <th className="num">Cess</th>
                <th className="num">Tax</th>
              </tr>
            </thead>
            <tbody>
              {gstr1.rates.map((row) => (
                <tr key={row.rate}>
                  <td>{row.rate}%</td>
                  <td className="num">{num(row.taxable)}</td>
                  <td className="num">{num(row.cgst)}</td>
                  <td className="num">{num(row.sgst)}</td>
                  <td className="num">{num(row.igst)}</td>
                  <td className="num">{num(row.cess)}</td>
                  <td className="num">{num(row.tax)}</td>
                </tr>
              ))}
              {gstr1.rates.length === 0 ? (
                <tr>
                  <td colSpan={7} className="empty">
                    No taxable outward supplies in this period.
                  </td>
                </tr>
              ) : null}
            </tbody>
            <tfoot>
              <tr className="strong">
                <td>Total</td>
                <td className="num">{num(gstr1.taxable)}</td>
                <td className="num">{num(gstr1.cgst)}</td>
                <td className="num">{num(gstr1.sgst)}</td>
                <td className="num">{num(gstr1.igst)}</td>
                <td className="num">{num(gstr1.cess)}</td>
                <td className="num">{num(gstr1.totalTax)}</td>
              </tr>
            </tfoot>
          </table>
          <table style={{ marginTop: 10 }}>
            <thead>
              <tr>
                <th>Document series (Table 10/11)</th>
                <th>From</th>
                <th>To</th>
                <th className="num">Count</th>
                <th className="num">Cancelled</th>
                <th className="num">Net value</th>
              </tr>
            </thead>
            <tbody>
              {bundle.documents.map((row) => (
                <tr key={row.kind}>
                  <td>{row.label}</td>
                  <td className="small">{row.fromNumber}</td>
                  <td className="small">{row.toNumber}</td>
                  <td className="num">{row.count}</td>
                  <td className="num">{row.cancelledCount > 0 ? row.cancelledCount : '—'}</td>
                  <td className="num">{num(row.netValue)}</td>
                </tr>
              ))}
              {bundle.documents.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty">
                    No outward documents in this period.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      <h2>GSTR-3B — summary for {period.label}</h2>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Table</th>
              <th>Details</th>
              <th className="num">Taxable</th>
              <th className="num">CGST</th>
              <th className="num">{b2cLabel}</th>
              <th className="num">IGST</th>
              <th className="num">Cess</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>3.1(a)</td>
              <td>Outward taxable (other than zero rated, nil rated, exempt)</td>
              <td className="num">{num(gstr3b.outwardTaxable)}</td>
              <td className="num">{num(gstr3b.outward.cgst)}</td>
              <td className="num">{num(gstr3b.outward.sgst)}</td>
              <td className="num">{num(gstr3b.outward.igst)}</td>
              <td className="num">{num(gstr3b.outward.cess)}</td>
              <td className="num">{num(gstr3b.outward.total)}</td>
            </tr>
            <tr>
              <td>3.1(b)</td>
              <td>Zero-rated outward (exports / SEZ)</td>
              <td className="num">{num(gstr3b.zeroRatedTaxable)}</td>
              <td className="num">0.00</td>
              <td className="num">0.00</td>
              <td className="num">0.00</td>
              <td className="num">0.00</td>
              <td className="num">0.00</td>
            </tr>
            <tr>
              <td>4 / 5</td>
              <td>Inward supplies — taxable value (purchases − debit notes)</td>
              <td className="num">{num(gstr3b.inwardTaxable)}</td>
              <td className="num" colSpan={5}>
                —
              </td>
            </tr>
            <tr>
              <td>3.1(d)</td>
              <td>Nil rated / exempt / non-GST outward</td>
              <td className="num">{num(gstr3b.exemptNil)}</td>
              <td className="num" colSpan={5}>
                —
              </td>
            </tr>
            <tr>
              <td>6</td>
              <td>Liability on inward supplies attracting RCM (paid by challan)</td>
              <td className="num">—</td>
              <td className="num">{num(gstr3b.rcm.cgst)}</td>
              <td className="num">{num(gstr3b.rcm.sgst)}</td>
              <td className="num">{num(gstr3b.rcm.igst)}</td>
              <td className="num">{num(gstr3b.rcm.cess)}</td>
              <td className="num">{num(gstr3b.payableRcm)}</td>
            </tr>
            <tr>
              <td>6.1</td>
              <td>Net ITC available — claim here (R1 has no RCM flag, so purchase credit is ordinary input tax, not Table 4 RCM)</td>
              <td className="num">—</td>
              <td className="num">{num(gstr3b.itc.cgst)}</td>
              <td className="num">{num(gstr3b.itc.sgst)}</td>
              <td className="num">{num(gstr3b.itc.igst)}</td>
              <td className="num">{num(gstr3b.itc.cess)}</td>
              <td className="num">{num(gstr3b.itc.total)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr className="strong">
              <td colSpan={2}>Net tax payable after set-off</td>
              <td className="num">—</td>
              <td className="num">{num(gstr3b.net.cgst)}</td>
              <td className="num">{num(gstr3b.net.sgst)}</td>
              <td className="num">{num(gstr3b.net.igst)}</td>
              <td className="num">{num(gstr3b.net.cess)}</td>
              <td className="num">{num(gstr3b.payable)}</td>
            </tr>
            <tr>
              <td colSpan={7}>Credit carried forward to the next period</td>
              <td className="num">{num(gstr3b.carriedForward)}</td>
            </tr>
          </tfoot>
        </table>
        <p className="small muted">
          Set-off follows Rule 88A: IGST credit first (IGST → CGST → {b2cLabel}), then CGST credit
          (CGST{firm.isUtgst ? '' : ' → SGST'}), then {b2cLabel} credit, then surplus cess credit.
          {gstr3b.setOffSteps.length > 0 ? (
            <>
              {' '}
              This period: {gstr3b.setOffSteps.join('; ')}. Credit left: CGST{' '}
              {num(gstr3b.creditsLeft.cgst)} · {b2cLabel} {num(gstr3b.creditsLeft.sgst)} · IGST{' '}
              {num(gstr3b.creditsLeft.igst)} · Cess {num(gstr3b.creditsLeft.cess)}.
            </>
          ) : (
            ' No credit was consumed in this period.'
          )}
        </p>
        {gstr3b.cashDue && (
          <p className="small">
            <span className="badge warn">Cash due</span> {gstr3b.cashDue}
          </p>
        )}
      </div>

      <h2>HSN / SAC summary ({b2cLabel === 'UTGST' ? 'CGST + UTGST' : 'CGST + SGST'} / IGST)</h2>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>HSN / SAC</th>
              <th>Description</th>
              <th>UQC</th>
              <th className="num">Qty</th>
              <th className="num">Rate</th>
              <th className="num">Taxable</th>
              <th className="num">CGST</th>
              <th className="num">{b2cLabel}</th>
              <th className="num">IGST</th>
              <th className="num">Cess</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {hsn.rows.map((row) => (
              <tr key={`${row.hsn}|${row.rate}`}>
                <td>{row.hsn}</td>
                <td className="small">{row.description}</td>
                <td className="small">{row.uqc}</td>
                <td className="num">{row.quantity}</td>
                <td className="num">{row.rate}%</td>
                <td className="num">{num(row.taxable)}</td>
                <td className="num">{num(row.cgst)}</td>
                <td className="num">{num(row.sgst)}</td>
                <td className="num">{num(row.igst)}</td>
                <td className="num">{num(row.cess)}</td>
                <td className="num">{num(row.total)}</td>
              </tr>
            ))}
            {hsn.rows.length === 0 ? (
              <tr>
                <td colSpan={11} className="empty">
                  No outward stock lines in this period.
                </td>
              </tr>
            ) : null}
          </tbody>
          <tfoot>
            <tr className="strong">
              <td colSpan={5}>Total</td>
              <td className="num">{num(hsn.taxable)}</td>
              <td className="num">{num(hsn.cgst)}</td>
              <td className="num">{num(hsn.sgst)}</td>
              <td className="num">{num(hsn.igst)}</td>
              <td className="num">{num(hsn.cess)}</td>
              <td className="num">{num(hsn.total)}</td>
            </tr>
          </tfoot>
        </table>
        <p className="small muted">
          HSN-wise turnover governs the turnover-classification requirement (₹5 crore+ and the
          notified sectors): 6-digit HSN for goods, 6-digit SAC for services.
        </p>
      </div>

      <h2>Compliance calendar — {annual.fyLabel}</h2>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Period</th>
              <th>GSTR-1 due</th>
              <th>Status</th>
              <th>3B due</th>
              <th>Status</th>
              <th className="num">Taxable</th>
              <th className="num">Output tax</th>
              <th className="num">Zero-rated</th>
              <th className="num">RCM</th>
            </tr>
          </thead>
          <tbody>
            {calendar.map((row) => (
              <tr key={row.period}>
                <td>
                  <Link href={`/firm/${code}/returns?period=${row.period}`}>{row.label}</Link>
                </td>
                <td className="small">{formatDate(row.gstr1Due)}</td>
                <td>
                  <span className={`badge ${STATUS_BADGE[row.gstr1]}`}>{row.gstr1}</span>
                </td>
                <td className="small">{formatDate(row.gstr3bDue)}</td>
                <td>
                  <span className={`badge ${STATUS_BADGE[row.gstr3b]}`}>{row.gstr3b}</span>
                </td>
                <td className="num">{num(row.liability.taxable)}</td>
                <td className="num">{num(row.liability.total)}</td>
                <td className="num">{num(row.zeroRated.taxable)}</td>
                <td className="num">{num(row.rcmLiability)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="strong">
              <td colSpan={5}>Annual (GSTR-9 working)</td>
              <td className="num">{num(annual.outward.taxable)}</td>
              <td className="num">{num(annual.outward.total + annual.creditNotes.total)}</td>
              <td className="num">{num(annual.zeroRated.taxable)}</td>
              <td className="num">{num(annual.rcmLiability)}</td>
            </tr>
          </tfoot>
        </table>
        <div className="row-grid" style={{ maxWidth: 'none', marginTop: 10 }}>
          <div className="card">
            <div className="label">ITC taken (FY)</div>
            <div className="value">₹{num(annual.itc.total)}</div>
          </div>
          <div className="card">
            <div className="label">Net payable (FY)</div>
            <div className="value">₹{num(annual.netPayable)}</div>
          </div>
          <div className="card">
            <div className="label">Credit carried forward</div>
            <div className="value">₹{num(annual.carriedForward)}</div>
          </div>
          <div className="card">
            <div className="label">Nil / exempt (FY)</div>
            <div className="value">₹{num(annual.nonTaxableTaxable)}</div>
          </div>
          <div className="card">
            <div className="label">Documents</div>
            <div className="value">{annual.documents}</div>
          </div>
        </div>
        {quarterRows.length > 0 ? (
          <p className="small muted">
            Quarterly view totals {quarterRows.length} months: output tax{' '}
            ₹{num(quarterRows.reduce((sum, row) => sum + row.liability.total, 0))}. Under QRMP the
            monthly 3B payment (Feb/May/Aug for the quarter's second and third months) is separate.
          </p>
        ) : null}
      </div>

      <h2>Invoice workings — {period.label}</h2>
      <p className="small muted">
        Every document behind the tables above. The CSV export carries all{' '}
        {bundle.invoices.length} rows; the screen shows the first 40.
      </p>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Type</th>
              <th>Number</th>
              <th>Date</th>
              <th>Party</th>
              <th>GSTIN</th>
              <th>POS</th>
              <th className="num">Taxable</th>
              <th className="num">CGST</th>
              <th className="num">{b2cLabel}</th>
              <th className="num">IGST</th>
              <th className="num">Cess</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {bundle.invoices.slice(0, 40).map((row) => (
              <tr key={`${row.type}-${row.number}`}>
                <td className="small">{row.type.replace('_', ' ')}</td>
                <td className="small">{row.number}</td>
                <td className="small">{formatDate(row.date)}</td>
                <td>{row.partyName ?? '—'}</td>
                <td className="small">{row.partyGstin ?? '—'}</td>
                <td className="small">{row.placeOfSupplyCode || '—'}</td>
                <td className="num">{num(row.taxable)}</td>
                <td className="num">{num(row.cgst)}</td>
                <td className="num">{num(row.sgst)}</td>
                <td className="num">{num(row.igst)}</td>
                <td className="num">{num(row.cess)}</td>
                <td className="num">{num(row.total)}</td>
              </tr>
            ))}
            {bundle.invoices.length === 0 ? (
              <tr>
                <td colSpan={12} className="empty">
                  Nothing posted in this period.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <h2>What to check before filing</h2>
      <div className="card">
        <ul className="small">
          {bundle.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
          <li>
            Match Table 4 to the trial balance Sales accounts and the HSN total to stock-outward
            value — see <Link href={`/firm/${code}/reports?from=${period.from}&to=${period.to}`}>Reports</Link>.
          </li>
          <li>
            GSTR-2B eligibility and Rule 42/43 ITC reversals are an R3 step; do not claim credit
            here without checking 2B.
          </li>
        </ul>
      </div>
    </div>
  );
}
