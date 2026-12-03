import type { ISODate } from '@/types/admin';
import type { ErpDataset, Voucher, VoucherType } from '@/types/erp';
import { activeVouchers } from './dataset';
import { round2 } from './money';

export interface GstSummary {
  taxableSales: number;
  outputCgst: number;
  outputSgst: number;
  outputIgst: number;
  outputTax: number;
  taxablePurchases: number;
  inputCgst: number;
  inputSgst: number;
  inputIgst: number;
  inputTax: number;
  netCgst: number;
  netSgst: number;
  netIgst: number;
  netPayable: number;
  salesCount: number;
  purchaseCount: number;
}

export interface ProfitAndLoss {
  revenue: number;
  purchases: number;
  grossProfit: number;
  marginPercent: number;
  salesCount: number;
  purchaseCount: number;
}

function inRange(voucher: Voucher, from: ISODate, to: ISODate): boolean {
  return voucher.date >= from && voucher.date <= to;
}

export function gstSummary(dataset: ErpDataset, from: ISODate, to: ISODate): GstSummary {
  const live = activeVouchers(dataset);
  const sales = live.filter(
    (voucher) => voucher.type === 'sales' && inRange(voucher, from, to),
  );
  const creditNotes = live.filter(
    (voucher) => voucher.type === 'credit_note' && inRange(voucher, from, to),
  );
  const purchases = live.filter(
    (voucher) => voucher.type === 'purchase' && inRange(voucher, from, to),
  );
  const debitNotes = live.filter(
    (voucher) => voucher.type === 'debit_note' && inRange(voucher, from, to),
  );

  const sum = (rows: Voucher[], pick: (voucher: Voucher) => number) =>
    round2(rows.reduce((total, voucher) => total + pick(voucher), 0));

  const taxableSales = round2(
    sum(sales, (voucher) => voucher.subtotal) - sum(creditNotes, (voucher) => voucher.subtotal),
  );
  const outputCgst = round2(
    sum(sales, (voucher) => voucher.cgst) - sum(creditNotes, (voucher) => voucher.cgst),
  );
  const outputSgst = round2(
    sum(sales, (voucher) => voucher.sgst) - sum(creditNotes, (voucher) => voucher.sgst),
  );
  const outputIgst = round2(
    sum(sales, (voucher) => voucher.igst) - sum(creditNotes, (voucher) => voucher.igst),
  );
  const taxablePurchases = round2(
    sum(purchases, (voucher) => voucher.subtotal) -
      sum(debitNotes, (voucher) => voucher.subtotal),
  );
  const inputCgst = round2(
    sum(purchases, (voucher) => voucher.cgst) - sum(debitNotes, (voucher) => voucher.cgst),
  );
  const inputSgst = round2(
    sum(purchases, (voucher) => voucher.sgst) - sum(debitNotes, (voucher) => voucher.sgst),
  );
  const inputIgst = round2(
    sum(purchases, (voucher) => voucher.igst) - sum(debitNotes, (voucher) => voucher.igst),
  );

  return {
    taxableSales,
    outputCgst,
    outputSgst,
    outputIgst,
    outputTax: round2(outputCgst + outputSgst + outputIgst),
    taxablePurchases,
    inputCgst,
    inputSgst,
    inputIgst,
    inputTax: round2(inputCgst + inputSgst + inputIgst),
    netCgst: round2(outputCgst - inputCgst),
    netSgst: round2(outputSgst - inputSgst),
    netIgst: round2(outputIgst - inputIgst),
    netPayable: round2(outputCgst + outputSgst + outputIgst - inputCgst - inputSgst - inputIgst),
    salesCount: sales.length,
    purchaseCount: purchases.length,
  };
}

export function profitAndLoss(
  dataset: ErpDataset,
  from: ISODate,
  to: ISODate,
): ProfitAndLoss {
  const live = activeVouchers(dataset);
  const sales = live.filter(
    (voucher) => voucher.type === 'sales' && inRange(voucher, from, to),
  );
  const creditNotes = live.filter(
    (voucher) => voucher.type === 'credit_note' && inRange(voucher, from, to),
  );
  const purchases = live.filter(
    (voucher) => voucher.type === 'purchase' && inRange(voucher, from, to),
  );
  const debitNotes = live.filter(
    (voucher) => voucher.type === 'debit_note' && inRange(voucher, from, to),
  );
  const revenue = round2(
    sales.reduce((total, voucher) => total + voucher.subtotal, 0) -
      creditNotes.reduce((total, voucher) => total + voucher.subtotal, 0),
  );
  const purchaseValue = round2(
    purchases.reduce((total, voucher) => total + voucher.subtotal, 0) -
      debitNotes.reduce((total, voucher) => total + voucher.subtotal, 0),
  );
  const grossProfit = round2(revenue - purchaseValue);
  return {
    revenue,
    purchases: purchaseValue,
    grossProfit,
    marginPercent: revenue > 0 ? round2((grossProfit / revenue) * 100) : 0,
    salesCount: sales.length,
    purchaseCount: purchases.length,
  };
}

export function voucherRegister(
  dataset: ErpDataset,
  type: VoucherType,
  from: ISODate,
  to: ISODate,
): Voucher[] {
  return activeVouchers(dataset)
    .filter((voucher) => voucher.type === type && inRange(voucher, from, to))
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
}
