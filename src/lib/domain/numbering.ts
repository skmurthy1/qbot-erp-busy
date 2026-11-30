// Voucher numbering — REWRITTEN from the prototype per blueprint §11: the old
// nextVoucherNumber derived the sequence from array length, which collides under
// concurrency and is legally load-bearing in GSTR-1 Table 10. Here the sequence
// lives in a voucher_series row advanced atomically (UPDATE ... RETURNING) by the
// caller; this module owns only the format and validation.
import { financialYearLabel } from './date';
import { VOUCHER_META } from './types';
import type { ISODate, VoucherType } from './types';

export function voucherNumberFormat(type: VoucherType, date: ISODate, seq: number): string {
  return `${VOUCHER_META[type].prefix}/${financialYearLabel(date)}/${String(seq).padStart(4, '0')}`;
}

export function assertSequenceGaps(type: VoucherType, used: number[]): void {
  const sorted = [...used].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i] !== i + 1) {
      throw new Error(
        `Numbering gap in ${VOUCHER_META[type].label} series: expected ${i + 1}, found ${sorted[i]}`,
      );
    }
  }
}
