import { Banknote, Printer, Search, ShoppingCart, Trash2, Wallet } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { Voucher, VoucherLine } from '@/types/erp';
import { cn } from '@/lib/cn';
import { nowISO } from '@/lib/date';
import { computeVoucherTotals, nextVoucherNumber, voucherToLedgerEntries } from '@/lib/gst';
import { uid } from '@/lib/id';
import { stockSummary } from '@/lib/inventory';
import { formatINRDecimal, round2, toNumber } from '@/lib/money';
import { printVoucherFor } from '@/lib/print';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';

type PaymentChoice = 'cash' | 'upi' | 'card';

interface CartLine {
  id: string;
  stockItemId: string;
  name: string;
  unit: string;
  hsn: string;
  gstRate: number;
  godown: string;
  qty: string;
  rate: string;
}

const PAYMENT_META: Record<PaymentChoice, { label: string; mode: 'cash' | 'bank' }> = {
  cash: { label: 'Cash', mode: 'cash' },
  upi: { label: 'UPI', mode: 'bank' },
  card: { label: 'Card', mode: 'bank' },
};

export function PosView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);

  const [query, setQuery] = useState('');
  const [customer, setCustomer] = useState('');
  const [intraState, setIntraState] = useState(true);
  const [payment, setPayment] = useState<PaymentChoice>('cash');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [lastBill, setLastBill] = useState<{ number: string; total: number } | null>(null);

  const rows = useMemo(() => stockSummary(dataset, today), [dataset, today]);
  const byId = useMemo(
    () => new Map(rows.map((row) => [row.item.id, row])),
    [rows],
  );

  const needle = query.trim().toLowerCase();
  const tiles = rows.filter(
    (row) =>
      !needle ||
      row.item.name.toLowerCase().includes(needle) ||
      row.item.sku.toLowerCase().includes(needle) ||
      row.item.hsn.includes(needle),
  );

  const voucherLines: VoucherLine[] = cart.map((line) => ({
    ledgerName: line.name,
    taxable: round2(toNumber(line.qty) * toNumber(line.rate)),
    gstRate: line.gstRate,
    stockItemId: line.stockItemId,
    quantity: toNumber(line.qty),
    rate: toNumber(line.rate),
    unit: line.unit,
    hsn: line.hsn,
    godown: line.godown,
  }));
  const totals = computeVoucherTotals(voucherLines, intraState);

  const addToCart = (itemId: string) => {
    const row = byId.get(itemId);
    if (!row) return;
    setCart((previous) => {
      const existing = previous.find((line) => line.stockItemId === itemId);
      if (existing) {
        return previous.map((line) =>
          line.stockItemId === itemId
            ? { ...line, qty: String(toNumber(line.qty) + 1) }
            : line,
        );
      }
      return [
        ...previous,
        {
          id: uid('pos'),
          stockItemId: row.item.id,
          name: row.item.name,
          unit: row.item.unit,
          hsn: row.item.hsn,
          gstRate: row.item.gstRate,
          godown: row.item.godown,
          qty: '1',
          rate: String(row.item.openingRate),
        },
      ];
    });
  };

  const updateLine = (id: string, patch: Partial<CartLine>) => {
    setCart((previous) =>
      previous.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  };

  const removeLine = (id: string) => {
    setCart((previous) => previous.filter((line) => line.id !== id));
  };

  const settle = (print: boolean) => {
    if (cart.length === 0) {
      toast('Add at least one item to the bill.', 'error');
      return;
    }
    const partyName = customer.trim() || 'Counter sale';
    const salesNumber = nextVoucherNumber(dataset.vouchers, 'sales', today);
    const now = nowISO();

    const sales: Voucher = {
      id: uid('vch'),
      clientId: client.id,
      number: salesNumber,
      type: 'sales',
      date: today,
      partyName,
      narration: 'POS counter sale',
      lines: voucherLines,
      ...totals,
      createdAt: now,
    };
    const receipt: Voucher = {
      id: uid('vch'),
      clientId: client.id,
      number: nextVoucherNumber(dataset.vouchers, 'receipt', today),
      type: 'receipt',
      date: today,
      partyName,
      narration: `POS settlement against ${salesNumber} · ${PAYMENT_META[payment].label}`,
      lines: [],
      subtotal: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: totals.total,
      createdAt: now,
      paymentMode: PAYMENT_META[payment].mode,
    };

    dispatch({
      type: 'voucher/create',
      clientId: client.id,
      voucher: sales,
      entries: voucherToLedgerEntries(sales, dataset.accounts),
    });
    dispatch({
      type: 'voucher/create',
      clientId: client.id,
      voucher: receipt,
      entries: voucherToLedgerEntries(receipt, dataset.accounts),
    });

    setLastBill({ number: salesNumber, total: totals.total });
    if (print) printVoucherFor(dataset, client, sales);
    toast(`${salesNumber} billed · ${formatINRDecimal(totals.total)}`, 'success');
    setCart([]);
  };

  return (
    <div className="space-y-4">
      <section className="grid gap-3 rounded-sm border border-border bg-card px-4 py-3 lg:grid-cols-[1fr_1fr_auto]">
        <label className="block">
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Customer
          </span>
          <Input
            value={customer}
            onChange={(event) => setCustomer(event.target.value)}
            placeholder="Counter sale (walk-in)"
            className="mt-1"
          />
        </label>
        <div className="flex flex-col gap-1">
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Supply
          </span>
          <div className="inline-flex flex-wrap items-center gap-1 rounded-sm border border-border bg-muted/60 p-1">
            {(
              [
                ['intra', 'Within state · CGST+SGST'],
                ['inter', 'Outside state · IGST'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={intraState === (id === 'intra')}
                onClick={() => setIntraState(id === 'intra')}
                className={cn(
                  'rounded-sm px-2.5 py-1.5 text-xs font-medium transition-colors',
                  intraState === (id === 'intra')
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Payment mode
          </span>
          <div className="inline-flex flex-wrap items-center gap-1 rounded-sm border border-border bg-muted/60 p-1">
            {(Object.keys(PAYMENT_META) as PaymentChoice[]).map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={payment === choice}
                onClick={() => setPayment(choice)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-xs font-medium transition-colors',
                  payment === choice
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {choice === 'cash' ? (
                  <Wallet className="size-3.5" />
                ) : (
                  <Banknote className="size-3.5" />
                )}
                {PAYMENT_META[choice].label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-[1fr_400px]">
        <section className="rounded-sm border border-border bg-card">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
            <h2 className="font-serif text-base">Items</h2>
            <div className="relative w-56">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Name, SKU or HSN"
                className="w-full rounded-sm border border-border bg-background py-1.5 pl-7 pr-2 text-xs outline-none focus:border-primary"
              />
            </div>
          </div>
          <div className="grid max-h-[460px] grid-cols-2 gap-2 overflow-y-auto p-3 sm:grid-cols-3 lg:grid-cols-4">
            {tiles.length === 0 ? (
              <p className="col-span-full py-8 text-center text-xs text-muted-foreground">
                No items match “{query}”.
              </p>
            ) : (
              tiles.map((row) => (
                <button
                  key={row.item.id}
                  type="button"
                  onClick={() => addToCart(row.item.id)}
                  className="rounded-sm border border-border bg-background p-3 text-left transition-colors hover:border-primary"
                >
                  <p className="text-xs font-medium leading-snug">{row.item.name}</p>
                  <p className="mt-1 font-mono text-[9px] text-muted-foreground">
                    {row.item.sku} · HSN {row.item.hsn}
                  </p>
                  <p className="mt-2 flex items-baseline justify-between">
                    <span className="font-mono text-xs">{formatINRDecimal(row.item.openingRate)}</span>
                    <span
                      className={cn(
                        'font-mono text-[9px]',
                        row.closingQty <= row.item.reorderLevel
                          ? 'text-brand-amber'
                          : 'text-muted-foreground',
                      )}
                    >
                      {row.closingQty} {row.item.unit}
                    </span>
                  </p>
                </button>
              ))
            )}
          </div>
        </section>

        <section className="flex flex-col rounded-sm border border-border bg-card">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <h2 className="inline-flex items-center gap-2 font-serif text-base">
              <ShoppingCart className="size-4" />
              Current bill
            </h2>
            {lastBill ? (
              <p className="font-mono text-[10px] text-muted-foreground">
                Last: {lastBill.number} · {formatINRDecimal(lastBill.total)}
              </p>
            ) : null}
          </div>
          <div className="max-h-[300px] flex-1 space-y-2 overflow-y-auto px-3 py-3">
            {cart.length === 0 ? (
              <p className="py-10 text-center text-xs text-muted-foreground">
                Tap an item to start the bill.
              </p>
            ) : (
              cart.map((line) => {
                const available = byId.get(line.stockItemId)?.closingQty ?? 0;
                const over = toNumber(line.qty) > available;
                const taxable = round2(toNumber(line.qty) * toNumber(line.rate));
                return (
                  <div
                    key={line.id}
                    className="rounded-sm border border-border bg-background px-2.5 py-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-medium">{line.name}</p>
                        <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                          GST {line.gstRate}% · HSN {line.hsn}
                          {over ? ' · exceeds stock' : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove ${line.name}`}
                        onClick={() => removeLine(line.id)}
                        className="rounded-sm p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-brand-red"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        aria-label={`Quantity of ${line.name}`}
                        inputMode="decimal"
                        value={line.qty}
                        onChange={(event) =>
                          updateLine(line.id, {
                            qty: event.target.value.replace(/[^\d.]/g, ''),
                          })
                        }
                        className={cn(
                          'h-7 w-14 rounded-sm border border-border bg-background px-1.5 text-center font-mono text-xs outline-none focus:border-primary',
                          over && 'border-brand-amber',
                        )}
                      />
                      <span className="text-[10px] text-muted-foreground">× ₹</span>
                      <input
                        aria-label={`Rate of ${line.name}`}
                        inputMode="decimal"
                        value={line.rate}
                        onChange={(event) =>
                          updateLine(line.id, {
                            rate: event.target.value.replace(/[^\d.]/g, ''),
                          })
                        }
                        className="h-7 w-20 rounded-sm border border-border bg-background px-1.5 text-right font-mono text-xs outline-none focus:border-primary"
                      />
                      <span className="ml-auto font-mono text-xs font-medium">
                        {formatINRDecimal(taxable)}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          <div className="space-y-1.5 border-t border-border px-4 py-3 font-mono text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Taxable</span>
              <span>{formatINRDecimal(totals.subtotal)}</span>
            </div>
            {intraState ? (
              <>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">CGST</span>
                  <span>{formatINRDecimal(totals.cgst)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">SGST</span>
                  <span>{formatINRDecimal(totals.sgst)}</span>
                </div>
              </>
            ) : (
              <div className="flex justify-between">
                <span className="text-muted-foreground">IGST</span>
                <span>{formatINRDecimal(totals.igst)}</span>
              </div>
            )}
            <div className="flex justify-between border-t border-border pt-1.5 text-sm font-semibold">
              <span>Total</span>
              <span>{formatINRDecimal(totals.total)}</span>
            </div>
            <div className="flex gap-1.5 pt-2">
              <Button size="sm" className="flex-1" onClick={() => settle(true)} disabled={!cart.length}>
                <Printer className="size-3.5" />
                Settle &amp; print
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="flex-1"
                onClick={() => settle(false)}
                disabled={!cart.length}
              >
                Settle
              </Button>
            </div>
          </div>
        </section>
      </div>
      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        Every bill posts the sale plus an immediate cash/UPI/card receipt, so counter sales never
        sit in receivables · demo only
      </p>
    </div>
  );
}
