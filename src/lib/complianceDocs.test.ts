import { describe, expect, it } from 'vitest';
import { createSeedState } from '@/services/seed';
import { reducer } from '@/state/reducer';
import { emptyDataset, normalizeDataset } from '@/lib/dataset';
import { eInvoiceQueue } from '@/lib/gstReturns';
import type { EWayBill, Voucher } from '@/types/erp';
import type { ISODateTime } from '@/types/admin';
import {
  EINVOICE_CANCEL_REASONS,
  EWAY_CANCEL_REASONS,
  EWAY_EXTENSION_REASONS,
  cancelEInvoice,
  cancelEWayBill,
  cancelEWaySet,
  eInvoiceCancelBlock,
  eInvoiceEligible,
  eInvoiceState,
  eInvoiceWindowLeft,
  eWayBillState,
  eWayCancelBlock,
  eWayCancelNotice,
  eWayDaysLeft,
  eWayExtensionBlock,
  eWaySetBlock,
  eWaySetCancelBlock,
  eWayValidityDays,
  eWayValidityEnd,
  extendEWayBill,
  isVehicleNumber,
  makeEInvoiceAck,
  makeEWayBill,
  makeEWayBillSet,
  normaliseVehicle,
  reasonLabel,
} from '@/lib/complianceDocs';

/**
 * P-140 / P-142 / P-143 — the rules these documents live by, then the reducer
 * actions that write them.
 *
 * The rules come from the statute rather than from this codebase, so the tests
 * state them as numbers: Rule 138A's 200 km block, the IRP's 24-hour withdrawal
 * window, the two reason catalogues. Where the demo has to stand in for the portal
 * — the IRN digest, the extension base date — the test pins the choice so a later
 * change is deliberate.
 */

const TODAY = '2026-11-20';
const AT = '2026-11-20T10:00:00.000Z';

function hoursAfter(iso: ISODateTime, hours: number): ISODateTime {
  return new Date(Date.parse(iso) + hours * 3_600_000).toISOString() as ISODateTime;
}

function invoice(patch: Partial<Voucher> = {}): Voucher {
  return {
    id: 'vch-e1',
    clientId: 'client-0',
    number: 'SAL/2026-27/0101',
    type: 'sales',
    date: '2026-11-12',
    partyName: 'Meridian Traders',
    partyGstin: '33AABCM1234K1Z5',
    lines: [],
    subtotal: 60000,
    cgst: 5400,
    sgst: 5400,
    igst: 0,
    total: 70800,
    createdAt: AT,
    status: 'posted',
    ...patch,
  } as Voucher;
}

function bill(patch: Partial<EWayBill> = {}): EWayBill {
  return {
    number: '120034567890123',
    vehicle: 'TN09AB1234',
    validUntil: '2026-11-15',
    generatedAt: AT,
    ...patch,
  };
}

/** A dataset holding exactly these vouchers, on top of the seeded demo company. */
function stateWith(...vouchers: Voucher[]) {
  const base = createSeedState(TODAY);
  const client = base.clients[0];
  const dataset = base.erpData[client.id];
  return {
    client,
    state: {
      ...base,
      erpData: { ...base.erpData, [client.id]: { ...dataset, vouchers } },
    },
  };
}

describe('Rule 138A validity', () => {
  it('grants one day for the first 200 km and one more per part-200 km', () => {
    expect(eWayValidityDays(0)).toBe(1);
    expect(eWayValidityDays(180)).toBe(1);
    expect(eWayValidityDays(200)).toBe(1);
    expect(eWayValidityDays(201)).toBe(2);
    expect(eWayValidityDays(400)).toBe(2);
    expect(eWayValidityDays(450)).toBe(3);
    expect(eWayValidityDays(1200)).toBe(6);
  });

  it('measures the exceptional categories in 20 km blocks', () => {
    expect(eWayValidityDays(20, true)).toBe(1);
    expect(eWayValidityDays(21, true)).toBe(2);
    expect(eWayValidityDays(450, true)).toBe(23);
  });

  it('treats a nonsense distance as the one-day default rather than zero days', () => {
    expect(eWayValidityDays(-500)).toBe(1);
    expect(eWayValidityDays(Number.NaN)).toBe(1);
  });

  it('rolls the end date over the month and the year', () => {
    expect(eWayValidityEnd('2026-11-12', 450)).toBe('2026-11-15');
    expect(eWayValidityEnd('2026-11-29', 450)).toBe('2026-12-02');
    expect(eWayValidityEnd('2026-12-30', 600)).toBe('2027-01-02');
  });
});

describe('vehicle numbers', () => {
  it('normalises the way the portal stores them', () => {
    expect(normaliseVehicle(' tn09 ab 1234 ')).toBe('TN09AB1234');
  });

  it('accepts a real registration and rejects the rest', () => {
    expect(isVehicleNumber('TN09AB1234')).toBe(true);
    expect(isVehicleNumber('TN 09 AB 1234')).toBe(true);
    expect(isVehicleNumber('TN09AB123')).toBe(false);
    expect(isVehicleNumber('car')).toBe(false);
    expect(isVehicleNumber('')).toBe(false);
  });
});

describe('the e-invoice record', () => {
  it('qualifies a GSTIN-registered sale at the Rule 46 threshold', () => {
    expect(eInvoiceEligible(invoice())).toBe(true);
    expect(eInvoiceEligible(invoice({ total: 49999 }))).toBe(false);
    expect(eInvoiceEligible(invoice({ total: 50000 }))).toBe(true);
    expect(eInvoiceEligible(invoice({ partyGstin: undefined }))).toBe(false);
    expect(eInvoiceEligible(invoice({ type: 'credit_note' }))).toBe(false);
  });

  it('mints a 64-character IRN and a 16-character ACK that repeat for the same invoice', () => {
    const first = makeEInvoiceAck(invoice(), AT);
    const again = makeEInvoiceAck(invoice(), AT);
    expect(first.irn).toHaveLength(64);
    expect(first.irn).toMatch(/^[0-9a-f]{64}$/);
    expect(first.ackNumber).toMatch(/^[0-9A-F]{16}$/);
    expect(first.irn).toBe(again.irn);
    // A different invoice must not collide, or the register is meaningless.
    expect(makeEInvoiceAck(invoice({ id: 'vch-e2' }), AT).irn).not.toBe(first.irn);
  });

  it('moves from none to issued to cancelled', () => {
    const plain = invoice();
    expect(eInvoiceState(plain)).toBe('none');
    const issued: Voucher = { ...plain, einvoice: makeEInvoiceAck(plain, AT) };
    expect(eInvoiceState(issued)).toBe('issued');
    const cancelled: Voucher = {
      ...issued,
      einvoice: cancelEInvoice(issued.einvoice!, { reason: '1', at: hoursAfter(AT, 2) }),
    };
    expect(eInvoiceState(cancelled)).toBe('cancelled');
  });

  it('counts an older voucher that only carries an IRN string as issued', () => {
    expect(eInvoiceState({ ...invoice(), irn: 'abc123' })).toBe('issued');
  });

  it('feeds the return queue from the record, not from the row position', () => {
    const dataset = emptyDataset(TODAY);
    const held = { ...dataset, vouchers: [invoice(), invoice({ id: 'v2', number: 'SAL/2026-27/0102' })] };
    const before = eInvoiceQueue(held, '2026-11-01', '2026-11-30');
    expect(before.map((row) => row.status)).toEqual(['eligible', 'eligible']);
    // Nothing is invented any more: an eligible row has no IRN until one is captured.
    expect(before[0].irn).toBe('');

    const ack = makeEInvoiceAck(before[0].voucher, AT);
    const after = eInvoiceQueue(
      {
        ...held,
        vouchers: held.vouchers.map((voucher, index) =>
          index === 0 ? { ...voucher, einvoice: ack } : voucher,
        ),
      },
      '2026-11-01',
      '2026-11-30',
    );
    expect(after[0]).toMatchObject({ status: 'generated', irn: ack.irn, ackNumber: ack.ackNumber });
    expect(after[1].status).toBe('eligible');
  });
});

describe('cancelling an IRN', () => {
  const ack = makeEInvoiceAck(invoice(), AT);

  it('stays open for 24 hours and closes after that', () => {
    expect(eInvoiceWindowLeft(ack, hoursAfter(AT, 4))).toBeCloseTo(20, 5);
    expect(eInvoiceCancelBlock(ack, hoursAfter(AT, 23), '1')).toBe('');
    expect(eInvoiceCancelBlock(ack, hoursAfter(AT, 25), '1')).toMatch(/credit note/);
  });

  it('insists on one of the IRP reason codes', () => {
    expect(eInvoiceCancelBlock(ack, hoursAfter(AT, 1), '9')).toMatch(/reasons/);
    expect(eInvoiceCancelBlock(ack, hoursAfter(AT, 1), '')).toMatch(/reasons/);
    EINVOICE_CANCEL_REASONS.forEach((entry) =>
      expect(eInvoiceCancelBlock(ack, hoursAfter(AT, 1), entry.code)).toBe(''),
    );
  });

  it('refuses a second cancellation and keeps the remarks when it accepts one', () => {
    const once = cancelEInvoice(ack, { reason: '2', remarks: 'Bill keyed for the wrong buyer', at: hoursAfter(AT, 2) });
    expect(once.cancelledAt).toBe(hoursAfter(AT, 2));
    expect(once.cancelRemarks).toBe('Bill keyed for the wrong buyer');
    expect(eInvoiceCancelBlock(once, hoursAfter(AT, 3), '1')).toMatch(/already cancelled/);
  });
});

describe('generating an e-way bill', () => {
  it('takes its validity from the distance, not from tomorrow', () => {
    const long = makeEWayBill(invoice(), { vehicle: 'tn 09 ab 1234', distanceKm: 450 }, AT);
    expect(long.vehicle).toBe('TN09AB1234');
    expect(long.validUntil).toBe('2026-11-15');
    expect(long.distanceKm).toBe(450);
    expect(long.number).toHaveLength(15);
    // No distance means the one-day floor, and nothing is stored as a distance.
    const plain = makeEWayBill(invoice(), { vehicle: 'TN09AB1234', distanceKm: 0 }, AT);
    expect(plain.validUntil).toBe('2026-11-13');
    expect(plain.distanceKm).toBeUndefined();
  });

  it('is stable for the invoice it was generated from', () => {
    const draft = { vehicle: 'TN09AB1234', distanceKm: 450 };
    expect(makeEWayBill(invoice(), draft, AT).number).toBe(makeEWayBill(invoice(), draft, AT).number);
    expect(makeEWayBill(invoice({ id: 'vch-e9' }), draft, AT).number).not.toBe(
      makeEWayBill(invoice(), draft, AT).number,
    );
  });

  it('reads its state from the dates and knows the days left', () => {
    expect(eWayBillState(bill(), '2026-11-14')).toBe('active');
    expect(eWayBillState(bill(), '2026-11-15')).toBe('active');
    expect(eWayBillState(bill(), '2026-11-16')).toBe('expired');
    expect(eWayBillState({ ...bill(), cancelledAt: AT }, '2026-11-14')).toBe('cancelled');
    expect(eWayDaysLeft(bill(), '2026-11-13')).toBe(2);
    expect(eWayDaysLeft(bill(), '2026-11-15')).toBe(0);
    expect(eWayDaysLeft(bill(), '2026-11-16')).toBeNull();
    expect(eWayDaysLeft({ ...bill(), cancelledAt: AT }, '2026-11-13')).toBeNull();
  });
});

describe('extending an e-way bill', () => {
  const live = bill();
  // The fixture bill runs to the 15th, so these checks sit inside that window; AT is
  // already past it, which is what the "lapsed" case below is there to prove.
  const inWindow = '2026-11-13T10:00:00.000Z';

  it('refuses a reason outside the Part II catalogue, no distance, a cancelled bill and a lapsed one', () => {
    expect(eWayExtensionBlock(live, { reason: '', distanceKm: 300, at: inWindow })).toMatch(/reason/);
    expect(eWayExtensionBlock(live, { reason: '7', distanceKm: 300, at: inWindow })).toMatch(/reason/);
    expect(eWayExtensionBlock(live, { reason: '2', distanceKm: 0, at: inWindow })).toMatch(/distance/);
    expect(
      eWayExtensionBlock({ ...live, cancelledAt: inWindow }, { reason: '2', distanceKm: 300, at: inWindow }),
    ).toMatch(/cancelled/);
    expect(eWayExtensionBlock(live, { reason: '2', distanceKm: 300, at: '2026-11-18T09:00:00.000Z' })).toMatch(
      /cannot be extended/,
    );
    expect(eWayExtensionBlock(live, { reason: '2', distanceKm: 300, vehicle: 'nope', at: inWindow })).toMatch(
      /vehicle/,
    );
    expect(eWayExtensionBlock(live, { reason: '2', distanceKm: 300, at: inWindow })).toBe('');
  });

  it('adds the further distance to the day the current validity ends', () => {
    const extended = extendEWayBill(live, { reason: '1', distanceKm: 300, at: '2026-11-14T09:00:00.000Z' });
    // 300 km is two days. Measuring from today would throw away the 15th.
    expect(extended.validUntil).toBe('2026-11-17');
    expect(extended.extensions).toHaveLength(1);
    expect(extended.extensions?.[0]).toMatchObject({ reason: '1', distanceKm: 300, validUntil: '2026-11-17' });
    expect(extended.vehicle).toBe('TN09AB1234');
  });

  it('keeps every Part II entry and switches the conveyance when one is given', () => {
    const once = extendEWayBill(live, { reason: '1', distanceKm: 200, at: '2026-11-13T09:00:00.000Z' });
    const twice = extendEWayBill(once, {
      reason: '2',
      distanceKm: 400,
      vehicle: 'kl 14 c z 9999',
      at: '2026-11-14T09:00:00.000Z',
      actor: 'Owner',
    });
    expect(twice.extensions?.map((entry) => entry.reason)).toEqual(['1', '2']);
    expect(twice.extensions?.[1]).toMatchObject({ vehicle: 'KL14CZ9999', actor: 'Owner' });
    expect(twice.vehicle).toBe('KL14CZ9999');
    // The first update carried the bill to the 16th; 400 km is two more days on top of
    // that, not on top of the day the operator happened to type the update.
    expect(twice.validUntil).toBe('2026-11-18');
  });

  it('runs a lapsed-but-not-cancelled bill from today, not from a past expiry', () => {
    const late = extendEWayBill({ ...live, validUntil: '2026-11-10' }, {
      reason: '4',
      distanceKm: 250,
      at: '2026-11-12T09:00:00.000Z',
    });
    expect(late.validUntil).toBe('2026-11-14');
  });
});

describe('cancelling an e-way bill', () => {
  it('needs a portal reason and cannot be done twice', () => {
    expect(eWayCancelBlock(bill(), { reason: '', at: AT })).toMatch(/reason/);
    expect(eWayCancelBlock(bill(), { reason: '88', at: AT })).toMatch(/reason/);
    EWAY_CANCEL_REASONS.forEach((entry) => expect(eWayCancelBlock(bill(), { reason: entry.code, at: AT })).toBe(''));
    const done = cancelEWayBill(bill(), { reason: '1', remarks: 'Generated twice for the same load', at: AT });
    expect(done.cancelReason).toBe('1');
    expect(eWayCancelBlock(done, { reason: '3', at: AT })).toMatch(/already cancelled/);
  });

  it('warns about the 24-hour rule without silently changing the record', () => {
    const fresh = bill();
    expect(eWayCancelNotice(fresh, hoursAfter(AT, 5))).toBe('');
    expect(eWayCancelNotice(fresh, hoursAfter(AT, 30))).toMatch(/24 hours/);
    // A bill that has already moved goods is not "unused", so the warning does not apply.
    const used = extendEWayBill(fresh, { reason: '1', distanceKm: 100, at: hoursAfter(AT, 2) });
    expect(eWayCancelNotice(used, hoursAfter(AT, 40))).toBe('');
  });
});

describe('consolidated e-way bill sets', () => {
  const two = [
    invoice({ id: 'v1', number: 'SAL/2026-27/0101', ewayBill: bill({ validUntil: '2026-11-14' }) }),
    invoice({
      id: 'v2',
      number: 'SAL/2026-27/0102',
      total: 82000,
      ewayBill: bill({ number: '120034567890124', validUntil: '2026-11-18' }),
    }),
  ];

  it('refuses an empty pick, a bill-less invoice, a cancelled bill and a mixed consignee', () => {
    expect(eWaySetBlock([])).toMatch(/same vehicle/);
    expect(eWaySetBlock([two[0], invoice({ id: 'v3', number: 'SAL/2026-27/0103' })])).toMatch(/no e-way bill/);
    expect(
      eWaySetBlock([two[0], invoice({ id: 'v4', ewayBill: bill({ cancelledAt: AT }) })]),
    ).toMatch(/cancelled e-way bill/);
    expect(
      eWaySetBlock([
        two[0],
        invoice({ id: 'v5', partyGstin: '27AABCM1234K1Z5', ewayBill: bill({ number: '120034567890125' }) }),
      ]),
    ).toMatch(/one consignee/);
    expect(eWaySetBlock(two)).toBe('');
  });

  it('numbers the set with 16 digits and covers its longest member', () => {
    const set = makeEWayBillSet(two, {
      clientId: 'client-0',
      vehicle: 'tn 09 ab 1234',
      from: '2026-11-01',
      to: '2026-11-30',
      at: AT,
    });
    expect(set.number).toMatch(/^12\d{14}$/);
    expect(set.vehicle).toBe('TN09AB1234');
    expect(set.voucherIds).toEqual(['v1', 'v2']);
    expect(set.totalValue).toBe(152800);
    expect(set.validUntil).toBe('2026-11-30');
    expect(set.partyName).toBe('Meridian Traders');
  });

  it('runs to the last member day when that is past the journey window', () => {
    const set = makeEWayBillSet(two, {
      clientId: 'client-0',
      vehicle: 'TN09AB1234',
      from: '2026-11-01',
      to: '2026-11-16',
      at: AT,
    });
    expect(set.validUntil).toBe('2026-11-18');
  });

  it('cancels once, with a reason', () => {
    const set = makeEWayBillSet(two, {
      clientId: 'client-0',
      vehicle: 'TN09AB1234',
      from: '2026-11-01',
      to: '2026-11-30',
      at: AT,
    });
    expect(eWaySetCancelBlock(set, { reason: 'x', at: AT })).toMatch(/reason/);
    const done = cancelEWaySet(set, { reason: '2', at: AT });
    expect(done.cancelledAt).toBe(AT);
    expect(eWaySetCancelBlock(done, { reason: '2', at: AT })).toMatch(/already cancelled/);
  });

  it('labels a reason code the way the portal words it', () => {
    expect(reasonLabel(EWAY_EXTENSION_REASONS, '3')).toMatch(/Natural calamity/);
    expect(reasonLabel(EINVOICE_CANCEL_REASONS, '4')).toMatch(/after e-invoice generation/);
    expect(reasonLabel(EWAY_CANCEL_REASONS, 'zz')).toBe('zz');
  });
});

describe('the compliance actions', () => {
  it('captures an IRN once and refuses an invoice that is not eligible', () => {
    const { client, state } = stateWith(invoice(), invoice({ id: 'v-small', number: 'SAL/02', total: 11800, subtotal: 10000 }));
    const next = reducer(state, {
      type: 'gst/eInvoiceIssue',
      clientId: client.id,
      voucherId: 'vch-e1',
      at: AT,
      actor: 'Owner',
    });
    const stored = next.erpData[client.id].vouchers.find((voucher) => voucher.id === 'vch-e1');
    expect(stored?.einvoice?.irn).toHaveLength(64);
    // print.ts and the older records read `irn`, so the two must agree.
    expect(stored?.irn).toBe(stored?.einvoice?.irn);
    expect(next.erpData[client.id].audit[0]).toMatchObject({
      action: 'e-Invoice generated',
      entity: 'SAL/2026-27/0101',
    });

    expect(
      reducer(next, { type: 'gst/eInvoiceIssue', clientId: client.id, voucherId: 'vch-e1', at: AT, actor: 'Owner' }),
    ).toBe(next);
    expect(
      reducer(state, { type: 'gst/eInvoiceIssue', clientId: client.id, voucherId: 'v-small', at: AT, actor: 'Owner' }),
    ).toBe(state);
  });

  it('cancels an IRN inside the window and refuses one outside it', () => {
    const { client, state } = stateWith(invoice());
    const issued = reducer(state, { type: 'gst/eInvoiceIssue', clientId: client.id, voucherId: 'vch-e1', at: AT, actor: 'Owner' });
    const late = reducer(issued, {
      type: 'gst/eInvoiceCancel',
      clientId: client.id,
      voucherId: 'vch-e1',
      reason: '1',
      at: hoursAfter(AT, 30),
      actor: 'Owner',
    });
    expect(late).toBe(issued);

    const soon = reducer(issued, {
      type: 'gst/eInvoiceCancel',
      clientId: client.id,
      voucherId: 'vch-e1',
      reason: '1',
      remarks: 'HSN transposed',
      at: hoursAfter(AT, 3),
      actor: 'Owner',
    });
    const row = soon.erpData[client.id].vouchers.find((voucher) => voucher.id === 'vch-e1');
    expect(row?.einvoice?.cancelReason).toBe('1');
    expect(row?.einvoice?.cancelRemarks).toBe('HSN transposed');
    expect(soon.erpData[client.id].audit[0].action).toBe('e-Invoice cancelled');
  });

  it('generates a bill from the distance and refuses to overwrite a live one', () => {
    const { client, state } = stateWith(invoice());
    const bad = reducer(state, {
      type: 'gst/ewayBill',
      clientId: client.id,
      voucherId: 'vch-e1',
      vehicle: 'tractor',
      distanceKm: 450,
      at: AT,
      actor: 'Owner',
    });
    expect(bad).toBe(state);

    const next = reducer(state, {
      type: 'gst/ewayBill',
      clientId: client.id,
      voucherId: 'vch-e1',
      vehicle: 'tn 09 ab 1234',
      distanceKm: 450,
      at: AT,
      actor: 'Owner',
    });
    const row = next.erpData[client.id].vouchers.find((voucher) => voucher.id === 'vch-e1');
    expect(row?.ewayBill?.validUntil).toBe('2026-11-15');
    expect(row?.ewayBill?.vehicle).toBe('TN09AB1234');
    expect(next.erpData[client.id].audit[0].detail).toContain('valid to 2026-11-15');

    // The same invoice cannot be issued a second live bill behind the first.
    expect(
      reducer(next, {
        type: 'gst/ewayBill',
        clientId: client.id,
        voucherId: 'vch-e1',
        vehicle: 'KL14CZ9999',
        distanceKm: 900,
        at: AT,
        actor: 'Owner',
      }),
    ).toBe(next);
  });

  it('records a Part II update and refuses one after the bill has lapsed', () => {
    const { client, state } = stateWith(invoice());
    const generated = reducer(state, {
      type: 'gst/ewayBill',
      clientId: client.id,
      voucherId: 'vch-e1',
      vehicle: 'TN09AB1234',
      distanceKm: 450,
      at: AT,
      actor: 'Owner',
    });
    const lapsed = reducer(generated, {
      type: 'gst/ewayExtend',
      clientId: client.id,
      voucherId: 'vch-e1',
      reason: '1',
      distanceKm: 400,
      at: '2026-11-19T09:00:00.000Z',
      actor: 'Owner',
    });
    expect(lapsed).toBe(generated);

    const extended = reducer(generated, {
      type: 'gst/ewayExtend',
      clientId: client.id,
      voucherId: 'vch-e1',
      reason: '4',
      distanceKm: 400,
      at: '2026-11-14T09:00:00.000Z',
      actor: 'Owner',
    });
    const row = extended.erpData[client.id].vouchers.find((voucher) => voucher.id === 'vch-e1');
    expect(row?.ewayBill?.validUntil).toBe('2026-11-17');
    expect(row?.ewayBill?.extensions).toHaveLength(1);
    expect(extended.erpData[client.id].audit[0]).toMatchObject({
      action: 'e-Way bill extended',
      detail: 'Part II Delay in transport · valid to 2026-11-17',
    });
  });

  it('cancels a bill and leaves the invoice standing', () => {
    const { client, state } = stateWith(invoice());
    const generated = reducer(state, {
      type: 'gst/ewayBill',
      clientId: client.id,
      voucherId: 'vch-e1',
      vehicle: 'TN09AB1234',
      distanceKm: 120,
      at: AT,
      actor: 'Owner',
    });
    const cancelled = reducer(generated, {
      type: 'gst/ewayCancel',
      clientId: client.id,
      voucherId: 'vch-e1',
      reason: '2',
      at: AT,
      actor: 'Owner',
    });
    const row = cancelled.erpData[client.id].vouchers.find((voucher) => voucher.id === 'vch-e1');
    expect(row?.ewayBill?.cancelledAt).toBe(AT);
    expect(row?.total).toBe(70800);
    expect(cancelled.erpData[client.id].audit[0].detail).toContain('Cancelled the supply');

    expect(
      reducer(cancelled, {
        type: 'gst/ewayCancel',
        clientId: client.id,
        voucherId: 'vch-e1',
        reason: '2',
        at: AT,
        actor: 'Owner',
      }),
    ).toBe(cancelled);
  });

  it('consolidates a party’s live bills into one set and blocks a mixed pick', () => {
    const { client, state } = stateWith(
      invoice({ id: 'v1', number: 'SAL/01', ewayBill: bill({ validUntil: '2026-11-14' }) }),
      invoice({
        id: 'v2',
        number: 'SAL/02',
        ewayBill: bill({ number: '120034567890124', validUntil: '2026-11-18' }),
      }),
      invoice({ id: 'v3', number: 'SAL/03', partyGstin: '27AABCM1234K1Z5', partyName: 'Cove Hardware' }),
    );
    const mixed = reducer(state, {
      type: 'ewaySet/add',
      clientId: client.id,
      voucherIds: ['v1', 'v2', 'v3'],
      vehicle: 'TN09AB1234',
      from: '2026-11-01',
      to: '2026-11-30',
      at: AT,
      actor: 'Owner',
    });
    expect(mixed).toBe(state);

    const next = reducer(state, {
      type: 'ewaySet/add',
      clientId: client.id,
      voucherIds: ['v1', 'v2'],
      vehicle: 'TN09AB1234',
      from: '2026-11-01',
      to: '2026-11-30',
      at: AT,
      actor: 'Owner',
    });
    const created = next.erpData[client.id].ewaySets;
    expect(created).toHaveLength(1);
    expect(created[0].voucherIds).toEqual(['v1', 'v2']);
    expect(created[0].number).toMatch(/^12\d{14}$/);
    expect(next.erpData[client.id].audit[0].action).toBe('Consolidated e-way bill generated');

    const cancelled = reducer(next, {
      type: 'ewaySet/cancel',
      clientId: client.id,
      setId: created[0].id,
      reason: '1',
      at: AT,
      actor: 'Owner',
    });
    expect(cancelled.erpData[client.id].ewaySets[0].cancelledAt).toBe(AT);
    expect(
      reducer(cancelled, {
        type: 'ewaySet/cancel',
        clientId: client.id,
        setId: created[0].id,
        reason: '1',
        at: AT,
        actor: 'Owner',
      }),
    ).toBe(cancelled);
  });
});

describe('a book written before these documents were modelled', () => {
  it('keeps the four fields it had and makes the new ones safe to read', () => {
    const legacy = {
      vouchers: [{ ...invoice(), ewayBill: bill({ distanceKm: undefined, extensions: undefined }) }],
    };
    const dataset = normalizeDataset(legacy as never, TODAY);
    const stored = dataset.vouchers[0].ewayBill as EWayBill;
    expect(stored.number).toBe('120034567890123');
    expect(stored.extensions).toBeUndefined();
    expect(eWayBillState(stored, '2026-11-14')).toBe('active');
    expect(eWayExtensionBlock(stored, { reason: '1', distanceKm: 300, at: '2026-11-14T09:00:00.000Z' })).toBe('');
  });

  it('starts a company with no sets at all', () => {
    expect(emptyDataset(TODAY).ewaySets).toEqual([]);
    expect(normalizeDataset({}, TODAY).ewaySets).toEqual([]);
  });
});
