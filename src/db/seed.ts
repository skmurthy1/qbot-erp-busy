// Seeder — builds the demo tenancy tree and books through the SAME services the
// UI uses (firmService + voucherService), per the blueprint rule that demo data
// must prove the write path. Generated passwords are shown once: printed to the
// console and written to gitignored seed-credentials.txt, never stored in code
// (blueprint §11 verdict on the prototype's plaintext seed passwords).
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from './index';
import { accountGroups, caFirms, gstRates, items, ledgers, units, users, vouchers } from './schema';
import { type LedgerGroup, type Role } from '@/lib/domain/types';
import { nowISO } from '@/lib/domain/date';
import { createClientFirmWithMasters, issueUser } from '@/lib/server/firmService';
import { createVoucher } from '@/lib/server/voucherService';
import { verifyAuditChain } from '@/lib/server/audit';

const SEEDER = { userId: null, name: 'Seeder', role: 'ca_admin' };

// ---------------------------------------------------------------------------
// Reference data — effective-dated GST slabs (blueprint App D)
// ---------------------------------------------------------------------------

async function seedGstRates(): Promise<void> {
  await db.insert(gstRates).values([
    ...[0, 0.25, 1, 1.5, 3, 5, 12, 18, 28].map((rate) => ({
      effectiveFrom: '2017-07-01',
      effectiveTo: '2025-09-21',
      rate,
      description: `Pre-rationalisation slab ${rate}%`,
    })),
    ...[0, 1, 1.5, 3, 5, 18, 40].map((rate) => ({
      effectiveFrom: '2025-09-22',
      effectiveTo: null,
      rate,
      description: `Rationalised slab ${rate}% (22 Sep 2025)`,
    })),
  ]);
}

// ---------------------------------------------------------------------------
// Masters helpers (parties / items / lookups) — firms themselves come from firmService
// ---------------------------------------------------------------------------

async function addParty(
  clientFirmId: number,
  values: { name: string; group: LedgerGroup; gstin: string; stateCode: string },
): Promise<number> {
  const groups = await db.select().from(accountGroups).where(eq(accountGroups.clientFirmId, clientFirmId));
  const matching = groups.find((row) => row.group === values.group);
  if (!matching) throw new Error(`Group ${values.group} missing for firm ${clientFirmId}`);
  const inserted = await db
    .insert(ledgers)
    .values({
      clientFirmId,
      name: values.name,
      groupId: matching.id,
      group: values.group,
      gstin: values.gstin,
      stateCode: values.stateCode,
      registrationType: 'regular',
      createdAt: nowISO(),
    })
    .returning({ id: ledgers.id });
  return inserted[0].id;
}

async function addItem(
  clientFirmId: number,
  values: {
    name: string;
    hsn: string;
    gstRate: number;
    unitId: number;
    openingQty: number;
    openingRate: number;
    reorderLevel?: number;
  },
): Promise<number> {
  const inserted = await db
    .insert(items)
    .values({ clientFirmId, ...values, createdAt: nowISO() })
    .returning({ id: items.id });
  return inserted[0].id;
}

async function unitIdByName(clientFirmId: number, name: string): Promise<number> {
  const rows = await db.select().from(units).where(eq(units.clientFirmId, clientFirmId));
  const row = rows.find((r) => r.name === name);
  if (!row) throw new Error(`Unit ${name} missing for firm ${clientFirmId}`);
  return row.id;
}

async function ledgerIdByName(clientFirmId: number, name: string): Promise<number> {
  const rows = await db.select().from(ledgers).where(eq(ledgers.clientFirmId, clientFirmId));
  const row = rows.find((r) => r.name === name);
  if (!row) throw new Error(`Ledger ${name} missing for firm ${clientFirmId}`);
  return row.id;
}

// ---------------------------------------------------------------------------
// Demo vouchers — through createVoucher, exactly like the UI will
// ---------------------------------------------------------------------------

async function seedSharmaVouchers(clientFirmId: number): Promise<void> {
  const retail = await addParty(clientFirmId, {
    name: 'Mumbai Retail Mart',
    group: 'debtor',
    gstin: '27AABCM1234R1Z8',
    stateCode: '27',
  });
  const supplier = await addParty(clientFirmId, {
    name: 'Sunrise Distributors',
    group: 'creditor',
    gstin: '27AACCS5678K1Z4',
    stateCode: '27',
  });
  const tv = await addItem(clientFirmId, {
    name: 'LED TV 32 inch',
    hsn: '852872',
    gstRate: 18,
    unitId: await unitIdByName(clientFirmId, 'Nos'),
    openingQty: 10,
    openingRate: 8000,
    reorderLevel: 5,
  });
  const bulb = await addItem(clientFirmId, {
    name: 'LED Bulb 9W',
    hsn: '853950',
    gstRate: 5,
    unitId: await unitIdByName(clientFirmId, 'Nos'),
    openingQty: 500,
    openingRate: 60,
  });

  await createVoucher(
    {
      clientFirmId,
      type: 'purchase',
      date: '2026-04-05',
      refNumber: 'SD/118',
      narration: 'Opening stock replenishment',
      partyLedgerId: supplier,
      placeOfSupplyCode: '27',
      invoiceLines: [{ itemId: tv, quantity: 5, rate: 8000 }],
    },
    SEEDER,
  );
  await createVoucher(
    {
      clientFirmId,
      type: 'sales',
      date: '2026-04-12',
      partyLedgerId: retail,
      placeOfSupplyCode: '27',
      invoiceLines: [{ itemId: tv, quantity: 3, rate: 12000 }],
    },
    SEEDER,
  );
  await createVoucher(
    {
      clientFirmId,
      type: 'receipt',
      date: '2026-04-20',
      narration: 'Part payment by NEFT',
      ledgerLines: [
        { ledgerId: await ledgerIdByName(clientFirmId, 'HDFC Bank'), ledgerName: 'HDFC Bank', group: 'bank', debit: 20000, credit: 0 },
        { ledgerId: retail, ledgerName: 'Mumbai Retail Mart', group: 'debtor', debit: 0, credit: 20000 },
      ],
    },
    SEEDER,
  );
  await createVoucher(
    {
      clientFirmId,
      type: 'payment',
      date: '2026-04-25',
      narration: 'Supplier payment',
      ledgerLines: [
        { ledgerId: supplier, ledgerName: 'Sunrise Distributors', group: 'creditor', debit: 30000, credit: 0 },
        { ledgerId: await ledgerIdByName(clientFirmId, 'HDFC Bank'), ledgerName: 'HDFC Bank', group: 'bank', debit: 0, credit: 30000 },
      ],
    },
    SEEDER,
  );
  await createVoucher(
    {
      clientFirmId,
      type: 'sales',
      date: '2026-05-03',
      partyLedgerId: retail,
      placeOfSupplyCode: '27',
      invoiceLines: [{ itemId: bulb, quantity: 100, rate: 120 }],
    },
    SEEDER,
  );
  await createVoucher(
    {
      clientFirmId,
      type: 'credit_note',
      date: '2026-05-10',
      refNumber: 'RET-1',
      narration: 'One TV returned — dead pixels',
      partyLedgerId: retail,
      placeOfSupplyCode: '27',
      invoiceLines: [{ itemId: tv, quantity: 1, rate: 12000 }],
    },
    SEEDER,
  );
  await createVoucher(
    {
      clientFirmId,
      type: 'receipt',
      date: '2026-06-05',
      ledgerLines: [
        { ledgerId: await ledgerIdByName(clientFirmId, 'Cash'), ledgerName: 'Cash', group: 'cash', debit: 5000, credit: 0 },
        { ledgerId: retail, ledgerName: 'Mumbai Retail Mart', group: 'debtor', debit: 0, credit: 5000 },
      ],
    },
    SEEDER,
  );
}

async function seedPatnaVouchers(clientFirmId: number): Promise<void> {
  const buyer = await addParty(clientFirmId, {
    name: 'Patna Kirana Bazar',
    group: 'debtor',
    gstin: '10AAJPK1234M1ZK',
    stateCode: '10',
  });
  const supplier = await addParty(clientFirmId, {
    name: 'Bihar Agro Supplies',
    group: 'creditor',
    gstin: '10AAGCB5678P1Z6',
    stateCode: '10',
  });
  const rice = await addItem(clientFirmId, {
    name: 'Basmati Rice 25kg',
    hsn: '100630',
    gstRate: 5,
    unitId: await unitIdByName(clientFirmId, 'Kg'),
    openingQty: 2000,
    openingRate: 30,
    reorderLevel: 500,
  });

  await createVoucher(
    {
      clientFirmId,
      type: 'purchase',
      date: '2026-04-08',
      partyLedgerId: supplier,
      placeOfSupplyCode: '10',
      invoiceLines: [{ itemId: rice, quantity: 1000, rate: 35 }],
    },
    SEEDER,
  );
  await createVoucher(
    {
      clientFirmId,
      type: 'sales',
      date: '2026-04-15',
      partyLedgerId: buyer,
      placeOfSupplyCode: '10',
      invoiceLines: [{ itemId: rice, quantity: 500, rate: 40 }],
    },
    SEEDER,
  );
  await createVoucher(
    {
      clientFirmId,
      type: 'payment',
      date: '2026-04-22',
      ledgerLines: [
        { ledgerId: supplier, ledgerName: 'Bihar Agro Supplies', group: 'creditor', debit: 36750, credit: 0 },
        { ledgerId: await ledgerIdByName(clientFirmId, 'HDFC Bank'), ledgerName: 'HDFC Bank', group: 'bank', debit: 0, credit: 36750 },
      ],
    },
    SEEDER,
  );
  // Inter-state sale — POS 27 from a Bihar firm → IGST
  await createVoucher(
    {
      clientFirmId,
      type: 'sales',
      date: '2026-05-20',
      partyLedgerId: buyer,
      placeOfSupplyCode: '27',
      narration: 'Consignment to Mumbai buyer via Patna Kirana Bazar',
      invoiceLines: [{ itemId: rice, quantity: 200, rate: 40 }],
    },
    SEEDER,
  );
  await createVoucher(
    {
      clientFirmId,
      type: 'receipt',
      date: '2026-06-02',
      ledgerLines: [
        { ledgerId: await ledgerIdByName(clientFirmId, 'HDFC Bank'), ledgerName: 'HDFC Bank', group: 'bank', debit: 21000, credit: 0 },
        { ledgerId: buyer, ledgerName: 'Patna Kirana Bazar', group: 'debtor', debit: 0, credit: 21000 },
      ],
    },
    SEEDER,
  );
}

async function seedGoaVouchers(clientFirmId: number): Promise<void> {
  const buyer = await addParty(clientFirmId, {
    name: 'Beach Shack Cafe',
    group: 'debtor',
    gstin: '30AAKCB1234J1Z2',
    stateCode: '30',
  });
  const lounger = await addItem(clientFirmId, {
    name: 'Sun Lounger',
    hsn: '940161',
    gstRate: 18,
    unitId: await unitIdByName(clientFirmId, 'Nos'),
    openingQty: 20,
    openingRate: 3500,
    reorderLevel: 5,
  });

  // Intra-state sale inside a UT without legislature → CGST + UTGST
  await createVoucher(
    {
      clientFirmId,
      type: 'sales',
      date: '2026-06-10',
      partyLedgerId: buyer,
      placeOfSupplyCode: '30',
      invoiceLines: [{ itemId: lounger, quantity: 4, rate: 5000 }],
    },
    SEEDER,
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const existing = await db.select({ id: caFirms.id }).from(caFirms);
  if (existing.length > 0) {
    console.log('Database already seeded — nothing to do. Run npm run db:reset for a fresh seed.');
    return;
  }

  await seedGstRates();

  const [ca] = await db
    .insert(caFirms)
    .values({
      name: 'Nexora & Associates',
      code: 'nexora-hq',
      gstin: '27AABCN9876M1Z7',
      email: 'office@nexora-associates.test',
      phone: '9820000001',
      address: '402, Trade Crest, Bandra Kurla Complex, Mumbai 400051',
      createdAt: nowISO(),
    })
    .returning({ id: caFirms.id });

  const sharma = await createClientFirmWithMasters(
    {
      caFirmId: ca.id,
      name: 'Sharma Electronics Pvt Ltd',
      gstin: '27ABCDE1234F1Z5',
      pan: 'ABCDE1234F',
      stateCode: '27',
      address: 'Shop 12, Laxmi Market, Andheri West, Mumbai 400058',
      bankOpening: 500000,
    },
    SEEDER,
  );
  const patna = await createClientFirmWithMasters(
    {
      caFirmId: ca.id,
      name: 'Patna Wholesale Traders',
      gstin: '10AAACP1234Q1Z2',
      pan: 'AAACP1234Q',
      stateCode: '10',
      address: 'Bazaar Road, Patna 800004',
      bankOpening: 300000,
    },
    SEEDER,
  );
  const goa = await createClientFirmWithMasters(
    {
      caFirmId: ca.id,
      name: 'Goa Beach Resorts',
      gstin: '30AABCG5678L1Z9',
      pan: 'AABCG5678L',
      stateCode: '30',
      isUtgst: true,
      address: 'Candolim, Bardez, Goa 403515',
      bankOpening: 150000,
    },
    SEEDER,
  );

  await seedSharmaVouchers(sharma.id);
  await seedPatnaVouchers(patna.id);
  await seedGoaVouchers(goa.id);

  const issued: { email: string; name: string; role: Role; scope: string; password: string }[] = [];
  const addUser = async (
    seed: { email: string; name: string; role: Role; defaultClientFirmId?: number | null },
    scope: string,
  ) => {
    const user = await issueUser(
      {
        caFirmId: ca.id,
        email: seed.email,
        name: seed.name,
        role: seed.role,
        defaultClientFirmId: seed.defaultClientFirmId ?? null,
      },
      SEEDER,
    );
    issued.push({ email: user.email, name: user.name, role: user.role, scope, password: user.password });
  };

  await addUser({ email: 'ca.admin@nexora.test', name: 'Rahul Mehta', role: 'ca_admin' }, 'all client firms (CA side)');
  await addUser({ email: 'staff@nexora.test', name: 'Priya Nair', role: 'ca_staff' }, 'all client firms (CA side)');
  await addUser({ email: 'owner@sharma.test', name: 'Anil Sharma', role: 'firm_owner', defaultClientFirmId: sharma.id }, 'Sharma Electronics only');
  await addUser({ email: 'accountant@sharma.test', name: 'Kavita Joshi', role: 'firm_accountant', defaultClientFirmId: sharma.id }, 'Sharma Electronics only');
  await addUser({ email: 'viewer@sharma.test', name: 'Anil Sharma Jr.', role: 'firm_viewer', defaultClientFirmId: sharma.id }, 'Sharma Electronics only');
  await addUser({ email: 'owner@patna.test', name: 'Suresh Prasad', role: 'firm_owner', defaultClientFirmId: patna.id }, 'Patna Wholesale only');
  await addUser({ email: 'owner@goa.test', name: 'Maria Fernandes', role: 'firm_owner', defaultClientFirmId: goa.id }, 'Goa Beach Resorts only');

  const chain = verifyAuditChain();
  if (!chain.ok) throw new Error(`Audit chain broken at event ${chain.brokenAtId}`);

  const voucherRows = await db.select({ id: vouchers.id }).from(vouchers);
  const userRows = await db.select({ id: users.id }).from(users);

  const lines = [
    'Nexora Books — seeded credentials (shown once; keep this file out of git)',
    `Generated: ${nowISO()}`,
    'CA firm: Nexora & Associates (nexora-hq)',
    '',
    ...issued.map(
      (c) => `${c.email.padEnd(24)} ${c.role.padEnd(16)} ${c.password}   (${c.name}; ${c.scope})`,
    ),
    '',
    'Login at http://localhost:3000/login',
  ];
  const credentialsPath = path.join(process.cwd(), 'seed-credentials.txt');
  writeFileSync(credentialsPath, lines.join('\n') + '\n', { mode: 0o600 });

  console.log('Seed complete.');
  console.log(`  CA firm: Nexora & Associates — 3 client firms, ${userRows.length} users`);
  console.log(`  Vouchers: ${voucherRows.length} posted through the engine`);
  console.log(`  Audit chain verified: ${chain.ok}`);
  console.log(`  Credentials written to ${credentialsPath}:`);
  for (const c of issued) console.log(`    ${c.email.padEnd(24)} ${c.password}`);
}

main().catch((error) => {
  console.error('Seed failed:', error);
  process.exit(1);
});
