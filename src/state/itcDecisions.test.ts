import { describe, expect, it } from 'vitest';
import { createSeedState } from '@/services/seed';
import { normalizeDataset } from '@/lib/dataset';
import {
  fyEndYearOf,
  ITC_DECISION_ACTION,
  IMS_DECISION_ACTION,
  imsStatusFor,
  readImsDecisions,
  readItcDecisions,
  reconcile2b,
} from '@/lib/gstReconcile';
import { reducer } from '@/state/reducer';
import type { ItcDecisionRecord } from '@/types/erp';

/**
 * P-126 / P-128 — the two decision actions on the store.
 *
 * The workbench screen validates too, but the screen is not the only way a decision reaches the
 * dataset: a saved workspace reloads, and an operator can hold a role that the screen forgot to gate.
 * So the rules §29.2 (a real bucket) and §29.4 (a legal, complete consent move) are enforced here as
 * well, and every accepted act leaves both a durable slice row and a prose line in the change log.
 */

const TODAY = '2026-11-30';
const seeded = createSeedState(TODAY);
const client = seeded.clients[0];
const base = seeded.erpData[client.id];

const DOC = `${'29AABCA1234F1Z5'}/INV012026`;

function itcAction(over: Partial<ItcDecisionRecord> = {}) {
  return {
    type: 'itc/decide' as const,
    clientId: client.id,
    actor: 'CA Meera',
    decision: {
      period: '2026-10',
      docRef: DOC,
      bucket: 'value_mismatch' as const,
      actionTaken: 'Asked the supplier to file GSTR-1A',
      ...over,
    },
  };
}

function imsAction(over: Record<string, unknown> = {}) {
  return {
    type: 'ims/decide' as const,
    clientId: client.id,
    actor: 'CA Meera',
    decision: {
      direction: 'buyer' as const,
      docRef: DOC,
      action: 'accept' as const,
      note: 'Checked against the goods received note',
      ...over,
    },
  };
}

const decide = (action: ReturnType<typeof itcAction> | ReturnType<typeof imsAction>) =>
  reducer(seeded, action as never);

describe('reducer: itc/decide', () => {
  it('stores the decision and writes the same act to the change log as a sentence', () => {
    const next = decide(itcAction());
    const dataset = next.erpData[client.id];
    expect(dataset.itcDecisions).toHaveLength(1);
    expect(dataset.itcDecisions?.[0]).toMatchObject({
      period: '2026-10',
      docRef: DOC,
      bucket: 'value_mismatch',
      decidedBy: 'CA Meera',
      actionTaken: 'Asked the supplier to file GSTR-1A',
    });
    expect(dataset.itcDecisions?.[0].decidedAt).toBeTruthy();
    expect(dataset.audit[0]).toMatchObject({
      action: ITC_DECISION_ACTION,
      entity: `2b 2026-10/${DOC}`,
      actor: 'CA Meera',
    });
    // Prose, like every other trail row in this app — and it names the bucket by its §29.2 heading.
    expect(dataset.audit[0].detail).toBe(
      `2026-10 · ${DOC} · bucket Value mismatch · action: Asked the supplier to file GSTR-1A`,
    );
    expect(dataset.audit[0].detail).not.toMatch(/^\{/);
  });

  it('falls back to the workspace owner when no actor is handed over', () => {
    const action = itcAction();
    delete (action as { actor?: string }).actor;
    const dataset = reducer(seeded, action as never).erpData[client.id];
    expect(dataset.itcDecisions?.[0].decidedBy).toBe('Owner');
    expect(dataset.audit[0].actor).toBe('Owner');
  });

  it('refuses a bucket the engine does not know, and a decision with nothing to hang it on', () => {
    expect(decide(itcAction({ bucket: 'ghost' as never }))).toBe(seeded);
    expect(decide(itcAction({ docRef: '   ' }))).toBe(seeded);
    expect(decide(itcAction({ period: '' }))).toBe(seeded);
    expect(base.itcDecisions ?? []).toHaveLength(0);
  });

  it('appends instead of overwriting, so the amendment story survives', () => {
    const once = reducer(seeded, itcAction() as never);
    const twice = reducer(once, itcAction({ actionTaken: 'Supplier filed 1A; credit claimed' }) as never);
    const dataset = twice.erpData[client.id];
    expect(dataset.itcDecisions).toHaveLength(2);
    expect(dataset.audit.filter((row) => row.action === ITC_DECISION_ACTION)).toHaveLength(2);
    const live = readItcDecisions(dataset, '2026-10');
    expect(live).toHaveLength(1);
    expect(live[0].actionTaken).toBe('Supplier filed 1A; credit claimed');
  });

  it('keeps a time-bar override approver on the row and in the trail', () => {
    const dataset = decide(
      itcAction({
        bucket: 'time_barred',
        actionTaken: 'Written off in the ledger',
        overrideApprover: 'Partner Ravi',
        overrideReason: 'section 16(4) relief claimed',
        toleranceUsed: 'one_rupee',
        journalId: 'vch-rev-1',
      }),
    ).erpData[client.id];
    expect(dataset.itcDecisions?.[0].overrideApprover).toBe('Partner Ravi');
    expect(dataset.audit[0].detail).toContain('bucket Time-barred (s.16(4))');
    expect(dataset.audit[0].detail).toContain('override approved by Partner Ravi — section 16(4) relief claimed');
    expect(dataset.audit[0].detail).toContain('reversal journal vch-rev-1');
  });

  it('survives a save/reload round-trip, and drops a row the shape check cannot read', () => {
    const dataset = decide(itcAction()).erpData[client.id];
    const reloaded = normalizeDataset(dataset);
    expect(reloaded.itcDecisions).toHaveLength(1);
    expect(reloaded.itcDecisions?.[0].docRef).toBe(DOC);
    const damaged = normalizeDataset({
      ...dataset,
      itcDecisions: [{ period: '2026-10', docRef: 7, bucket: 'matched' } as unknown as ItcDecisionRecord],
    });
    expect(damaged.itcDecisions).toHaveLength(0);
  });

  it('feeds the board back through the store: a decided row reports its owner', () => {
    const dataset = decide(
      itcAction({ docRef: `${'29AABCA1234F1Z5'}/INV01`, actionTaken: 'Chased the supplier' }),
    ).erpData[client.id];
    const board = reconcile2b(
      {
        ...dataset,
        gstr2b: [
          {
            id: 'e1',
            supplierName: 'Acme Industrial Supplies',
            supplierGstin: '29AABCA1234F1Z5',
            invoiceNumber: 'INV-01',
            date: '2026-10-04',
            taxable: 1000,
            cgst: 90,
            sgst: 90,
            igst: 0,
            matched: false,
          },
        ],
      },
      {
        period: '2026-10',
        from: '2026-10-01',
        to: '2026-10-31',
        asOf: TODAY,
        fyEndYear: fyEndYearOf('2026-10-31'),
      },
    );
    expect(board.rows[0].docRef).toBe('29AABCA1234F1Z5/INV01');
    expect(board.rows[0].owner).toBe('CA Meera');
    expect(board.rows[0].ownerSource).toBe('decision');
    expect(board.rows[0].actionTaken).toBe('Chased the supplier');
  });
});

describe('reducer: ims/decide', () => {
  it('records a consent decision and the sentence that explains it', () => {
    const dataset = decide(imsAction()).erpData[client.id];
    expect(dataset.imsDecisions).toHaveLength(1);
    expect(dataset.imsDecisions?.[0]).toMatchObject({ direction: 'buyer', docRef: DOC, action: 'accept', decidedBy: 'CA Meera' });
    expect(dataset.audit[0]).toMatchObject({
      action: IMS_DECISION_ACTION,
      entity: `ims_decision buyer/${DOC}`,
      actor: 'CA Meera',
    });
    expect(dataset.audit[0].detail).toContain('Buyer');
    expect(dataset.audit[0].detail).toContain('IMS Accepted');
    expect(dataset.audit[0].detail).not.toMatch(/^\{/);
    expect(imsStatusFor(dataset, 'buyer', DOC)).toBe('accepted');
  });

  it('refuses an incomplete reject: §29.4 line 2886 wants the code and the words', () => {
    expect(decide(imsAction({ action: 'reject' }))).toBe(seeded);
    expect(decide(imsAction({ action: 'reject', reasonCode: 'duplicate', note: '  ' }))).toBe(seeded);
    expect(decide(imsAction({ action: 'reject', reasonCode: 'made_up', note: 'Why' }))).toBe(seeded);
    const ok = decide(imsAction({ action: 'reject', reasonCode: 'duplicate', note: 'Billed twice' }));
    expect(ok).not.toBe(seeded);
    expect(ok.erpData[client.id].imsDecisions?.[0].action).toBe('reject');
  });

  it('refuses a partly acceptance with no value, and accepts one with it (§29.4 line 2887)', () => {
    expect(decide(imsAction({ action: 'partly' }))).toBe(seeded);
    const dataset = decide(imsAction({ action: 'partly', valueAccepted: 4200 })).erpData[client.id];
    expect(imsStatusFor(dataset, 'buyer', DOC)).toBe('partly');
    expect(dataset.audit[0].detail).toContain('value accepted ₹4200.00');
  });

  it('refuses a move the state machine does not allow, and keeps the earlier consent', () => {
    const once = decide(imsAction());
    // accepted → accepted is not a transition; a second accept changes nothing and writes nothing.
    expect(reducer(once, imsAction() as never)).toBe(once);
    const dataset = reducer(once, imsAction({ action: 'hold', note: 'Waited for the amendment' }) as never)
      .erpData[client.id];
    // accepted → hold is not allowed either, so the slice still holds one row.
    expect(dataset.imsDecisions).toHaveLength(1);
    expect(imsStatusFor(dataset, 'buyer', DOC)).toBe('accepted');
    const rejected = reducer(once, imsAction({ action: 'reject', reasonCode: 'rate_dispute', note: 'Rate changed' }) as never)
      .erpData[client.id];
    expect(rejected.imsDecisions).toHaveLength(2);
    expect(imsStatusFor(rejected, 'buyer', DOC)).toBe('rejected');
  });

  it('tracks the two sides of one document separately', () => {
    const buyer = decide(imsAction());
    const both = reducer(buyer, imsAction({ direction: 'supplier', action: 'reject', reasonCode: 'already_booked', note: 'Booked in April' }) as never)
      .erpData[client.id];
    expect(readImsDecisions(both)).toHaveLength(2);
    expect(imsStatusFor(both, 'buyer', DOC)).toBe('accepted');
    expect(imsStatusFor(both, 'supplier', DOC)).toBe('rejected');
  });

  it('refuses an empty document reference rather than storing an orphan', () => {
    expect(decide(imsAction({ docRef: '  ' }))).toBe(seeded);
  });
});
