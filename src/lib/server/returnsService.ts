// GST returns service (blueprint ch26–ch28 in the prepare-and-export model):
// projects the voucher tables into the pure `ReturnVoucher` shape, runs the
// domain maths, and renders the portal-facing working exports (JSON + CSV).
// Nexora does not transmit to the GSTN — the CA uploads these figures on the
// portal, so the export must be self-describing and reconcile to the books.
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { items, ledgers, units, voucherLines, vouchers } from '@/db/schema';
import { GST_POSTING_TYPES } from '@/lib/domain/types';
import { stateName } from '@/lib/domain/states';
import { round2 } from '@/lib/domain/money';
import { taxHeads } from '@/lib/domain/gst';
import {
  documentSummary,
  dueDate,
  filingCalendar,
  fiscalYearStartYear,
  gstr9Summary,
  hsnSummary,
  liveForReturn,
  resolvePeriod,
} from '@/lib/domain/gstFiling';
import { gstr1Summary, gstr3bSummary } from '@/lib/domain/gstReturns';
import type { FilingRecord, ReturnVoucher, ReturnVoucherLine } from '@/lib/domain/gstFiling';
import { FORM_LABEL, type FilingView, type SnapshotTotals } from '@/lib/domain/returnSnapshot';
import type { Taxability, VoucherType } from '@/lib/domain/types';
import type { Gstr1Summary, Gstr3bSummary } from '@/lib/domain/gstReturns';
import type { DocumentSeriesRow, FilingMonth, Gstr9Summary, HsnSummary } from '@/lib/domain/gstFiling';

export interface ReturnsFirm {
  id: number;
  name: string;
  code: string;
  gstin: string | null;
  stateCode: string;
  isUtgst: boolean;
  booksBeginFrom?: string;
}

export interface InvoiceRow {
  type: VoucherType;
  number: string;
  date: string;
  partyName: string | null;
  partyGstin: string | null;
  placeOfSupplyCode: string;
  supplyType: string;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  total: number;
}

export interface ReturnsBundle {
  kind: 'nexora-returns';
  version: 1;
  generatedAt: string;
  firm: { name: string; code: string; gstin: string | null; stateCode: string; stateName: string; utgst: boolean };
  headLabels: { a: string; b: string };
  period: { id: string; label: string; from: string; to: string; months: string[]; quarterly: boolean };
  due: { gstr1: string; gstr3b: string };
  totals: { documents: number; cancelledDocuments: number; taxable: number; tax: number };
  /** The block a filing snapshot stores (§28.1) — Table 4 heads, 3B payable, counts. */
  figures: SnapshotTotals;
  gstr1: Gstr1Summary;
  gstr3b: Gstr3bSummary;
  hsn: HsnSummary;
  documents: DocumentSeriesRow[];
  invoices: InvoiceRow[];
  calendar: FilingMonth[];
  annual: Gstr9Summary;
  notes: string[];
}

/** Voucher + line rows flattened for the return maths. */
export async function loadReturnVouchers(clientFirmId: number): Promise<ReturnVoucher[]> {
  const rows = await db
    .select({
      voucherId: vouchers.id,
      type: vouchers.type,
      number: vouchers.number,
      date: vouchers.date,
      partyName: vouchers.partyName,
      partyGstin: ledgers.gstin,
      placeOfSupplyCode: vouchers.placeOfSupplyCode,
      supplyType: vouchers.supplyType,
      subtotal: vouchers.subtotal,
      cgst: vouchers.cgst,
      sgst: vouchers.sgst,
      igst: vouchers.igst,
      cess: vouchers.cess,
      total: vouchers.total,
      status: vouchers.status,
      lineId: voucherLines.id,
      description: voucherLines.description,
      itemName: items.name,
      ledgerName: voucherLines.ledgerName,
      hsn: items.hsn,
      uqc: units.uqc,
      unitName: units.name,
      quantity: voucherLines.quantity,
      lineTaxable: voucherLines.taxable,
      gstRate: voucherLines.gstRate,
      cessRate: voucherLines.cessRate,
      taxability: voucherLines.taxability,
    })
    .from(vouchers)
    .innerJoin(voucherLines, eq(voucherLines.voucherId, vouchers.id))
    .leftJoin(ledgers, eq(ledgers.id, vouchers.partyLedgerId))
    .leftJoin(items, eq(items.id, voucherLines.itemId))
    .leftJoin(units, eq(units.id, voucherLines.unitId))
    .where(and(eq(vouchers.clientFirmId, clientFirmId), inArray(vouchers.type, GST_POSTING_TYPES)))
    .orderBy(asc(vouchers.date), asc(vouchers.id), asc(voucherLines.seq));

  const byVoucher = new Map<number, ReturnVoucher>();
  for (const row of rows) {
    let voucher = byVoucher.get(row.voucherId);
    if (!voucher) {
      voucher = {
        id: row.voucherId,
        type: row.type as VoucherType,
        number: row.number,
        date: row.date,
        partyName: row.partyName,
        partyGstin: row.partyGstin ?? null,
        placeOfSupplyCode: row.placeOfSupplyCode ?? '',
        supplyType: row.supplyType ?? 'intra',
        subtotal: round2(row.subtotal),
        cgst: round2(row.cgst),
        sgst: round2(row.sgst),
        igst: round2(row.igst),
        cess: round2(row.cess),
        total: round2(row.total),
        // R1 vouchers have no RCM/LUT flag yet — the seam stays open for ch29/ch30.
        rcm: false,
        lut: false,
        // Cancel-with-reason (§17.4): kept in the load so Table 10 can report the
        // cancelled count, excluded from every money table by buildReturnsBundle.
        cancelled: row.status === 'cancelled',
        lines: [],
      };
      byVoucher.set(row.voucherId, voucher);
    }
    const line: ReturnVoucherLine = {
      description: row.description || row.itemName || row.ledgerName,
      hsn: row.hsn ?? '',
      unit: row.uqc || row.unitName || 'NOS',
      quantity: row.quantity ?? 0,
      taxable: round2(row.lineTaxable),
      gstRate: Number(row.gstRate) || 0,
      cessRate: Number(row.cessRate) || 0,
      taxability: row.taxability as Taxability,
    };
    voucher.lines.push(line);
  }
  return Array.from(byVoucher.values());
}

/** The figures a snapshot remembers for one period: Table 4 heads, the 3B payable
 *  after Rule 88A set-off, and the document counts. `buildReturnsBundle` uses the same
 *  maths, so the register can never disagree with the screen or the export. */
export function periodTotals(
  firm: ReturnsFirm,
  vouchersForFirm: ReturnVoucher[],
  periodId: string,
): SnapshotTotals {
  const period = resolvePeriod(periodId);
  const live = liveForReturn(vouchersForFirm);
  const gstr1 = gstr1Summary(live, period.from, period.to, firm.isUtgst);
  const gstr3b = gstr3bSummary(live, period.from, period.to, firm.isUtgst);
  const inRange = (voucher: ReturnVoucher) => voucher.date >= period.from && voucher.date <= period.to;
  return {
    documents: live.filter((voucher) => inRange(voucher) && (voucher.type === 'sales' || voucher.type === 'credit_note')).length,
    cancelledDocuments: vouchersForFirm.filter((voucher) => voucher.cancelled === true && inRange(voucher)).length,
    taxable: gstr1.taxable,
    cgst: gstr1.cgst,
    sgst: gstr1.sgst,
    igst: gstr1.igst,
    cess: gstr1.cess,
    payable: gstr3b.payable,
  };
}

/** One period's whole return: the tables, the calendar, the annual working, and the
 *  evidence block the caller pairs with the filing register (§28.1). */
export function buildReturnsBundle(
  firm: ReturnsFirm,
  vouchersForFirm: ReturnVoucher[],
  periodId: string,
  filings: FilingRecord[] = [],
  today: string = new Date().toISOString().slice(0, 10),
): ReturnsBundle {
  const period = resolvePeriod(periodId);
  // Cancelled documents (§17.4) leave every money table but stay in the series,
  // so the maths runs on the live list and Table 10 on the full one.
  const live = liveForReturn(vouchersForFirm);
  const gstr1 = gstr1Summary(live, period.from, period.to, firm.isUtgst);
  const gstr3b = gstr3bSummary(live, period.from, period.to, firm.isUtgst);
  const hsn = hsnSummary(live, period.from, period.to, firm.isUtgst);
  const documents = documentSummary(vouchersForFirm, period.from, period.to);
  const fyStartYear = fiscalYearStartYear(period.from);
  const calendar = filingCalendar(live, filings, fyStartYear, today);
  const annual = gstr9Summary(live, filings, fyStartYear);
  const heads = taxHeads(true, firm.isUtgst);
  const invoices: InvoiceRow[] = live
    .filter((voucher) => voucher.date >= period.from && voucher.date <= period.to)
    .map((voucher) => ({
      type: voucher.type,
      number: voucher.number,
      date: voucher.date,
      partyName: voucher.partyName,
      partyGstin: voucher.partyGstin,
      placeOfSupplyCode: voucher.placeOfSupplyCode,
      supplyType: voucher.supplyType,
      taxable: voucher.subtotal,
      cgst: voucher.cgst,
      sgst: voucher.sgst,
      igst: voucher.igst,
      cess: voucher.cess,
      total: voucher.total,
    }))
    .sort((left, right) => left.date.localeCompare(right.date) || left.number.localeCompare(right.number));

  const outwardDocuments = invoices.filter(
    (row) => row.type === 'sales' || row.type === 'credit_note',
  );

  return {
    kind: 'nexora-returns',
    version: 1,
    generatedAt: new Date().toISOString(),
    firm: {
      name: firm.name,
      code: firm.code,
      gstin: firm.gstin,
      stateCode: firm.stateCode,
      stateName: stateName(firm.stateCode),
      utgst: firm.isUtgst,
    },
    headLabels: { a: heads.headA, b: heads.headB ?? heads.headA },
    period: { id: periodId, ...period },
    due: { gstr1: dueDate(periodId, period.quarterly ? 13 : 11), gstr3b: dueDate(periodId, period.quarterly ? 22 : 20) },
    totals: {
      documents: outwardDocuments.length,
      cancelledDocuments: vouchersForFirm.filter(
        (voucher) =>
          voucher.cancelled === true && voucher.date >= period.from && voucher.date <= period.to,
      ).length,
      taxable: round2(invoices.reduce((sum, row) => sum + row.taxable, 0)),
      tax: gstr3b.outward.total,
    },
    figures: periodTotals(firm, vouchersForFirm, periodId),
    gstr1,
    gstr3b,
    hsn,
    documents,
    invoices,
    calendar,
    annual,
    notes: [
      'Working figures prepared from posted vouchers — the return is filed manually on the GST portal.',
      'Set-off follows the Rule 88A order (IGST credit first, then CGST, then SGST/UTGST; cess liability only from cess credit). GSTR-2B eligibility and the Rule 42/43 reversals are not applied.',
      'RCM and LUT are not captured on R1 vouchers, so those tables show zero until the flags land.',
      'Debit notes are treated as inward supplies (Table 6D) because a note is not yet linked to its original invoice.',
      'Cancelled vouchers are dropped from every money table and shown as the cancelled count in the document series, so Table 10 still explains the numbering.',
      'The ARN register travels with the export when rows exist: a filed period carries its acknowledgement number, the filing date, and the sha256 of the snapshot the figures came from (§28.2/F-24).',
    ],
  };
}

// ---------------------------------------------------------------------------
// CSV rendering
// ---------------------------------------------------------------------------

function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(cells: (string | number | null | undefined)[]): string {
  return cells.map(csvCell).join(',');
}

function table(title: string, header: string[], rows: (string | number | null | undefined)[][]): string {
  return [csvRow([title]), csvRow(header), ...rows.map(csvRow), ''].join('\n');
}

const money = (value: number) => value.toFixed(2);

/** One CSV per export kind. Column order mirrors the portal tables so the figures
 *  can be transcribed without re-sorting. `evidence` adds the ARN register (§28.3) so
 *  the working file shows what was already filed and against which snapshot. */
export function returnsCsv(bundle: ReturnsBundle, kind: 'gstr1' | 'gstr3b' | 'hsn' | 'b2b' | 'all', evidence?: FilingView): string {
  const stamp = `${bundle.firm.name} (${bundle.firm.gstin ?? 'no GSTIN'}) · ${bundle.period.label} · ${bundle.period.from} to ${bundle.period.to}`;
  const blocks: string[] = [csvRow(['Nexora Books — GST return working export']), csvRow([stamp]), ''];

  if (kind === 'gstr1' || kind === 'all') {
    blocks.push(
      table('GSTR-1 — Table 4/5/6/9B summary', ['Section', 'Portal table', 'Documents', 'Taxable', 'CGST', 'SGST/UT', 'IGST', 'Cess', 'Total tax'],
        bundle.gstr1.sections.map((row) => [row.label, row.table, row.documents, money(row.taxable), money(row.cgst), money(row.sgst), money(row.igst), money(row.cess), money(row.total)])),
      table('GSTR-1 — rate-wise outward supplies', ['Rate %', 'Taxable', 'CGST', 'SGST/UT', 'IGST', 'Cess', 'Total tax', 'Lines'],
        bundle.gstr1.rates.map((row) => [row.rate, money(row.taxable), money(row.cgst), money(row.sgst), money(row.igst), money(row.cess), money(row.tax), row.lines])),
      table('GSTR-1 — zero-rated and non-taxable', ['Bucket', 'Documents', 'Taxable'],
        [
          ['Zero-rated with LUT', bundle.gstr1.zeroRated.withLut.documents, money(bundle.gstr1.zeroRated.withLut.taxable)],
          ['Zero-rated without LUT (IGST paid)', bundle.gstr1.zeroRated.withoutLut.documents, money(bundle.gstr1.zeroRated.withoutLut.taxable)],
          ['Nil-rated / exempt / non-GST', bundle.gstr1.nonTaxable.documents, money(bundle.gstr1.nonTaxable.taxable)],
        ]),
      table('GSTR-1 — document series (Table 10/11)', ['Type', 'From', 'To', 'Issued (net of cancelled)', 'Cancelled', 'Net value'],
        bundle.documents.map((row) => [row.label, row.fromNumber, row.toNumber, row.count, row.cancelledCount, money(row.netValue)])),
    );
  }

  if (kind === 'gstr3b' || kind === 'all') {
    const { gstr3b } = bundle;
    blocks.push(
      table('GSTR-3B — summary', ['Table', 'Description', 'Taxable', 'CGST', 'SGST/UT', 'IGST', 'Cess', 'Total'],
        [
          ['3.1(a)', 'Outward taxable (other than zero rated, nil rated, exempt)', money(gstr3b.outwardTaxable), money(gstr3b.outward.cgst), money(gstr3b.outward.sgst), money(gstr3b.outward.igst), money(gstr3b.outward.cess), money(gstr3b.outward.total)],
          ['3.1(b)/6A', 'Zero-rated / deemed zero-rated supplies', money(gstr3b.zeroRatedTaxable), '0.00', '0.00', '0.00', '0.00', '0.00'],
          ['4 / 5', 'Inward supplies — taxable value (purchases less debit notes)', money(gstr3b.inwardTaxable), '', '', '', '', ''],
          ['3.1(d)', 'Nil rated / exempt / non-GST outward', money(gstr3b.exemptNil), '', '', '', '', ''],
          ['6', 'Liability on inward supplies attracting RCM (paid by challan)', '', money(gstr3b.rcm.cgst), money(gstr3b.rcm.sgst), money(gstr3b.rcm.igst), money(gstr3b.rcm.cess), money(gstr3b.payableRcm)],
          ['6.1', 'Net ITC available — claim here (R1 has no RCM flag, so purchase credit is ordinary input tax, not Table 4 RCM)', '', money(gstr3b.itc.cgst), money(gstr3b.itc.sgst), money(gstr3b.itc.igst), money(gstr3b.itc.cess), money(gstr3b.itc.total)],
          ['—', 'Interest / late fee (challan based)', '', '', '', '', '', '0.00'],
        ]),
      table('GSTR-3B — demand and payment', ['Line', 'Amount'],
        [
          ['Net tax payable for the period', money(gstr3b.payable)],
          ['RCM liability (Table 6, paid by challan)', money(gstr3b.payableRcm)],
          ['Credit carried forward', money(gstr3b.carriedForward)],
          ['of which CGST', money(gstr3b.creditsLeft.cgst)],
          [`of which ${bundle.headLabels.b}`, money(gstr3b.creditsLeft.sgst)],
          ['of which IGST (cash use restricted to IGST, then CGST/SGST)', money(gstr3b.creditsLeft.igst)],
          ['of which compensation cess', money(gstr3b.creditsLeft.cess)],
          ...gstr3b.setOffSteps.map((step, index) => [`Set-off step ${index + 1} (Rule 88A)`, step]),
          ...(gstr3b.cashDue ? [['Cash payment note', gstr3b.cashDue]] : []),
        ]),
    );
  }

  if (kind === 'hsn' || kind === 'all') {
    blocks.push(
      table('HSN / SAC summary (outward)', ['HSN/SAC', 'Description', 'UQC', 'Quantity', 'Rate %', 'Taxable', 'CGST', 'SGST/UT', 'IGST', 'Cess', 'Total tax'],
        bundle.hsn.rows.map((row) => [row.hsn, row.description, row.uqc, row.quantity, row.rate, money(row.taxable), money(row.cgst), money(row.sgst), money(row.igst), money(row.cess), money(row.total)])),
      table('Totals', ['Taxable', 'CGST', 'SGST/UT', 'IGST', 'Cess', 'Total'],
        [[money(bundle.hsn.taxable), money(bundle.hsn.cgst), money(bundle.hsn.sgst), money(bundle.hsn.igst), money(bundle.hsn.cess), money(bundle.hsn.total)]]),
    );
  }

  if (kind === 'b2b' || kind === 'all') {
    blocks.push(
      table('Invoice-wise workings', ['Type', 'Number', 'Date', 'Party', 'GSTIN', 'Place of supply', 'Supply', 'Taxable', 'CGST', 'SGST/UT', 'IGST', 'Cess', 'Total'],
        bundle.invoices.map((row) => [row.type, row.number, row.date, row.partyName, row.partyGstin, row.placeOfSupplyCode, row.supplyType, money(row.taxable), money(row.cgst), money(row.sgst), money(row.igst), money(row.cess), money(row.total)])),
    );
  }

  if (kind === 'all') {
    blocks.push(
      table('Filing calendar', ['Period', 'GSTR-1 due', 'GSTR-1 status', '3B due', '3B status', 'Taxable', 'CGST', 'SGST/UT', 'IGST', 'Cess', 'Total tax'],
        bundle.calendar.map((month) => [
          month.label, month.gstr1Due, month.gstr1, month.gstr3bDue, month.gstr3b,
          money(month.liability.taxable), money(month.liability.cgst), money(month.liability.sgst),
          money(month.liability.igst), money(month.liability.cess), money(month.liability.total),
        ])),
    );
  }

  if (evidence && (kind === 'all' || kind === 'gstr1' || kind === 'gstr3b')) {
    blocks.push(
      table('Filing evidence — retained snapshots (§28.1)', ['#', 'Exported at', 'Book hash (sha256)', 'Documents', 'Taxable', 'Payable', 'Books now'],
        evidence.snapshots.map((snap) => [
          snap.sequence, snap.createdAt, snap.bookHash, snap.stored.documents,
          money(snap.stored.taxable), money(snap.stored.payable),
          snap.delta.length ? `moved by ₹${money(snap.variance)} — re-export before filing` : 'unchanged',
        ])),
      table('Filing evidence — ARN register (F-24)', ['Return', 'ARN', 'Filed on', 'Nil return', 'Liability filed', 'Status', 'Against snapshot', 'Remarks'],
        evidence.filings.map((row) => [
          FORM_LABEL[row.form] ?? row.form, row.arn, row.filedOn, row.isNil ? 'yes' : 'no',
          money(row.liability), row.status, row.snapshotId ?? '', row.reopenReason ?? row.remarks ?? '',
        ])),
    );
    if (evidence.filings.length === 0) {
      blocks.push(csvRow(['No ARN recorded for this period — it stays open on the compliance calendar until one is (§28.2).']));
    }
  }

  blocks.push(csvRow([bundle.notes.join(' | ')]));
  return blocks.join('\n');
}
