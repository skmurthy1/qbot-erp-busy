import type { ISODate } from '@/types/admin';
import type {
  LedgerAccount,
  LedgerEntry,
  LedgerGroup,
  Voucher,
  VoucherLine,
  VoucherTotals,
  VoucherType,
} from '@/types/erp';
import { VOUCHER_META } from './constants';
import { financialYearLabel } from './date';
import { round2 } from './money';

export function computeVoucherTotals(
  lines: VoucherLine[],
  intraState: boolean,
): VoucherTotals {
  const subtotal = round2(
    lines.reduce((sum, line) => sum + (Number(line.taxable) || 0), 0),
  );

  let cgst = 0;
  let sgst = 0;
  let igst = 0;

  for (const line of lines) {
    const taxable = Number(line.taxable) || 0;
    const rate = Number(line.gstRate) || 0;
    const tax = (taxable * rate) / 100;
    if (intraState) {
      cgst = round2(cgst + tax / 2);
      sgst = round2(sgst + tax / 2);
    } else {
      igst = round2(igst + tax);
    }
  }

  return {
    subtotal,
    cgst,
    sgst,
    igst,
    total: round2(subtotal + cgst + sgst + igst),
  };
}

const FIXED_GROUPS: Record<string, LedgerGroup> = {
  sales: 'sales',
  'sales returns': 'sales',
  purchases: 'purchase',
  'purchase returns': 'purchase',
  'output cgst': 'gst',
  'output sgst': 'gst',
  'output igst': 'gst',
  'input cgst': 'gst',
  'input sgst': 'gst',
  'input igst': 'gst',
  bank: 'bank',
  cash: 'cash',
  suspense: 'liability',
};

function groupOf(
  name: string,
  accounts: LedgerAccount[] | undefined,
  fallback: LedgerGroup,
): LedgerGroup {
  const master = accounts?.find(
    (account) => account.name.trim().toLowerCase() === name.trim().toLowerCase(),
  );
  if (master) return master.group;
  return FIXED_GROUPS[name.trim().toLowerCase()] ?? fallback;
}

type LedgerDraft = Omit<LedgerEntry, 'id'>;

export function voucherToLedgerEntries(
  voucher: Voucher,
  accounts?: LedgerAccount[],
): LedgerEntry[] {
  // P-061 — an optional voucher is a record, not a posting. Guarded here as well as
  // in activeVouchers so an entry handed straight to the ledger builder cannot slip
  // into the books through a call site that never filters.
  if (voucher.optional || !VOUCHER_META[voucher.type].posting || voucher.posting === false) {
    return [];
  }

  const base = {
    clientId: voucher.clientId,
    date: voucher.date,
    voucherId: voucher.id,
    voucherNumber: voucher.number,
    narration: voucher.narration || `${VOUCHER_META[voucher.type].label} ${voucher.number}`,
  };

  const drafts: LedgerDraft[] = [];
  const bankLedger = voucher.paymentMode === 'cash' ? 'Cash' : 'Bank';
  const bankGroup: LedgerGroup = voucher.paymentMode === 'cash' ? 'cash' : 'bank';

  if (voucher.type === 'sales' || voucher.type === 'credit_note') {
    const isSales = voucher.type === 'sales';
    drafts.push({
      ...base,
      ledgerName: voucher.partyName,
      group: 'debtor',
      debit: isSales ? voucher.total : 0,
      credit: isSales ? 0 : voucher.total,
    });
    drafts.push({
      ...base,
      ledgerName: isSales ? 'Sales' : 'Sales Returns',
      group: 'sales',
      debit: isSales ? 0 : voucher.subtotal,
      credit: isSales ? voucher.subtotal : 0,
    });

    for (const [label, amount] of [
      ['CGST', voucher.cgst],
      ['SGST', voucher.sgst],
      ['IGST', voucher.igst],
    ] as const) {
      if (!amount) continue;
      drafts.push({
        ...base,
        ledgerName: `Output ${label}`,
        group: 'gst',
        debit: isSales ? 0 : amount,
        credit: isSales ? amount : 0,
      });
    }
    // A total rounded to whole rupees leaves paise that must land somewhere; the
    // printed bill shows them as Round Off, and so does the ledger.
    const roundOff = round2(
      voucher.total - (voucher.subtotal + voucher.cgst + voucher.sgst + voucher.igst),
    );
    if (Math.abs(roundOff) > 0.004) {
      const debit = isSales ? roundOff < 0 : roundOff > 0;
      drafts.push({
        ...base,
        ledgerName: 'Round Off',
        group: groupOf('Round Off', accounts, debit ? 'expense' : 'income'),
        debit: debit ? Math.abs(roundOff) : 0,
        credit: debit ? 0 : Math.abs(roundOff),
      });
    }
  } else if (voucher.type === 'purchase' || voucher.type === 'debit_note') {
    const isPurchase = voucher.type === 'purchase';
    drafts.push({
      ...base,
      ledgerName: voucher.partyName,
      group: 'creditor',
      debit: isPurchase ? 0 : voucher.total,
      credit: isPurchase ? voucher.total : 0,
    });
    drafts.push({
      ...base,
      ledgerName: isPurchase ? 'Purchases' : 'Purchase Returns',
      group: 'purchase',
      debit: isPurchase ? voucher.subtotal : 0,
      credit: isPurchase ? 0 : voucher.subtotal,
    });

    for (const [label, amount] of [
      ['CGST', voucher.cgst],
      ['SGST', voucher.sgst],
      ['IGST', voucher.igst],
    ] as const) {
      if (!amount) continue;
      drafts.push({
        ...base,
        ledgerName: `Input ${label}`,
        group: 'gst',
        debit: isPurchase ? amount : 0,
        credit: isPurchase ? 0 : amount,
      });
    }
    const roundOff = round2(
      voucher.total - (voucher.subtotal + voucher.cgst + voucher.sgst + voucher.igst),
    );
    if (Math.abs(roundOff) > 0.004) {
      // Paying a bill down to whole rupees is a gain when it rounded down and a
      // cost when it rounded up — the mirror of the sales treatment above.
      const debit = isPurchase ? roundOff > 0 : roundOff < 0;
      drafts.push({
        ...base,
        ledgerName: 'Round Off',
        group: groupOf('Round Off', accounts, debit ? 'expense' : 'income'),
        debit: debit ? Math.abs(roundOff) : 0,
        credit: debit ? 0 : Math.abs(roundOff),
      });
    }
  } else if (voucher.type === 'receipt') {
    drafts.push({
      ...base,
      ledgerName: bankLedger,
      group: bankGroup,
      debit: voucher.total,
      credit: 0,
    });
    drafts.push({
      ...base,
      ledgerName: voucher.partyName,
      group: 'debtor',
      debit: 0,
      credit: voucher.total,
    });
  } else if (voucher.type === 'payment') {
    drafts.push({
      ...base,
      ledgerName: voucher.partyName,
      group: 'creditor',
      debit: voucher.total,
      credit: 0,
    });
    drafts.push({
      ...base,
      ledgerName: bankLedger,
      group: bankGroup,
      debit: 0,
      credit: voucher.total,
    });
  } else if (voucher.type === 'contra') {
    const from = voucher.lines[0]?.ledgerName || 'Cash';
    const to = voucher.lines[1]?.ledgerName || 'Bank';
    drafts.push({
      ...base,
      ledgerName: from,
      group: groupOf(from, accounts, 'cash'),
      debit: 0,
      credit: voucher.total,
    });
    drafts.push({
      ...base,
      ledgerName: to,
      group: groupOf(to, accounts, 'bank'),
      debit: voucher.total,
      credit: 0,
    });
  } else if (voucher.type === 'journal' || voucher.type === 'expense_report') {
    // P-072 — both of these post from the two heads the operator names rather than from a
    // party and an item grid. An expense report is a payment with no supplier bill behind it
    // (rent, cartage, a salary advance), so when only one head is given the credit side
    // falls back to the mode of payment the way a payment voucher's does.
    const debitAccount = voucher.lines[0]?.ledgerName || voucher.partyName;
    const paidFrom = voucher.type === 'expense_report';
    const creditAccount = voucher.lines[1]?.ledgerName || (paidFrom ? bankLedger : 'Suspense');
    drafts.push({
      ...base,
      ledgerName: debitAccount,
      group: groupOf(debitAccount, accounts, 'expense'),
      debit: voucher.total,
      credit: 0,
    });
    drafts.push({
      ...base,
      ledgerName: creditAccount,
      group: groupOf(creditAccount, accounts, paidFrom ? bankGroup : 'income'),
      debit: 0,
      credit: voucher.total,
    });
  } else if (voucher.type === 'payroll') {
    // P-056 / P-181 — the Pay Voucher. The first line names the expense head and carries
    // the gross; every line after it is a credit head the run split the gross into (PF,
    // TDS, and the bank or cash the money left through). A voucher typed by hand with only
    // an amount still balances, because whatever the named credits do not take is paid out
    // of the mode of payment, exactly as a payment voucher's does.
    const expenseHead = voucher.lines[0]?.ledgerName || 'Salaries';
    drafts.push({
      ...base,
      ledgerName: expenseHead,
      group: groupOf(expenseHead, accounts, 'expense'),
      debit: voucher.total,
      credit: 0,
    });
    let credited = 0;
    for (const line of voucher.lines.slice(1)) {
      const amount = round2(Number(line.taxable) || 0);
      if (!line.ledgerName.trim() || amount <= 0) continue;
      credited = round2(credited + amount);
      drafts.push({
        ...base,
        ledgerName: line.ledgerName,
        group: groupOf(line.ledgerName, accounts, 'liability'),
        debit: 0,
        credit: amount,
        ...(line.narration ? { narration: `${base.narration} · ${line.narration}` } : {}),
      });
    }
    const shortfall = round2(voucher.total - credited);
    if (shortfall > 0) {
      drafts.push({
        ...base,
        ledgerName: bankLedger,
        group: bankGroup,
        debit: 0,
        credit: shortfall,
        narration: `${base.narration} · net pay`,
      });
    }
  } else if (voucher.type === 'stock_journal' || voucher.type === 'physical_stock') {
    const producedLabel = voucher.type === 'physical_stock' ? 'surplus' : 'produced';
    const consumedLabel = voucher.type === 'physical_stock' ? 'shortage' : 'consumed';
    for (const line of voucher.lines) {
      if (!line.ledgerName) continue;
      drafts.push({
        ...base,
        ledgerName: line.ledgerName,
        group: groupOf(line.ledgerName, accounts, 'stock'),
        debit: line.taxable,
        credit: 0,
        narration: `${base.narration} · ${producedLabel}`,
      });
    }
    for (const line of voucher.consumption ?? []) {
      if (!line.ledgerName) continue;
      drafts.push({
        ...base,
        ledgerName: line.ledgerName,
        group: groupOf(line.ledgerName, accounts, 'stock'),
        debit: 0,
        credit: line.taxable,
        narration: `${base.narration} · ${consumedLabel}`,
      });
    }
    const produced = round2(voucher.lines.reduce((sum, line) => sum + line.taxable, 0));
    const consumed = round2(
      (voucher.consumption ?? []).reduce((sum, line) => sum + line.taxable, 0),
    );
    const difference = round2(produced - consumed);
    if (difference !== 0) {
      drafts.push({
        ...base,
        ledgerName: 'Stock adjustment',
        group: 'stock',
        debit: difference < 0 ? Math.abs(difference) : 0,
        credit: difference > 0 ? difference : 0,
        narration: `${base.narration} · difference`,
      });
    }
  }

  return drafts.map((draft, index) => ({
    ...draft,
    id: `${voucher.id}-${index + 1}`,
  }));
}

export function nextVoucherNumber(
  existing: Voucher[],
  type: VoucherType,
  today: ISODate,
): string {
  const sequence = existing.filter((voucher) => voucher.type === type).length + 1;
  return `${VOUCHER_META[type].prefix}/${financialYearLabel(today)}/${String(sequence).padStart(4, '0')}`;
}

export function nextOrderNumber(
  existing: { kind: string; number: string }[],
  kind: string,
  today: ISODate,
): string {
  const sequence = existing.filter((order) => order.kind === kind).length + 1;
  const prefix =
    kind === 'quotation'
      ? 'QTN'
      : kind === 'sales_order'
        ? 'SO'
        : kind === 'purchase_order'
          ? 'PO'
          : 'CHL';
  return `${prefix}/${financialYearLabel(today)}/${String(sequence).padStart(4, '0')}`;
}
