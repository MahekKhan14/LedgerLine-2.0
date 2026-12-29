// npm run db:setup   ( sirf demo mode ) empties the database and loads the sample company again.
import { initDb, resetDemo, get, closeDb } from '../src/db.js';
import { DEMO_MODE, DB } from '../src/config.js';

if (!DEMO_MODE) {
  console.error('db:setup loads sample data, so it only runs when DEMO_MODE=true in server/.env.');
  process.exit(1);
}
await initDb();
await resetDemo();
const c = await get('SELECT (SELECT COUNT(*) FROM invoices) AS invoices, (SELECT COUNT(*) FROM billing_record86s) AS `lines`, (SELECT COUNT(*) FROM tasks) AS tasks');
console.log(`Demo data reset in MySQL schema "${DB.name}": ${c.invoices} invoices, ${c.lines} billing lines, ${c.tasks} tasks.`);
await closeDb();
