// npm run drill   proves that a backup really restores: backs up, restores into a scratch database, compares, and removes the scratch copy.
// Needs a database user that may create databases. Run it now and then (monthly is a good habit). A backup you have never restored is a hope, not a backup.
import fs from 'fs';
import os from 'os';
import path from 'path';
import '../src/config.js';
import mysql from 'mysql2/promise';
import { DB } from '../src/config.js';
import { backupTo, restoreFrom, toolsAvailable } from '../src/backup.js';

if (!toolsAvailable()) { console.error('mysqldump and mysql must be installed and on the PATH.'); process.exit(1); }
const scratch = `${DB.name}_drill_${Date.now().toString(36)}`;
const admin = await mysql.createConnection({ host: DB.host, port: DB.port, user: DB.user, password: DB.password, allowPublicKeyRetrieval: ['127.0.0.1', 'localhost', '::1'].includes(DB.host), decimalNumbers: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'll-drill-'));
let code = 0;
try {
  const file = await backupTo(dir);
  console.log(`Backed up ${DB.name} to ${path.basename(file)} (${(fs.statSync(file).size / 1024).toFixed(0)} KB).`);
  try { await admin.query(`CREATE DATABASE \`${scratch}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`); } catch (e) { throw new Error(`The database user cannot create a scratch database (${e.message}). Grant CREATE on \`${DB.name}_drill_%\`.* or run the drill as a user that can.`); }
  await restoreFrom(file, scratch);
  const [tables] = await admin.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY 1", [DB.name]);
  let bad = 0;
  for (const { t } of tables) {
    const [[a]] = await admin.query(`SELECT COUNT(*) AS n FROM \`${DB.name}\`.\`${t}\``);
    const [[b]] = await admin.query(`SELECT COUNT(*) AS n FROM \`${scratch}\`.\`${t}\``).catch(() => [[{ n: -1 }]]);
    if (a.n !== b.n) { bad += 1; console.log(`  MISMATCH ${t}: live ${a.n}, restored ${b.n}`); }
  }
  const [[ma]] = await admin.query(`SELECT COALESCE(SUM(amount),0) AS s, COUNT(*) AS n FROM \`${DB.name}\`.invoices`);
  const [[mb]] = await admin.query(`SELECT COALESCE(SUM(amount),0) AS s, COUNT(*) AS n FROM \`${scratch}\`.invoices`);
  if (ma.s !== mb.s || ma.n !== mb.n) { bad += 1; console.log(`  MISMATCH invoice totals: live ${ma.s}/${ma.n}, restored ${mb.s}/${mb.n}`); }
  if (bad) { console.log(`DRILL FAILED: ${bad} difference(s).`); code = 1; } else console.log(`DRILL PASSED: ${tables.length} tables restored with identical row counts, and invoice totals match (${ma.n} invoices, ${ma.s}).`);
} catch (e) { console.error(`DRILL FAILED: ${e.message}`); code = 1; } finally {
  await admin.query(`DROP DATABASE IF EXISTS \`${scratch}\``).catch(() => {});
  await admin.end(); fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
