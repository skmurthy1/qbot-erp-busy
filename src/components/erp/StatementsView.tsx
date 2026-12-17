import { ChevronDown, ChevronRight, Download, MessageCircle, Scale } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Tabs } from '@/components/ui/Tabs';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import { cn } from '@/lib/cn';
import { toCsv } from '@/lib/csv';
import { formatDate, formatShortDate, fyBounds, monthBounds, startOfMonth } from '@/lib/date';
import { ERP_FILTER_EVENT, LEDGER_GROUP_LABEL, VOUCHER_META } from '@/lib/constants';
import {
  balanceSheet,
  profitAndLossStatement,
  ratioAnalysis,
  trialBalance,
  type BalanceSheetGroupRow,
  type BalanceSheetLedgerRow,
} from '@/lib/accounts';
import { formatINR, formatINRDecimal } from '@/lib/money';
import { waShareLink } from '@/lib/whatsapp';
import { downloadText } from '@/services/adminService';
import { useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';

type TabId = 'trial' | 'pnl' | 'balance' | 'ratios';
type Preset = 'month' | 'last' | 'fy' | 'custom';

const PRESETS: { id: Preset; label: string }[] = [
  { id: 'month', label: 'This month' },
  { id: 'last', label: 'Last month' },
  { id: 'fy', label: 'This FY' },
  { id: 'custom', label: 'Custom' },
];

/** Month-to-date statements read as zero sales right after the month turns over, so every
 *  statement opens on the financial year until the accountant picks a period. */
const DEFAULT_PRESET: Preset = 'fy';

function balanceLabel(value: number): string {
  if (!value) return '—';
  return value < 0 ? `Cr ${formatINR(Math.abs(value))}` : `Dr ${formatINR(value)}`;
}

/**
 * J-6 — a balance-sheet line opens. The chevron lists the ledgers behind the figure, and each of
 * those opens a posting list, which opens the voucher. Tally and BUSY let an accountant walk that
 * chain; before this the figure was the end of the line.
 */
function SheetRows({
  rows,
  prefix,
  openLine,
  onToggle,
  onDrill,
}: {
  rows: BalanceSheetGroupRow[];
  prefix: 'A' | 'L';
  openLine: string | null;
  onToggle: (key: string) => void;
  onDrill: (row: BalanceSheetGroupRow, ledger: BalanceSheetLedgerRow) => void;
}) {
  return (
    <>
      {rows.map((row) => {
        const key = `${prefix}:${row.label}`;
        const open = openLine === key;
        return (
          <Fragment key={key}>
            <Tr>
              <Td>
                <button
                  type="button"
                  onClick={() => onToggle(key)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-1.5 text-left"
                >
                  {open ? (
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span>{row.label}</span>
                  <span className="ml-auto font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                    {row.ledgers.length} {row.ledgers.length === 1 ? 'source' : 'sources'}
                  </span>
                </button>
              </Td>
              <Td align="right" mono>
                {formatINRDecimal(row.amount)}
              </Td>
            </Tr>
            {open
              ? row.ledgers.map((ledger) => (
                  <Tr key={`${key}:${ledger.key}`} className="bg-muted/20">
                    <Td>
                      <button
                        type="button"
                        onClick={() => onDrill(row, ledger)}
                        title="Show the postings behind this ledger"
                        className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 pl-5 text-left text-xs transition-colors hover:text-primary"
                      >
                        <span>{ledger.name}</span>
                        <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">
                          {ledger.source === 'ledger'
                            ? LEDGER_GROUP_LABEL[ledger.group]
                            : ledger.source === 'inventory'
                              ? 'inventory'
                              : 'P&L total'}
                        </span>
                      </button>
                    </Td>
                    <Td align="right" mono className="text-xs">
                      {formatINRDecimal(ledger.amount)}
                    </Td>
                  </Tr>
                ))
              : null}
          </Fragment>
        );
      })}
    </>
  );
}

export function StatementsView({
  client,
  today,
  initialTab = 'trial',
}: {
  client: TenantClient;
  today: ISODate;
  /** The sidebar's Profit & loss / Balance sheet entries open the same screen on their tab. */
  initialTab?: TabId;
}) {
  const state = useAppState();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);

  const [tab, setTab] = useState<TabId>(initialTab);
  const [preset, setPreset] = useState<Preset>(DEFAULT_PRESET);
  // Once the accountant picks a period, switching tabs stops resetting it.
  const presetPicked = useRef(false);
  const pickPreset = (value: Preset) => {
    presetPicked.current = true;
    setPreset(value);
  };
  const [customFrom, setCustomFrom] = useState(startOfMonth(today));
  const [customTo, setCustomTo] = useState(today);
  const fromRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focusFilter = () => {
      presetPicked.current = true;
      setPreset('custom');
      window.setTimeout(() => fromRef.current?.focus(), 0);
    };
    window.addEventListener(ERP_FILTER_EVENT, focusFilter);
    return () => window.removeEventListener(ERP_FILTER_EVENT, focusFilter);
  }, []);

  const range = useMemo(() => {
    if (preset === 'month') return { from: startOfMonth(today), to: today };
    if (preset === 'last') return monthBounds(today, -1);
    if (preset === 'fy') return fyBounds(today);
    return {
      from: customFrom <= customTo ? customFrom : customTo,
      to: customFrom <= customTo ? customTo : customFrom,
    };
  }, [preset, today, customFrom, customTo]);

  const trial = useMemo(() => trialBalance(dataset, range.to), [dataset, range.to]);
  const pnl = useMemo(
    () => profitAndLossStatement(dataset, range.from, range.to),
    [dataset, range.from, range.to],
  );
  const sheet = useMemo(() => balanceSheet(dataset, range.to), [dataset, range.to]);
  const ratios = useMemo(
    () => ratioAnalysis(dataset, range.from, range.to),
    [dataset, range.from, range.to],
  );

  // J-6 — figure → ledger → posting → voucher, all in memory from the same dataset.
  const [openLine, setOpenLine] = useState<string | null>(null);
  const [drill, setDrill] = useState<{
    row: BalanceSheetGroupRow;
    ledger: BalanceSheetLedgerRow;
  } | null>(null);
  const [voucherId, setVoucherId] = useState<string | null>(null);

  const postings = useMemo(() => {
    if (!drill) return [];
    const needle = drill.ledger.name.trim().toLowerCase();
    return dataset.ledgers
      .filter((entry) => entry.ledgerName.trim().toLowerCase() === needle && entry.date <= range.to)
      .sort((left, right) => right.date.localeCompare(left.date) || right.id.localeCompare(left.id));
  }, [drill, dataset.ledgers, range.to]);

  const drillVoucher = useMemo(
    () => (voucherId ? dataset.vouchers.find((voucher) => voucher.id === voucherId) ?? null : null),
    [voucherId, dataset.vouchers],
  );

  const stamp = `${range.from}-to-${range.to}`;

  // The same figures the CSV carries, in a message a partner can read on a phone.
  const shareStatement = () => {
    const title = {
      trial: 'Trial balance',
      pnl: 'Profit & loss',
      balance: 'Balance sheet',
      ratios: 'Ratio analysis',
    }[tab];
    const head = `${client.businessName} · ${title}`;
    if (tab === 'trial') {
      return [
        head,
        `As on ${formatDate(range.to)}`,
        `Debit ${formatINR(trial.debitTotal)} · Credit ${formatINR(trial.creditTotal)}`,
        `Difference ${formatINR(trial.difference)}`,
      ].join('\n');
    }
    if (tab === 'pnl') {
      return [
        head,
        `${formatDate(range.from)} – ${formatDate(range.to)}`,
        `Net revenue ${formatINR(pnl.netRevenue)}`,
        `Gross profit ${formatINR(pnl.grossProfit)} · Expenses ${formatINR(pnl.expenses)}`,
        `Net profit ${formatINR(pnl.netProfit)} (${pnl.netMarginPercent.toFixed(1)}%)`,
      ].join('\n');
    }
    if (tab === 'balance') {
      return [
        head,
        `As on ${formatDate(range.to)}`,
        `Assets ${formatINR(sheet.totalAssets)} · Liabilities ${formatINR(sheet.totalLiabilities)}`,
        `Difference ${formatINR(sheet.difference)}`,
      ].join('\n');
    }
    return [
      head,
      `${formatDate(range.from)} – ${formatDate(range.to)}`,
      `Revenue ${formatINR(pnl.netRevenue)} · Net profit ${formatINR(pnl.netProfit)}`,
      `Net margin ${pnl.netMarginPercent.toFixed(1)}%`,
    ].join('\n');
  };

  const downloadTrial = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · Trial balance', client.businessName],
      ['As on', range.to],
      [],
      ['Ledger', 'Group', 'Opening', 'Debit', 'Credit', 'Closing'],
      ...trial.rows.map((row) => [
        row.name,
        LEDGER_GROUP_LABEL[row.group],
        row.opening,
        row.debit,
        row.credit,
        row.net,
      ]),
      [],
      ['Total', '', '', trial.debitTotal, trial.creditTotal, trial.difference],
    ];
    downloadText(`nexora-trial-balance-${range.to}.csv`, toCsv(rows), 'text/csv');
    toast('Trial balance CSV downloaded', 'success');
  };

  const downloadPnl = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · Profit & loss', client.businessName],
      ['Period', range.from, range.to],
      [],
      ['Particulars', 'Amount'],
      ['Sales', pnl.revenue],
      ['Less: sales returns', -pnl.salesReturns],
      ['Net revenue', pnl.netRevenue],
      ['Opening stock', pnl.openingStock],
      ['Add: purchases (net of returns)', pnl.purchases],
      ['Less: closing stock', -pnl.closingStock],
      ['Cost of goods sold', pnl.costOfGoodsSold],
      ['Gross profit', pnl.grossProfit],
      ...pnl.incomeLines.map((line) => [line.name, line.amount]),
      ...pnl.expenseLines.map((line) => [line.name, -line.amount]),
      ['Net profit', pnl.netProfit],
    ];
    downloadText(`nexora-profit-and-loss-${stamp}.csv`, toCsv(rows), 'text/csv');
    toast('Profit & loss CSV downloaded', 'success');
  };

  const downloadSheet = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · Balance sheet', client.businessName],
      ['As on', range.to],
      [],
      ['Assets', 'Amount'],
      ...sheet.assets.map((row) => [row.label, row.amount]),
      ['Total assets', sheet.totalAssets],
      [],
      ['Liabilities & equity', 'Amount'],
      ...sheet.liabilities.map((row) => [row.label, row.amount]),
      ['Total liabilities', sheet.totalLiabilities],
      [],
      ['Difference', sheet.difference],
    ];
    downloadText(`nexora-balance-sheet-${range.to}.csv`, toCsv(rows), 'text/csv');
    toast('Balance sheet CSV downloaded', 'success');
  };

  const downloadRatios = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · Ratio analysis', client.businessName],
      ['Period', range.from, range.to],
      [],
      ['Ratio', 'Value'],
      ['Gross margin %', ratios.grossMarginPercent],
      ['Net margin %', ratios.netMarginPercent],
      ['Current ratio', ratios.currentRatio],
      ['Quick ratio', ratios.quickRatio],
      ['Debtor days', ratios.debtorDays],
      ['Creditor days', ratios.creditorDays],
      ['Stock turnover', ratios.stockTurnover],
      ['Return on revenue %', ratios.returnOnRevenue],
      ['Working capital', ratios.workingCapital],
      ['Receivables', ratios.receivables],
      ['Payables', ratios.payables],
      ['Cash and bank', ratios.cash],
      ['Closing stock', ratios.stock],
    ];
    downloadText(`nexora-ratios-${stamp}.csv`, toCsv(rows), 'text/csv');
    toast('Ratio analysis CSV downloaded', 'success');
  };

  return (
    <div className="space-y-4">
      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-4 py-3.5">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Statement period
            </p>
            <p className="mt-0.5 font-serif text-lg">
              {formatDate(range.from)} – {formatDate(range.to)}
            </p>
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {tab === 'pnl' || tab === 'ratios' ? 'Movement for the period' : `As on ${formatDate(range.to)}`} ·{' '}
              {client.businessName}
            </p>
          </div>
          <SegmentedControl
            ariaLabel="Statement period"
            value={preset}
            onChange={(value) => pickPreset(value as Preset)}
            items={PRESETS.map((item) => ({ id: item.id, label: item.label }))}
          />
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-3">
          {preset === 'custom' ? (
            <div className="flex flex-wrap items-end gap-3">
              <Field label="From" htmlFor="statement-from">
                <Input
                  ref={fromRef}
                  id="statement-from"
                  type="date"
                  value={customFrom}
                  onChange={(event) => setCustomFrom(event.target.value)}
                  className="font-mono text-xs"
                />
              </Field>
              <Field label="To" htmlFor="statement-to">
                <Input
                  id="statement-to"
                  type="date"
                  value={customTo}
                  onChange={(event) => setCustomTo(event.target.value)}
                  className="font-mono text-xs"
                />
              </Field>
            </div>
          ) : (
            <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
              Tally-style final accounts from posted vouchers. Trial balance and balance sheet
              are as-on statements; P&amp;L and ratios cover the full period.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={waShareLink(null, shareStatement())}
              target="_blank"
              rel="noreferrer"
              className={buttonClasses({ variant: 'secondary', size: 'sm' })}
            >
              <MessageCircle className="size-3.5" />
              WhatsApp
            </a>
            <Button
              variant="secondary"
              size="sm"
              onClick={
                tab === 'trial'
                  ? downloadTrial
                  : tab === 'pnl'
                    ? downloadPnl
                    : tab === 'balance'
                      ? downloadSheet
                      : downloadRatios
              }
            >
              <Download className="size-3.5" />
              Export CSV
            </Button>
          </div>
        </div>
        <Tabs
          ariaLabel="Statement type"
          value={tab}
          onChange={(value) => {
            const next = value as TabId;
            setTab(next);
            if (!presetPicked.current) setPreset(DEFAULT_PRESET);
          }}
          items={[
            { id: 'trial', label: 'Trial balance' },
            { id: 'pnl', label: 'Profit & loss' },
            { id: 'balance', label: 'Balance sheet' },
            { id: 'ratios', label: 'Ratios' },
          ]}
          className="px-4"
        />
      </section>

      {tab === 'trial' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard label="Debit total" value={formatINR(trial.debitTotal)} note={`${trial.rows.length} ledger balances`} />
            <KpiCard label="Credit total" value={formatINR(trial.creditTotal)} note="Should equal debits" />
            <KpiCard
              label="Difference"
              value={formatINR(trial.difference)}
              note={trial.difference === 0 ? 'Books are balanced' : 'Check opening balances'}
              className={trial.difference !== 0 ? 'text-brand-red' : undefined}
            />
            <KpiCard label="As on" value={formatShortDate(range.to)} note="Including opening balances" />
          </div>

          <Table minWidth={860}>
            <THead>
              <tr>
                <Th>Ledger</Th>
                <Th>Group</Th>
                <Th align="right">Opening</Th>
                <Th align="right">Debit</Th>
                <Th align="right">Credit</Th>
                <Th align="right">Closing</Th>
              </tr>
            </THead>
            <tbody>
              {trial.rows.map((row) => (
                <Tr key={row.key}>
                  <Td>
                    <p className="text-sm">{row.name}</p>
                    {row.isSystem ? (
                      <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                        System ledger
                      </p>
                    ) : null}
                  </Td>
                  <Td>
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {LEDGER_GROUP_LABEL[row.group]}
                    </span>
                  </Td>
                  <Td align="right" mono>
                    {balanceLabel(row.opening)}
                  </Td>
                  <Td align="right" mono>
                    {formatINR(row.debit)}
                  </Td>
                  <Td align="right" mono>
                    {formatINR(row.credit)}
                  </Td>
                  <Td align="right" mono>
                    {balanceLabel(row.net)}
                  </Td>
                </Tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-muted/50">
                <Td className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Trial balance total
                </Td>
                <Td />
                <Td />
                <Td align="right" mono className="font-medium">
                  {formatINR(trial.debitTotal)}
                </Td>
                <Td align="right" mono className="font-medium">
                  {formatINR(trial.creditTotal)}
                </Td>
                <Td align="right" mono>
                  <span
                    className={cn(
                      'font-mono text-[10px] uppercase tracking-[0.12em]',
                      trial.difference === 0 ? 'text-brand-green' : 'text-brand-red',
                    )}
                  >
                    {trial.difference === 0 ? 'Balanced' : `Diff ${formatINR(trial.difference)}`}
                  </span>
                </Td>
              </tr>
            </tfoot>
          </Table>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Opening balances are shown separately from period movements. Only vouchers dated up
            to {formatDate(range.to)} are included.
          </p>
        </div>
      ) : null}

      {tab === 'pnl' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard label="Net revenue" value={formatINR(pnl.netRevenue)} note={`${pnl.salesCount} invoices`} />
            <KpiCard label="Gross profit" value={formatINR(pnl.grossProfit)} note={`${pnl.grossMarginPercent.toFixed(1)}% margin`} />
            <KpiCard label="Expenses" value={formatINR(pnl.expenses)} note="Indirect expenses" />
            <KpiCard
              label="Net profit"
              value={formatINR(pnl.netProfit)}
              note={`${pnl.netMarginPercent.toFixed(1)}% of revenue`}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
            <Table minWidth={520}>
              <THead>
                <tr>
                  <Th>Profit & loss</Th>
                  <Th align="right">Amount</Th>
                </tr>
              </THead>
              <tbody>
                <Tr>
                  <Td>Sales</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(pnl.revenue)}
                  </Td>
                </Tr>
                <Tr>
                  <Td className="pl-6 text-muted-foreground">Less: sales returns</Td>
                  <Td align="right" mono>
                    ({formatINRDecimal(pnl.salesReturns)})
                  </Td>
                </Tr>
                <Tr className="bg-muted/40 font-medium">
                  <Td>Net revenue</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(pnl.netRevenue)}
                  </Td>
                </Tr>
                <Tr>
                  <Td>Opening stock</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(pnl.openingStock)}
                  </Td>
                </Tr>
                <Tr>
                  <Td>Purchases (net of purchase returns)</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(pnl.purchases)}
                  </Td>
                </Tr>
                <Tr>
                  <Td>Less: closing stock</Td>
                  <Td align="right" mono>
                    ({formatINRDecimal(pnl.closingStock)})
                  </Td>
                </Tr>
                <Tr>
                  <Td className="text-muted-foreground">Cost of goods sold</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(pnl.costOfGoodsSold)}
                  </Td>
                </Tr>
                <Tr className="bg-muted/40 font-medium">
                  <Td>Gross profit</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(pnl.grossProfit)}
                  </Td>
                </Tr>
                {pnl.incomeLines.map((line) => (
                  <Tr key={`income-${line.name}`}>
                    <Td>{line.name}</Td>
                    <Td align="right" mono>
                      {formatINRDecimal(line.amount)}
                    </Td>
                  </Tr>
                ))}
                {pnl.expenseLines.map((line) => (
                  <Tr key={`expense-${line.name}`}>
                    <Td>
                      {line.name}
                      <span className="ml-1 font-mono text-[9px] uppercase text-muted-foreground">expense</span>
                    </Td>
                    <Td align="right" mono>
                      ({formatINRDecimal(line.amount)})
                    </Td>
                  </Tr>
                ))}
                <Tr className="bg-muted/40 font-medium">
                  <Td>Net profit</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(pnl.netProfit)}
                  </Td>
                </Tr>
              </tbody>
            </Table>

            <div className="space-y-3">
              <div className="rounded-sm border border-border bg-card px-4 py-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Trading account
                </p>
                <dl className="mt-2 space-y-1.5 text-xs">
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Opening stock</dt>
                    <dd className="font-mono tabular-nums">{formatINRDecimal(pnl.openingStock)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Purchases</dt>
                    <dd className="font-mono tabular-nums">{formatINRDecimal(pnl.purchases)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Closing stock</dt>
                    <dd className="font-mono tabular-nums">{formatINRDecimal(pnl.closingStock)}</dd>
                  </div>
                  <div className="flex justify-between gap-3 border-t border-border pt-1.5">
                    <dt className="font-medium">COGS</dt>
                    <dd className="font-mono font-medium tabular-nums">
                      {formatINRDecimal(pnl.costOfGoodsSold)}
                    </dd>
                  </div>
                </dl>
              </div>
              <div className="rounded-sm border border-border bg-muted/40 px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
                Closing stock is valued on moving average from item-wise vouchers. If no stock
                masters exist, purchases are treated as COGS. This is a management P&amp;L, not
                a statutory filing.
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {tab === 'balance' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard label="Total assets" value={formatINR(sheet.totalAssets)} note="Debtors, cash, stock and more" />
            <KpiCard label="Liabilities + equity" value={formatINR(sheet.totalLiabilities)} note="Creditors, capital, profit" />
            <KpiCard
              label="Difference"
              value={formatINR(sheet.difference)}
              note={sheet.difference === 0 ? 'Balance sheet tallies' : 'Timing difference'}
            />
            <KpiCard label="Retained profit" value={formatINR(sheet.netProfit)} note="Current financial year" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <section>
              <h2 className="mb-2 flex items-center gap-1.5 font-serif text-lg">
                <Scale className="size-4" />
                Assets
              </h2>
              <Table minWidth={380}>
                <THead>
                  <tr>
                    <Th>Particulars</Th>
                    <Th align="right">Amount</Th>
                  </tr>
                </THead>
                <tbody>
                  <SheetRows
                    rows={sheet.assets}
                    prefix="A"
                    openLine={openLine}
                    onToggle={(key) => setOpenLine(openLine === key ? null : key)}
                    onDrill={(row, ledger) => setDrill({ row, ledger })}
                  />
                  <Tr className="bg-muted/40 font-medium">
                    <Td>Total assets</Td>
                    <Td align="right" mono>
                      {formatINRDecimal(sheet.totalAssets)}
                    </Td>
                  </Tr>
                </tbody>
              </Table>
            </section>

            <section>
              <h2 className="mb-2 flex items-center gap-1.5 font-serif text-lg">
                <Scale className="size-4" />
                Liabilities & equity
              </h2>
              <Table minWidth={380}>
                <THead>
                  <tr>
                    <Th>Particulars</Th>
                    <Th align="right">Amount</Th>
                  </tr>
                </THead>
                <tbody>
                  <SheetRows
                    rows={sheet.liabilities}
                    prefix="L"
                    openLine={openLine}
                    onToggle={(key) => setOpenLine(openLine === key ? null : key)}
                    onDrill={(row, ledger) => setDrill({ row, ledger })}
                  />
                  <Tr className="bg-muted/40 font-medium">
                    <Td>Total liabilities & equity</Td>
                    <Td align="right" mono>
                      {formatINRDecimal(sheet.totalLiabilities)}
                    </Td>
                  </Tr>
                </tbody>
              </Table>
            </section>
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            As on {formatDate(range.to)}. GST input credit and payable are grouped from duty
            ledgers; retained profit uses the financial year to date. Fixed assets carry opening
            balances only in this demo.
          </p>
        </div>
      ) : null}

      {tab === 'ratios' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard label="Current ratio" value={ratios.currentRatio.toFixed(2)} note="Current assets ÷ liabilities" />
            <KpiCard label="Debtor days" value={ratios.debtorDays.toFixed(0)} note="Collection cycle" />
            <KpiCard label="Stock turnover" value={`${ratios.stockTurnover.toFixed(2)}×`} note="COGS ÷ average stock" />
            <KpiCard label="Working capital" value={formatINR(ratios.workingCapital)} note="Current assets − liabilities" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Table minWidth={420}>
              <THead>
                <tr>
                  <Th>Profitability</Th>
                  <Th align="right">Value</Th>
                </tr>
              </THead>
              <tbody>
                <Tr>
                  <Td>Gross margin</Td>
                  <Td align="right" mono>
                    {ratios.grossMarginPercent.toFixed(2)}%
                  </Td>
                </Tr>
                <Tr>
                  <Td>Net margin</Td>
                  <Td align="right" mono>
                    {ratios.netMarginPercent.toFixed(2)}%
                  </Td>
                </Tr>
                <Tr>
                  <Td>Return on revenue</Td>
                  <Td align="right" mono>
                    {ratios.returnOnRevenue.toFixed(2)}%
                  </Td>
                </Tr>
                <Tr>
                  <Td>Gross profit</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(pnl.grossProfit)}
                  </Td>
                </Tr>
                <Tr>
                  <Td>Net profit</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(pnl.netProfit)}
                  </Td>
                </Tr>
              </tbody>
            </Table>

            <Table minWidth={420}>
              <THead>
                <tr>
                  <Th>Liquidity & efficiency</Th>
                  <Th align="right">Value</Th>
                </tr>
              </THead>
              <tbody>
                <Tr>
                  <Td>Current ratio</Td>
                  <Td align="right" mono>
                    {ratios.currentRatio.toFixed(2)}
                  </Td>
                </Tr>
                <Tr>
                  <Td>Quick ratio</Td>
                  <Td align="right" mono>
                    {ratios.quickRatio.toFixed(2)}
                  </Td>
                </Tr>
                <Tr>
                  <Td>Debtor days</Td>
                  <Td align="right" mono>
                    {ratios.debtorDays.toFixed(1)}
                  </Td>
                </Tr>
                <Tr>
                  <Td>Creditor days</Td>
                  <Td align="right" mono>
                    {ratios.creditorDays.toFixed(1)}
                  </Td>
                </Tr>
                <Tr>
                  <Td>Stock turnover</Td>
                  <Td align="right" mono>
                    {ratios.stockTurnover.toFixed(2)}×
                  </Td>
                </Tr>
              </tbody>
            </Table>
          </div>

          <Table minWidth={720}>
            <THead>
              <tr>
                <Th>Working capital inputs</Th>
                <Th align="right">Amount</Th>
              </tr>
            </THead>
            <tbody>
              <Tr>
                <Td>Receivables (debtors)</Td>
                <Td align="right" mono>
                  {formatINRDecimal(ratios.receivables)}
                </Td>
              </Tr>
              <Tr>
                <Td>Payables (creditors)</Td>
                <Td align="right" mono>
                  {formatINRDecimal(ratios.payables)}
                </Td>
              </Tr>
              <Tr>
                <Td>Cash and bank</Td>
                <Td align="right" mono>
                  {formatINRDecimal(ratios.cash)}
                </Td>
              </Tr>
              <Tr>
                <Td>Closing stock</Td>
                <Td align="right" mono>
                  {formatINRDecimal(ratios.stock)}
                </Td>
              </Tr>
              <Tr>
                <Td>Current assets</Td>
                <Td align="right" mono>
                  {formatINRDecimal(ratios.currentAssets)}
                </Td>
              </Tr>
              <Tr>
                <Td>Current liabilities</Td>
                <Td align="right" mono>
                  {formatINRDecimal(ratios.currentLiabilities)}
                </Td>
              </Tr>
            </tbody>
          </Table>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Ratios use period revenue and COGS, with balance sheet figures as on the period end.
            Treat them as management indicators for the demo dataset.
          </p>
        </div>
      ) : null}

      {/* J-6 — the second and third steps of the walk: postings, then the voucher they belong to. */}
      <Dialog
        open={Boolean(drill)}
        onClose={() => setDrill(null)}
        title={drill?.ledger.name ?? 'Ledger'}
        description={
          drill
            ? `${drill.row.label} · ${postings.length} posting${
                postings.length === 1 ? '' : 's'
              } up to ${formatDate(range.to)}`
            : undefined
        }
        size="lg"
        footer={
          <Button variant="secondary" size="sm" onClick={() => setDrill(null)}>
            Close
          </Button>
        }
      >
        {drill ? (
          drill.ledger.source !== 'ledger' ? (
            <p className="text-sm leading-relaxed text-muted-foreground">
              {drill.ledger.source === 'inventory'
                ? 'This line is the closing-stock valuation built from item-wise movements. Open Inventory → Stock summary to see the items behind it.'
                : 'This line is a total taken from the profit & loss statement rather than a single ledger. The Profit & loss tab lists its lines.'}
            </p>
          ) : postings.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No postings to this ledger up to {formatDate(range.to)}.
            </p>
          ) : (
            <Table minWidth={680}>
              <THead>
                <tr>
                  <Th>Date</Th>
                  <Th>Voucher</Th>
                  <Th>Narration</Th>
                  <Th align="right">Debit</Th>
                  <Th align="right">Credit</Th>
                  <Th align="right"> </Th>
                </tr>
              </THead>
              <tbody>
                {postings.map((entry) => (
                  <Tr key={entry.id}>
                    <Td mono>{formatShortDate(entry.date)}</Td>
                    <Td mono>{entry.voucherNumber}</Td>
                    <Td className="max-w-[16rem] truncate">{entry.narration || '—'}</Td>
                    <Td align="right" mono>
                      {entry.debit ? formatINR(entry.debit) : '—'}
                    </Td>
                    <Td align="right" mono>
                      {entry.credit ? formatINR(entry.credit) : '—'}
                    </Td>
                    <Td align="right">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setVoucherId(entry.voucherId)}
                      >
                        Open
                      </Button>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(drillVoucher)}
        onClose={() => setVoucherId(null)}
        title={
          drillVoucher
            ? `${VOUCHER_META[drillVoucher.type].label} ${drillVoucher.number}`
            : 'Voucher'
        }
        description={
          drillVoucher
            ? `${formatDate(drillVoucher.date)} · ${drillVoucher.partyName || 'No party'}`
            : undefined
        }
        size="md"
        footer={
          <Button variant="secondary" size="sm" onClick={() => setVoucherId(null)}>
            Close
          </Button>
        }
      >
        {drillVoucher ? (
          <div className="space-y-3">
            {drillVoucher.narration ? (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {drillVoucher.narration}
              </p>
            ) : null}
            <Table minWidth={480}>
              <THead>
                <tr>
                  <Th>Ledger</Th>
                  <Th align="right">Debit</Th>
                  <Th align="right">Credit</Th>
                </tr>
              </THead>
              <tbody>
                {dataset.ledgers
                  .filter((entry) => entry.voucherId === drillVoucher.id)
                  .map((entry) => (
                    <Tr key={entry.id}>
                      <Td>
                        {entry.ledgerName}
                        <span className="ml-1.5 font-mono text-[9px] uppercase text-muted-foreground">
                          {LEDGER_GROUP_LABEL[entry.group]}
                        </span>
                      </Td>
                      <Td align="right" mono>
                        {entry.debit ? formatINR(entry.debit) : '—'}
                      </Td>
                      <Td align="right" mono>
                        {entry.credit ? formatINR(entry.credit) : '—'}
                      </Td>
                    </Tr>
                  ))}
              </tbody>
            </Table>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Read-only drill. To alter this voucher, open Vouchers and use the day book.
            </p>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
