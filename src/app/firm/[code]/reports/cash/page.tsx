// R-004 — Cash book. Every Cash-in-hand ledger in the firm, day-wise, with the
// contra memo Tally prints. The figures are the postings themselves (books.ts
// moneyBook over the projection), so the closing balance is the same number the
// trial balance carries for that ledger.
import Link from 'next/link';
import { requireFirmAccess } from '@/lib/server/session';
import { projectDataset } from '@/lib/server/projection';
import { cashBook } from '@/lib/domain/books';
import { fyBounds, isoDateOr, monthBounds, todayLocal, formatDate } from '@/lib/domain/date';
import { formatAmount } from '@/lib/domain/money';
import MoneyBookView from '@/components/MoneyBookView';
import PeriodForm from '@/components/PeriodForm';
import ReportNav from '@/components/ReportNav';

export default async function CashBookPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { code } = await params;
  const { firm } = await requireFirmAccess(code);
  const query = await searchParams;

  const fy = fyBounds(todayLocal());
  const month = monthBounds(todayLocal());
  const from = isoDateOr(query.from, fy.from);
  const to = isoDateOr(query.to, todayLocal());

  const dataset = await projectDataset(firm.id);
  const book = cashBook(dataset, from, to);
  const cashLedgers = dataset.accounts.filter((account) => account.group === 'cash').length;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Cash book</h1>
          <p className="muted">
            R-004 · {firm.name} · {cashLedgers} cash {cashLedgers === 1 ? 'ledger' : 'ledgers'} ·{' '}
            {formatDate(from)} → {formatDate(to)}
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`/firm/${code}/reports/bank`}>
            Bank book
          </Link>
          <a className="btn" href={`/api/firms/${code}/backup`} download>
            ⬇ Backup bundle
          </a>
        </div>
      </div>

      <ReportNav code={code} active="/reports/cash" />

      <PeriodForm from={from} to={to} />

      <nav className="chips" aria-label="Quick periods">
        <Link className="chip" href={`/firm/${code}/reports/cash?from=${month.from}&to=${month.to}`}>
          This month
        </Link>
        <Link className="chip" href={`/firm/${code}/reports/cash?from=${fy.from}&to=${todayLocal()}`}>
          FY to date
        </Link>
        <Link className="chip" href={`/firm/${code}/reports/cash?from=${fy.from}&to=${fy.to}`}>
          Full year
        </Link>
      </nav>

      <MoneyBookView code={code} book={book} />

      <p className="small muted" style={{ marginTop: 14 }}>
        Closing cash {book.sections.length === 1 ? 'matches' : 'matches the sum of these ledgers in'} the trial
        balance ({formatAmount(book.closing)}). Receipts and payments include contra entries; the contra column is
        a memo of cash ↔ bank transfers already counted on both sides.
      </p>
    </div>
  );
}
