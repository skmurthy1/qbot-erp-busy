// Reports (blueprint ch22/23, R1 slice): trial balance, P&L, balance sheet,
// ratios, GST rate-wise summary + HSN summary, and a drill-down ledger
// statement. All figures come from the pure domain engine over the projected
// dataset — the same functions the dashboard and the tests use.
import Link from 'next/link';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { items, voucherLines, vouchers } from '@/db/schema';
import { requireFirmAccess } from '@/lib/server/session';
import { projectDataset } from '@/lib/server/projection';
import {
  accountBalances,
  balanceSheet,
  profitAndLossStatement,
  ratioAnalysis,
  trialBalance,
} from '@/lib/domain/accounts';
import { computeLineTax } from '@/lib/domain/gst';
import { GST_POSTING_TYPES } from '@/lib/domain/types';
import { addDays, formatDate, fyBounds, todayLocal } from '@/lib/domain/date';
import { formatAmount, round2 } from '@/lib/domain/money';
import type { Taxability } from '@/lib/domain/types';
import ReportNav from '@/components/ReportNav';

export default async function ReportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ from?: string; to?: string; ledger?: string }>;
}) {
  const { code } = await params;
  const { firm } = await requireFirmAccess(code);
  const query = await searchParams;

  const fy = fyBounds(todayLocal());
  const from = query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? query.from : fy.from;
  const to = query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? query.to : fy.to;
  const ledgerId = Number(query.ledger) || null;

  const dataset = await projectDataset(firm.id);
  const tb = trialBalance(dataset, to);
  const pnl = profitAndLossStatement(dataset, from, to);
  const bs = balanceSheet(dataset, to, from);
  const ratios = ratioAnalysis(dataset, from, to);

  // ---- GST summary: recompute line tax with the pure engine from stored rates ----
  const gstVouchers = await db
    .select({ id: vouchers.id, type: vouchers.type, supplyType: vouchers.supplyType })
    .from(vouchers)
    .where(and(eq(vouchers.clientFirmId, firm.id), inArray(vouchers.type, GST_POSTING_TYPES)));
  const voucherTypeById = new Map(gstVouchers.map((v) => [v.id, v.type]));
  const voucherSupplyById = new Map(gstVouchers.map((v) => [v.id, v.supplyType ?? 'intra']));

  const gstLines = gstVouchers.length
    ? await db
        .select({
          voucherId: voucherLines.voucherId,
          date: vouchers.date,
          itemId: voucherLines.itemId,
          quantity: voucherLines.quantity,
          taxable: voucherLines.taxable,
          gstRate: voucherLines.gstRate,
          cessRate: voucherLines.cessRate,
          taxability: voucherLines.taxability,
        })
        .from(voucherLines)
        .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
        .where(and(eq(vouchers.clientFirmId, firm.id), inArray(vouchers.type, GST_POSTING_TYPES)))
    : [];

  interface GstRateRow {
    rate: number;
    outTaxable: number;
    outCgst: number;
    outSgst: number;
    outIgst: number;
    outCess: number;
    inTaxable: number;
    inCgst: number;
    inSgst: number;
    inIgst: number;
    inCess: number;
  }
  const rateRows = new Map<number, GstRateRow>();
  const hsnRows = new Map<string, { hsn: string; qty: number; taxable: number; tax: number; isReturn: boolean }>();
  const itemHsn = new Map(
    (
      await db
        .select({ id: items.id, hsn: items.hsn, name: items.name })
        .from(items)
        .where(eq(items.clientFirmId, firm.id))
    ).map((item) => [item.id, item]),
  );

  for (const line of gstLines) {
    if (line.date < from || line.date > to) continue;
    const type = voucherTypeById.get(line.voucherId)!;
    const intra = (voucherSupplyById.get(line.voucherId) ?? 'intra') === 'intra';
    // Outward types add output tax; credit notes subtract (returns).
    // Inward types add input tax; debit notes subtract.
    const sign = type === 'sales' || type === 'purchase' ? 1 : -1;
    const outward = type === 'sales' || type === 'credit_note';
    const tax = computeLineTax(
      { taxable: line.taxable, gstRate: line.gstRate, cessRate: line.cessRate, taxability: line.taxability as Taxability },
      intra,
      false,
    );
    const row =
      rateRows.get(line.gstRate) ??
      ({
        rate: line.gstRate,
        outTaxable: 0, outCgst: 0, outSgst: 0, outIgst: 0, outCess: 0,
        inTaxable: 0, inCgst: 0, inSgst: 0, inIgst: 0, inCess: 0,
      } as GstRateRow);
    // An inter-state line carries its whole tax in `tax` (computeLineTax puts the
    // IGST in `a` and leaves `b` at zero), so the heads must be routed by supply
    // type — adding `a`/`b` unconditionally would book IGST into CGST as well.
    if (outward) {
      row.outTaxable = round2(row.outTaxable + sign * line.taxable);
      if (intra) {
        row.outCgst = round2(row.outCgst + sign * tax.a);
        row.outSgst = round2(row.outSgst + sign * tax.b);
      } else {
        row.outIgst = round2(row.outIgst + sign * tax.tax);
      }
      row.outCess = round2(row.outCess + sign * tax.cess);
    } else {
      row.inTaxable = round2(row.inTaxable + sign * line.taxable);
      if (intra) {
        row.inCgst = round2(row.inCgst + sign * tax.a);
        row.inSgst = round2(row.inSgst + sign * tax.b);
      } else {
        row.inIgst = round2(row.inIgst + sign * tax.tax);
      }
      row.inCess = round2(row.inCess + sign * tax.cess);
    }
    rateRows.set(line.gstRate, row);

    if (outward && line.itemId && itemHsn.has(line.itemId)) {
      // HSN summary is outward-only (GSTR-1 Table 12 semantics): sales invoices
      // plus credit notes as negative documents.
      const item = itemHsn.get(line.itemId)!;
      const key = `${item.hsn ?? '—'}|${line.gstRate}|${type}`;
      const hsnRow = hsnRows.get(key) ?? { hsn: item.hsn ?? '—', qty: 0, taxable: 0, tax: 0, isReturn: type === 'credit_note' };
      hsnRow.qty += sign * (line.quantity ?? 0);
      hsnRow.taxable += sign * line.taxable;
      hsnRow.tax += sign * tax.tax;
      hsnRows.set(key, hsnRow);
    }
  }
  const gstTable = Array.from(rateRows.values()).sort((a, b) => a.rate - b.rate);
  const outputTax = gstTable.reduce((sum, r) => sum + r.outCgst + r.outSgst + r.outIgst + r.outCess, 0);
  const inputTax = gstTable.reduce((sum, r) => sum + r.inCgst + r.inSgst + r.inIgst + r.inCess, 0);

  // ---- ledger statement drill-down ----
  const accountById = new Map(dataset.accounts.map((account) => [account.id, account]));
  const ledger = ledgerId ? accountById.get(ledgerId) : null;
  let statement: { opening: number; rows: { date: string; debit: number; credit: number; running: number }[]; closing: number } | null = null;
  if (ledger) {
    const openingRow = accountBalances(dataset, { to: addDays(from, -1) }).find(
      (row) => row.name === ledger.name,
    );
    const opening = openingRow?.net ?? 0;
    let running = opening;
    const rows = dataset.entries
      .filter((entry) => entry.ledgerId === ledger.id && entry.date >= from && entry.date <= to)
      .map((entry) => {
        running = Math.round((running + entry.debit - entry.credit) * 100) / 100;
        return { date: entry.date, debit: entry.debit, credit: entry.credit, running };
      });
    statement = { opening, rows, closing: running };
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Reports</h1>
          <p className="muted">{firm.name} · figures recomputed from postings on every load</p>
        </div>
        <div className="actions">
          <a className="btn" href={`/api/firms/${code}/backup`} download>
            ⬇ Backup bundle
          </a>
        </div>
      </div>

      <ReportNav code={code} active="/reports" />

      <form method="get" className="row-grid" style={{ marginBottom: 14 }}>
        <label>
          From
          <input type="date" name="from" defaultValue={from} />
        </label>
        <label>
          To
          <input type="date" name="to" defaultValue={to} />
        </label>
        <div style={{ alignSelf: 'end' }}>
          <button type="submit" className="primary">Apply period</button>
        </div>
      </form>

      <h2>Trial balance as at {formatDate(to)}</h2>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Ledger</th>
              <th>Group</th>
              <th className="num">Opening</th>
              <th className="num">Debit</th>
              <th className="num">Credit</th>
              <th className="num">Closing Dr</th>
              <th className="num">Closing Cr</th>
            </tr>
          </thead>
          <tbody>
            {tb.rows.map((row) => (
              <tr key={row.key}>
                <td>
                  {row.name}
                  {row.isSystem ? <span className="badge">system</span> : null}
                </td>
                <td className="small muted">{row.group}</td>
                <td className="num">{row.opening !== 0 ? formatAmount(Math.abs(row.opening)) + (row.opening < 0 ? ' Cr' : ' Dr') : '—'}</td>
                <td className="num">{row.debit !== 0 ? formatAmount(row.debit) : '—'}</td>
                <td className="num">{row.credit !== 0 ? formatAmount(row.credit) : '—'}</td>
                <td className="num">{row.debitBalance !== 0 ? formatAmount(row.debitBalance) : '—'}</td>
                <td className="num">{row.creditBalance !== 0 ? formatAmount(row.creditBalance) : '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={5}>Totals</td>
              <td className="num">{formatAmount(tb.debitTotal)}</td>
              <td className="num">{formatAmount(tb.creditTotal)}</td>
            </tr>
          </tfoot>
        </table>
        {tb.difference === 0 ? (
          <p className="ok-box">Balanced — debits equal credits.</p>
        ) : (
          <p className="error-box">Out of balance by {formatAmount(tb.difference)} — do not file until resolved.</p>
        )}
      </div>

      <h2>Profit &amp; loss, {formatDate(from)} → {formatDate(to)}</h2>
      <div className="grid2">
        <div className="card">
          <table>
            <tbody>
              <tr><td>Gross revenue</td><td className="num">{formatAmount(pnl.revenue)}</td></tr>
              <tr><td>Sales returns</td><td className="num">−{formatAmount(pnl.salesReturns)}</td></tr>
              <tr className="strong"><td>Net revenue</td><td className="num">{formatAmount(pnl.netRevenue)}</td></tr>
              <tr><td>Opening stock</td><td className="num">{formatAmount(pnl.openingStock)}</td></tr>
              <tr><td>Purchases (net)</td><td className="num">{formatAmount(pnl.purchases)}</td></tr>
              <tr><td>Closing stock</td><td className="num">−{formatAmount(pnl.closingStock)}</td></tr>
              <tr className="strong"><td>Cost of goods sold</td><td className="num">{formatAmount(pnl.costOfGoodsSold)}</td></tr>
              <tr className="strong"><td>Gross profit ({pnl.grossMarginPercent}%)</td><td className="num">{formatAmount(pnl.grossProfit)}</td></tr>
            </tbody>
          </table>
        </div>
        <div className="card">
          <table>
            <tbody>
              {pnl.expenseLines.map((line) => (
                <tr key={line.name}><td>{line.name}</td><td className="num">{formatAmount(line.amount)}</td></tr>
              ))}
              <tr className="strong"><td>Total expenses</td><td className="num">{formatAmount(pnl.expenses)}</td></tr>
              {pnl.incomeLines.map((line) => (
                <tr key={line.name}><td>{line.name}</td><td className="num">{formatAmount(line.amount)}</td></tr>
              ))}
              <tr className="strong"><td>Other income</td><td className="num">{formatAmount(pnl.otherIncome)}</td></tr>
              <tr className="strong">
                <td>Net profit ({pnl.netMarginPercent}%)</td>
                <td className="num" style={{ color: pnl.netProfit >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                  {formatAmount(pnl.netProfit)}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="small muted">
            {pnl.salesCount} sales · {pnl.purchaseCount} purchases in the period
          </p>
        </div>
      </div>

      <h2>Balance sheet as at {formatDate(to)}</h2>
      <div className="grid2">
        <div className="card">
          <table>
            <thead><tr><th>Assets</th><th className="num">₹</th></tr></thead>
            <tbody>
              {bs.assets.map((row) => (
                <tr key={row.label}><td>{row.label}</td><td className="num">{formatAmount(row.amount)}</td></tr>
              ))}
              <tr className="strong"><td>Total assets</td><td className="num">{formatAmount(bs.totalAssets)}</td></tr>
            </tbody>
          </table>
        </div>
        <div className="card">
          <table>
            <thead><tr><th>Liabilities &amp; capital</th><th className="num">₹</th></tr></thead>
            <tbody>
              {bs.liabilities.map((row) => (
                <tr key={row.label}><td>{row.label}</td><td className="num">{formatAmount(row.amount)}</td></tr>
              ))}
              <tr className="strong"><td>Total liabilities</td><td className="num">{formatAmount(bs.totalLiabilities)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      {bs.difference === 0 ? (
        <p className="ok-box">Balance sheet tallies. Retained profit for the period is included under capital.</p>
      ) : (
        <p className="error-box">Difference of {formatAmount(bs.difference)} — books need attention before filing.</p>
      )}

      <h2>Ratios for the period</h2>
      <div className="cards">
        <div className="card"><div className="label">Current ratio</div><div className="value">{ratios.currentRatio}</div></div>
        <div className="card"><div className="label">Quick ratio</div><div className="value">{ratios.quickRatio}</div></div>
        <div className="card"><div className="label">Debtor days</div><div className="value">{ratios.debtorDays}</div></div>
        <div className="card"><div className="label">Creditor days</div><div className="value">{ratios.creditorDays}</div></div>
        <div className="card"><div className="label">Stock turnover</div><div className="value">{ratios.stockTurnover}</div></div>
        <div className="card"><div className="label">Working capital</div><div className="value">₹{formatAmount(ratios.workingCapital, 0)}</div></div>
      </div>

      <h2>GST summary (rate-wise), {formatDate(from)} → {formatDate(to)}</h2>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th rowSpan={2}>Rate</th>
              <th colSpan={5}>Outward (sales − credit notes)</th>
              <th colSpan={5}>Inward (purchases − debit notes)</th>
            </tr>
            <tr>
              <th className="num">Taxable</th><th className="num">CGST</th><th className="num">SGST/UT</th><th className="num">IGST</th><th className="num">Cess</th>
              <th className="num">Taxable</th><th className="num">CGST</th><th className="num">SGST/UT</th><th className="num">IGST</th><th className="num">Cess</th>
            </tr>
          </thead>
          <tbody>
            {gstTable.map((row) => (
              <tr key={row.rate}>
                <td>{row.rate}%</td>
                <td className="num">{formatAmount(row.outTaxable)}</td>
                <td className="num">{formatAmount(row.outCgst)}</td>
                <td className="num">{formatAmount(row.outSgst)}</td>
                <td className="num">{formatAmount(row.outIgst)}</td>
                <td className="num">{formatAmount(row.outCess)}</td>
                <td className="num">{formatAmount(row.inTaxable)}</td>
                <td className="num">{formatAmount(row.inCgst)}</td>
                <td className="num">{formatAmount(row.inSgst)}</td>
                <td className="num">{formatAmount(row.inIgst)}</td>
                <td className="num">{formatAmount(row.inCess)}</td>
              </tr>
            ))}
            {gstTable.length === 0 ? (
              <tr><td colSpan={11} className="muted">No GST vouchers in this period.</td></tr>
            ) : null}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={1}>Net</td>
              <td className="num" colSpan={5}>Output tax {formatAmount(outputTax)}</td>
              <td className="num" colSpan={5}>Input credit {formatAmount(inputTax)}</td>
            </tr>
          </tfoot>
        </table>
        <p className="small muted">
          Net GST payable for the period: {formatAmount(outputTax - inputTax)} (before ITC eligibility rules — R2)
        </p>
      </div>

      {hsnRows.size > 0 ? (
        <>
          <h2>HSN summary (stock items)</h2>
          <div className="card">
            <table>
              <thead>
                <tr>
                  <th>HSN</th>
                  <th>Doc</th>
                  <th className="num">Qty</th>
                  <th className="num">Taxable</th>
                  <th className="num">Tax</th>
                </tr>
              </thead>
              <tbody>
                {Array.from(hsnRows.entries()).map(([key, row]) => (
                  <tr key={key}>
                    <td>{row.hsn}</td>
                    <td>{row.isReturn ? 'Credit note' : 'Invoice'}</td>
                    <td className="num">{row.qty}</td>
                    <td className="num">{formatAmount(row.taxable)}</td>
                    <td className="num">{formatAmount(row.tax)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <h2>Ledger statement</h2>
      <p className="small muted">
        Pick a ledger — trial-balance rows link through. Opening folds every entry before {formatDate(from)}.
      </p>
      <div className="card" style={{ marginBottom: 10 }}>
        <div className="row-grid" style={{ maxWidth: 'none' }}>
          {dataset.accounts
            .filter((account) => !account.isSystem || ['debtor', 'creditor', 'bank', 'cash'].includes(account.group))
            .slice(0, 24)
            .map((account) => (
              <Link key={account.id} className="chip" href={`/firm/${code}/reports?from=${from}&to=${to}&ledger=${account.id}`}>
                {account.name}
              </Link>
            ))}
        </div>
      </div>

      {ledger && statement ? (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>{ledger.name} — {formatDate(from)} → {formatDate(to)}</h2>
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th className="num">Debit</th>
                <th className="num">Credit</th>
                <th className="num">Running</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Opening</td>
                <td className="num">—</td>
                <td className="num">—</td>
                <td className="num strong">{formatAmount(statement.opening)}</td>
              </tr>
              {statement.rows.map((row, index) => (
                <tr key={index}>
                  <td>{formatDate(row.date)}</td>
                  <td className="num">{row.debit > 0 ? formatAmount(row.debit) : '—'}</td>
                  <td className="num">{row.credit > 0 ? formatAmount(row.credit) : '—'}</td>
                  <td className="num">{formatAmount(row.running)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Closing</td>
                <td colSpan={2}></td>
                <td className="num">{formatAmount(statement.closing)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : null}
    </div>
  );
}
