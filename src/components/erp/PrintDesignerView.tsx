import { Check, Copy, Plus, Printer, Settings2, TriangleAlert, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { VOUCHER_META, VOUCHER_ORDER } from '@/lib/constants';
import { formatDate } from '@/lib/date';
import { companyPrintProfile, newPrintTemplate, normalizePrintTemplate, PAPERS, pickPrintTemplate, PLACEHOLDERS, TEMPLATE_FLAGS, templateErrors, unknownTokens, VALUE_CONDITIONS, COPIES_MAX, COPIES_MIN, MARGIN_MAX, MARGIN_MIN } from '@/lib/printTemplates';
import { voucherHtml } from '@/lib/print';
import { navigate } from '@/lib/route';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import type { ISODate, TenantClient } from '@/types/admin';
import type { PrintTemplate, Voucher, VoucherType } from '@/types/erp';
import { useOperator } from './OperatorContext';
import { activeVouchers } from '@/lib/dataset';

/**
 * P-217 — the print template designer.
 *
 * The parity row asked for "placeholders and conditional text". What that means in an
 * office is concrete: a CA wants her firm's name and the bank a/c on the sheet, a
 * services-only firm wants the HSN column gone, and a job that is under reverse charge
 * needs one sentence on it that does not appear on the other ninety bills. Before this
 * screen all three were support tickets, because the layout lived in `print.ts`.
 *
 * So the screen has three jobs and does nothing else: pick or build a sheet, write the
 * two free-text areas using the placeholder and condition chips, and watch the same
 * voucher re-render as those choices change. Nothing here posts anything, and the sheet a
 * voucher will actually use is spelled out in the coverage table at the bottom, because a
 * firm that cannot tell which template wins is a firm that prints the wrong one.
 *
 * A sheet the engine cannot render is refused by the reducer, and the reason is shown
 * live here rather than after a failed save.
 */

/** A bill rich enough to show every block a sheet can switch on. */
const DEMO_VOUCHER: Voucher = {
  id: 'tpl-demo',
  clientId: 'tpl-demo',
  number: 'SAL/2026-27/0417',
  type: 'sales',
  date: '2026-11-18',
  partyName: 'Mehta Garments',
  partyGstin: '27AABCM1234K1Z8',
  narration: 'Against work order MGR-44 · woven lot supplied from the Pune godown',
  lines: [
    { ledgerName: 'Cotton greige fabric', taxable: 42000, gstRate: 5, hsn: '5208', quantity: 600, rate: 70, unit: 'Mtr' },
    { ledgerName: 'Garment finishing', taxable: 8000, gstRate: 18, hsn: '9988', quantity: 1, rate: 8000, unit: 'Lot' },
  ],
  subtotal: 50000,
  cgst: 3150,
  sgst: 3150,
  igst: 0,
  total: 56300,
  createdAt: '2026-11-18T09:15:00.000Z',
  paymentMode: 'bank',
  cheque: { number: '044128', date: '2026-11-20' },
  einvoice: {
    irn: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2',
    ackNumber: '12a34bc5678def90',
    generatedAt: '2026-11-18T09:20:00.000Z',
  },
  ewayBill: {
    number: '120034567890123',
    vehicle: 'MH12AB1234',
    validUntil: '2026-11-20',
    generatedAt: '2026-11-18T10:00:00.000Z',
  },
};

const TOKEN_GROUPS = ['Company', 'Voucher', 'Party', 'Money', 'Compliance'] as const;

function clone(template: PrintTemplate): PrintTemplate {
  return { ...template, types: [...template.types], flags: { ...template.flags } };
}

/** Only the fields the designer edits — `createdAt`/`updatedAt` are store stamps, not intent. */
function stamp(template: PrintTemplate) {
  const { name, types, heading, footer, flags, paper, marginMm, accent, copies } = normalizePrintTemplate(template);
  return { name, types, heading, footer, flags, paper, marginMm, accent, copies };
}

export function PrintDesignerView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { can, operator } = useOperator();
  const dataset = datasetFor(state, client.id);

  const templates = dataset.printTemplates;
  const extras = useMemo(() => companyPrintProfile(dataset, client), [dataset, client]);

  const initial = templates[0] ?? newPrintTemplate('Standard tax invoice');
  const [selectedId, setSelectedId] = useState(initial.id);
  const [draft, setDraft] = useState<PrintTemplate>(() => clone(initial));
  const [sampleId, setSampleId] = useState<string>(DEMO_VOUCHER.id);

  const sample = useMemo<Voucher>(() => {
    if (sampleId === DEMO_VOUCHER.id) return DEMO_VOUCHER;
    return activeVouchers(dataset).find((voucher) => voucher.id === sampleId) ?? DEMO_VOUCHER;
  }, [dataset, sampleId]);

  const held = templates.find((row) => row.id === draft.id) ?? null;
  const errors = templateErrors(draft);
  const strayTokens = unknownTokens(draft.heading, draft.footer);
  // Compared on the fields the designer owns, so a save stamp does not make a sheet look
  // edited and a normalised payload does not look edited either.
  const dirty = !held || JSON.stringify(stamp(held)) !== JSON.stringify(stamp(draft));

  const preview = useMemo(() => voucherHtml(client, sample, draft, extras), [client, sample, draft, extras]);

  const pickSheet = (template: PrintTemplate) => {
    setSelectedId(template.id);
    setDraft(clone(template));
  };

  const guard = (): boolean => {
    if (can('masters.manage')) return true;
    toast(`${operator?.name ?? 'This role'} cannot change company settings, so the sheet stays as it is.`, 'error');
    return false;
  };

  const save = () => {
    if (!guard()) return;
    if (errors.length) {
      toast(errors[0], 'error');
      return;
    }
    dispatch({ type: 'print/save', clientId: client.id, template: draft, actor: operator?.name || client.ownerName });
    toast(`“${draft.name}” is saved. Vouchers print on it from the next print.`, 'success');
  };

  const create = () => {
    if (!guard()) return;
    const sheet = { ...newPrintTemplate('Untitled sheet'), createdAt: new Date().toISOString() };
    setSelectedId(sheet.id);
    setDraft(sheet);
    toast('A blank sheet is open. It only takes effect once you save it.', 'default');
  };

  const duplicate = () => {
    if (!guard()) return;
    dispatch({ type: 'print/duplicate', clientId: client.id, templateId: draft.id, actor: operator?.name || client.ownerName });
    const copy = templates.find((row) => row.id === draft.id);
    toast(copy ? `“${copy.name}” was copied — pick the copy from the list to edit it.` : 'Sheet copied.', 'success');
  };

  const remove = () => {
    if (!guard()) return;
    if (draft.builtIn) {
      toast('A built-in sheet is the fallback for an unconfigured voucher type, so it cannot be deleted — duplicate it instead.', 'error');
      return;
    }
    if (!window.confirm(`Delete the sheet “${draft.name}”? Vouchers using it fall back to the standard sheet.`)) return;
    dispatch({ type: 'print/delete', clientId: client.id, templateId: draft.id, actor: operator?.name || client.ownerName });
    const next = templates.find((row) => row.id !== draft.id) ?? newPrintTemplate('Standard tax invoice');
    setSelectedId(next.id);
    setDraft(clone(next));
    toast(`“${draft.name}” is gone. Its voucher types fall back to the standard sheet.`, 'default');
  };

  const printSample = () => {
    if (!errors.length) {
      toast('Preview printed from the sheet as it stands on screen — nothing was saved.', 'default');
    }
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(frame);
    const doc = frame.contentWindow?.document;
    if (!doc) {
      frame.remove();
      return;
    }
    doc.open();
    doc.write(preview);
    doc.close();
    window.setTimeout(() => {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      window.setTimeout(() => frame.remove(), 1000);
    }, 250);
  };

  const insert = (area: 'heading' | 'footer', text: string) => {
    if (!guard()) return;
    setDraft((current) => ({ ...current, [area]: `${current[area]}${current[area] && !current[area].endsWith('\n') ? ' ' : ''}${text}` }));
  };

  const toggleFlag = (flag: keyof PrintTemplate['flags']) => {
    if (!guard()) return;
    setDraft((current) => ({ ...current, flags: { ...current.flags, [flag]: !current.flags[flag] } }));
  };

  const toggleType = (type: VoucherType) => {
    if (!guard()) return;
    setDraft((current) => ({
      ...current,
      types: current.types.includes(type) ? current.types.filter((row) => row !== type) : [...current.types, type],
    }));
  };

  /** Which sheet each voucher type will print on, in the order the engine checks them. */
  const coverage = useMemo(
    () => VOUCHER_ORDER.map((type) => ({ type, sheet: pickPrintTemplate(templates, type) })),
    [templates],
  );
  const standard = templates.find((sheet) => sheet.id === 'tpl-standard') ?? null;
  const customSheets = templates.filter((row) => !row.builtIn);
  const flaggedSheets = templates.filter((row) => templateErrors(row).length > 0);

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            §22 Printing · UI-801 · Ctrl+Alt+P · {client.businessName}
          </p>
          <h2 className="font-serif text-2xl leading-tight">Print templates</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={create}>
            <Plus className="mr-1 size-4" aria-hidden />
            New sheet
          </Button>
          <Button variant="ghost" onClick={duplicate}>
            <Copy className="mr-1 size-4" aria-hidden />
            Duplicate
          </Button>
          <Button variant="ghost" onClick={printSample}>
            <Printer className="mr-1 size-4" aria-hidden />
            Print preview
          </Button>
          <Button
            variant="ghost"
            onClick={() => navigate({ area: 'erp', erpScreen: 'print-settings' })}
          >
            <Settings2 className="mr-1 size-4" aria-hidden />
            Configure invoice
          </Button>
          <Button onClick={save} disabled={errors.length > 0}>
            <Check className="mr-1 size-4" aria-hidden />
            Save sheet
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Sheets held" value={String(templates.length)} note={`${customSheets.length} written by this firm`} />
        <KpiCard
          label="Types covered"
          value={`${coverage.filter((row) => row.sheet).length}/${coverage.length}`}
          note="a type with no sheet prints on the standard layout"
        />
        <KpiCard label="Placeholders" value={String(PLACEHOLDERS.length)} note="tokens the engine can fill" />
        <KpiCard
          label="Sheets with problems"
          value={String(flaggedSheets.length)}
          note={flaggedSheets.length ? flaggedSheets.map((row) => row.name).join(' · ') : 'every saved sheet renders'}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="space-y-4">
          <div className="rounded-sm border border-border bg-card">
            <p className="border-b border-border px-3 py-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Sheets in this company
            </p>
            <ul className="divide-y divide-border">
              {templates.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => pickSheet(row)}
                    className={cn(
                      'flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/60',
                      row.id === selectedId && 'bg-muted',
                    )}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{row.name}</span>
                      <span className="mt-0.5 block font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                        {row.types.length ? row.types.map((type) => VOUCHER_META[type]?.label ?? type).join(' · ') : 'every voucher type'}
                      </span>
                    </span>
                    <span className="shrink-0 space-x-1 pt-0.5">
                      {row.builtIn ? (
                        <span
                          title="Ships with every company. Edit it, or duplicate it and keep both."
                          className="rounded-sm border border-border px-1 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground"
                        >
                          Built-in
                        </span>
                      ) : null}
                      {templateErrors(row).length ? (
                        <span
                          title={templateErrors(row)[0]}
                          className="inline-flex items-center gap-1 rounded-sm bg-destructive/10 px-1 font-mono text-[9px] uppercase tracking-[0.12em] text-destructive"
                        >
                          <TriangleAlert className="size-3" aria-hidden />
                          Fix
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-3 rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              The sheet
            </p>
            <Field label="Name" htmlFor="tpl-name" hint="as the operator sees it when more than one sheet covers the same voucher type">
              <Input id="tpl-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Paper" htmlFor="tpl-paper">
                <Select id="tpl-paper" value={draft.paper} onChange={(event) => setDraft({ ...draft, paper: event.target.value as typeof draft.paper })}>
                  {PAPERS.map((paper) => (
                    <option key={paper} value={paper}>
                      {paper}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={`Margin (${MARGIN_MIN}–${MARGIN_MAX} mm)`} htmlFor="tpl-margin">
                <Input
                  id="tpl-margin"
                  type="number"
                  min={MARGIN_MIN}
                  max={MARGIN_MAX}
                  value={draft.marginMm}
                  onChange={(event) => setDraft({ ...draft, marginMm: Number(event.target.value) || 0 })}
                />
              </Field>
              <Field label={`Copies (${COPIES_MIN}–${COPIES_MAX})`} htmlFor="tpl-copies" hint="used when the F12 count is left at one">
                <Input
                  id="tpl-copies"
                  type="number"
                  min={COPIES_MIN}
                  max={COPIES_MAX}
                  value={draft.copies}
                  onChange={(event) => setDraft({ ...draft, copies: Number(event.target.value) || 1 })}
                />
              </Field>
            </div>
            <Field label="Accent colour" htmlFor="tpl-accent" hint="six-digit hex — the company name, the rules and the totals line take it">
              <div className="flex items-center gap-2">
                <input
                  id="tpl-accent"
                  type="color"
                  value={/^#[0-9a-f]{6}$/i.test(draft.accent) ? draft.accent : '#2b2621'}
                  onChange={(event) => setDraft({ ...draft, accent: event.target.value })}
                  className="h-10 w-14 cursor-pointer rounded-sm border border-border bg-card p-1"
                />
                <Input
                  value={draft.accent}
                  onChange={(event) => setDraft({ ...draft, accent: event.target.value })}
                  className="font-mono"
                  aria-label="Accent colour hex value"
                />
              </div>
            </Field>
            <div>
              <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Voucher types</p>
              <p className="mb-2 text-xs text-muted-foreground">
                Pick the types this sheet serves. None selected means every type that has no sheet of its own — which is
                exactly what the standard sheet does.
              </p>
              <div className="flex flex-wrap gap-1">
                {VOUCHER_ORDER.map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => toggleType(type)}
                    aria-pressed={draft.types.includes(type)}
                    className={cn(
                      'rounded-sm border px-2 py-1 font-mono text-[10px] uppercase tracking-[0.12em] transition-colors',
                      draft.types.includes(type)
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border text-muted-foreground hover:bg-muted',
                    )}
                  >
                    {VOUCHER_META[type].label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <div className="space-y-3 rounded-sm border border-border bg-card p-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Preview</p>
              <Select
                aria-label="Voucher to preview"
                value={sampleId}
                onChange={(event) => setSampleId(event.target.value)}
                className="h-8 w-auto text-xs"
              >
                <option value={DEMO_VOUCHER.id}>Demo bill · full detail</option>
                {dataset.vouchers
                  .filter((voucher) => !voucher.deleted)
                  .slice(0, 20)
                  .map((voucher) => (
                    <option key={voucher.id} value={voucher.id}>
                      {VOUCHER_META[voucher.type].label} {voucher.number} · {formatDate(voucher.date)}
                    </option>
                  ))}
              </Select>
            </div>
            <iframe
              title="Print preview"
              srcDoc={preview}
              className="h-[520px] w-full rounded-sm border border-border bg-white"
            />
          </div>

          <div className="space-y-3 rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Blocks on the sheet</p>
            <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              {TEMPLATE_FLAGS.map((row) => (
                <Switch
                  key={row.flag}
                  checked={draft.flags[row.flag]}
                  onCheckedChange={() => toggleFlag(row.flag)}
                  label={row.label}
                  description={row.note}
                />
              ))}
            </div>
          </div>

          <div className="space-y-3 rounded-sm border border-border bg-card p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Your own words</p>
            {(['heading', 'footer'] as const).map((area) => (
              <div key={area} className="space-y-2">
                <Field
                  label={area === 'heading' ? 'Above the party block' : 'Below the totals'}
                  htmlFor={`tpl-${area}`}
                  hint={
                    area === 'heading'
                      ? `A strap line — “TAX INVOICE UNDER GST”, a tagline, a notice. Leave it blank to print nothing extra.`
                      : `Terms, a declaration, a thank-you. One line per row; blank lines are dropped.`
                  }
                >
                  <textarea
                    id={`tpl-${area}`}
                    value={draft[area]}
                    onChange={(event) => setDraft({ ...draft, [area]: event.target.value })}
                    rows={3}
                    className="w-full rounded-sm border border-border bg-card px-3 py-2 font-mono text-xs text-foreground focus-visible:border-primary focus-visible:outline-none"
                    placeholder={area === 'heading' ? 'TAX INVOICE UNDER GST' : 'Declaration: …'}
                  />
                </Field>
                <div className="flex flex-wrap gap-1">
                  {PLACEHOLDERS.filter((token) => token.group === (area === 'heading' ? 'Company' : 'Money')).map((token) => (
                    <button
                      key={token.token}
                      type="button"
                      onClick={() => insert(area, `{${token.token}}`)}
                      title={token.label}
                      className="rounded-sm border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      {`{${token.token}}`}
                    </button>
                  ))}
                  {area === 'footer'
                    ? VALUE_CONDITIONS.slice(0, 5).map((row) => (
                        <button
                          key={row.key}
                          type="button"
                          onClick={() => insert(area, `{#${row.key}}…{/${row.key}}`)}
                          title={row.note}
                          className="rounded-sm border border-dashed border-primary/50 px-1.5 py-0.5 font-mono text-[10px] text-primary transition-colors hover:bg-muted"
                        >
                          {`{#${row.key}}`}
                        </button>
                      ))
                    : null}
                </div>
              </div>
            ))}

            <details className="rounded-sm border border-border p-2">
              <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Every placeholder and condition
              </summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <ul className="space-y-1">
                  {TOKEN_GROUPS.map((group) => (
                    <li key={group} className="text-[11px]">
                      <p className="font-mono uppercase tracking-[0.14em] text-muted-foreground">{group}</p>
                      <p className="font-mono text-foreground">
                        {PLACEHOLDERS.filter((row) => row.group === group)
                          .map((row) => row.token)
                          .join(', ')}
                      </p>
                    </li>
                  ))}
                </ul>
                <ul className="space-y-1 text-[11px]">
                  <li>
                    <p className="font-mono uppercase tracking-[0.14em] text-muted-foreground">Conditions</p>
                    <p className="font-mono text-foreground">{VALUE_CONDITIONS.map((row) => row.key).join(', ')}</p>
                  </li>
                  <li>
                    <p className="font-mono uppercase tracking-[0.14em] text-muted-foreground">Layout switches</p>
                    <p className="font-mono text-foreground">{TEMPLATE_FLAGS.map((row) => row.flag).join(', ')}</p>
                  </li>
                  <li className="pt-1 text-muted-foreground">
                    Write {`{#cheque}paid by cheque no {cheque_no}{/cheque}`} and the sentence appears only on a voucher
                    that carries a cheque. Blocks do not nest.
                  </li>
                </ul>
              </div>
            </details>

            {errors.length ? (
              <ul className="space-y-1 rounded-sm border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                {errors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            ) : null}
            {strayTokens.length ? (
              <p className="flex items-start gap-2 rounded-sm border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  {strayTokens.map((token) => `{${token}}`).join(', ')} will print blank — the engine has no value for
                  them. Saving is still allowed; the phrase simply comes out empty.
                </span>
              </p>
            ) : null}
            {dirty ? (
              <p className="text-xs text-muted-foreground">
                Unsaved changes. Until you save, printing a voucher uses the sheet as it was last stored.
              </p>
            ) : null}
            {!draft.builtIn ? (
              <Button variant="ghost" onClick={remove} className="text-destructive">
                <Trash2 className="mr-1 size-4" aria-hidden />
                Delete this sheet
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      <div>
        <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
          Which sheet each voucher type prints on
        </p>
        <Table minWidth={720}>
          <THead>
            <Tr>
              <Th>Voucher type</Th>
              <Th>Shortcut</Th>
              <Th>Sheet used</Th>
              <Th>What it changes from the standard layout</Th>
            </Tr>
          </THead>
          {coverage.map((row) => {
            const differs = row.sheet && standard && JSON.stringify(row.sheet.flags) !== JSON.stringify(standard.flags);
            const changed =
              row.sheet && standard
                ? TEMPLATE_FLAGS.filter((flag) => row.sheet!.flags[flag.flag] !== standard.flags[flag.flag]).map(
                    (flag) => flag.label,
                  )
                : [];
            return (
              <Tr key={row.type}>
                <Td className="font-medium">{VOUCHER_META[row.type].label}</Td>
                <Td mono>{VOUCHER_META[row.type].shortcut}</Td>
                <Td>{row.sheet ? row.sheet.name : 'Standard layout (built into the app)'}</Td>
                <Td>
                  {differs ? (
                    <span className="text-xs">{changed.join(' · ')}</span>
                  ) : (
                    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                      {VOUCHER_META[row.type].posting ? 'nothing' : 'document only'}
                    </span>
                  )}
                </Td>
              </Tr>
            );
          })}
        </Table>
        <p className="mt-2 text-xs text-muted-foreground">
          Chosen by {today}: a firm sheet that names the type wins, then a built-in that names it, then a sheet that
          serves every type. The F12 copy count still wins over a sheet's own copies whenever it is raised above one.
        </p>
      </div>
    </section>
  );
}
