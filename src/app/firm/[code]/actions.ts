'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { accountGroups, items, ledgers, units } from '@/db/schema';
import { requireFirmAccess, requireWrite } from '@/lib/server/session';
import { createVoucher, reviseVoucher, cancelVoucher, VoucherError, type InvoiceLineInput } from '@/lib/server/voucherService';
import { recordAudit } from '@/lib/server/audit';
import {
  FilingError,
  createSnapshot,
  recordFiling,
  reopenFiling,
} from '@/lib/server/filingService';
import type { LedgerGroup, VoucherType } from '@/lib/domain/types';
import { isValidGstin } from '@/lib/domain/validation';
import { nowISO } from '@/lib/domain/date';

interface ClientInvoiceLine {
  itemId?: number | null;
  ledgerId?: number | null;
  ledgerName?: string;
  quantity?: number;
  rate?: number;
  taxable?: number;
  gstRate?: number;
  cessRate?: number;
  taxability?: string;
}

interface ClientLedgerLine {
  ledgerId: number;
  debit: number;
  credit: number;
}

interface VoucherPayload {
  type: VoucherType;
  date: string;
  refNumber?: string;
  narration?: string;
  partyLedgerId?: number;
  placeOfSupplyCode?: string;
  invoiceLines?: ClientInvoiceLine[];
  ledgerLines?: ClientLedgerLine[];
}

function invoiceLinesFrom(payload: VoucherPayload): InvoiceLineInput[] {
  return (payload.invoiceLines ?? []).map((line) => ({
    itemId: line.itemId ?? undefined,
    ledgerId: line.ledgerId ?? undefined,
    ledgerName: line.ledgerName ?? undefined,
    quantity: line.quantity,
    rate: line.rate,
    taxable: line.taxable,
    gstRate: line.gstRate,
    cessRate: line.cessRate,
    taxability: line.taxability as InvoiceLineInput['taxability'],
  }));
}

/** Accounting-mode lines resolve against this firm's ledgers server-side — the
 *  browser only sends ledger ids and amounts, never trusted names. */
async function ledgerLinesFrom(clientFirmId: number, payload: VoucherPayload) {
  const firmLedgers = await db
    .select({ id: ledgers.id, name: ledgers.name, group: ledgers.group })
    .from(ledgers)
    .where(eq(ledgers.clientFirmId, clientFirmId));
  const byId = new Map(firmLedgers.map((l) => [l.id, l]));

  return (payload.ledgerLines ?? []).map((line, index) => {
    const ledger = byId.get(line.ledgerId);
    if (!ledger) throw new VoucherError('A ledger line points at a ledger that does not exist in this firm');
    return {
      ledgerId: ledger.id,
      ledgerName: ledger.name,
      group: ledger.group as LedgerGroup,
      debit: line.debit,
      credit: line.credit,
      narration: index === 0 ? payload.narration : undefined,
    };
  });
}

export async function createVoucherAction(formData: FormData): Promise<void> {
  const code = String(formData.get('code') ?? '');
  const access = await requireFirmAccess(code);
  const user = await requireWrite();

  let payload: VoucherPayload;
  try {
    payload = JSON.parse(String(formData.get('payload') ?? '{}')) as VoucherPayload;
  } catch {
    redirect(`/firm/${code}/vouchers/new?error=${encodeURIComponent('Corrupt voucher payload — please retry')}`);
  }
  if (!payload.date) {
    redirect(`/firm/${code}/vouchers/new?type=${payload.type ?? 'sales'}&error=${encodeURIComponent('Date is required')}`);
  }

  try {
    const result = await createVoucher(
      {
        clientFirmId: access.firm.id,
        type: payload.type,
        date: payload.date,
        refNumber: payload.refNumber,
        narration: payload.narration,
        partyLedgerId: payload.partyLedgerId || undefined,
        placeOfSupplyCode: payload.placeOfSupplyCode || undefined,
        invoiceLines: invoiceLinesFrom(payload),
        ledgerLines: await ledgerLinesFrom(access.firm.id, payload),
      },
      { userId: user.userId, name: user.name, role: user.role },
    );
    revalidatePath(`/firm/${code}/vouchers`);
    redirect(`/firm/${code}/vouchers/${result.id}?created=1`);
  } catch (error) {
    if (error instanceof VoucherError) {
      redirect(
        `/firm/${code}/vouchers/new?type=${payload.type}&error=${encodeURIComponent(error.message)}`,
      );
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Lifecycle — alter / cancel, both with a mandatory reason (§17.4)
// ---------------------------------------------------------------------------

function readLifecycleForm(formData: FormData) {
  const code = String(formData.get('code') ?? '');
  const voucherId = Number(String(formData.get('voucherId') ?? ''));
  const reason = String(formData.get('reason') ?? '');
  if (!Number.isInteger(voucherId) || voucherId <= 0) {
    redirect(`/firm/${code}/vouchers?error=${encodeURIComponent('Unknown voucher')}`);
  }
  return { code, voucherId, reason: reason.trim() };
}

export async function reviseVoucherAction(formData: FormData): Promise<void> {
  const { code, voucherId, reason } = readLifecycleForm(formData);
  const access = await requireFirmAccess(code);
  const user = await requireWrite();
  const backTo = `/firm/${code}/vouchers/${voucherId}/edit`;

  let payload: VoucherPayload;
  try {
    payload = JSON.parse(String(formData.get('payload') ?? '{}')) as VoucherPayload;
  } catch {
    redirect(`${backTo}?error=${encodeURIComponent('Corrupt voucher payload — please retry')}`);
  }
  if (!payload.date) redirect(`${backTo}?error=${encodeURIComponent('Date is required')}`);

  const fail = (message: string) =>
    redirect(`${backTo}?error=${encodeURIComponent(message)}&reason=${encodeURIComponent(reason)}`);

  try {
    await reviseVoucher(
      voucherId,
      {
        clientFirmId: access.firm.id,
        type: payload.type,
        date: payload.date,
        refNumber: payload.refNumber,
        narration: payload.narration,
        partyLedgerId: payload.partyLedgerId || undefined,
        placeOfSupplyCode: payload.placeOfSupplyCode || undefined,
        invoiceLines: invoiceLinesFrom(payload),
        ledgerLines: await ledgerLinesFrom(access.firm.id, payload),
        reason,
      },
      { userId: user.userId, name: user.name, role: user.role },
    );
    revalidatePath(`/firm/${code}/vouchers`);
    revalidatePath(`/firm/${code}/vouchers/${voucherId}`);
    revalidatePath(`/firm/${code}/reports`);
    redirect(`/firm/${code}/vouchers/${voucherId}?altered=1`);
  } catch (error) {
    if (error instanceof VoucherError) fail(error.message);
    throw error;
  }
}

export async function cancelVoucherAction(formData: FormData): Promise<void> {
  const { code, voucherId, reason } = readLifecycleForm(formData);
  const access = await requireFirmAccess(code);
  const user = await requireWrite();

  try {
    await cancelVoucher(voucherId, access.firm.id, reason, {
      userId: user.userId,
      name: user.name,
      role: user.role,
    });
    revalidatePath(`/firm/${code}/vouchers`);
    revalidatePath(`/firm/${code}/vouchers/${voucherId}`);
    revalidatePath(`/firm/${code}/reports`);
    revalidatePath(`/firm/${code}/returns`);
    redirect(`/firm/${code}/vouchers/${voucherId}?cancelled=1`);
  } catch (error) {
    if (error instanceof VoucherError) {
      redirect(
        `/firm/${code}/vouchers/${voucherId}?error=${encodeURIComponent(error.message)}`,
      );
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Returns register — snapshot the figures, record the ARN, undo a filing
// ---------------------------------------------------------------------------

function readReturnForm(formData: FormData) {
  const code = String(formData.get('code') ?? '');
  const period = String(formData.get('period') ?? '').trim();
  return {
    code,
    period,
    form: String(formData.get('form') ?? 'gstr1').trim(),
    arn: String(formData.get('arn') ?? ''),
    filedOn: String(formData.get('filedOn') ?? '').trim(),
    remarks: String(formData.get('remarks') ?? '').trim(),
    liability: String(formData.get('liability') ?? '').trim(),
    isNil: formData.get('isNil') === 'on',
    note: String(formData.get('note') ?? '').trim(),
    reason: String(formData.get('reason') ?? '').trim(),
    filingId: Number(String(formData.get('filingId') ?? '')),
  };
}

const backToReturns = (code: string, period: string, params: Record<string, string>) => {
  const query = new URLSearchParams(params);
  if (period) query.set('period', period);
  redirect(`/firm/${code}/returns?${query.toString()}`);
};

export async function snapshotReturnAction(formData: FormData): Promise<void> {
  const { code, period, note } = readReturnForm(formData);
  const access = await requireFirmAccess(code);
  const user = await requireWrite();
  try {
    const result = await createSnapshot(
      { ...access.firm },
      period,
      { userId: user.userId, name: user.name, role: user.role },
      note,
    );
    revalidatePath(`/firm/${code}/returns`);
    backToReturns(code, period, {
      ok: `Snapshot #${result.sequence} saved · hash ${result.bookHash.slice(0, 12)}…${
        result.delta.length ? ` · ${result.delta.length} figure(s) moved since the last one` : ' · identical to the last export'
      }`,
    });
  } catch (error) {
    if (error instanceof FilingError) {
      backToReturns(code, period, { error: error.message });
    }
    throw error;
  }
}

export async function recordFilingAction(formData: FormData): Promise<void> {
  const { code, period, form, arn, filedOn, remarks, liability, isNil } = readReturnForm(formData);
  const access = await requireFirmAccess(code);
  const user = await requireWrite();
  try {
    const result = await recordFiling(
      {
        firm: { ...access.firm },
        period,
        form,
        arn,
        filedOn,
        remarks,
        isNil,
        liability: liability ? Number(liability) : undefined,
      },
      { userId: user.userId, name: user.name, role: user.role },
    );
    revalidatePath(`/firm/${code}/returns`);
    revalidatePath(`/firm/${code}/reports`);
    backToReturns(code, period, {
      ok: `${result.form.toUpperCase()} recorded as filed · ARN ${result.arn}${
        result.variance > 0 ? ` · note: books moved ₹${result.variance.toFixed(2)} after the snapshot` : ''
      }`,
    });
  } catch (error) {
    if (error instanceof FilingError) {
      backToReturns(code, period, { error: error.message, form, arn });
    }
    throw error;
  }
}

export async function reopenFilingAction(formData: FormData): Promise<void> {
  const { code, period, filingId, reason } = readReturnForm(formData);
  const access = await requireFirmAccess(code);
  const user = await requireWrite();
  if (!Number.isInteger(filingId) || filingId <= 0) {
    backToReturns(code, period, { error: 'Unknown filing row' });
  }
  try {
    const result = await reopenFiling(filingId, access.firm.id, reason, {
      userId: user.userId,
      name: user.name,
      role: user.role,
    });
    revalidatePath(`/firm/${code}/returns`);
    backToReturns(code, period, {
      ok: `${result.form.toUpperCase()} marked as not filed — ARN ${result.arn} is kept as evidence and the reason is in the audit trail.`,
    });
  } catch (error) {
    if (error instanceof FilingError) {
      backToReturns(code, period, { error: error.message });
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Masters
// ---------------------------------------------------------------------------

export async function createLedgerAction(formData: FormData): Promise<void> {
  const code = String(formData.get('code') ?? '');
  const access = await requireFirmAccess(code);
  const user = await requireWrite();

  const name = String(formData.get('name') ?? '').trim();
  if (!name) redirect(`/firm/${code}/masters?error=${encodeURIComponent('Ledger name is required')}`);
  const gstin = String(formData.get('gstin') ?? '').trim().toUpperCase();
  if (gstin && !isValidGstin(gstin)) {
    redirect(`/firm/${code}/masters?error=${encodeURIComponent('GSTIN is not valid')}`);
  }

  const groupId = Number(formData.get('groupId'));
  const [group] = await db
    .select()
    .from(accountGroups)
    .where(and(eq(accountGroups.id, groupId), eq(accountGroups.clientFirmId, access.firm.id)));
  if (!group) redirect(`/firm/${code}/masters?error=${encodeURIComponent('Pick a valid group')}`);

  try {
    const inserted = await db
      .insert(ledgers)
      .values({
        clientFirmId: access.firm.id,
        name,
        alias: String(formData.get('alias') ?? '').trim() || null,
        groupId: group.id,
        group: group.group,
        openingBalance: Number(formData.get('openingBalance') ?? 0) || 0,
        openingIsCredit: formData.get('openingIsCredit') === 'on' ? 1 : 0,
        gstin: gstin || null,
        stateCode: String(formData.get('stateCode') ?? '').trim() || null,
        registrationType: String(formData.get('registrationType') ?? '').trim() || null,
        createdAt: nowISO(),
      })
      .returning({ id: ledgers.id });
    recordAudit({
      clientFirmId: access.firm.id,
      actorUserId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'ledger.create',
      entityType: 'ledger',
      entityId: String(inserted[0].id),
      detail: { name, group: group.group },
    });
  } catch {
    redirect(`/firm/${code}/masters?error=${encodeURIComponent('A ledger with this name already exists')}`);
  }
  revalidatePath(`/firm/${code}/masters`);
  redirect(`/firm/${code}/masters?ok=${encodeURIComponent(`Ledger "${name}" created`)}`);
}

export async function createItemAction(formData: FormData): Promise<void> {
  const code = String(formData.get('code') ?? '');
  const access = await requireFirmAccess(code);
  const user = await requireWrite();

  const name = String(formData.get('name') ?? '').trim();
  if (!name) redirect(`/firm/${code}/masters?error=${encodeURIComponent('Item name is required')}`);

  try {
    const inserted = await db
      .insert(items)
      .values({
        clientFirmId: access.firm.id,
        name,
        alias: String(formData.get('alias') ?? '').trim() || null,
        unitId: Number(formData.get('unitId')) || null,
        hsn: String(formData.get('hsn') ?? '').trim() || null,
        gstRate: Number(formData.get('gstRate') ?? 18) || 0,
        cessRate: Number(formData.get('cessRate') ?? 0) || 0,
        openingQty: Number(formData.get('openingQty') ?? 0) || 0,
        openingRate: Number(formData.get('openingRate') ?? 0) || 0,
        reorderLevel: Number(formData.get('reorderLevel') ?? 0) || 0,
        createdAt: nowISO(),
      })
      .returning({ id: items.id });
    recordAudit({
      clientFirmId: access.firm.id,
      actorUserId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'item.create',
      entityType: 'item',
      entityId: String(inserted[0].id),
      detail: { name },
    });
  } catch {
    redirect(`/firm/${code}/masters?error=${encodeURIComponent('An item with this name already exists')}`);
  }
  revalidatePath(`/firm/${code}/masters`);
  redirect(`/firm/${code}/masters?ok=${encodeURIComponent(`Item "${name}" created`)}`);
}

export async function createUnitAction(formData: FormData): Promise<void> {
  const code = String(formData.get('code') ?? '');
  const access = await requireFirmAccess(code);
  const user = await requireWrite();

  const name = String(formData.get('name') ?? '').trim();
  if (!name) redirect(`/firm/${code}/masters?error=${encodeURIComponent('Unit name is required')}`);

  try {
    await db.insert(units).values({
      clientFirmId: access.firm.id,
      name,
      uqc: String(formData.get('uqc') ?? '').trim() || null,
    });
    recordAudit({
      clientFirmId: access.firm.id,
      actorUserId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'unit.create',
      entityType: 'unit',
      entityId: name,
    });
  } catch {
    redirect(`/firm/${code}/masters?error=${encodeURIComponent('A unit with this name already exists')}`);
  }
  revalidatePath(`/firm/${code}/masters`);
  redirect(`/firm/${code}/masters?ok=${encodeURIComponent(`Unit "${name}" created`)}`);
}
