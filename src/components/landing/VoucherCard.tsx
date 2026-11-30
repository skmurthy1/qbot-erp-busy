import { cn } from '@/lib/cn';

const ROWS = [
  { item: 'Cotton shirts', hsn: '6205', qty: '40 pcs', amount: '11,500.00' },
  { item: 'Denim jeans', hsn: '6203', qty: '25 pcs', amount: '18,000.00', highlight: true },
  { item: 'Fabric rolls', hsn: '5407', qty: '12 rolls', amount: '11,000.00' },
];

const TOTALS = [
  { label: 'Subtotal', value: '40,500.00' },
  { label: 'CGST 9%', value: '3,645.00' },
  { label: 'SGST 9%', value: '3,645.00' },
];

export function VoucherCard({ className }: { className?: string }) {
  return (
    <figure
      className={cn(
        'overflow-hidden rounded-sm border border-border bg-card shadow-[0_24px_60px_-36px_rgba(30,28,24,0.55)]',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 bg-primary px-4 py-2 text-primary-foreground">
        <span className="font-mono text-[10px] uppercase tracking-[0.18em]">
          Sales voucher
        </span>
        <span className="font-mono text-[10px] tracking-wide">
          NX/2026-27/0042 · 16 Nov 2026
        </span>
      </div>

      <div className="space-y-4 px-4 py-4 sm:px-5">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
          <div>
            <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
              Party a/c
            </p>
            <p className="mt-0.5 font-medium">Mehta Garments</p>
            <p className="font-mono text-[10px] text-muted-foreground">
              27AABCM1234K1Z5
            </p>
          </div>
          <div>
            <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
              Place of supply
            </p>
            <p className="mt-0.5 font-medium">27 — Maharashtra</p>
            <p className="font-mono text-[10px] text-muted-foreground">CGST / SGST</p>
          </div>
        </div>

        <div>
          <div className="grid grid-cols-[minmax(0,1fr)_3.25rem_4rem_5.5rem] gap-x-2 border-b border-border pb-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
            <span>Item</span>
            <span>HSN</span>
            <span className="text-right">Qty</span>
            <span className="text-right">Amount</span>
          </div>
          {ROWS.map((row) => (
            <div
              key={row.item}
              className={cn(
                'grid grid-cols-[minmax(0,1fr)_3.25rem_4rem_5.5rem] items-center gap-x-2 py-1.5 text-xs',
                row.highlight && '-mx-2 rounded-sm bg-highlight px-2',
              )}
            >
              <span className="truncate">{row.item}</span>
              <span className="font-mono text-[10px] text-muted-foreground">{row.hsn}</span>
              <span className="text-right font-mono text-[10px] tabular-nums text-muted-foreground">
                {row.qty}
              </span>
              <span className="text-right font-mono text-[11px] tabular-nums">
                {row.amount}
              </span>
            </div>
          ))}
        </div>

        <div className="ml-auto w-full max-w-[15rem] space-y-1 border-t border-border pt-2.5 text-xs">
          {TOTALS.map((total) => (
            <div key={total.label} className="flex items-center justify-between gap-4">
              <span className="text-muted-foreground">{total.label}</span>
              <span className="font-mono tabular-nums">{total.value}</span>
            </div>
          ))}
          <div className="flex items-center justify-between gap-4 border-t border-border pt-1.5 text-sm font-medium">
            <span>Total</span>
            <span className="font-mono tabular-nums">47,790.00</span>
          </div>
        </div>
      </div>

      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-4 py-2 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
        <span>GSTIN 27AABCS1429B1Z1</span>
        <span>CGST 9% · SGST 9%</span>
      </figcaption>
    </figure>
  );
}
