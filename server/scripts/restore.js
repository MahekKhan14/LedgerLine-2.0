// npm run restore -- <backup.sql.gz> <target database> [--force]
// Restores into a database that already exists. It refuses to touch a database that has tables unless you pass --force.
import '../src/config.js';
import mysql from 'mysql2/promise';
import { DB } from '../src/config.js';
import { restoreFrom, toolsAvailable } from '../src/backup.js';

const [file, target, flag] = process.argv.slice(2);
if (!file || !target) { console.error('Usage: npm run restore -- <backup.sql.gz> <target database> [--force]'); process.exit(1); }
if (!toolsAvailable()) { console.error('mysqldump and mysql must be installed and on the PATH.'); process.exit(1); }
const conn = await mysql.createConnection({ host: DB.host, port: DB.port, user: DB.user, password: DB.password, allowPublicKeyRetrieval: ['127.0.0.1', 'localhost', '::1'].includes(DB.host) });
try {
  const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?', [target]);
  if (n > 0 && flag !== '--force') { console.error(`"${target}" already has ${n} tables. Restoring over it would replace live data. Use an empty database, or add --force if you are sure.`); process.exit(1); }
  await restoreFrom(file, target);
  console.log(`Restored ${file} into "${target}".`);
} catch (e) { console.error(e.message); process.exit(1); } finally { await conn.end(); }
