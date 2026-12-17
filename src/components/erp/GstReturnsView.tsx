import {
  CalendarCheck,
  Download,
  FileJson,
  FileUp,
  ReceiptText,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { KpiCard } from '@/components/ui/KpiCard';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Tabs } from '@/components/ui/Tabs';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, TenantClient } from '@/types/admin';
import type { Voucher } from '@/types/erp';
import { cn } from '@/lib/cn';
import { ERP_FILTER_EVENT } from '@/lib/constants';
import {
  documentSummary,
  filingCalendar,
  fiscalYearLabel,
  fiscalYearStartYear,
  gstr9Summary,
  hsnSummary,
  quarterCalendar,
  quarterFor,
  qrmpGstr3bDay,
  type GstFrequency,
  type FilingMonth,
  type FilingQuarter,
  type FilingStatus,
} from '@/lib/gstFiling';
import { formatDate, nowISO, parseISODate, toISODate } from '@/lib/date';
import {
  eWayValidityDays,
  eWayValidityEnd,
  isVehicleNumber,
  normaliseVehicle,
} from '@/lib/complianceDocs';
import { toCsv } from '@/lib/csv';
import {
  eInvoiceQueue,
  gstr1Summary,
  gstr2bMatching,
  gstr3bSummary,
  type Gstr2bStatus,
} from '@/lib/gstReturns';
import {
  gstr2bGstinNotice,
  gstr2bImportSummary,
  parseGstr2b,
  periodBounds,
  planGstr2bImport,
} from '@/lib/gstr2bImport';
import { formatINR, formatINRDecimal, round2 } from '@/lib/money';
import { downloadText, downloadWorkbook } from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { useOperator } from './OperatorContext';
import { activeVouchers } from '@/lib/dataset';
import { buildGstr1Json } from '@/lib/gstr1Json';

type TabId = 'year' | 'gstr1' | 'gstr3b' | 'gstr2b' | 'gstr9' | 'hsndocs' | 'einvoice';

function monthRange(month: string): { from: ISODate; to: ISODate } {
  const [yearString, monthString] = month.split('-');
  const year = Number(yearString);
  const monthIndex = Number(monthString);
  const from = `${month}-01`;
  const to = toISODate(new Date(year, monthIndex, 0));
  return { from, to };
}

function previousMonth(month: string): string {
  const date = parseISODate(`${month}-01`);
  date.setMonth(date.getMonth() - 1);
  return toISODate(date).slice(0, 7);
}

const STATUS_LABEL: Record<FilingStatus, string> = {
  filed: 'Filed',
  pending: 'Pending',
  overdue: 'Overdue',
  not_due: '—',
};

/** A filing stamp key: a month for a monthly filer, the quarter-end month for a QRMP filer. */
interface FilingTarget {
  period: string;
  label: string;
  gstr1Due: ISODate;
  gstr3bDue: ISODate;
  liability: { total: number };
  rcmLiability: number;
}

const STATUS_CLASS: Record<FilingStatus, string> = {
  filed: 'text-brand-green',
  pending: 'text-brand-amber',
  overdue: 'text-brand-red',
  not_due: 'text-muted-foreground',
};

const STATUS_DOT: Record<FilingStatus, string> = {
  filed: 'bg-brand-green',
  pending: 'bg-brand-amber',
  overdue: 'bg-brand-red',
  not_due: 'bg-muted-foreground/40',
};

/**
 * P-125 — a 2B row can now fail to match for three different reasons, and the operator's
 * next action is different for each: book the missing purchase, wait for the supplier, or
 * accept that the portal has already refused the credit. Amber is used for the two states
 * where there is nothing wrong with the books.
 */
const TWO_B_STATUS_LABEL: Record<Gstr2bStatus, string> = {
  matched: 'Matched',
  missing_in_books: 'Missing in books',
  self_assessed: 'Self-assessed',
  denied: 'ITC denied',
};

const TWO_B_STATUS_CLASS: Record<Gstr2bStatus, string> = {
  matched: 'text-brand-green',
  missing_in_books: 'text-brand-red',
  self_assessed: 'text-brand-amber',
  denied: 'text-brand-red',
};

const TWO_B_STATUS_DOT: Record<Gstr2bStatus, string> = {
  matched: 'bg-brand-green',
  missing_in_books: 'bg-brand-red',
  self_assessed: 'bg-brand-amber',
  denied: 'bg-brand-red',
};

const TWO_B_STATUS_HINT: Record<Gstr2bStatus, string> = {
  matched: 'A purchase bill with the same supplier and value is posted in the books.',
  missing_in_books:
    'The supplier has reported this bill and no matching purchase is posted. Book it, or ask the supplier to amend.',
  self_assessed:
    'A bill of entry, an e-commerce collection or a reverse-charge supply. The tax is yours to assess, so there is no supplier bill to find.',
  denied: 'The statement itself blocks credit on this row — section 16(4) or a supplier who has not paid the tax.',
};

function StatusChip({ status }: { status: FilingStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.12em]',
        STATUS_CLASS[status],
      )}
    >
      <span className={cn('size-1.5 rounded-full', STATUS_DOT[status])} />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function GstReturnsView({ client, today }: { client: TenantClient; today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const dataset = datasetFor(state, client.id);
  // P-210 — marking a return filed is a compliance act, not a typing act.
  const { operator: workingAs, can } = useOperator();
  const mayFile = can('gst.file');

  const [tab, setTab] = useState<TabId>('year');
  const [fyStart, setFyStart] = useState(() => fiscalYearStartYear(today));
  const [month, setMonth] = useState(today.slice(0, 7));
  const monthRef = useRef<HTMLInputElement>(null);
  /**
   * P-213 — every download on this screen honours one format switch in the header bar. Doubling
   * eight buttons into sixteen would bury the filing controls, and the rows themselves are shared
   * by both paths, so a corrected figure reaches Excel and CSV on the same commit.
   */
  const [exportFormat, setExportFormat] = useState<'csv' | 'xlsx'>('csv');
  const [jsonWarnings, setJsonWarnings] = useState<string[]>([]);

  const [filingDialog, setFilingDialog] = useState<{
    period: string;
    label: string;
    kind: 'gstr1' | 'gstr3b';
    due: ISODate;
    payable: number;
  } | null>(null);
  const [ackNumber, setAckNumber] = useState('');
  const [ewayDialog, setEwayDialog] = useState<Voucher | null>(null);
  const [vehicle, setVehicle] = useState('');
  const [distance, setDistance] = useState('');

  /**
   * P-125 — the 2B statement arrives as a file or a paste, and the dialog shows what the
   * parser found before anything is written. An import replaces every row the workspace
   * holds for that month, so the count it would remove is as important as the count it
   * brings in, and a file that parses to nothing must never reach the reducer.
   */
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importName, setImportName] = useState('');
  const importRef = useRef<HTMLInputElement>(null);
  const parsed2b = useMemo(
    () => (importText.trim() ? parseGstr2b(importText) : null),
    [importText],
  );
  const importSource = importName || 'pasted-statement';
  const plan2b = useMemo(
    () =>
      parsed2b?.ok
        ? planGstr2bImport(parsed2b, dataset.gstr2b, { sourceFile: importSource })
        : null,
    [parsed2b, dataset.gstr2b, importSource],
  );
  const gstinNotice = parsed2b?.ok ? gstr2bGstinNotice(parsed2b, client.gstin) : '';

  useEffect(() => {
    const focusFilter = () => monthRef.current?.focus();
    window.addEventListener(ERP_FILTER_EVENT, focusFilter);
    return () => window.removeEventListener(ERP_FILTER_EVENT, focusFilter);
  }, []);

  const fyOptions = useMemo(() => {
    const current = fiscalYearStartYear(today);
    const earliest = activeVouchers(dataset).reduce(
      (min, voucher) => Math.min(min, fiscalYearStartYear(voucher.date)),
      current,
    );
    const options: { startYear: number; label: string }[] = [];
    for (let year = current; year >= earliest; year -= 1) {
      options.push({ startYear: year, label: fiscalYearLabel(year) });
    }
    return options;
  }, [dataset, today]);

  const calendar = useMemo(
    () => filingCalendar(dataset, fyStart, today),
    [dataset, fyStart, today],
  );
  const frequency: GstFrequency = dataset.gstFrequency ?? 'monthly';
  const quarters = useMemo(
    () => quarterCalendar(dataset, fyStart, today, client.stateCode),
    [dataset, fyStart, today, client.stateCode],
  );
  const activeQuarter = quarterFor(month);
  const activeMonthLabel =
    calendar.find((entry) => entry.period === month)?.label ?? month;

  const { from, to } = monthRange(month);
  const gstr1 = useMemo(() => gstr1Summary(dataset, from, to), [dataset, from, to]);
  const gstr3b = useMemo(() => gstr3bSummary(dataset, from, to), [dataset, from, to]);
  const gstr2b = useMemo(() => gstr2bMatching(dataset, from, to), [dataset, from, to]);
  const eInvoices = useMemo(() => eInvoiceQueue(dataset, from, to), [dataset, from, to]);
  const gstr9 = useMemo(() => gstr9Summary(dataset, fyStart), [dataset, fyStart]);
  const hsn = useMemo(() => hsnSummary(dataset, from, to), [dataset, from, to]);
  const docs = useMemo(() => documentSummary(dataset, from, to), [dataset, from, to]);

  const generated = eInvoices.filter((row) => row.status === 'generated').length;
  const irnCancelled = eInvoices.filter((row) => row.status === 'cancelled').length;
  const ewayCount = dataset.vouchers.filter(
    (voucher) => voucher.ewayBill && voucher.date >= from && voucher.date <= to,
  ).length;
  const fyLiability = calendar.reduce((sum, entry) => sum + entry.liability.total, 0);
  const fyTaxable = calendar.reduce((sum, entry) => sum + entry.liability.taxable, 0);
  const filingRows: (FilingMonth | FilingQuarter)[] =
    frequency === 'quarterly' ? quarters : calendar;
  const filingPeriods = filingRows.length;
  const gstr1Filed = filingRows.filter((entry) => entry.gstr1 === 'filed').length;
  const gstr3bFiled = filingRows.filter((entry) => entry.gstr3b === 'filed').length;
  const gstr1Overdue = filingRows.filter((entry) => entry.gstr1 === 'overdue').length;
  const gstr3bOverdue = filingRows.filter((entry) => entry.gstr3b === 'overdue').length;
  const nextDue = filingRows
    .filter((entry) => entry.gstr3b !== 'filed')
    .sort((left, right) => left.gstr3bDue.localeCompare(right.gstr3bDue))[0];
  const qrmpDay = qrmpGstr3bDay(client.stateCode);
  const [activeYear, activeMonthNumber] = month.split('-').map(Number);
  const [quarterYear, quarterMonthNumber] = activeQuarter.end.split('-').map(Number);
  const activeIffDue = toISODate(new Date(activeYear, activeMonthNumber, 13));
  const activePmt06Due = toISODate(new Date(activeYear, activeMonthNumber, 25));
  const activeQuarterGstr1Due = toISODate(new Date(quarterYear, quarterMonthNumber, 13));
  const quarter3bDue = toISODate(new Date(quarterYear, quarterMonthNumber, qrmpDay));

  /**
   * Hand one grid to the browser in the format the header bar is set to. `headerRow` is the 1-based
   * line inside the grid that names the columns — the workbook freezes and filters from it, while
   * the CSV ignores it. Getting it wrong is visible immediately, which is the point of naming it at
   * every call instead of guessing.
   */
  const emit = (base: string, sheet: string, rows: (string | number)[][], headerRow: number) => {
    if (exportFormat === 'xlsx') {
      downloadWorkbook(
        `${base}.xlsx`,
        [
          {
            name: sheet,
            headerRow,
            rows,
            note: `${client.businessName} · ${client.gstin} · prepared in CloudBills, ${today}`,
          },
        ],
        { title: `${client.businessName} · ${sheet}`, subject: `Return period ${month}`, creator: 'CloudBills' },
      );
      toast(`${sheet} workbook downloaded`, 'success');
      return;
    }
    downloadText(`${base}.csv`, toCsv(rows), 'text/csv');
    toast(`${sheet} CSV downloaded`, 'success');
  };

  /**
   * The filing frequency is a fact about the firm's GST registration, not a view filter, so the
   * choice is written to the workspace and every screen downstream (calendar, due dates, exports)
   * reads it back from the same place.
   */
  const changeFrequency = (value: GstFrequency) => {
    if (value === frequency) return;
    dispatch({
      type: 'dataset/patch',
      clientId: client.id,
      patch: { gstFrequency: value },
      label: 'GST filing frequency changed',
      entity: 'GST returns',
      detail:
        value === 'quarterly'
          ? 'GSTR-1 and GSTR-3B filed quarterly (QRMP); B2B invoices furnished monthly through the IFF'
          : 'GSTR-1 and GSTR-3B filed every month',
      actor: workingAs?.name,
    });
    toast(
      value === 'quarterly'
        ? 'Filing type set to quarterly — IFF each month, GSTR-1 and GSTR-3B each quarter'
        : 'Filing type set to monthly',
      'success',
    );
  };

  const downloadFilingCsv = () => {
    if (frequency === 'quarterly') {
      const rows: (string | number)[][] = [
        [`CloudBills · GST filing calendar · quarterly (QRMP)`, client.businessName, client.gstin],
        [fiscalYearLabel(fyStart)],
        [],
        ['Quarter', 'Period', 'Taxable', 'CGST', 'SGST', 'IGST', 'Tax', 'RCM', 'GSTR-1 due', 'GSTR-1 status', 'GSTR-3B due', 'GSTR-3B status', 'IFF / PMT-06 windows'],
        ...quarters.map((entry) => [
          entry.label,
          entry.period,
          entry.liability.taxable,
          entry.liability.cgst,
          entry.liability.sgst,
          entry.liability.igst,
          entry.liability.total,
          entry.rcmLiability,
          entry.gstr1Due,
          STATUS_LABEL[entry.gstr1],
          entry.gstr3bDue,
          STATUS_LABEL[entry.gstr3b],
          entry.iffWindows
            .map((window) => `${window.label}: IFF ${window.due}, PMT-06 ${window.pmt06Due}`)
            .join(' | '),
        ]),
        [],
        ['Total liability', fyTaxable, fyLiability],
        ['Zero-rated (exports/SEZ)', calendar.reduce((sum, entry) => sum + entry.zeroRated.taxable, 0)],
      ];
      emit(`nexora-gst-calendar-${fyStart}-qrmp`, 'Quarterly calendar', rows, 4);
      return;
    }
    const rows: (string | number)[][] = [
      [`CloudBills · GST filing calendar`, client.businessName, client.gstin],
      [fiscalYearLabel(fyStart)],
      [],
      ['Month', 'Period', 'Taxable', 'CGST', 'SGST', 'IGST', 'Tax', 'RCM', 'GSTR-1 due', 'GSTR-1 status', 'GSTR-3B due', 'GSTR-3B status'],
      ...calendar.map((entry) => [
        entry.label,
        entry.period,
        entry.liability.taxable,
        entry.liability.cgst,
        entry.liability.sgst,
        entry.liability.igst,
        entry.liability.total,
        entry.rcmLiability,
        entry.gstr1Due,
        STATUS_LABEL[entry.gstr1],
        entry.gstr3bDue,
        STATUS_LABEL[entry.gstr3b],
      ]),
      [],
      ['Total liability', fyTaxable, fyLiability],
      ['Zero-rated (exports/SEZ)', calendar.reduce((sum, entry) => sum + entry.zeroRated.taxable, 0)],
    ];
    emit(`nexora-gst-calendar-${fyStart}`, 'Filing calendar', rows, 4);
  };

  /**
   * The file the GST portal's offline utility accepts, not a summary of the screen. Its
   * validator rejects the whole upload on one unknown key, so the builder writes only schema
   * fields; anything the books cannot answer (missing HSN, unregistered inter-state buyer)
   * comes back as a warning beside the button instead of a reason to refuse the download.
   */
  const downloadGstr1Json = () => {
    // A QRMP filer's GSTR-1 covers the whole quarter; a monthly filer's covers the month.
    const quarterly = frequency === 'quarterly';
    const result = buildGstr1Json({
      gstin: client.gstin,
      stateCode: client.stateCode,
      month: quarterly ? activeQuarter.end : month,
      from: quarterly ? activeQuarter.from : from,
      to: quarterly ? activeQuarter.to : to,
      vouchers: dataset.vouchers,
      units: dataset.units,
    });
    downloadText(result.fileName, JSON.stringify(result.file, null, 2), 'application/json');
    setJsonWarnings(result.warnings);
    const label = quarterly ? 'Quarterly GSTR-1 JSON' : 'GSTR-1 JSON';
    if (result.warnings.length > 0) {
      toast(`${label} downloaded with ${result.warnings.length} point(s) to check`, 'error');
    } else {
      toast(`${label} downloaded`, 'success');
    }
  };

  /**
   * QRMP filers can't upload the full GSTR-1 for months 1 and 2 of a quarter; the portal's IFF
   * window accepts only B2B and registered credit notes. Same books, narrower file.
   */
  const downloadIffJson = () => {
    const result = buildGstr1Json({
      gstin: client.gstin,
      stateCode: client.stateCode,
      month,
      from,
      to,
      vouchers: dataset.vouchers,
      units: dataset.units,
      iff: true,
    });
    downloadText(result.fileName, JSON.stringify(result.file, null, 2), 'application/json');
    setJsonWarnings(result.warnings);
    if (result.warnings.length > 0) {
      toast(`IFF JSON downloaded with ${result.warnings.length} point(s) to check`, 'error');
    } else {
      toast('IFF JSON downloaded', 'success');
    }
  };

  const downloadGstr1Csv = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · GSTR-1', client.businessName, client.gstin],
      ['Return period', month],
      [],
      ['Section', 'Invoices', 'Taxable', 'CGST', 'SGST', 'IGST'],
      ...gstr1.sections.map((section) => [
        section.label,
        section.invoices,
        section.taxable,
        section.cgst,
        section.sgst,
        section.igst,
      ]),
      ['Zero-rated (LUT)', gstr1.zeroRated.withLut.documents, gstr1.zeroRated.withLut.taxable],
      ['Zero-rated (with IGST)', gstr1.zeroRated.withoutLut.documents, gstr1.zeroRated.withoutLut.taxable, '', '', gstr1.zeroRated.withoutLut.igst],
      [],
      ['Rate %', 'Taxable', 'CGST', 'SGST', 'IGST', 'Line count'],
      ...gstr1.rates.map((row) => [
        row.rate,
        row.taxable,
        row.cgst,
        row.sgst,
        row.igst,
        row.invoices,
      ]),
    ];
    emit(`nexora-gstr1-${month}`, 'GSTR-1', rows, 4);
  };

  const downloadGstr3bCsv = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · GSTR-3B', client.businessName, client.gstin],
      ['Return period', month],
      [],
      ['Particulars', 'Taxable', 'CGST', 'SGST', 'IGST'],
      ['3.1(a) Outward taxable supplies', gstr3b.outwardTaxable, gstr3b.outward.cgst, gstr3b.outward.sgst, gstr3b.outward.igst],
      ['3.1.1 Zero-rated (exports/SEZ)', gstr3b.zeroRatedTaxable],
      ['3.1(d) Reverse charge liability', '', gstr3b.rcm.cgst, gstr3b.rcm.sgst, gstr3b.rcm.igst],
      ['4. ITC available', gstr3b.inwardTaxable, gstr3b.itc.cgst, gstr3b.itc.sgst, gstr3b.itc.igst],
      ['5. Net tax payable', '', gstr3b.net.cgst, gstr3b.net.sgst, gstr3b.net.igst],
      [],
      ['Net payable (ITC adjusted)', gstr3b.payable],
      ['RCM payable in cash', gstr3b.payableRcm],
      ['Carried forward', gstr3b.carriedForward],
    ];
    emit(`nexora-gstr3b-${month}`, 'GSTR-3B', rows, 4);
  };

  const downloadGstr2bCsv = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · GSTR-2B reconciliation', client.businessName, client.gstin],
      ['Return period', month],
      gstr2b.imported ? ['Statement file', gstr2b.sourceFile] : ['Statement file', 'seeded demo extract — not a portal download'],
      [],
      ['Supplier', 'GSTIN', 'Table', 'Invoice', 'Date', 'Taxable', 'CGST', 'SGST', 'IGST', 'Cess', 'Tax', 'Status', 'Book voucher'],
      ...gstr2b.rows.map((row) => [
        row.supplierName,
        row.supplierGstin,
        row.section ?? 'B2B',
        row.invoiceNumber,
        row.date,
        row.taxable,
        row.cgst,
        row.sgst,
        row.igst,
        row.cess ?? 0,
        row.tax,
        TWO_B_STATUS_LABEL[row.status],
        row.matchedVoucherNumber ?? '',
      ]),
    ];
    emit(`nexora-gstr2b-${month}`, 'GSTR-2B reconciliation', rows, 5);
  };

  const openImport = () => {
    setImportText('');
    setImportName('');
    setImportOpen(true);
  };

  const read2bFile = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImportName(file.name);
      setImportText(String(reader.result ?? ''));
    };
    reader.readAsText(file);
  };

  const commit2bImport = () => {
    if (!parsed2b?.ok || !plan2b) return;
    dispatch({
      type: 'gstr2b/import',
      clientId: client.id,
      entries: plan2b.entries,
      sourceFile: importSource,
      periodLabel: parsed2b.periodLabel,
      added: plan2b.added,
      replaced: plan2b.replaced,
      carried: plan2b.carried,
    });
    toast(gstr2bImportSummary(parsed2b, plan2b), 'success');
    // The statement is for its own month. Leaving the filter on the month being viewed
    // would show an empty table straight after a successful import, which reads as a
    // failed one, so the screen moves to the period the file covers.
    const bounds = parsed2b.period ? periodBounds(parsed2b.period) : null;
    if (bounds) setMonth(bounds.from.slice(0, 7));
    setImportOpen(false);
    setImportText('');
    setImportName('');
  };

  const downloadGstr9Csv = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · GSTR-9 annual return (working sheet)', client.businessName, client.gstin],
      [gstr9.fyLabel, `${formatDate(gstr9.from)} – ${formatDate(gstr9.to)}`],
      [],
      ['Particulars', 'Taxable', 'CGST', 'SGST', 'IGST'],
      ['4. Outward taxable supplies', gstr9.outward.taxable, gstr9.outward.cgst, gstr9.outward.sgst, gstr9.outward.igst],
      ['5. Credit notes (net)', gstr9.creditNotes.taxable, gstr9.creditNotes.cgst, gstr9.creditNotes.sgst, gstr9.creditNotes.igst],
      ['6. Zero-rated supplies', gstr9.zeroRated.taxable],
      ['7. Eligible ITC', gstr9.itc.taxable, gstr9.itc.cgst, gstr9.itc.sgst, gstr9.itc.igst],
      ['8. Net tax payable', gstr9.netPayable],
      ['9. RCM liability', gstr9.rcmLiability],
      ['10. Credit carried forward', gstr9.carriedForward],
      [],
      ['HSN lines reported (Table 12)', gstr9.hsnLines],
      ['Outward documents (Table 13)', gstr9.documents],
      ['GSTR-1 months filed', `${gstr9.monthsFiledGstr1}/12`],
      ['GSTR-3B months filed', `${gstr9.monthsFiledGstr3b}/12`],
    ];
    emit(`nexora-gstr9-${fyStart}`, 'GSTR-9 annual', rows, 4);
  };

  const downloadHsnCsv = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · GSTR-1 Table 12 — HSN summary', client.businessName, client.gstin],
      ['Return period', month],
      [],
      ['HSN', 'Description', 'UQC', 'Qty', 'Rate %', 'Taxable', 'CGST', 'SGST', 'IGST'],
      ...hsn.rows.map((row) => [
        row.hsn,
        row.description,
        row.uqc,
        row.quantity,
        row.rate,
        row.taxable,
        row.cgst,
        row.sgst,
        row.igst,
      ]),
      [],
      ['Total', '', '', '', '', hsn.taxable, hsn.cgst, hsn.sgst, hsn.igst],
    ];
    emit(`nexora-hsn-${month}`, 'HSN summary', rows, 4);
  };

  const downloadDocsCsv = () => {
    const rows: (string | number)[][] = [
      ['CloudBills · GSTR-1 Table 13 — document series', client.businessName, client.gstin],
      ['Return period', month],
      [],
      ['Document type', 'From', 'To', 'Count', 'Net value'],
      ...docs.map((row) => [row.label, row.fromNumber, row.toNumber, row.count, row.netValue]),
    ];
    emit(`nexora-documents-${month}`, 'Document series', rows, 4);
  };

  const openFilingDialog = (entry: FilingTarget, kind: 'gstr1' | 'gstr3b') => {
    setAckNumber('');
    setFilingDialog({
      period: entry.period,
      label: entry.label,
      kind,
      due: kind === 'gstr1' ? entry.gstr1Due : entry.gstr3bDue,
      payable: round2(kind === 'gstr1' ? entry.liability.total : entry.liability.total + entry.rcmLiability),
    });
  };

  const confirmFiling = () => {
    if (!filingDialog) return;
    if (!mayFile) {
      toast(
        `${workingAs?.name ?? 'This operator'} holds no GST filing right — the CA marks the return, or the owner grants it under Security control (Alt+O).`,
        'error',
      );
      return;
    }
    dispatch({
      type: 'gst/file',
      clientId: client.id,
      period: filingDialog.period,
      kind: filingDialog.kind,
      stamp: {
        filedAt: nowISO(),
        ackNumber: ackNumber.trim() || undefined,
        paid: filingDialog.kind === 'gstr3b' ? filingDialog.payable : undefined,
      },
    });
    toast(
      `${filingDialog.kind.toUpperCase()} for ${filingDialog.label} marked as filed`,
      'success',
    );
    setFilingDialog(null);
  };

  const undoFiling = (period: string, kind: 'gstr1' | 'gstr3b') => {
    if (!mayFile) {
      toast(
        `${workingAs?.name ?? 'This operator'} may not withdraw a filing record (P-210).`,
        'error',
      );
      return;
    }
    dispatch({ type: 'gst/unfile', clientId: client.id, period, kind });
  };

  const confirmEway = () => {
    if (!ewayDialog) return;
    if (!isVehicleNumber(vehicle)) {
      toast('Enter a valid vehicle number, e.g. TN09AB1234', 'error');
      return;
    }
    const km = Number(distance) || 0;
    if (km < 0) {
      toast('Distance must be a positive number of kilometres.', 'error');
      return;
    }
    const validUntil = eWayValidityEnd(ewayDialog.date, km);
    dispatch({
      type: 'gst/ewayBill',
      clientId: client.id,
      voucherId: ewayDialog.id,
      vehicle: normaliseVehicle(vehicle),
      distanceKm: km,
    });
    toast(
      `e-Way bill for ${ewayDialog.number} valid ${eWayValidityDays(km)} day${
        eWayValidityDays(km) === 1 ? '' : 's'
      } to ${formatDate(validUntil)}`,
      'success',
    );
    setEwayDialog(null);
    setVehicle('');
    setDistance('');
  };

  return (
    <div className="space-y-4">
      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-4 py-3.5">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              {tab === 'year' ? 'Filing year' : 'Return period'}
            </p>
            <p className="mt-0.5 font-serif text-lg">
              {tab === 'year'
                ? fiscalYearLabel(fyStart)
                : `${formatDate(from)} – ${formatDate(to)}`}
            </p>
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {client.gstin} · {client.businessName}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {tab === 'year' ? (
              <label className="block">
                <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Financial year
                </span>
                <select
                  value={fyStart}
                  onChange={(event) => setFyStart(Number(event.target.value))}
                  className="mt-1 h-9 rounded-sm border border-border bg-card px-2 font-mono text-xs"
                  aria-label="Financial year"
                >
                  {fyOptions.map((option) => (
                    <option key={option.startYear} value={option.startYear}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="block">
                <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Month
                </span>
                <Input
                  ref={monthRef}
                  type="month"
                  value={month}
                  onChange={(event) => setMonth(event.target.value || today.slice(0, 7))}
                  className="mt-1 h-9 w-40 font-mono text-xs"
                  aria-label="Return month"
                />
              </label>
            )}
            <div>
              <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Filing type
              </span>
              <div className="mt-1">
                <SegmentedControl
                  ariaLabel="GST filing type"
                  value={frequency}
                  onChange={(value) => changeFrequency(value as GstFrequency)}
                  items={[
                    { id: 'monthly', label: 'Monthly' },
                    { id: 'quarterly', label: 'Quarterly (QRMP)' },
                  ]}
                />
              </div>
            </div>
            <div>
              <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Export as
              </span>
              <div className="mt-1">
                <SegmentedControl
                  ariaLabel="Export format"
                  value={exportFormat}
                  onChange={(value) => setExportFormat(value as 'csv' | 'xlsx')}
                  items={[
                    { id: 'csv', label: 'CSV' },
                    { id: 'xlsx', label: 'Excel (.xlsx)' },
                  ]}
                />
              </div>
            </div>
            {tab !== 'year' ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setMonth(previousMonth(month))}
              >
                Previous month
              </Button>
            ) : null}
          </div>
        </div>
        <Tabs
          ariaLabel="GST return"
          value={tab}
          onChange={(value) => setTab(value as TabId)}
          items={[
            { id: 'year', label: 'Filing calendar' },
            { id: 'gstr1', label: 'GSTR-1' },
            { id: 'gstr3b', label: 'GSTR-3B' },
            { id: 'gstr2b', label: 'GSTR-2B match' },
            { id: 'gstr9', label: 'GSTR-9 annual' },
            { id: 'hsndocs', label: 'HSN & documents' },
            { id: 'einvoice', label: 'e-Invoice / e-Way' },
          ]}
          className="px-4"
        />
      </section>

      {tab === 'year' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard label="FY tax liability" value={formatINR(fyLiability)} note={`On ${formatINRDecimal(fyTaxable)} taxable`} />
            <KpiCard label="GSTR-1 filed" value={`${gstr1Filed}/${filingPeriods}`} note={gstr1Overdue ? `${gstr1Overdue} overdue` : 'On track'} />
            <KpiCard label="GSTR-3B filed" value={`${gstr3bFiled}/${filingPeriods}`} note={gstr3bOverdue ? `${gstr3bOverdue} overdue` : 'On track'} />
            <KpiCard
              label="Next 3B due"
              value={nextDue ? formatDate(nextDue.gstr3bDue) : 'All filed'}
              note={nextDue ? `${nextDue.label} · ${formatINR(nextDue.liability.total + nextDue.rcmLiability)}` : 'Every period marked filed'}
            />
          </div>

          {nextDue && (nextDue.gstr3b === 'overdue' || nextDue.gstr1 === 'overdue') ? (
            <div className="rounded-sm border border-brand-red/40 bg-brand-red/[0.06] px-4 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-brand-red">
                Overdue filings
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {filingRows
                  .filter((entry) => entry.gstr1 === 'overdue' || entry.gstr3b === 'overdue')
                  .map(
                    (entry) =>
                      `${entry.label}: ${[
                        entry.gstr1 === 'overdue' ? 'GSTR-1' : null,
                        entry.gstr3b === 'overdue' ? 'GSTR-3B' : null,
                      ]
                        .filter(Boolean)
                        .join(' and ')} overdue since ${formatDate(entry.gstr3bDue)}`,
                  )
                  .join(' · ')}
                . Interest under section 50 applies on late GSTR-3B cash payment.
              </p>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-lg">Filing calendar · {fiscalYearLabel(fyStart)}</h2>
            <Button variant="secondary" size="sm" onClick={downloadFilingCsv}>
              <Download className="size-3.5" />
              Year CSV
            </Button>
          </div>

          {frequency === 'quarterly' ? (
            <Table minWidth={1040}>
              <THead>
                <tr>
                  <Th>Quarter</Th>
                  <Th align="right">Taxable</Th>
                  <Th align="right">Tax</Th>
                  <Th align="right">RCM</Th>
                  <Th>GSTR-1 · 13th after quarter</Th>
                  <Th>GSTR-3B · {qrmpDay}{qrmpDay === 22 ? 'nd' : 'th'} after quarter</Th>
                </tr>
              </THead>
              <tbody>
                {quarters.map((entry) => (
                  <Tr
                    key={entry.period}
                    className={today >= entry.from && today <= entry.to ? 'bg-muted/30' : undefined}
                  >
                    <Td>
                      <p className="text-xs font-medium">{entry.label}</p>
                      <p className="font-mono text-[9px] text-muted-foreground">
                        {formatDate(entry.from)} – {formatDate(entry.to)}
                      </p>
                      <p className="mt-1 font-mono text-[9px] leading-relaxed text-muted-foreground">
                        IFF{' '}
                        {entry.iffWindows
                          .map((window) => `${window.label.split(' ')[0]} by ${formatDate(window.due)}`)
                          .join(' · ')}{' '}
                        · PMT-06{' '}
                        {entry.iffWindows.map((window) => formatDate(window.pmt06Due)).join(' · ')}
                      </p>
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(entry.liability.taxable)}
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(entry.liability.total)}
                    </Td>
                    <Td align="right" mono>
                      {entry.rcmLiability ? formatINRDecimal(entry.rcmLiability) : '—'}
                    </Td>
                    <Td>
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <StatusChip status={entry.gstr1} />
                          <p className="font-mono text-[9px] text-muted-foreground">
                            due {formatDate(entry.gstr1Due)}
                          </p>
                        </div>
                        {entry.gstr1 === 'filed' ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => undoFiling(entry.period, 'gstr1')}
                          >
                            Undo
                          </Button>
                        ) : (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => openFilingDialog(entry, 'gstr1')}
                            disabled={!mayFile}
                            title={
                              mayFile ? undefined : 'Needs the GST filing right (Alt+O → Security control)'
                            }
                          >
                            Mark filed
                          </Button>
                        )}
                      </div>
                    </Td>
                    <Td>
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <StatusChip status={entry.gstr3b} />
                          <p className="font-mono text-[9px] text-muted-foreground">
                            due {formatDate(entry.gstr3bDue)}
                          </p>
                        </div>
                        {entry.gstr3b === 'filed' ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => undoFiling(entry.period, 'gstr3b')}
                          >
                            Undo
                          </Button>
                        ) : (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => openFilingDialog(entry, 'gstr3b')}
                            disabled={!mayFile}
                            title={
                              mayFile ? undefined : 'Needs the GST filing right (Alt+O → Security control)'
                            }
                          >
                            Mark filed
                          </Button>
                        )}
                      </div>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          ) : (
          <Table minWidth={980}>
            <THead>
              <tr>
                <Th>Month</Th>
                <Th align="right">Taxable</Th>
                <Th align="right">Tax</Th>
                <Th align="right">RCM</Th>
                <Th>GSTR-1 · 11th next month</Th>
                <Th>GSTR-3B · 20th next month</Th>
              </tr>
            </THead>
            <tbody>
              {calendar.map((entry) => (
                <Tr key={entry.period} className={entry.period === today.slice(0, 7) ? 'bg-muted/30' : undefined}>
                  <Td>
                    <p className="text-xs font-medium">{entry.label}</p>
                    <p className="font-mono text-[9px] text-muted-foreground">
                      {formatDate(entry.from)} – {formatDate(entry.to)}
                    </p>
                  </Td>
                  <Td align="right" mono>
                    {formatINRDecimal(entry.liability.taxable)}
                  </Td>
                  <Td align="right" mono>
                    {formatINRDecimal(entry.liability.total)}
                  </Td>
                  <Td align="right" mono>
                    {entry.rcmLiability ? formatINRDecimal(entry.rcmLiability) : '—'}
                  </Td>
                  <Td>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <StatusChip status={entry.gstr1} />
                        <p className="font-mono text-[9px] text-muted-foreground">
                          due {formatDate(entry.gstr1Due)}
                        </p>
                      </div>
                      {entry.gstr1 === 'filed' ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => undoFiling(entry.period, 'gstr1')}
                        >
                          Undo
                        </Button>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => openFilingDialog(entry, 'gstr1')}
                          disabled={!mayFile}
                          title={
                            mayFile ? undefined : 'Needs the GST filing right (Alt+O → Security control)'
                          }
                        >
                          Mark filed
                        </Button>
                      )}
                    </div>
                  </Td>
                  <Td>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <StatusChip status={entry.gstr3b} />
                        <p className="font-mono text-[9px] text-muted-foreground">
                          due {formatDate(entry.gstr3bDue)}
                        </p>
                      </div>
                      {entry.gstr3b === 'filed' ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => undoFiling(entry.period, 'gstr3b')}
                        >
                          Undo
                        </Button>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => openFilingDialog(entry, 'gstr3b')}
                          disabled={!mayFile}
                          title={
                            mayFile ? undefined : 'Needs the GST filing right (Alt+O → Security control)'
                          }
                        >
                          Mark filed
                        </Button>
                      )}
                    </div>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          )}
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {frequency === 'quarterly'
              ? 'Liability is summed from posted sales, credit notes, purchases and debit notes in each quarter. A QRMP filer furnishes B2B invoices for the first two months through the IFF (window closes on the 13th) and pays PMT-06 by the 25th; GSTR-1 and GSTR-3B are filed once the quarter closes. Filing stamps are stored per workspace; nothing on this screen is submitted to the GST portal.'
              : 'Liability is computed from posted sales, credit notes, purchases and debit notes in each calendar month. Zero-rated export/SEZ supplies carry no tax but are tracked for GSTR-1 Table 6. Filing stamps are stored per workspace; nothing on this screen is submitted to the GST portal.'}
          </p>
        </div>
      ) : null}

      {tab === 'gstr1' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard label="Taxable value" value={formatINR(gstr1.taxable)} note={`${gstr1.invoiceCount} invoices`} />
            <KpiCard label="Output tax" value={formatINR(gstr1.totalTax)} note="CGST + SGST + IGST" />
            <KpiCard
              label="Zero-rated"
              value={formatINR(gstr1.zeroRated.withLut.taxable + gstr1.zeroRated.withoutLut.taxable)}
              note={`${gstr1.zeroRated.withLut.documents} LUT · ${gstr1.zeroRated.withoutLut.documents} with IGST`}
            />
            <KpiCard label="Documents" value={String(gstr1.documentCount)} note="Invoices + credit notes" />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-lg">
              Section summary{frequency === 'quarterly' ? ` · ${activeMonthLabel}` : ''}
            </h2>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={downloadGstr1Csv}>
                <Download className="size-3.5" />
                CSV
              </Button>
              {frequency === 'monthly' ? (
                <Button variant="secondary" size="sm" onClick={downloadGstr1Json}>
                  <FileJson className="size-3.5" />
                  GSTR-1 JSON
                </Button>
              ) : activeQuarter.index < 2 ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={downloadIffJson}
                  title="QRMP filers furnish month 1 and month 2 B2B invoices through the portal's IFF page — B2B and registered credit notes only."
                >
                  <FileJson className="size-3.5" />
                  IFF JSON · {activeMonthLabel}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={downloadGstr1Json}
                  title={`Full GSTR-1 for ${formatDate(activeQuarter.from)} – ${formatDate(activeQuarter.to)}`}
                >
                  <FileJson className="size-3.5" />
                  Quarterly GSTR-1 JSON
                </Button>
              )}
            </div>
          </div>

          {frequency === 'quarterly' ? (
            <div className="rounded-sm border border-border bg-muted/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
              <p className="font-medium text-foreground">
                {activeQuarter.index < 2
                  ? `Month ${activeQuarter.index + 1} of the quarter — furnish the IFF now`
                  : 'Quarter closing month — file the quarterly GSTR-1'}
              </p>
              <p className="mt-1">
                {activeQuarter.index < 2
                  ? `${activeMonthLabel} goes to registered buyers through the IFF: B2B invoices and registered credit notes only, uploaded by ${formatDate(activeIffDue)}. Pay PMT-06 for the month by ${formatDate(activePmt06Due)}. The full GSTR-1 — B2C, exports, HSN and the document series — is filed for the whole quarter once it closes on ${formatDate(activeQuarter.to)}.`
                  : `${activeMonthLabel} closes the quarter. The quarterly GSTR-1 covers ${formatDate(activeQuarter.from)} – ${formatDate(activeQuarter.to)} and is due ${formatDate(activeQuarterGstr1Due)}; GSTR-3B is due ${formatDate(quarter3bDue)}. No IFF window applies to this month.`}
              </p>
            </div>
          ) : null}

          {jsonWarnings.length > 0 ? (
            <div className="rounded-sm border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <p className="font-medium">
                The file downloaded. Review these before uploading — anything the portal would
                refuse says so, and the rest is data this file leaves for another return:
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-relaxed">
                {jsonWarnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <Table minWidth={720}>
            <THead>
              <tr>
                <Th>Section</Th>
                <Th align="right">Documents</Th>
                <Th align="right">Taxable</Th>
                <Th align="right">CGST</Th>
                <Th align="right">SGST</Th>
                <Th align="right">IGST</Th>
                <Th align="right">Tax</Th>
              </tr>
            </THead>
            <tbody>
              {gstr1.sections.map((section) => (
                <Tr key={section.key}>
                  <Td>
                    <p className="text-xs">{section.label}</p>
                    <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                      {section.key === 'b2b'
                        ? 'Registered buyers'
                        : section.key === 'b2c'
                          ? 'Unregistered buyers'
                          : 'Sales returns'}
                    </p>
                  </Td>
                  <Td align="right" mono>
                    {section.invoices}
                  </Td>
                  <Td align="right" mono>
                    {formatINRDecimal(section.taxable)}
                  </Td>
                  <Td align="right" mono>
                    {formatINRDecimal(section.cgst)}
                  </Td>
                  <Td align="right" mono>
                    {formatINRDecimal(section.sgst)}
                  </Td>
                  <Td align="right" mono>
                    {formatINRDecimal(section.igst)}
                  </Td>
                  <Td align="right" mono>
                    {formatINRDecimal(section.cgst + section.sgst + section.igst)}
                  </Td>
                </Tr>
              ))}
              <Tr className="bg-muted/40 font-medium">
                <Td>Total</Td>
                <Td align="right" mono>
                  {gstr1.documentCount}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr1.taxable)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr1.cgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr1.sgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr1.igst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr1.totalTax)}
                </Td>
              </Tr>
            </tbody>
          </Table>

          <section>
            <h2 className="mb-2 font-serif text-lg">Rate-wise outward supply</h2>
            <Table minWidth={620}>
              <THead>
                <tr>
                  <Th>GST rate</Th>
                  <Th align="right">Line count</Th>
                  <Th align="right">Taxable</Th>
                  <Th align="right">CGST</Th>
                  <Th align="right">SGST</Th>
                  <Th align="right">IGST</Th>
                </tr>
              </THead>
              <tbody>
                {gstr1.rates.map((row) => (
                  <Tr key={row.rate}>
                    <Td mono>{row.rate}%</Td>
                    <Td align="right" mono>
                      {row.invoices}
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(row.taxable)}
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(row.cgst)}
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(row.sgst)}
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(row.igst)}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              {frequency === 'quarterly'
                ? activeQuarter.index < 2
                  ? `Built from posted sales and credit-note vouchers. IFF JSON carries this month's B2B invoices and registered credit notes, the only tables the portal's IFF page accepts. The quarterly GSTR-1 JSON — B2C, exports, HSN and the document series for ${formatDate(activeQuarter.from)} – ${formatDate(activeQuarter.to)} — is prepared once the quarter closes. Marking a return filed on this screen records the date in your books; it does not submit anything to the portal.`
                  : `Built from posted sales and credit-note vouchers. The Quarterly GSTR-1 JSON covers ${formatDate(activeQuarter.from)} – ${formatDate(activeQuarter.to)} — Tables 4 to 8, the Table 12 HSN split and the Table 13 document series — ready to upload through the GST portal's offline tool or a GSP. Marking a return filed on this screen records the date in your books; it does not submit anything to the portal.`
                : 'Built from posted sales and credit-note vouchers. GSTR-1 JSON is the offline-utility file for the selected month — Tables 4 to 8, the Table 12 HSN split and the Table 13 document series — ready to upload through the GST portal\'s offline tool or a GSP. Marking a return filed on this screen records the date in your books; it does not submit anything to the portal.'}
            </p>
          </section>
        </div>
      ) : null}

      {tab === 'gstr3b' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard label="Outward taxable" value={formatINR(gstr3b.outwardTaxable)} note="3.1(a) supplies" />
            <KpiCard label="ITC available" value={formatINR(gstr3b.itc.total)} note="From purchase vouchers" />
            <KpiCard label="Net payable" value={formatINR(gstr3b.payable)} note={gstr3b.carriedForward ? 'Credit carried forward' : 'Cash + credit ledger'} />
            <KpiCard label="RCM in cash" value={formatINR(gstr3b.payableRcm)} note="3.1(d) reverse charge" />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-lg">Form 3B working</h2>
            <Button variant="secondary" size="sm" onClick={downloadGstr3bCsv}>
              <Download className="size-3.5" />
              CSV
            </Button>
          </div>

          <Table minWidth={700}>
            <THead>
              <tr>
                <Th>Particulars</Th>
                <Th align="right">Taxable</Th>
                <Th align="right">CGST</Th>
                <Th align="right">SGST</Th>
                <Th align="right">IGST</Th>
                <Th align="right">Total tax</Th>
              </tr>
            </THead>
            <tbody>
              <Tr>
                <Td>
                  3.1 Outward taxable supplies
                  <span className="ml-1 font-mono text-[9px] uppercase text-muted-foreground">sales − credit notes</span>
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.outwardTaxable)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.outward.cgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.outward.sgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.outward.igst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.outward.total)}
                </Td>
              </Tr>
              <Tr>
                <Td>
                  Zero-rated supplies
                  <span className="ml-1 font-mono text-[9px] uppercase text-muted-foreground">exports / SEZ</span>
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.zeroRatedTaxable)}
                </Td>
                <Td />
                <Td />
                <Td />
                <Td />
              </Tr>
              <Tr>
                <Td>
                  3.1(d) Reverse charge liability
                  <span className="ml-1 font-mono text-[9px] uppercase text-muted-foreground">RCM purchases</span>
                </Td>
                <Td />
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.rcm.cgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.rcm.sgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.rcm.igst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.rcm.total)}
                </Td>
              </Tr>
              <Tr>
                <Td>
                  4. Eligible ITC
                  <span className="ml-1 font-mono text-[9px] uppercase text-muted-foreground">purchases − debit notes</span>
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.inwardTaxable)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.itc.cgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.itc.sgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.itc.igst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.itc.total)}
                </Td>
              </Tr>
              <Tr className="bg-muted/40 font-medium">
                <Td>5. Net tax payable</Td>
                <Td />
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.net.cgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.net.sgst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.net.igst)}
                </Td>
                <Td align="right" mono>
                  {formatINRDecimal(gstr3b.net.total)}
                </Td>
              </Tr>
            </tbody>
          </Table>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Output tax is net of credit notes, and ITC is net of debit notes. Reverse-charge tax
            must be paid in cash and is shown separately from the credit-adjusted payable. LUT
            exports are reported as zero-rated and excluded from the tax payable above.
          </p>
          {frequency === 'quarterly' ? (
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {activeQuarter.index < 2
                ? `Quarterly (QRMP) filer: this sheet is the monthly payment basis. Deposit PMT-06 for ${activeMonthLabel} by ${formatDate(activePmt06Due)}; the quarterly GSTR-3B for ${formatDate(activeQuarter.from)} – ${formatDate(activeQuarter.to)} is due ${formatDate(quarter3bDue)}.`
                : `Quarterly (QRMP) filer: ${activeMonthLabel} closes the quarter, so there is no PMT-06 for it — the quarter's GSTR-3B for ${formatDate(activeQuarter.from)} – ${formatDate(activeQuarter.to)} covers the third month's tax and is due ${formatDate(quarter3bDue)}.`}
            </p>
          ) : null}
        </div>
      ) : null}

      {tab === 'gstr2b' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border bg-card px-4 py-3">
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                Statement source
              </p>
              <p className="mt-0.5 truncate text-xs">
                {gstr2b.imported ? (
                  <>
                    <span className="font-mono">{gstr2b.sourceFile}</span> ·{' '}
                    {gstr2b.rows.length} rows · {formatDate(from)} – {formatDate(to)}
                  </>
                ) : (
                  <>
                    Seeded demo extract · {gstr2b.rows.length} rows. None of this came from the GST
                    portal.
                  </>
                )}
              </p>
            </div>
            {mayFile ? (
              <Button size="sm" onClick={openImport}>
                <FileUp className="size-3.5" />
                {gstr2b.imported ? 'Re-import statement' : 'Import 2B statement'}
              </Button>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                {workingAs?.name ?? 'This operator'} holds no GST filing right — the owner grants it
                under Security control (Alt+O).
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-3 lg:divide-y-0">
            <KpiCard label="Matched" value={String(gstr2b.matchedCount)} note="Supplier invoice found in books" />
            <KpiCard label="Missing in books" value={String(gstr2b.missingCount)} note="Book the purchase to claim ITC" />
            <KpiCard
              label="Self-assessed"
              value={String(gstr2b.selfAssessedCount)}
              note="Bills of entry, RCM and eco — no supplier bill to find"
            />
            <KpiCard label="ITC available" value={formatINR(gstr2b.itcAvailable)} note="Matched invoices, cess included" />
            <KpiCard label="ITC at risk" value={formatINR(gstr2b.itcAtRisk)} note="Unmatched rows in the statement" />
            <KpiCard
              label="ITC denied"
              value={formatINR(gstr2b.itcDenied)}
              note="The statement itself refuses credit on these rows"
            />
          </div>

          {gstr2b.sections.length > 1 ? (
            <div className="rounded-sm border border-border bg-card">
              <p className="border-b border-border px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                Portal tables in this statement
              </p>
              <ul className="divide-y divide-border">
                {gstr2b.sections.map((bucket) => (
                  <li key={bucket.key} className="flex items-center justify-between gap-3 px-4 py-2 text-xs">
                    <span className="truncate">{bucket.label}</span>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {bucket.count} · {formatINR(bucket.taxable)} · tax {formatINR(bucket.tax)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-lg">2B reconciliation</h2>
            <Button variant="secondary" size="sm" onClick={downloadGstr2bCsv}>
              <Download className="size-3.5" />
              CSV
            </Button>
          </div>

          <Table minWidth={980}>
            <THead>
              <tr>
                <Th>Supplier</Th>
                <Th>Table</Th>
                <Th>Invoice</Th>
                <Th>Date</Th>
                <Th align="right">Taxable</Th>
                <Th align="right">Tax</Th>
                <Th>Status</Th>
                <Th>Book voucher</Th>
              </tr>
            </THead>
            <tbody>
              {gstr2b.rows.length === 0 ? (
                <tr>
                  <Td colSpan={8} className="py-8 text-center text-sm text-muted-foreground">
                    No GSTR-2B rows for this month.
                  </Td>
                </tr>
              ) : (
                gstr2b.rows.map((row) => (
                  <Tr key={row.id}>
                    <Td>
                      <p className="text-xs">{row.supplierName}</p>
                      <p className="font-mono text-[9px] text-muted-foreground">{row.supplierGstin}</p>
                    </Td>
                    <Td mono>
                      <span className="whitespace-nowrap text-[10px] uppercase tracking-[0.1em]">
                        {row.section ?? 'B2B'}
                      </span>
                      {row.amended ? (
                        <span className="ml-1 text-[9px] text-brand-amber" title="Amended in a later statement">
                          amd
                        </span>
                      ) : null}
                    </Td>
                    <Td mono>{row.invoiceNumber}</Td>
                    <Td mono>{formatDate(row.date)}</Td>
                    <Td align="right" mono>
                      {formatINRDecimal(row.taxable)}
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(row.tax)}
                    </Td>
                    <Td>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1.5 whitespace-nowrap text-xs',
                          TWO_B_STATUS_CLASS[row.status],
                        )}
                        title={TWO_B_STATUS_HINT[row.status]}
                      >
                        <span
                          className={cn('size-1.5 rounded-full', TWO_B_STATUS_DOT[row.status])}
                        />
                        {TWO_B_STATUS_LABEL[row.status]}
                      </span>
                    </Td>
                    <Td mono>{row.matchedVoucherNumber ?? '—'}</Td>
                  </Tr>
                ))
              )}
            </tbody>
          </Table>

          {gstr2b.booksOnly.length > 0 ? (
            <div className="rounded-sm border border-brand-amber/40 bg-brand-amber/[0.06] px-4 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-brand-amber">
                In books, not in 2B · {gstr2b.booksOnly.length} purchase bills
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {gstr2b.booksOnly
                  .slice(0, 4)
                  .map((voucher) => `${voucher.number} (${voucher.partyName})`)
                  .join(' · ')}
                {gstr2b.booksOnly.length > 4 ? ' …' : ''}
                . Suppliers may file late; hold ITC until it appears in 2B.
              </p>
            </div>
          ) : null}

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {gstr2b.imported
              ? 'Rows are matched on the supplier GSTIN plus a taxable value within ₹5, or on the same invoice number within three days. Bills of entry, e-commerce collections and reverse-charge supplies carry no supplier bill, so they match on the document number alone and are reported as self-assessed rather than missing. Cess is part of a row’s tax.'
              : 'These rows are the seeded demo extract, matched locally by supplier GSTIN and taxable value within ₹5. Import the statement the portal downloaded to reconcile against your real credit.'}
            CloudBills never signs in to GSTN (X-06); download the file yourself and bring it here.
          </p>

          <Dialog
            open={importOpen}
            onClose={() => setImportOpen(false)}
            title="Import GSTR-2B statement"
            description="Download the 2B JSON or CSV from the portal for the month, then choose the file or paste its contents. Nothing is written until you confirm."
            size="lg"
            footer={
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-muted-foreground">
                  {plan2b && parsed2b?.ok
                    ? `${plan2b.added} rows in · ${plan2b.replaced} existing rows for ${
                        parsed2b.periodLabel || 'the statement period'
                      } out · ${plan2b.carried} rows from other months stay`
                    : 'Pick a file or paste the statement to see what it holds.'}
                </p>
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setImportOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={!parsed2b?.ok || !plan2b || plan2b.added === 0}
                    onClick={commit2bImport}
                  >
                    Import {plan2b && plan2b.added > 0 ? `${plan2b.added} rows` : ''}
                  </Button>
                </div>
              </div>
            }
          >
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => importRef.current?.click()}>
                  <FileUp className="size-3.5" />
                  Choose .json or .csv
                </Button>
                <input
                  ref={importRef}
                  type="file"
                  accept=".json,.csv,.txt"
                  className="hidden"
                  onChange={(event) => {
                    read2bFile(event.target.files?.[0] ?? null);
                    event.target.value = '';
                  }}
                />
                {importName ? (
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                    {importName}
                  </span>
                ) : null}
              </div>

              <label className="block">
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Or paste the statement
                </span>
                <textarea
                  value={importText}
                  onChange={(event) => {
                    setImportText(event.target.value);
                    setImportName('');
                  }}
                  rows={6}
                  placeholder='{"data":{"gstin":"29AABCS1234A1Z9","rtnprd":"112026","invoiceDetails":{"B2B":[{"ctin":"29AAACG5678B1Z2","inv":[{"inum":"GR-204","idt":"02-11-2026","val":118000,"txval":100000,"camt":4500,"samt":4500,"iamt":0}]}]}}}'
                  className="mt-1 w-full rounded-sm border border-border bg-background px-2.5 py-2 font-mono text-[11px] outline-none focus:border-primary"
                />
              </label>

              {!importText.trim() ? (
                <p className="text-xs text-muted-foreground">
                  Both portal shapes are read — the GSTN static file with{' '}
                  <span className="font-mono">invoiceDetails</span> tables, and the supplier-grouped
                  file with <span className="font-mono">ctin</span> and <span className="font-mono">inv[]</span>.
                  A CSV re-saved from the portal’s Excel download works too.
                </p>
              ) : parsed2b && !parsed2b.ok ? (
                <div className="rounded-sm border border-brand-red/40 bg-brand-red/[0.06] px-3 py-2 text-xs text-brand-red">
                  {parsed2b.issues.length
                    ? parsed2b.issues.map((issue, index) => (
                        <p key={index}>
                          {issue.message}
                          {issue.ref ? ` (${issue.ref})` : ''}
                        </p>
                      ))
                    : 'That is not a 2B statement. Nothing was read from it.'}
                </div>
              ) : parsed2b ? (
                <>
                  {gstinNotice ? (
                    <p className="rounded-sm border border-brand-amber/40 bg-brand-amber/[0.06] px-3 py-2 text-xs text-brand-amber">
                      {gstinNotice}
                    </p>
                  ) : null}
                  <div className="grid gap-2 sm:grid-cols-4">
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Period</p>
                      <p className="text-xs">{parsed2b.periodLabel || 'not stated in file'}</p>
                    </div>
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Rows</p>
                      <p className="text-xs">
                        {parsed2b.totals.count}
                        {parsed2b.skipped ? ` · ${parsed2b.skipped} unread` : ''}
                      </p>
                    </div>
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Taxable</p>
                      <p className="font-mono text-xs">{formatINR(parsed2b.totals.taxable)}</p>
                    </div>
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Tax</p>
                      <p className="font-mono text-xs">{formatINR(parsed2b.totals.tax)}</p>
                    </div>
                  </div>

                  <Table minWidth={520}>
                    <THead>
                      <tr>
                        <Th>Portal table</Th>
                        <Th align="right">Rows</Th>
                        <Th align="right">Taxable</Th>
                        <Th align="right">Tax</Th>
                      </tr>
                    </THead>
                    <tbody>
                      {parsed2b.sections.map((bucket) => (
                        <Tr key={bucket.key}>
                          <Td>{bucket.label}</Td>
                          <Td align="right" mono>
                            {bucket.count}
                          </Td>
                          <Td align="right" mono>
                            {formatINRDecimal(bucket.taxable)}
                          </Td>
                          <Td align="right" mono>
                            {formatINRDecimal(bucket.tax)}
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>

                  {parsed2b.totals.itcBlocked > 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {formatINR(parsed2b.totals.itcAvailable)} of credit is available and{' '}
                      {formatINR(parsed2b.totals.itcBlocked)} is blocked by the statement itself.
                    </p>
                  ) : null}

                  {parsed2b.issues.length ? (
                    <ul className="space-y-1 rounded-sm border border-border bg-muted/30 px-3 py-2">
                      {parsed2b.issues.slice(0, 8).map((issue, index) => (
                        <li
                          key={index}
                          className={cn(
                            'text-[11px] leading-relaxed',
                            issue.severity === 'error' ? 'text-brand-red' : 'text-brand-amber',
                          )}
                        >
                          {issue.message}
                          {issue.ref ? ` (${issue.ref})` : ''}
                        </li>
                      ))}
                      {parsed2b.issues.length > 8 ? (
                        <li className="text-[11px] text-muted-foreground">
                          …{parsed2b.issues.length - 8} more.
                        </li>
                      ) : null}
                    </ul>
                  ) : null}
                </>
              ) : null}
            </div>
          </Dialog>
        </div>
      ) : null}

      {tab === 'gstr9' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard label="Outward supplies" value={formatINR(gstr9.outward.taxable)} note="Table 4 · FY total" />
            <KpiCard label="Eligible ITC" value={formatINR(gstr9.itc.total)} note="Table 7" />
            <KpiCard label="Net payable" value={formatINR(gstr9.netPayable)} note={`Incl. RCM ${formatINR(gstr9.rcmLiability)}`} />
            <KpiCard label="Carried forward" value={formatINR(gstr9.carriedForward)} note="Excess credit to next FY" />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-lg">Annual return working · {gstr9.fyLabel}</h2>
            <Button variant="secondary" size="sm" onClick={downloadGstr9Csv}>
              <Download className="size-3.5" />
              Working sheet
            </Button>
          </div>

          <Table minWidth={760}>
            <THead>
              <tr>
                <Th>Particulars</Th>
                <Th align="right">Taxable</Th>
                <Th align="right">CGST</Th>
                <Th align="right">SGST</Th>
                <Th align="right">IGST</Th>
              </tr>
            </THead>
            <tbody>
              <Tr>
                <Td>4. Outward taxable supplies</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.outward.taxable)}</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.outward.cgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.outward.sgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.outward.igst)}</Td>
              </Tr>
              <Tr>
                <Td>5. Credit notes (net of debits)</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.creditNotes.taxable)}</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.creditNotes.cgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.creditNotes.sgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.creditNotes.igst)}</Td>
              </Tr>
              <Tr>
                <Td>6. Zero-rated supplies (exports / SEZ)</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.zeroRated.taxable)}</Td>
                <Td /><Td /><Td />
              </Tr>
              <Tr>
                <Td>7. Eligible ITC (purchases − debit notes)</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.itc.taxable)}</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.itc.cgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.itc.sgst)}</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.itc.igst)}</Td>
              </Tr>
              <Tr className="bg-muted/40 font-medium">
                <Td>8. Net tax payable (incl. RCM in cash)</Td>
                <Td align="right" mono>{formatINRDecimal(gstr9.netPayable)}</Td>
                <Td /><Td /><Td />
              </Tr>
            </tbody>
          </Table>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-sm border border-border bg-card px-4 py-3">
              <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                <CalendarCheck className="size-3" />
                Monthly filing progress
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                GSTR-1 filed {gstr9.monthsFiledGstr1}/12 months · GSTR-3B filed{' '}
                {gstr9.monthsFiledGstr3b}/12 months. GSTR-9 is due 31 December after the financial
                year ends and must reconcile with the sum of monthly returns.
              </p>
            </div>
            <div className="rounded-sm border border-border bg-card px-4 py-3">
              <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                <ReceiptText className="size-3" />
                Annexures
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {gstr9.hsnLines} HSN lines under Table 12 and {gstr9.documents} outward documents
                under Table 13 for the year. Review them in the “HSN & documents” tab month by
                month or in the GSTR-1 JSON.
              </p>
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            The working sheet aggregates the same books used for monthly GSTR-1/3B. Reconcile it
            against your filed returns before preparing the portal upload; this demo computes the
            annual figures but does not file them.
          </p>
        </div>
      ) : null}

      {tab === 'hsndocs' ? (
        <div className="space-y-6">
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-lg">HSN-wise summary · Table 12</h2>
              <Button variant="secondary" size="sm" onClick={downloadHsnCsv}>
                <Download className="size-3.5" />
                CSV
              </Button>
            </div>
            <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
              <KpiCard label="Taxable" value={formatINR(hsn.taxable)} note="Sales − credit notes" />
              <KpiCard label="CGST + SGST" value={formatINR(hsn.cgst + hsn.sgst)} note="Intra-state lines" />
              <KpiCard label="IGST" value={formatINR(hsn.igst)} note="Inter-state lines" />
              <KpiCard label="HSN lines" value={String(hsn.rows.length)} note="Distinct HSN + rate" />
            </div>
            <Table minWidth={900}>
              <THead>
                <tr>
                  <Th>HSN</Th>
                  <Th>Description</Th>
                  <Th>UQC</Th>
                  <Th align="right">Qty</Th>
                  <Th align="right">Rate %</Th>
                  <Th align="right">Taxable</Th>
                  <Th align="right">CGST</Th>
                  <Th align="right">SGST</Th>
                  <Th align="right">IGST</Th>
                </tr>
              </THead>
              <tbody>
                {hsn.rows.length === 0 ? (
                  <tr>
                    <Td className="py-8 text-center text-sm text-muted-foreground">
                      No item lines with HSN codes this month.
                    </Td>
                  </tr>
                ) : (
                  hsn.rows.map((row) => (
                    <Tr key={`${row.hsn}-${row.rate}`}>
                      <Td mono>{row.hsn}</Td>
                      <Td>
                        <p className="max-w-[16rem] truncate text-xs">{row.description}</p>
                      </Td>
                      <Td mono>{row.uqc}</Td>
                      <Td align="right" mono>{row.quantity}</Td>
                      <Td align="right" mono>{row.rate}%</Td>
                      <Td align="right" mono>{formatINRDecimal(row.taxable)}</Td>
                      <Td align="right" mono>{formatINRDecimal(row.cgst)}</Td>
                      <Td align="right" mono>{formatINRDecimal(row.sgst)}</Td>
                      <Td align="right" mono>{formatINRDecimal(row.igst)}</Td>
                    </Tr>
                  ))
                )}
                {hsn.rows.length > 0 ? (
                  <Tr className="bg-muted/40 font-medium">
                    <Td colSpan={5}>Total</Td>
                    <Td align="right" mono>{formatINRDecimal(hsn.taxable)}</Td>
                    <Td align="right" mono>{formatINRDecimal(hsn.cgst)}</Td>
                    <Td align="right" mono>{formatINRDecimal(hsn.sgst)}</Td>
                    <Td align="right" mono>{formatINRDecimal(hsn.igst)}</Td>
                  </Tr>
                ) : null}
              </tbody>
            </Table>
          </section>

          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-lg">Document series · Table 13</h2>
              <Button variant="secondary" size="sm" onClick={downloadDocsCsv}>
                <Download className="size-3.5" />
                CSV
              </Button>
            </div>
            <Table minWidth={720}>
              <THead>
                <tr>
                  <Th>Document type</Th>
                  <Th>Series prefix</Th>
                  <Th>From</Th>
                  <Th>To</Th>
                  <Th align="right">Count</Th>
                  <Th align="right">Net value</Th>
                </tr>
              </THead>
              <tbody>
                {docs.length === 0 ? (
                  <tr>
                    <Td className="py-8 text-center text-sm text-muted-foreground">
                      No outward documents this month.
                    </Td>
                  </tr>
                ) : (
                  docs.map((row) => (
                    <Tr key={row.kind}>
                      <Td className="text-xs">{row.label}</Td>
                      <Td mono>{row.prefix}</Td>
                      <Td mono className="max-w-[14rem] truncate">{row.fromNumber}</Td>
                      <Td mono className="max-w-[14rem] truncate">{row.toNumber}</Td>
                      <Td align="right" mono>{row.count}</Td>
                      <Td align="right" mono>{formatINRDecimal(row.netValue)}</Td>
                    </Tr>
                  ))
                )}
              </tbody>
            </Table>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Table 13 lists the invoice, credit-note and delivery-challan number series issued in
              the period so the portal annexure can be cross-checked against the books.
            </p>
          </section>
        </div>
      ) : null}

      {tab === 'einvoice' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
            <KpiCard label="B2B invoices ≥ ₹50k" value={String(eInvoices.length)} note="e-Invoice threshold" />
            <KpiCard
              label="IRN generated"
              value={String(generated)}
              note="Captured in this workspace"
            />
            <KpiCard
              label="Awaiting IRN"
              value={String(eInvoices.length - generated - irnCancelled)}
              note="Queue for the portal"
            />
            <KpiCard label="e-Way bills" value={String(ewayCount)} note="Generated this month" />
          </div>

          <div className="flex flex-wrap items-start justify-between gap-3">
            <h2 className="font-serif text-lg">e-Invoice queue</h2>
            <p className="max-w-md text-right text-[11px] leading-relaxed text-muted-foreground">
              IRN is a deterministic demo hash of the voucher · B2B sales above ₹50,000.{' '}
              <a
                href="#/erp/compliance"
                className="font-mono text-[10px] uppercase tracking-[0.12em] text-brand-red hover:underline"
              >
                Issue, cancel and consolidate →
              </a>
            </p>
          </div>

          <Table minWidth={980}>
            <THead>
              <tr>
                <Th>Invoice</Th>
                <Th>Date</Th>
                <Th>Buyer</Th>
                <Th align="right">Value</Th>
                <Th>IRN (demo)</Th>
                <Th>e-Way bill</Th>
                <Th>Status</Th>
              </tr>
            </THead>
            <tbody>
              {eInvoices.length === 0 ? (
                <tr>
                  <Td className="py-8 text-center text-sm text-muted-foreground">
                    No B2B invoices above ₹50,000 this month.
                  </Td>
                </tr>
              ) : (
                eInvoices.map((row) => (
                  <Tr key={row.voucher.id}>
                    <Td mono>{row.voucher.number}</Td>
                    <Td mono>{formatDate(row.voucher.date)}</Td>
                    <Td>
                      <p className="text-xs">{row.voucher.partyName}</p>
                      <p className="font-mono text-[9px] text-muted-foreground">
                        {row.voucher.partyGstin}
                      </p>
                    </Td>
                    <Td align="right" mono>
                      {formatINRDecimal(row.voucher.total)}
                    </Td>
                    <Td>
                      {row.irn ? (
                        <span
                          className="block max-w-[19rem] truncate font-mono text-[10px] text-muted-foreground"
                          title={row.irn}
                        >
                          {row.irn}
                        </span>
                      ) : (
                        <span className="font-mono text-[10px] text-muted-foreground">
                          not generated
                        </span>
                      )}
                    </Td>
                    <Td>
                      {row.voucher.ewayBill ? (
                        <div>
                          <p className="font-mono text-[10px]">{row.voucher.ewayBill.number}</p>
                          <p className="font-mono text-[9px] text-muted-foreground">
                            {row.voucher.ewayBill.vehicle} · valid to{' '}
                            {formatDate(row.voucher.ewayBill.validUntil)}
                          </p>
                        </div>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setVehicle('');
                            setDistance('');
                            setEwayDialog(row.voucher);
                          }}
                        >
                          <Truck className="size-3.5" />
                          Generate
                        </Button>
                      )}
                    </Td>
                    <Td>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1.5 whitespace-nowrap text-xs',
                          row.status === 'generated'
                            ? 'text-brand-green'
                            : row.status === 'cancelled'
                              ? 'text-brand-red'
                              : 'text-brand-amber',
                        )}
                      >
                        <span
                          className={cn(
                            'size-1.5 rounded-full',
                            row.status === 'generated'
                              ? 'bg-brand-green'
                              : row.status === 'cancelled'
                                ? 'bg-brand-red'
                                : 'bg-brand-amber',
                          )}
                        />
                        {row.status === 'generated'
                          ? 'IRN generated'
                          : row.status === 'cancelled'
                            ? 'IRN cancelled'
                            : 'Eligible'}
                      </span>
                    </Td>
                  </Tr>
                ))
              )}
            </tbody>
          </Table>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-sm border border-border bg-card px-4 py-3">
              <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                <ReceiptText className="size-3" />
                e-Invoice
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                Turnover above ₹5 crore makes B2B invoices e-invoice mandatory. This queue lists
                what qualifies; issuing the acknowledgement, cancelling an IRN within the 24-hour
                window and consolidating movements all sit under{' '}
                <span className="font-mono text-[10px] text-foreground">Compliance documents</span>.
                Live IRP integration is not included.
              </p>
            </div>
            <div className="rounded-sm border border-border bg-card px-4 py-3">
              <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                <ShieldCheck className="size-3" />
                e-Way bill
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                Goods movement above ₹50,000 needs an e-way bill. Enter the vehicle number to
                generate a Part-B demo e-way bill; it stays attached to the voucher and prints
                with the invoice.
              </p>
            </div>
          </div>

          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Computed from posted vouchers · simulated compliance workflow · demo only
          </p>
        </div>
      ) : null}

      <Dialog
        open={Boolean(filingDialog)}
        onClose={() => setFilingDialog(null)}
        title={
          filingDialog
            ? `Mark ${filingDialog.kind.toUpperCase()} filed · ${filingDialog.label}`
            : 'Mark return filed'
        }
        description={
          filingDialog
            ? `Due date ${formatDate(filingDialog.due)} · liability ${formatINR(filingDialog.payable)}. The stamp is recorded in this workspace's audit trail.`
            : undefined
        }
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setFilingDialog(null)}>
              Cancel
            </Button>
            <Button onClick={confirmFiling}>Mark as filed</Button>
          </>
        }
      >
        <div className="space-y-3">
          <label className="block">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              ARN / acknowledgement number (optional)
            </span>
            <Input
              data-autofocus
              value={ackNumber}
              onChange={(event) => setAckNumber(event.target.value)}
              placeholder="AA071126036817K"
              className="mt-1 font-mono text-xs uppercase"
            />
          </label>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Leave the ARN empty to record a manual filing without a portal reference.
          </p>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(ewayDialog)}
        onClose={() => setEwayDialog(null)}
        title={ewayDialog ? `e-Way bill · ${ewayDialog.number}` : 'Generate e-way bill'}
        description={
          ewayDialog
            ? `Value ${formatINR(ewayDialog.total)} · ${ewayDialog.partyName}. Part-B vehicle details are required to generate the bill.`
            : undefined
        }
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEwayDialog(null)}>
              Cancel
            </Button>
            <Button onClick={confirmEway}>
              <Truck className="size-3.5" />
              Generate EWB
            </Button>
          </>
        }
      >
        <label className="block">
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Vehicle number
          </span>
          <Input
            data-autofocus
            value={vehicle}
            onChange={(event) => setVehicle(event.target.value.toUpperCase())}
            placeholder="TN09AB1234"
            className="mt-1 font-mono text-xs uppercase"
          />
        </label>
        <label className="mt-3 block">
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Distance in km
          </span>
          <Input
            type="number"
            min={0}
            value={distance}
            onChange={(event) => setDistance(event.target.value)}
            placeholder="450"
            className="mt-1 font-mono text-xs"
          />
        </label>
        <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
          Rule 138A gives one day of validity per 200 km or part of it, so{' '}
          {Number(distance) || 0} km runs{' '}
          <span className="font-mono text-foreground">
            {eWayValidityDays(Number(distance) || 0)} day
            {eWayValidityDays(Number(distance) || 0) === 1 ? '' : 's'}
          </span>
          {ewayDialog ? ` to ${formatDate(eWayValidityEnd(ewayDialog.date, Number(distance) || 0))}` : ''}.
          The number itself is deterministic and the portal is not called — live NIC integration
          is not included.
        </p>
      </Dialog>
    </div>
  );
}
