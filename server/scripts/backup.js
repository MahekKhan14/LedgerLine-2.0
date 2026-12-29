// npm run backup            writes a compressed backup to BACKUP_DIR (default server/backups) and keeps the newest BACKUP_KEEP (default 14)
import path from 'path';
import { fileURLToPath } from 'url';
import '../src/config.js';
import { backupTo, prune, toolsAvailable } from '../src/backup.js';

if (!toolsAvailable()) { console.error('mysqldump and mysql must be installed and on the PATH (they come with the MySQL client tools).'); process.exit(1); }
const dir = path.resolve(process.env.BACKUP_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'backups'));
try {
  const file = await backupTo(dir);
  const removed = prune(dir, Number(process.env.BACKUP_KEEP || 14));
  console.log(`Backup written: ${file}${removed ? ` (removed ${removed} older)` : ''}`);
} catch (e) { console.error(e.message); process.exit(1); }
