import { ArrowRightLeft, Ban, Eye, FileText, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpOrder, OrderKind, OrderStatus, Voucher, VoucherLine } from '@/types/erp';
import { cn } from '@/lib/cn';
import { formatDate, formatShortDate, nowISO } from '@/lib/date';
import {
  computeVoucherTotals,
  nextOrderNumber,
  nextVoucherNumber,
  voucherToLedgerEntries,
} from '@/lib/gst';
import { uid } from '@/lib/id';
import { formatINR, formatINRDecimal, round2, toNumber } from '@/lib/money';
import { orderLineToStock, orderToBase } from '@/lib/units';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';

type Filter = 'all' | OrderKind;

const KIND_META: Record<OrderKind, { label: string; hint: string }> = {
  quotation: { label: 'Quotation', hint: 'Price offer, does not post to ledgers' },
  sales_order: { label: 'Sales order', hint: 'Confirmed order awaiting dispatch' },
  delivery_challan: { label: 'Delivery challan', hint: 'Goods moved, invoice still pending' },
  purchase_order: { label: 'Purchase order', hint: 'Confirmed buy order awaiting goods receipt' },
};

const STATUS_META: Record<
  OrderStatus,
  { label: string; className: string; dot: string }
> = {
  open: { label: 'Open', className: 'text-brand-amber', dot: 'bg-brand-amber' },
  partly: { label: 'Partly billed', className: 'text-primary', dot: 'bg-primary' },
  closed: { label: 'Billed', className: 'text-brand-green', dot: 'bg-brand-green' },
  cancelled: { label: 'Cancelled', className: 'text-muted-foreground', dot: 'bg-muted-foreground/50' },
};

interface OrderLineDraft {
  id: string;
  stockItemId: string;
  qty: string;
  rate: string;
  gstRate: string;
  /** P-158 — type this line in the unit the supplier quotes instead of the shelf unit. */
  inOrderUnit?: boolean;
}

interface OrderDraft {
  kind: OrderKind;
  date: ISODate;
  partyName: string;
  partyGstin: string;
  validUntil: string;
  notes: string;
  lines: OrderLineDraft[];
}

function newLine(item?: { id: string; openingRate: number; gstRate: number }): OrderLineDraft {
  return {
    id: uid('oline'),
    stockItemId: item?.id ?? '',
    qty: '1',
    rate: item ? String(item.openingRate) : '',
    gstRate: item ? String(item.gstRate) : '18',
  };
}

export function OrdersView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);

  const [filter, setFilter] = useState<Filter>('all');
  const [draft, setDraft] = useState<OrderDraft | null>(null);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<ErpOrder | null>(null);

  const orders = useMemo(
    () =>
      dataset.orders
        .filter((order) => filter === 'all' || order.kind === filter)
        .slice()
        .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt)),
    [dataset.orders, filter],
  );

  const counts = dataset.orders.reduce(
    (acc, order) => {
      acc.all += 1;
      acc[order.kind] += 1;
      return acc;
    },
    {
      all: 0,
      quotation: 0,
      sales_order: 0,
      delivery_challan: 0,
      purchase_order: 0,
    } as Record<Filter, number>,
  );

  const selected = selectedId
    ? dataset.orders.find((order) => order.id === selectedId) ?? null
    : null;

  const openNew = (kind: OrderKind = 'quotation') => {
    setError('');
    setDraft({
      kind,
      date: today,
      partyName: '',
      partyGstin: '',
      validUntil: '',
      notes: '',
      lines: [newLine()],
    });
  };

  const patchLine = (id: string, patch: Partial<OrderLineDraft>) => {
    setDraft((previous) =>
      previous
        ? {
            ...previous,
            lines: previous.lines.map((line) => (line.id === id ? { ...line, ...patch } : line)),
          }
        : previous,
    );
  };

  const draftLines: VoucherLine[] = (draft?.lines ?? []).map((line) => {
    const item = dataset.stockItems.find((entry) => entry.id === line.stockItemId);
    const qty = Math.max(0, toNumber(line.qty));
    const rate = Math.max(0, toNumber(line.rate));
    // P-158 — an order may be raised in the unit the supplier quotes. The number and the price
    // stay exactly as typed; orderLineToStock is what turns them back into shelf units at the
    // moment the order becomes a voucher, which is the only document that moves stock.
    const orderUnit = line.inOrderUnit ? (item?.orderUnit?.trim() ?? '') : '';
    return {
      ledgerName: item?.name ?? '',
      taxable: round2(qty * rate),
      gstRate: toNumber(line.gstRate),
      stockItemId: item?.id,
      quantity: qty,
      rate,
      unit: orderUnit || item?.unit,
      hsn: item?.hsn,
    };
  });

  const draftPartyState = (draft?.partyGstin.trim() || '').slice(0, 2);
  const intraState = !draftPartyState || draftPartyState === client.stateCode;
  const draftTotals = computeVoucherTotals(draftLines, intraState);

  const save = () => {
    if (!draft) return;
    setError('');
    if (!draft.partyName.trim()) {
      setError('Party name is required.');
      return;
    }
    if (draftLines.length === 0 || draftLines.some((line) => !line.ledgerName || line.taxable <= 0)) {
      setError('Add at least one stock item with a quantity and rate.');
      return;
    }
    const order: ErpOrder = {
      id: uid('ord'),
      clientId: client.id,
      kind: draft.kind,
      number: nextOrderNumber(dataset.orders, draft.kind, draft.date),
      date: draft.date,
      partyName: draft.partyName.trim(),
      partyGstin: draft.partyGstin.trim().toUpperCase() || undefined,
      validUntil: draft.validUntil || undefined,
      lines: draftLines,
      total: draftTotals.total,
      status: 'open',
      notes: draft.notes.trim() || undefined,
      createdAt: nowISO(),
    };
    dispatch({ type: 'order/create', clientId: client.id, order });
    toast(`${KIND_META[order.kind].label} ${order.number} created`, 'success');
    setDraft(null);
  };

  const convert = (order: ErpOrder) => {
    // P-158 — the order keeps the supplier's unit so the printed document reads the way it was
    // quoted; the voucher is re-expressed in the item's stock unit here, because this is the
    // document that moves stock and fills a GST return's quantity column.
    const lines = order.lines.map((line) => orderLineToStock(dataset.stockItems, line));
    const partyState = (order.partyGstin ?? '').slice(0, 2);
    const totals = computeVoucherTotals(
      lines,
      !partyState || partyState === client.stateCode,
    );
    const voucher: Voucher = {
      id: uid('vch'),
      clientId: client.id,
      number: nextVoucherNumber(dataset.vouchers, order.kind === 'purchase_order' ? 'purchase' : 'sales', today),
      type: order.kind === 'purchase_order' ? 'purchase' : 'sales',
      date: today,
      partyName: order.partyName,
      partyGstin: order.partyGstin,
      narration: `Converted from ${KIND_META[order.kind].label.toLowerCase()} ${order.number}`,
      lines,
      ...totals,
      createdAt: nowISO(),
      orderId: order.id,
    };
    dispatch({
      type: 'order/convert',
      clientId: client.id,
      orderId: order.id,
      voucher,
      entries: voucherToLedgerEntries(voucher, dataset.accounts),
    });
    toast(
      `${order.number} billed as ${voucher.number} · ${formatINRDecimal(voucher.total)}`,
      'success',
    );
    setSelectedId(null);
  };

  const cancel = () => {
    if (!cancelTarget) return;
    dispatch({
      type: 'order/status',
      clientId: client.id,
      orderId: cancelTarget.id,
      status: 'cancelled',
    });
    toast(`${cancelTarget.number} cancelled`, 'success');
    setCancelTarget(null);
  };

  return (
    <div className="space-y-4">
      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-sm border border-border bg-muted/60 p-1">
            {(['all', 'quotation', 'sales_order', 'delivery_challan', 'purchase_order'] as Filter[]).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className={cn(
                  'rounded-sm px-2.5 py-1.5 text-xs font-medium transition-colors',
                  filter === id
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {id === 'all' ? 'All' : KIND_META[id].label}
                <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                  {counts[id]}
                </span>
              </button>
            ))}
          </div>
          <Button size="sm" onClick={() => openNew()}>
            <Plus className="size-3.5" />
            New order
          </Button>
        </div>
        <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
          Quotations, sales orders, purchase orders and delivery challans stay outside the
          ledger until you convert them to a sales or purchase voucher.
        </p>
      </section>

      {orders.length === 0 ? (
        <div className="rounded-sm border border-dashed border-border bg-card px-5 py-10 text-center">
          <p className="font-serif text-lg">No {filter === 'all' ? 'orders' : `${KIND_META[filter].label.toLowerCase()}s`} yet.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Raise a quotation, then convert it when the customer confirms.
          </p>
          <Button size="sm" className="mt-4" onClick={() => openNew(filter === 'all' ? 'quotation' : filter)}>
            <Plus className="size-3.5" />
            New order
          </Button>
        </div>
      ) : (
        <Table minWidth={900}>
          <THead>
            <tr>
              <Th>Order</Th>
              <Th>Date</Th>
              <Th>Party</Th>
              <Th align="right">Items</Th>
              <Th align="right">Total</Th>
              <Th>Status</Th>
              <Th align="right">Actions</Th>
            </tr>
          </THead>
          <tbody>
            {orders.map((order) => (
              <Tr key={order.id}>
                <Td>
                  <p className="font-mono text-xs">{order.number}</p>
                  <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                    {KIND_META[order.kind].label}
                  </p>
                </Td>
                <Td mono>{formatShortDate(order.date)}</Td>
                <Td>
                  <p className="text-xs">{order.partyName}</p>
                  <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                    {order.partyGstin || 'Unregistered'}
                  </p>
                </Td>
                <Td align="right" mono>
                  {order.lines.length}
                </Td>
                <Td align="right" mono>
                  {formatINR(order.total)}
                </Td>
                <Td>
                  <OrderStatusBadge status={order.status} />
                </Td>
                <Td align="right">
                  <span className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={`View ${order.number}`}
                      onClick={() => setSelectedId(order.id)}
                      className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <Eye className="size-3.5" />
                    </button>
                    {order.status !== 'closed' && order.status !== 'cancelled' ? (
                      <>
                        <button
                          type="button"
                          aria-label={`Convert ${order.number} to voucher`}
                          title={
                            order.kind === 'purchase_order'
                              ? 'Convert to purchase voucher'
                              : 'Convert to sales invoice'
                          }
                          onClick={() => convert(order)}
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-primary"
                        >
                          <ArrowRightLeft className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Cancel ${order.number}`}
                          title="Cancel order"
                          onClick={() => setCancelTarget(order)}
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red"
                        >
                          <Ban className="size-3.5" />
                        </button>
                      </>
                    ) : null}
                  </span>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}

      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        Convert with the arrow action · billed orders close automatically · demo documents
      </p>

      <Dialog
        open={Boolean(draft)}
        onClose={() => setDraft(null)}
        title="Create order document"
        description="Pick a quote, order or challan, then add item lines from inventory."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={save}>
              <FileText className="size-3.5" />
              Save {draft ? KIND_META[draft.kind].label.toLowerCase() : 'order'}
            </Button>
          </>
        }
      >
        {draft ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Document type" htmlFor="order-kind">
                <Select
                  id="order-kind"
                  value={draft.kind}
                  onChange={(event) =>
                    setDraft({ ...draft, kind: event.target.value as OrderKind })
                  }
                >
                  {(Object.keys(KIND_META) as OrderKind[]).map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_META[kind].label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Date" htmlFor="order-date">
                <Input
                  id="order-date"
                  type="date"
                  value={draft.date}
                  onChange={(event) => setDraft({ ...draft, date: event.target.value })}
                  className="font-mono text-xs"
                />
              </Field>
              <Field label="Party name" htmlFor="order-party" error={error}>
                <Input
                  data-autofocus
                  id="order-party"
                  list="order-parties"
                  value={draft.partyName}
                  onChange={(event) => setDraft({ ...draft, partyName: event.target.value })}
                  placeholder="Mehta Garments"
                />
              </Field>
              <Field label="Party GSTIN (optional)" htmlFor="order-gstin">
                <Input
                  id="order-gstin"
                  value={draft.partyGstin}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      partyGstin: event.target.value.toUpperCase().slice(0, 15),
                    })
                  }
                  placeholder="27AABCM1234K1Z5"
                  className="font-mono text-xs uppercase"
                />
              </Field>
              <Field label="Valid until (optional)" htmlFor="order-valid">
                <Input
                  id="order-valid"
                  type="date"
                  value={draft.validUntil}
                  onChange={(event) => setDraft({ ...draft, validUntil: event.target.value })}
                  className="font-mono text-xs"
                />
              </Field>
              <Field label="Notes (optional)" htmlFor="order-notes">
                <Input
                  id="order-notes"
                  value={draft.notes}
                  onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                  placeholder="Deliver before Diwali"
                />
              </Field>
            </div>

            <div className="rounded-sm border border-border">
              <div className="flex items-center justify-between border-b border-border px-3 py-2">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Item lines
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={draft.lines.length >= 8}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      lines: [...draft.lines, newLine()],
                    })
                  }
                >
                  <Plus className="size-3.5" />
                  Add item
                </Button>
              </div>
              <div className="divide-y divide-border">
                {draft.lines.map((line, index) => {
                  const item = dataset.stockItems.find((entry) => entry.id === line.stockItemId);
                  const amount = round2(toNumber(line.qty) * toNumber(line.rate));
                  return (
                    <div key={line.id} className="grid gap-2 px-3 py-2.5 sm:grid-cols-12">
                      <div className="sm:col-span-5">
                        <label
                          htmlFor={`${line.id}-item`}
                          className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
                        >
                          Item {index + 1}
                        </label>
                        <Select
                          id={`${line.id}-item`}
                          value={line.stockItemId}
                          onChange={(event) => {
                            const next = dataset.stockItems.find(
                              (entry) => entry.id === event.target.value,
                            );
                            patchLine(line.id, {
                              stockItemId: event.target.value,
                              rate: next ? String(next.openingRate) : line.rate,
                              gstRate: next ? String(next.gstRate) : line.gstRate,
                              // P-158 — the new item may not be ordered in the old item's unit.
                              inOrderUnit: next?.orderUnit ? line.inOrderUnit : false,
                            });
                          }}
                          className="mt-1 font-mono text-xs"
                        >
                          <option value="">Select stock item</option>
                          {dataset.stockItems.map((entry) => (
                            <option key={entry.id} value={entry.id}>
                              {entry.name} ({entry.sku})
                            </option>
                          ))}
                        </Select>
                      </div>
                      <div className="sm:col-span-2">
                        <label
                          htmlFor={`${line.id}-qty`}
                          className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
                        >
                          Qty{' '}
                          {line.inOrderUnit && item?.orderUnit
                            ? `(${item.orderUnit})`
                            : item?.unit
                              ? `(${item.unit})`
                              : ''}
                        </label>
                        <Input
                          id={`${line.id}-qty`}
                          inputMode="decimal"
                          value={line.qty}
                          onChange={(event) =>
                            patchLine(line.id, {
                              qty: event.target.value.replace(/[^\d.]/g, ''),
                            })
                          }
                          className="mt-1 font-mono text-xs tabular-nums"
                        />
                        {item?.orderUnit ? (
                          <label
                            htmlFor={`${line.id}-order-unit`}
                            className="mt-1.5 flex items-center gap-1.5 text-[10px] text-muted-foreground"
                          >
                            <input
                              id={`${line.id}-order-unit`}
                              type="checkbox"
                              checked={Boolean(line.inOrderUnit)}
                              onChange={(event) =>
                                patchLine(line.id, { inOrderUnit: event.target.checked })
                              }
                              className="size-3.5 accent-[var(--color-primary)]"
                            />
                            In {item.orderUnit}
                          </label>
                        ) : null}
                      </div>
                      <div className="sm:col-span-2">
                        <label
                          htmlFor={`${line.id}-rate`}
                          className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
                        >
                          Rate ₹/{line.inOrderUnit && item?.orderUnit ? item.orderUnit : item?.unit ?? 'unit'}
                        </label>
                        <Input
                          id={`${line.id}-rate`}
                          inputMode="decimal"
                          value={line.rate}
                          onChange={(event) =>
                            patchLine(line.id, {
                              rate: event.target.value.replace(/[^\d.]/g, ''),
                            })
                          }
                          className="mt-1 font-mono text-xs tabular-nums"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label
                          htmlFor={`${line.id}-gst`}
                          className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
                        >
                          GST
                        </label>
                        <Select
                          id={`${line.id}-gst`}
                          value={line.gstRate}
                          onChange={(event) => patchLine(line.id, { gstRate: event.target.value })}
                          className="mt-1 font-mono text-xs"
                        >
                          {[0, 5, 12, 18, 28].map((rate) => (
                            <option key={rate} value={rate}>
                              {rate}%
                            </option>
                          ))}
                        </Select>
                      </div>
                      <div className="flex items-end justify-between gap-2 sm:col-span-1">
                        <span className="font-mono text-xs tabular-nums text-muted-foreground">
                          {amount ? formatINR(amount) : '—'}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove item ${index + 1}`}
                          disabled={draft.lines.length === 1}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              lines: draft.lines.filter((entry) => entry.id !== line.id),
                            })
                          }
                          className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red disabled:pointer-events-none disabled:opacity-30"
                        >
                          <Ban className="size-3.5" />
                        </button>
                      </div>
                      {item ? (
                        <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground sm:col-span-12">
                          HSN {item.hsn} · {item.unit} · {item.godown}
                          {line.inOrderUnit && item.orderUnit
                            ? ` · 1 ${item.orderUnit} = ${item.orderFactor || 1} ${item.unit} · bills as ${orderToBase(item, toNumber(line.qty))} ${item.unit}`
                            : ''}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-3 py-2 text-xs">
                <span className="text-muted-foreground">
                  {intraState ? 'CGST + SGST' : 'IGST'} · tax{' '}
                  {formatINRDecimal(draftTotals.cgst + draftTotals.sgst + draftTotals.igst)}
                </span>
                <span className="font-mono font-medium tabular-nums">
                  Total {formatINRDecimal(draftTotals.total)}
                </span>
              </div>
            </div>
            <datalist id="order-parties">
              {dataset.accounts
                .filter((account) => account.group === 'debtor' || account.group === 'creditor')
                .map((account) => (
                  <option key={account.id} value={account.name} />
                ))}
            </datalist>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {KIND_META[draft.kind].hint}. Saving creates a {KIND_META[draft.kind].label.toLowerCase()}{' '}
              only; stock and ledgers change after you convert it to a sales invoice.
            </p>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(selected)}
        onClose={() => setSelectedId(null)}
        title={selected?.number ?? 'Order'}
        description={
          selected
            ? `${KIND_META[selected.kind].label} · ${formatDate(selected.date)} · ${selected.partyName}`
            : undefined
        }
        size="lg"
        footer={
          selected ? (
            <>
              <Button variant="secondary" size="sm" onClick={() => setSelectedId(null)}>
                Close
              </Button>
              {selected.status !== 'closed' && selected.status !== 'cancelled' ? (
                <Button size="sm" onClick={() => convert(selected)}>
                  <ArrowRightLeft className="size-3.5" />
                  {selected.kind === 'purchase_order' ? 'Convert to purchase' : 'Convert to invoice'}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {selected ? (
          <div className="space-y-3">
            <div className="grid gap-3 rounded-sm border border-border bg-muted/40 px-3.5 py-3 sm:grid-cols-4">
              <div>
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  Status
                </p>
                <div className="mt-1">
                  <OrderStatusBadge status={selected.status} />
                </div>
              </div>
              <div>
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  GSTIN
                </p>
                <p className="mt-1 font-mono text-xs">{selected.partyGstin || 'Unregistered'}</p>
              </div>
              <div>
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  Valid until
                </p>
                <p className="mt-1 font-mono text-xs">
                  {selected.validUntil ? formatDate(selected.validUntil) : '—'}
                </p>
              </div>
              <div>
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  Total
                </p>
                <p className="mt-1 font-mono text-sm tabular-nums">{formatINRDecimal(selected.total)}</p>
              </div>
            </div>
            <Table minWidth={560}>
              <THead>
                <tr>
                  <Th>Item</Th>
                  <Th align="right">Qty</Th>
                  <Th align="right">Rate</Th>
                  <Th align="right">GST</Th>
                  <Th align="right">Taxable</Th>
                </tr>
              </THead>
              <tbody>
                {selected.lines.map((line, index) => (
                  <Tr key={`${selected.id}-line-${index}`}>
                    <Td>
                      <p className="text-xs">{line.ledgerName}</p>
                      {line.hsn ? (
                        <p className="font-mono text-[9px] text-muted-foreground">
                          HSN {line.hsn} · {line.unit}
                        </p>
                      ) : null}
                    </Td>
                    <Td align="right" mono>
                      {line.quantity ?? '—'}
                    </Td>
                    <Td align="right" mono>
                      {line.rate ? formatINRDecimal(line.rate) : '—'}
                    </Td>
                    <Td align="right" mono>
                      {line.gstRate}%
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(line.taxable)}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            {selected.notes ? (
              <p className="rounded-sm border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
                {selected.notes}
              </p>
            ) : null}
            {selected.convertedVoucherId ? (
              <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-brand-green">
                Billed ·{' '}
                {dataset.vouchers.find((voucher) => voucher.id === selected.convertedVoucherId)
                  ?.number ?? 'sales voucher'}
              </p>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title="Cancel this order?"
        description="The document stays in the register as cancelled and cannot be billed."
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setCancelTarget(null)}>
              Keep open
            </Button>
            <Button variant="destructive" size="sm" onClick={cancel}>
              Cancel order
            </Button>
          </>
        }
      >
        <p className="text-sm">
          <span className="font-mono">{cancelTarget?.number}</span> · {cancelTarget?.partyName}
        </p>
      </Dialog>
    </div>
  );
}

function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const meta = STATUS_META[status];
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-xs', meta.className)}>
      <span className={cn('size-1.5 rounded-full', meta.dot)} />
      {meta.label}
    </span>
  );
}
