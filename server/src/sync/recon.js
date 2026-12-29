import { all, get, run, getSettings } from '../db.js';
import { ENTITIES } from './entities.js';
import { srcRef } from './project.js';

const TOL = 0.05;
const add = async (runId, entity, check, expected, actual, status, detail) => await run(
  'INSERT INTO sync_recon (run_id, entity, check_name, expected, actual, status, detail) VALUES (?,?,?,?,?,?,?)',
  [runId, entity, check, expected == null ? null : String(expected), actual == null ? null : String(actual), status, detail || null]
);

/** Compares what the source said with what was stored and what the app is using. Mismatches are shown on the Data sync page. */
export async function reconcile(feed, runId, control, stats) {
  const E = ENTITIES[feed.entity];
  const active = (await get(
    `SELECT COUNT(*) AS n FROM ${E.table} WHERE is_deleted = 0 AND source_system = ?`,
    [feed.source_system]
  )).n;
  // 1. The source's own control totals, when it supplies them.
  if (control?.count != null) await add(
    runId,
    feed.entity,
    'Record count against the source control total',
    control.count,
    stats.fetched,
    Number(control.count) === stats.fetched ? 'ok' : 'fail',
    'Records received compared with the count the source reported.'
  );
  for (const [field, total] of Object.entries(control?.sum || {})) {
    if (!E.fields[field]) continue;
    const mine = (await get(
      `SELECT COALESCE(SUM(${field}), 0) AS s FROM ${E.table} WHERE is_deleted = 0 AND source_system = ?`,
      [feed.source_system]
    )).s;
    await add(
      runId,
      feed.entity,
      `Sum of ${field} against the source control total`,
      total,
      Math.round(mine * 100) / 100,
      Math.abs(mine - Number(total)) <= TOL ? 'ok' : 'fail',
      null
    );
  }
  // 2. Everything received is accounted for.
  if (feed.mode === 'full') {
    const touched = (await get(
      `SELECT COUNT(*) AS n FROM ${E.table} WHERE is_deleted = 0 AND source_system = ? AND run_id = ?`,
      [feed.source_system, runId]
    )).n;
    const errs = (await get(
      "SELECT COUNT(DISTINCT source_id) AS n FROM sync_error WHERE feed_id = ? AND run_id = ? AND severity = 'error' AND status = 'open' AND source_id IS NOT NULL",
      [feed.id, runId]
    )).n;
    const repeats = (await get(
      "SELECT COUNT(*) AS n FROM sync_error WHERE feed_id = ? AND run_id = ? AND kind = 'duplicate_source_id'",
      [feed.id, runId]
    )).n;
    const distinct = stats.fetched - repeats;
    await add(
      runId,
      feed.entity,
      'Every record received is stored or listed as failed',
      distinct,
      touched + errs,
      touched + errs >= distinct ? 'ok' : 'warn',
      'Distinct records received, against records stored this run plus records listed as failed.'
    );
  }
  // 3. Open failures.
  const open = (await get(
    "SELECT COUNT(*) AS n FROM sync_error WHERE feed_id = ? AND status IN ('open','parked') AND severity = 'error'",
    [feed.id]
  )).n;
  await add(
    runId,
    feed.entity,
    'Failed records waiting',
    0,
    open,
    open ? 'warn' : 'ok',
    open ? 'See the failed records list. Each one is retried on a schedule.' : null
  );
  // 4. What the app is actually using.
  const target = { customer: 'clients', employee: 'resources', project: 'projects', assignment: 'allocations' }[feed.entity];
  if (target) {
    const like = `${feed.source_system}:${feed.entity}:%`;
    const inApp = (await get(`SELECT COUNT(*) AS n FROM ${target} WHERE source_ref LIKE ?`, [like])).n;
    const live = feed.entity === 'employee' ? (await get(
      "SELECT COUNT(*) AS n FROM src_employee WHERE is_deleted = 0 AND status = 'active' AND source_system = ?",
      [feed.source_system]
    )).n : active;
    const appActive = feed.entity === 'employee' ? (await get(
      'SELECT COUNT(*) AS n FROM resources WHERE source_ref LIKE ? AND active = 1',
      [like]
    )).n : inApp;
    await add(
      runId,
      feed.entity,
      `Stored records against ${target} used by the app`,
      live,
      appActive,
      live === appActive ? 'ok' : 'warn',
      live === appActive ? null : 'Some records are waiting for a parent record (for example a project whose customer has not arrived yet).'
    );
  }
  if (feed.entity === 'timesheet') {
    const hpd = Number((await getSettings()).hours_per_day) || 8;
    const src = (await get(
      "SELECT COALESCE(SUM(hours), 0) AS h FROM src_timesheet WHERE is_deleted = 0 AND billable = 1 AND approval = 'approved'"
    )).h;
    const billed = (await get(
      "SELECT COALESCE(SUM(billable_days), 0) AS d FROM billing_records WHERE source_ref LIKE '%:ts:%'"
    )).d * hpd;
    await add(
      runId,
      feed.entity,
      'Approved billable hours against billing lines',
      Math.round(src * 100) / 100,
      Math.round(billed * 100) / 100,
      Math.abs(src - billed) <= Math.max(TOL, src * 0.001) ? 'ok' : 'warn',
      'Lines already on an invoice are never edited, so a difference here usually means hours changed after invoicing. See Billing review.'
    );
  }
}

export const latestRecon = async feedId => {
  const r = await get(
    "SELECT id FROM sync_run WHERE feed_id = ? AND status <> 'running' ORDER BY id DESC LIMIT 1",
    [feedId]
  );
  return r ? await all('SELECT * FROM sync_recon WHERE run_id = ? ORDER BY id', [r.id]) : [];
};
export { srcRef };
