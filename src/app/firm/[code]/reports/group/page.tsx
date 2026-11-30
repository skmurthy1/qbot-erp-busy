// R-020 — Group summary: the chart of accounts rolled ledger → group → side. Built
// from accountBalances() through books.groupSummary(), so a group total is the same
// number the trial balance prints for those ledgers, and the closing column of all
// four sides sums to zero whenever the books balance.
import Link from 'next/link';
import { requireFirmAccess } from '@/lib/server/session';
import { projectDataset } from '@/lib/server/projection';
import { groupSummary, type GroupSummaryGroup } from '@/lib/domain/books';
import { formatDate, fyBounds, isoDateOr, todayLocal } from '@/lib/domain/date';
import { formatAmount } from '@/lib/domain/money';
import PeriodForm from '@/components/PeriodForm';
import ReportNav from '@/components/ReportNav';

function cell(value: number): string {
  return value === 0 ? '—' : formatAmount(value);
}

export default async function GroupSummaryPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ from?: string; to?: string; expand?: string; ledger?: string }>;
}) {
  const { code } = await params;
  const { firm } = await requireFirmAccess(code);
  const query = await searchParams;

  const fy = fyBounds(todayLocal());
  const from = isoDateOr(query.from, fy.from);
  const to = isoDateOr(query.to, todayLocal());
  // ?expand= keeps a group open across a period change, and ?ledger=<id> opens the
  // group that ledger sits in — the link the trial balance hands over.
  const expanded = new Set((query.expand ?? '').split(',').filter(Boolean));

  const dataset = await projectDataset(firm.id);
  const summary = groupSummary(dataset, from, to);

  const ledgerId = Number(query.ledger) || null;
  const focus = ledgerId ? dataset.accounts.find((account) => account.id === ledgerId) : null;
  if (focus) expanded.add(focus.group);

  const extra: Record<string, string> = {};
  if (query.expand) extra.expand = query.expand;
  if (query.ledger) extra.ledger = query.ledger;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Group summary</h1>
          <p className="muted">
            R-020 · {firm.name} ·{' '}
            {summary.sides.reduce((sum, side) => sum + side.groups.length, 0)} groups · {formatDate(from)} →{' '}
            {formatDate(to)}
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`/firm/${code}/reports`}>
            Trial balance
          </Link>
        </div>
      </div>

      <ReportNav code={code} active="/reports/group" />

      <PeriodForm from={from} to={to} extra={extra} />

      {summary.difference === 0 ? (
        <p className="ok-box">
          Each side equals the sum of its groups, and the whole chart nets to nil — that is the same tie the trial
          balance makes, reached by a different route.
        </p>
      ) : (
        <p className="error-box">
          Group closings net to {formatAmount(summary.difference)} instead of nil — the books are out of balance.
        </p>
      )}

      {summary.sides.map((side) => (
        <section key={side.nature} style={{ marginTop: 16 }}>
          <h2>
            {side.label}{' '}
            <span className="small muted">
              {side.groups.reduce((sum, group) => sum + group.ledgerCount, 0)} ledgers in {side.groups.length}{' '}
              {side.groups.length === 1 ? 'group' : 'groups'}
            </span>
          </h2>
          <div className="card">
            <div className="gsum-head">
              <span>Group</span>
              <span className="num">Opening</span>
              <span className="num">Debit</span>
              <span className="num">Credit</span>
              <span className="num">Closing</span>
            </div>
            {side.groups.map((group) => (
              <GroupBlock key={group.group} code={code} from={from} to={to} open={expanded.has(group.group)} group={group} />
            ))}
            <div className="gsum-head gsum-side">
              <span>{side.label}</span>
              <span className="num">{cell(side.opening)}</span>
              <span className="num">{cell(side.debit)}</span>
              <span className="num">{cell(side.credit)}</span>
              <span className="num">{cell(side.closing)}</span>
            </div>
          </div>
        </section>
      ))}

      <p className="small muted" style={{ marginTop: 14 }}>
        Opening folds the master opening balance plus everything posted before {formatDate(from)}. Debit and
        credit are movement inside the period. A negative closing is the credit side of that group. Ledger names
        link to the ledger statement.
      </p>
    </div>
  );
}

function GroupBlock({
  code,
  from,
  to,
  group,
  open,
}: {
  code: string;
  from: string;
  to: string;
  group: GroupSummaryGroup;
  open: boolean;
}) {
  const ledgers = group.ledgers
    .slice()
    .sort((a, b) => Math.abs(b.closing) - Math.abs(a.closing) || a.name.localeCompare(b.name));
  return (
    <details className="gsum-group" open={open}>
      <summary>
        {/* One grid child for the name: the row template has exactly five columns,
            so a sixth span (the ledger count) pushed every figure one column left
            and wrapped the closing total onto a second line. */}
        <span>
          <span className="strong">{group.label}</span> <span className="small muted">({group.ledgerCount})</span>
        </span>
        <span className="num">{cell(group.opening)}</span>
        <span className="num">{cell(group.debit)}</span>
        <span className="num">{cell(group.credit)}</span>
        <span className="num strong">{cell(group.closing)}</span>
      </summary>
      {ledgers.map((ledger) => (
        <div className="gsum-row" key={`${ledger.ledgerId ?? ledger.name}`}>
          <span>
            {ledger.ledgerId ? (
              <Link href={`/firm/${code}/reports?from=${from}&to=${to}&ledger=${ledger.ledgerId}`}>{ledger.name}</Link>
            ) : (
              ledger.name
            )}
            {ledger.isSystem ? <span className="badge">system</span> : null}
          </span>
          <span className="num">{cell(ledger.opening)}</span>
          <span className="num">{cell(ledger.debit)}</span>
          <span className="num">{cell(ledger.credit)}</span>
          <span className="num">{cell(ledger.closing)}</span>
        </div>
      ))}
    </details>
  );
}
