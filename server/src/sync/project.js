import { all, get, run, tx, todayStr, getSettings } from '../db.js';
import { ENTITIES } from './entities.js';

/** The reference stored on an app row that came from a source record. */
export const srcRef = (sys, entity, id) => `${sys}:${entity}:${id}`;
const mirror = async (entity, sourceId) => await get(
  `SELECT * FROM ${ENTITIES[entity].table} WHERE source_id = ? ORDER BY is_deleted LIMIT 1`,
  [String(sourceId)]
);
const appRow = async (table, entity, sourceId) => { const m = await mirror(entity, sourceId); return m ? await get(
  `SELECT * FROM ${table} WHERE source_ref = ?`,
  [srcRef(m.source_system, entity, sourceId)]
) : null; };
const same = (a, b) => (a ?? null) === (b ?? null);

async function patch(table, row, changes) {
  const keys = Object.keys(changes).filter((k) => !same(row[k], changes[k]));
  if (!keys.length) return false;
  await run(
    `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
    [...keys.map((k) => changes[k]), row.id]
  );
  return true;
}

const projectors = {
  async customer() {
    const out = { created: 0, updated: 0, adopted: 0 };
    for (const s of await all('SELECT * FROM src_customer WHERE is_deleted = 0')) {
      const ref = srcRef(s.source_system, 'customer', s.source_id);
      let row = await get('SELECT * FROM clients WHERE source_ref = ?', [ref]);
      const vals = { name: s.name, gstin: s.gstin, state_code: s.state_code, address: s.address, contact_email: s.contact_email, payment_terms_days: s.payment_terms_days ?? 30 };
      if (!row) {
        row = await get(
          'SELECT * FROM clients WHERE source_ref IS NULL AND lower(name) = lower(?)',
          [s.name]
        );
        if (row) { await run('UPDATE clients SET source_ref = ? WHERE id = ?', [ref, row.id]); out.adopted += 1; }
      }
      if (!row) { await run(
        'INSERT INTO clients (name, payment_terms_days, avg_days_to_pay, gstin, state_code, address, contact_email, source_ref) VALUES (?,?,?,?,?,?,?,?)',
        [vals.name, vals.payment_terms_days, vals.payment_terms_days, vals.gstin, vals.state_code, vals.address, vals.contact_email, ref]
      ); out.created += 1; } else if (await patch('clients', row, vals)) out.updated += 1;
    }
    return out;
  },
  async employee() {
    const out = { created: 0, updated: 0, adopted: 0 };
    for (const s of await all('SELECT * FROM src_employee')) {
      const ref = srcRef(s.source_system, 'employee', s.source_id);
      const active = s.is_deleted || s.status === 'inactive' ? 0 : 1;
      let row = await get('SELECT * FROM resources WHERE source_ref = ?', [ref]);
      if (!row && !s.is_deleted) {
        row = await get(
          'SELECT * FROM resources WHERE source_ref IS NULL AND lower(name) = lower(?)',
          [s.name]
        );
        if (row) { await run('UPDATE resources SET source_ref = ? WHERE id = ?', [ref, row.id]); out.adopted += 1; }
      }
      const user = s.email ? await get('SELECT id FROM users WHERE lower(email) = lower(?)', [s.email]) : null;
      const vals = { name: s.name, title: s.title || 'Not set', active, ...(user ? { user_id: user.id } : {}) };
      if (!row) { if (active) { await run(
        'INSERT INTO resources (name, title, user_id, source_ref, active) VALUES (?,?,?,?,1)',
        [vals.name, vals.title, user?.id ?? null, ref]
      ); out.created += 1; } } else if (await patch('resources', row, vals)) out.updated += 1;
    }
    return out;
  },
  async project() {
    const out = { created: 0, updated: 0, adopted: 0, waiting: 0 };
    const fallbackOwner = await get(
      "SELECT id FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1"
    );
    for (const s of await all('SELECT * FROM src_project WHERE is_deleted = 0')) {
      const client = await appRow('clients', 'customer', s.customer_id);
      if (!client) { out.waiting += 1; continue; }
      const ref = srcRef(s.source_system, 'project', s.source_id);
      let row = await get('SELECT * FROM projects WHERE source_ref = ?', [ref]);
      if (!row) {
        row = await get(
          'SELECT * FROM projects WHERE source_ref IS NULL AND client_id = ? AND lower(name) = lower(?)',
          [client.id, s.name]
        );
        if (row) { await run('UPDATE projects SET source_ref = ? WHERE id = ?', [ref, row.id]); out.adopted += 1; }
      }
      const owner = s.owner_email ? await get(
        'SELECT id FROM users WHERE lower(email) = lower(?) AND active = 1',
        [s.owner_email]
      ) : null;
      const vals = { client_id: client.id, name: s.name, billing_type: s.billing_type || 'TM', rate_per_day: s.rate_per_day ?? row?.rate_per_day ?? 0, status: s.status, start_date: s.start_date, end_date: s.end_date, ...(owner ? { owner_id: owner.id } : {}) };
      if (!row) { await run(
        'INSERT INTO projects (client_id, name, billing_type, rate_per_day, owner_id, status, start_date, end_date, source_ref) VALUES (?,?,?,?,?,?,?,?,?)',
        [client.id, vals.name, vals.billing_type, vals.rate_per_day, owner?.id ?? fallbackOwner?.id, vals.status, vals.start_date, vals.end_date, ref]
      ); out.created += 1; } else if (await patch('projects', row, vals)) out.updated += 1;
    }
    for (const s of await all('SELECT * FROM src_project WHERE is_deleted = 1')) await run(
      "UPDATE projects SET status = 'closed' WHERE source_ref = ? AND status <> 'closed'",
      [srcRef(s.source_system, 'project', s.source_id)]
    );
    return out;
  },
  async assignment() {
    const out = { created: 0, updated: 0, adopted: 0, waiting: 0 };
    for (const s of await all('SELECT * FROM src_assignment')) {
      const ref = srcRef(s.source_system, 'assignment', s.source_id);
      let row = await get('SELECT * FROM allocations WHERE source_ref = ?', [ref]);
      if (s.is_deleted) { if (row && row.end_date >= todayStr()) { await run(
        'UPDATE allocations SET end_date = ? WHERE id = ?',
        [s.start_date > todayStr() ? s.start_date : todayStr(), row.id]
      ); out.updated += 1; } continue; }
      const res = await appRow('resources', 'employee', s.employee_id);
      const proj = await appRow('projects', 'project', s.project_id);
      if (!res || !proj) { out.waiting += 1; continue; }
      if (!row) {
        const cands = await all(
          'SELECT * FROM allocations WHERE source_ref IS NULL AND resource_id = ? AND project_id = ?',
          [res.id, proj.id]
        );
        if (cands.length === 1) { row = cands[0]; await run('UPDATE allocations SET source_ref = ? WHERE id = ?', [ref, row.id]); out.adopted += 1; }
      }
      const pct = Math.round(((s.allocation_pct ?? 100) * (s.billable_pct ?? 100)) / 100);
      const vals = { resource_id: res.id, project_id: proj.id, start_date: s.start_date, end_date: s.end_date, billable_pct: pct };
      if (!row) { await run(
        'INSERT INTO allocations (resource_id, project_id, start_date, end_date, billable_pct, source_ref) VALUES (?,?,?,?,?,?)',
        [res.id, proj.id, s.start_date, s.end_date, pct, ref]
      ); out.created += 1; } else if (await patch('allocations', row, vals)) out.updated += 1;
    }
    return out;
  },
  /** Approved, billable hours become billing lines (days). A line that is already on an invoice is never edited; the billing review flags the difference instead. */
  async timesheet() {
    const out = { created: 0, updated: 0, adopted: 0, removed: 0, waiting: 0 };
    const hpd = Number((await getSettings()).hours_per_day) || 8;
    const groups = await all(
      `SELECT employee_id, project_id, substr(work_date, 1, 7) AS period, SUM(hours) AS hours, MAX(work_date) AS last_day, MIN(source_system) AS sys
        FROM src_timesheet WHERE is_deleted = 0 AND billable = 1 AND approval = 'approved' GROUP BY employee_id, project_id, substr(work_date, 1, 7)`
    );
    const wanted = new Set();
    for (const g of groups) {
      const res = await appRow('resources', 'employee', g.employee_id);
      const proj = await appRow('projects', 'project', g.project_id);
      if (!res || !proj) { out.waiting += 1; continue; }
      const ref = `${g.sys}:ts:${g.employee_id}:${g.project_id}:${g.period}`;
      wanted.add(ref);
      const asg = await get(
        'SELECT rate_per_day FROM src_assignment WHERE employee_id = ? AND project_id = ? AND is_deleted = 0 AND rate_per_day > 0 AND start_date <= ? AND end_date >= ? LIMIT 1',
        [g.employee_id, g.project_id, g.last_day, g.last_day]
      );
      const asgRate = asg?.rate_per_day || null; // a rate carried by the source assignment wins; otherwise the line keeps the rate it was created with
      const rate = asgRate || proj.rate_per_day || 0;
      const days = Math.round((g.hours / hpd) * 100) / 100;
      let row = await get('SELECT * FROM billing_records WHERE source_ref = ?', [ref]);
      if (!row) {
        row = await get(
          'SELECT * FROM billing_records WHERE source_ref IS NULL AND resource_id = ? AND project_id = ? AND period = ?',
          [res.id, proj.id, g.period]
        );
        if (row) { await run('UPDATE billing_records SET source_ref = ? WHERE id = ?', [ref, row.id]); out.adopted += 1; }
      }
      if (!row) { await run(
        'INSERT INTO billing_records (resource_id, project_id, period, billable_days, rate, source_ref) VALUES (?,?,?,?,?,?)',
        [res.id, proj.id, g.period, days, rate, ref]
      ); out.created += 1; } else if (!row.invoice_id && (await patch(
        'billing_records',
        row,
        { billable_days: days, ...(asgRate ? { rate: asgRate } : {}) }
      ))) out.updated += 1;
    }
    for (const r of await all(
      "SELECT id, source_ref FROM billing_records WHERE source_ref LIKE '%:ts:%' AND invoice_id IS NULL"
    )) {
      if (!wanted.has(r.source_ref)) { await run('DELETE FROM billing_records WHERE id = ?', [r.id]); out.removed += 1; }
    }
    return out;
  },
};

/** Applies the mirror to the app tables. Safe to run again: it only changes rows whose source values differ. */
export async function projectEntity(entity) {
  const fn = projectors[entity];
  if (!fn) return null;
  return await tx(fn);
}
