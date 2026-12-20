import { describe, expect, it } from 'vitest';
import { reducer } from '@/state/reducer';
import { hydrate } from '@/services/storage';
import { createSeedState } from '@/services/seed';
import { trialBalance } from '@/lib/accounts';
import {
  VOUCHER_META,
  VOUCHER_ORDER,
} from '@/lib/constants';
import {
  activeVouchers,
  datasetLedgersFor,
  defaultConfig,
  defaultFeatures,
  defaultPeriodLock,
  emptyDataset,
  isPostingVoucher,
  normalizeDataset,
  visibleVouchers,
} from '@/lib/dataset';
import { financialYearLabel } from '@/lib/date';
import { credentialOpens } from '@/lib/cafirm';
import { looksLikeDigest, verifyCredential } from '@/lib/credentials';
import { rateOn, realisationReport, revaluationReport } from '@/lib/fx';
import { voucherToLedgerEntries } from '@/lib/gst';
import type { ISODate } from '@/types/admin';
import type { ErpDataset, FixedAsset, Voucher } from '@/types/erp';

const TODAY = '2026-11-17';
const FOUNDATION_KEYS = [
  'costCentres',
  'budgets',
  'fixedAssets',
  'tdsChallans',
  'interestSchemes',
  'features',
  'config',
  'periodLock',
] as const;

const state = createSeedState(TODAY);
const client = state.clients[0];
const seeded = state.erpData[client.id];

/** Strip every schema-9 slice so the payload looks exactly like v8 storage. */
function stripFoundation(dataset: ErpDataset): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(dataset)) as Record<string, unknown>;
  for (const key of FOUNDATION_KEYS) delete clone[key];
  return clone;
}

function v8Payload(): Parameters<typeof hydrate>[0] {
  return {
    ...JSON.parse(JSON.stringify(state)),
    schemaVersion: 8,
    erpData: Object.fromEntries(
      Object.entries(state.erpData).map(([id, dataset]) => [id, stripFoundation(dataset)]),
    ),
  } as Parameters<typeof hydrate>[0];
}

function ledgerWeight(dataset: ErpDataset): number {
  return Math.round(
    dataset.ledgers.reduce((sum, entry) => sum + entry.debit + entry.credit, 0) * 100,
  );
}

function postedSales(dataset: ErpDataset): Voucher {
  const target = dataset.vouchers.find(
    (voucher) => voucher.type === 'sales' && dataset.ledgers.some((entry) => entry.voucherId === voucher.id),
  );
  if (!target) throw new Error('the seeded workspace has no posted sales voucher');
  return target;
}

describe('schema-9 foundation defaults', () => {
  it('normalizes a v8-shaped payload into complete slices', () => {
    const legacy = stripFoundation(seeded) as Partial<ErpDataset>;
    const result = normalizeDataset(legacy, TODAY);

    expect(result.costCentres).toEqual([]);
    expect(result.budgets).toEqual([]);
    expect(result.fixedAssets).toEqual([]);
    expect(result.tdsChallans).toEqual([]);
    expect(result.interestSchemes).toEqual([]);
    expect(result.features).toEqual(defaultFeatures());
    expect(result.config).toEqual(defaultConfig());
    expect(result.periodLock).toEqual(defaultPeriodLock());
  });

  it('keeps stored switches while backfilling the missing ones', () => {
    const partial = { features: { tds: false } } as unknown as Partial<ErpDataset>;
    const result = normalizeDataset(partial, TODAY);

    expect(result.features.tds).toBe(false);
    expect(result.features.gst).toBe(true);
    // eInvoice stays the documented off-switch. multiCurrency flipped to on with P-188 because the
    // demo books now carry a dollar bill and its settlement, and budgets with P-185 because the
    // request-and-release control behind the switch now exists.
    expect(result.features.eInvoice).toBe(false);
    expect(result.features.multiCurrency).toBe(true);
    expect(result.features.budgets).toBe(true);
    // P-188 — a payload written before the currency tables gets the catalogue and an
    // opening rate curve, so the voucher screen can offer a currency on the first run.
    expect(result.currencies.map((currency) => currency.code)).toContain('USD');
    expect(result.fxRates.filter((point) => point.code === 'USD').length).toBeGreaterThan(0);
  });

  it('infers a lifecycle status for vouchers written before it existed', () => {
    const raw = {
      vouchers: [
        { id: 'v1', type: 'sales', partyName: 'Mehta Garments', subtotal: 1000, total: 1180 },
        { id: 'v2', type: 'quotation', partyName: 'Anand Pharma', subtotal: 500, total: 590 },
        { id: 'v3', type: 'sales', posting: false, partyName: 'Kiran Textiles', subtotal: 800, total: 944 },
      ],
    } as unknown as Partial<ErpDataset>;

    const result = normalizeDataset(raw, TODAY);
    expect(result.vouchers.map((voucher) => voucher.status)).toEqual([
      'posted',
      'draft',
      'draft',
    ]);
    // Only the posted sales voucher survives into the regenerated books.
    const rows = datasetLedgersFor(result);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.voucherId === 'v1')).toBe(true);
  });

  it('ships emptyDataset with every new slice present', () => {
    const fresh = emptyDataset(TODAY);
    for (const key of FOUNDATION_KEYS) {
      expect(fresh).toHaveProperty(key);
    }
    expect(activeVouchers(fresh)).toEqual([]);
  });
});

describe('optional voucher (P-061)', () => {
  const sale = (over: Partial<Voucher>): Voucher => ({
    id: 'v-opt',
    clientId: client.id,
    number: 'INV/OPT/0001',
    type: 'sales',
    date: TODAY as ISODate,
    partyName: 'Kiran Textiles',
    lines: [{ ledgerName: 'Sales-Kiran', taxable: 1000, gstRate: 18 }],
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: `${TODAY}T10:00:00.000Z`,
    status: 'posted',
    ...over,
  });

  it('stays out of the book maths while the day book can still see it', () => {
    const ds: ErpDataset = {
      ...emptyDataset(TODAY),
      vouchers: [sale({ optional: true }), sale({ id: 'v-real', number: 'INV/9002' })],
    };
    expect(ds.vouchers).toHaveLength(2);
    expect(activeVouchers(ds).map((voucher) => voucher.id)).toEqual(['v-real']);
    expect(visibleVouchers(ds).map((voucher) => voucher.id)).toEqual(['v-opt', 'v-real']);
    expect(datasetLedgersFor(ds).every((row) => row.voucherId === 'v-real')).toBe(true);
    expect(datasetLedgersFor(ds).length).toBeGreaterThan(0);
    expect(voucherToLedgerEntries(ds.vouchers[0], ds.accounts)).toEqual([]);
  });

  it('posts nothing through the reducer and never reaches a party balance', () => {
    const entry = sale({ id: 'v-reducer', optional: true });
    const next = reducer(state, {
      type: 'voucher/create',
      clientId: client.id,
      voucher: entry,
      entries: voucherToLedgerEntries(entry, seeded.accounts),
      actor: 'Owner',
    });
    const after = next.erpData[client.id];
    expect(after.vouchers.some((voucher) => voucher.id === 'v-reducer' && voucher.optional)).toBe(true);
    expect(after.ledgers.filter((row) => row.voucherId === 'v-reducer')).toEqual([]);
    expect(activeVouchers(after).some((voucher) => voucher.id === 'v-reducer')).toBe(false);
    expect(visibleVouchers(after).some((voucher) => voucher.id === 'v-reducer')).toBe(true);
  });
});

describe('storage migration to schema 10', () => {
  it('hydrates a v8 payload with populated slices and version 10', () => {
    const hydrated = hydrate(v8Payload());

    expect(hydrated).not.toBeNull();
    expect(hydrated?.schemaVersion).toBe(10);
    for (const [clientId, dataset] of Object.entries(hydrated?.erpData ?? {})) {
      const migrated = dataset as ErpDataset;
      expect(migrated.features, clientId).toEqual(defaultFeatures());
      expect(migrated.config, clientId).toEqual(defaultConfig());
      expect(migrated.periodLock, clientId).toEqual(defaultPeriodLock());
      for (const key of ['costCentres', 'budgets', 'fixedAssets', 'tdsChallans', 'interestSchemes']) {
        expect(Array.isArray(migrated[key as keyof ErpDataset]), `${clientId}.${key}`).toBe(true);
      }
    }
  });

  it('accepts source versions 1 through 10 and rejects anything else', () => {
    for (const version of [1, 3, 6, 7, 8, 9, 10]) {
      const hydrated = hydrate({ ...v8Payload(), schemaVersion: version });
      expect(hydrated?.schemaVersion, `v${version}`).toBe(10);
    }
    expect(hydrate({ ...v8Payload(), schemaVersion: 0 })).toBeNull();
    expect(hydrate({ ...v8Payload(), schemaVersion: 11 })).toBeNull();
  });

  // J-3 — the row the parity register actually asks for: an install that has been running for months
  // with clear-text passwords in localStorage must stop carrying them the first time it is opened,
  // and the digest left behind must still open the account.
  it('digests every clear-text credential an older payload left in storage', () => {
    const legacy = v8Payload() as unknown as {
      clients: Record<string, unknown>[];
      caFirms: Record<string, unknown>[];
      settings: Record<string, unknown>;
    };
    const first = legacy.clients[0];
    first.credentials = {
      portalId: 'NX-LEGACY',
      dbName: 'nx_legacy',
      password: 'Legacy@26',
    };
    first.users = [{ id: 'u-legacy', name: 'Legacy user', loginId: 'LEGACY-01', password: 'Person@26' }];
    legacy.caFirms = [
      { id: 'cf-legacy', name: 'Legacy & Co', loginId: 'LEGACY-CA', password: 'Firm@26' },
    ];
    legacy.settings = { ...legacy.settings, adminPin: '4821' };
    // A pre-10 install carried the PIN in clear text and no digest at all; drop the seed's digest so
    // the migration has something to convert (sealing prefers an existing digest over re-minting).
    delete (legacy.settings as Record<string, unknown>).adminPinDigest;

    const hydrated = hydrate(legacy as unknown as Parameters<typeof hydrate>[0]);
    expect(hydrated).not.toBeNull();

    const client = hydrated?.clients[0];
    const credentials = client?.credentials as unknown as Record<string, unknown>;
    expect(credentials.password, 'clear text left in state').toBeUndefined();
    expect(looksLikeDigest(credentials.passwordDigest)).toBe(true);
    expect(verifyCredential('Legacy@26', credentials.passwordDigest as string)).toBe(true);
    expect(verifyCredential('Legacy@26', 'nx1$2048$ffffffff$000000000000000000000000')).toBe(false);
    // A digest is not a password, so the stored value cannot be pasted back into the sign-in box.
    expect(credentialOpens(client?.credentials, credentials.passwordDigest as string)).toBe(false);

    const user = (client?.users ?? [])[0] as unknown as Record<string, unknown>;
    expect(user.password).toBeUndefined();
    expect(credentialOpens(client?.users?.[0], 'Person@26')).toBe(true);

    const firm = (hydrated?.caFirms ?? [])[0] as unknown as Record<string, unknown>;
    expect(firm.password).toBeUndefined();
    expect(verifyCredential('Firm@26', firm.passwordDigest as string)).toBe(true);

    const settings = hydrated?.settings as unknown as Record<string, unknown>;
    expect(settings.adminPin).toBeUndefined();
    expect(verifyCredential('4821', settings.adminPinDigest as string)).toBe(true);

    // Sealing is idempotent: writing the sealed state back and loading it again changes nothing, so
    // the digest a live installation carries cannot be silently re-minted on every refresh.
    const again = hydrate(JSON.parse(JSON.stringify(hydrated)) as Parameters<typeof hydrate>[0]);
    expect(again?.clients[0].credentials.passwordDigest).toBe(credentials.passwordDigest);
    expect((again?.settings as unknown as Record<string, unknown>).adminPinDigest).toBe(
      settings.adminPinDigest,
    );
  });

  it('ships the seed state on the current schema version', () => {
    expect(state.schemaVersion).toBe(10);
    expect(seeded.costCentres.length).toBeGreaterThan(0);
    expect(seeded.budgets).toHaveLength(1);
    expect(seeded.fixedAssets).toHaveLength(1);
    expect(seeded.fixedAssets[0].depreciation).toHaveLength(2);
    expect(seeded.tdsChallans).toHaveLength(1);
    expect(seeded.interestSchemes.map((scheme) => scheme.name)).toContain(
      'Overdue receivables 18% simple',
    );
  });
});

describe('voucher lifecycle actions', () => {
  it('deletes a voucher as a tombstone and keeps the trial balance netting to zero', () => {
    const target = postedSales(seeded);
    const before = trialBalance(seeded, TODAY);

    const next = reducer(state, {
      type: 'voucher/delete',
      clientId: client.id,
      voucherId: target.id,
      reason: 'Keyed twice',
    });
    const dataset = next.erpData[client.id];

    const tombstone = dataset.vouchers.find((voucher) => voucher.id === target.id);
    expect(tombstone?.deleted).toBe(true);
    expect(tombstone?.deleteReason).toBe('Keyed twice');
    expect(tombstone?.status).toBe('unposted');
    expect((tombstone?.history ?? []).some((entry) => entry.action === 'deleted')).toBe(true);
    expect(dataset.vouchers.some((voucher) => voucher.id === target.id)).toBe(true);
    expect(activeVouchers(dataset).some((voucher) => voucher.id === target.id)).toBe(false);
    expect(dataset.ledgers.filter((entry) => entry.voucherId === target.id)).toHaveLength(0);

    const after = trialBalance(dataset, TODAY);
    expect(after.debitTotal).toBeCloseTo(after.creditTotal, 2);
    expect(after.difference).toBe(0);
    expect(before.difference).toBe(0);
    expect(dataset.audit[0].action).toBe('Voucher deleted');
    expect(dataset.audit[0].actor).toBe('Owner');
  });

  it('round-trips the ledger total through unpost and post', () => {
    const target = postedSales(seeded);
    const entries = seeded.ledgers.filter((entry) => entry.voucherId === target.id);
    const start = ledgerWeight(seeded);

    const unposted = reducer(state, {
      type: 'voucher/unpost',
      clientId: client.id,
      voucherId: target.id,
    }).erpData[client.id];
    expect(unposted.vouchers.find((voucher) => voucher.id === target.id)?.status).toBe('unposted');
    expect(unposted.ledgers.filter((entry) => entry.voucherId === target.id)).toHaveLength(0);
    expect(ledgerWeight(unposted)).toBe(start - ledgerWeight({ ...seeded, ledgers: entries }));

    const reposted = reducer(
      { ...state, erpData: { ...state.erpData, [client.id]: unposted } },
      { type: 'voucher/post', clientId: client.id, voucherId: target.id },
    ).erpData[client.id];

    expect(reposted.vouchers.find((voucher) => voucher.id === target.id)?.status).toBe('posted');
    expect(ledgerWeight(reposted)).toBe(start);
    expect(reposted.ledgers.filter((entry) => entry.voucherId === target.id)).toHaveLength(
      entries.length,
    );
  });

  it('a draft saved without posting rights reaches the ledger when posted', () => {
    const target = postedSales(seeded);
    const draft: Voucher = { ...target, id: 'v-draft-operator', status: 'draft', posting: false };
    const draftDataset: ErpDataset = { ...seeded, vouchers: [...seeded.vouchers, draft] };
    const draftState = {
      ...state,
      erpData: { ...state.erpData, [client.id]: draftDataset },
    };

    const posted = reducer(draftState, {
      type: 'voucher/post',
      clientId: client.id,
      voucherId: draft.id,
    }).erpData[client.id];

    const stored = posted.vouchers.find((voucher) => voucher.id === draft.id);
    expect(stored?.status).toBe('posted');
    expect(stored?.posting).toBe(true);
    expect(posted.ledgers.filter((entry) => entry.voucherId === draft.id).length).toBeGreaterThan(0);
  });

  it('routes rejection out of the books and approval back into them', () => {
    const target = postedSales(seeded);
    const entries = seeded.ledgers.filter((entry) => entry.voucherId === target.id);
    const start = ledgerWeight(seeded);

    const rejected = reducer(state, {
      type: 'voucher/reject',
      clientId: client.id,
      voucherId: target.id,
      by: 'CA firm',
      comment: 'Tax invoice missing the HSN column',
    }).erpData[client.id];

    const rejectedVoucher = rejected.vouchers.find((voucher) => voucher.id === target.id);
    expect(rejectedVoucher?.status).toBe('draft');
    expect(rejectedVoucher?.approval?.decision).toBe('rejected');
    expect(rejectedVoucher?.approval?.comment).toBe('Tax invoice missing the HSN column');
    expect(ledgerWeight(rejected)).toBe(start - ledgerWeight({ ...seeded, ledgers: entries }));
    expect(rejected.ledgers.filter((entry) => entry.voucherId === target.id)).toHaveLength(0);

    const approved = reducer(
      { ...state, erpData: { ...state.erpData, [client.id]: rejected } },
      { type: 'voucher/approve', clientId: client.id, voucherId: target.id, by: 'CA firm' },
    ).erpData[client.id];

    const approvedVoucher = approved.vouchers.find((voucher) => voucher.id === target.id);
    expect(approvedVoucher?.status).toBe('posted');
    expect(approvedVoucher?.approval?.decision).toBe('approved');
    expect(ledgerWeight(approved)).toBe(start);
    expect(approved.audit[0].action).toBe('Voucher approved');
  });

  it('keeps the maker on the approval record when a voucher is submitted', () => {
    const target = postedSales(seeded);
    const submitted = reducer(state, {
      type: 'voucher/alter',
      clientId: client.id,
      voucher: { ...target, status: 'approval' },
      actor: 'Meena Maker',
      submission: true,
    }).erpData[client.id];

    const stored = submitted.vouchers.find((voucher) => voucher.id === target.id);
    expect(stored?.status).toBe('approval');
    expect(stored?.approval?.requestedBy).toBe('Meena Maker');
    expect(stored?.approval?.decision).toBeUndefined();

    const approved = reducer(
      { ...state, erpData: { ...state.erpData, [client.id]: submitted } },
      {
        type: 'voucher/approve',
        clientId: client.id,
        voucherId: target.id,
        by: 'Ravi Checker',
        actor: 'Ravi Checker',
      },
    ).erpData[client.id];

    expect(approved.vouchers.find((voucher) => voucher.id === target.id)?.approval).toMatchObject({
      requestedBy: 'Meena Maker',
      decidedBy: 'Ravi Checker',
      decision: 'approved',
    });
    expect(approved.audit[0]).toMatchObject({ action: 'Voucher approved', actor: 'Ravi Checker' });
  });

  it('alters a voucher in place, records the history and stamps the touched masters', () => {
    const target = postedSales(seeded);
    const altered: Voucher = { ...target, total: roundUp(target.total), subtotal: roundUp(target.subtotal) };

    const dataset = reducer(state, {
      type: 'voucher/alter',
      clientId: client.id,
      voucher: altered,
      actor: 'Book keeper',
    }).erpData[client.id];

    const stored = dataset.vouchers.find((voucher) => voucher.id === target.id);
    expect(stored?.total).toBe(altered.total);
    expect(
      (stored?.history ?? []).some(
        (entry) => entry.action === 'altered' && entry.by === 'Book keeper',
      ),
    ).toBe(true);
    expect(dataset.audit[0].action).toBe('Voucher altered');
    expect(dataset.audit[0].actor).toBe('Book keeper');
    for (const line of altered.lines) {
      const master = dataset.accounts.find(
        (account) => account.name.toLowerCase() === line.ledgerName.toLowerCase(),
      );
      if (master && !master.isSystem) {
        expect(master.lastAlteredBy).toBe('Book keeper');
        expect(master.lastAlteredAt).toBeTruthy();
      }
    }
  });

  it('never lets the regenerated ledger disagree with the vouchers', () => {
    const dataset = reducer(state, {
      type: 'voucher/delete',
      clientId: client.id,
      voucherId: postedSales(seeded).id,
      reason: 'Duplicate',
    }).erpData[client.id];

    expect(dataset.ledgers).toEqual(datasetLedgersFor(dataset));
  });
});

describe('foundation masters and switches', () => {
  it('creates and deletes a cost centre with an audit entry', () => {
    const created = reducer(state, {
      type: 'costcentre/create',
      clientId: client.id,
      centre: { id: 'cc-projects', name: 'Projects' },
    }).erpData[client.id];
    expect(created.costCentres.map((centre) => centre.name)).toContain('Projects');
    expect(created.audit[0].action).toBe('Cost centre created');
    expect(created.audit[0].actor).toBe('Owner');

    const deleted = reducer(
      { ...state, erpData: { ...state.erpData, [client.id]: created } },
      { type: 'costcentre/delete', clientId: client.id, costCentreId: 'cc-projects' },
    ).erpData[client.id];
    expect(deleted.costCentres.some((centre) => centre.id === 'cc-projects')).toBe(false);
    expect(deleted.audit[0].action).toBe('Cost centre deleted');
  });

  it('rejects a duplicate cost centre name without touching the audit trail', () => {
    const next = reducer(state, {
      type: 'costcentre/create',
      clientId: client.id,
      centre: { id: 'cc-dup', name: 'retail counter' },
    });
    expect(next).toBe(state);
  });

  it('posts depreciation as a balanced journal voucher', () => {
    const asset: FixedAsset = {
      id: 'fa-laptop',
      name: 'Design studio laptop',
      category: 'Computers',
      purchaseDate: '2026-04-01',
      cost: 120000,
      salvageValue: 20000,
      usefulYears: 4,
      method: 'slm',
      block: 'Computers',
      depreciation: [],
      ledgerName: 'Computers',
    };

    const withAsset = reducer(state, {
      type: 'asset/create',
      clientId: client.id,
      asset,
    }).erpData[client.id];

    const year = `FY ${financialYearLabel(TODAY)}`;
    const dataset = reducer(
      { ...state, erpData: { ...state.erpData, [client.id]: withAsset } },
      { type: 'asset/depreciate', clientId: client.id, assetId: 'fa-laptop', year },
    ).erpData[client.id];

    const stored = dataset.fixedAssets.find((entry) => entry.id === 'fa-laptop');
    expect(stored?.depreciation).toHaveLength(1);
    expect(stored?.depreciation[0].charge).toBe(25000);
    expect(stored?.depreciation[0].closing).toBe(95000);
    expect(stored?.depreciation[0].posted).toBe(true);

    const voucher = dataset.vouchers[dataset.vouchers.length - 1];
    expect(voucher.type).toBe('journal');
    expect(voucher.total).toBe(25000);
    const entries = dataset.ledgers.filter((entry) => entry.voucherId === voucher.id);
    expect(entries.reduce((sum, entry) => sum + entry.debit, 0)).toBe(25000);
    expect(entries.reduce((sum, entry) => sum + entry.credit, 0)).toBe(25000);
    expect(datasetLedgersFor(dataset)).toEqual(dataset.ledgers);
  });

  it('refuses to charge the same depreciation year twice', () => {
    const dataset = reducer(state, {
      type: 'asset/depreciate',
      clientId: client.id,
      assetId: 'fa-fixture',
      year: financialYearLabel(TODAY),
    });
    expect(dataset).toBe(state);
  });

  it('adds a TDS challan and an interest scheme', () => {
    const withChallan = reducer(state, {
      type: 'tds/challan-add',
      clientId: client.id,
      challan: {
        id: 'tds-194c',
        bsr: '050912001',
        cin: '05091200100987654',
        depositDate: TODAY,
        head: '194C - Contracts',
        quarter: 'Q3',
        amount: 15000,
      },
    }).erpData[client.id];
    expect(withChallan.tdsChallans[0].cin).toBe('05091200100987654');
    expect(withChallan.audit[0].action).toBe('TDS challan added');

    const withScheme = reducer(
      { ...state, erpData: { ...state.erpData, [client.id]: withChallan } },
      {
        type: 'interest/createScheme',
        clientId: client.id,
        scheme: {
          id: 'is-bank-od',
          name: 'Bank OD 12% monthly',
          mode: 'compound',
          rate: 12,
          basis: 360,
          rounding: 'monthly',
          appliesTo: 'payable',
          minDueDays: 15,
        },
      },
    ).erpData[client.id];
    expect(withScheme.interestSchemes.map((scheme) => scheme.name)).toContain('Bank OD 12% monthly');
  });

  it('stores F11 switches, F12 configuration and the period lock per workspace', () => {
    const features = reducer(state, {
      type: 'features/set',
      clientId: client.id,
      patch: { eInvoice: true, budgets: true },
    }).erpData[client.id];
    expect(features.features.eInvoice).toBe(true);
    expect(features.features.budgets).toBe(true);
    expect(features.features.gst).toBe(true);
    expect(features.audit[0].detail).toContain('eInvoice on');

    const config = reducer(state, {
      type: 'config/set',
      clientId: client.id,
      patch: { numbering: 'manual', printCopies: 3 },
    }).erpData[client.id];
    expect(config.config.numbering).toBe('manual');
    expect(config.config.printCopies).toBe(3);
    expect(config.config.entryMode).toBe(defaultConfig().entryMode);

    const locked = reducer(state, {
      type: 'period/lock',
      clientId: client.id,
      lock: { mode: 'periodic', tillDate: TODAY },
    }).erpData[client.id];
    expect(locked.periodLock).toEqual({ mode: 'periodic', tillDate: TODAY });
    expect(locked.audit[0].action).toBe('Period lock changed');

    const lockedState = { ...state, erpData: { ...state.erpData, [client.id]: locked } };
    expect(
      reducer(lockedState, {
        type: 'period/lock',
        clientId: client.id,
        lock: { mode: 'periodic', tillDate: TODAY },
      }),
    ).toBe(lockedState);
  });

  it('preserves statutory master attributes through account/update', () => {
    const master = seeded.accounts.find((entry) => entry.name === 'Mehta Garments');
    if (!master) throw new Error('the seeded workspace is missing the Mehta Garments master');
    const account = {
      ...master,
      creditLimit: 250000,
      billwise: true,
      addresses: [
        {
          id: 'addr-1',
          kind: 'billing' as const,
          line1: 'Plot 12, FC Road',
          stateCode: '27',
        },
      ],
    };

    const dataset = reducer(state, {
      type: 'account/update',
      clientId: client.id,
      account,
      actor: 'Owner',
    }).erpData[client.id];

    const stored = dataset.accounts.find((entry) => entry.id === account.id);
    expect(stored?.creditLimit).toBe(250000);
    expect(stored?.billwise).toBe(true);
    expect(stored?.addresses).toHaveLength(1);
    expect(stored?.lastAlteredBy).toBe('Owner');
    expect(stored?.lastAlteredAt).toBeTruthy();
  });
});

describe('currency actions', () => {
  it('publishes a standard rate, replaces the same date and keeps the curve in order', () => {
    const published = reducer(state, {
      type: 'fx/rate',
      clientId: client.id,
      code: 'usd',
      date: TODAY,
      rate: 85.5,
    });
    const dataset = published.erpData[client.id];
    const onThisDate = dataset.fxRates.filter((point) => point.code === 'USD' && point.date === TODAY);

    // The seed already carries a USD point for today, so a correction must overwrite
    // it instead of leaving two rates for one date.
    expect(onThisDate).toEqual([{ code: 'USD', date: TODAY, rate: 85.5 }]);
    expect(dataset.fxRates.filter((point) => point.code === 'USD')).toHaveLength(2);
    expect(dataset.fxRates.map((point) => point.date)).toEqual(
      [...dataset.fxRates.map((point) => point.date)].sort(),
    );
    expect(rateOn(dataset, 'USD', TODAY)?.rate).toBe(85.5);
    expect(dataset.audit[0]).toMatchObject({ action: 'Standard rate published', entity: 'USD', actor: 'Owner' });
  });

  it('refuses a rate, a code or a date it cannot use', () => {
    const attempt = (patch: Partial<{ code: string; date: ISODate; rate: number }>) =>
      reducer(state, {
        type: 'fx/rate',
        clientId: client.id,
        code: 'USD',
        date: '2026-12-01' as ISODate,
        rate: 85,
        ...patch,
      });

    expect(attempt({ rate: 0 })).toBe(state);
    expect(attempt({ rate: -5 })).toBe(state);
    expect(attempt({ rate: Number.NaN })).toBe(state);
    expect(attempt({ code: 'INR', rate: 1 })).toBe(state);
    expect(attempt({ code: 'AAA' })).toBe(state);
    expect(attempt({ date: '01-12-2026' as ISODate })).toBe(state);
  });

  it('re-enables a catalogue currency the company had dropped', () => {
    const withoutChf = {
      ...state,
      erpData: {
        ...state.erpData,
        [client.id]: { ...seeded, currencies: seeded.currencies.filter((entry) => entry.code !== 'CHF') },
      },
    };
    expect(withoutChf.erpData[client.id].currencies.some((entry) => entry.code === 'CHF')).toBe(false);

    const enabled = reducer(withoutChf, { type: 'fx/currency', clientId: client.id, code: 'chf' });
    const dataset = enabled.erpData[client.id];
    expect(dataset.currencies.find((entry) => entry.code === 'CHF')?.name).toBe('Swiss Franc');
    expect(dataset.audit[0]).toMatchObject({ action: 'Currency enabled', entity: 'CHF' });

    // Already present, so nothing is written and no second audit line appears.
    expect(reducer(enabled, { type: 'fx/currency', clientId: client.id, code: 'CHF' })).toBe(enabled);
    expect(reducer(enabled, { type: 'fx/currency', clientId: client.id, code: 'ZZZ' })).toBe(enabled);
  });

  it('carries a foreign bill and its settlement in the demo books', () => {
    const bills = seeded.vouchers.filter((voucher) => voucher.currency?.code === 'USD');
    expect(bills.map((voucher) => voucher.type)).toEqual(['sales', 'receipt']);
    expect(seeded.currencies.map((entry) => entry.code)).toContain('USD');
    expect(seeded.features.multiCurrency).toBe(true);

    // USD 2,500 of the USD 4,000 bill came in at 84.45 against a booked 83.2.
    expect(realisationReport(seeded, seeded.period).gain).toBe(3125);
    // The USD 1,500 still open is revalued at the closing rate on the same day.
    expect(revaluationReport(seeded, TODAY).gain).toBe(1875);
  });
});

describe('voucher type catalogue', () => {
  const added = [
    'receipt_note',
    'purchase_order',
    'rejection_in',
    'rejection_out',
    'expense_report',
    // P-181 — the payroll pair arrived in pass 9, before the memorandum that closes the list.
    'payroll',
    'attendance',
    'memorandum',
  ] as const;

  it('appends the new types after the original twelve in order', () => {
    expect(VOUCHER_ORDER.slice(0, 12)).toEqual([
      'sales',
      'purchase',
      'receipt',
      'payment',
      'contra',
      'journal',
      'stock_journal',
      'physical_stock',
      'credit_note',
      'debit_note',
      'quotation',
      'delivery_challan',
    ]);
    for (const type of added) expect(VOUCHER_ORDER).toContain(type);
    expect(VOUCHER_ORDER).toHaveLength(20);
    expect(new Set(VOUCHER_ORDER).size).toBe(VOUCHER_ORDER.length);
  });

  it('gives every type a metadata row with a unique prefix and shortcut', () => {
    for (const type of VOUCHER_ORDER) {
      const meta = VOUCHER_META[type];
      expect(meta.label, type).toBeTruthy();
      expect(meta.prefix, type).toBeTruthy();
      expect(meta.shortcut, type).toBeTruthy();
      expect(typeof meta.posting, `${type}.posting`).toBe('boolean');
      expect(typeof meta.inventory, `${type}.inventory`).toBe('boolean');
    }
    expect(new Set(VOUCHER_ORDER.map((type) => VOUCHER_META[type].prefix)).size).toBe(
      VOUCHER_ORDER.length,
    );
    expect(new Set(VOUCHER_ORDER.map((type) => VOUCHER_META[type].shortcut)).size).toBe(
      VOUCHER_ORDER.length,
    );
  });

  it('treats memorandum and the order-class documents as non-posting', () => {
    expect(isPostingVoucher('memorandum')).toBe(false);
    expect(isPostingVoucher('receipt_note')).toBe(false);
    expect(isPostingVoucher('purchase_order')).toBe(false);
    expect(isPostingVoucher('rejection_in')).toBe(false);
    expect(isPostingVoucher('rejection_out')).toBe(false);
    expect(isPostingVoucher('expense_report')).toBe(true);
    // The original twelve are untouched.
    expect(isPostingVoucher('physical_stock')).toBe(true);
    expect(isPostingVoucher('quotation')).toBe(false);
    expect(isPostingVoucher('delivery_challan')).toBe(false);
    expect(isPostingVoucher('sales')).toBe(true);
  });
});

function roundUp(value: number): number {
  return Math.round(value / 100) * 100 + 500;
}

describe('company profile action', () => {
  it('saves the edited profile on the company and leaves an audit row', () => {
    const patch = {
      businessName: 'Dolphin Traders',
      shortCode: 'DOL',
      ownerName: 'Kavya S',
      businessType: 'Proprietorship',
      mobile: '9845012345',
      email: 'dolphin@example.com',
      gstin: '29AAPFU0939F1ZV',
      pan: 'AAPFU0939F',
      stateCode: '29',
      address: 'Plot 14, MIDC',
      addressLine2: 'Bhagya Nagar',
      city: 'Belagavi',
      pincode: '590001',
      financialYearStart: '2026-04-01',
    };
    const next = reducer(state, {
      type: 'client/profile',
      clientId: client.id,
      patch,
      actor: 'Kavya S',
      detail: 'Company profile changed',
    });

    const saved = next.clients.find((row) => row.id === client.id);
    expect(saved).toMatchObject(patch);
    const audit = next.erpData[client.id].audit[0];
    expect(audit.action).toBe('Company profile changed');
    expect(audit.actor).toBe('Kavya S');
    expect(audit.entity).toBe('Dolphin Traders');
    expect(audit.detail).toBeTruthy();
  });

  it('ignores a profile edit for a company that is not in the account', () => {
    const next = reducer(state, {
      type: 'client/profile',
      clientId: 'cl_missing',
      patch: { businessName: 'Ghost' },
      actor: 'Owner',
      detail: 'Company profile changed',
    });
    expect(next).toBe(state);
  });

  it('changes the books period through period/set and audits it', () => {
    const next = reducer(state, {
      type: 'period/set',
      clientId: client.id,
      period: { from: '2025-04-01', to: '2026-03-31', label: 'FY 2025-26' },
      actor: 'Kavya S',
    });
    expect(next.erpData[client.id].period).toEqual({ from: '2025-04-01', to: '2026-03-31', label: 'FY 2025-26' });
    expect(next.erpData[client.id].audit[0].action).toBe('Period changed');
  });
});
