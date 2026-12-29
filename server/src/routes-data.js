import express from 'express';
import rateLimit from 'express-rate-limit';
import { all, get, run, tx, todayStr, periodNow, nowStr } from './db.js';
import { lead, adminOnly } from './auth.js';
import { audit } from './services/audit.js';
import { observeProject, aiEnabled } from './services/ai.js';
import { ENTITIES, ORDER } from './sync/entities.js';
import { ADAPTERS, checkUrl, tokenEnvOk } from './sync/adapters.js';
import { runFeed, retryDue, getFeed, listFeeds, runAll } from './sync/engine.js';
import { latestRecon } from './sync/recon.js';
import { projectHealth, hoursSummary, hoursDetail, utilisation, detectBillingReview, refreshObservations, portfolioReport, refOfProject, REVIEW_CODES, syncedKinds } from './sync/rules.js';
import { requestWriteback, dispatch, ACTIONS } from './sync/writeback.js';

export const dataApi = express.Router();
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, code, error, extra = {}) => res.status(code).json({ error, ...extra });
const text = (v, max) => String(v ?? '').trim().slice(0, max);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const isPeriod = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const jparse = (s, d = {}) => { try { return JSON.parse(s || ''); } catch { return d; } };
const aiLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `ai${req.user.id}`, validate: false, message: { error: 'You have reached the hourly limit for AI requests. Try again later.' } });
export const FLAGS = { watch: 'Watch closely', escalated: 'Escalated', billing_risk: 'Billing risk', client_sensitive: 'Client sensitive', do_not_chase: 'Do not chase yet' };

// ---------------------------------------------------------------- references
const REF = /^([A-Za-z0-9_-]{1,30}):(project|customer|employee|assignment|attendance|task|timesheet):([A-Za-z0-9_.:\-/]{1,120})$/;
async function resolveRef(ref) {
  const m = REF.exec(String(ref || ''));
  if (!m) return null;
  const [, sys, entity, id] = m;
  if (sys === 'local') { if (entity !== 'project') return null; const p = await get('SELECT id, name FROM projects WHERE id = ?', [id]); return p && { entity, label: p.name, projectId: p.id }; }
  const row = await get(
    `SELECT * FROM ${ENTITIES[entity].table} WHERE source_system = ? AND source_id = ?`,
    [sys, id]
  );
  if (!row) return null;
  if (entity === 'project') { const p = await get('SELECT id FROM projects WHERE source_ref = ?', [ref]); return { entity, label: row.name, projectId: p?.id ?? null }; }
  if (entity === 'task') { const sp = await get(
    'SELECT name, source_system FROM src_project WHERE source_id = ?',
    [row.project_id]
  ); const p = sp && (await get(
    'SELECT id FROM projects WHERE source_ref = ?',
    [`${sp.source_system}:project:${row.project_id}`]
  )); return { entity, label: row.title, parent: sp?.name, projectId: p?.id ?? null }; }
  return { entity, label: row.name || row.title || row.source_id, projectId: null };
}
const needRef = async (res, ref) => { const r = await resolveRef(ref); if (!r) bad(res, 404, 'That record was not found.'); return r; };
const labelOf = async ref => { const r = await resolveRef(ref); return r ? { label: r.label, parent: r.parent || null, entity: r.entity, project_id: r.projectId } : { label: ref, entity: null, parent: null, project_id: null }; };

// ---------------------------------------------------------------- projects
dataApi.get('/projects', lead, h(async (req, res) => res.json({ projects: await projectHealth(), kinds: await syncedKinds() })));
dataApi.get('/projects/:id', lead, h(async (req, res) => {
  const row = await get(
    'SELECT p.*, c.name AS client_name FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.id = ?',
    [req.params.id]
  );
  if (!row) return bad(res, 404, 'Not found.');
  const ref = refOfProject(row);
  const sid = row.source_ref ? row.source_ref.split(':')[2] : null;
  const period = isPeriod(req.query.period) ? req.query.period : periodNow();
  const tasks = sid ? await Promise.all((await all(
    'SELECT * FROM src_task WHERE project_id = ? AND is_deleted = 0 ORDER BY is_milestone DESC, status = \'done\', due_date',
    [sid]
  )).map(async t => {
    const tref = `${t.source_system}:task:${t.source_id}`;
    return { ref: tref, title: t.title, status: t.status, due_date: t.due_date, is_milestone: t.is_milestone, assignee: t.assignee_id ? (await get('SELECT name FROM src_employee WHERE source_id = ?', [t.assignee_id]))?.name : null, overdue: t.status !== 'done' && t.due_date && t.due_date < todayStr(),
      blockers: (await get(
        'SELECT COUNT(*) AS n FROM app_blocker WHERE ref = ? AND resolved_at IS NULL',
        [tref]
      )).n, followups: (await get(
      "SELECT COUNT(*) AS n FROM app_followup WHERE ref = ? AND status = 'open'",
      [tref]
    )).n, comments: (await get('SELECT COUNT(*) AS n FROM app_comment WHERE ref = ?', [tref])).n };
  })) : [];
  const team = sid ? (await all(
    `SELECT a.*, e.name, e.title FROM src_assignment a LEFT JOIN src_employee e ON e.source_id = a.employee_id WHERE a.project_id = ? AND a.is_deleted = 0 ORDER BY a.end_date DESC`,
    [sid]
  )).map((a) => ({ name: a.name, title: a.title, start_date: a.start_date, end_date: a.end_date, allocation_pct: a.allocation_pct, active: a.start_date <= todayStr() && a.end_date >= todayStr() }))
    : (await all(
    'SELECT r.name, r.title, a.start_date, a.end_date, a.billable_pct AS allocation_pct FROM allocations a JOIN resources r ON r.id = a.resource_id WHERE a.project_id = ?',
    [row.id]
  )).map((a) => ({ ...a, active: a.start_date <= todayStr() && a.end_date >= todayStr() }));
  const hrs = (await hoursSummary(period)).rows.find((r) => r.project_id === row.id) || null;
  const invoices = await all(
    'SELECT id, invoice_no, period, amount, status, due_on FROM invoices WHERE project_id = ? ORDER BY period DESC LIMIT 12',
    [row.id]
  );
  const changes = sid ? await all(
    "SELECT field, old_value, new_value, changed_at FROM sync_change WHERE entity = 'project' AND source_id = ? ORDER BY id DESC LIMIT 10",
    [sid]
  ) : [];
  const src = sid ? await get(
    'SELECT source_system, source_id, last_changed_at, last_seen_at FROM src_project WHERE source_id = ?',
    [sid]
  ) : null;
  res.json({
    project: { ...row, ref, synced: !!sid }, health: (await projectHealth()).find((x) => x.id === row.id) || null, tasks, team, hours: hrs, hours_detail: await hoursDetail(row.id, period), period, invoices, changes, source: src,
    overlay: await overlayFor(ref), review: await all(
    "SELECT * FROM app_billing_review WHERE project_id = ? AND status = 'open' ORDER BY severity DESC, period DESC",
    [row.id]
  ),
    owned_by_source: ENTITIES.project.owned,
  });
}));

// ---------------------------------------------------------------- hours and capacity, reports
dataApi.get('/hours', lead, h(async (req, res) => res.json(await hoursSummary(isPeriod(req.query.period) ? req.query.period : periodNow()))));
dataApi.get('/utilisation', lead, h(async (req, res) => res.json(await utilisation(isPeriod(req.query.period) ? req.query.period : periodNow()))));
dataApi.get('/reports', lead, h(async (req, res) => res.json(await portfolioReport())));

// ---------------------------------------------------------------- overlay: app-only information linked to a source record
async function overlayFor(ref) {
  return {
    comments: await all(
      'SELECT c.*, u.name AS author FROM app_comment c JOIN users u ON u.id = c.author_id WHERE c.ref = ? ORDER BY c.id DESC LIMIT 50',
      [ref]
    ),
    followups: await all(
      'SELECT f.*, u.name AS owner_name FROM app_followup f JOIN users u ON u.id = f.owner_id WHERE f.ref = ? ORDER BY f.status, f.due_date',
      [ref]
    ),
    flags: (await all(
      'SELECT f.flag, u.name AS set_by, f.created_at FROM app_flag f JOIN users u ON u.id = f.set_by WHERE f.ref = ?',
      [ref]
    )).map((f) => ({ ...f, label: FLAGS[f.flag] || f.flag })),
    blockers: await all(
      'SELECT b.*, u.name AS raised_by_name FROM app_blocker b JOIN users u ON u.id = b.raised_by WHERE b.ref = ? ORDER BY b.resolved_at IS NOT NULL, b.raised_at DESC',
      [ref]
    ),
    observations: await all(
      'SELECT * FROM app_ai_observation WHERE ref = ? AND dismissed_at IS NULL ORDER BY id DESC LIMIT 6',
      [ref]
    ),
  };
}
dataApi.get('/overlay', lead, async (req, res) => { if (!(await needRef(res, req.query.ref))) return; res.json(await overlayFor(req.query.ref)); });

dataApi.post('/overlay/comment', lead, h(async (req, res) => {
  const r = await needRef(res, req.body?.ref); if (!r) return;
  const body = text(req.body.body, 1000);
  if (!body) return bad(res, 400, 'Write a comment first.');
  let outbox = null;
  if (req.body.send_to_source) {
    try { outbox = await requestWriteback(
      req.user,
      r.entity === 'project' ? 'project.add_note' : 'task.add_comment',
      req.body.ref,
      r.entity === 'project' ? { note: body } : { comment: body }
    ); } catch (e) { return bad(res, e.status || 400, e.message); }
  }
  const id = (await run(
    'INSERT INTO app_comment (ref, body, author_id, outbox_id) VALUES (?,?,?,?)',
    [req.body.ref, body, req.user.id, outbox?.id ?? null]
  )).id;
  await audit(req, 'comment_added', r.entity, req.body.ref, r.label);
  res.json({ id, outbox });
}));
dataApi.post('/overlay/followup', lead, h(async (req, res) => {
  const r = await needRef(res, req.body?.ref); if (!r) return;
  const title = text(req.body.title, 200);
  const owner = await get(
    'SELECT id FROM users WHERE id = ? AND active = 1',
    [Number(req.body.owner_id) || req.user.id]
  );
  if (!title) return bad(res, 400, 'Describe the follow-up.');
  if (!isDate(String(req.body.due_date))) return bad(res, 400, 'Choose a due date.');
  if (!owner) return bad(res, 400, 'Choose who owns it.');
  const id = (await run(
    'INSERT INTO app_followup (ref, title, owner_id, due_date, created_by) VALUES (?,?,?,?,?)',
    [req.body.ref, title, owner.id, req.body.due_date, req.user.id]
  )).id;
  await audit(req, 'followup_added', r.entity, req.body.ref, title);
  res.json({ id });
}));
dataApi.patch('/overlay/followup/:id', lead, h(async (req, res) => {
  const f = await get('SELECT * FROM app_followup WHERE id = ?', [req.params.id]);
  if (!f) return bad(res, 404, 'Not found.');
  const status = req.body?.status === 'done' ? 'done' : 'open';
  await run(
    'UPDATE app_followup SET status = ?, done_at = ?, done_by = ? WHERE id = ?',
    [status, status === 'done' ? nowStr() : null, status === 'done' ? req.user.id : null, f.id]
  );
  await audit(
    req,
    status === 'done' ? 'followup_done' : 'followup_reopened',
    'followup',
    f.id,
    f.title
  );
  res.json({ ok: true });
}));
dataApi.put('/overlay/flag', lead, h(async (req, res) => {
  const r = await needRef(res, req.body?.ref); if (!r) return;
  if (!FLAGS[req.body.flag]) return bad(res, 400, 'That flag does not exist.');
  if (req.body.on) await run(
    'INSERT IGNORE INTO app_flag (ref, flag, set_by) VALUES (?,?,?)',
    [req.body.ref, req.body.flag, req.user.id]
  );
  else await run(
    'DELETE FROM app_flag WHERE ref = ? AND flag = ?',
    [req.body.ref, req.body.flag]
  );
  await audit(
    req,
    req.body.on ? 'flag_set' : 'flag_cleared',
    r.entity,
    req.body.ref,
    req.body.flag
  );
  res.json({ ok: true });
}));
dataApi.post('/overlay/blocker', lead, h(async (req, res) => {
  const r = await needRef(res, req.body?.ref); if (!r) return;
  const reason = text(req.body.reason, 500);
  if (!reason) return bad(res, 400, 'Say what is blocking the work.');
  const severity = ['low', 'medium', 'high'].includes(req.body.severity) ? req.body.severity : 'medium';
  const id = (await run(
    'INSERT INTO app_blocker (ref, reason, severity, raised_by) VALUES (?,?,?,?)',
    [req.body.ref, reason, severity, req.user.id]
  )).id;
  let outbox = null;
  if (req.body.send_to_source && r.entity === 'task') { try { outbox = await requestWriteback(req.user, 'task.set_blocker_flag', req.body.ref, { blocked: true, reason }); } catch (e) { return bad(res, e.status || 400, e.message, { id }); } }
  await audit(req, 'blocker_raised', r.entity, req.body.ref, `${severity}: ${reason}`);
  res.json({ id, outbox });
}));
dataApi.patch('/overlay/blocker/:id', lead, h(async (req, res) => {
  const b = await get('SELECT * FROM app_blocker WHERE id = ?', [req.params.id]);
  if (!b || b.resolved_at) return bad(res, 404, 'Not found.');
  await run(
    'UPDATE app_blocker SET resolved_at = ?, resolved_by = ?, resolution = ? WHERE id = ?',
    [nowStr(), req.user.id, text(req.body?.resolution, 300) || null, b.id]
  );
  await audit(req, 'blocker_resolved', 'blocker', b.id, b.reason);
  res.json({ ok: true });
}));
dataApi.post('/overlay/observation/:id/dismiss', lead, h(async (req, res) => {
  await run(
    'UPDATE app_ai_observation SET dismissed_at = ?, dismissed_by = ? WHERE id = ? AND dismissed_at IS NULL',
    [nowStr(), req.user.id, req.params.id]
  );
  res.json({ ok: true });
}));
dataApi.post('/overlay/observe', lead, aiLimiter, h(async (req, res) => {
  const row = await get('SELECT * FROM projects WHERE id = ?', [Number(req.body?.project_id)]);
  if (!row) return bad(res, 404, 'Not found.');
  const hp = (await projectHealth()).find((p) => p.id === row.id);
  const facts = { project: row.name, status: row.status, health: hp?.rag, reasons: hp?.reasons, open_tasks: hp?.metrics.open_tasks, overdue_tasks: hp?.metrics.overdue_tasks, blockers: hp?.metrics.blockers, unapproved_billable_hours: hp?.metrics.pending_hours, team_size: hp?.metrics.team, billing_review_items: hp?.metrics.review_items, invoices_over_30_days_late: hp?.metrics.invoices_overdue };
  const body = await observeProject(facts);
  await run(
    "INSERT INTO app_ai_observation (ref, kind, body, origin) VALUES (?,?,?,'gemini')",
    [refOfProject(row), 'summary', body]
  );
  await audit(req, 'ai_observation', 'project', row.id, row.name);
  res.json({ ok: true });
}));

// Open follow-ups and blockers across everything
dataApi.get('/followups', lead, h(async (req, res) => {
  const today = todayStr();
  const f = await Promise.all((await all(
    "SELECT f.*, u.name AS owner_name FROM app_followup f JOIN users u ON u.id = f.owner_id WHERE f.status = 'open' ORDER BY f.due_date"
  )).map(async x => ({
    ...x,
    ...(await labelOf(x.ref)),
    overdue: x.due_date < today
  })));
  const b = await Promise.all((await all(
    'SELECT b.*, u.name AS raised_by_name FROM app_blocker b JOIN users u ON u.id = b.raised_by WHERE b.resolved_at IS NULL ORDER BY b.severity = \'high\' DESC, b.raised_at'
  )).map(async x => ({
    ...x,
    ...(await labelOf(x.ref)),
    age_days: Math.max(0, Math.round((Date.parse(today) - Date.parse(x.raised_at.slice(0, 10))) / 86400000))
  })));
  const flags = await Promise.all((await all(
    'SELECT g.ref, g.flag, u.name AS set_by FROM app_flag g JOIN users u ON u.id = g.set_by ORDER BY g.id DESC LIMIT 100'
  )).map(async x => ({
    ...x,
    ...(await labelOf(x.ref)),
    flag_label: FLAGS[x.flag]
  })));
  const done = await Promise.all((await all(
    "SELECT f.*, u.name AS owner_name FROM app_followup f JOIN users u ON u.id = f.owner_id WHERE f.status = 'done' ORDER BY f.done_at DESC LIMIT 15"
  )).map(async x => ({
    ...x,
    ...(await labelOf(x.ref))
  })));
  res.json({ followups: f, blockers: b, flags, done, people: await all('SELECT id, name FROM users WHERE active = 1 ORDER BY name') });
}));

// ---------------------------------------------------------------- billing review
dataApi.get('/review', lead, h(async (req, res) => {
  const status = ['open', 'approved', 'excluded', 'cleared'].includes(req.query.status) ? req.query.status : 'open';
  const rows = await all(
    `SELECT r.*, p.name AS project_name, u.name AS reviewed_by_name FROM app_billing_review r LEFT JOIN projects p ON p.id = r.project_id LEFT JOIN users u ON u.id = r.reviewed_by WHERE r.status = ? ORDER BY r.severity = 'high' DESC, r.period DESC, r.id DESC LIMIT 300`,
    [status]
  );
  const counts = Object.fromEntries((await all('SELECT status, COUNT(*) AS n FROM app_billing_review GROUP BY status')).map((c) => [c.status, c.n]));
  res.json({ rows: rows.map((r) => ({ ...r, code_label: REVIEW_CODES[r.code] || r.code })), counts, codes: REVIEW_CODES, available: (await syncedKinds()).timesheets });
}));
dataApi.post('/review/detect', lead, h(async (req, res) => { const r = await detectBillingReview(); await refreshObservations(); await audit(
  req,
  'review_detect',
  'billing_review',
  null,
  `${r.found} found, ${r.created} new`
); res.json(r); }));
dataApi.patch('/review/:id', lead, h(async (req, res) => {
  const r = await get('SELECT * FROM app_billing_review WHERE id = ?', [req.params.id]);
  if (!r) return bad(res, 404, 'Not found.');
  const status = req.body?.status;
  if (!['open', 'approved', 'excluded'].includes(status)) return bad(res, 400, 'Choose approve, hold back, or reopen.');
  const note = text(req.body.note, 300);
  if (status !== 'open' && !note) return bad(res, 400, 'Add a short note so the decision can be explained later.');
  if (r.severity === 'high' && status === 'approved' && req.user.role !== 'admin' && r.code !== 'hours_unapproved') return bad(res, 403, 'A finance lead must approve high severity items.');
  await run(
    'UPDATE app_billing_review SET status = ?, note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?',
    [status, status === 'open' ? null : note, status === 'open' ? null : req.user.id, status === 'open' ? null : nowStr(), r.id]
  );
  await audit(
    req,
    `review_${status}`,
    'billing_review',
    r.id,
    `${r.title}${note ? `: ${note}` : ''}`
  );
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- sending updates back to source systems
dataApi.get('/writeback', lead, h(async (req, res) => res.json({
  rows: await Promise.all((await all(
    `SELECT o.*, a.name AS requested_by_name, b.name AS approved_by_name FROM sync_outbox o JOIN users a ON a.id = o.requested_by LEFT JOIN users b ON b.id = o.approved_by ORDER BY o.id DESC LIMIT 100`
  )).map(async o => ({
    ...o,
    payload: jparse(o.payload),
    ...(await labelOf(o.ref)),
    action_label: ACTIONS[o.action]?.label || o.action
  }))),
  actions: Object.fromEntries(Object.entries(ACTIONS).map(([k, v]) => [k, v.label])),
})));
dataApi.post('/writeback', lead, h(async (req, res) => {
  try { const r = await requestWriteback(
    req.user,
    String(req.body?.action),
    String(req.body?.ref),
    req.body?.payload
  ); await audit(req, 'writeback_requested', 'outbox', r.id, String(req.body.action)); res.json(r); } catch (e) { bad(res, e.status || 400, e.message); }
}));
dataApi.post('/writeback/:id/:decision', lead, h(async (req, res) => {
  const o = await get('SELECT * FROM sync_outbox WHERE id = ?', [req.params.id]);
  if (!o || o.status !== 'pending') return bad(res, 404, 'There is nothing waiting for a decision here.');
  if (o.requested_by === req.user.id) return bad(res, 403, 'Someone else has to approve what you asked for.');
  if (req.params.decision === 'reject') { await run(
    "UPDATE sync_outbox SET status = 'rejected', approved_by = ?, decided_at = ? WHERE id = ?",
    [req.user.id, nowStr(), o.id]
  ); await audit(req, 'writeback_rejected', 'outbox', o.id, o.action); return res.json({ ok: true }); }
  if (req.params.decision !== 'approve') return bad(res, 400, 'Choose approve or reject.');
  await run(
    "UPDATE sync_outbox SET status = 'approved', approved_by = ?, decided_at = ? WHERE id = ?",
    [req.user.id, nowStr(), o.id]
  );
  await audit(req, 'writeback_approved', 'outbox', o.id, o.action);
  const done = await dispatch(o.id);
  res.json({ status: done.status, error: done.last_error });
}));

// ---------------------------------------------------------------- data sync console (finance lead only)
const AUTHORITY = {
  customer: 'Project or CRM system', employee: 'HR system', project: 'Project or PSA system', assignment: 'Project or PSA system', attendance: 'HR or attendance system', task: 'Project or task tracker', timesheet: 'Timesheet system',
};
const OVERLAYS = ['Manager comments', 'Follow-up status', 'Internal flags', 'Blockers raised in Ledgerline', 'AI observations', 'Billing review decisions'];
dataApi.get('/sync/overview', adminOnly, h(async (req, res) => {
  const feeds = await Promise.all((await listFeeds()).map(async f => {
    const E = ENTITIES[f.entity];
    const lastRun = await get(
      'SELECT * FROM sync_run WHERE feed_id = ? ORDER BY id DESC LIMIT 1',
      [f.id]
    );
    const counts = await get(
      `SELECT COUNT(*) AS total, COALESCE(SUM(is_deleted = 0), 0) AS active FROM ${E.table}`
    );
    const errs = await get(
      "SELECT COALESCE(SUM(status = 'open'),0) AS open, COALESCE(SUM(status = 'parked'),0) AS parked FROM sync_error WHERE feed_id = ? AND severity = 'error' AND status IN ('open','parked')",
      [f.id]
    );
    return { ...f, label: E.label, group: E.group, authority: AUTHORITY[f.entity], fields: Object.keys(E.fields), required: Object.entries(E.fields).filter(([, d]) => d.required).map(([k]) => k), natural: E.natural, owned: E.owned, writes_to: E.projects_to,
      last_run: lastRun, records: counts, errors: errs, recon: await latestRecon(f.id), token_env_set: f.config?.token_env ? !!process.env[f.config.token_env] : null };
  }));
  const missing = ORDER.filter((k) => !feeds.some((f) => f.entity === k));
  res.json({
    feeds, missing: missing.map((k) => ({ entity: k, label: ENTITIES[k].label, authority: AUTHORITY[k], group: ENTITIES[k].group, fields: Object.keys(ENTITIES[k].fields), required: Object.entries(ENTITIES[k].fields).filter(([, d]) => d.required).map(([n]) => n) })),
    sources: await all('SELECT * FROM sync_source ORDER BY code'), adapters: ADAPTERS, overlays: OVERLAYS, writeback_actions: Object.fromEntries(Object.entries(ACTIONS).map(([k, v]) => [k, v.label])),
    approved_hosts: String(process.env.SYNC_ALLOWED_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean),
    runs: await all(
      'SELECT r.*, u.name AS by_name FROM sync_run r LEFT JOIN users u ON u.id = r.by_user_id ORDER BY r.id DESC LIMIT 25'
    ),
    errors: await all(
      "SELECT id, feed_id, entity, source_id, kind, severity, message, attempts, next_retry_at, status, last_at FROM sync_error WHERE status IN ('open','parked') ORDER BY severity = 'error' DESC, id DESC LIMIT 100"
    ),
    outbox: { pending: (await get("SELECT COUNT(*) AS n FROM sync_outbox WHERE status = 'pending'")).n, failed: (await get(
      "SELECT COUNT(*) AS n FROM sync_outbox WHERE status IN ('failed','conflict')"
    )).n },
  });
}));

function cleanMapping(m) {
  const out = {};
  if (!m || typeof m !== 'object') return out;
  for (const k of ['id', 'updated_at', 'deleted']) if (m[k]) out[k] = text(m[k], 80);
  if (m.fields && typeof m.fields === 'object') out.fields = Object.fromEntries(Object.entries(m.fields).slice(0, 40).filter(([k, v]) => /^[a-z_]{1,40}$/.test(k) && v).map(([k, v]) => [k, text(v, 80)]));
  if (m.values && typeof m.values === 'object') out.values = Object.fromEntries(Object.entries(m.values).slice(0, 40).filter(([k]) => /^[a-z_]{1,40}$/.test(k)).map(([k, v]) => [k, Object.fromEntries(Object.entries(v || {}).slice(0, 60).map(([a, b]) => [text(a, 60), String(b).slice(0, 60)]))]));
  return out;
}
dataApi.put('/sync/feeds/:entity', adminOnly, h(async (req, res) => {
  const entity = req.params.entity;
  if (!ENTITIES[entity]) return bad(res, 404, 'Unknown kind of data.');
  const b = req.body || {};
  const system = text(b.source_system, 20).toUpperCase();
  if (!/^[A-Z0-9_-]{2,20}$/.test(system)) return bad(res, 400, 'Give the source system a short code such as HRMS or PSA (letters and digits).');
  if (!ADAPTERS[b.adapter]) return bad(res, 400, 'Choose how data arrives.');
  const mode = b.mode === 'incremental' ? 'incremental' : 'full';
  const freq = Math.max(0, Math.min(1440, Math.round(Number(b.frequency_minutes) || 0)));
  const config = {};
  if (b.adapter === 'http') {
    try { checkUrl(b.config?.url); } catch (e) { return bad(res, 400, e.message); }
    config.url = text(b.config.url, 400);
    if (b.config.token_env) { if (!tokenEnvOk(b.config.token_env)) return bad(res, 400, 'The token name must look like SYNC_TOKEN_HRMS and be set in server/.env.'); config.token_env = b.config.token_env; }
    if (b.config.since_param) config.since_param = text(b.config.since_param, 30).replace(/[^A-Za-z0-9_]/g, '');
  }
  let wbUrl = null;
  if (b.writeback_enabled && b.adapter === 'http' && b.writeback_url) { try { checkUrl(b.writeback_url); } catch (e) { return bad(res, 400, e.message); } wbUrl = text(b.writeback_url, 400); }
  const existing = await get('SELECT * FROM sync_feed WHERE entity = ?', [entity]);
  if (existing && existing.source_system !== system && (await get(`SELECT COUNT(*) AS n FROM ${ENTITIES[entity].table}`)).n) return bad(res, 409, 'This data already came from another source system. A different source would create duplicates, so the code cannot change after the first load.');
  const mapping = JSON.stringify(cleanMapping(b.mapping));
  await tx(async () => {
    await run(
      'INSERT IGNORE INTO sync_source (code, name) VALUES (?,?)',
      [system, text(b.source_name, 80) || system]
    );
    if (b.source_name) await run(
      'UPDATE sync_source SET name = ? WHERE code = ?',
      [text(b.source_name, 80), system]
    );
    if (existing) await run(
      'UPDATE sync_feed SET source_system = ?, adapter = ?, config = ?, mapping = ?, mode = ?, frequency_minutes = ?, enabled = ?, writeback_enabled = ?, writeback_url = ? WHERE id = ?',
      [system, b.adapter, JSON.stringify(config), mapping, mode, freq, b.enabled === false ? 0 : 1, b.writeback_enabled ? 1 : 0, wbUrl, existing.id]
    );
    else await run(
      'INSERT INTO sync_feed (entity, source_system, adapter, config, mapping, mode, frequency_minutes, enabled, writeback_enabled, writeback_url) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [entity, system, b.adapter, JSON.stringify(config), mapping, mode, freq, b.enabled === false ? 0 : 1, b.writeback_enabled ? 1 : 0, wbUrl]
    );
  });
  await audit(
    req,
    'sync_feed_saved',
    'feed',
    entity,
    `${system}, ${b.adapter}, ${mode}, every ${freq || 'manual'} min`
  );
  res.json({ ok: true });
}));
const feedOr404 = async (req, res) => { const f = await getFeed(req.params.id); if (!f) bad(res, 404, 'Not found.'); return f; };
dataApi.post('/sync/feeds/:id/run', adminOnly, h(async (req, res) => {
  const f = await feedOr404(req, res); if (!f) return;
  if (f.adapter === 'upload') return bad(res, 400, 'This feed takes uploads. Upload a file instead.');
  await audit(req, 'sync_run', 'feed', f.entity, 'manual');
  try { res.json(await runFeed(f.id, { trigger: 'manual', userId: req.user.id, allowMassDelete: !!req.body?.allow_removals })); } catch (e) { bad(res, e.status || 500, e.message); }
}));
dataApi.post('/sync/upload/:id', adminOnly, express.json({ limit: '8mb' }), h(async (req, res) => {
  const f = await feedOr404(req, res); if (!f) return;
  await audit(
    req,
    'sync_upload',
    'feed',
    f.entity,
    `${Array.isArray(req.body) ? req.body.length : req.body?.records?.length ?? 0} records`
  );
  try { res.json(await runFeed(f.id, { trigger: 'upload', uploaded: req.body, userId: req.user.id, allowMassDelete: req.body?.allow_removals === true })); } catch (e) { bad(res, e.status || 400, e.message); }
}));
dataApi.post('/sync/run-all', adminOnly, h(async (req, res) => { await audit(req, 'sync_run', 'feed', 'all', 'manual'); res.json(await runAll({ trigger: 'manual', userId: req.user.id })); }));
dataApi.post('/sync/retry', adminOnly, h(async (req, res) => { await audit(req, 'sync_retry', 'feed', null, req.body?.force ? 'forced' : 'due'); res.json(await retryDue({ force: !!req.body?.force })); }));
dataApi.post('/sync/errors/:id/:action', adminOnly, h(async (req, res) => {
  const e = await get('SELECT * FROM sync_error WHERE id = ?', [req.params.id]);
  if (!e) return bad(res, 404, 'Not found.');
  const note = text(req.body?.note, 300);
  if (req.params.action === 'retry') { const r = await retryDue({ feedId: e.feed_id, force: true }); return res.json(r); }
  if (!['park', 'ignore'].includes(req.params.action)) return bad(res, 400, 'Unknown action.');
  if (req.params.action === 'ignore' && !note) return bad(res, 400, 'Say why this can be ignored.');
  await run(
    'UPDATE sync_error SET status = ?, note = ?, resolved_at = ?, next_retry_at = NULL WHERE id = ?',
    [req.params.action === 'park' ? 'parked' : 'resolved', note || null, req.params.action === 'ignore' ? nowStr() : null, e.id]
  );
  await audit(
    req,
    `sync_error_${req.params.action}`,
    'sync_error',
    e.id,
    `${e.entity} ${e.source_id || ''}: ${note}`
  );
  res.json({ ok: true });
}));
dataApi.get('/sync/runs/:id', adminOnly, h(async (req, res) => {
  const r = await get('SELECT * FROM sync_run WHERE id = ?', [req.params.id]);
  if (!r) return bad(res, 404, 'Not found.');
  res.json({ run: r, recon: await all('SELECT * FROM sync_recon WHERE run_id = ? ORDER BY id', [r.id]), changes: await all('SELECT * FROM sync_change WHERE run_id = ? ORDER BY id LIMIT 200', [r.id]), errors: await all(
    'SELECT id, source_id, kind, severity, message, status FROM sync_error WHERE run_id = ? ORDER BY id LIMIT 200',
    [r.id]
  ) });
}));
dataApi.get('/sync/sample/:entity', adminOnly, (req, res) => {
  const E = ENTITIES[req.params.entity];
  if (!E) return bad(res, 404, 'Not found.');
  const ex = { text: 'text', email: 'name@example.com', num: 1, date: '2026-01-31', bool: true };
  const rec = { id: 'SRC-0001', updated_at: '2026-01-31T10:00:00Z', ...Object.fromEntries(Object.entries(E.fields).map(([k, d]) => [k, d.type === 'enum' ? d.values[0] : ex[d.type]])) };
  res.json({ records: [rec], control: { count: 1 } });
});
