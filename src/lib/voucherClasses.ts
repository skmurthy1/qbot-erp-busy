import { VOUCHER_META } from '@/lib/constants';
import type {
  ErpDataset,
  LedgerAccount,
  LedgerEntry,
  Voucher,
  VoucherClass,
  VoucherClassLine,
  VoucherType,
} from '@/types/erp';

/**
 * P-071 — voucher classes.
 *
 * A class is a desk with a name: the types that desk may raise, and the Dr/Cr heads each of
 * those types is locked to. BUSY keeps the same thing under F11 > Voucher class; the reason it
 * exists is that a shop assistant should not be able to post rent through a contra.
 *
 * The class covers only the three types whose heads the operator types. A sales voucher's entry
 * is computed from the party, the item lines and the tax, so a stored pair would either be
 * ignored or overwrite a real posting; those types are refused at the write rather than stored
 * and quietly broken.
 */

export const CLASS_TYPES: VoucherType[] = ['contra', 'journal', 'expense_report'];

/** Trim what the dialog collected; nothing else is invented here. */
export function normalizeVoucherClass(raw: VoucherClass): VoucherClass {
  return {
    ...raw,
    name: raw.name.trim(),
    note: raw.note?.trim() ? raw.note.trim() : undefined,
    lines: (Array.isArray(raw.lines) ? raw.lines : []).map((line) => ({
      voucherType: line.voucherType,
      debitLedger: line.debitLedger.trim(),
      creditLedger: line.creditLedger.trim(),
      ...(line.narration?.trim() ? { narration: line.narration.trim() } : {}),
    })),
  };
}

/**
 * Everything that must hold before a class may be stored. The same list drives the dialog and
 * the store, so the refusal an operator sees is the refusal the reducer enforces.
 */
export function voucherClassErrors(
  klass: VoucherClass,
  context: { accounts: Pick<LedgerAccount, 'name'>[]; classes: VoucherClass[] },
): string[] {
  const errors: string[] = [];
  const name = klass.name.trim();
  if (!name) {
    errors.push('Give the class a name — a voucher keyed under it is stamped with that name.');
  } else if (
    context.classes.some(
      (other) => other.id !== klass.id && other.name.trim().toLowerCase() === name.toLowerCase(),
    )
  ) {
    errors.push(`A class called “${name}” already exists; two classes with one name cannot be told apart.`);
  }
  if (klass.lines.length === 0) {
    errors.push('A class needs at least one voucher type, or it restricts nothing.');
  }
  const owned = new Set(
    context.accounts.map((account) => account.name.trim().toLowerCase()).filter(Boolean),
  );
  const seen = new Set<string>();
  klass.lines.forEach((line) => {
    const label = VOUCHER_META[line.voucherType]?.label ?? String(line.voucherType);
    if (!CLASS_TYPES.includes(line.voucherType)) {
      errors.push(
        `${label} takes its entry from the party, the items or the mode of payment, so a class cannot lock its heads. Classes cover contra, journal and the expense report.`,
      );
    }
    if (seen.has(line.voucherType)) errors.push(`${label} is listed twice in this class.`);
    seen.add(line.voucherType);
    const debit = line.debitLedger.trim();
    const credit = line.creditLedger.trim();
    if (!debit || !credit) {
      errors.push(`${label} needs both a debit head and a credit head.`);
    } else if (debit.toLowerCase() === credit.toLowerCase()) {
      errors.push(`${label} cannot debit and credit ${debit}; the entry would move nothing.`);
    }
    for (const ledger of [debit, credit]) {
      if (ledger && !owned.has(ledger.toLowerCase())) {
        errors.push(`${label} names “${ledger}”, which is not a ledger in this company.`);
      }
    }
  });
  return errors;
}

/** The classes that cover a type — what the entry screen may offer for the voucher being keyed. */
export function classesFor(classes: VoucherClass[] | undefined, type: VoucherType): VoucherClass[] {
  return (classes ?? []).filter((klass) => klass.lines.some((line) => line.voucherType === type));
}

export function classLineFor(klass: VoucherClass, type: VoucherType): VoucherClassLine | null {
  return klass.lines.find((line) => line.voucherType === type) ?? null;
}

/**
 * The store's refusal. A voucher that names a class must sit inside it: the type must be one
 * the class lists, and its postings must actually hit the heads the class locks — a screen that
 * forgot to disable a field cannot widen the class.
 *
 * A voucher that does not post is exempt. A draft saved by a role without posting rights, or an
 * optional voucher kept for the record, produces no ledger entries at all, so there are no heads
 * to check; the type restriction still applied when it was keyed.
 */
export function voucherClassRefusal(
  klass: VoucherClass | undefined,
  voucher: Pick<Voucher, 'type' | 'posting' | 'optional'>,
  entries: Pick<LedgerEntry, 'ledgerName' | 'debit' | 'credit'>[],
): 'class-missing' | 'class-type' | 'class-debit' | 'class-credit' | null {
  if (!klass) return 'class-missing';
  const line = classLineFor(klass, voucher.type);
  if (!line) return 'class-type';
  if (voucher.posting === false || voucher.optional) return null;
  const named = (ledger: string, side: 'debit' | 'credit') =>
    entries.some(
      (entry) =>
        entry.ledgerName.trim().toLowerCase() === ledger.trim().toLowerCase() && entry[side] > 0,
    );
  if (!named(line.debitLedger, 'debit')) return 'class-debit';
  if (!named(line.creditLedger, 'credit')) return 'class-credit';
  return null;
}

/** Live vouchers keyed under a class — a class in use cannot be deleted out from under them. */
export function voucherClassUsage(
  dataset: Pick<ErpDataset, 'vouchers'>,
  id: string,
): number {
  return dataset.vouchers.filter((voucher) => voucher.voucherClass === id && !voucher.deleted).length;
}

/** One readable line for the class table: “Contra → Dr Bank · Cr Cash”. */
export function describeClassLine(line: VoucherClassLine): string {
  const label = VOUCHER_META[line.voucherType]?.label ?? String(line.voucherType);
  return `${label} → Dr ${line.debitLedger} · Cr ${line.creditLedger}`;
}
