import {
  ArrowLeftRight,
  Coins,
  Download,
  Gauge,
  TriangleAlert,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/date';
import { financialYearPeriod } from '@/lib/dataset';
import {
  CURRENCY_CATALOG,
  FX_GAIN_LEDGER,
  FX_LOSS_LEDGER,
  baseCurrencyOf,
  currencySymbol,
  fxOverview,
  fxToCsv,
  rateOn,
  realisationJournal,
  realisationReport,
  revaluationJournal,
  revaluationReport,
  validateRateInput,
  type FxJournalPair,
} from '@/lib/fx';
import { nextVoucherNumber, voucherToLedgerEntries } from '@/lib/gst';
import { uid } from '@/lib/id';
import { formatINR, round2 } from '@/lib/money';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpPeriod, Voucher } from '@/types/erp';
import { useOperator } from './OperatorContext';

/**
 * P-188 / P-189 / P-007 — the currency screen (blueprint §19, parity P-188).
 *
 * The premise the whole screen rests on: this company keeps its books in rupees. A
 * foreign bill is entered in rupees on the voucher screen and the currency, the rate and
 * the original amount are carried *beside* it on `voucher.currency`, which is why the
 * GST columns, the day book and the trial balance never needed to change. What this
 * screen owns is the other half of the pair — the dated standard-rate curve the voucher
 * borrows a rate from, and the two things a CA wants out of it:
 *
 * - realisation, the exchange difference actually earned or paid when a bill is settled, and
 * - revaluation, the rupee value of whatever foreign exposure is still open at a date.
 *
 * Both are read off the vouchers rather than stored, so settling a bill in two halves
 * cannot leave a stale figure behind, and every difference can be raised as a balanced
 * journal that the operator chooses to post.
 */

type TabId = 'rates' | 'realisation' | 'revaluation' | 'postings';

const TABS: { id: TabId; label: string; count?: number }[] = [
  { id: 'rates', label: 'Currencies & rates' },
  { id: 'realisation', label: 'Realisation' },
  { id: 'revaluation', label: 'Revaluation' },
  { id: 'postings', label: 'Draft journals' },
];

type RangeId = 'fy' | 'month' | 'prev';

const RANGES: { id: RangeId; label: string }[] = [
  { id: 'fy', label: 'This FY' },
  { id: 'month', label: 'This month' },
  { id: 'prev', label: 'Last month' },
];

const RATE_ERRORS: Record<string, string> = {
  unknown_currency: 'Pick one of the catalogue currencies first.',
  base_currency_rate: 'The rupee is the base currency — its rate is always 1.',
  invalid_date: 'Enter a valid date (YYYY-MM-DD).',
  invalid_rate: 'Enter a rate above zero and below 100000.',
};

function monthBounds(anchor: ISODate, back = 0): ErpPeriod {
  const [year, monthRaw] = anchor.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, monthRaw - 1 - back, 1));
  const from = `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-01` as ISODate;
  const end = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0));
  const to = `${end.getUTCFullYear()}-${String(end.getUTCMonth() + 1).padStart(2, '0')}-${String(end.getUTCDate()).padStart(2, '0')}` as ISODate;
  return { from, to, label: `${from.slice(0, 7)} to ${to.slice(0, 7)} · ${financialYearPeriod(from).label}` };
}

export function CurrencyView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();
  const dataset = datasetFor(state, client.id);

  const [tab, setTab] = useState<TabId>('rates');
  const [range, setRange] = useState<RangeId>('fy');
  const [code, setCode] = useState('USD');
  const [rateDate, setRateDate] = useState<ISODate>(today);
  const [rateInput, setRateInput] = useState('');

  const period = useMemo<ErpPeriod>(() => {
    if (range === 'fy') return financialYearPeriod(today);
    if (range === 'month') {
      const bounds = monthBounds(today);
      return { ...bounds, to: today > bounds.to ? today : bounds.to };
    }
    return monthBounds(today, 1);
  }, [range, today]);

  /** Revaluation is always against the last day of the window being looked at. */
  const base = baseCurrencyOf(dataset);
  const baseSymbol = currencySymbol(base);
  const asOf = period.to > today ? today : period.to;

  const realisation = useMemo(() => realisationReport(dataset, period), [dataset, period]);
  const revaluation = useMemo(() => revaluationReport(dataset, asOf), [dataset, asOf]);
  const overview = useMemo(() => fxOverview(dataset, period, asOf), [dataset, period, asOf]);
  const drafts = useMemo<FxJournalPair[]>(
    () => [
      ...realisationJournal(realisation.rows, asOf),
      ...revaluationJournal(revaluation.rows, asOf),
    ],
    [realisation.rows, revaluation.rows, asOf],
  );

  /** Every currency the company trades in, with the rate the voucher screen would use. */
  const rateRows = dataset.currencies.map((entry) => {
    const found = entry.code === base ? null : rateOn(dataset, entry.code, asOf);
    const points = dataset.fxRates.filter((point) => point.code === entry.code).length;
    return { ...entry, rate: entry.code === base ? 1 : found?.rate ?? 0, asOf: found?.asOf ?? null, points };
  });

  /** Catalogue entries the company has switched off, offered back one at a time. */
  const disabled = CURRENCY_CATALOG.filter(
    (entry) => entry.code !== base && !dataset.currencies.some((held) => held.code === entry.code),
  );

  const postPair = (pair: FxJournalPair) => {
    if (!can('voucher.create')) {
      toast(`${operator?.name ?? 'This role'} cannot create vouchers, so the journal was not posted.`, 'error');
      return;
    }
    const stamp = new Date().toISOString();
    const contra = pair.debit === FX_GAIN_LEDGER || pair.debit === FX_LOSS_LEDGER ? pair.credit : pair.debit;
    const voucher: Voucher = {
      id: uid('vch'),
      clientId: client.id,
      number: nextVoucherNumber(
        dataset.vouchers.filter((row) => !row.deleted),
        'journal',
        pair.date,
      ),
      type: 'journal',
      date: pair.date,
      partyName: contra,
      narration: pair.narration,
      // The journal engine reads line one as the debit and line two as the credit (§17).
      lines: [
        { ledgerName: pair.debit, taxable: pair.amount, gstRate: 0 },
        { ledgerName: pair.credit, taxable: pair.amount, gstRate: 0 },
      ],
      subtotal: pair.amount,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: pair.amount,
      createdAt: stamp,
      status: 'posted',
      postedAt: stamp,
    };
    dispatch({
      type: 'voucher/create',
      clientId: client.id,
      voucher,
      entries: voucherToLedgerEntries(voucher, dataset.accounts),
      actor: operator?.name || client.ownerName || 'Author',
    });
    toast(`${voucher.number} posted · ${formatINR(pair.amount)} on ${contra}`, 'success');
  };

  const publishRate = () => {
    const check = validateRateInput({ code, date: rateDate, rate: rateInput }, base);
    if (!check.ok) {
      toast(RATE_ERRORS[check.error] ?? 'That rate was refused.', 'error');
      return;
    }
    dispatch({
      type: 'fx/rate',
      clientId: client.id,
      code: check.code,
      date: check.date,
      rate: check.rate,
      actor: operator?.name || client.ownerName || 'Author',
    });
    toast(`${baseSymbol}${check.rate} per 1 ${check.code} published for ${check.date}.`, 'success');
    setRateInput('');
  };

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §19 Multi-currency · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Currencies, rates &amp; exchange difference</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            ariaLabel="Reporting window"
            value={range}
            onChange={(id) => setRange(id as RangeId)}
            items={RANGES.map((item) => ({ id: item.id, label: item.label }))}
          />
          <Button
            variant="ghost"
            onClick={() =>
              downloadText(
                `fx-${range}-${today}.csv`,
                `${fxToCsv('realisation', dataset, period)}\n${fxToCsv('revaluation', dataset, { ...period, to: asOf })}`,
                'text/csv',
              )
            }
          >
            <Download className="mr-1 size-4" aria-hidden />
            Both reports CSV
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              dispatch({ type: 'features/set', clientId: client.id, patch: { multiCurrency: true } });
              toast('Multi-currency switched on for this company.', 'success');
            }}
          >
            <Gauge className="mr-1 size-4" aria-hidden />
            F11 switches
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Foreign vouchers"
          value={String(overview.bills)}
          note={`${overview.openBills} still open at ${formatDate(asOf)}`}
        />
        <KpiCard
          label="Open exposure"
          value={formatINR(overview.openBase)}
          note={`revalued ${formatINR(overview.openRevalued)}`}
        />
        <KpiCard
          label="Realised gain"
          value={formatINR(overview.gain)}
          note={`${formatINR(overview.settledForeign)} settled in the window`}
        />
        <KpiCard
          label="Realised loss"
          value={formatINR(overview.loss)}
          note={`net ${formatINR(overview.net)}`}
        />
      </div>

      {!dataset.features.multiCurrency ? (
        <p className="flex flex-wrap items-center gap-2 rounded-sm border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          <span className="flex-1">
            Multi-currency is off in F11, so the voucher screen will not offer a currency.
            The rate table and these reports still read the vouchers that already carry one.
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              dispatch({ type: 'features/set', clientId: client.id, patch: { multiCurrency: true } });
              toast('Multi-currency switched on for this company.', 'success');
            }}
          >
            Switch on
          </Button>
        </p>
      ) : null}

      {overview.bills === 0 ? (
        <p className="rounded-sm border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
          No voucher carries foreign currency terms yet. Pick a currency in the strip on the
          voucher screen — the rupee lines stay authoritative and the currency is recorded beside them.
        </p>
      ) : null}

      <Tabs
        ariaLabel="Currency sections"
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        items={TABS.map((item) =>
          item.id === 'realisation'
            ? { ...item, count: realisation.rows.length }
            : item.id === 'revaluation'
              ? { ...item, count: revaluation.rows.length }
              : item.id === 'postings'
                ? { ...item, count: drafts.length }
                : { ...item, count: dataset.currencies.length },
        )}
      />

      {tab === 'rates' ? (
        <div className="space-y-4">
          <div className="rounded-sm border border-border bg-card p-4">
            <h3 className="font-serif text-lg">Publish a standard rate</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Rates are dated points, rupees per one unit. A voucher takes the newest point that is not
              after its own date, so a revision never restates a bill that is already booked. These are
              entered values, not a live feed.
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <Field label="Currency" htmlFor="fx-publish-code" className="w-full sm:w-52">
                <Select
                  id="fx-publish-code"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  className="font-mono text-xs"
                >
                  {CURRENCY_CATALOG.filter((entry) => entry.code !== base).map((entry) => (
                    <option key={entry.code} value={entry.code}>
                      {entry.code} · {entry.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Effective date" htmlFor="fx-publish-date" className="w-full sm:w-44">
                <Input
                  id="fx-publish-date"
                  type="date"
                  value={rateDate}
                  onChange={(event) => setRateDate(event.target.value as ISODate)}
                  className="font-mono text-xs"
                />
              </Field>
              <Field
                label={`Rate ${base}`}
                htmlFor="fx-publish-rate"
                className="w-36"
                hint={
                  rateOn(dataset, code, rateDate)
                    ? `now ${baseSymbol}${rateOn(dataset, code, rateDate)?.rate}`
                    : 'no point published'
                }
              >
                <Input
                  id="fx-publish-rate"
                  inputMode="decimal"
                  value={rateInput}
                  onChange={(event) => setRateInput(event.target.value.replace(/[^\d.]/g, ''))}
                  placeholder="84.4500"
                  className="font-mono tabular-nums"
                />
              </Field>
              <Button onClick={publishRate} disabled={!rateInput.trim()}>
                <ArrowLeftRight className="mr-1 size-4" aria-hidden />
                Publish
              </Button>
            </div>
          </div>

          <Table minWidth={760}>
            <THead>
              <Tr>
                <Th>Code</Th>
                <Th>Currency</Th>
                <Th align="right">Rate on {formatDate(asOf)}</Th>
                <Th>Published</Th>
                <Th align="right">Points</Th>
                <Th align="right">In this company</Th>
              </Tr>
            </THead>
            {rateRows.map((row) => (
              <Tr key={row.code}>
                <Td mono className="font-medium">
                  {row.code}
                </Td>
                <Td>
                  {row.name}
                  <span className="ml-2 font-mono text-xs text-muted-foreground">{row.symbol}</span>
                </Td>
                <Td align="right" mono>
                  {row.rate ? `${baseSymbol}${row.rate}` : row.code === base ? `${baseSymbol}1 (base)` : '—'}
                </Td>
                <Td mono>{row.asOf ? formatDate(row.asOf) : row.code === base ? 'always' : 'none'}</Td>
                <Td align="right" mono>
                  {row.points}
                </Td>
                <Td align="right">
                  <span
                    className={cn(
                      'rounded-sm px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em]',
                      row.code === base
                        ? 'bg-muted text-muted-foreground'
                        : 'bg-emerald-100 text-emerald-900',
                    )}
                  >
                    {row.code === base ? 'base' : 'enabled'}
                  </span>
                </Td>
              </Tr>
            ))}
          </Table>

          {disabled.length ? (
            <div className="rounded-sm border border-border bg-muted/30 p-4">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Not enabled for this company
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {disabled.map((entry) => (
                  <Button
                    key={entry.code}
                    variant="ghost"
                    onClick={() => {
                      dispatch({
                        type: 'fx/currency',
                        clientId: client.id,
                        code: entry.code,
                        actor: operator?.name || client.ownerName || 'Author',
                      });
                      toast(`${entry.name} enabled. Publish its rate before billing in it.`, 'success');
                    }}
                  >
                    <Coins className="mr-1 size-4" aria-hidden />
                    {entry.code}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'realisation' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              FIFO against the oldest open bill of the same party and currency, {formatDate(period.from)} to{' '}
              {formatDate(period.to)}.
            </p>
            <Button
              variant="ghost"
              onClick={() =>
                downloadText(`fx-realisation-${period.label}.csv`, fxToCsv('realisation', dataset, period), 'text/csv')
              }
              disabled={realisation.rows.length === 0}
            >
              <Download className="mr-1 size-4" aria-hidden />
              CSV
            </Button>
          </div>
          <Table minWidth={880}>
            <THead>
              <Tr>
                <Th>Bill</Th>
                <Th>Settlement</Th>
                <Th>Party</Th>
                <Th align="right">Settled</Th>
                <Th align="right">Bill rate</Th>
                <Th align="right">Settle rate</Th>
                <Th align="right">Difference {base}</Th>
              </Tr>
            </THead>
            {realisation.rows.length === 0 ? (
              <Tr>
                <Td colSpan={7} className="text-sm text-muted-foreground">
                  No foreign bill was settled inside this window.
                </Td>
              </Tr>
            ) : null}
            {realisation.rows.map((row, index) => (
              <Tr key={`${row.settleId}-${row.billId}-${index}`}>
                <Td mono>
                  {row.billNumber}
                  <span className="ml-2 text-muted-foreground">{formatDate(row.billDate)}</span>
                </Td>
                <Td mono>
                  {row.settleNumber}
                  <span className="ml-2 text-muted-foreground">{formatDate(row.settleDate)}</span>
                </Td>
                <Td>{row.partyName}</Td>
                <Td align="right" mono>
                  {row.settledForeign} {row.code}
                </Td>
                <Td align="right" mono>
                  {row.billRate}
                </Td>
                <Td align="right" mono>
                  {row.settleRate}
                </Td>
                <Td
                  align="right"
                  mono
                  className={row.side === 'gain' ? 'text-emerald-700' : 'text-red-700'}
                >
                  {row.difference > 0 ? '+' : ''}
                  {formatINR(row.difference)}
                </Td>
              </Tr>
            ))}
            {realisation.rows.length ? (
              <Tr>
                <Td colSpan={5} className="text-sm text-muted-foreground">
                  Gain {formatINR(realisation.gain)} · loss {formatINR(realisation.loss)}
                </Td>
                <Td align="right" className="font-mono text-xs">
                  Net
                </Td>
                <Td align="right" mono className="font-medium">
                  {formatINR(realisation.net)}
                </Td>
              </Tr>
            ) : null}
          </Table>
        </div>
      ) : null}

      {tab === 'revaluation' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              Open foreign bills at the {formatDate(asOf)} standard rate. Tally reverses this on the first
              day of the next year, so the rate used is shown rather than buried.
            </p>
            <Button
              variant="ghost"
              onClick={() =>
                downloadText(`fx-revaluation-${asOf}.csv`, fxToCsv('revaluation', dataset, { ...period, to: asOf }), 'text/csv')
              }
              disabled={revaluation.rows.length === 0}
            >
              <Download className="mr-1 size-4" aria-hidden />
              CSV
            </Button>
          </div>
          <Table minWidth={900}>
            <THead>
              <Tr>
                <Th>Bill</Th>
                <Th>Party</Th>
                <Th>Side</Th>
                <Th align="right">Outstanding</Th>
                <Th align="right">Booked {base}</Th>
                <Th align="right">Closing rate</Th>
                <Th align="right">Revalued {base}</Th>
                <Th align="right">Difference {base}</Th>
              </Tr>
            </THead>
            {revaluation.rows.length === 0 ? (
              <Tr>
                <Td colSpan={8} className="text-sm text-muted-foreground">
                  Nothing is open in a foreign currency at this date.
                </Td>
              </Tr>
            ) : null}
            {revaluation.rows.map((row) => (
              <Tr key={row.voucherId}>
                <Td mono>
                  {row.number}
                  <span className="ml-2 text-muted-foreground">{formatDate(row.date)}</span>
                </Td>
                <Td>{row.partyName}</Td>
                <Td className="text-sm capitalize">{row.direction}</Td>
                <Td align="right" mono>
                  {row.outstandingForeign} {row.code}
                </Td>
                <Td align="right" mono>
                  {formatINR(row.baseValue)}
                </Td>
                <Td align="right" mono>
                  {row.closingRate}
                </Td>
                <Td align="right" mono>
                  {formatINR(row.revalued)}
                </Td>
                <Td
                  align="right"
                  mono
                  className={row.side === 'gain' ? 'text-emerald-700' : 'text-red-700'}
                >
                  {row.difference > 0 ? '+' : ''}
                  {formatINR(row.difference)}
                </Td>
              </Tr>
            ))}
            {revaluation.rows.length ? (
              <Tr>
                <Td colSpan={7} className="text-sm text-muted-foreground">
                  Gain {formatINR(revaluation.gain)} · loss {formatINR(revaluation.loss)}
                </Td>
                <Td align="right" mono className="font-medium">
                  {formatINR(revaluation.net)}
                </Td>
              </Tr>
            ) : null}
          </Table>
        </div>
      ) : null}

      {tab === 'postings' ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            The differences above as balanced journals, one per row, against{' '}
            <span className="font-mono text-xs">{FX_GAIN_LEDGER}</span> and{' '}
            <span className="font-mono text-xs">{FX_LOSS_LEDGER}</span>. Nothing here is written until you
            post it — a gain moves the party and credits income, a loss is the mirror.
          </p>
          <Table minWidth={760}>
            <THead>
              <Tr>
                <Th>Date</Th>
                <Th>Debit</Th>
                <Th>Credit</Th>
                <Th align="right">Amount {base}</Th>
                <Th>Narration</Th>
                <Th align="right">Post</Th>
              </Tr>
            </THead>
            {drafts.length === 0 ? (
              <Tr>
                <Td colSpan={6} className="text-sm text-muted-foreground">
                  No exchange difference to book in this window.
                </Td>
              </Tr>
            ) : null}
            {drafts.map((pair, index) => (
              <Tr key={`${pair.narration}-${index}`}>
                <Td mono>{formatDate(pair.date)}</Td>
                <Td mono>{pair.debit}</Td>
                <Td mono>{pair.credit}</Td>
                <Td align="right" mono>
                  {formatINR(pair.amount)}
                </Td>
                <Td className="text-xs text-muted-foreground">{pair.narration}</Td>
                <Td align="right">
                  <Button variant="ghost" onClick={() => postPair(pair)} disabled={!can('voucher.create')}>
                    Post
                  </Button>
                </Td>
              </Tr>
            ))}
          </Table>
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Posted total {formatINR(round2(drafts.reduce((sum, pair) => sum + pair.amount, 0)))} ·{' '}
            {drafts.length} journals
          </p>
        </div>
      ) : null}
    </section>
  );
}
