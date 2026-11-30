// R-005 / R-006 — Bank book. Without ?account= it is the all-accounts view
// (R-005), one section per bank ledger; with ?account=<ledgerId> it is the
// single-account book (R-006) that a bank statement reconciliation is done on.
import Link from 'next/link';
import { requireFirmAccess } from '@/lib/server/session';
import { projectDataset } from '@/lib/server/projection';
import { bankBook } from '@/lib/domain/books';
import { formatDate, fyBounds, isoDateOr, monthBounds, todayLocal } from '@/lib/domain/date';
import { formatAmount } from '@/lib/domain/money';
import MoneyBookView from '@/components/MoneyBookView';
import PeriodForm from '@/components/PeriodForm';
import ReportNav from '@/components/ReportNav';

export default async function BankBookPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ from?: string; to?: string; account?: string }>;
}) {
  const { code } = await params;
  const { firm } = await requireFirmAccess(code);
  const query = await searchParams;

  const fy = fyBounds(todayLocal());
  const month = monthBounds(todayLocal());
  const from = isoDateOr(query.from, fy.from);
  const to = isoDateOr(query.to, todayLocal());
  const requested = Number(query.account) || null;

  const dataset = await projectDataset(firm.id);
  const bankLedgers = dataset.accounts.filter((account) => account.group === 'bank');
  const active = requested != null ? bankLedgers.find((account) => account.id === requested) ?? null : null;
  const book = bankBook(dataset, from, to, active ? active.id : null);

  const qs = (overrides: Record<string, string | number>) => {
    const search = new URLSearchParams({ from, to, ...Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, String(v)])) });
    return `/firm/${code}/reports/bank?${search.toString()}`;
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>{active ? `Bank book — ${active.name}` : 'Bank book'}</h1>
          <p className="muted">
            {active ? 'R-006' : 'R-005'} · {firm.name} · {bankLedgers.length} bank{' '}
            {bankLedgers.length === 1 ? 'ledger' : 'ledgers'} · {formatDate(from)} → {formatDate(to)}
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={qs({})}>
            {active ? 'All accounts' : 'Refresh'}
          </Link>
          <Link className="btn" href={`/firm/${code}/reports/cash`}>
            Cash book
          </Link>
        </div>
      </div>

      <ReportNav code={code} active="/reports/bank" />

      {requested != null && !active ? (
        <p className="error-box">
          That account is not a bank ledger in this firm, so the book is showing all accounts.
        </p>
      ) : null}

      <PeriodForm from={from} to={to} extra={active ? { account: String(active.id) } : {}} />

      <nav className="chips" aria-label="Bank accounts">
        <Link className={active ? 'chip' : 'chip active'} href={qs({})}>
          All accounts
        </Link>
        {bankLedgers.map((ledger) => {
          const section = book.sections.find((row) => row.ledgerId === ledger.id);
          return (
            <Link key={ledger.id} className={active?.id === ledger.id ? 'chip active' : 'chip'} href={qs({ account: ledger.id })}>
              {ledger.name}
              {section ? ` · ${formatAmount(section.closing, 0)}` : ''}
            </Link>
          );
        })}
      </nav>

      <MoneyBookView code={code} book={book} />

      <p className="small muted" style={{ marginTop: 14 }}>
        Deposits and cheques clear at the date they are posted — R1 has no bank-feed reconciliation, so an
        uncleared instrument stays in this book until a journal moves it. Use the single-account view to tick
        against a statement.
      </p>
    </div>
  );
}
