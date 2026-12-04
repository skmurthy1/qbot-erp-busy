import { FileDown, Printer, Settings2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/components/ui/Toast';
import type { TenantClient } from '@/types/admin';
import type { ErpDataset, PrintLayout, Voucher } from '@/types/erp';
import { cn } from '@/lib/cn';
import { PRINT_LAYOUTS, layoutName, normalizeInvoicePrintSettings } from '@/lib/printSettings';
import { pickPrintTemplate, voucherPrintExtras } from '@/lib/printTemplates';
import { printVoucher, voucherHtml } from '@/lib/print';
import { navigate } from '@/lib/route';
import { useAppDispatch } from '@/state/AppStateProvider';
import { useOperator } from './OperatorContext';

/** The sheet layouts as thumbnails — the same renderer, scaled down. */
function LayoutThumb({ html, label }: { html: string; label: string }) {
  return (
    <div className="relative h-24 overflow-hidden rounded-sm border border-border bg-white">
      <iframe
        title={`${label} thumbnail`}
        srcDoc={html}
        tabIndex={-1}
        aria-hidden
        className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
        style={{ width: '794px', height: '1123px', transform: 'scale(0.16)' }}
      />
    </div>
  );
}

/**
 * The print/preview screen behind a posted voucher's Print button. It offers the three
 * layouts with a live preview, prints through the workspace's saved settings, and
 * remembers the layout the operator picked for the next print.
 */
export function VoucherPrintDialog({
  open,
  onClose,
  client,
  dataset,
  voucher,
}: {
  open: boolean;
  onClose: () => void;
  client: TenantClient;
  dataset: ErpDataset;
  voucher: Voucher | null;
}) {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { operator } = useOperator();
  const settings = useMemo(
    () => normalizeInvoicePrintSettings(dataset.invoicePrint),
    [dataset.invoicePrint],
  );
  const [layout, setLayout] = useState<PrintLayout>(settings.layout);

  useEffect(() => {
    if (open) setLayout(normalizeInvoicePrintSettings(dataset.invoicePrint).layout);
  }, [open, voucher?.id, dataset.invoicePrint]);

  const extras = useMemo(
    () => (voucher ? voucherPrintExtras(dataset, client, voucher) : undefined),
    [dataset, client, voucher],
  );
  const template = useMemo(
    () => (voucher ? pickPrintTemplate(dataset.printTemplates, voucher.type) : null),
    [dataset.printTemplates, voucher],
  );

  const render = (next: PrintLayout) =>
    voucher
      ? voucherHtml(client, voucher, template, extras, { ...settings, layout: next })
      : '';

  const preview = useMemo(
    () => render(layout),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, voucher, template, extras, settings, layout],
  );

  const remember = () => {
    if (layout === settings.layout) return;
    dispatch({
      type: 'print/settings',
      clientId: client.id,
      settings: { ...settings, layout },
      actor: operator?.name || client.ownerName,
    });
  };

  const print = (pdf: boolean) => {
    if (!voucher) return;
    remember();
    printVoucher(
      client,
      voucher,
      dataset.config.printCopies,
      template,
      extras,
      { ...settings, layout },
    );
    toast(
      pdf
        ? 'Choose “Save as PDF” as the destination in the print dialog.'
        : 'Print dialog opened with the selected sheet.',
      'default',
    );
  };

  const openSettings = () => {
    onClose();
    navigate({ area: 'erp', erpScreen: 'print-settings' });
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Print invoice"
      description={
        voucher
          ? `${voucher.number} · ${voucher.partyName} · preview and choose the sheet`
          : 'Preview and choose the sheet'
      }
      size="lg"
      className="max-w-5xl"
      footer={
        <>
          <Button variant="ghost" onClick={openSettings}>
            <Settings2 className="mr-1 size-4" aria-hidden />
            Print settings
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button variant="secondary" onClick={() => print(true)}>
            <FileDown className="mr-1 size-4" aria-hidden />
            Save as PDF
          </Button>
          <Button onClick={() => print(false)}>
            <Printer className="mr-1 size-4" aria-hidden />
            Print
          </Button>
        </>
      }
    >
      {voucher ? (
        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {PRINT_LAYOUTS.map((row) => {
              const active = layout === row.id;
              return (
                <button
                  key={row.id}
                  type="button"
                  data-layout-option={row.id}
                  aria-pressed={active}
                  onClick={() => setLayout(row.id)}
                  className={cn(
                    'space-y-1.5 rounded-sm border p-2 text-left transition-colors',
                    active
                      ? 'border-primary ring-1 ring-primary/30'
                      : 'border-border hover:border-primary/40 hover:bg-muted/30',
                  )}
                >
                  <LayoutThumb html={render(row.id)} label={row.name} />
                  <span className="block text-xs font-medium">{row.name}</span>
                  <span className="block font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                    {row.paper}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Live preview · {layoutName(layout)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              The chosen layout is remembered for this workspace.
            </p>
          </div>
          <iframe
            title="Invoice print preview"
            srcDoc={preview}
            className="h-[520px] w-full rounded-sm border border-border bg-white"
          />
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Print and Save as PDF both use this sheet. In the browser dialog, pick a printer
            or “Save as PDF” as the destination.
          </p>
        </div>
      ) : null}
    </Dialog>
  );
}
