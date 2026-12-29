import crypto from 'crypto';
import { all, get, run, tx, todayStr, addDays, periodNow, getSettings, monthName, nowStr } from '../db.js';
import { ENTITIES } from './entities.js';

const hpdNow = async () => Number((await getSettings()).hours_per_day) || 8;
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
export const periodEnd = (p) => { const [y, m] = p.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
export function weekdays(a, b) {
  let n = 0;
  for (let d = new Date(`${a}T00:00:00Z`), e = new Date(`${b}T00:00:00Z`); d <= e; d.setUTCDate(d.getUTCDate() + 1)) { const w = d.getUTCDay(); if (w !== 0 && w !== 6) n += 1; }
  return n;
}
/** A reference that links app-only notes to a source record, or to an app row that was never synced. */
export const refOfProject = (p) => p.source_ref || `local:project:${p.id}`;
const parseRef = (p) => { const m = String(p || '').match(/^([^:]+):(project|customer|employee|assignment|task|timesheet|attendance):(.+)$/); return m ? { sys: m[1], entity: m[2], id: m[3] } : null; };
const srcProjectId = (p) => { const r = parseRef(p.source_ref); return r?.entity === 'project' ? r.id : null; };
const synced = async () => ({
  employees: (await get('SELECT COUNT(*) AS n FROM src_employee')).n > 0,
  timesheets: (await get('SELECT COUNT(*) AS n FROM src_timesheet')).n > 0,
  tasks: (await get('SELECT COUNT(*) AS n FROM src_task')).n > 0
});
export const syncedKinds = synced;

// ------------------------------------------------------------------ utilisation and capacity
export async function utilisation(period = periodNow()) {
  const hpd = await hpdNow();
  const today = todayStr();
  const start = `${period}-01`;
  const end = periodEnd(period) < today ? periodEnd(period) : today;
  const emps = await all(
    "SELECT * FROM src_employee WHERE is_deleted = 0 AND status = 'active' ORDER BY name"
  );
  const rows = await Promise.all(emps.map(async e => {
    const wd = weekdays(start, end);
    const off = (await all(
      "SELECT kind, work_date FROM src_attendance WHERE employee_id = ? AND is_deleted = 0 AND work_date BETWEEN ? AND ? AND kind IN ('leave','holiday','half_day')",
      [e.source_id, start, end]
    ))
      .reduce((s, a) => { const w = new Date(`${a.work_date}T00:00:00Z`).getUTCDay(); return w === 0 || w === 6 ? s : s + (a.kind === 'half_day' ? 0.5 : 1); }, 0);
    const t = await get(
      `SELECT COALESCE(SUM(hours),0) AS logged, COALESCE(SUM(CASE WHEN billable=1 AND approval='approved' THEN hours END),0) AS billable_approved,
          COALESCE(SUM(CASE WHEN approval IN ('draft','submitted') THEN hours END),0) AS pending, COALESCE(SUM(CASE WHEN billable=0 THEN hours END),0) AS nonbillable
          FROM src_timesheet WHERE employee_id = ? AND is_deleted = 0 AND approval <> 'rejected' AND work_date BETWEEN ? AND ?`,
      [e.source_id, start, end]
    );
    const alloc = (await get(
      'SELECT COALESCE(SUM(allocation_pct),0) AS p FROM src_assignment WHERE employee_id = ? AND is_deleted = 0 AND start_date <= ? AND end_date >= ?',
      [e.source_id, today, today]
    )).p;
    const capacity = Math.max(0, (wd - off) * hpd);
    const util = capacity ? t.logged / capacity : 0;
    const flags = [];
    if (alloc > 100) flags.push('Allocated above 100%');
    if (capacity && util > 1.1) flags.push('Logged above capacity');
    if (capacity && util < 0.6 && end >= addDays(start, 14)) flags.push('Logged well below capacity');
    if (alloc === 0) flags.push('Not assigned to any project');
    return { employee_id: e.source_id, name: e.name, title: e.title, leave_days: off, capacity_hours: r1(capacity), logged_hours: r1(t.logged), billable_hours: r1(t.billable_approved), pending_hours: r1(t.pending), nonbillable_hours: r1(t.nonbillable), utilisation_pct: Math.round(util * 100), allocated_pct: alloc, flags };
  }));
  return { period, label: monthName(period), through: end, hours_per_day: hpd, rows, available: (await synced()).employees };
}

// ------------------------------------------------------------------ hours
export async function hoursSummary(period = periodNow()) {
  const hpd = await hpdNow();
  const start = `${period}-01`;
  const end = periodEnd(period);
  const bySid = new Map((await all('SELECT * FROM projects WHERE source_ref IS NOT NULL')).map((p) => [p.source_ref.split(':').slice(2).join(':'), p]));
  const rows = await all(`SELECT project_id, source_system, COUNT(DISTINCT employee_id) AS people,
      COALESCE(SUM(CASE WHEN approval <> 'rejected' THEN hours END),0) AS logged,
      COALESCE(SUM(CASE WHEN billable=1 AND approval='approved' THEN hours END),0) AS approved_billable,
      COALESCE(SUM(CASE WHEN billable=1 AND approval IN ('draft','submitted') THEN hours END),0) AS pending_billable,
      COALESCE(SUM(CASE WHEN billable=0 AND approval <> 'rejected' THEN hours END),0) AS nonbillable,
      COALESCE(SUM(CASE WHEN approval='rejected' THEN hours END),0) AS rejected
      FROM src_timesheet WHERE is_deleted = 0 AND work_date BETWEEN ? AND ? GROUP BY project_id, source_system`, [start, end]);
  const out = (await Promise.all(rows.map(async r => {
    const p = bySid.get(r.project_id);
    const src = await get('SELECT name FROM src_project WHERE source_id = ?', [r.project_id]);
    const value = p ? (r.approved_billable / hpd) * p.rate_per_day : 0;
    return { project_id: p?.id ?? null, ref: p ? refOfProject(p) : null, name: p?.name || src?.name || r.project_id, logged: r1(r.logged), approved_billable: r1(r.approved_billable), pending_billable: r1(r.pending_billable), nonbillable: r1(r.nonbillable), rejected: r1(r.rejected), people: r.people, value: Math.round(value) };
  }))).sort((a, b) => b.logged - a.logged);
  const sum = (k) => r1(out.reduce((s, r) => s + r[k], 0));
  return { period, label: monthName(period), hours_per_day: hpd, rows: out, totals: { logged: sum('logged'), approved_billable: sum('approved_billable'), pending_billable: sum('pending_billable'), nonbillable: sum('nonbillable'), rejected: sum('rejected'), value: out.reduce((s, r) => s + r.value, 0) }, available: (await synced()).timesheets };
}

export async function hoursDetail(projectId, period = periodNow()) {
  const p = await get('SELECT * FROM projects WHERE id = ?', [projectId]);
  const sid = p && srcProjectId(p);
  if (!sid) return [];
  return await all(
    `SELECT e.name AS person, t.work_date, t.hours, t.billable, t.approval, t.source_id FROM src_timesheet t LEFT JOIN src_employee e ON e.source_id = t.employee_id
      WHERE t.project_id = ? AND t.is_deleted = 0 AND t.work_date BETWEEN ? AND ? ORDER BY t.work_date DESC, e.name LIMIT 300`,
    [sid, `${period}-01`, periodEnd(period)]
  );
}

// ------------------------------------------------------------------ project health
export async function projectHealth() {
  const today = todayStr();
  const hpd = await hpdNow();
  const projects = await all(
    "SELECT p.*, c.name AS client_name, u.name AS owner_name FROM projects p JOIN clients c ON c.id = p.client_id JOIN users u ON u.id = p.owner_id WHERE p.status <> 'closed' ORDER BY p.name"
  );
  return (await Promise.all(projects.map(async p => {
    const sid = srcProjectId(p);
    const ref = refOfProject(p);
    const reasons = [];
    let red = false;
    let amber = false;
    const m = { open_tasks: 0, overdue_tasks: 0, next_milestone: null, overdue_milestones: 0, blockers: 0, pending_hours: 0, team: 0, followups_overdue: 0, review_items: 0, invoices_overdue: 0 };
    if (sid) {
      const t = await get(
        `SELECT COALESCE(SUM(status <> 'done'),0) AS open_tasks, COALESCE(SUM(status <> 'done' AND due_date < ?),0) AS overdue, COALESCE(SUM(status <> 'done' AND is_milestone = 1 AND due_date < ?),0) AS od_ms FROM src_task WHERE project_id = ? AND is_deleted = 0`,
        [today, today, sid]
      );
      Object.assign(m, { open_tasks: t.open_tasks, overdue_tasks: t.overdue, overdue_milestones: t.od_ms });
      m.next_milestone = await get(
        "SELECT title, due_date FROM src_task WHERE project_id = ? AND is_deleted = 0 AND is_milestone = 1 AND status <> 'done' AND due_date >= ? ORDER BY due_date LIMIT 1",
        [sid, today]
      );
      m.pending_hours = r1((await get(
        "SELECT COALESCE(SUM(hours),0) AS h FROM src_timesheet WHERE project_id = ? AND is_deleted = 0 AND billable = 1 AND approval IN ('draft','submitted') AND work_date < ?",
        [sid, addDays(today, -7)]
      )).h);
      m.team = (await get(
        'SELECT COUNT(DISTINCT employee_id) AS n FROM src_assignment WHERE project_id = ? AND is_deleted = 0 AND start_date <= ? AND end_date >= ?',
        [sid, today, today]
      )).n;
    } else m.team = (await get(
      'SELECT COUNT(DISTINCT resource_id) AS n FROM allocations WHERE project_id = ? AND start_date <= ? AND end_date >= ?',
      [p.id, today, today]
    )).n;
    const taskRefs = sid ? (await all(
      'SELECT source_system, source_id FROM src_task WHERE project_id = ? AND is_deleted = 0',
      [sid]
    )).map((t) => `${t.source_system}:task:${t.source_id}`) : [];
    const refs = [ref, ...taskRefs];
    const blockers = refs.length ? await all(
      `SELECT severity FROM app_blocker WHERE resolved_at IS NULL AND ref IN (${refs.map(() => '?').join(',')})`,
      refs
    ) : [];
    m.blockers = blockers.length;
    m.followups_overdue = refs.length ? (await get(
      `SELECT COUNT(*) AS n FROM app_followup WHERE status = 'open' AND due_date < ? AND ref IN (${refs.map(() => '?').join(',')})`,
      [today, ...refs]
    )).n : 0;
    m.review_items = (await get(
      "SELECT COUNT(*) AS n FROM app_billing_review WHERE status = 'open' AND project_id = ?",
      [p.id]
    )).n;
    m.invoices_overdue = (await get(
      "SELECT COUNT(*) AS n FROM invoices WHERE project_id = ? AND status = 'sent' AND due_on < ?",
      [p.id, addDays(today, -30)]
    )).n;
    if (blockers.some((b) => b.severity === 'high')) { red = true; reasons.push('A high severity blocker is open.'); } else if (blockers.length) { amber = true; reasons.push(`${blockers.length} open blocker${blockers.length > 1 ? 's' : ''}.`); }
    if (m.overdue_tasks >= 3 || m.overdue_milestones) { red = true; reasons.push(m.overdue_milestones ? `${m.overdue_milestones} milestone${m.overdue_milestones > 1 ? 's are' : ' is'} overdue.` : `${m.overdue_tasks} tasks are overdue.`); } else if (m.overdue_tasks) { amber = true; reasons.push(`${m.overdue_tasks} overdue task${m.overdue_tasks > 1 ? 's' : ''}.`); }
    if (p.end_date && p.end_date < today && p.status === 'active') { red = true; reasons.push('The planned end date has passed and the project is still active.'); }
    if (m.invoices_overdue) { red = true; reasons.push(`${m.invoices_overdue} invoice${m.invoices_overdue > 1 ? 's are' : ' is'} more than 30 days past due.`); }
    if (m.pending_hours > 0) { amber = true; reasons.push(`${m.pending_hours} billable hours are not approved after more than a week.`); }
    if (m.followups_overdue) { amber = true; reasons.push(`${m.followups_overdue} follow-up${m.followups_overdue > 1 ? 's are' : ' is'} overdue.`); }
    if (m.review_items) { amber = true; reasons.push(`${m.review_items} billing review item${m.review_items > 1 ? 's' : ''} open.`); }
    if (p.status === 'on_hold') { amber = true; reasons.push('The project is on hold at the source.'); }
    return { id: p.id, ref, synced: !!sid, name: p.name, client_id: p.client_id, client: p.client_name, owner: p.owner_name, status: p.status, start_date: p.start_date, end_date: p.end_date, rate_per_day: p.rate_per_day, hpd, rag: red ? 'red' : amber ? 'amber' : 'green', reasons, metrics: m };
  }))).sort((a, b) => ({ red: 0, amber: 1, green: 2 }[a.rag] - { red: 0, amber: 1, green: 2 }[b.rag]) || a.name.localeCompare(b.name));
}

// ------------------------------------------------------------------ billing review
const fp = (code, ref, detail) => crypto.createHash('sha256').update(`${code}|${ref}|${detail}`).digest('hex').slice(0, 40);

/** Looks for hours that should be checked before they are billed. Each finding is kept until a person approves it or holds it back. */
export async function detectBillingReview() {
  const today = todayStr();
  const hpd = await hpdNow();
  const from = addDays(today, -62);
  const empRows = await all('SELECT source_id, source_system, name FROM src_employee');
  const emps = new Map(empRows.map((e) => [e.source_id, e.name]));
  const empSys = new Map(empRows.map((e) => [e.source_id, e.source_system]));
  const projBy = new Map((await all('SELECT * FROM projects WHERE source_ref IS NOT NULL')).map((p) => [p.source_ref.split(':').slice(2).join(':'), p]));
  const srcProj = new Map((await all('SELECT * FROM src_project')).map((p) => [p.source_id, p]));
  const pref = (pid) => `${srcProj.get(pid)?.source_system || 'local'}:project:${pid}`;
  const eref = (e) => `${empSys.get(e) || 'local'}:employee:${e}`;
  const found = [];
  const proj = (sys, pid) => projBy.get(pid) || null;
  const nameOf = (pid) => srcProj.get(pid)?.name || pid;
  const add = (o) => found.push(o);

  for (const r of await all(
    `SELECT source_system AS sys, employee_id AS e, project_id AS pid, substr(work_date,1,7) AS period, SUM(hours) AS h, MIN(work_date) AS first_day FROM src_timesheet
        WHERE is_deleted = 0 AND billable = 1 AND approval IN ('draft','submitted') AND work_date < ? AND work_date >= ? GROUP BY source_system, employee_id, project_id, substr(work_date,1,7)`,
    [addDays(today, -7), from]
  )) {
    const p = proj(r.sys, r.pid);
    add({ code: 'hours_unapproved', severity: r.h > 40 ? 'high' : 'warn', ref: pref(r.pid), project_id: p?.id ?? null, period: r.period, hours: r.h,
      title: `${emps.get(r.e) || r.e}: ${r1(r.h)} billable hours not approved`, detail: `${r1(r.h)} hours on ${nameOf(r.pid)} since ${r.first_day} are still waiting for approval at the source.`, amount: p ? (r.h / hpd) * p.rate_per_day : null });
  }
  for (const r of await all(
    `SELECT t.source_system AS sys, t.source_id AS sid, t.employee_id AS e, t.project_id AS pid, t.work_date, t.hours, a.kind FROM src_timesheet t
        JOIN src_attendance a ON a.employee_id = t.employee_id AND a.work_date = t.work_date AND a.is_deleted = 0 AND a.kind IN ('leave','holiday')
        WHERE t.is_deleted = 0 AND t.billable = 1 AND t.approval <> 'rejected' AND t.work_date >= ?`,
    [from]
  )) {
    const p = proj(r.sys, r.pid);
    add({ code: 'hours_on_leave', severity: 'high', ref: `${r.sys}:timesheet:${r.sid}`, project_id: p?.id ?? null, period: r.work_date.slice(0, 7), hours: r.hours,
      title: `${emps.get(r.e) || r.e}: ${r1(r.hours)} billable hours on a day of ${r.kind === 'holiday' ? 'holiday' : 'leave'}`, detail: `${r.work_date}: hours on ${nameOf(r.pid)} were logged on a day marked as ${r.kind}.`, amount: p ? (r.hours / hpd) * p.rate_per_day : null });
  }
  for (const r of await all(
    `SELECT t.source_system AS sys, t.source_id AS sid, t.employee_id AS e, t.project_id AS pid, t.work_date, t.hours FROM src_timesheet t
        WHERE t.is_deleted = 0 AND t.billable = 1 AND t.approval <> 'rejected' AND t.work_date >= ? AND NOT EXISTS (SELECT 1 FROM src_assignment a WHERE a.employee_id = t.employee_id AND a.project_id = t.project_id AND a.is_deleted = 0 AND a.start_date <= t.work_date AND a.end_date >= t.work_date)`,
    [from]
  )) {
    const p = proj(r.sys, r.pid);
    add({ code: 'hours_no_assignment', severity: 'warn', ref: `${r.sys}:timesheet:${r.sid}`, project_id: p?.id ?? null, period: r.work_date.slice(0, 7), hours: r.hours,
      title: `${emps.get(r.e) || r.e}: hours with no assignment`, detail: `${r.work_date}: ${r1(r.hours)} hours on ${nameOf(r.pid)}, but ${emps.get(r.e) || r.e} was not assigned to it on that date.`, amount: p ? (r.hours / hpd) * p.rate_per_day : null });
  }
  for (const r of await all(
    `SELECT source_system AS sys, employee_id AS e, work_date, SUM(hours) AS h FROM src_timesheet WHERE is_deleted = 0 AND approval <> 'rejected' AND work_date >= ? GROUP BY source_system, employee_id, work_date HAVING SUM(hours) > 12`,
    [from]
  )) {
    add({ code: 'excess_daily_hours', severity: 'warn', ref: eref(r.e), project_id: null, period: r.work_date.slice(0, 7), hours: r.h,
      title: `${emps.get(r.e) || r.e}: ${r1(r.h)} hours logged on one day`, detail: `${r.work_date}: more than 12 hours across all projects.`, amount: null });
  }
  for (const r of await all(
    `SELECT t.source_system AS sys, t.project_id AS pid, substr(t.work_date,1,7) AS period, SUM(t.hours) AS h, p.status, p.end_date FROM src_timesheet t JOIN src_project p ON p.source_id = t.project_id
        WHERE t.is_deleted = 0 AND t.billable = 1 AND t.approval <> 'rejected' AND t.work_date >= ? AND (p.status IN ('closed','on_hold') OR (p.end_date IS NOT NULL AND t.work_date > p.end_date)) GROUP BY t.source_system, t.project_id, substr(t.work_date,1,7), p.status, p.end_date`,
    [from]
  )) {
    const p = proj(r.sys, r.pid);
    add({ code: 'inactive_project_hours', severity: 'warn', ref: pref(r.pid), project_id: p?.id ?? null, period: r.period, hours: r.h,
      title: `${nameOf(r.pid)}: ${r1(r.h)} billable hours after the project closed or paused`, detail: `The project is ${r.status}${r.end_date ? ` with an end date of ${r.end_date}` : ''}, but billable hours were logged against it.`, amount: p ? (r.h / hpd) * p.rate_per_day : null });
  }
  for (const r of await all(
    `SELECT br.id, br.source_ref, br.billable_days, br.rate, br.period, br.project_id, br.invoice_id, i.invoice_no FROM billing_records br JOIN invoices i ON i.id = br.invoice_id WHERE br.source_ref LIKE '%:ts:%'`
  )) {
    const [sys, , e, pid, period] = r.source_ref.split(':');
    const h = (await get(
      "SELECT COALESCE(SUM(hours),0) AS h FROM src_timesheet WHERE is_deleted = 0 AND billable = 1 AND approval = 'approved' AND employee_id = ? AND project_id = ? AND substr(work_date,1,7) = ?",
      [e, pid, period]
    )).h;
    const diff = h - r.billable_days * hpd;
    if (Math.abs(diff) > 0.5) add({ code: 'changed_after_invoice', severity: 'high', ref: pref(pid), project_id: r.project_id, period, hours: diff,
      title: `${emps.get(e) || e}: hours changed after invoice ${r.invoice_no}`, detail: `Invoice ${r.invoice_no} bills ${r1(r.billable_days * hpd)} hours; the source now shows ${r1(h)} approved billable hours (${diff > 0 ? '+' : ''}${r1(diff)}). The invoice was not changed.`, amount: (diff / hpd) * r.rate });
  }
  for (const r of await all(
    "SELECT br.*, p.name FROM billing_records br JOIN projects p ON p.id = br.project_id WHERE br.invoice_id IS NULL AND br.source_ref LIKE '%:ts:%' AND (br.rate IS NULL OR br.rate <= 0)"
  )) {
    add({ code: 'missing_rate', severity: 'high', ref: `local:project:${r.project_id}`, project_id: r.project_id, period: r.period, hours: r.billable_days * hpd,
      title: `${r.name}: approved hours with no rate`, detail: `${r1(r.billable_days * hpd)} approved hours in ${r.period} have no daily rate, so they would be invoiced at zero.`, amount: null });
  }

  const seen = new Set();
  let created = 0;
  await tx(async () => {
    const now = nowStr();
    for (const f of found) {
      const key = fp(f.code, f.ref, f.detail);
      if (seen.has(key)) continue;
      seen.add(key);
      const hit = await get('SELECT id FROM app_billing_review WHERE fingerprint = ?', [key]);
      if (hit) await run(
        "UPDATE app_billing_review SET last_seen_at = ?, status = CASE WHEN status = 'cleared' THEN 'open' ELSE status END WHERE id = ?",
        [now, hit.id]
      );
      else { await run(
        'INSERT INTO app_billing_review (fingerprint, code, severity, ref, project_id, period, title, detail, hours, amount) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [key, f.code, f.severity, f.ref, f.project_id, f.period, f.title, f.detail, f.hours == null ? null : r1(f.hours), f.amount == null ? null : Math.round(f.amount)]
      ); created += 1; }
    }
    for (const r of await all("SELECT id, fingerprint FROM app_billing_review WHERE status = 'open'")) if (!seen.has(r.fingerprint)) await run(
      "UPDATE app_billing_review SET status = 'cleared', reviewed_at = ? WHERE id = ?",
      [now, r.id]
    );
  });
  return { found: seen.size, created };
}

export const REVIEW_CODES = {
  hours_unapproved: 'Hours not approved', hours_on_leave: 'Hours on leave or holiday', hours_no_assignment: 'Hours with no assignment', excess_daily_hours: 'Over 12 hours in a day',
  inactive_project_hours: 'Hours on a closed or paused project', changed_after_invoice: 'Changed after invoicing', missing_rate: 'No daily rate',
};

// ------------------------------------------------------------------ observations written by rules (the model adds its own on request)
export async function refreshObservations() {
  const health = (await projectHealth()).filter((p) => p.rag !== 'green');
  await tx(async () => {
    await run("DELETE FROM app_ai_observation WHERE origin = 'rules'");
    for (const p of health) await run(
      "INSERT INTO app_ai_observation (ref, kind, body, origin) VALUES (?,?,?,'rules')",
      [p.ref, p.rag, `${p.rag === 'red' ? 'Needs attention' : 'Watch'}: ${p.reasons.join(' ')}`]
    );
  });
}

// ------------------------------------------------------------------ management report
export async function portfolioReport() {
  const today = todayStr();
  const period = periodNow();
  const prev = (() => { const [y, m] = period.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; })();
  const health = await projectHealth();
  const hoursNow = await hoursSummary(period);
  const hoursPrev = await hoursSummary(prev);
  const util = await utilisation(period);
  const avg = util.rows.length ? Math.round(util.rows.reduce((s, r) => s + r.utilisation_pct, 0) / util.rows.length) : null;
  const blockers = (await all(
    "SELECT b.*, u.name AS by_name FROM app_blocker b JOIN users u ON u.id = b.raised_by WHERE b.resolved_at IS NULL ORDER BY b.raised_at"
  )).map((b) => ({ ...b, age_days: Math.max(0, Math.round((Date.parse(today) - Date.parse(b.raised_at.slice(0, 10))) / 86400000)) }));
  const followups = await all(
    "SELECT f.*, u.name AS owner_name FROM app_followup f JOIN users u ON u.id = f.owner_id WHERE f.status = 'open' ORDER BY f.due_date"
  );
  const review = await all(
    "SELECT code, severity, COUNT(*) AS n, COALESCE(SUM(amount),0) AS amount FROM app_billing_review WHERE status = 'open' GROUP BY code, severity"
  );
  const unbilled = await get(
    "SELECT COALESCE(SUM(billable_days * rate),0) AS amount, COUNT(*) AS `lines` FROM billing_records WHERE invoice_id IS NULL AND period < ?",
    [period]
  );
  return {
    period, prev_period: prev, label: monthName(period),
    health: { red: health.filter((p) => p.rag === 'red').length, amber: health.filter((p) => p.rag === 'amber').length, green: health.filter((p) => p.rag === 'green').length, projects: health },
    hours: { now: hoursNow.totals, prev: hoursPrev.totals, by_project: hoursNow.rows },
    utilisation: { average_pct: avg, under: util.rows.filter((r) => r.flags.some((f) => /below/.test(f))).length, over: util.rows.filter((r) => r.flags.some((f) => /above/.test(f))).length },
    blockers, followups: { open: followups.length, overdue: followups.filter((f) => f.due_date < today).length, items: followups.slice(0, 50) },
    billing_review: { open: review.reduce((s, r) => s + r.n, 0), amount: review.reduce((s, r) => s + r.amount, 0), by_code: review.map((r) => ({ ...r, label: REVIEW_CODES[r.code] || r.code })) },
    unbilled: { amount: Math.round(unbilled.amount), lines: unbilled.lines },
  };
}
export { ENTITIES };
