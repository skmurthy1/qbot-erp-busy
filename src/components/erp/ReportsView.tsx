import { Download, FileSpreadsheet, MessageCircle, TriangleAlert } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { Select } from '@/components/ui/Select';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { Tabs } from '@/components/ui/Tabs';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { ReportKind, VoucherType } from '@/types/erp';
import { ERP_FILTER_EVENT } from '@/lib/constants';
import { CashProjectionView } from './CashProjectionView';
import { ScenarioControls } from './ScenarioControls';
import {
  findScenario,
  readScenario,
  scenarioBasis,
} from '@/lib/scenarios';
import {
  buildView,
  PERIOD_LABELS,
  REPORT_LABELS,
  resolveRange,
  savedViewProblem,
  viewControls,
  viewSummary,
} from '@/lib/reportViews';
import { useAppDispatch } from '@/state/AppStateProvider';
import { useOperator } from './OperatorContext';
import {
  cashFlowCsv,
  cashFlowStatement,
  ratioSheet,
  type CashFlowMethod,
} from '@/lib/cashflow';
import { financialYearLabel, formatDate, formatShortDate, startOfMonth } from '@/lib/date';
import { countOf } from '@/lib/count';
import { formatINR, formatINRDecimal } from '@/lib/money';
import { waShareLink } from '@/lib/whatsapp';
import { gstSummary, profitAndLoss, voucherRegister } from '@/lib/reports';
import { downloadText, downloadWorkbook } from '@/services/adminService';
import { useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';

type Preset = 'month' | 'last' | 'fy' | 'custom';
type AnalysisTab = 'cash' | 'ratios' | 'projection';

const PRESETS: { id: Preset; label: string }[] = [
  { id: 'month', label: 'This month' },
  { id: 'last', label: 'Last month' },
  { id: 'fy', label: 'This FY' },
  { id: 'custom', label: 'Custom' },
];

const ANALYSIS_TABS: { id: AnalysisTab; label: string }[] = [
  { id: 'cash', label: 'Cash flow' },
  { id: 'ratios', label: 'Ratio sheet' },
  { id: 'projection', label: 'Cash projection' },
];

/**
 * Which tab a saved view belongs on. A view of the projection has to open the projection, and a
 * view of the ratio sheet must not leave the operator staring at a cash flow that answers a
 * different question.
 */
const TAB_FOR_REPORT: Partial<Record<ReportKind, AnalysisTab>> = {
  cash: 'cash',
  ratios: 'ratios',
  projection: 'projection',
};

function csv(rows: (string | number)[][]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const value = String(cell);
          return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
        })
        .join(','),
    )
    .join('\n');
}

export function ReportsView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const { operator } = useOperator();
  const stored = datasetFor(state, client.id);
  // P-101 — one seam, applied here and nowhere else. Every engine below reads `dataset`, and the
  // only way `dataset` differs from the stored books is that a basis has been chosen. A report
  // that wanted to honour a scenario on its own would be a report that could disagree with the
  // one next to it, which is the failure this whole pass exists to close.
  const scenario = findScenario(stored, stored.activeScenarioId);
  const reading = readScenario(stored, scenario);
  const dataset = reading.dataset;

  const [preset, setPreset] = useState<Preset>('month');
  const [customFrom, setCustomFrom] = useState(startOfMonth(today));
  const [customTo, setCustomTo] = useState(today);
  const [registerType, setRegisterType] = useState<'sales' | 'purchase'>('sales');
  const [analysisTab, setAnalysisTab] = useState<AnalysisTab>('cash');
  const [cashMethod, setCashMethod] = useState<CashFlowMethod>('indirect');
  // Lifted out of the projection screen so a saved view can carry it: a forecast without its
  // horizon is not a reading anybody could reproduce.
  const [projectionMonths, setProjectionMonths] = useState(6);
  // P-106 — the view the operator is currently reading through, and the name typed into the save
  // box. Applying a view is a client-side act; saving one goes to the store so the audit trail
  // records who decided that this is how the firm reads its numbers.
  const [appliedViewId, setAppliedViewId] = useState<string | null>(null);
  const [viewName, setViewName] = useState('');
  const fromRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focusFilter = () => {
      setPreset('custom');
      window.setTimeout(() => fromRef.current?.focus(), 0);
    };
    window.addEventListener(ERP_FILTER_EVENT, focusFilter);
    return () => window.removeEventListener(ERP_FILTER_EVENT, focusFilter);
  }, []);

  const range = useMemo(
    // One implementation shared with `reportViews.ts`, so a saved view is guaranteed to reopen on
    // the same dates it was saved from instead of on whatever the screen decided in the meantime.
    () => resolveRange({ preset, from: customFrom, to: customTo }, today),
    [preset, today, customFrom, customTo],
  );

  const gst = useMemo(() => gstSummary(dataset, range.from, range.to), [dataset, range]);
  const pnl = useMemo(() => profitAndLoss(dataset, range.from, range.to), [dataset, range]);
  // §23.4: nothing on this statement is typed in. Every rupee comes from the
  // same postings the registers above read.
  const cash = useMemo(
    () => cashFlowStatement(dataset, { from: range.from, to: range.to, method: cashMethod }),
    [dataset, range, cashMethod],
  );
  const ratios = useMemo(
    () =>
      ratioSheet(dataset, {
        from: range.from,
        to: range.to,
        revenue: pnl.revenue,
        purchases: pnl.purchases,
        cogs: pnl.purchases,
      }),
    [dataset, range, pnl],
  );
  const register = useMemo(
    () => voucherRegister(dataset, registerType as VoucherType, range.from, range.to),
    [dataset, registerType, range],
  );

  const registerTotals = register.reduce(
    (sum, voucher) => ({
      taxable: sum.taxable + voucher.subtotal,
      tax: sum.tax + voucher.cgst + voucher.sgst + voucher.igst,
      total: sum.total + voucher.total,
    }),
    { taxable: 0, tax: 0, total: 0 },
  );

  // ---- P-106 · saved views ---------------------------------------------------------
  const savedViews = stored.reportViews ?? [];
  const appliedView = savedViews.find((row) => row.id === appliedViewId) ?? null;
  // The basis this view was saved against may have been deleted since. The view still opens — it
  // is somebody's work — but the shell says which books it is now reading, in the banner below.
  const viewWarning = appliedView ? savedViewProblem(stored, appliedView) : null;

  const currentDraft = (name: string) => ({
    name,
    report: (analysisTab === 'projection'
      ? 'projection'
      : analysisTab === 'ratios'
        ? 'ratios'
        : 'cash') as ReportKind,
    preset,
    from: customFrom,
    to: customTo,
    cashMethod,
    registerType,
    projectionMonths,
    scenarioId: scenario?.id,
  });

  const applyView = (viewId: string) => {
    const view = savedViews.find((row) => row.id === viewId);
    if (!view) return;
    const controls = viewControls(view);
    setPreset(controls.preset);
    if (controls.from && controls.to) {
      setCustomFrom(controls.from);
      setCustomTo(controls.to);
    }
    if (controls.cashMethod) setCashMethod(controls.cashMethod);
    if (controls.registerType) setRegisterType(controls.registerType);
    if (controls.projectionMonths) setProjectionMonths(controls.projectionMonths);
    const tab = TAB_FOR_REPORT[view.report];
    if (tab) setAnalysisTab(tab);
    dispatch({
      type: 'scenario/select',
      clientId: client.id,
      scenarioId: view.scenarioId ?? 'base',
      actor: operator?.name,
    });
    setAppliedViewId(view.id);
    const problem = savedViewProblem(stored, view);
    toast(
      problem
        ? 'View applied on the books as posted — its basis has been deleted'
        : `View "${view.name}" applied · ${viewSummary(stored, view, today)}`,
      problem ? 'error' : 'success',
    );
  };

  const saveCurrentView = () => {
    const name = viewName.trim();
    // The same validator the store runs, called here first so the operator is told *why* a save
    // was refused instead of watching a button do nothing.
    const { problem } = buildView(currentDraft(name), operator?.name ?? 'Workspace user', new Date().toISOString(), savedViews);
    if (problem) {
      toast(problem, 'error');
      return;
    }
    dispatch({
      type: 'report/save-view',
      clientId: client.id,
      actor: operator?.name,
      view: currentDraft(name),
    });
    setViewName('');
    toast(`Saved "${name}" · ${REPORT_LABELS[currentDraft(name).report]} on ${PERIOD_LABELS[preset]}`, 'success');
  };

  const deleteView = (viewId: string) => {
    const victim = savedViews.find((row) => row.id === viewId);
    if (!window.confirm(`Delete the saved view${victim ? ` "${victim.name}"` : ''}? The books are not touched.`)) return;
    dispatch({ type: 'report/delete-view', clientId: client.id, viewId, actor: operator?.name });
    if (appliedViewId === viewId) setAppliedViewId(null);
    toast(victim ? `View "${victim.name}" deleted` : 'View deleted', 'default');
  };

  // P-213 — the grids below are built once and handed to whichever format the operator picks, so
  // the CSV and the workbook can never drift apart on a figure.
  const gstRows = (): (string | number)[][] => [
    ['Nexora Books · GST summary', client.businessName, client.gstin],
    ['Period', range.from, range.to],
    [],
    ['Particulars', 'CGST', 'SGST', 'IGST', 'Total'],
    ['Output tax (sales)', gst.outputCgst, gst.outputSgst, gst.outputIgst, gst.outputTax],
    ['Input tax (purchases)', gst.inputCgst, gst.inputSgst, gst.inputIgst, gst.inputTax],
    ['Net payable', gst.netCgst, gst.netSgst, gst.netIgst, gst.netPayable],
    [],
    ['Taxable sales', gst.taxableSales],
    ['Taxable purchases', gst.taxablePurchases],
    ['Sales vouchers', gst.salesCount],
    ['Purchase vouchers', gst.purchaseCount],
  ];

  const registerRows = (): (string | number)[][] => [
    [`Nexora Books · ${registerType} register`, client.businessName],
    ['Period', range.from, range.to],
    [],
    ['Date', 'Voucher', 'Party', 'GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total'],
    ...register.map((voucher) => [
      voucher.date,
      voucher.number,
      voucher.partyName,
      voucher.partyGstin ?? '',
      voucher.subtotal,
      voucher.cgst,
      voucher.sgst,
      voucher.igst,
      voucher.total,
    ]),
    ['', '', '', 'Total', registerTotals.taxable, '', '', '', registerTotals.total],
  ];

  const pnlRows = (): (string | number)[][] => [
    ['Nexora Books · profit and loss', client.businessName],
    ['Period', range.from, range.to],
    [],
    ['Particulars', 'Amount'],
    ['Revenue from operations', pnl.revenue],
    ['Purchases of goods for resale', pnl.purchases],
    ['Gross profit', pnl.grossProfit],
    ['Gross margin %', pnl.marginPercent],
    ['Sales vouchers', pnl.salesCount],
    ['Purchase vouchers', pnl.purchaseCount],
  ];

  const downloadGst = () => {
    downloadText(`nexora-gst-${range.from}-to-${range.to}.csv`, csv(gstRows()), 'text/csv');
    toast('GST summary CSV downloaded', 'success');
  };

  const downloadRegister = () => {
    downloadText(`nexora-${registerType}-register-${range.from}-to-${range.to}.csv`, csv(registerRows()), 'text/csv');
    toast('Register CSV downloaded', 'success');
  };

  /**
   * One workbook, four tabs, real cell types. The rupee columns are numbers Excel can sum and the
   * GSTIN column survives as text, which is the whole reason a CA asks for .xlsx instead of the
   * CSV the importer turns into 2.7E+14.
   */
  const downloadExcel = () => {
    downloadWorkbook(
      `nexora-reports-${range.from}-to-${range.to}.xlsx`,
      [
        { name: 'GST summary', headerRow: 4, rows: gstRows(), note: `${client.businessName} · ${client.gstin} · figures in rupees` },
        {
          name: `${registerType === 'sales' ? 'Sales' : 'Purchase'} register`,
          headerRow: 4,
          rows: registerRows(),
          note: `${countOf(register.length, 'voucher')} · computed from posted vouchers, nothing typed in`,
        },
        { name: 'Profit and loss', headerRow: 4, rows: pnlRows(), note: 'Only revenue and purchases; indirect heads are on the ledger screen.' },
        { name: 'Cash flow', headerRow: 2, rows: cashFlowCsv(cash), note: cash.exportable ? 'Ties to the closing bank and cash balances.' : 'Does not tie — check the postings before filing.' },
        { name: 'Ratio sheet', headerRow: 4, rows: ratioRows(), note: `${ratios.monthsMeasured} month-end${ratios.monthsMeasured === 1 ? '' : 's'} averaged · ${ratios.annualisedDays} days in the window` },
      ],
      { title: `${client.businessName} · reports`, subject: `${range.from} to ${range.to}`, creator: 'Nexora Books' },
    );
    toast('Excel workbook downloaded · 5 sheets', 'success');
  };

  const downloadCash = () => {
    if (!cash.exportable) {
      toast('Cash flow has an unreconciled difference — resolve it before exporting', 'error');
      return;
    }
    downloadText(
      `nexora-cashflow-${cash.method}-${range.from}-to-${range.to}.csv`,
      csv(cashFlowCsv(cash)),
      'text/csv',
    );
    toast('Cash flow CSV downloaded', 'success');
  };

  const ratioRows = (): (string | number)[][] => [
    ['Nexora Books · ratio sheet', client.businessName],
    ['Period', range.from, range.to, `${ratios.monthsMeasured} month-ends averaged`],
    [],
    ['Ratio', 'Value'],
    ['Current ratio', ratios.currentRatio ?? '—'],
    ['Quick ratio', ratios.quickRatio ?? '—'],
    ['Inventory turnover', ratios.inventoryTurnover ?? '—'],
    ['Inventory days', ratios.inventoryDays ?? '—'],
    ['Receivable days', ratios.receivableDays ?? '—'],
    ['Payable days', ratios.payableDays ?? '—'],
    ['Cash conversion cycle (days)', ratios.cashConversionCycle ?? '—'],
    ['Gross margin %', ratios.grossMarginPercent ?? '—'],
    ['Operating margin %', ratios.operatingMarginPercent ?? '—'],
    ['Net margin %', ratios.netMarginPercent ?? '—'],
    ['Debt / equity', ratios.debtEquity ?? '—'],
    ['Interest cover', ratios.interestCover ?? '—'],
    [],
    ['Receivables', ratios.receivables],
    ['Payables', ratios.payables],
    ['Inventories', ratios.inventories],
    ['Cash & equivalents', ratios.cash],
    ['Equity', ratios.equity],
    ['Borrowings', ratios.borrowings],
    ['EBIT', ratios.ebit],
    ['Interest expense', ratios.interestExpense],
  ];

  const downloadRatios = () => {
    downloadText(`nexora-ratios-${range.from}-to-${range.to}.csv`, csv(ratioRows()), 'text/csv');
    toast('Ratio sheet CSV downloaded', 'success');
  };

  const downloadCashExcel = () => {
    if (!cash.exportable) {
      toast('Cash flow has an unreconciled difference — resolve it before exporting', 'error');
      return;
    }
    downloadWorkbook(
      `nexora-cashflow-${cash.method}-${range.from}-to-${range.to}.xlsx`,
      [{ name: 'Cash flow', headerRow: 2, rows: cashFlowCsv(cash) }],
      { title: `${client.businessName} · cash flow`, creator: 'Nexora Books' },
    );
    toast('Cash flow workbook downloaded', 'success');
  };

  const downloadRatioExcel = () => {
    downloadWorkbook(
      `nexora-ratios-${range.from}-to-${range.to}.xlsx`,
      [{ name: 'Ratio sheet', headerRow: 4, rows: ratioRows() }],
      { title: `${client.businessName} · ratio sheet`, creator: 'Nexora Books' },
    );
    toast('Ratio workbook downloaded', 'success');
  };

  // One message per reading: the figures this page leads with, not the tables under them.
  const shareReport = () =>
    [
      `${client.businessName} · GST & sales report`,
      `${formatDate(range.from)} – ${formatDate(range.to)}`,
      `Taxable sales ${formatINR(gst.taxableSales)} (${gst.salesCount} invoices)`,
      `Output tax ${formatINR(gst.outputTax)} · Input credit ${formatINR(gst.inputTax)}`,
      `Net GST payable ${formatINR(gst.netPayable)}`,
      `${registerType === 'sales' ? 'Sales' : 'Purchase'} register ${formatINR(registerTotals.total)} on ${formatINR(registerTotals.taxable)} taxable`,
    ].join('\n');

  return (
    <div className="space-y-4">
      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-4 py-3.5">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Report period
            </p>
            <p className="mt-0.5 font-serif text-lg">
              {formatShortDate(range.from)} – {formatShortDate(range.to)}
            </p>
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              FY {financialYearLabel(range.to)} · {client.businessName}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <a
              href={waShareLink(null, shareReport())}
              target="_blank"
              rel="noreferrer"
              className={buttonClasses({ variant: 'secondary', size: 'sm' })}
            >
              <MessageCircle className="size-3.5" />
              WhatsApp
            </a>
            <SegmentedControl
              ariaLabel="Report period"
              value={preset}
              onChange={(value) => setPreset(value as Preset)}
              items={PRESETS.map((item) => ({ id: item.id, label: item.label }))}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-3">
          {preset === 'custom' ? (
            <div className="flex flex-wrap items-end gap-3">
              <Field label="From" htmlFor="report-from">
                <Input
                  ref={fromRef}
                  id="report-from"
                  type="date"
                  value={customFrom}
                  onChange={(event) => setCustomFrom(event.target.value)}
                />
              </Field>
              <Field label="To" htmlFor="report-to">
                <Input
                  id="report-to"
                  type="date"
                  value={customTo}
                  onChange={(event) => setCustomTo(event.target.value)}
                />
              </Field>
            </div>
          ) : (
            <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
              Tally-style registers computed from posted vouchers. GST summary nets output tax
              against input credit for the selected period.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={downloadGst}>
              <Download className="size-3.5" />
              GST CSV
            </Button>
            <Button variant="secondary" size="sm" onClick={downloadRegister}>
              <FileSpreadsheet className="size-3.5" />
              Register CSV
            </Button>
            <Button variant="secondary" size="sm" onClick={downloadExcel}>
              <FileSpreadsheet className="size-3.5" />
              Excel workbook
            </Button>
          </div>
        </div>
      </section>

      <ScenarioControls client={client} today={today} />

      {reading.changed ? (
        <div className="rounded-sm border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          <p className="font-medium">
            {scenario?.name} changes the figures on this page — {reading.basis}
          </p>
          <p className="mt-0.5 leading-relaxed">
            {reading.added.drafts.count
              ? `${reading.added.drafts.count} draft${reading.added.drafts.count === 1 ? '' : 's'} worth ${formatINR(reading.added.drafts.value)} read as posted; `
              : ''}
            {reading.added.optional.count
              ? `${reading.added.optional.count} optional record${reading.added.optional.count === 1 ? '' : 's'} worth ${formatINR(reading.added.optional.value)} counted; `
              : ''}
            {reading.memorandum.count
              ? `memorandum documents: ${reading.memorandum.count} worth ${formatINR(reading.memorandum.value)}, reported as value only and never posted; `
              : ''}
            {reading.heldForApproval
              ? `${reading.heldForApproval} document${reading.heldForApproval === 1 ? '' : 's'} sitting in an approval queue ${reading.heldForApproval === 1 ? 'is' : 'are'} never counted, whatever this basis says; `
              : ''}
            the day book is untouched. GSTR-1 and GSTR-3B are still filed from Books as posted, and
            nothing on this page has been written to a voucher.
          </p>
        </div>
      ) : null}

      <section className="rounded-sm border border-border bg-card px-4 py-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-[280px] flex-1">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Saved views
            </p>
            {savedViews.length ? (
              <div className="mt-1.5 flex flex-wrap items-end gap-2">
                <Select
                  aria-label="Saved view"
                  value={appliedViewId ?? ''}
                  onChange={(event) => {
                    if (event.target.value) applyView(event.target.value);
                  }}
                  className="max-w-sm"
                >
                  <option value="">Apply a saved reading…</option>
                  {savedViews.map((view) => (
                    <option
                      key={view.id}
                      value={view.id}
                      // The label only has room for the name, so the basis the view was captured on
                      // rides on the tooltip — an operator hovering the list learns which reading
                      // each row carries before applying it.
                      title={`${viewSummary(stored, view, today)} · ${scenarioBasis(findScenario(stored, view.scenarioId))}`}
                    >
                      {view.name}
                    </option>
                  ))}
                </Select>
                {appliedView ? (
                  <Button variant="ghost" size="sm" onClick={() => deleteView(appliedView.id)}>
                    Delete view
                  </Button>
                ) : null}
              </div>
            ) : (
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Nothing saved yet. A view keeps the statement, the range, the method and the basis
                together, so the same reading can be opened next month without four clicks and a
                guess about what was switched on.
              </p>
            )}
            {viewWarning ? (
              <p className="mt-1.5 text-xs leading-relaxed text-destructive">{viewWarning}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Name this reading" htmlFor="report-view-name">
              <Input
                id="report-view-name"
                value={viewName}
                placeholder="Management P&L — April to date"
                onChange={(event) => setViewName(event.target.value)}
              />
            </Field>
            <Button size="sm" onClick={saveCurrentView}>
              Save view
            </Button>
          </div>
        </div>
        <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
          Saving now captures: {REPORT_LABELS[currentDraft('').report]} · {PERIOD_LABELS[preset]} (
          {range.from} to {range.to}) · {reading.basis}
          {analysisTab === 'cash' ? ` · ${cashMethod} method` : ''}
          {analysisTab === 'projection' ? ` · ${projectionMonths} months ahead` : ''}
        </p>
      </section>

      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard label="Taxable sales" value={formatINR(gst.taxableSales)} note={`${gst.salesCount} invoices`} />
        <KpiCard label="Output tax" value={formatINR(gst.outputTax)} note="CGST + SGST + IGST" />
        <KpiCard label="Input credit" value={formatINR(gst.inputTax)} note={`${gst.purchaseCount} bills`} />
        <KpiCard
          label="Net GST payable"
          value={formatINR(gst.netPayable)}
          note={gst.netPayable < 0 ? 'Credit carried forward' : 'For GSTR-3B'}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section>
          <h2 className="mb-2 font-serif text-lg">GST summary</h2>
          <Table minWidth={520}>
            <THead>
              <tr>
                <Th>Particulars</Th>
                <Th align="right">CGST</Th>
                <Th align="right">SGST</Th>
                <Th align="right">IGST</Th>
                <Th align="right">Total</Th>
              </tr>
            </THead>
            <tbody>
              <Tr>
                <Td>
                  Output tax
                  <span className="ml-1 font-mono text-[9px] uppercase text-muted-foreground">sales</span>
                </Td>
                <Td align="right" mono>{formatINRDecimal(gst.outputCgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gst.outputSgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gst.outputIgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gst.outputTax)}</Td>
              </Tr>
              <Tr>
                <Td>
                  Input credit
                  <span className="ml-1 font-mono text-[9px] uppercase text-muted-foreground">purchase</span>
                </Td>
                <Td align="right" mono>{formatINRDecimal(gst.inputCgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gst.inputSgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gst.inputIgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gst.inputTax)}</Td>
              </Tr>
              <Tr className="bg-muted/40 font-medium">
                <Td>Net payable</Td>
                <Td align="right" mono>{formatINRDecimal(gst.netCgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gst.netSgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gst.netIgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gst.netPayable)}</Td>
              </Tr>
            </tbody>
          </Table>
          <p className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            Taxable sales {formatINR(gst.taxableSales)} · purchases {formatINR(gst.taxablePurchases)}
          </p>
        </section>

        <section>
          <h2 className="mb-2 font-serif text-lg">Profit & loss</h2>
          <Table minWidth={420}>
            <THead>
              <tr>
                <Th>Line</Th>
                <Th align="right">Amount</Th>
              </tr>
            </THead>
            <tbody>
              <Tr>
                <Td>Sales (taxable value)</Td>
                <Td align="right" mono>{formatINRDecimal(pnl.revenue)}</Td>
              </Tr>
              <Tr>
                <Td>Purchases (taxable value)</Td>
                <Td align="right" mono>{formatINRDecimal(pnl.purchases)}</Td>
              </Tr>
              <Tr className="bg-muted/40 font-medium">
                <Td>Gross profit</Td>
                <Td align="right" mono>{formatINRDecimal(pnl.grossProfit)}</Td>
              </Tr>
              <Tr>
                <Td>Margin</Td>
                <Td align="right" mono>{pnl.marginPercent.toFixed(1)}%</Td>
              </Tr>
            </tbody>
          </Table>
          <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
            Gross margin on taxable value, before rent, salaries and other indirect expenses.
            This is the trading view, not a statutory P&L.
          </p>
        </section>
      </div>

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-serif text-lg">Voucher register</h2>
          <SegmentedControl
            ariaLabel="Register type"
            value={registerType}
            onChange={(value) => setRegisterType(value as 'sales' | 'purchase')}
            items={[
              { id: 'sales', label: 'Sales register', count: gst.salesCount },
              { id: 'purchase', label: 'Purchase register', count: gst.purchaseCount },
            ]}
          />
        </div>
        {register.length === 0 ? (
          <div className="rounded-sm border border-dashed border-border bg-card px-5 py-8 text-center">
            <p className="font-serif text-base">No {registerType} vouchers in this period</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Change the date range or post a voucher from the day book.
            </p>
          </div>
        ) : (
          <Table minWidth={760}>
            <THead>
              <tr>
                <Th>Date</Th>
                <Th>Voucher</Th>
                <Th>Party</Th>
                <Th align="right">Taxable</Th>
                <Th align="right">GST</Th>
                <Th align="right">Total</Th>
              </tr>
            </THead>
            <tbody>
              {register.map((voucher) => (
                <Tr key={voucher.id}>
                  <Td mono>{formatShortDate(voucher.date)}</Td>
                  <Td mono>{voucher.number}</Td>
                  <Td>
                    <span className="block text-xs">{voucher.partyName}</span>
                    <span className="font-mono text-[9px] text-muted-foreground">
                      {voucher.partyGstin || 'Unregistered'}
                    </span>
                  </Td>
                  <Td align="right" mono>{formatINRDecimal(voucher.subtotal)}</Td>
                  <Td align="right" mono>
                    {formatINRDecimal(voucher.cgst + voucher.sgst + voucher.igst)}
                  </Td>
                  <Td align="right" mono>{formatINRDecimal(voucher.total)}</Td>
                </Tr>
              ))}
              <Tr className="bg-muted/40 font-medium">
                <Td>Total</Td>
                <Td>{countOf(register.length, 'voucher')}</Td>
                <Td />
                <Td align="right" mono>{formatINRDecimal(registerTotals.taxable)}</Td>
                <Td align="right" mono>{formatINRDecimal(registerTotals.tax)}</Td>
                <Td align="right" mono>{formatINRDecimal(registerTotals.total)}</Td>
              </Tr>
            </tbody>
          </Table>
        )}
      </section>

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-serif text-lg">Generated statements</h2>
          <Tabs
            ariaLabel="Generated statement"
            items={ANALYSIS_TABS}
            value={analysisTab}
            onChange={(value) => setAnalysisTab(value as AnalysisTab)}
          />
        </div>

        {analysisTab === 'cash' ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
              <KpiCard label="Opening cash & bank" value={formatINR(cash.openingCash)} note={formatShortDate(range.from)} />
              <KpiCard
                label="Net movement"
                value={formatINR(cash.netMovement)}
                note={`${cash.method === 'direct' ? 'Receipts less payments' : 'Operating + investing + financing'}`}
              />
              <KpiCard label="Closing cash & bank" value={formatINR(cash.closingCash)} note={formatShortDate(range.to)} />
              <KpiCard
                label="Identity gap"
                value={formatINR(cash.difference)}
                note={cash.reconciled ? 'Ties to the paisa' : 'Unreconciled — not exportable'}
              />
            </div>

            {!cash.exportable ? (
              <div className="rounded-sm border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden />
                  This statement does not reconcile, so it will not export.
                </p>
                <ul className="mt-1.5 list-disc space-y-1 pl-6 text-xs">
                  {cash.difference !== 0 ? (
                    <li>
                      Operating, investing and financing add to {formatINRDecimal(cash.netMovement)} against an actual
                      movement of {formatINRDecimal(cash.closingCash - cash.openingCash)} — a gap of{' '}
                      {formatINRDecimal(cash.difference)}.
                    </li>
                  ) : null}
                  {cash.unmapped.length ? (
                    <li>
                      {cash.unmapped.length} ledger{cash.unmapped.length === 1 ? '' : 's'} with no cash-flow bucket:{' '}
                      {cash.unmapped.map((row) => `${row.ledgerName} (${row.group})`).join(', ')}.
                    </li>
                  ) : null}
                </ul>
                <p className="mt-1.5 text-xs">
                  An auto cash flow that looks authoritative and is wrong is worse than a manual one — fix the grouping
                  or the postings, then download.
                </p>
              </div>
            ) : null}

            <div className="flex flex-wrap items-end justify-between gap-3 rounded-sm border border-border bg-card px-4 py-3">
              <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">
                Generated from posting movements, never typed (§23.4). GST and income-tax movements stay inside
                operating, bank OD/CC is financing, and depreciation is added back once and kept out of capital
                expenditure. An asset bought on credit produces no outflow until a cash or bank leg moves.
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <SegmentedControl
                  ariaLabel="Cash flow method"
                  value={cashMethod}
                  onChange={(value) => setCashMethod(value as CashFlowMethod)}
                  items={[
                    { id: 'indirect', label: 'Indirect' },
                    { id: 'direct', label: 'Direct' },
                  ]}
                />
                <Button variant="secondary" size="sm" onClick={downloadCash} disabled={!cash.exportable}>
                  <FileSpreadsheet className="size-3.5" />
                  Cash flow CSV
                </Button>
                <Button variant="secondary" size="sm" onClick={downloadCashExcel} disabled={!cash.exportable}>
                  <FileSpreadsheet className="size-3.5" />
                  Excel
                </Button>
              </div>
            </div>

            <Table minWidth={720}>
              <THead>
                <tr>
                  <Th>Section</Th>
                  <Th>Line</Th>
                  <Th align="right">Amount</Th>
                </tr>
              </THead>
              <tbody>
                <Tr>
                  <Td colSpan={2}>Opening cash &amp; bank</Td>
                  <Td align="right" mono>{formatINRDecimal(cash.openingCash)}</Td>
                </Tr>
                {cash.sections.map((section) => (
                  <Fragment key={section.id}>
                    {section.lines.map((line) => (
                      <Tr key={`${section.id}-${line.key}`}>
                        <Td>
                          <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                            {section.id}
                          </span>
                        </Td>
                        <Td>
                          {line.label}
                          {line.note ? (
                            <span className="block text-[11px] leading-snug text-muted-foreground">{line.note}</span>
                          ) : null}
                        </Td>
                        <Td align="right" mono>{formatINRDecimal(line.amount)}</Td>
                      </Tr>
                    ))}
                    <Tr className="bg-muted/30">
                      <Td />
                      <Td>Net cash from {section.label.replace('Cash from ', '')}</Td>
                      <Td align="right" mono>{formatINRDecimal(section.total)}</Td>
                    </Tr>
                  </Fragment>
                ))}
                <Tr>
                  <Td>
                    <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">gap</span>
                  </Td>
                  <Td>
                    Unmapped ledgers
                    <span className="block text-[11px] leading-snug text-muted-foreground">
                      {cash.unmapped.length
                        ? cash.unmapped.map((row) => `${row.ledgerName} · ${row.group}`).join(' · ')
                        : 'every ledger resolves to a bucket'}
                    </span>
                  </Td>
                  <Td align="right" mono>
                    {formatINRDecimal(cash.unmapped.reduce((sum, row) => sum - row.movement, 0))}
                  </Td>
                </Tr>
                <Tr className="bg-muted/40 font-medium">
                  <Td colSpan={2}>Net movement in cash &amp; equivalents</Td>
                  <Td align="right" mono>{formatINRDecimal(cash.netMovement)}</Td>
                </Tr>
                <Tr className="bg-muted/40 font-medium">
                  <Td colSpan={2}>Closing cash &amp; bank</Td>
                  <Td align="right" mono>{formatINRDecimal(cash.closingCash)}</Td>
                </Tr>
                <Tr>
                  <Td colSpan={2}>
                    Identity difference
                    <span className="ml-1 font-mono text-[9px] uppercase text-muted-foreground">SPEC-138</span>
                  </Td>
                  <Td align="right" mono>{formatINRDecimal(cash.difference)}</Td>
                </Tr>
              </tbody>
            </Table>
          </div>
        ) : analysisTab === 'projection' ? (
          <CashProjectionView
            client={client}
            today={today}
            dataset={dataset}
            basis={reading.basis}
            months={projectionMonths}
            onMonthsChange={setProjectionMonths}
          />
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
              <KpiCard
                label="Current ratio"
                value={ratios.currentRatio === null ? '—' : ratios.currentRatio.toFixed(2)}
                note="Current assets ÷ current liabilities"
              />
              <KpiCard
                label="Cash conversion"
                value={ratios.cashConversionCycle === null ? '—' : `${ratios.cashConversionCycle.toFixed(0)} d`}
                note="Stock days + credit days − payment days"
              />
              <KpiCard
                label="Gross margin"
                value={ratios.grossMarginPercent === null ? '—' : `${ratios.grossMarginPercent.toFixed(1)}%`}
                note={`Revenue ${formatINR(ratios.revenue)}`}
              />
              <KpiCard
                label="Debt / equity"
                value={ratios.debtEquity === null ? '—' : ratios.debtEquity.toFixed(2)}
                note={`Borrowings ${formatINR(ratios.borrowings)}`}
              />
            </div>

            <div className="flex flex-wrap items-end justify-between gap-3 rounded-sm border border-border bg-card px-4 py-3">
              <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">
                Averages come from the {ratios.monthsMeasured} month-end{ratios.monthsMeasured === 1 ? '' : 's'} in the
                window, not from the two closing balances (§23.5). The period covers{' '}
                {ratios.annualisedDays} days, so a part-year figure says so rather than pretending to be annual.
              </p>
              <Button variant="secondary" size="sm" onClick={downloadRatios}>
                <Download className="size-3.5" />
                Ratio CSV
              </Button>
              <Button variant="secondary" size="sm" onClick={downloadRatioExcel}>
                <FileSpreadsheet className="size-3.5" />
                Excel
              </Button>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Table minWidth={420}>
                <THead>
                  <tr>
                    <Th>Liquidity &amp; activity</Th>
                    <Th align="right">Value</Th>
                  </tr>
                </THead>
                <tbody>
                  {[
                    { label: 'Current ratio', value: ratios.currentRatio, hint: 'times' },
                    { label: 'Quick ratio', value: ratios.quickRatio, hint: 'stock excluded' },
                    { label: 'Inventory turnover', value: ratios.inventoryTurnover, hint: 'times' },
                    { label: 'Inventory days', value: ratios.inventoryDays, hint: 'days' },
                    { label: 'Receivable days', value: ratios.receivableDays, hint: 'days' },
                    { label: 'Payable days', value: ratios.payableDays, hint: 'days' },
                    { label: 'Cash conversion cycle', value: ratios.cashConversionCycle, hint: 'days' },
                  ].map((row) => (
                    <Tr key={row.label}>
                      <Td>
                        {row.label}
                        <span className="ml-1 font-mono text-[9px] uppercase text-muted-foreground">{row.hint}</span>
                      </Td>
                      <Td align="right" mono>
                        {row.value === null ? '—' : row.value.toFixed(2)}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>

              <Table minWidth={420}>
                <THead>
                  <tr>
                    <Th>Profitability &amp; solvency</Th>
                    <Th align="right">Value</Th>
                  </tr>
                </THead>
                <tbody>
                  {[
                    { label: 'Gross margin', value: ratios.grossMarginPercent, suffix: '%' },
                    { label: 'Operating margin', value: ratios.operatingMarginPercent, suffix: '%' },
                    { label: 'Net margin', value: ratios.netMarginPercent, suffix: '%' },
                    { label: 'Debt / equity', value: ratios.debtEquity, suffix: '' },
                    { label: 'Interest cover', value: ratios.interestCover, suffix: 'x' },
                  ].map((row) => (
                    <Tr key={row.label}>
                      <Td>{row.label}</Td>
                      <Td align="right" mono>
                        {row.value === null ? '—' : `${row.value.toFixed(2)}${row.suffix}`}
                      </Td>
                    </Tr>
                  ))}
                  <Tr className="bg-muted/30">
                    <Td>EBIT</Td>
                    <Td align="right" mono>{formatINRDecimal(ratios.ebit)}</Td>
                  </Tr>
                  <Tr className="bg-muted/30">
                    <Td>Interest expense</Td>
                    <Td align="right" mono>{formatINRDecimal(ratios.interestExpense)}</Td>
                  </Tr>
                  <Tr className="bg-muted/30">
                    <Td>Equity</Td>
                    <Td align="right" mono>{formatINRDecimal(ratios.equity)}</Td>
                  </Tr>
                  <Tr className="bg-muted/30">
                    <Td>Borrowings</Td>
                    <Td align="right" mono>{formatINRDecimal(ratios.borrowings)}</Td>
                  </Tr>
                </tbody>
              </Table>
            </div>

            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {[
                { label: 'Receivables', value: ratios.receivables },
                { label: 'Payables', value: ratios.payables },
                { label: 'Inventories', value: ratios.inventories },
                { label: 'Cash & equivalents', value: ratios.cash },
                { label: 'Revenue', value: ratios.revenue },
                { label: 'Cost of goods sold', value: ratios.costOfGoodsSold },
              ].map((row) => (
                <div key={row.label} className="rounded-sm border border-border bg-card px-3 py-2.5">
                  <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">{row.label}</p>
                  <p className="mt-1 font-mono text-base">{formatINR(row.value)}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        Statements rebuilt from posted vouchers · CSV opens in Excel · demo data
      </p>
    </div>
  );
}
