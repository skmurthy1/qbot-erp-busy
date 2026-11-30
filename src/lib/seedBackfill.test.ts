import { describe, expect, it } from 'vitest';
import { emptyDataset } from '@/lib/dataset';
import type { ErpDataset } from '@/types/erp';
import { backfillLegacyDataset, createSeedState } from '@/services/seed';

const TODAY = '2026-11-17';

const state = createSeedState(TODAY);
const client = state.clients[0];

function legacyDataset(): ErpDataset {
  return {
    ...emptyDataset(TODAY),
    vouchers: [
      {
        id: 'legacy-v1',
        clientId: client.id,
        number: 'SAL/2026-27/0001',
        type: 'sales',
        date: '2026-11-01',
        partyName: 'Mehta Garments',
        lines: [{ ledgerName: 'Consulting', taxable: 1000, gstRate: 18 }],
        subtotal: 1000,
        cgst: 90,
        sgst: 90,
        igst: 0,
        total: 1180,
        createdAt: '2026-11-01T09:00:00.000Z',
      },
    ],
  };
}

describe('backfillLegacyDataset', () => {
  it('backfills inventory, orders, audit, 2B and a PDC cheque for a pre-inventory workspace', () => {
    const result = backfillLegacyDataset(client, legacyDataset(), TODAY);

    expect(result.stockItems.length).toBeGreaterThan(0);
    expect(result.stockItems.some((item) => item.batchTracking)).toBe(true);
    expect(result.stockItems.some((item) => item.serialTracking)).toBe(true);
    expect(result.employees).toHaveLength(3);
    expect(result.salaryRuns).toHaveLength(1);
    expect(result.orders.map((order) => order.kind)).toEqual(['purchase_order', 'sales_order']);
    expect(result.audit.length).toBeGreaterThan(2);
    expect(result.gstr2b.length).toBeGreaterThan(0);
    expect(result.vouchers).toHaveLength(2);
    const pdc = result.vouchers.find((voucher) => voucher.cheque);
    expect(pdc?.type).toBe('receipt');
    expect(pdc?.cheque?.date).toBe('2026-11-27');
    expect(result.ledgers.length).toBeGreaterThan(0);
  });

  it('does not duplicate masters when the workspace already has them', () => {
    const dataset = backfillLegacyDataset(client, legacyDataset(), TODAY);
    const again = backfillLegacyDataset(client, dataset, TODAY);

    expect(again.stockItems).toHaveLength(dataset.stockItems.length);
    expect(again.orders).toHaveLength(dataset.orders.length);
    expect(again.audit).toHaveLength(dataset.audit.length);
    expect(again.gstr2b).toHaveLength(dataset.gstr2b.length);
  });

  it('ships new seed states with the current schema version', () => {
    expect(state.schemaVersion).toBe(10);
    expect(state.caFirms).toHaveLength(1);
    expect(state.caFirms[0].maxClients).toBe(1000);
    expect(state.caFirmSession).toBeNull();
  });

  it('links the demo CA firm to two client firms with usable logins', () => {
    const firm = state.caFirms[0];
    const managed = state.clients.filter((client) => client.caFirmId === firm.id);
    expect(managed.map((client) => client.id).sort()).toEqual(['cl-anand', 'cl-kiran']);
    expect(managed.every((client) => (client.users ?? []).length > 0)).toBe(true);
  });
});
