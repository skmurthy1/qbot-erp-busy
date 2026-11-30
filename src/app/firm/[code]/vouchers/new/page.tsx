// Voucher entry screen — server shell that loads masters and hands them to the
// client VoucherForm. Viewer role gets a read-only notice instead of the form.
import Link from 'next/link';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { items, ledgers, units } from '@/db/schema';
import { requireFirmAccess } from '@/lib/server/session';
import { canWrite, type VoucherType } from '@/lib/domain/types';
import { allowedRates } from '@/lib/domain/gst';
import { todayLocal } from '@/lib/domain/date';
import VoucherForm, { type ItemOption, type LedgerOption } from './VoucherForm';

export default async function NewVoucherPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ type?: string; error?: string }>;
}) {
  const { code } = await params;
  const { user, firm } = await requireFirmAccess(code);
  const { type, error } = await searchParams;
  const knownTypes: readonly VoucherType[] = [
    'sales', 'purchase', 'receipt', 'payment', 'contra', 'journal', 'credit_note', 'debit_note',
  ];
  const initialType = knownTypes.includes(type as VoucherType) ? (type as VoucherType) : 'sales';

  const ledgerRows = await db
    .select({ id: ledgers.id, name: ledgers.name, group: ledgers.group, gstin: ledgers.gstin, stateCode: ledgers.stateCode })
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
          <h1>New voucher</h1>
          <p className="muted">
            {firm.name} · auto-numbered per financial year · GST recomputed server-side on save
          </p>
        </div>
        <Link className="btn" href={`/firm/${code}/vouchers`}>
          ← Day book
        </Link>
      </div>

      {error ? <div className="error-box">{error}</div> : null}

      {canWrite(user.role) ? (
        <VoucherForm
          code={code}
          initialType={initialType}
          today={todayLocal()}
          firmStateCode={firm.stateCode}
          firmIsUtgst={firm.isUtgst}
          ledgers={ledgerOptions}
          items={itemOptions}
          rates={allowedRates(todayLocal())}
        />
      ) : (
        <div className="card empty">
          <p>Your role ({user.role}) is read-only. Ask your CA or an accountant to post vouchers.</p>
        </div>
      )}
    </div>
  );
}
