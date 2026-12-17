import type { ISODate } from '@/types/admin';
import type { UnitOfMeasure, Voucher, VoucherLine } from '@/types/erp';
import { round2 } from './money';
import { uqcFor } from './units';

/**
 * GSTR-1 in the shape the GST portal's offline utility uploads.
 *
 * The portal validates the file against a published, versioned schema, not a spreadsheet:
 * unknown keys reject the whole file, dates are DD-MM-YYYY, and Table 12 has carried separate
 * `hsn_b2b` and `hsn_b2c` lists since the May 2025 schema. So this builder emits only keys the
 * schema names — no internal ids, no narration, no demo annotations — and drops a section when
 * it has no rows rather than sending an empty array (except `hsn` and `doc_issue`, which the
 * schema requires to be present).
 *
 * `version` and `hash` are optional free-text fields the offline tool fills with its own
 * values; they are omitted rather than invented. `gt`/`cur_gt` belong to FY 2017-18 only.
 *
 * The IFF upload window QRMP filers use for months 1 and 2 of a quarter is stricter still: it
 * accepts only the B2B and CDNR tables and refuses the whole file over any other section, so
 * `iff` emits nothing else and says what the quarterly return has to pick up.
 */

export interface Gstr1PortalFile {
  gstin: string;
  fp: string;
  b2b?: unknown[];
  b2cl?: unknown[];
  b2cs?: unknown[];
  cdnr?: unknown[];
  cdnur?: unknown[];
  exp?: unknown[];
  nil?: { inv: unknown[] };
  hsn?: { hsn_b2b: unknown[]; hsn_b2c: unknown[] };
  doc_issue?: { doc_det: unknown[] };
}

export interface Gstr1JsonSummary {
  b2bInvoices: number;
  b2clInvoices: number;
  b2csRows: number;
  cdnrNotes: number;
  cdnurNotes: number;
  exportInvoices: number;
  hsnRows: number;
  documentSeries: number;
}

export interface Gstr1JsonResult {
  file: Gstr1PortalFile;
  fileName: string;
  summary: Gstr1JsonSummary;
  warnings: string[];
}

export interface Gstr1JsonInput {
  gstin: string;
  stateCode: string;
  /** Return period as YYYY-MM. */
  month: string;
  from: ISODate;
  to: ISODate;
  vouchers: Voucher[];
  units?: UnitOfMeasure[];
  /**
   * The IFF window QRMP filers upload for months 1 and 2 of a quarter. The portal accepts only
   * the B2B, CDNR, B2BA and CDNRA tables there and refuses the whole file over any other table,
   * so HSN, the document series, B2C, exports and nil supplies are left for the quarterly return.
   */
  iff?: boolean;
}

/** Rates the portal accepts; anything else is refused at upload. */
const ACCEPTED_RATES = new Set([0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40]);

const GSTIN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const INVOICE_NUMBER_PATTERN = /^[A-Za-z0-9/-]{1,16}$/;

interface LineAmount {
  line: VoucherLine;
  rt: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
}

interface HsnAccum {
  hsn_sc: string;
  desc: string;
  uqc: string;
  rt: number;
  qty: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
}

interface B2csAccum {
  sply_ty: 'INTER' | 'INTRA';
  pos: string;
  typ: 'OE';
  rt: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
}

function dayMonthYear(iso: ISODate): string {
  const [year, month, day] = iso.split('-');
  return `${day}-${month}-${year}`;
}

function financialPeriod(month: string): string {
  const [year, monthIndex] = month.split('-');
  return `${monthIndex}${year}`;
}

function isOutside(voucher: Voucher): boolean {
  return (
    Boolean(voucher.deleted) ||
    Boolean(voucher.optional) ||
    (voucher.status !== undefined && voucher.status !== 'posted')
  );
}

/**
 * Voucher-level tax heads spread over the lines by taxable weight, with the rounding residual
 * landed on the last line. The portal checks the item sums against the invoice, so letting each
 * line compute its own `rate × taxable` leaves a paisa drift that a whole file can trip over.
 */
function distribute(total: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((carry, weight) => carry + Math.abs(weight), 0);
  if (sum === 0) {
    const only = weights.map(() => 0);
    only[only.length - 1] = round2(total);
    return only;
  }
  const shares = weights.map((weight) => round2((total * Math.abs(weight)) / sum));
  const residual = round2(total - shares.reduce((carry, share) => carry + share, 0));
  shares[shares.length - 1] = round2(shares[shares.length - 1] + residual);
  return shares;
}

function lineAmounts(voucher: Voucher): LineAmount[] {
  const lines = voucher.lines.filter(
    (line) => round2(line.taxable) !== 0 || Math.abs(Number(line.gstRate) || 0) > 0,
  );
  const weights = lines.map((line) => round2(line.taxable));
  const iamt = distribute(round2(voucher.igst), weights);
  const camt = distribute(round2(voucher.cgst), weights);
  const samt = distribute(round2(voucher.sgst), weights);
  return lines.map((line, index) => ({
    line,
    rt: Number(line.gstRate) || 0,
    txval: round2(line.taxable),
    iamt: iamt[index],
    camt: camt[index],
    samt: samt[index],
  }));
}

export function buildGstr1Json(input: Gstr1JsonInput): Gstr1JsonResult {
  const warnings: string[] = [];
  const companyState = /^\d{2}$/.test(input.stateCode)
    ? input.stateCode
    : (input.gstin || '').slice(0, 2);

  if (!GSTIN_PATTERN.test(input.gstin || '')) {
    warnings.push(`The company GSTIN "${input.gstin}" is not a valid 15-character GSTIN; the portal will refuse the file until it is corrected.`);
  }

  const b2b = new Map<string, { ctin: string; inv: unknown[] }>();
  const b2cl = new Map<string, { pos: string; inv: unknown[] }>();
  const b2cs = new Map<string, B2csAccum>();
  const cdnr = new Map<string, { ctin: string; nt: unknown[] }>();
  const cdnur: unknown[] = [];
  const expWpay: unknown[] = [];
  const expWopay: unknown[] = [];
  const nil = new Map<string, { sply_ty: string; expt_amt: number; nil_amt: number; ngsup_amt: number }>();
  const hsnB2B = new Map<string, HsnAccum>();
  const hsnB2C = new Map<string, HsnAccum>();
  const salesDocuments: Voucher[] = [];
  const creditDocuments: Voucher[] = [];
  let unmappedLines = 0;
  let b2bInvoices = 0;
  let b2clInvoices = 0;
  let cdnrNotes = 0;

  const vouchers = input.vouchers
    .filter(
      (voucher) =>
        !isOutside(voucher) &&
        (voucher.type === 'sales' || voucher.type === 'credit_note') &&
        voucher.date >= input.from &&
        voucher.date <= input.to,
    )
    .sort((left, right) => left.date.localeCompare(right.date) || left.number.localeCompare(right.number));

  const addHsn = (bucket: 'b2b' | 'b2c', amount: LineAmount, sign: number, unit: string | undefined) => {
    const raw = (amount.line.hsn || '').trim();
    if (!raw || raw.toLowerCase() === 'unmapped') {
      unmappedLines += 1;
      return;
    }
    const map = bucket === 'b2b' ? hsnB2B : hsnB2C;
    const key = `${raw}|${amount.rt}`;
    const row = map.get(key) ?? {
      hsn_sc: raw,
      desc: (amount.line.ledgerName || '').slice(0, 30),
      uqc: uqcFor(unit || 'Nos', input.units),
      rt: amount.rt,
      qty: 0,
      txval: 0,
      iamt: 0,
      camt: 0,
      samt: 0,
    };
    row.qty = round2(row.qty + sign * (Number(amount.line.quantity) || 0));
    row.txval = round2(row.txval + sign * amount.txval);
    row.iamt = round2(row.iamt + sign * amount.iamt);
    row.camt = round2(row.camt + sign * amount.camt);
    row.samt = round2(row.samt + sign * amount.samt);
    map.set(key, row);
  };

  for (const voucher of vouchers) {
    const isCredit = voucher.type === 'credit_note';
    const sign = isCredit ? -1 : 1;

    if (!INVOICE_NUMBER_PATTERN.test(voucher.number)) {
      warnings.push(`Document number "${voucher.number}" is longer than 16 characters or carries a character the portal does not accept (A-Z, 0-9, / and - only).`);
    }
    if (voucher.partyGstin && !GSTIN_PATTERN.test(voucher.partyGstin.toUpperCase())) {
      warnings.push(`Buyer GSTIN "${voucher.partyGstin}" on ${voucher.number} is not a valid 15-character GSTIN; the portal will refuse the file until it is corrected.`);
    }

    const isExport = voucher.supplyType === 'export';
    const isSez = voucher.supplyType === 'sez';
    const isInter = voucher.igst > 0 || voucher.supplyType === 'inter';
    const registered = Boolean(voucher.partyGstin && voucher.partyGstin.trim());
    const pos = registered
      ? voucher.partyGstin!.trim().slice(0, 2).toUpperCase()
      : companyState;

    if (isInter && !registered) {
      warnings.push(`${voucher.number}: inter-state sale to an unregistered buyer has no place of supply on record, so ${pos || 'a blank code'} is filed. Add the buyer's state to correct Table 5/7.`);
    }
    // The portal checks the tax heads against the place of supply: IGST for another state,
    // CGST+SGST for your own. A voucher where the two disagree is refused at upload, and the
    // fix belongs on the voucher, not in the file.
    if (registered && !isExport && !isSez && companyState.length === 2) {
      const hasCentral = round2(voucher.cgst + voucher.sgst) > 0;
      const hasIntegrated = round2(voucher.igst) > 0;
      if (pos !== companyState && hasCentral && !hasIntegrated) {
        warnings.push(`${voucher.number}: the buyer is registered in state ${pos} but the invoice carries CGST + SGST. Charge IGST on the voucher, or correct the buyer GSTIN, before uploading.`);
      } else if (pos === companyState && hasIntegrated && !hasCentral) {
        warnings.push(`${voucher.number}: the buyer is in your own state ${companyState} but the invoice carries IGST. Charge CGST + SGST on the voucher, or correct the buyer GSTIN, before uploading.`);
      }
    }

    const amounts = lineAmounts(voucher);
    for (const amount of amounts) {
      if (!ACCEPTED_RATES.has(amount.rt)) {
        warnings.push(`${voucher.number}: GST rate ${amount.rt}% is not a portal-supported rate; the upload will be refused until the rate is corrected.`);
      }
    }

    // Nil-rated domestic lines are Table 8, not Table 4/5/7.
    let taxableLines = amounts;
    if (!isExport && !isSez) {
      const nilLines = amounts.filter((amount) => amount.rt === 0 && amount.txval !== 0);
      if (nilLines.length > 0) {
        taxableLines = amounts.filter((amount) => amount.rt !== 0);
        const splyType = registered
          ? isInter
            ? 'INTRB2B'
            : 'INTRAB2B'
          : isInter
            ? 'INTRB2C'
            : 'INTRAB2C';
        const bucket = nil.get(splyType) ?? { sply_ty: splyType, expt_amt: 0, nil_amt: 0, ngsup_amt: 0 };
        bucket.nil_amt = round2(bucket.nil_amt + sign * nilLines.reduce((carry, amount) => carry + amount.txval, 0));
        nil.set(splyType, bucket);
      }
    }
    if (taxableLines.length === 0) {
      // Everything on this document is nil-rated; Table 8 and the document series still carry it.
      if (!isCredit) salesDocuments.push(voucher);
      else creditDocuments.push(voucher);
      for (const amount of amounts) addHsn(registered ? 'b2b' : 'b2c', amount, sign, amount.line.unit);
      continue;
    }

    const items = taxableLines.map((amount, index) => ({
      num: index + 1,
      itm_det: {
        rt: amount.rt,
        txval: amount.txval,
        iamt: amount.iamt,
        camt: amount.camt,
        samt: amount.samt,
        csamt: 0,
      },
    }));
    const itemTaxable = round2(taxableLines.reduce((carry, amount) => carry + amount.txval, 0));
    const itemTax = round2(
      taxableLines.reduce((carry, amount) => carry + amount.iamt + amount.camt + amount.samt, 0),
    );
    const invoiceValue = round2(Math.abs(voucher.total));
    if (!isCredit && Math.abs(invoiceValue - round2(itemTaxable + itemTax)) > 1) {
      warnings.push(`${voucher.number}: invoice value ${invoiceValue.toFixed(2)} does not match its taxable lines plus tax (${round2(itemTaxable + itemTax).toFixed(2)}). Mixed nil/exempt lines are reported in Table 8, which explains the difference; check the invoice before filing.`);
    }

    const hsnBucket: 'b2b' | 'b2c' = registered || isSez ? 'b2b' : 'b2c';
    for (const amount of amounts) addHsn(hsnBucket, amount, sign, amount.line.unit);

    if (isExport) {
      if (isCredit) {
        cdnur.push({
          typ: voucher.lut ? 'EXPWOP' : 'EXPWP',
          ntty: 'C',
          nt_num: voucher.number,
          nt_dt: dayMonthYear(voucher.date),
          pos: pos || companyState,
          val: invoiceValue,
          itms: taxableLines.map((amount, index) => ({
            num: index + 1,
            itm_det: { rt: amount.rt, txval: amount.txval, iamt: amount.iamt, camt: 0, samt: 0, csamt: 0 },
          })),
        });
        creditDocuments.push(voucher);
      } else {
        if (!voucher.lut) {
          warnings.push(`${voucher.number}: export filed as WPAY (IGST paid). Shipping bill and port are not stored in the books; fill them on the portal if Table 6 asks.`);
        }
        const invoice = {
          inum: voucher.number,
          idt: dayMonthYear(voucher.date),
          val: invoiceValue,
          itms: taxableLines.map((amount) => ({
            rt: amount.rt,
            txval: amount.txval,
            iamt: amount.iamt,
            csamt: 0,
          })),
        };
        (voucher.lut ? expWopay : expWpay).push(invoice);
        salesDocuments.push(voucher);
      }
      continue;
    }

    if (isCredit && registered) {
      const entry = cdnr.get(voucher.partyGstin!.trim().toUpperCase()) ?? {
        ctin: voucher.partyGstin!.trim().toUpperCase(),
        nt: [],
      };
      entry.nt.push({
        ntty: 'C',
        nt_num: voucher.number,
        nt_dt: dayMonthYear(voucher.date),
        pos: pos || companyState,
        rchrg: voucher.rcm ? 'Y' : 'N',
        inv_typ: 'R',
        val: invoiceValue,
        itms: items,
      });
      cdnr.set(entry.ctin, entry);
      cdnrNotes += 1;
      creditDocuments.push(voucher);
      continue;
    }

    if (isCredit) {
      cdnur.push({
        typ: invoiceValue > 100000 && isInter ? 'B2CL' : 'B2CS',
        ntty: 'C',
        nt_num: voucher.number,
        nt_dt: dayMonthYear(voucher.date),
        pos: pos || companyState,
        val: invoiceValue,
        itms: items,
      });
      creditDocuments.push(voucher);
      continue;
    }

    if (registered) {
      const ctin = voucher.partyGstin!.trim().toUpperCase();
      const entry = b2b.get(ctin) ?? { ctin, inv: [] };
      entry.inv.push({
        inum: voucher.number,
        idt: dayMonthYear(voucher.date),
        val: invoiceValue,
        pos: pos || companyState,
        rchrg: voucher.rcm ? 'Y' : 'N',
        inv_typ: isSez ? (voucher.lut ? 'SEWOP' : 'SEWP') : 'R',
        itms: items,
      });
      b2b.set(ctin, entry);
      b2bInvoices += 1;
      salesDocuments.push(voucher);
      continue;
    }

    if (invoiceValue > 100000 && isInter) {
      const entry = b2cl.get(pos || companyState) ?? { pos: pos || companyState, inv: [] };
      entry.inv.push({
        inum: voucher.number,
        idt: dayMonthYear(voucher.date),
        val: invoiceValue,
        itms: items,
      });
      b2cl.set(entry.pos, entry);
      b2clInvoices += 1;
      salesDocuments.push(voucher);
      continue;
    }

    for (const amount of taxableLines) {
      const splyType: 'INTER' | 'INTRA' = isInter ? 'INTER' : 'INTRA';
      const key = `${splyType}|${pos || companyState}|${amount.rt}`;
      const row = b2cs.get(key) ?? {
        sply_ty: splyType,
        pos: pos || companyState,
        typ: 'OE',
        rt: amount.rt,
        txval: 0,
        iamt: 0,
        camt: 0,
        samt: 0,
        csamt: 0,
      };
      row.txval = round2(row.txval + amount.txval);
      row.iamt = round2(row.iamt + amount.iamt);
      row.camt = round2(row.camt + amount.camt);
      row.samt = round2(row.samt + amount.samt);
      b2cs.set(key, row);
    }
    salesDocuments.push(voucher);
  }

  if (unmappedLines > 0) {
    warnings.push(`${unmappedLines} sale line(s) have no HSN/SAC code, so they are left out of Table 12. The portal expects an HSN for every outward supply; fill the item master.`);
  }

  const hsnRow = (entry: HsnAccum, index: number) => {
    const service = entry.hsn_sc.startsWith('99');
    return {
      hsn_sc: entry.hsn_sc,
      desc: entry.desc,
      uqc: entry.uqc,
      qty: service ? 0 : round2(entry.qty),
      txval: round2(entry.txval),
      iamt: round2(entry.iamt),
      camt: round2(entry.camt),
      samt: round2(entry.samt),
      csamt: 0,
      rt: entry.rt,
      num: index + 1,
    };
  };

  const documentSeries = (rows: Voucher[]) => {
    const groups = new Map<string, Voucher[]>();
    for (const voucher of rows) {
      const prefix = voucher.number.split('/')[0] || voucher.number;
      const bucket = groups.get(prefix) ?? [];
      bucket.push(voucher);
      groups.set(prefix, bucket);
    }
    return Array.from(groups.values())
      .map((group) => group.map((voucher) => voucher.number).sort((left, right) => left.localeCompare(right)))
      .sort((left, right) => left[0].localeCompare(right[0]))
      .map((numbers, index) => ({
        num: index + 1,
        from: numbers[0],
        to: numbers[numbers.length - 1],
        totnum: numbers.length,
        cancel: 0,
        net_issue: numbers.length,
      }));
  };

  const docDet: unknown[] = [];
  const salesSeries = documentSeries(salesDocuments);
  if (salesSeries.length > 0) docDet.push({ doc_num: 1, docs: salesSeries });
  const creditSeries = documentSeries(creditDocuments);
  if (creditSeries.length > 0) docDet.push({ doc_num: 5, docs: creditSeries });

  const fp = financialPeriod(input.month);
  const gstin = (input.gstin || '').toUpperCase();
  const file: Gstr1PortalFile = input.iff
    ? { gstin, fp }
    : {
        gstin,
        fp,
        hsn: {
          hsn_b2b: Array.from(hsnB2B.values())
            .sort((left, right) => left.hsn_sc.localeCompare(right.hsn_sc))
            .map((entry, index) => hsnRow(entry, index) as unknown),
          hsn_b2c: Array.from(hsnB2C.values())
            .sort((left, right) => left.hsn_sc.localeCompare(right.hsn_sc))
            .map((entry, index) => hsnRow(entry, index) as unknown),
        },
        doc_issue: { doc_det: docDet },
      };

  if (b2b.size > 0) file.b2b = Array.from(b2b.values());
  if (cdnr.size > 0) file.cdnr = Array.from(cdnr.values());

  if (input.iff) {
    const excluded: string[] = [];
    if (b2cs.size > 0 || b2cl.size > 0) excluded.push('B2C supplies');
    if (cdnur.length > 0) excluded.push('credit notes to unregistered buyers');
    if (expWpay.length + expWopay.length > 0) excluded.push('export invoices');
    if (nil.size > 0) excluded.push('nil-rated or exempt supplies');
    if (excluded.length > 0) {
      warnings.push(`This IFF carries only B2B and registered credit notes; ${excluded.join(', ')} stay out of it and must be declared in the quarterly GSTR-1.`);
    }
    if (hsnB2B.size + hsnB2C.size > 0) {
      warnings.push('IFF has no HSN table, so Table 12 for this month is left for the quarterly GSTR-1.');
    }
    if (b2b.size === 0 && cdnr.size === 0) {
      warnings.push(`No B2B invoices or registered credit notes dated in ${input.month}; the portal refuses an empty IFF, so file the quarterly GSTR-1 instead.`);
    }
  } else {
    if (b2cl.size > 0) file.b2cl = Array.from(b2cl.values());
    if (b2cs.size > 0) file.b2cs = Array.from(b2cs.values());
    if (cdnur.length > 0) file.cdnur = cdnur;
    if (expWpay.length > 0 || expWopay.length > 0) {
      file.exp = [
        ...(expWpay.length > 0 ? [{ exp_typ: 'WPAY', inv: expWpay }] : []),
        ...(expWopay.length > 0 ? [{ exp_typ: 'WOPAY', inv: expWopay }] : []),
      ];
    }
    if (nil.size > 0) {
      file.nil = {
        inv: Array.from(nil.values()).sort((left, right) => left.sply_ty.localeCompare(right.sply_ty)),
      };
    }
  }

  const fileName = `${input.iff ? 'IFF' : 'GSTR1'}_${gstin || 'GSTIN'}_${fp}.json`;

  return {
    file,
    fileName,
    summary: {
      b2bInvoices,
      b2clInvoices,
      b2csRows: b2cs.size,
      cdnrNotes,
      cdnurNotes: cdnur.length,
      exportInvoices: expWpay.length + expWopay.length,
      hsnRows: hsnB2B.size + hsnB2C.size,
      documentSeries: salesSeries.length + creditSeries.length,
    },
    warnings,
  };
}
