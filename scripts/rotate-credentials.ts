// Pre-deploy credential sweep: every user gets a freshly generated password, every
// session is dropped, and seed-credentials.txt is rewritten — so the passwords that
// were handed around during development stop working before the app is reachable by
// anyone else. Books are untouched; only `users.password_hash` and `sessions` change.
// Out of band on purpose: it writes no audit rows, so it is for demo data, not a
// substitute for the CA's reset screen on a real practice.
// Usage: npx tsx scripts/rotate-credentials.ts
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '../src/db';
import { clientFirms, sessions, users } from '../src/db/schema';
import { generatePassword, hashPassword } from '../src/lib/server/password';

const CA_ROLES = new Set(['ca_admin', 'ca_staff']);

async function main() {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      firmName: clientFirms.name,
    })
    .from(users)
    .leftJoin(clientFirms, eq(users.defaultClientFirmId, clientFirms.id));

  if (rows.length === 0) {
    console.error('No users found — is the database seeded?');
    process.exit(1);
  }

  const issued: { email: string; name: string; role: string; scope: string; password: string }[] = [];
  for (const row of rows) {
    const password = generatePassword();
    await db.update(users).set({ passwordHash: hashPassword(password) }).where(eq(users.id, row.id));
    issued.push({
      email: row.email,
      name: row.name,
      role: row.role,
      scope: CA_ROLES.has(row.role) ? 'all client firms (CA side)' : `${row.firmName ?? 'no firm'} only`,
      password,
    });
  }

  // A rotated password does not invalidate a token that was already minted, and the
  // CA-side sessions carry impersonation state. Everyone signs in again.
  const liveSessions = await db.select({ id: sessions.id }).from(sessions);
  await db.delete(sessions);

  const lines = [
    'Nexora Books — seeded credentials (shown once; keep this file out of git)',
    `Generated: ${new Date().toISOString()} — rotated by scripts/rotate-credentials.ts`,
    'CA firm: Nexora & Associates (nexora-hq)',
    '',
    ...issued.map((c) => `${c.email.padEnd(24)} ${c.role.padEnd(16)} ${c.password}   (${c.name}; ${c.scope})`),
    '',
    'Login at http://localhost:3000/login',
  ];
  const credentialsPath = path.join(process.cwd(), 'seed-credentials.txt');
  writeFileSync(credentialsPath, lines.join('\n') + '\n', { mode: 0o600 });

  console.log(`Rotated ${issued.length} passwords and dropped ${liveSessions.length} live session(s).`);
  console.log(`New credentials written to ${credentialsPath}:`);
  for (const c of issued) console.log(`  ${c.email.padEnd(24)} ${c.password}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
