import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';
import { pdcRegister } from '@/lib/pdc';
import { voucherToLedgerEntries } from '@/lib/gst';
import type { ErpDataset, Voucher } from '@/types/erp';
import type { ISODate } from '@/types/admin';

const TODAY = '2026-11-25';

/**
 * The reducer owns the cheque rules — a button can be bypassed, the state machine
 * may not be. These cases go through `reducer()` for exactly that reason.
 */
function seeded(over: Partial<Voucher> = {}) {
  const state = createSeedState(TODAY);
  const client = state.clients[0];
  const dataset = state.erpData[client.id];
  const base = dataset.vouchers.find(
    (voucher) => voucher.type === 'receipt' && voucher.cheque && !voucher.deleted,
  );
  const voucher: Voucher = {
    id: 'vch-pdc-1',
    clientId: client.id,
    number: 'RCP/TEST/0001',
    type: 'receipt',
    date: '2026-11-01' as ISODate,
    partyName: 'Mehta Garments',
    lines: [
      { ledgerName: 'Bank', taxable: 24000, gstRate: 0 },
      { ledgerName: 'Mehta Garments', taxable: 24000, gstRate: 0 },
    ],
    subtotal: 24000,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 24000,
    createdAt: '2026-11-01T10:00:00.000Z',
    status: 'posted',
    postedAt: '2026-11-01T10:05:00.000Z',
    paymentMode: 'bank',
    cheque: { number: base?.cheque?.number ?? '004599', date: '2026-11-05' as ISODate },
    ...over,
  };
  const next: ErpDataset = { ...dataset, vouchers: [...dataset.vouchers, voucher] };
  return {
    state: { ...state, erpData: { ...state.erpData, [client.id]: next } },
    client,
    voucher,
  };
}

describe('instrument transitions in the reducer (P-179)', () => {
  it('moves a pending cheque to presented and stamps the actor on the record', () => {
    const { state, client, voucher } = seeded();
    const next = reducer(state, {
      type: 'pdc/status',
      clientId: client.id,
      voucherId: voucher.id,
      status: 'presented',
      actor: 'Meena',
    });
    const moved = next.erpData[client.id].vouchers.find((row) => row.id === voucher.id);
    expect(moved?.cheque?.status).toBe('presented');
    expect(moved?.cheque?.actedBy).toBe('Meena');
    expect(next.erpData[client.id].audit[0]?.action).toBe('Cheque presented');
  });

  it('refuses a move the bank would not accept and leaves the dataset untouched', () => {
    const { state, client, voucher } = seeded({ cheque: { number: '004600', date: '2026-11-05', status: 'cleared' } });
    const next = reducer(state, {
      type: 'pdc/status',
      clientId: client.id,
      voucherId: voucher.id,
      status: 'bounced',
      actor: 'Meena',
    });
    expect(next.erpData[client.id].vouchers.find((row) => row.id === voucher.id)?.cheque?.status).toBe('cleared');
    expect(next).toBe(state);
  });

  it('keeps a stop-pay outstanding and posts only the bank charge', () => {
    const { state, client, voucher } = seeded();
    const before = state.erpData[client.id];
    const next = reducer(state, {
      type: 'pdc/status',
      clientId: client.id,
      voucherId: voucher.id,
      status: 'stopped',
      reason: 'Instructed after the goods were rejected',
      charge: 150,
      actor: 'Meena',
    });
    const after = next.erpData[client.id];
    expect(after.vouchers.find((row) => row.id === voucher.id)?.cheque?.status).toBe('stopped');
    const charge = after.vouchers.find((row) => row.narration?.startsWith('Stop-payment charge'));
    expect(charge?.total).toBe(150);
    expect(charge?.lines.map((line) => line.ledgerName)).toEqual(['Bank Charges', 'Bank']);
    // The receivable is untouched: only the fee moved.
    expect(after.vouchers.filter((row) => row.id === voucher.id).map((row) => row.total)).toEqual([24000]);
    const row = pdcRegister(after, TODAY).find((entry) => entry.voucher.id === voucher.id);
    expect(row?.status).toBe('stopped');
    expect(row?.outstanding).toBe(true);
    expect(before.vouchers.length + 1).toBe(after.vouchers.length);
  });

  it('raises the §21.4 dishonour pair and never edits the original receipt', () => {
    const { state, client, voucher } = seeded({
      cheque: { number: '004601', date: '2026-11-05', status: 'bounced', reasonCode: 'funds-insufficient' },
    });
    const next = reducer(state, {
      type: 'pdc/reversal',
      clientId: client.id,
      voucherId: voucher.id,
      actor: 'Owner',
    });
    const after = next.erpData[client.id];
    const bounced = after.vouchers.find((row) => row.id === voucher.id);
    const reversal = after.vouchers.find((row) => row.id !== voucher.id && row.reversesVoucherId === voucher.id);
    expect(bounced?.total).toBe(24000);
    expect(bounced?.cheque?.reversalVoucherId).toBe(reversal?.id);
    expect(reversal?.type).toBe('journal');
    expect(reversal?.lines.map((line) => line.ledgerName)).toEqual(['Mehta Garments', 'Bank']);
    expect(reversal?.total).toBe(24000);
    // A second click on the same bounce must not duplicate the restoration.
    expect(reducer(next, { type: 'pdc/reversal', clientId: client.id, voucherId: voucher.id })).toBe(next);
  });

  it('retires a cancelled number and re-issues it as a fresh instrument', () => {
    const { state, client, voucher } = seeded({
      cheque: { number: '004602', date: '2026-11-05', status: 'bounced' },
    });
    const cancelled = reducer(state, {
      type: 'pdc/status',
      clientId: client.id,
      voucherId: voucher.id,
      status: 'cancelled',
      actor: 'Owner',
    });
    const next = reducer(cancelled, {
      type: 'pdc/reissue',
      clientId: client.id,
      voucherId: voucher.id,
      number: '004900',
      date: '2026-12-10' as ISODate,
      actor: 'Owner',
    });
    const reissued = next.erpData[client.id].vouchers.find((row) => row.id === voucher.id);
    expect(reissued?.cheque?.number).toBe('004900');
    expect(reissued?.cheque?.reissuedFrom).toBe('004602');
    expect(reissued?.cheque?.status).toBe('pending');
    expect(pdcRegister(next.erpData[client.id], '2026-11-25').some((row) => row.chequeNumber === '004900')).toBe(true);
  });

  it('carries the payable-at character without disturbing the clearing state', () => {
    const { state, client, voucher } = seeded({
      cheque: { number: '004603', date: '2026-11-05', status: 'presented' },
    });
    const next = reducer(state, {
      type: 'pdc/payable',
      clientId: client.id,
      voucherId: voucher.id,
      payableAt: 'not-at-all',
      actor: 'Owner',
    });
    const moved = next.erpData[client.id].vouchers.find((row) => row.id === voucher.id);
    expect(moved?.cheque?.payableAt).toBe('not-at-all');
    expect(moved?.cheque?.status).toBe('presented');
  });
});

describe('auto-reversal in the reducer (P-062)', () => {
  it('posts the mirror on the stored date and retires the reminder', () => {
    const { state, client, voucher } = seeded({ reversesOn: '2026-12-05' as ISODate });
    const next = reducer(state, {
      type: 'voucher/reverse',
      clientId: client.id,
      voucherId: voucher.id,
      actor: 'Owner',
    });
    const after = next.erpData[client.id];
    const original = after.vouchers.find((row) => row.id === voucher.id);
    const mirror = after.vouchers.find((row) => row.reversesVoucherId === voucher.id);
    expect(original?.reversedBy).toBe(mirror?.id);
    expect(mirror?.date).toBe('2026-12-05');
    expect(mirror?.lines.map((line) => line.ledgerName)).toEqual(['Mehta Garments', 'Bank']);
    expect(after.audit[0]?.action).toBe('Reversing journal posted');
    // Once raised, the same voucher cannot reverse twice.
    expect(reducer(next, { type: 'voucher/reverse', clientId: client.id, voucherId: voucher.id })).toBe(next);
  });

  it('ignores a reversal request for an entry that was never booked to unwind', () => {
    const { state, client, voucher } = seeded();
    expect(
      reducer(state, { type: 'voucher/reverse', clientId: client.id, voucherId: voucher.id }),
    ).toBe(state);
  });
});

describe('post-dating in the reducer (P-063)', () => {
  it('derives the badge on create and keeps it honest on alter', () => {
    const state = createSeedState(TODAY);
    const client = state.clients[0];
    const dataset = state.erpData[client.id];
    const draft: Voucher = {
      id: 'vch-eff-1',
      clientId: client.id,
      number: 'JV-EFF/1',
      type: 'journal',
      date: '2026-11-20' as ISODate,
      partyName: 'Suspense',
      lines: [
        { ledgerName: 'Bank', taxable: 5000, gstRate: 0 },
        { ledgerName: 'Suspense', taxable: 5000, gstRate: 0 },
      ],
      subtotal: 5000,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: 5000,
      createdAt: '2026-11-20T10:00:00.000Z',
      effectiveDate: '2026-12-31' as ISODate,
    };
    const created = reducer(state, {
      type: 'voucher/create',
      clientId: client.id,
      voucher: draft,
      entries: voucherToLedgerEntries(draft, dataset.accounts),
      actor: 'Owner',
    });
    expect(created.erpData[client.id].vouchers.find((row) => row.id === draft.id)?.isPostDated).toBe(true);

    const stored = created.erpData[client.id].vouchers.find((row) => row.id === draft.id)!;
    const altered = reducer(created, {
      type: 'voucher/alter',
      clientId: client.id,
      voucher: { ...stored, effectiveDate: undefined },
      actor: 'Owner',
    });
    expect(altered.erpData[client.id].vouchers.find((row) => row.id === draft.id)?.isPostDated).toBe(false);
  });
});
