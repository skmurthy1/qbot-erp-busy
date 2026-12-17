import { Check, ImagePlus, Printer, RotateCcw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { InvoicePrintSettings, PrintLayout, Voucher } from '@/types/erp';
import { cn } from '@/lib/cn';
import {
  MAX_LOGO_BYTES,
  PRINT_LAYOUTS,
  PRINT_TOGGLE_ROWS,
  defaultInvoicePrintSettings,
  invoiceHeading,
  layoutName,
  normalizeInvoicePrintSettings,
} from '@/lib/printSettings';
import { companyPrintProfile, pickPrintTemplate, voucherPrintExtras } from '@/lib/printTemplates';
import { voucherHtml } from '@/lib/print';
import { navigate } from '@/lib/route';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';
import { activeVouchers } from '@/lib/dataset';

/**
 * "Configure Sales Invoice" — the BUSY print-settings screen.
 *
 * One settings object per workspace decides what a sales paper says and which blocks it
 * carries. The screen edits a draft and only writes it on Save; the live preview below
 * re-renders through the same `voucherHtml` the print button uses, so a switch cannot
 * describe one sheet and print another.
 */

/** A bill rich enough that every switch has something to show. */
const DEMO_BILL: Voucher = {
  id: 'cfg-demo',
  clientId: 'cfg-demo',
  number: 'SAL/2026-27/0417',
  type: 'sales',
  date: '2026-11-18' as ISODate,
  partyName: 'Mehta Garments',
  partyGstin: '27AABCM1234K1Z8',
  narration: 'Against work order MGR-44 · woven lot supplied from the Pune godown',
  lines: [
    {
      ledgerName: 'Cotton greige fabric',
      description: '40s combed cotton, 63 inch width, dyed lot 22-B',
      taxable: 42000,
      gstRate: 5,
      hsn: '5208',
      quantity: 600,
      rate: 70,
      unit: 'Mtr',
    },
    {
      ledgerName: 'Garment finishing',
      description: 'Wash, press and pack at the Pune unit',
      taxable: 8000,
      gstRate: 18,
      hsn: '9988',
      quantity: 1,
      rate: 8000,
      unit: 'Lot',
    },
  ],
  subtotal: 50000,
  cgst: 3150,
  sgst: 3150,
  igst: 0,
  total: 56300,
  createdAt: '2026-11-18T09:15:00.000Z',
  paymentMode: 'bank',
};

function LayoutThumb({
  html,
  label,
}: {
  html: string;
  label: string;
}) {
  return (
    <div className="relative h-32 overflow-hidden rounded-sm border border-border bg-white">
      <iframe
        title={`${label} thumbnail`}
        srcDoc={html}
        tabIndex={-1}
        aria-hidden
        className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
        style={{ width: '794px', height: '1123px', transform: 'scale(0.2)' }}
      />
    </div>
  );
}

export function ConfigureInvoiceView({ client }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();
  const dataset = datasetFor(state, client.id);

  const saved = useMemo(() => normalizeInvoicePrintSettings(dataset.invoicePrint), [dataset.invoicePrint]);
  const [draft, setDraft] = useState<InvoicePrintSettings>(() => normalizeInvoicePrintSettings(saved));

  // A reload opens this screen before the stored workspace lands; adopt the saved settings
  // when they arrive, but never overwrite edits the operator has already made.
  const lastSaved = useRef(saved);
  useEffect(() => {
    const previous = lastSaved.current;
    lastSaved.current = saved;
    setDraft((current) =>
      JSON.stringify(current) === JSON.stringify(previous) ? saved : current,
    );
  }, [saved]);

  const canManage = can('masters.manage');
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  const sample = useMemo(() => {
    const posted = activeVouchers(dataset).find((voucher) => voucher.type === 'sales');
    return posted ?? DEMO_BILL;
  }, [dataset]);

  const extras = useMemo(
    () => voucherPrintExtras(dataset, client, sample),
    [dataset, client, sample],
  );
  const template = useMemo(
    () => pickPrintTemplate(dataset.printTemplates, sample.type),
    [dataset.printTemplates, sample.type],
  );

  const render = (layout: PrintLayout) =>
    voucherHtml(client, sample, template, extras, { ...draft, layout });

  const preview = useMemo(
    () => render(draft.layout),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, sample, template, extras, draft],
  );

  const patch = (next: Partial<InvoicePrintSettings>) => setDraft((current) => ({ ...current, ...next }));

  const toggle = (key: keyof InvoicePrintSettings['toggles']) =>
    setDraft((current) => ({
      ...current,
      toggles: { ...current.toggles, [key]: !current.toggles[key] },
    }));

  const guard = (): boolean => {
    if (canManage) return true;
    toast(`${operator?.name ?? 'This role'} cannot change print settings for this company.`, 'error');
    return false;
  };

  const save = () => {
    if (!guard()) return;
    dispatch({
      type: 'print/settings',
      clientId: client.id,
      settings: draft,
      actor: operator?.name || client.ownerName,
    });
    toast('Print settings saved. Every sales voucher prints on this sheet from now on.', 'success');
  };

  const quit = () => {
    if (dirty && !window.confirm('Discard the changes to the print settings?')) return;
    navigate({ area: 'erp', erpScreen: 'prints' });
  };

  const onLogo = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      toast('Use a PNG, JPG or WebP image for the logo.', 'error');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      toast(`The logo must be ${Math.round(MAX_LOGO_BYTES / 1024)} KB or smaller.`, 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(dataUrl)) {
        toast('That file could not be read as an image.', 'error');
        return;
      }
      setDraft((current) => ({
        ...current,
        logo: { ...current.logo, dataUrl, enabled: true },
      }));
      toast('Logo added to the draft — Save to print on it.', 'default');
    };
    reader.readAsDataURL(file);
  };

  const autoHeading = invoiceHeading({ ...draft, headingMode: 'auto' }, sample.type, Boolean(draft.companyGstin || client.gstin));
  const enabledToggles = PRINT_TOGGLE_ROWS.filter((row) => draft.toggles[row.key]).length;

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §22 Printing · UI-802 · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Print settings</h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            Configure Sales Invoice: what the heading says, which blocks print, and the
            layout a voucher uses. Saved for this workspace and applied to print and PDF.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={() => setDraft(defaultInvoicePrintSettings())}>
            <RotateCcw className="mr-1 size-4" aria-hidden />
            Restore defaults
          </Button>
          <Button variant="secondary" onClick={quit}>
            <X className="mr-1 size-4" aria-hidden />
            Quit
          </Button>
          <Button onClick={save} disabled={!canManage || !dirty}>
            <Check className="mr-1 size-4" aria-hidden />
            Save
          </Button>
        </div>
      </header>

      {!canManage ? (
        <p className="rounded-sm border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          {operator?.name ?? 'This role'} can read the settings but not change them. A role
          with company-settings rights can save.
        </p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <section className="space-y-3 rounded-sm border border-border bg-card p-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  Layout
                </p>
                <p className="text-xs text-muted-foreground">
                  Four printable sheets. The chosen one is remembered for this workspace.
                </p>
              </div>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {layoutName(draft.layout)}
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {PRINT_LAYOUTS.map((row) => {
                const active = draft.layout === row.id;
                return (
                  <button
                    key={row.id}
                    type="button"
                    data-layout-option={row.id}
                    aria-pressed={active}
                    onClick={() => patch({ layout: row.id })}
                    className={cn(
                      'space-y-2 rounded-sm border p-2 text-left transition-colors',
                      active
                        ? 'border-primary ring-1 ring-primary/30'
                        : 'border-border hover:border-primary/40 hover:bg-muted/30',
                    )}
                  >
                    <LayoutThumb html={render(row.id)} label={row.name} />
                    <span className="block text-sm font-medium">{row.name}</span>
                    <span className="block font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {row.paper}
                    </span>
                    <span className="block text-[11px] leading-relaxed text-muted-foreground">
                      {row.note}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-3 rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Heading
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Heading mode"
                htmlFor="cfg-heading-mode"
                hint={`Auto resolves to “${autoHeading || 'no heading'}” for this bill.`}
              >
                <Select
                  id="cfg-heading-mode"
                  value={draft.headingMode}
                  onChange={(event) =>
                    patch({ headingMode: event.target.value as InvoicePrintSettings['headingMode'] })
                  }
                >
                  <option value="auto">Auto (Tax Invoice / Bill of Supply)</option>
                  <option value="sale-type">As mentioned in sale type</option>
                  <option value="custom">Custom text</option>
                  <option value="none">None</option>
                </Select>
              </Field>
              {draft.headingMode === 'custom' ? (
                <Field label="Custom heading" htmlFor="cfg-custom-heading">
                  <Input
                    id="cfg-custom-heading"
                    value={draft.customHeading}
                    onChange={(event) => patch({ customHeading: event.target.value })}
                    placeholder="TAX INVOICE"
                  />
                </Field>
              ) : (
                <Field label="Custom heading" htmlFor="cfg-custom-heading" hint="Used only when the mode is Custom text.">
                  <Input id="cfg-custom-heading" value={draft.customHeading} disabled />
                </Field>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Company name" htmlFor="cfg-company-name" hint="Blank uses the workspace name.">
                <Input
                  id="cfg-company-name"
                  value={draft.companyName}
                  onChange={(event) => patch({ companyName: event.target.value })}
                  placeholder={client.businessName}
                />
              </Field>
              <Field label="Company GSTIN" htmlFor="cfg-company-gstin" hint="Blank uses the GSTIN on the workspace.">
                <Input
                  id="cfg-company-gstin"
                  value={draft.companyGstin}
                  onChange={(event) => patch({ companyGstin: event.target.value })}
                  placeholder={client.gstin}
                  className="font-mono uppercase"
                />
              </Field>
              <Field label="Company PAN" htmlFor="cfg-company-pan" hint="Printed under the GSTIN when the PAN switch is on.">
                <Input
                  id="cfg-company-pan"
                  value={draft.companyPan}
                  onChange={(event) => patch({ companyPan: event.target.value })}
                  className="font-mono uppercase"
                />
              </Field>
              <Field label="Header line" htmlFor="cfg-header-line" hint="A tagline or jurisdiction line under the name.">
                <Input
                  id="cfg-header-line"
                  value={draft.headerLine}
                  onChange={(event) => patch({ headerLine: event.target.value })}
                  placeholder="Manufacturers of woven fabrics · Pune"
                />
              </Field>
              <Field label="Company address" htmlFor="cfg-company-address" className="sm:col-span-2" hint="Blank uses the address ledger, if the workspace has one.">
                <textarea
                  id="cfg-company-address"
                  value={draft.companyAddress}
                  onChange={(event) => patch({ companyAddress: event.target.value })}
                  rows={2}
                  placeholder="Plot 14, MIDC, Pune 411019"
                  className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground focus-visible:border-primary focus-visible:outline-none"
                />
              </Field>
            </div>

            <Switch
              checked={draft.prePrintedHeader}
              onCheckedChange={(checked) => patch({ prePrintedHeader: checked })}
              label="Pre-printed header"
              description="The firm prints its own letterhead, so the sheet leaves the header area blank."
            />
          </section>

          <section className="space-y-3 rounded-sm border border-border bg-card p-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  Body
                </p>
                <p className="text-xs text-muted-foreground">
                  Automatic lays out the voucher from its type; Self-configured applies the
                  switches below exactly as set.
                </p>
              </div>
              <SegmentedControl
                ariaLabel="Body layout"
                value={draft.bodyMode}
                onChange={(id) => patch({ bodyMode: id as InvoicePrintSettings['bodyMode'] })}
                items={[
                  { id: 'automatic', label: 'Automatic' },
                  { id: 'self', label: 'Self-configured' },
                ]}
              />
            </div>
          </section>

          <section className="space-y-3 rounded-sm border border-border bg-card p-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Printing switches
              </p>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {enabledToggles} of {PRINT_TOGGLE_ROWS.length} on
              </p>
            </div>
            <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
              {PRINT_TOGGLE_ROWS.map((row) => (
                <Switch
                  key={row.key}
                  checked={draft.toggles[row.key]}
                  onCheckedChange={() => toggle(row.key)}
                  label={row.label}
                  description={row.note}
                />
              ))}
            </div>
          </section>

          <section className="space-y-3 rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Logo
            </p>
            <Switch
              checked={draft.logo.enabled}
              onCheckedChange={(checked) =>
                setDraft((current) => ({ ...current, logo: { ...current.logo, enabled: checked } }))
              }
              label="Print a logo"
              description={`PNG, JPG or WebP up to ${Math.round(MAX_LOGO_BYTES / 1024)} KB. The image is saved inside this workspace.`}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Logo file" htmlFor="cfg-logo-file">
                <label
                  htmlFor="cfg-logo-file"
                  className="flex h-10 cursor-pointer items-center gap-2 rounded-sm border border-border bg-card px-3 text-sm transition-colors hover:bg-muted"
                >
                  <ImagePlus className="size-4 text-muted-foreground" aria-hidden />
                  {draft.logo.dataUrl ? 'Replace logo' : 'Upload logo'}
                </label>
                <input
                  id="cfg-logo-file"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  onChange={onLogo}
                />
              </Field>
              <Field label="Position" htmlFor="cfg-logo-position">
                <Select
                  id="cfg-logo-position"
                  value={draft.logo.position}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      logo: {
                        ...current.logo,
                        position: event.target.value as InvoicePrintSettings['logo']['position'],
                      },
                    }))
                  }
                >
                  <option value="left">Left</option>
                  <option value="center">Centre</option>
                  <option value="right">Right</option>
                </Select>
              </Field>
              <Field label="Width (mm)" htmlFor="cfg-logo-width">
                <Input
                  id="cfg-logo-width"
                  type="number"
                  min={6}
                  max={80}
                  value={draft.logo.widthMm}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      logo: { ...current.logo, widthMm: Number(event.target.value) || 6 },
                    }))
                  }
                />
              </Field>
              <Field label="Height (mm)" htmlFor="cfg-logo-height">
                <Input
                  id="cfg-logo-height"
                  type="number"
                  min={6}
                  max={80}
                  value={draft.logo.heightMm}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      logo: { ...current.logo, heightMm: Number(event.target.value) || 6 },
                    }))
                  }
                />
              </Field>
              <Field label="Print type" htmlFor="cfg-logo-print-type" className="sm:col-span-2">
                <Select
                  id="cfg-logo-print-type"
                  value={draft.logo.printType}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      logo: { ...current.logo, printType: event.target.value as InvoicePrintSettings['logo']['printType'] },
                    }))
                  }
                >
                  <option value="both">Logo and company name</option>
                  <option value="logo">Logo only</option>
                  <option value="text">Company name only</option>
                </Select>
              </Field>
            </div>
            {draft.logo.dataUrl ? (
              <div className="flex items-center gap-3 rounded-sm border border-border bg-muted/30 p-2">
                <img src={draft.logo.dataUrl} alt="Logo preview" className="h-12 w-12 object-contain" />
                <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                  {draft.logo.widthMm} × {draft.logo.heightMm} mm · printed{' '}
                  {draft.logo.printType === 'both'
                    ? 'beside the company name'
                    : draft.logo.printType === 'logo'
                      ? 'in place of the company name'
                      : 'name only — the image is kept but not printed'}
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      logo: { ...current.logo, dataUrl: '', enabled: false },
                    }))
                  }
                >
                  Remove
                </Button>
              </div>
            ) : null}
          </section>

          <section className="space-y-3 rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Footer, bank and declaration
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Declaration" htmlFor="cfg-declaration" className="sm:col-span-2">
                <textarea
                  id="cfg-declaration"
                  value={draft.declaration}
                  onChange={(event) => patch({ declaration: event.target.value })}
                  rows={2}
                  className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground focus-visible:border-primary focus-visible:outline-none"
                />
              </Field>
              <Field label="Bank details" htmlFor="cfg-bank" className="sm:col-span-2" hint="Blank uses the first bank ledger that carries an account number. Include a UPI id (name@bank) to print a scan-to-pay QR on sales bills.">
                <textarea
                  id="cfg-bank"
                  value={draft.bankDetails}
                  onChange={(event) => patch({ bankDetails: event.target.value })}
                  rows={2}
                  placeholder="HDFC Bank · A/c 50210… · IFSC HDFC0001234 · UPI name@bank"
                  className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground focus-visible:border-primary focus-visible:outline-none"
                />
              </Field>
              <Field label="Terms & conditions" htmlFor="cfg-terms" className="sm:col-span-2">
                <textarea
                  id="cfg-terms"
                  value={draft.terms}
                  onChange={(event) => patch({ terms: event.target.value })}
                  rows={2}
                  className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground focus-visible:border-primary focus-visible:outline-none"
                />
              </Field>
              <Field label="Signatory" htmlFor="cfg-signatory" hint="Blank signs as “For <company>”.">
                <Input
                  id="cfg-signatory"
                  value={draft.signatory}
                  onChange={(event) => patch({ signatory: event.target.value })}
                  placeholder={`For ${client.businessName}`}
                />
              </Field>
              <Field label="Daily message" htmlFor="cfg-daily-message" hint="Appears when the daily-message switch is on.">
                <Input
                  id="cfg-daily-message"
                  value={draft.dailyMessage}
                  onChange={(event) => patch({ dailyMessage: event.target.value })}
                  placeholder="Thank you for your business"
                />
              </Field>
              <Field label="Tax type" htmlFor="cfg-tax-type" hint="GST prints the tax columns and the CGST/SGST or IGST breakup.">
                <Select
                  id="cfg-tax-type"
                  value={draft.taxType}
                  onChange={(event) => patch({ taxType: event.target.value as InvoicePrintSettings['taxType'] })}
                >
                  <option value="gst">GST</option>
                  <option value="none">No tax columns</option>
                </Select>
              </Field>
            </div>
          </section>
        </div>

        <aside className="space-y-3 xl:sticky xl:top-4 xl:self-start">
          <div className="space-y-2 rounded-sm border border-border bg-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                Live preview
              </p>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {layoutName(draft.layout)} · {invoiceHeading(draft, sample.type, Boolean(draft.companyGstin || client.gstin)) || 'no heading'}
              </p>
            </div>
            <iframe
              title="Print settings preview"
              srcDoc={preview}
              className="h-[560px] w-full rounded-sm border border-border bg-white"
            />
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Preview of {sample.number || 'a demo bill'} with the draft settings. Nothing is
              saved until Save is pressed.
            </p>
          </div>
          <div className="space-y-1.5 rounded-sm border border-border bg-card p-3 text-xs leading-relaxed text-muted-foreground">
            <p className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-foreground">
              <Printer className="size-3.5" aria-hidden />
              What these settings drive
            </p>
            <p>The Print button on a posted voucher and the day book both render through these settings; Save as PDF uses the same sheet.</p>
            <p>Layout, heading, switches, logo, declaration, bank block, terms, signatory and tax type are stored with the workspace.</p>
            <p className="text-foreground/80">Company profile: {companyPrintProfile(dataset, client).address ?? 'no address ledger yet'}.</p>
          </div>
        </aside>
      </div>

      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
        <p className="mr-auto font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
          {dirty ? 'Unsaved changes' : 'Saved'}
        </p>
        <Button variant="secondary" onClick={quit}>
          Quit
        </Button>
        <Button onClick={save} disabled={!canManage || !dirty}>
          <Check className="mr-1 size-4" aria-hidden />
          Save settings
        </Button>
      </footer>
    </section>
  );
}
