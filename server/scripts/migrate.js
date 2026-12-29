// npm run migrate   applies any pending schema changes and exits. The server does the same on every start, so this is only needed to prepare a database ahead of time.
import { migrate, closeDb, dbInfo } from '../src/db.js';

const applied = await migrate();
const info = await dbInfo();
console.log(applied.length ? `Applied: ${applied.join(', ')}.` : 'Nothing to apply. The schema is current.', `(MySQL ${info.version}, schema "${info.name}")`);
await closeDb();
