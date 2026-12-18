// Consistent snapshot of the live database without stopping the app: node snapshot.mjs <target-path>
import { DatabaseSync } from 'node:sqlite';

const target = process.argv[2];
if (!target) {
  console.error('usage: node snapshot.mjs <target-db-path>');
  process.exit(1);
}
const db = new DatabaseSync('/app/data/nexora-books.db');
db.exec(`vacuum into '${target.replace(/'/g, "''")}'`);
db.close();
console.log('snapshot written:', target);
