import { parentPort, workerData } from 'worker_threads';
import initSqlJs from 'sql.js';

try {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.create_function('today', () => workerData.today);
  for (const t of workerData.tables) {
    db.run(`CREATE TABLE ${t.name} (${t.columns.join(', ')})`);
    const ins = db.prepare(`INSERT INTO ${t.name} VALUES (${t.columns.map(() => '?').join(',')})`);
    for (const r of t.rows) ins.run(r);
    ins.free();
  }
  db.run('PRAGMA query_only = ON');
  const st = db.prepare(workerData.sql);
  const rows = [];
  while (st.step() && rows.length < 200) rows.push(st.getAsObject());
  parentPort.postMessage({ columns: st.getColumnNames(), rows });
} catch (e) {
  parentPort.postMessage({ error: String(e.message || e) });
}
