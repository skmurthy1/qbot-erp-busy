import type { ErpDataset, Gstr2bEntry, Voucher } from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { activeVouchers } from './dataset';
import { daysBetween } from './date';
import { isSelfAssessed, sectionLabel } from './gstr2bImport';
import { normaliseDocNumber } from './gstReconcile';
import { eInvoiceEligible, eInvoiceState } from './complianceDocs';
import { round2 } from './money';

function inRange(voucher: Voucher, from: ISODate, to: ISODate): boolean {
  return voucher.date >= from && voucher.date <= to;
}

export interface Gstr1RateRow {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  invoices: number;
}

export interface Gstr1Section {
  key: 'b2b' | 'b2c' | 'credit_note';
  label: string;
  invoices: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
}

export interface Gstr1Summary {
  from: ISODate;
  to: ISODate;
  sections: Gstr1Section[];
  rates: Gstr1RateRow[];
  zeroRated: {
    withLut: { documents: number; taxable: number };
    withoutLut: { documents: number; taxable: number; igst: number };
  };
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalTax: number;
  documentCount: number;
  invoiceCount: number;
  creditNoteCount: number;
}

export function gstr1Summary(dataset: ErpDataset, from: ISODate, to: ISODate): Gstr1Summary {
  const sections: Record<Gstr1Section['key'], Gstr1Section> = {
    b2b: {
      key: 'b2b',
      label: 'B2B registered invoices',
      invoices: 0,
      taxable: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
    },
    b2c: {
      key: 'b2c',
      label: 'B2C unregistered invoices',
      invoices: 0,
      taxable: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
    },
    credit_note: {
      key: 'credit_note',
      label: 'Credit notes (sales returns)',
      invoices: 0,
      taxable: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
    },
  };
  const rates = new Map<number, Gstr1RateRow>();
  const zeroRated = {
    withLut: { documents: 0, taxable: 0 },
    withoutLut: { documents: 0, taxable: 0, igst: 0 },
  };
  let totalTaxable = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;
  let invoiceCount = 0;
  let creditNoteCount = 0;

  for (const voucher of activeVouchers(dataset)) {
    if (voucher.type !== 'sales' && voucher.type !== 'credit_note') continue;
    if (!inRange(voucher, from, to)) continue;
    const isReturn = voucher.type === 'credit_note';
    const key: Gstr1Section['key'] = isReturn
      ? 'credit_note'
      : voucher.partyGstin
        ? 'b2b'
        : 'b2c';
    const section = sections[key];
    const sign = isReturn ? -1 : 1;
    section.invoices += 1;
    section.taxable = round2(section.taxable + sign * voucher.subtotal);
    section.cgst = round2(section.cgst + sign * voucher.cgst);
    section.sgst = round2(section.sgst + sign * voucher.sgst);
    section.igst = round2(section.igst + sign * voucher.igst);

    totalTaxable = round2(totalTaxable + sign * voucher.subtotal);
    totalCgst = round2(totalCgst + sign * voucher.cgst);
    totalSgst = round2(totalSgst + sign * voucher.sgst);
    totalIgst = round2(totalIgst + sign * voucher.igst);
    if (isReturn) creditNoteCount += 1;
    else invoiceCount += 1;

    if (voucher.supplyType === 'export' || voucher.supplyType === 'sez') {
      if (voucher.lut) {
        zeroRated.withLut.documents += 1;
        zeroRated.withLut.taxable = round2(zeroRated.withLut.taxable + voucher.subtotal);
      } else {
        zeroRated.withoutLut.documents += 1;
        zeroRated.withoutLut.taxable = round2(
          zeroRated.withoutLut.taxable + voucher.subtotal,
        );
        zeroRated.withoutLut.igst = round2(zeroRated.withoutLut.igst + voucher.igst);
      }
    }

    for (const line of voucher.lines) {
      const rate = Number(line.gstRate) || 0;
      const row = rates.get(rate) ?? {
        rate,
        taxable: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        invoices: 0,
      };
      const tax = (line.taxable * rate) / 100;
      row.invoices += 1;
      row.taxable = round2(row.taxable + sign * line.taxable);
      if (voucher.igst > 0 || (voucher.cgst === 0 && voucher.sgst === 0)) {
        row.igst = round2(row.igst + sign * tax);
      } else {
        row.cgst = round2(row.cgst + sign * (tax / 2));
        row.sgst = round2(row.sgst + sign * (tax / 2));
      }
      rates.set(rate, row);
    }
  }

  return {
    from,
    to,
    sections: [sections.b2b, sections.b2c, sections.credit_note],
    rates: Array.from(rates.values()).sort((left, right) => left.rate - right.rate),
    zeroRated,
    taxable: totalTaxable,
    cgst: totalCgst,
    sgst: totalSgst,
    igst: totalIgst,
    totalTax: round2(totalCgst + totalSgst + totalIgst),
    documentCount: invoiceCount + creditNoteCount,
    invoiceCount,
    creditNoteCount,
  };
}

export interface GstHead {
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}

export interface Gstr3bSummary {
  from: ISODate;
  to: ISODate;
  outwardTaxable: number;
  outward: GstHead;
  zeroRatedTaxable: number;
  inwardTaxable: number;
  itc: GstHead;
  net: GstHead;
  payable: number;
  rcm: GstHead;
  payableRcm: number;
  carriedForward: number;
  exemptNil: number;
}

export function gstr3bSummary(
  dataset: ErpDataset,
  from: ISODate,
  to: ISODate,
): Gstr3bSummary {
  let outwardTaxable = 0;
  const outward = { cgst: 0, sgst: 0, igst: 0 };
  let zeroRatedTaxable = 0;
  let inwardTaxable = 0;
  const itc = { cgst: 0, sgst: 0, igst: 0 };
  const rcm = { cgst: 0, sgst: 0, igst: 0 };

  for (const voucher of activeVouchers(dataset)) {
    if (!inRange(voucher, from, to)) continue;
    if (voucher.type === 'sales') {
      if (voucher.supplyType === 'export' || voucher.supplyType === 'sez') {
        zeroRatedTaxable += voucher.subtotal;
        if (voucher.lut) continue;
      }
      outwardTaxable += voucher.subtotal;
      outward.cgst += voucher.cgst;
      outward.sgst += voucher.sgst;
      outward.igst += voucher.igst;
    } else if (voucher.type === 'credit_note') {
      outwardTaxable -= voucher.subtotal;
      outward.cgst -= voucher.cgst;
      outward.sgst -= voucher.sgst;
      outward.igst -= voucher.igst;
    } else if (voucher.type === 'purchase') {
      if (voucher.rcm) {
        rcm.cgst += voucher.cgst;
        rcm.sgst += voucher.sgst;
        rcm.igst += voucher.igst;
      }
      inwardTaxable += voucher.subtotal;
      itc.cgst += voucher.cgst;
      itc.sgst += voucher.sgst;
      itc.igst += voucher.igst;
    } else if (voucher.type === 'debit_note') {
      inwardTaxable -= voucher.subtotal;
      itc.cgst -= voucher.cgst;
      itc.sgst -= voucher.sgst;
      itc.igst -= voucher.igst;
    }
  }

  const netCgst = round2(Math.max(0, outward.cgst - itc.cgst));
  const netSgst = round2(Math.max(0, outward.sgst - itc.sgst));
  const netIgst = round2(Math.max(0, outward.igst - itc.igst));
  const payable = round2(netCgst + netSgst + netIgst);
  const carriedForward = round2(
    Math.max(0, itc.cgst - outward.cgst) +
      Math.max(0, itc.sgst - outward.sgst) +
      Math.max(0, itc.igst - outward.igst),
  );

  return {
    from,
    to,
    outwardTaxable: round2(outwardTaxable),
    outward: {
      cgst: round2(outward.cgst),
      sgst: round2(outward.sgst),
      igst: round2(outward.igst),
      total: round2(outward.cgst + outward.sgst + outward.igst),
    },
    zeroRatedTaxable: round2(zeroRatedTaxable),
    inwardTaxable: round2(inwardTaxable),
    itc: {
      cgst: round2(itc.cgst),
      sgst: round2(itc.sgst),
      igst: round2(itc.igst),
      total: round2(itc.cgst + itc.sgst + itc.igst),
    },
    net: { cgst: netCgst, sgst: netSgst, igst: netIgst, total: payable },
    payable,
    rcm: {
      cgst: round2(rcm.cgst),
      sgst: round2(rcm.sgst),
      igst: round2(rcm.igst),
      total: round2(rcm.cgst + rcm.sgst + rcm.igst),
    },
    payableRcm: round2(rcm.cgst + rcm.sgst + rcm.igst),
    carriedForward,
    exemptNil: 0,
  };
}

export type Gstr2bStatus = 'matched' | 'missing_in_books' | 'self_assessed' | 'denied';

export interface Gstr2bRow extends Gstr2bEntry {
  status: Gstr2bStatus;
  matchedVoucherNumber?: string;
  tax: number;
  /**
   * A bill of entry, an ECO document or an RCM supply has no supplier invoice to find in
   * the books — the recipient assesses the tax — so it is never reported as
   * "missing in books", which would tell the operator to book a purchase that does not exist.
   */
  selfAssessed: boolean;
}

export interface Gstr2bMatch {
  rows: Gstr2bRow[];
  matchedCount: number;
  missingCount: number;
  selfAssessedCount: number;
  deniedCount: number;
  itcAvailable: number;
  itcAtRisk: number;
  itcFromImports: number;
  itcDenied: number;
  taxableTotal: number;
  booksOnly: Voucher[];
  sections: Array<{ key: string; label: string; count: number; taxable: number; tax: number }>;
  /** True once a real statement has been imported, as opposed to the demo extract. */
  imported: boolean;
  sourceFile: string;
}

/**
 * P-125 — the 2B table read against the books.
 *
 * Three things changed when the importer arrived. Cess is now part of a row's tax,
 * because an imported statement carries it and a match that ignores it under-states the
 * credit. Rows the statement flags as self-assessed match on the document number instead
 * of a supplier GSTIN. And a row the statement itself denies credit for is reported as
 * denied rather than counted as money waiting to be claimed — the portal has already said
 * no, and the screen should not imply otherwise.
 *
 * A row with no `section` is treated as ordinary B2B, so a workspace seeded before the
 * importer exists still reads exactly as it used to.
 */
export function gstr2bMatching(
  dataset: ErpDataset,
  from: ISODate,
  to: ISODate,
): Gstr2bMatch {
  const purchases = activeVouchers(dataset).filter(
    (voucher) =>
      (voucher.type === 'purchase' || voucher.type === 'debit_note') &&
      voucher.date >= from &&
      voucher.date <= to,
  );
  const used = new Set<string>();
  const rows: Gstr2bRow[] = dataset.gstr2b
    .filter((entry) => entry.date >= from && entry.date <= to)
    .map((entry) => {
      const tax = round2(entry.cgst + entry.sgst + entry.igst + (entry.cess ?? 0));
      const selfAssessed =
        Boolean(entry.reverseCharge) ||
        isSelfAssessed(entry.section ?? '') ||
        entry.docType === 'bill_of_entry' ||
        entry.docType === 'eco_document';
      const match = purchases.find((voucher) => {
        if (used.has(voucher.id)) return false;
        if (selfAssessed) {
          return normaliseDocNumber(voucher.number) === normaliseDocNumber(entry.invoiceNumber);
        }
        const gstinMatch =
          voucher.partyGstin &&
          voucher.partyGstin.toUpperCase() === entry.supplierGstin.toUpperCase();
        const valueMatch = Math.abs(voucher.subtotal - entry.taxable) <= 5;
        const docMatch =
          normaliseDocNumber(voucher.number) === normaliseDocNumber(entry.invoiceNumber) &&
          Math.abs(daysBetween(voucher.date, entry.date)) <= 3;
        return Boolean(gstinMatch) && (valueMatch || docMatch);
      });
      if (match) used.add(match.id);
      const status: Gstr2bStatus =
        entry.itcAvailable === false
          ? 'denied'
          : match
            ? 'matched'
            : selfAssessed
              ? 'self_assessed'
              : 'missing_in_books';
      return {
        ...entry,
        tax,
        selfAssessed,
        status,
        matchedVoucherNumber: match?.number,
      } as Gstr2bRow;
    });

  const matched = rows.filter((row) => row.status === 'matched');
  const missing = rows.filter((row) => row.status === 'missing_in_books');
  const selfAssessedRows = rows.filter((row) => row.status === 'self_assessed');
  const denied = rows.filter((row) => row.status === 'denied');
  const booksOnly = purchases.filter((voucher) => !used.has(voucher.id));

  const sectionTotals = new Map<string, { key: string; label: string; count: number; taxable: number; tax: number }>();
  rows.forEach((row) => {
    const key = row.section ?? 'B2B';
    const bucket = sectionTotals.get(key) ?? {
      key,
      label: sectionLabel(key),
      count: 0,
      taxable: 0,
      tax: 0,
    };
    bucket.count += 1;
    bucket.taxable = round2(bucket.taxable + row.taxable);
    bucket.tax = round2(bucket.tax + row.tax);
    sectionTotals.set(key, bucket);
  });

  return {
    rows,
    matchedCount: matched.length,
    missingCount: missing.length,
    selfAssessedCount: selfAssessedRows.length,
    deniedCount: denied.length,
    itcAvailable: round2(matched.reduce((sum, row) => sum + row.tax, 0)),
    itcAtRisk: round2(missing.reduce((sum, row) => sum + row.tax, 0)),
    itcFromImports: round2(selfAssessedRows.reduce((sum, row) => sum + row.tax, 0)),
    itcDenied: round2(denied.reduce((sum, row) => sum + row.tax, 0)),
    taxableTotal: round2(rows.reduce((sum, row) => sum + row.taxable, 0)),
    booksOnly,
    sections: Array.from(sectionTotals.values()).sort((a, b) => b.tax - a.tax || a.key.localeCompare(b.key)),
    imported: rows.some((row) => Boolean(row.importedFrom)),
    sourceFile: rows.find((row) => row.importedFrom)?.importedFrom ?? '',
  };
}

export interface EInvoiceRow {
  voucher: Voucher;
  /**
   * Empty until an acknowledgement has actually been captured on the voucher.
   * The queue used to print a preview IRN for every eligible invoice, which read
   * as though the filing had happened.
   */
  irn: string;
  ackNumber: string;
  status: 'eligible' | 'generated' | 'cancelled';
}

export function eInvoiceQueue(
  dataset: ErpDataset,
  from: ISODate,
  to: ISODate,
): EInvoiceRow[] {
  return activeVouchers(dataset)
    .filter((voucher) => voucher.date >= from && voucher.date <= to && eInvoiceEligible(voucher))
    .sort((left, right) => right.date.localeCompare(left.date))
    .map((voucher) => {
      const state = eInvoiceState(voucher);
      return {
        voucher,
        irn: voucher.einvoice?.irn ?? voucher.irn ?? '',
        ackNumber: voucher.einvoice?.ackNumber ?? '',
        status: state === 'none' ? 'eligible' : state === 'issued' ? 'generated' : 'cancelled',
      };
    });
}
