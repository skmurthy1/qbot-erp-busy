// Dev/admin cleanup: delete a client firm and every child row, in FK-safe order.
// Usage: npx tsx scripts/delete-firm.ts <firmCode> [moreCodes...]
import { eq, inArray } from 'drizzle-orm';
import { db } from '../src/db';
import {
  accountGroups,
  clientFirms,
  companyPins,
  items,
  ledgers,
  postings,
  returnFilings,
  returnSnapshots,
  sessions,
  units,
  users,
  voucherLines,
  voucherSeries,
  vouchers,
} from '../src/db/schema';

async function main() {
  const codes = process.argv.slice(2);
  if (codes.length === 0) {
    console.error('Usage: npx tsx scripts/delete-firm.ts <firmCode> [moreCodes...]');
    process.exit(1);
  }

  const firms = await db.select().from(clientFirms).where(inArray(clientFirms.code, codes));
  if (firms.length === 0) {
    console.error(`No firms matched: ${codes.join(', ')}`);
    process.exit(1);
  }

  for (const firm of firms) {
    const id = firm.id;
    const voucherIds = (
      await db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.clientFirmId, id))
    ).map((v) => v.id);
    if (voucherIds.length > 0) {
      await db.delete(voucherLines).where(inArray(voucherLines.voucherId, voucherIds));
      await db.delete(postings).where(inArray(postings.voucherId, voucherIds));
    }
    await db.delete(vouchers).where(eq(vouchers.clientFirmId, id));
    await db.delete(postings).where(eq(postings.clientFirmId, id));
    await db.delete(items).where(eq(items.clientFirmId, id));
    await db.delete(ledgers).where(eq(ledgers.clientFirmId, id));
    await db.delete(units).where(eq(units.clientFirmId, id));
    await db.delete(accountGroups).where(eq(accountGroups.clientFirmId, id));
    await db.delete(voucherSeries).where(eq(voucherSeries.clientFirmId, id));
    // Return filings and snapshots carry their own FK to the firm, so a firm that ever
    // prepared a GSTR-1 has to lose them before the firm row goes.
    await db.delete(returnFilings).where(eq(returnFilings.clientFirmId, id));
    await db.delete(returnSnapshots).where(eq(returnSnapshots.clientFirmId, id));
    await db.update(users).set({ defaultClientFirmId: null }).where(eq(users.defaultClientFirmId, id));
    await db.update(sessions).set({ activeClientFirmId: null }).where(eq(sessions.activeClientFirmId, id));
    // Favourites are the CA's own view state, but the row still points at the firm.
    await db.delete(companyPins).where(eq(companyPins.clientFirmId, id));
    // audit_events is append-only and hash-chained: deleting a row breaks every link after it,
    // so the firm's trail stays (client_firm_id has no FK) as proof the company existed.
    await db.delete(clientFirms).where(eq(clientFirms.id, id));
    console.log(`Deleted firm ${id} "${firm.name}" (${firm.code}) — ${voucherIds.length} vouchers removed`);
  }
  console.log('Done.');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
