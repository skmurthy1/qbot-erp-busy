import { Download, Landmark, Percent, ReceiptText, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { toCsv } from '@/lib/csv';
import { formatShortDate, fyBounds } from '@/lib/date';
import { formatINR, round2 } from '@/lib/money';
import { nextVoucherNumber, voucherToLedgerEntries } from '@/lib/gst';
import { uid } from '@/lib/id';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import {
  DEFAULT_AGEING_BANDS,
  ageBuckets,
  ageingAdvances,
  ageingCsvRows,
  bandKeysFor,
  billsCsvRows,
  buildBills,
  creditExposure,
  planAllocation,
  rule37ACandidates,
  settleAmount as suggestSettlement,
  type AllocationMethod,
  type BillRow,
  type BillStatus,
} from '@/lib/bills';
import {
  DEFAULT_SLABS,
  computeInterestSchedule,
  profileFromScheme,
  type InterestProfile,
} from '@/lib/interest';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpDataset, Voucher } from '@/types/erp';
import { activeVouchers } from '@/lib/dataset';

/**
 * Bill-wise outstanding workspace (blueprint §20, parity P-013 / P-015 / P-067 /
 * P-077 / P-089 / P-090 / P-098) with the §33.5 interest schedule attached,
 * because the collection desk is where a user asks what a delay actually costs.
 *
 * Bills are read off the vouchers rather than stored, so settling here writes a
 * normal receipt with `allocations` on it — the same rows a server-side
 * `bill_allocation` table would hold (§20.3 / SPEC-130).
 */

type TabId = 'receivable' | 'payable' | 'ageing' | 'interest' | 'advances';

const TABS: { id: TabId; label: string }[] = [
  { id: 'receivable', label: 'Receivables' },
  { id: 'payable', label: 'Payables' },
  { id: 'ageing', label: 'Ageing' },
  { id: 'interest', label: 'Interest' },
  { id: 'advances', label: 'Advances & 37A' },
];

const METHODS: { id: AllocationMethod; label: string; hint: string }[] = [
  { id: 'fifo', label: 'FIFO (oldest due first)', hint: 'Credit notes consume first, then the oldest due date.' },
  { id: 'by-date', label: 'By bill date', hint: 'Order on the invoice date instead of the due date.' },
  { id: 'lifo', label: 'LIFO (newest first)', hint: 'Use when the customer names their newest bill.' },
  { id: 'specific', label: 'Specific bill', hint: 'Allocate against one invoice number.' },
];

const STATUS_TONE: Record<BillStatus, string> = {
  open: 'text-foreground',
  'part-billed': 'text-amber-700',
  settled: 'text-brand-green',
  'write-off': 'text-muted-foreground',
  frozen: 'text-brand-red',
};

/** Sanctioned limits live on the party ledger; ageBuckets wants a plain map. */
function creditLimitsOf(dataset: ErpDataset): Record<string, number> {
  const map: Record<string, number> = {};
  for (const account of dataset.accounts) {
    if (typeof account.creditLimit === 'number' && account.creditLimit > 0) {
      map[account.name] = account.creditLimit;
    }
  }
  return map;
}

/**
 * The ledger's own scheme (P-014) wins; otherwise the §33.5 default slab table
 * is charged simple on the invoice value plus tax.
 */
function profileForLedger(dataset: ErpDataset, bill: BillRow): InterestProfile {
  const account = dataset.accounts.find(
    (row) => row.name.toLowerCase() === bill.partyName.toLowerCase(),
  );
  const scheme = account?.interestSchemeId
    ? dataset.interestSchemes.find((row) => row.id === account.interestSchemeId)
    : undefined;
  if (scheme) return profileFromScheme(scheme);
  return {
    id: 'default',
    name: 'Default §33.5 slabs',
    dayCount: 'actual-365',
    base: 'invoice-plus-gst',
    slabs: DEFAULT_SLABS,
    compound: 'simple',
    start: 'due-date',
    gstTreatment: 'exempt-financial-service',
  };
}

export function BillsView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);

  const [tab, setTab] = useState<TabId>('receivable');
  const [query, setQuery] = useState('');
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [settling, setSettling] = useState<BillRow | null>(null);
  const [settleValue, setSettleAmount] = useState('');
  const [method, setMethod] = useState<AllocationMethod>('fifo');
  const [specificRef, setSpecificRef] = useState('');
  const [interestBillId, setInterestBillId] = useState<string | null>(null);
  const [interestAsOf, setInterestAsOf] = useState<ISODate>(today);

  const { bills, unallotted } = useMemo(
    () => buildBills(dataset, { asOf: today, ageingBasis: 'due-date' }),
    [dataset, today],
  );
  const invoiceRows = bills.filter((bill) => bill.billType === 'invoice');
  const wanted = tab === 'payable' ? 'payable' : 'receivable';

  const filtered = useMemo(
    () =>
      invoiceRows
        .filter((bill) => bill.direction === wanted)
        .filter((bill) => (onlyOverdue ? bill.ageDays > 0 && bill.status !== 'settled' : true))
        .filter((bill) =>
          query.trim()
            ? `${bill.partyName} ${bill.number}`.toLowerCase().includes(query.trim().toLowerCase())
            : true,
        )
        .sort((a, b) => b.ageDays - a.ageDays || Math.abs(b.outstanding) - Math.abs(a.outstanding)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bills, wanted, query, onlyOverdue],
  );

  const receivable = invoiceRows.filter((bill) => bill.direction === 'receivable');
  const payable = invoiceRows.filter((bill) => bill.direction === 'payable');
  const totalOf = (rows: BillRow[]) =>
    round2(
      rows
        .filter((bill) => bill.status !== 'settled' && bill.status !== 'write-off')
        .reduce((sum, bill) => sum + bill.outstanding, 0),
    );
  const overdueOf = (rows: BillRow[]) =>
    round2(
      rows
        .filter((bill) => bill.ageDays > 0 && bill.status !== 'frozen' && bill.status !== 'settled')
        .reduce((sum, bill) => sum + bill.outstanding, 0),
    );

  const ageingRows = useMemo(
    () =>
      ageBuckets(bills, today, DEFAULT_AGEING_BANDS, {
        direction: tab === 'payable' ? 'payable' : 'receivable',
        creditLimits: creditLimitsOf(dataset),
      }).filter((row) =>
        query.trim() ? row.partyName.toLowerCase().includes(query.trim().toLowerCase()) : true,
      ),
    [bills, tab, today, dataset, query],
  );
  const bandKeys = [...bandKeysFor(DEFAULT_AGEING_BANDS), 'Not due'];

  const advances = useMemo(() => ageingAdvances(dataset, today, fyBounds(today).from), [dataset, today]);
  const r37a = useMemo(() => rule37ACandidates(dataset, today), [dataset, today]);
  const overLimit = useMemo(
    () =>
      [...new Set(receivable.map((bill) => bill.partyName))]
        .map((partyName) => creditExposure(dataset, partyName, today))
        .filter((row) => row.overLimit || row.blocked),
    [dataset, receivable, today],
  );

  const interestBill =
    invoiceRows.find((bill) => bill.id === interestBillId) ??
    filtered.find((bill) => bill.status !== 'settled') ??
    null;

  const interest = useMemo(() => {
    if (!interestBill) return null;
    const profile = profileForLedger(dataset, interestBill);
    const movements = activeVouchers(dataset)
      .filter(
        (voucher) =>
          !voucher.deleted &&
          voucher.partyName === interestBill.partyName &&
          (voucher.type === 'receipt' || voucher.type === 'payment') &&
          voucher.date > interestBill.dueDate &&
          voucher.date <= interestAsOf,
      )
      .map((voucher) => ({ on: voucher.date, amount: round2(Math.abs(voucher.total)) }));
    const schedule = computeInterestSchedule({
      profile,
      partyName: interestBill.partyName,
      principal: round2(Math.abs(interestBill.outstanding)),
      from: interestBill.dueDate,
      to: interestAsOf,
      dueDate: interestBill.dueDate,
      invoiceDate: interestBill.date,
      movements,
    });
    return { profile, bill: interestBill, schedule };
  }, [dataset, interestBill, interestAsOf]);

  const draftVoucher: Voucher = {
    id: 'draft-allocation',
    clientId: client.id,
    number: specificRef || (settling?.number ?? ''),
    type: settling?.direction === 'payable' ? 'payment' : 'receipt',
    date: today,
    partyName: settling?.partyName ?? '',
    lines: [],
    subtotal: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: Number(settleValue || 0),
    createdAt: new Date().toISOString(),
  };

  const plan = settling
    ? planAllocation(draftVoucher, bills, Number(settleValue || 0), method, {
        partyName: settling.partyName,
        specificRef: method === 'specific' ? specificRef : undefined,
      })
    : null;

  function openSettle(bill: BillRow) {
    const suggested = suggestSettlement(bills, bill.partyName, {
      direction: bill.direction,
      asOf: today,
    });
    setSettling(bill);
    setSettleAmount(String(Math.abs(suggested.amount || bill.outstanding)));
    setMethod('fifo');
    setSpecificRef(bill.number);
  }

  function confirmSettle() {
    if (!settling || !plan) return;
    const amount = round2(Math.abs(Number(settleValue || 0)));
    if (amount <= 0) {
      toast('Enter the amount received or paid.', 'error');
      return;
    }
    if (plan.overAllocated) {
      toast('The picks add up to more than the money being settled.', 'error');
      return;
    }
    const type: Voucher['type'] = settling.direction === 'payable' ? 'payment' : 'receipt';
    const stamp = new Date().toISOString();
    const voucher: Voucher = {
      id: uid('vch'),
      clientId: client.id,
      number: nextVoucherNumber(dataset.vouchers, type, today),
      type,
      date: today,
      partyName: settling.partyName,
      narration: `Bill-wise settlement against ${settling.number}`,
      lines: [],
      subtotal: amount,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: amount,
      createdAt: stamp,
      paymentMode: 'bank',
      status: 'posted',
      postedAt: stamp,
      allocations: plan.allocations,
    };
    dispatch({
      type: 'voucher/create',
      clientId: client.id,
      voucher,
      entries: voucherToLedgerEntries(voucher, dataset.accounts),
    });
    toast(
      `${formatINR(amount)} settled against ${settling.number}${
        plan.residual > 0 ? ` · ${formatINR(plan.residual)} left as ${plan.residualKind}` : ''
      }`,
      'success',
    );
    setSettling(null);
  }

  function bookInterest() {
    if (!interest) return;
    const charge = round2(interest.schedule.interest);
    if (charge <= 0) {
      toast('No interest to book for this window.', 'error');
      return;
    }
    const receivableSide = interest.bill.direction === 'receivable';
    const stamp = new Date().toISOString();
    const voucher: Voucher = {
      id: uid('vch'),
      clientId: client.id,
      number: nextVoucherNumber(dataset.vouchers, 'journal', today),
      type: 'journal',
      date: today,
      partyName: interest.bill.partyName,
      narration: `Interest ${formatShortDate(interest.bill.dueDate)}–${formatShortDate(
        interestAsOf,
      )} on ${interest.bill.number} · ${interest.profile.name}`,
      lines: receivableSide
        ? [
            { ledgerName: interest.bill.partyName, taxable: charge, gstRate: 0 },
            { ledgerName: 'Interest Income', taxable: charge, gstRate: 0 },
          ]
        : [
            { ledgerName: 'Interest Expense', taxable: charge, gstRate: 0 },
            { ledgerName: interest.bill.partyName, taxable: charge, gstRate: 0 },
          ],
      subtotal: charge,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: charge,
      createdAt: stamp,
      status: 'posted',
      postedAt: stamp,
    };
    dispatch({
      type: 'voucher/create',
      clientId: client.id,
      voucher,
      entries: voucherToLedgerEntries(voucher, dataset.accounts),
    });
    toast(`${formatINR(charge)} of interest booked on ${interest.bill.partyName}.`, 'success');
  }

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §20 Bill-wise · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Outstanding &amp; collections</h2>
        </div>
        <div className="flex items-center gap-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Party or bill number"
            className="h-10 w-56"
            aria-label="Filter bills"
          />
          <Button
            variant="ghost"
            onClick={() =>
              downloadText(
                `bill-wise-${today}.csv`,
                toCsv(billsCsvRows(filtered)),
                'text/csv',
              )
            }
          >
            <Download className="mr-1 size-4" aria-hidden />
            Register CSV
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              downloadText(
                `ageing-${today}.csv`,
                toCsv(ageingCsvRows(ageingRows, DEFAULT_AGEING_BANDS)),
                'text/csv',
              )
            }
          >
            <Download className="mr-1 size-4" aria-hidden />
            Ageing CSV
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Receivables"
          value={formatINR(totalOf(receivable))}
          note={`${receivable.length} bill lines`}
        />
        <KpiCard
          label="Overdue receivables"
          value={formatINR(overdueOf(receivable))}
          note="Past the due date"
        />
        <KpiCard
          label="Payables"
          value={formatINR(totalOf(payable))}
          note={`${payable.length} bill lines`}
        />
        <KpiCard label="Unallotted money" value={formatINR(unallotted)} note="On account / advances" />
      </div>

      {!dataset.features.billwise ? (
        <p className="flex flex-wrap items-center gap-2 rounded-sm border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          <span className="flex-1">
            Bill-wise tracking is switched off for this company (F11). The books still total
            correctly, but a settlement will not reference individual bills until it is enabled.
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              dispatch({ type: 'features/set', clientId: client.id, patch: { billwise: true } });
              toast('Bill-wise tracking enabled.', 'success');
            }}
          >
            Enable
          </Button>
        </p>
      ) : null}

      <Tabs items={TABS} value={tab} onChange={(id) => setTab(id as TabId)} ariaLabel="Bill-wise views" />

      {tab === 'receivable' || tab === 'payable' ? (
        <div className="space-y-3">
          <SegmentedControl
            ariaLabel="Outstanding filter"
            value={onlyOverdue ? 'overdue' : 'all'}
            onChange={(id) => setOnlyOverdue(id === 'overdue')}
            items={[
              { id: 'all', label: 'All bills', count: filtered.length },
              { id: 'overdue', label: 'Overdue only' },
            ]}
          />
          <Table minWidth={1000}>
            <THead>
              <Tr>
                <Th>Bill</Th>
                <Th>Party</Th>
                <Th align="right">Date</Th>
                <Th align="right">Due</Th>
                <Th align="right">Value</Th>
                <Th align="right">Settled</Th>
                <Th align="right">Outstanding</Th>
                <Th align="right">Days over</Th>
                <Th>Status</Th>
                <Th align="right">Action</Th>
              </Tr>
            </THead>
            {filtered.length === 0 ? (
              <Tr>
                <Td colSpan={10} className="text-muted-foreground">
                  No bills match this filter.
                </Td>
              </Tr>
            ) : null}
            {filtered.map((bill) => (
              <Tr key={bill.id}>
                <Td mono>
                  {bill.number}
                  {bill.kind === 'credit-note' || bill.kind === 'debit-note' ? (
                    <span className="ml-2 font-mono text-[10px] uppercase text-muted-foreground">
                      note
                    </span>
                  ) : null}
                </Td>
                <Td>{bill.partyName}</Td>
                <Td align="right" mono>
                  {formatShortDate(bill.date)}
                </Td>
                <Td align="right" mono>
                  {formatShortDate(bill.dueDate)}
                  {bill.dueDateSource === 'credit-days' ? (
                    <span className="ml-1 text-[10px] text-muted-foreground">assumed</span>
                  ) : null}
                </Td>
                <Td align="right" mono>
                  {formatINR(bill.gross)}
                </Td>
                <Td align="right" mono>
                  {bill.allocated ? formatINR(bill.allocated) : '—'}
                </Td>
                <Td align="right" mono className="font-semibold">
                  {formatINR(bill.outstanding)}
                </Td>
                <Td align="right" mono>
                  {bill.band === 'Not due' ? '—' : `${bill.ageDays}d · ${bill.band}`}
                </Td>
                <Td className={cn('text-xs capitalize', STATUS_TONE[bill.status])}>
                  {bill.status}
                  {bill.frozenReason ? ` · ${bill.frozenReason}` : ''}
                  {bill.writeOffReason ? ` · ${bill.writeOffReason}` : ''}
                </Td>
                <Td align="right">
                  <Button
                    variant="ghost"
                    disabled={bill.status === 'settled' || bill.status === 'write-off'}
                    onClick={() => openSettle(bill)}
                  >
                    <Landmark className="mr-1 size-4" aria-hidden />
                    Settle
                  </Button>
                </Td>
              </Tr>
            ))}
          </Table>
        </div>
      ) : null}

      {tab === 'ageing' ? (
        <Table minWidth={900}>
          <THead>
            <Tr>
              <Th>Party</Th>
              {bandKeys.map((key) => (
                <Th key={key} align="right">
                  {key}
                </Th>
              ))}
              <Th align="right">Total</Th>
              <Th align="right">Overdue</Th>
              <Th align="right">Open</Th>
              <Th align="right">Limit</Th>
            </Tr>
          </THead>
          {ageingRows.length === 0 ? (
            <Tr>
              <Td colSpan={bandKeys.length + 4} className="text-muted-foreground">
                Nothing outstanding on this side of the ledger.
              </Td>
            </Tr>
          ) : null}
          {ageingRows.map((row) => (
            <Tr key={`${row.direction}-${row.partyName}`}>
              <Td>
                <span className="font-medium">{row.partyName}</span>
                {row.overLimit ? (
                  <span className="ml-2 font-mono text-[10px] uppercase tracking-wider text-brand-red">
                    over limit
                  </span>
                ) : null}
              </Td>
              {bandKeys.map((key) => (
                <Td key={key} align="right" mono>
                  {row.bands[key] ? formatINR(row.bands[key]) : '—'}
                </Td>
              ))}
              <Td align="right" mono className="font-semibold">
                {formatINR(row.total)}
              </Td>
              <Td align="right" mono>
                {formatINR(row.overdue)}
              </Td>
              <Td align="right" mono>
                {row.openCount}
              </Td>
              <Td align="right" mono>
                {row.creditLimit ? formatINR(row.creditLimit) : '—'}
              </Td>
            </Tr>
          ))}
        </Table>
      ) : null}

      {tab === 'interest' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3 rounded-sm border border-border bg-card p-3">
            <Field label="Bill" className="min-w-64 flex-1">
              <Select value={interestBill?.id ?? ''} onChange={(event) => setInterestBillId(event.target.value)}>
                {invoiceRows
                  .filter((bill) => bill.status !== 'settled' && bill.outstanding > 0)
                  .map((bill) => (
                    <option key={bill.id} value={bill.id}>
                      {bill.partyName} · {bill.number} · {formatINR(bill.outstanding)} · {bill.ageDays}d
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Upto" className="w-40">
              <Input
                type="date"
                value={interestAsOf}
                onChange={(event) => setInterestAsOf(event.target.value as ISODate)}
              />
            </Field>
            <Button onClick={bookInterest} disabled={!interest || interest.schedule.interest <= 0}>
              <Percent className="mr-1 size-4" aria-hidden />
              Book interest
            </Button>
          </div>
          {!dataset.features.interest ? (
            <p className="text-sm text-muted-foreground">
              Interest booking is off in F11 for this company, so the schedule below is a working
              estimate.
            </p>
          ) : null}
          {interest ? (
            <>
              <p className="text-sm text-muted-foreground">
                {interest.profile.name} · {interest.profile.dayCount} ·{' '}
                {interest.profile.compound === 'simple'
                  ? 'simple'
                  : `${interest.profile.compound.replace('-', ' ')} rests`}{' '}
                from {formatShortDate(interest.bill.dueDate)}.
              </p>
              <Table minWidth={940}>
                <THead>
                  <Tr>
                    <Th>Period</Th>
                    <Th>Window</Th>
                    <Th align="right">Days</Th>
                    <Th align="right">Opening</Th>
                    <Th align="right">Paid</Th>
                    <Th align="right">Base</Th>
                    <Th align="right">Rate</Th>
                    <Th align="right">Interest</Th>
                    <Th align="right">On interest</Th>
                    <Th align="right">Closing</Th>
                  </Tr>
                </THead>
                {interest.schedule.rows.map((row) => (
                  <Tr key={row.period}>
                    <Td mono>{row.period}</Td>
                    <Td mono>
                      {formatShortDate(row.from)}–{formatShortDate(row.to)}
                    </Td>
                    <Td align="right" mono>
                      {row.days}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(row.opening)}
                    </Td>
                    <Td align="right" mono>
                      {row.allocations ? formatINR(row.allocations) : '—'}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(row.base)}
                    </Td>
                    <Td align="right" mono>
                      {row.rate}%
                    </Td>
                    <Td align="right" mono className="font-semibold">
                      {formatINR(row.charge)}
                    </Td>
                    <Td align="right" mono>
                      {row.interestOnInterest ? formatINR(row.interestOnInterest) : '—'}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(row.closing)}
                    </Td>
                  </Tr>
                ))}
                <Tr>
                  <Td colSpan={7} className="font-semibold">
                    Total
                  </Td>
                  <Td align="right" mono className="font-semibold">
                    {formatINR(interest.schedule.interest)}
                  </Td>
                  <Td align="right" mono>
                    {interest.schedule.interestOnInterest
                      ? formatINR(interest.schedule.interestOnInterest)
                      : '—'}
                  </Td>
                  <Td align="right" mono className="font-semibold">
                    {formatINR(interest.schedule.total)}
                  </Td>
                </Tr>
              </Table>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Pick an open bill to charge interest on.</p>
          )}
        </div>
      ) : null}

      {tab === 'advances' ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <article className="space-y-2">
            <h3 className="font-serif text-lg">Advances and on-account money</h3>
            <Table minWidth={520}>
              <THead>
                <Tr>
                  <Th>Party</Th>
                  <Th>Receipt</Th>
                  <Th align="right">Balance</Th>
                  <Th align="right">Age</Th>
                </Tr>
              </THead>
              {advances.length === 0 ? (
                <Tr>
                  <Td colSpan={4} className="text-muted-foreground">
                    No unapplied receipts.
                  </Td>
                </Tr>
              ) : null}
              {advances.map((row) => (
                <Tr key={row.number}>
                  <Td>{row.partyName}</Td>
                  <Td mono>
                    {row.number} · {formatShortDate(row.date)}
                  </Td>
                  <Td align="right" mono>
                    {formatINR(row.amount)}
                  </Td>
                  <Td align="right" mono className={row.stale ? 'text-brand-red' : undefined}>
                    {row.ageDays}d{row.stale ? ' · last FY' : ''}
                  </Td>
                </Tr>
              ))}
            </Table>
          </article>
          <article className="space-y-2">
            <h3 className="font-serif text-lg">Rule 37A — ITC on unpaid suppliers</h3>
            <p className="text-sm text-muted-foreground">
              {formatINR(r37a.itcAtRisk)} of input credit sits on payables unpaid beyond 180 days of
              the return due date. These are proposed for reversal; nothing posts automatically.
            </p>
            <Table minWidth={520}>
              <THead>
                <Tr>
                  <Th>Supplier</Th>
                  <Th>Bill</Th>
                  <Th align="right">Value</Th>
                  <Th align="right">Age</Th>
                </Tr>
              </THead>
              {r37a.bills.length === 0 ? (
                <Tr>
                  <Td colSpan={4} className="text-muted-foreground">
                    No supplier bill has crossed the 180-day limit.
                  </Td>
                </Tr>
              ) : null}
              {r37a.bills.map((bill) => (
                <Tr key={bill.id}>
                  <Td>{bill.partyName}</Td>
                  <Td mono>{bill.number}</Td>
                  <Td align="right" mono>
                    {formatINR(bill.gross)}
                  </Td>
                  <Td align="right" mono>
                    {bill.ageDays}d
                  </Td>
                </Tr>
              ))}
            </Table>
            {overLimit.length ? (
              <p className="text-sm text-brand-red">
                {overLimit.length} party{overLimit.length === 1 ? '' : 's'} past the sanctioned credit
                limit: {overLimit.map((row) => row.partyName).join(', ')}
              </p>
            ) : null}
          </article>
        </div>
      ) : null}

      <Dialog
        open={Boolean(settling && plan)}
        onClose={() => setSettling(null)}
        size="lg"
        title={settling ? `Settle ${settling.number}` : 'Settle'}
        description={
          settling
            ? `${settling.partyName} · ${formatINR(settling.outstanding)} outstanding as at ${formatShortDate(today)}`
            : undefined
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setSettling(null)}>
              Cancel
            </Button>
            <Button onClick={confirmSettle}>
              <ReceiptText className="mr-1 size-4" aria-hidden />
              Post {settling?.direction === 'payable' ? 'payment' : 'receipt'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Amount" hint="Money received or paid now">
              <Input
                type="number"
                min="0"
                value={settleValue}
                onChange={(event) => setSettleAmount(event.target.value)}
              />
            </Field>
            <Field label="Allocation order" hint={METHODS.find((row) => row.id === method)?.hint}>
              <Select value={method} onChange={(event) => setMethod(event.target.value as AllocationMethod)}>
                {METHODS.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {method === 'specific' ? (
            <Field label="Bill number" hint="An unknown number becomes an on-account receipt">
              <Input value={specificRef} onChange={(event) => setSpecificRef(event.target.value)} />
            </Field>
          ) : null}
          {plan ? (
            <Table minWidth={520}>
              <THead>
                <Tr>
                  <Th>Bill</Th>
                  <Th align="right">Outstanding</Th>
                  <Th align="right">Allocating</Th>
                </Tr>
              </THead>
              {plan.picked.length === 0 ? (
                <Tr>
                  <Td colSpan={3} className="text-muted-foreground">
                    Nothing to allocate against — the whole amount stays on account as an advance.
                  </Td>
                </Tr>
              ) : null}
              {plan.picked.map((pick) => (
                <Tr key={pick.number}>
                  <Td mono>{pick.number}</Td>
                  <Td align="right" mono>
                    {formatINR(Math.abs(pick.before))}
                  </Td>
                  <Td align="right" mono className="font-semibold">
                    {formatINR(pick.amount)}
                  </Td>
                </Tr>
              ))}
              <Tr>
                <Td className="font-semibold">Applied</Td>
                <Td />
                <Td align="right" mono className="font-semibold">
                  {formatINR(plan.applied)}
                </Td>
              </Tr>
              {plan.residual > 0 ? (
                <Tr>
                  <Td colSpan={3} className="text-sm text-muted-foreground">
                    {formatINR(plan.residual)} remains as a {plan.residualKind}.
                  </Td>
                </Tr>
              ) : null}
            </Table>
          ) : null}
        </div>
      </Dialog>
    </section>
  );
}
