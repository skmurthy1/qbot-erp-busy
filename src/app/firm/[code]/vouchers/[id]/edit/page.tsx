// Voucher alter screen (§17.4). Same form as entry, pre-filled from the posted
// voucher, and the submit re-derives the journals instead of editing them in
// place — the numbers on screen are a proposal until the server re-posts them.
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { items, ledgers, postings, units, voucherLines, vouchers } from '@/db/schema';
import { requireFirmAccess } from '@/lib/server/session';
import { canWrite, type VoucherType } from '@/lib/domain/types';
import { allowedRates } from '@/lib/domain/gst';
import { financialYearLabel, todayLocal } from '@/lib/domain/date';
import VoucherForm, {
  type ItemOption,
  type LedgerOption,
  type VoucherInitialState,
} from '../../new/VoucherForm';

export default async function EditVoucherPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string; id: string }>;
  searchParams: Promise<{ error?: string; reason?: string }>;
}) {
  const { code, id } = await params;
  const { error, reason } = await searchParams;
  const { user, firm } = await requireFirmAccess(code);
  const voucherId = Number(id);
  if (!Number.isInteger(voucherId) || voucherId <= 0) notFound();

  const [voucher] = await db
    .select()
    .from(vouchers)
    .where(eq(vouchers.id, voucherId))
    .limit(1);
  if (!voucher || voucher.clientFirmId !== firm.id) notFound();

  const ledgerRows = await db
    .select({
      id: ledgers.id,
      name: ledgers.name,
      group: ledgers.group,
      gstin: ledgers.gstin,
      stateCode: ledgers.stateCode,
    })
    .from(ledgers)
    .where(eq(ledgers.clientFirmId, firm.id))
    .orderBy(ledgers.name);

  const unitRows = await db.select({ id: units.id, name: units.name }).from(units).where(eq(units.clientFirmId, firm.id));
  const unitNameById = new Map(unitRows.map((u) => [u.id, u.name]));

  const itemRows = await db
    .select({
      id: items.id,
      name: items.name,
      gstRate: items.gstRate,
      cessRate: items.cessRate,
      taxability: items.taxability,
      unitId: items.unitId,
    })
    .from(items)
    .where(eq(items.clientFirmId, firm.id))
    .orderBy(items.name);

  const lineRows = await db
    .select({
      itemId: voucherLines.itemId,
      ledgerId: voucherLines.ledgerId,
      quantity: voucherLines.quantity,
      rate: voucherLines.rate,
      taxable: voucherLines.taxable,
      gstRate: voucherLines.gstRate,
      cessRate: voucherLines.cessRate,
    })
    .from(voucherLines)
    .where(eq(voucherLines.voucherId, voucher.id))
    .orderBy(asc(voucherLines.seq));

  const postingRows = await db
    .select({
      ledgerId: postings.ledgerId,
      debit: postings.debit,
      credit: postings.credit,
    })
    .from(postings)
    .where(eq(postings.voucherId, voucher.id))
    .orderBy(asc(postings.id));

  // Accounting vouchers store Dr/Cr only on the journals, so the line grid is
  // rebuilt from the postings — that keeps a contra/journal re-postable.
  const isInvoice = lineRows.some((line) => line.itemId != null || line.gstRate > 0) ||
    ['sales', 'purchase', 'credit_note', 'debit_note'].includes(voucher.type);

  const initial: VoucherInitialState = {
    date: voucher.date,
    refNumber: voucher.refNumber ?? '',
    narration: voucher.narration ?? '',
    partyId: voucher.partyLedgerId ? String(voucher.partyLedgerId) : '',
    placeOfSupply: voucher.placeOfSupplyCode ?? firm.stateCode,
    invoiceLines: isInvoice
      ? lineRows.map((line) =>
          line.itemId != null
            ? {
                itemId: String(line.itemId),
                quantity: line.quantity != null ? String(line.quantity) : '',
                rate: line.rate != null ? String(line.rate) : '',
                gstRate: String(line.gstRate),
                cessRate: String(line.cessRate),
              }
            : {
                ledgerId: line.ledgerId ? String(line.ledgerId) : '',
                taxable: String(line.taxable),
                gstRate: String(line.gstRate),
                cessRate: String(line.cessRate),
              },
        )
      : [],
    ledgerLines: isInvoice
      ? []
      : postingRows.map((row) => ({
          ledgerId: String(row.ledgerId),
          debit: row.debit > 0 ? String(row.debit) : '',
          credit: row.credit > 0 ? String(row.credit) : '',
        })),
  };

  const ledgerOptions: LedgerOption[] = ledgerRows;
  const itemOptions: ItemOption[] = itemRows.map((item) => ({
    id: item.id,
    name: item.name,
    gstRate: item.gstRate,
    cessRate: item.cessRate,
    taxability: item.taxability,
    unitName: item.unitId ? (unitNameById.get(item.unitId) ?? null) : null,
  }));

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>
            Alter {voucher.number}
          </h1>
          <p className="muted">
            {firm.name} · FY {financialYearLabel(voucher.date)} · version {voucher.version} · the number and the
            financial year stay put
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`/firm/${code}/vouchers/${voucher.id}`}>
            ← Voucher
          </Link>
          <Link className="btn" href={`/firm/${code}/vouchers`}>
            Day book
          </Link>
        </div>
      </div>

      {error ? <div className="error-box">{error}</div> : null}

      {voucher.status !== 'saved' ? (
        <div className="error-box">
          This voucher is {voucher.status}, so it can no longer be altered. Cancelled documents stay in the series
          for GSTR-1 Table 10.
        </div>
      ) : null}

      {canWrite(user.role) && voucher.status === 'saved' ? (
        <VoucherForm
          code={code}
          initialType={voucher.type as VoucherType}
          today={todayLocal()}
          firmStateCode={firm.stateCode}
          firmIsUtgst={firm.isUtgst}
          ledgers={ledgerOptions}
          items={itemOptions}
          rates={allowedRates(voucher.date)}
          mode="edit"
          voucherId={voucher.id}
          initial={initial}
          initialReason={reason ?? ''}
        />
      ) : (
        <div className="card empty">
          <p>
            {canWrite(user.role)
              ? 'This voucher cannot be edited.'
              : `Your role (${user.role}) is read-only. Ask your CA or an accountant to alter a voucher.`}
          </p>
          <p className="small">
            <Link href={`/firm/${code}/vouchers/new`}>Post a new voucher instead</Link>
          </p>
        </div>
      )}
    </div>
  );
}
