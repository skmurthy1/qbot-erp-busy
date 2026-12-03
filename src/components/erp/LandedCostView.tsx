import { Download, Layers, Plus, Stamp, Trash2, TriangleAlert } from 'lucide-react';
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
import { formatDate } from '@/lib/date';
import { activeVouchers, financialYearPeriod } from '@/lib/dataset';
import {
  ADDITIONAL_COST_LEDGERS,
  LANDED_BASES,
  allocate,
  billCharges,
  billItems,
  buildLandedCost,
  chargeLedgerAccounts,
  chargeLedgers,
  landedCostReport,
  landedOverview,
  landedRows,
  landedStockImpact,
  landedToCsv,
  missingChargeLedgers,
  nextLandedNumber,
  pendingLandedJournals,
  validateLandedCost,
} from '@/lib/landed';
import { uid } from '@/lib/id';
import { formatINR, round2 } from '@/lib/money';
import { downloadText } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpPeriod, LandedBasis } from '@/types/erp';
import { useOperator } from './OperatorContext';

/**
 * P-073 / P-072 — landed cost (blueprint §16, parity P-073).
 *
 * A purchase bill carries freight, cartage, insurance and clearing as ordinary expense
 * lines, which is correct for the ledger and wrong for the margin: the goods still on the
 * shelf are shown at the invoice rate even though the company paid more than that to get
 * them there. This screen does not touch the bill. It records the charge pool against it,
 * spreads the pool across the stock items on the bill on one of four bases, and — only when
 * the operator asks — raises the reclassification journal, Dr Purchases / Cr <charge head>.
 *
 * Both sides of that journal are profit-and-loss accounts. The stock asset stays at the
 * invoice valuation the inventory engine already produces; the charge reaches cost of goods
 * sold through `opening + purchases − closing`, so the trial balance foots before and after
 * and no report needed a special case. The allocation table is what the valuation is read
 * against; the item-impact tab shows how much of the pool is still on the shelf and how much
 * already rode out with the goods that sold.
 */

type TabId = 'records' | 'allocation' | 'impact' | 'postings';

type RangeId = 'fy' | 'month' | 'prev';

const RANGES: { id: RangeId; label: string }[] = [
  { id: 'fy', label: 'This FY' },
  { id: 'month', label: 'This month' },
  { id: 'prev', label: 'Last month' },
];

interface ChargeRow {
  id: string;
  ledgerName: string;
  description: string;
  amount: string;
}

function blankCharge(ledger = 'Freight Inward'): ChargeRow {
  return { id: uid('chg'), ledgerName: ledger, description: '', amount: '' };
}

function monthBounds(anchor: ISODate, back = 0): ErpPeriod {
  const [year, monthRaw] = anchor.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, monthRaw - 1 - back, 1));
  const from = `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-01` as ISODate;
  const end = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0));
  const to = `${end.getUTCFullYear()}-${String(end.getUTCMonth() + 1).padStart(2, '0')}-${String(end.getUTCDate()).padStart(2, '0')}` as ISODate;
  return { from, to, label: `${from.slice(0, 7)} to ${to.slice(0, 7)} · ${financialYearPeriod(from).label}` };
}

export function LandedCostView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();
  const dataset = datasetFor(state, client.id);
  const actor = operator?.name || client.ownerName || 'Author';

  const [tab, setTab] = useState<TabId>('records');
  const [range, setRange] = useState<RangeId>('fy');
  const [openRecordId, setOpenRecordId] = useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [billId, setBillId] = useState('');
  const [basis, setBasis] = useState<LandedBasis>('value');
  const [date, setDate] = useState<ISODate>(today);
  const [note, setNote] = useState('');
  const [charges, setCharges] = useState<ChargeRow[]>([blankCharge()]);
  const [weights, setWeights] = useState<Record<string, string>>({});

  const period = useMemo<ErpPeriod>(() => {
    if (range === 'fy') return financialYearPeriod(today);
    if (range === 'month') {
      const bounds = monthBounds(today);
      return { ...bounds, to: today > bounds.to ? today : bounds.to };
    }
    return monthBounds(today, 1);
  }, [range, today]);

  const asOf = period.to > today ? today : period.to;

  const overview = useMemo(() => landedOverview(dataset, period), [dataset, period]);
  const report = useMemo(() => landedCostReport(dataset, period), [dataset, period]);
  const impact = useMemo(() => landedStockImpact(dataset, { asOf }), [dataset, asOf]);
  const draftPairs = useMemo(() => pendingLandedJournals(dataset, asOf), [dataset, asOf]);

  /** Bills that actually brought stock in — a services purchase has nothing to carry cost. */
  const bills = useMemo(
    () =>
      activeVouchers(dataset)
        .filter((voucher) => voucher.type === 'purchase' && Number(voucher.total) > 0)
        .filter((voucher) => billItems(dataset, voucher).length > 0)
        .sort((a, b) => (a.date < b.date ? 1 : -1)),
    [dataset],
  );

  const activeRecord = useMemo(() => {
    const id = openRecordId ?? dataset.landedCosts[0]?.id ?? null;
    return dataset.landedCosts.find((record) => record.id === id) ?? null;
  }, [dataset.landedCosts, openRecordId]);

  const allocationRows = useMemo(
    () => (activeRecord ? landedRows(dataset, activeRecord) : []),
    [dataset, activeRecord],
  );

  const ledgerOptions = useMemo(() => {
    const inUse = chargeLedgers(dataset);
    const recommended = ADDITIONAL_COST_LEDGERS.map((entry) => entry.name);
    const expenses = dataset.accounts.filter((account) => account.group === 'expense').map((account) => account.name);
    return Array.from(new Set([...recommended, ...inUse, ...expenses]));
  }, [dataset]);

  const missing = missingChargeLedgers(dataset);

  const numWeights = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(weights)) {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) out[key] = n;
    }
    return out;
  }, [weights]);

  const close = () => {
    setDialogOpen(false);
    setEditingId(null);
    setBillId('');
    setBasis('value');
    setDate(today);
    setNote('');
    setCharges([blankCharge()]);
    setWeights({});
  };

  const startNew = () => {
    if (!can('voucher.create')) {
      toast(`${operator?.name ?? 'This role'} cannot create vouchers, so a charge pool cannot be recorded.`, 'error');
      return;
    }
    const first = bills[0];
    if (!first) {
      toast('Record a purchase bill with stock items on it before allocating charges.', 'error');
      return;
    }
    setEditingId(null);
    setBillId(first.id);
    setBasis('value');
    setDate(first.date);
    setNote('');
    setCharges([blankCharge()]);
    setWeights({});
    setDialogOpen(true);
  };

  const editRecord = (recordId: string) => {
    const record = dataset.landedCosts.find((row) => row.id === recordId);
    if (!record) return;
    if (record.status === 'posted') {
      toast('This pool is already posted as a journal. Delete the journals before re-opening it.', 'error');
      return;
    }
    if (!can('voucher.create')) {
      toast(`${operator?.name ?? 'This role'} cannot alter vouchers.`, 'error');
      return;
    }
    setEditingId(record.id);
    setBillId(record.purchaseVoucherId);
    setBasis(record.basis);
    setDate(record.date);
    setNote(record.note ?? '');
    setCharges(
      record.charges.map((charge) => ({
        id: charge.id,
        ledgerName: charge.ledgerName,
        description: charge.description,
        amount: String(charge.amount),
      })),
    );
    setWeights(Object.fromEntries(Object.entries(record.weights ?? {}).map(([k, v]) => [k, String(v)])));
    setDialogOpen(true);
  };

  /** Choosing a bill offers the charge-shaped lines already keyed on it, so nothing is retyped. */
  const pickBill = (id: string) => {
    setBillId(id);
    const voucher = dataset.vouchers.find((row) => row.id === id);
    if (!voucher) return;
    setDate(voucher.date);
    const found = billCharges(dataset, voucher);
    if (found.length > 0) {
      setCharges(
        found.map((charge) => ({
          id: charge.id ?? uid('chg'),
          ledgerName: charge.ledgerName,
          description: charge.description,
          amount: String(charge.amount),
        })),
      );
      toast(`${found.length} charge line${found.length === 1 ? '' : 's'} lifted from ${voucher.number}.`, 'success');
    }
  };

  const selectedBill = dataset.vouchers.find((voucher) => voucher.id === billId) ?? null;
  const dialogItems = useMemo(
    () => (selectedBill ? billItems(dataset, selectedBill) : []),
    [dataset, selectedBill],
  );
  const pool = round2(charges.reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
  const preview = useMemo(
    () => allocate(pool, dialogItems, basis, numWeights),
    [pool, dialogItems, basis, numWeights],
  );
  const validation = validateLandedCost({ voucher: selectedBill, items: dialogItems, charges, basis });

  const save = () => {
    if (!validation.ok) {
      toast(validation.message ?? 'The charge pool is not ready to save.', 'error');
      return;
    }
    const existing = editingId ? dataset.landedCosts.find((row) => row.id === editingId) : null;
    const record = buildLandedCost(
      {
        id: editingId ?? uid('ldc'),
        clientId: client.id,
        number: existing?.number ?? nextLandedNumber(dataset, date),
        date,
        purchaseVoucherId: billId,
        basis,
        charges: charges.map((row) => ({
          id: row.id,
          ledgerName: row.ledgerName,
          description: row.description.trim() || row.ledgerName,
          amount: Number(row.amount) || 0,
        })),
        weights: numWeights,
        note: note.trim() || undefined,
      },
      new Date().toISOString(),
    );
    dispatch({ type: 'landed/save', clientId: client.id, record, actor });
    setOpenRecordId(record.id);
    toast(`${record.number} recorded — ${formatINR(record.total)} spread over ${record.basis}.`, 'success');
    close();
  };

  const post = (recordId: string) => {
    if (!can('voucher.create')) {
      toast(`${operator?.name ?? 'This role'} cannot post journals.`, 'error');
      return;
    }
    const record = dataset.landedCosts.find((row) => row.id === recordId);
    dispatch({ type: 'landed/post', clientId: client.id, recordId, actor });
    toast(`${record?.number ?? 'The pool'} carried to cost — one journal per charge, trial balance unchanged.`, 'success');
  };

  const remove = (recordId: string) => {
    const record = dataset.landedCosts.find((row) => row.id === recordId);
    if (record?.status === 'posted') {
      toast('A posted pool stays in the register — delete its journals from the voucher list first.', 'error');
      return;
    }
    if (!window.confirm(`Delete landed-cost pool ${record?.number ?? ''}? Its allocation rows are removed.`)) return;
    dispatch({ type: 'landed/delete', clientId: client.id, recordId, actor });
    if (openRecordId === recordId) setOpenRecordId(null);
    toast(`${record?.number ?? 'The pool'} removed.`, 'success');
  };

  const createLedgers = () => {
    if (!can('masters.manage')) {
      toast(`${operator?.name ?? 'This role'} cannot create ledgers.`, 'error');
      return;
    }
    const accounts = chargeLedgerAccounts(dataset.accounts);
    accounts.forEach((account) => {
      dispatch({ type: 'account/create', clientId: client.id, account, actor });
    });
    toast(
      accounts.length
        ? `${accounts.length} additional-cost ledger${accounts.length === 1 ? '' : 's'} created under Indirect Expenses.`
        : 'Every recommended charge ledger already exists.',
      accounts.length ? 'success' : 'default',
    );
  };

  const statusPill = (status: 'recorded' | 'posted') => (
    <span
      className={cn(
        'rounded-sm px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em]',
        status === 'posted' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900',
      )}
    >
      {status === 'posted' ? 'in cost' : 'recorded'}
    </span>
  );

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl">Landed cost</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Freight, cartage, insurance and clearing are a cost of the goods, not just a day&rsquo;s expense.
            Record the pool against the purchase bill, spread it across the items, then carry it to cost.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            ariaLabel="Reporting window"
            value={range}
            onChange={(id) => setRange(id as RangeId)}
            items={RANGES.map((item) => ({ id: item.id, label: item.label }))}
          />
          <Button size="sm" onClick={startNew}>
            <Plus className="mr-1 size-4" aria-hidden />
            Record charges
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              downloadText(
                `landed-${range}-${today}.csv`,
                `${landedToCsv('charges', dataset, period)}\n${landedToCsv('allocation', dataset, period)}\n${landedToCsv('impact', dataset, period)}`,
                'text/csv',
              )
            }
          >
            <Download className="mr-1 size-4" aria-hidden />
            All three CSV
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Charge pools"
          value={String(overview.records)}
          note={`${overview.bills} purchase bill${overview.bills === 1 ? '' : 's'} in the window`}
        />
        <KpiCard
          label="Pool recorded"
          value={formatINR(overview.pool)}
          note={`${overview.awaiting} awaiting the journal`}
        />
        <KpiCard
          label="Carried in stock"
          value={formatINR(overview.carriedInStock)}
          note={`still on the shelf at ${formatDate(asOf)}`}
        />
        <KpiCard
          label="Charged to sales"
          value={formatINR(overview.chargedToSales)}
          note={`${overview.posted} pool${overview.posted === 1 ? '' : 's'} in cost`}
        />
      </div>

      {missing.length > 0 ? (
        <p className="flex flex-wrap items-center gap-2 rounded-sm border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          <span className="flex-1">
            The standard additional-cost heads are not in the chart yet: {missing.map((entry) => entry.name).join(', ')}.
            A pool can still name any expense ledger, but the recommended heads make the register readable.
          </span>
          <Button size="sm" variant="ghost" onClick={createLedgers}>
            Create them
          </Button>
        </p>
      ) : null}

      {bills.length === 0 ? (
        <p className="rounded-sm border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
          No purchase bill in this company carries a stock item, so there is nothing for a charge pool to land on.
          Record a purchase with itemised lines first.
        </p>
      ) : null}

      <Tabs
        ariaLabel="Landed cost sections"
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        items={[
          { id: 'records', label: 'Charge register', count: report.length },
          { id: 'allocation', label: 'Allocation', count: allocationRows.length },
          { id: 'impact', label: 'Item impact', count: impact.length },
          { id: 'postings', label: 'Draft journals', count: draftPairs.length },
        ]}
      />

      {tab === 'records' ? (
        <div className="space-y-4">
          <Table minWidth={900}>
            <THead>
              <Tr>
                <Th>Pool</Th>
                <Th>Date</Th>
                <Th>Purchase bill</Th>
                <Th>Party</Th>
                <Th>Basis</Th>
                <Th align="right">Items</Th>
                <Th align="right">Pool</Th>
                <Th align="right">Loading</Th>
                <Th>Status</Th>
                <Th align="right">&nbsp;</Th>
              </Tr>
            </THead>
            {report.map((row) => (
              <Tr key={row.record.id}>
                <Td mono className="font-medium">
                  <button
                    type="button"
                    className="text-left underline decoration-border underline-offset-4 hover:decoration-foreground"
                    onClick={() => {
                      setOpenRecordId(row.record.id);
                      setTab('allocation');
                    }}
                  >
                    {row.record.number}
                  </button>
                </Td>
                <Td mono>{formatDate(row.record.date)}</Td>
                <Td mono>{row.voucherNumber}</Td>
                <Td>{row.partyName}</Td>
                <Td>{LANDED_BASES.find((entry) => entry.id === row.record.basis)?.label ?? row.record.basis}</Td>
                <Td align="right" mono>
                  {row.items}
                </Td>
                <Td align="right" mono className="font-medium">
                  {formatINR(row.total)}
                </Td>
                <Td align="right" mono>{row.loadingPercent ? `${row.loadingPercent}%` : '—'}</Td>
                <Td>{statusPill(row.record.status)}</Td>
                <Td align="right">
                  <div className="flex justify-end gap-1">
                    {row.record.status === 'recorded' ? (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => post(row.record.id)}>
                          <Stamp className="mr-1 size-3.5" aria-hidden />
                          Carry to cost
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => editRecord(row.record.id)}>
                          Edit
                        </Button>
                      </>
                    ) : null}
                    <Button size="sm" variant="ghost" onClick={() => remove(row.record.id)}>
                      <Trash2 className="size-3.5" aria-hidden />
                      <span className="sr-only">Delete {row.record.number}</span>
                    </Button>
                  </div>
                </Td>
              </Tr>
            ))}
            {report.length === 0 ? (
              <Tr>
                <Td colSpan={10} className="text-center text-muted-foreground">
                  Nothing recorded in this window. The register is a company&rsquo;s own list — it is never invented for you.
                </Td>
              </Tr>
            ) : null}
          </Table>

          {report.some((row) => row.record.note) ? (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {report
                .filter((row) => row.record.note)
                .map((row) => (
                  <li key={`${row.record.id}-note`}>
                    <span className="font-mono">{row.record.number}</span> · {row.record.note}
                  </li>
                ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {tab === 'allocation' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Charge pool" htmlFor="ldc-active" className="w-full sm:w-80">
              <Select
                id="ldc-active"
                value={activeRecord?.id ?? ''}
                onChange={(event) => setOpenRecordId(event.target.value)}
                className="font-mono text-xs"
              >
                {dataset.landedCosts.length === 0 ? <option value="">none recorded</option> : null}
                {dataset.landedCosts.map((record) => (
                  <option key={record.id} value={record.id}>
                    {record.number} · {formatINR(record.total)}
                  </option>
                ))}
              </Select>
            </Field>
            {activeRecord ? (
              <p className="pb-2 text-sm text-muted-foreground">
                {formatINR(activeRecord.total)} spread on{' '}
                {LANDED_BASES.find((entry) => entry.id === activeRecord.basis)?.label} across{' '}
                {allocationRows.length} item{allocationRows.length === 1 ? '' : 's'}
                {activeRecord.status === 'posted' ? ' · already carried to cost' : ''}
              </p>
            ) : null}
          </div>

          {allocationRows.length === 0 ? (
            <p className="rounded-sm border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
              Pick a recorded pool to see its per-item split. The split is stored with the record, so a later edit to
              the purchase bill cannot silently restate a cost that has already been reported.
            </p>
          ) : (
            <Table minWidth={900}>
              <THead>
                <Tr>
                  <Th>Item</Th>
                  <Th>SKU</Th>
                  <Th align="right">Qty</Th>
                  <Th align="right">Invoice value</Th>
                  <Th align="right">Share</Th>
                  <Th align="right">Allocated</Th>
                  <Th align="right">Landed value</Th>
                  <Th align="right">Invoice rate</Th>
                  <Th align="right">Landed rate</Th>
                </Tr>
              </THead>
              {allocationRows.map((row) => (
                <Tr key={row.itemId}>
                  <Td className="font-medium">
                    {row.itemName}
                    {row.carriedResidual ? (
                      <span className="ml-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                        paise
                      </span>
                    ) : null}
                  </Td>
                  <Td mono>{row.sku}</Td>
                  <Td align="right" mono>
                    {row.qty} {row.unit}
                  </Td>
                  <Td align="right" mono>{formatINR(row.value)}</Td>
                  <Td align="right" mono>{(row.share * 100).toFixed(2)}%</Td>
                  <Td align="right" mono>{formatINR(row.allocated)}</Td>
                  <Td align="right" mono className="font-medium">
                    {formatINR(row.landedValue)}
                  </Td>
                  <Td align="right" mono>{row.invoiceRate ? `₹${row.invoiceRate}` : '—'}</Td>
                  <Td align="right" mono>
                    <span className={cn(row.landedRate > row.invoiceRate && 'text-emerald-700')}>
                      {row.landedRate ? `₹${row.landedRate}` : '—'}
                    </span>
                  </Td>
                </Tr>
              ))}
            </Table>
          )}

          <p className="text-xs text-muted-foreground">
            The rupee residual of a percentage split is carried on the heaviest line, so the allocation always foots to
            the pool to the paisa.
          </p>
        </div>
      ) : null}

      {tab === 'impact' ? (
        <Table minWidth={880}>
          <THead>
            <Tr>
              <Th>Item</Th>
              <Th>SKU</Th>
              <Th align="right">Closing qty</Th>
              <Th align="right">Closing value</Th>
              <Th align="right">Landed addition</Th>
              <Th align="right">Went out with sales</Th>
              <Th align="right">Adjusted value</Th>
              <Th align="right">Avg rate</Th>
              <Th align="right">Landed rate</Th>
              <Th align="right">Pools</Th>
            </Tr>
          </THead>
          {impact.map((row) => (
            <Tr key={row.itemId}>
              <Td className="font-medium">{row.itemName}</Td>
              <Td mono>{row.sku}</Td>
              <Td align="right" mono>
                {row.closingQty} {row.unit}
              </Td>
              <Td align="right" mono>{formatINR(row.closingValue)}</Td>
              <Td align="right" mono>{formatINR(row.landedAddition)}</Td>
              <Td align="right" mono>{formatINR(row.onSoldStock)}</Td>
              <Td align="right" mono className="font-medium">
                {formatINR(row.adjustedValue)}
              </Td>
              <Td align="right" mono>{row.avgRate ? `₹${row.avgRate}` : '—'}</Td>
              <Td align="right" mono>
                <span className={cn(row.landedRate > row.avgRate && 'text-emerald-700')}>
                  {row.landedRate ? `₹${row.landedRate}` : '—'}
                </span>
              </Td>
              <Td align="right" mono>{row.records}</Td>
            </Tr>
          ))}
          {impact.length === 0 ? (
            <Tr>
              <Td colSpan={10} className="text-center text-muted-foreground">
                No item has a charge against it yet.
              </Td>
            </Tr>
          ) : null}
        </Table>
      ) : null}

      {tab === 'postings' ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            One balanced journal per charge: Dr Purchases, Cr the charge head. Both are profit-and-loss accounts, so
            cost of goods sold grows by the pool while the trial balance and the stock asset stay exactly where they
            were. Nothing here posts itself.
          </p>
          <Table minWidth={720}>
            <THead>
              <Tr>
                <Th>Pool</Th>
                <Th>Date</Th>
                <Th>Debit</Th>
                <Th>Credit</Th>
                <Th align="right">Amount</Th>
                <Th>Narration</Th>
                <Th align="right">&nbsp;</Th>
              </Tr>
            </THead>
            {draftPairs.map((pair) => (
              <Tr key={`${pair.chargeId}-${pair.date}`}>
                <Td mono>
                  {dataset.landedCosts.find((record) => record.charges.some((charge) => charge.id === pair.chargeId))
                    ?.number ?? '—'}
                </Td>
                <Td mono>{formatDate(pair.date)}</Td>
                <Td>{pair.debit}</Td>
                <Td>{pair.credit}</Td>
                <Td align="right" mono className="font-medium">
                  {formatINR(pair.amount)}
                </Td>
                <Td className="text-muted-foreground">{pair.narration}</Td>
                <Td align="right">
                  <Layers className="size-4 text-muted-foreground" aria-hidden />
                </Td>
              </Tr>
            ))}
            {draftPairs.length === 0 ? (
              <Tr>
                <Td colSpan={7} className="text-center text-muted-foreground">
                  Every recorded pool has already been carried to cost, or none is recorded yet.
                </Td>
              </Tr>
            ) : null}
          </Table>
          {overview.awaiting > 0 ? (
            <div className="flex flex-wrap gap-2">
              {report
                .filter((row) => row.record.status === 'recorded')
                .map((row) => (
                  <Button key={`${row.record.id}-post`} size="sm" onClick={() => post(row.record.id)}>
                    <Stamp className="mr-1 size-4" aria-hidden />
                    Carry {row.record.number} to cost
                  </Button>
                ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <Dialog
        open={dialogOpen}
        onClose={close}
        size="lg"
        title={editingId ? 'Amend the charge pool' : 'Record charges against a purchase bill'}
        description="The bill is never altered. This is the pool that gets spread, and the split is stored with it."
        footer={
          <>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button onClick={save} disabled={!validation.ok}>
              <Plus className="mr-1 size-4" aria-hidden />
              {editingId ? 'Save pool' : 'Record pool'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {!validation.ok && validation.error ? (
            <p className="rounded-sm border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
              {validation.message}
            </p>
          ) : null}

          <div className="flex flex-wrap items-end gap-3">
            <Field label="Purchase bill" htmlFor="ldc-bill" className="w-full sm:flex-1">
              <Select
                id="ldc-bill"
                value={billId}
                data-autofocus
                onChange={(event) => pickBill(event.target.value)}
                className="font-mono text-xs"
              >
                {bills.map((voucher) => (
                  <option key={voucher.id} value={voucher.id}>
                    {voucher.number} · {formatDate(voucher.date)} · {voucher.partyName} · {formatINR(voucher.subtotal)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Record date" htmlFor="ldc-date" className="w-full sm:w-44">
              <Input
                id="ldc-date"
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value as ISODate)}
                className="font-mono text-xs"
              />
            </Field>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <h4 className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Charges</h4>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setCharges((rows) => [...rows, blankCharge(ledgerOptions[rows.length % ledgerOptions.length])])}
              >
                <Plus className="mr-1 size-3.5" aria-hidden />
                Add charge
              </Button>
            </div>
            <div className="mt-2 space-y-2">
              {charges.map((row, index) => (
                <div key={row.id} className="flex flex-wrap items-end gap-2">
                  <Field label={`Charge ${index + 1} head`} htmlFor={`ldc-head-${row.id}`} className="w-full sm:w-52">
                    <Select
                      id={`ldc-head-${row.id}`}
                      value={row.ledgerName}
                      onChange={(event) =>
                        setCharges((rows) =>
                          rows.map((entry) =>
                            entry.id === row.id ? { ...entry, ledgerName: event.target.value } : entry,
                          ),
                        )
                      }
                      className="text-xs"
                    >
                      {ledgerOptions.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Description" htmlFor={`ldc-desc-${row.id}`} className="w-full flex-1">
                    <Input
                      id={`ldc-desc-${row.id}`}
                      value={row.description}
                      placeholder="e.g. transporter bill 4471"
                      onChange={(event) =>
                        setCharges((rows) =>
                          rows.map((entry) =>
                            entry.id === row.id ? { ...entry, description: event.target.value } : entry,
                          ),
                        )
                      }
                      className="text-xs"
                    />
                  </Field>
                  <Field label="Amount ₹" htmlFor={`ldc-amt-${row.id}`} className="w-32">
                    <Input
                      id={`ldc-amt-${row.id}`}
                      inputMode="decimal"
                      value={row.amount}
                      onChange={(event) =>
                        setCharges((rows) =>
                          rows.map((entry) =>
                            entry.id === row.id
                              ? { ...entry, amount: event.target.value.replace(/[^\d.]/g, '') }
                              : entry,
                          ),
                        )
                      }
                      className="font-mono tabular-nums text-xs"
                    />
                  </Field>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setCharges((rows) => (rows.length > 1 ? rows.filter((e) => e.id !== row.id) : rows))}
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                    <span className="sr-only">Remove charge {index + 1}</span>
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Basis" htmlFor="ldc-basis" className="sm:col-span-2">
              <Select
                id="ldc-basis"
                value={basis}
                onChange={(event) => setBasis(event.target.value as LandedBasis)}
                className="text-xs"
              >
                {LANDED_BASES.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label} — {entry.note}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Pool" htmlFor="ldc-pool" className="sm:col-span-1">
              <Input id="ldc-pool" value={formatINR(pool)} readOnly className="font-mono tabular-nums text-xs" />
            </Field>
          </div>

          <Field label="Note" htmlFor="ldc-note">
            <Input
              id="ldc-note"
              value={note}
              placeholder="why the charge belongs to these goods"
              onChange={(event) => setNote(event.target.value)}
              className="text-xs"
            />
          </Field>

          {dialogItems.length > 0 ? (
            <div className="rounded-sm border border-border">
              <Table minWidth={620}>
                <THead>
                  <Tr>
                    <Th>Item</Th>
                    {basis === 'weight' ? <Th align="right">Weight</Th> : null}
                    <Th align="right">Invoice</Th>
                    <Th align="right">Allocated</Th>
                    <Th align="right">Landed rate</Th>
                  </Tr>
                </THead>
                {preview.map((row) => (
                  <Tr key={row.itemId}>
                    <Td className="font-medium">
                      {row.itemName}
                      <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                        {row.qty} {row.unit}
                      </span>
                    </Td>
                    {basis === 'weight' ? (
                      <Td align="right">
                        <Input
                          aria-label={`Weight for ${row.itemName}`}
                          inputMode="decimal"
                          value={weights[row.itemId] ?? ''}
                          onChange={(event) =>
                            setWeights((current) => ({
                              ...current,
                              [row.itemId]: event.target.value.replace(/[^\d.]/g, ''),
                            }))
                          }
                          className="ml-auto w-24 font-mono tabular-nums text-xs"
                        />
                      </Td>
                    ) : null}
                    <Td align="right" mono>
                      {formatINR(row.value)}
                    </Td>
                    <Td align="right" mono>
                      {formatINR(row.allocated)}
                    </Td>
                    <Td align="right" mono className="font-medium">
                      {row.landedRate ? `₹${row.landedRate}` : '—'}
                    </Td>
                  </Tr>
                ))}
              </Table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Choose a bill to see how the pool would fall across its items.
            </p>
          )}
        </div>
      </Dialog>
    </div>
  );
}
