import Link from 'next/link';
import { desc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { vouchers } from '@/db/schema';
import { requireFirmAccess } from '@/lib/server/session';
import { projectDataset } from '@/lib/server/projection';
import { balanceSheet, profitAndLossStatement, trialBalance } from '@/lib/domain/accounts';
import { fyBounds, financialYearLabel, formatDate, monthBounds } from '@/lib/domain/date';
import { formatINR, formatAmount } from '@/lib/domain/money';
import { VOUCHER_META } from '@/lib/domain/types';

export default async function FirmDashboard({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const access = await requireFirmAccess(code);
  const firmId = access.firm.id;

  const dataset = await projectDataset(firmId);
  const today = new Date().toISOString().slice(0, 10);
  const fy = fyBounds(today);
  const month = monthBounds(today);

  const bs = balanceSheet(dataset, fy.to, fy.from);
  const pnl = profitAndLossStatement(dataset, fy.from, fy.to);
  const tb = trialBalance(dataset, today);

  const cashBank = bs.assets.find((row) => row.label === 'Cash and bank')?.amount ?? 0;
  const receivables = bs.assets.find((row) => row.label === 'Debtors / receivables')?.amount ?? 0;
  const payables = bs.liabilities.find((row) => row.label === 'Creditors / payables')?.amount ?? 0;
  const gstPayable = bs.liabilities.find((row) => row.label === 'GST payable')?.amount ?? 0;
  const gstInput = bs.assets.find((row) => row.label === 'GST input credit')?.amount ?? 0;

  const monthSales = dataset.vouchers.filter(
    (v) => v.type === 'sales' && v.date >= month.from && v.date <= month.to,
  ).length;

  const recent = await db
    .select()
    .from(vouchers)
    .where(eq(vouchers.clientFirmId, firmId))
    .orderBy(desc(vouchers.date), desc(vouchers.id))
    .limit(10);

  return (
    <>
      <div className="cards">
        <div className="card">
          <div className="label">Cash + bank</div>
          <div className="value">{formatINR(cashBank)}</div>
        </div>
        <div className="card">
          <div className="label">Receivables</div>
          <div className="value">{formatINR(receivables)}</div>
        </div>
        <div className="card">
          <div className="label">Payables</div>
          <div className="value">{formatINR(payables)}</div>
        </div>
        <div className="card">
          <div className="label">GST payable</div>
          <div className="value">{formatINR(gstPayable)}</div>
        </div>
        <div className="card">
          <div className="label">GST input credit</div>
          <div className="value">{formatINR(gstInput)}</div>
        </div>
        <div className="card">
          <div className="label">Sales this month</div>
          <div className="value">{monthSales} vouchers</div>
        </div>
        <div className="card">
          <div className="label">Net profit ({financialYearLabel(today)})</div>
          <div className="value">{formatINR(pnl.netProfit)}</div>
        </div>
      </div>

      <p className="small muted">
        Trial balance at {formatDate(today)}:{' '}
        {tb.difference === 0 ? (
          <span className="badge ok">balanced — Dr {formatAmount(tb.debitTotal)} = Cr {formatAmount(tb.creditTotal)}</span>
        ) : (
          <span className="badge danger">out by {formatAmount(tb.difference)}</span>
        )}
      </p>

      <h2>
        Recent vouchers{' '}
        <span className="small muted">— <Link href={`/firm/${code}/vouchers`}>open day book</Link></span>
      </h2>
      <table className="grid">
        <thead>
          <tr>
            <th>Date</th>
            <th>Type</th>
            <th>Number</th>
            <th>Party</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {recent.map((voucher) => (
            <tr key={voucher.id}>
              <td>{formatDate(voucher.date)}</td>
              <td>
                <span className="badge">{VOUCHER_META[voucher.type as keyof typeof VOUCHER_META]?.label ?? voucher.type}</span>
              </td>
              <td>{voucher.number}</td>
              <td>{voucher.partyName ?? <span className="muted">—</span>}</td>
              <td className="num">{formatAmount(voucher.total)}</td>
            </tr>
          ))}
          {recent.length === 0 ? (
            <tr>
              <td colSpan={5} className="muted">
                No vouchers yet.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </>
  );
}
