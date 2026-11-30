// Create the first CA administrator on an intentionally empty production database.
// The seed script builds demo books; this creates only the CA firm and one login,
// so a public deployment does not need the development demo firm or its users.
// Usage:
//   npx tsx scripts/create-ca-admin.ts admin@yourfirm.in "Your Name" [ca-firm-code] [ca-firm-name]
// The generated password is printed once and written to first-admin.txt (gitignored).
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '../src/db';
import { caFirms, users } from '../src/db/schema';
import { generatePassword, hashPassword } from '../src/lib/server/password';

async function main() {
  const email = (process.argv[2] ?? '').trim().toLowerCase();
  const name = (process.argv[3] ?? 'CA Administrator').trim();
  const caCode = (process.argv[4] ?? 'nexora-hq').trim();
  const caName = (process.argv[5] ?? 'Nexora & Associates').trim();

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.error('Usage: npx tsx scripts/create-ca-admin.ts <email> ["Name"] [ca-code] [ca-name]');
    process.exit(1);
  }

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  if (existing) throw new Error(`A user with ${email} already exists — use the CA reset flow instead.`);

  let [ca] = await db.select().from(caFirms).where(eq(caFirms.code, caCode));
  if (!ca) {
    [ca] = await db
      .insert(caFirms)
      .values({ name: caName, code: caCode, createdAt: new Date().toISOString() })
      .returning();
    console.log(`Created CA firm ${caName} (${caCode}).`);
  } else {
    console.log(`Using existing CA firm ${ca.name} (${ca.code}).`);
  }

  const password = generatePassword();
  await db.insert(users).values({
    caFirmId: ca.id,
    email,
    name,
    role: 'ca_admin',
    passwordHash: hashPassword(password),
    defaultClientFirmId: null,
    createdAt: new Date().toISOString(),
  });

  // Out of band like rotate-credentials.ts: this runs before the first login, so
  // there is no actor to attribute an audit row to yet.
  const credentialsPath = path.join(process.cwd(), 'first-admin.txt');
  writeFileSync(
    credentialsPath,
    [
      'Nexora Books — first CA administrator (shown once; keep this file out of git)',
      `Generated: ${new Date().toISOString()}`,
      `CA firm: ${ca.name} (${ca.code})`,
      '',
      `email:    ${email}`,
      `password: ${password}`,
      '',
      'Sign in, change this password in the CA console, then delete this file.',
      '',
    ].join('\n'),
    { mode: 0o600 },
  );

  console.log(`Created ca_admin ${email}.`);
  console.log(`Password written to ${credentialsPath} — change it after the first login.`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});