// Derived-postings pipeline — the blueprint's §11 verdict on the prototype's
// voucherToLedgerEntries was "rewrite, keep the idea": the idea (vouchers derive
// postings) is right, the implementation posted 6 of ~30 behaviours and minted
// unstable string ids. This engine runs server-side over typed rows and posts
// every R1 voucher behaviour:
//   invoice mode (sales / purchase / credit note / debit note):
//     party ↔ Sales|Purchases|returns ledger ↔ Output|Input CGST/SGST/IGST/Cess
//     + Round Off to the rupee
//   accounting mode (receipt / payment / contra / journal):
//     user-picked ledger lines become postings directly
// Non-posting types (quotation, delivery challan) derive nothing.
import { round2 } from './money';
import { VOUCHER_META } from './types';
import type { LedgerGroup, VoucherTaxTotals, VoucherType } from './types';

export interface PostingDraft {
  ledgerId: number;
  ledgerName: string;
  group: LedgerGroup;
  debit: number;
  credit: number;
  narration?: string;
}

export interface InvoiceVoucherInput {
  type: VoucherType;
  partyLedgerId: number;
  partyLedgerName: string;
  totals: VoucherTaxTotals;
  /** Sales / Sales Returns / Purchases / Purchase Returns ledger id+name. */
  tradeLedgerId: number;
  tradeLedgerName: string;
  /** Output (sales side) or Input (purchase side) GST ledger ids by head. */
  gstLedgers: { cgst: number; sgst: number; igst: number; cess: number };
  gstLedgerNames: { cgst: string; sgst: string; igst: string; cess: string };
  gstLedgerGroups: { cgst: LedgerGroup; sgst: LedgerGroup; igst: LedgerGroup; cess: LedgerGroup };
  roundOffLedgerId: number;
}

function push(
  drafts: PostingDraft[],
  ledgerId: number,
  ledgerName: string,
  group: LedgerGroup,
  debit: number,
  credit: number,
  narration?: string,
): void {
  if (debit === 0 && credit === 0) return;
  drafts.push({ ledgerId, ledgerName, group, debit: round2(debit), credit: round2(credit), narration });
}

export function invoicePostings(input: InvoiceVoucherInput): PostingDraft[] {
  const { type, totals } = input;
  if (!VOUCHER_META[type].posting) return [];
  const drafts: PostingDraft[] = [];

  const isSalesSide = type === 'sales' || type === 'credit_note';
  const isOutward = type === 'sales' || type === 'debit_note'; // party debited

  // Party leg: sales + debit note debit the party; purchase + credit note credit it.
  push(drafts, input.partyLedgerId, input.partyLedgerName, isSalesSide ? 'debtor' : 'creditor',
    isOutward ? totals.total : 0, isOutward ? 0 : totals.total);

  // Trade leg: Sales / Purchase (+ returns swap the direction).
  const tradeDebit = type === 'purchase' || type === 'credit_note';
  push(drafts, input.tradeLedgerId, input.tradeLedgerName, isSalesSide ? 'sales' : 'purchase',
    tradeDebit ? totals.subtotal : 0, tradeDebit ? 0 : totals.subtotal);

  // Tax legs ride with the trade leg: a credit note debits Output taxes (reduces
  // output liability); a debit note credits Input taxes (reduces input credit).
  const taxDebit = tradeDebit;
  push(drafts, input.gstLedgers.cgst, input.gstLedgerNames.cgst, input.gstLedgerGroups.cgst,
    taxDebit ? totals.cgst : 0, taxDebit ? 0 : totals.cgst);
  push(drafts, input.gstLedgers.sgst, input.gstLedgerNames.sgst, input.gstLedgerGroups.sgst,
    taxDebit ? totals.sgst : 0, taxDebit ? 0 : totals.sgst);
  push(drafts, input.gstLedgers.igst, input.gstLedgerNames.igst, input.gstLedgerGroups.igst,
    taxDebit ? totals.igst : 0, taxDebit ? 0 : totals.igst);
  push(drafts, input.gstLedgers.cess, input.gstLedgerNames.cess, input.gstLedgerGroups.cess,
    taxDebit ? totals.cess : 0, taxDebit ? 0 : totals.cess);

  // Round Off absorbs the rupee rounding on the side OPPOSITE the party leg:
  // sales/debit note (party Dr) put a positive round-off on the credit side;
  // purchase/credit note (party Cr) put it on the debit side.
  const roundOffDebit = isOutward ? totals.roundOff < 0 : totals.roundOff > 0;
  const roundOffAmount = Math.abs(totals.roundOff);
  push(drafts, input.roundOffLedgerId, 'Round Off', 'liability',
    roundOffDebit ? roundOffAmount : 0,
    roundOffDebit ? 0 : roundOffAmount);

  return drafts;
}

export interface LedgerLineInput {
  ledgerId: number;
  ledgerName: string;
  group: LedgerGroup;
  debit: number;
  credit: number;
  narration?: string;
}

/** Accounting-mode vouchers post their ledger lines directly after a
 *  balanced-both-sides validation (the engine never invents a balancing leg). */
export function ledgerPostings(type: VoucherType, lines: LedgerLineInput[]): PostingDraft[] {
  if (!VOUCHER_META[type].posting) return [];
  const debit = round2(lines.reduce((sum, line) => sum + (Number(line.debit) || 0), 0));
  const credit = round2(lines.reduce((sum, line) => sum + (Number(line.credit) || 0), 0));
  if (debit <= 0 || credit <= 0 || debit !== credit) {
    throw new Error(
      `${VOUCHER_META[type].label} is not balanced: debit ₹${debit} vs credit ₹${credit}`,
    );
  }
  return lines
    .filter((line) => (Number(line.debit) || 0) !== 0 || (Number(line.credit) || 0) !== 0)
    .map((line) => ({ ...line, debit: round2(line.debit), credit: round2(line.credit) }));
}
