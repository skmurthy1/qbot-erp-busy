// One-off: export a client-firm backup bundle to backups/<code>.json for
// restore testing. Run: npx tsx scripts/export-backup.ts <firmCode>
import { mkdirSync, writeFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { db } from '../src/db';
import { clientFirms } from '../src/db/schema';
import { exportBundle } from '../src/lib/server/backupService';

async function main() {
  const code = process.argv[2];
  if (!code) throw new Error('usage: tsx scripts/export-backup.ts <firmCode>');
  const [firm] = await db
    .select({ id: clientFirms.id, name: clientFirms.name })
    .from(clientFirms)
    .where(eq(clientFirms.code, code));
  if (!firm) throw new Error(`Unknown firm code ${code}`);
  const bundle = await exportBundle(firm.id);
  mkdirSync('backups', { recursive: true });
  const path = `backups/${code}.json`;
  writeFileSync(path, bundle);
  console.log(`Wrote ${path} (${bundle.length} bytes) for ${firm.name}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
