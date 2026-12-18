// Set the sign-in email on a live CA firm record: node firm-email.mjs <workspace-user-id> <email> [firm-id]
// Reads the workspace doc, patches caFirms[].email, writes it back. Prints before/after.
import { DatabaseSync } from 'node:sqlite';

const [userId, email, firmId = 'cf-vidya'] = process.argv.slice(2);
if (!userId || !email) {
  console.error('usage: node firm-email.mjs <workspace-user-id> <email> [firm-id]');
  process.exit(1);
}

const db = new DatabaseSync('/app/data/nexora-books.db');
const row = db.prepare('select doc from workspaces where user_id = ?').get(userId);
if (!row) {
  console.error(`no workspace for ${userId}`);
  process.exit(1);
}
const doc = JSON.parse(row.doc);
const firm = (doc.caFirms ?? []).find((candidate) => candidate.id === firmId);
if (!firm) {
  console.error(`no ${firmId} in that workspace`);
  process.exit(1);
}
console.log('before:', firm.id, '|', firm.name, '| email:', JSON.stringify(firm.email), '| loginId:', firm.loginId);

const taken = (doc.caFirms ?? []).filter(
  (candidate) =>
    candidate.id !== firm.id &&
    (candidate.email ?? '').trim().toLowerCase() === email.trim().toLowerCase(),
);
if (taken.length) {
  console.error(`refusing: ${taken.map((f) => f.id).join(', ')} already uses that address`);
  process.exit(1);
}

firm.email = email;
db.prepare('update workspaces set doc = ? where user_id = ?').run(JSON.stringify(doc), userId);
const after = JSON.parse(db.prepare('select doc from workspaces where user_id = ?').get(userId).doc);
const saved = after.caFirms.find((candidate) => candidate.id === firmId);
console.log('after :', saved.id, '|', saved.name, '| email:', JSON.stringify(saved.email));
db.close();
