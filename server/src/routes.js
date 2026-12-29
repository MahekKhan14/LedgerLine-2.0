import express from 'express';
import rateLimit from 'express-rate-limit';
import { q, one, all, get, run, tx, todayStr, periodNow, monthName, nowStr, resetDemo, getSettings, DEFAULT_SETTINGS } from './db.js';
import { DEMO_MODE } from './config.js';
import { csrf, requireAuth, lead, adminOnly } from './auth.js';
import { getTask, listTasks, setTaskStatus, doneBlocker, BLOCKERS } from './services/tasks.js';
import { factsFor, fromTemplate } from './services/messages.js';
import { dispatch, channelStatus, checkTeamsWebhook, sendTeamsTest } from './services/notify.js';
import { seal, unseal } from './services/totp.js';
import { dashboard, leakage, capacity, bottlenecks, activity, clientsOverview } from './services/insights.js';
import { runEscalation } from './services/escalation.js';
import  { aiStatus, testGemini, aiEnabled, draftWithAi, weeklyDigest, askGemini, runReadOnly, parseCommand, EXAMPLES } from './services/ai.js';
import { generateInvoice } from './services/invoicing.js';
import { checkRows, commitRows } from './services/importer.js';
import { bulkPreview } from './services/bulk.js';
import { audit } from './services/audit.js';
import { moneyFor, paymentsFor, recordPayment, voidPayment, METHODS } from './services/payments.js';
import { invoiceDocument, auditPack, STATES } from './services/documents.js';
import { invoiceDetail } from './services/invoiceDetail.js';
import { sendInvoice, pdfName } from './services/delivery.js';
import { invoicePdf } from './services/pdf.js';
import { hashPasswordSync, temporaryPassword } from './services/passwords.js';
import { dataApi } from './routes-data.js';
import { nowMs as clockMs } from './clock.js';

export const api = express.Router();
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, code, error, extra = {}) => res.status(code).json({ error, ...extra });
const longDate = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const text = (v, max) => String(v ?? '').trim().slice(0, max);

api.use(csrf);
api.use(requireAuth);
api.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 1500, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `u${req.user.id}`, validate: false, message: { error: 'Too many requests. Wait a moment and try again.' } }));
const aiLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `ai${req.user.id}`, validate: false, message: { error: 'You have reached the hourly limit for AI requests. Try again later.' } });
const aiIfAsked = (req, res, next) => (req.body?.ai ? aiLimiter(req, res, next) : next());

const isLead = (u) => u.role !== 'employee';
const canAct = (task, user) => isLead(user) || task.owner_id === user.id;
const noOne = (res) => bad(res, 404, 'Not found.');

// ---------------------------------------------------------------- session and settings
api.get('/config', (req, res) => {
  const base = { demo: DEMO_MODE, blockers: BLOCKERS };
  res.json(isLead(req.user) ? { ...base, gemini: aiEnabled(), ai: aiStatus(), ...channelStatus(), autosend: process.env.ESCALATION_AUTOSEND === 'true' } : base);
});
api.get('/users', lead, h(async (req, res) => res.json(await q('SELECT id, name, role FROM users WHERE active = 1 ORDER BY name'))));
api.get('/dashboard', lead, h(async (req, res) => res.json(await dashboard())));
api.get('/activity', lead, h(async (req, res) => res.json(await activity(9))));
api.post('/admin/reset', adminOnly, h(async (req, res) => {
  if (!DEMO_MODE) return bad(res, 403, 'Resetting data is only available in demo mode.');
  await audit(req, 'demo_reset', 'system');
  await resetDemo();
  await audit(req, 'demo_reset_done', 'system');
  res.json({ ok: true });
}));

const SETTING_RULES = {
  company_name: [150], company_gstin: [15], company_state_code: [2], company_address: [300], company_email: [120], sac_code: [10],
  default_gst_rate: [5], hours_per_day: [4], require_2fa: [10], bank_details: [400], invoice_footer: [200], privacy_contact_name: [100], privacy_contact_email: [120], retention_years: [2],
};
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
api.get('/settings', lead, async (req, res) => res.json({ settings: await getSettings(), states: STATES }));
api.put('/settings', adminOnly, async (req, res) => {
  const input = req.body || {};
  const next = {};
  for (const [k, [max]] of Object.entries(SETTING_RULES)) if (k in input) next[k] = text(input[k], max);
  if (next.company_gstin && !GSTIN_RE.test(next.company_gstin.toUpperCase())) return bad(res, 400, 'That GSTIN does not look right. It has 15 characters, for example 29ABCDE1234F1Z5.');
  if (next.company_gstin) next.company_gstin = next.company_gstin.toUpperCase();
  if (next.company_state_code && !STATES[next.company_state_code]) return bad(res, 400, 'Choose a state from the list.');
  if (next.default_gst_rate !== undefined && !(Number(next.default_gst_rate) >= 0 && Number(next.default_gst_rate) <= 28)) return bad(res, 400, 'The GST rate must be between 0 and 28.');
  for (const k of ['company_email', 'privacy_contact_email']) if (next[k] && !EMAIL_RE.test(next[k])) return bad(res, 400, 'Enter a valid email address.');
  if (next.retention_years !== undefined && !(Number(next.retention_years) >= 1 && Number(next.retention_years) <= 30)) return bad(res, 400, 'Retention must be between 1 and 30 years.');
  if (next.hours_per_day !== undefined && !(Number(next.hours_per_day) >= 1 && Number(next.hours_per_day) <= 24)) return bad(res, 400, 'Hours per working day must be between 1 and 24.');
  if (next.require_2fa !== undefined && !['off', 'admins', 'leads', 'all'].includes(next.require_2fa)) return bad(res, 400, 'Choose who must use two-factor sign in.');
  await tx(async () => { for (const [k, v] of Object.entries(next)) await run(
    'INSERT INTO settings (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)',
    [k, v]
  ); });
  await audit(req, 'settings_changed', 'settings', null, Object.keys(next).join(', '));
  res.json({ settings: await getSettings() });
});

// ---------------------------------------------------------------- my own Teams webhook (private delivery)
// Each person can connect their own Teams (Power Automate "post to chat" or an incoming webhook), so reminders reach them alone instead of a shared channel.
api.get('/me/teams', h(async (req, res) => res.json({ connected: !!(await get('SELECT 1 AS x FROM users WHERE id = ? AND teams_webhook IS NOT NULL', [req.user.id])) })));
api.put('/me/teams', h(async (req, res) => {
  const c = checkTeamsWebhook(req.body?.url);
  if (c.error) return bad(res, 400, c.error);
  await run('UPDATE users SET teams_webhook = ? WHERE id = ?', [seal(c.url), req.user.id]);
  await audit(req, 'teams_webhook_set', 'user', req.user.id);
  res.json({ connected: true });
}));
api.delete('/me/teams', h(async (req, res) => {
  await run('UPDATE users SET teams_webhook = NULL WHERE id = ?', [req.user.id]);
  await audit(req, 'teams_webhook_removed', 'user', req.user.id);
  res.json({ connected: false });
}));
api.post('/me/teams/test', h(async (req, res) => {
  const row = await get('SELECT teams_webhook FROM users WHERE id = ?', [req.user.id]);
  if (!row?.teams_webhook) return bad(res, 409, 'Connect your Teams webhook first.');
  try { await sendTeamsTest(unseal(row.teams_webhook), req.user.name); } catch (e) { return bad(res, 502, `Teams did not accept the test message: ${String(e.message).slice(0, 160)}`); }
  res.json({ ok: true });
}));

api.post('/ai/test', adminOnly, aiLimiter, h(async (req, res) => {
  const r = await testGemini();
  await audit(req, 'ai_test', 'settings', null, r.ok ? 'ok' : 'failed');
  res.json(r);
}));

// ---------------------------------------------------------------- people (finance lead only)
const publicAccount = (u) => ({ has_teams_webhook: !!u.has_teams_webhook, id: u.id, name: u.name, email: u.email, role: u.role, manager_id: u.manager_id, channel_pref: u.channel_pref, active: !!u.active, last_login_at: u.last_login_at, locked: !!(u.locked_until && u.locked_until > nowStr()), must_change_password: !!u.must_change_password, totp_enabled: !!u.totp_enabled });
const ACCOUNT_COLS = 'id, name, email, role, manager_id, channel_pref, active, last_login_at, locked_until, must_change_password, totp_enabled, (teams_webhook IS NOT NULL) AS has_teams_webhook';
api.get('/admin/users', adminOnly, async (req, res) => res.json((await all(`SELECT ${ACCOUNT_COLS} FROM users ORDER BY active DESC, role, name`)).map(publicAccount)));
api.post('/admin/users', adminOnly, async (req, res) => {
  const name = text(req.body?.name, 80);
  const email = text(req.body?.email, 120).toLowerCase();
  const role = req.body?.role;
  const channel = req.body?.channel_pref === 'email' ? 'email' : 'teams';
  const manager = req.body?.manager_id ? Number(req.body.manager_id) : null;
  if (!name) return bad(res, 400, 'Enter the person\'s name.');
  if (!EMAIL_RE.test(email)) return bad(res, 400, 'Enter a valid work email.');
  if (!['employee', 'manager', 'admin'].includes(role)) return bad(res, 400, 'Choose a role.');
  if (await get('SELECT 1 AS x FROM users WHERE lower(email) = ?', [email])) return bad(res, 409, 'Someone already has that email.');
  if (manager && !(await get(
    "SELECT 1 AS x FROM users WHERE id = ? AND role <> 'employee' AND active = 1",
    [manager]
  ))) return bad(res, 400, 'The manager must be an active manager or finance lead.');
  const pw = temporaryPassword();
  const { id } = await run(
    'INSERT INTO users (name, email, role, manager_id, channel_pref, password_hash, must_change_password) VALUES (?,?,?,?,?,?,1)',
    [name, email, role, manager, channel, hashPasswordSync(pw)]
  );
  await audit(req, 'user_created', 'user', id, `${email} as ${role}`);
  res.json({ user: publicAccount(await get(`SELECT ${ACCOUNT_COLS} FROM users WHERE id = ?`, [id])), temporary_password: pw });
});
const otherAdmins = async id => (await get(
  "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?",
  [id]
)).n;
api.patch('/admin/users/:id', adminOnly, async (req, res) => {
  const u = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) return noOne(res);
  const b = req.body || {};
  const role = b.role !== undefined ? b.role : u.role;
  const active = b.active !== undefined ? (b.active ? 1 : 0) : u.active;
  if (!['employee', 'manager', 'admin'].includes(role)) return bad(res, 400, 'Choose a role.');
  if (u.id === req.user.id && (role !== 'admin' || !active)) return bad(res, 400, 'You cannot remove your own finance lead access or deactivate yourself.');
  if (u.role === 'admin' && (role !== 'admin' || !active) && !(await otherAdmins(u.id))) return bad(res, 400, 'There must always be at least one active finance lead.');
  const manager = b.manager_id !== undefined ? (b.manager_id ? Number(b.manager_id) : null) : u.manager_id;
  if (manager && !(await get(
    "SELECT 1 AS x FROM users WHERE id = ? AND role <> 'employee' AND active = 1",
    [manager]
  ))) return bad(res, 400, 'The manager must be an active manager or finance lead.');
  const name = b.name !== undefined ? text(b.name, 80) : u.name;
  if (!name) return bad(res, 400, 'Enter the person\'s name.');
  const channel = b.channel_pref === 'email' ? 'email' : b.channel_pref === 'teams' ? 'teams' : u.channel_pref;
  // Changing role or deactivating ends their current sessions straight away.
  const bump = role !== u.role || active !== u.active ? 1 : 0;
  await run(
    'UPDATE users SET name = ?, role = ?, active = ?, manager_id = ?, channel_pref = ?, token_version = token_version + ? WHERE id = ?',
    [name, role, active, manager, channel, bump, u.id]
  );
  await audit(
    req,
    'user_updated',
    'user',
    u.id,
    [role !== u.role && `role ${u.role} to ${role}`, active !== u.active && (active ? 'reactivated' : 'deactivated')].filter(Boolean).join(', ') || 'details'
  );
  res.json(publicAccount(await get(`SELECT ${ACCOUNT_COLS} FROM users WHERE id = ?`, [u.id])));
});
api.post('/admin/users/:id/reset-2fa', adminOnly, async (req, res) => {
  const u = await get('SELECT id, name FROM users WHERE id = ?', [req.params.id]);
  if (!u) return noOne(res);
  await run(
    'UPDATE users SET totp_enabled = 0, totp_secret = NULL, recovery_codes = NULL, token_version = token_version + 1 WHERE id = ?',
    [u.id]
  );
  await audit(req, '2fa_reset', 'user', u.id, u.name);
  res.json({ ok: true });
});
api.post('/admin/users/:id/reset-password', adminOnly, async (req, res) => {
  const u = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) return noOne(res);
  const pw = temporaryPassword();
  await run(
    'UPDATE users SET password_hash = ?, must_change_password = 1, token_version = token_version + 1, failed_logins = 0, locked_until = NULL WHERE id = ?',
    [hashPasswordSync(pw), u.id]
  );
  await audit(req, 'password_reset', 'user', u.id);
  res.json({ temporary_password: pw });
});
api.get('/admin/audit', adminOnly, async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.action) { where.push('action = ?'); params.push(String(req.query.action).slice(0, 60)); }
  if (req.query.q) { where.push('(user_name LIKE ? OR detail LIKE ? OR entity_id LIKE ?)'); params.push(...Array(3).fill(`%${String(req.query.q).slice(0, 60)}%`)); }
  res.json({ rows: await all(
    `SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT 300`,
    params
  ), actions: (await all('SELECT DISTINCT action FROM audit_log ORDER BY action')).map((r) => r.action) });
});

// ---------------------------------------------------------------- tasks
api.get('/tasks', h(async (req, res) => {
  const mine = req.query.scope !== 'all' || !isLead(req.user);
  res.json(await listTasks({ ownerId: mine ? req.user.id : null }));
}));
api.get('/tasks/:id', h(async (req, res) => {
  const task = await getTask(req.params.id);
  if (!task || !canAct(task, req.user)) return noOne(res);
  const history = await q('SELECT th.*, u.name AS by_name FROM task_history th LEFT JOIN users u ON u.id = th.by_user_id WHERE th.task_id = ? ORDER BY th.at, th.id', [task.id]);
  const messages = await q('SELECT n.id, n.channel, n.status, n.trigger_type, n.created_at, u.name AS recipient_name FROM notification_logs n JOIN users u ON u.id = n.recipient_user_id WHERE n.task_id = ? ORDER BY n.created_at', [task.id]);
  res.json({ task, history, messages });
}));
api.patch('/tasks/:id', h(async (req, res) => {
  const task = await getTask(req.params.id);
  if (!task || !canAct(task, req.user)) return noOne(res);
  const b = req.body || {};
  const r = await setTaskStatus(task.id, { status: b.status, blocker_reason: b.blocker_reason, snooze_days: b.snooze_days, note: b.note, byUserId: req.user.id, actor: req.user });
  if (r.error) return bad(res, r.code, r.error);
  await audit(
    req,
    b.snooze_days ? 'task_snoozed' : `task_${b.status}`,
    'task',
    task.id,
    task.title
  );
  res.json(await getTask(task.id));
}));
api.get('/tasks/:id/can-complete', h(async (req, res) => {
  const task = await getTask(req.params.id);
  if (!task || !canAct(task, req.user)) return noOne(res);
  res.json({ reason: await doneBlocker(task, req.user) });
}));

const recipientFor = async (task, kind) => await one(
  'SELECT id, name, email, channel_pref FROM users WHERE id = ? AND active = 1',
  [kind === 'manager' && task.manager_id ? task.manager_id : task.owner_id]
);

api.post('/tasks/:id/draft', aiIfAsked, h(async (req, res) => {
  const task = await getTask(req.params.id);
  if (!task || !canAct(task, req.user)) return noOne(res);
  const tone = ['polite', 'firm', 'urgent'].includes(req.body?.tone) ? req.body.tone : 'polite';
  const kind = req.body?.recipient === 'manager' && task.manager_id ? 'manager' : 'owner';
  const to = await recipientFor(task, kind);
  if (!to) return bad(res, 409, 'That person has been deactivated.');
  let msg = null;
  let note = null;
  let drafted_by = 'template';
  if (req.body?.ai) {
    if (!aiEnabled()) note = 'Gemini is not set up yet, so the template was used.';
    else {
      try { msg = await draftWithAi(factsFor(task, kind, req.user.name), tone); drafted_by = 'gemini'; await audit(req, 'ai_draft', 'task', task.id); } catch { note = 'Gemini did not respond, so the template was used.'; }
    }
  }
  if (!msg) msg = await fromTemplate(task, tone, kind, req.user.name);
  res.json({ ...msg, drafted_by, note, recipient: { id: to.id, name: to.name }, channel: to.channel_pref });
}));

const recentlySent = async (taskId, channel, userId) => await get(
  `SELECT id FROM notification_logs WHERE task_id = ? AND channel = ? AND recipient_user_id = ? AND status <> 'failed' AND created_at > DATE_SUB(utcnow(), INTERVAL 60 MINUTE) LIMIT 1`,
  [taskId, channel, userId]
);

api.post('/tasks/:id/send', h(async (req, res) => {
  const task = await getTask(req.params.id);
  if (!task || !canAct(task, req.user)) return noOne(res);
  const { channel, subject, body, drafted_by = 'template', force } = req.body || {};
  if (!['teams', 'email'].includes(channel)) return bad(res, 400, 'Choose Teams or email.');
  if (!String(subject || '').trim() || !String(body || '').trim()) return bad(res, 400, 'The message needs a subject and a body.');
  const to = await recipientFor(task, req.body.recipient);
  if (!to) return bad(res, 409, 'That person has been deactivated.');
  if ((await recentlySent(task.id, channel, to.id)) && !force) return bad(res, 409, `${to.name} already got a message about this task on ${channel === 'teams' ? 'Teams' : 'email'} in the last hour.`, { can_force: true });
  const log = await dispatch({ task, recipient: to, channel, subject: text(subject, 190), body: String(body).slice(0, 3000), trigger: 'manual', draftedBy: drafted_by === 'gemini' ? 'gemini' : 'template', byUserId: req.user.id });
  await audit(
    req,
    'message_sent',
    'task',
    task.id,
    `${channel} to ${to.name} (${log.status})`
  );
  res.json(log);
}));

api.post('/bulk/preview', lead, h(async (req, res) => res.json(await bulkPreview(req.body || {}, req.user.name))));
api.post('/bulk/send', lead, h(async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 60) : [];
  const out = { sent: 0, logged: 0, failed: 0, skipped: 0 };
  for (const it of items) {
    const task = await getTask(it.task_id);
    if (!task || !['teams', 'email'].includes(it.channel) || !String(it.subject || '').trim() || !String(it.body || '').trim()) { out.skipped += 1; continue; }
    const to = await recipientFor(task, it.recipient === 'manager' ? 'manager' : 'owner');
    if (!to || (await recentlySent(task.id, it.channel, to.id))) { out.skipped += 1; continue; }
    const log = await dispatch({ task, recipient: to, channel: it.channel, subject: text(it.subject, 190), body: String(it.body).slice(0, 3000), trigger: 'manual', byUserId: req.user.id });
    if (log.status === 'sent') out.sent += 1; else if (log.status === 'simulated') out.logged += 1; else out.failed += 1;
  }
  await audit(req, 'bulk_send', 'task', null, JSON.stringify(out));
  res.json(out);
}));
api.post('/ai/command', lead, aiLimiter, h(async (req, res) => {
  if (!aiEnabled()) return bad(res, 503, 'Typing a request needs a Gemini key. Use the filters below instead.');
  if (!String(req.body?.text || '').trim()) return bad(res, 400, 'Type what you want to send first.');
  await audit(req, 'ai_command', 'system', null, text(req.body.text, 200));
  res.json(await parseCommand(req.body.text));
}));

// ---------------------------------------------------------------- invoices
const withMoney = async (rows, settings = null) => {
  const cfg = settings || (await getSettings());
  return Promise.all(rows.map(async (r) => {
    const m = await moneyFor(r, cfg);
    return { ...r, gst: m.tax, total: m.total, received: m.received, tds: m.tds, balance: m.balance };
  }));
};
api.get('/invoices', h(async (req, res) => {
  const where = [];
  const params = [];
  const { status, q: search } = req.query;
  if (!isLead(req.user)) { where.push('i.owner_id = ?'); params.push(req.user.id); }
  if (status === 'late') where.push("i.status = 'sent' AND i.due_on < today()");
  else if (status === 'promise_missed') where.push("i.status <> 'paid' AND EXISTS (SELECT 1 FROM promises pr WHERE pr.invoice_id = i.id AND pr.promised_on < today())");
  else if (['raised', 'approved', 'sent', 'paid'].includes(status)) { where.push('i.status = ?'); params.push(status); }
  if (search) { where.push('(i.invoice_no LIKE ? OR c.name LIKE ? OR p.name LIKE ?)'); params.push(...Array(3).fill(`%${String(search).slice(0, 80)}%`)); }
  const paged = req.query.limit !== undefined;
  const limit = paged ? Math.min(200, Math.max(1, Number(req.query.limit) || 50)) : 300;
  const offset = paged ? Math.max(0, Number(req.query.offset) || 0) : 0;
  const from = 'FROM invoices i JOIN clients c ON c.id = i.client_id JOIN projects p ON p.id = i.project_id JOIN users u ON u.id = i.owner_id';
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await q(`SELECT i.*, c.name AS client_name, c.state_code AS client_state, p.name AS project_name, u.name AS owner_name,
      CASE WHEN i.status = 'sent' THEN GREATEST(DATEDIFF(today(), i.due_on), 0) ELSE 0 END AS days_late
    ${from} ${whereSql} ORDER BY i.period DESC, i.invoice_no LIMIT ${limit} OFFSET ${offset}`, params);
  const withTotals = await withMoney(rows);
  if (!paged) return res.json(withTotals);
  const total = (await get(`SELECT COUNT(*) AS n ${from} ${whereSql}`, params)).n;
  res.json({ rows: withTotals, total, limit, offset });
}));

const visibleInvoice = async (req, res) => {
  const d = await invoiceDetail(req.params.id);
  if (!d || (!isLead(req.user) && d.invoice.owner_id !== req.user.id)) { noOne(res); return null; }
  return d;
};
const sendDoc = (res, { html, csp }) => { res.set('Content-Security-Policy', csp).set('Cache-Control', 'no-store').type('html').send(html); };

api.get('/invoices/:id', h(async (req, res) => {
  const d = await visibleInvoice(req, res);
  if (d) res.json({ ...d, today: todayStr(), can_record_payment: isLead(req.user) && d.invoice.status === 'sent', can_void_payment: req.user.role === 'admin' });
}));
api.post('/invoices/generate', lead, h(async (req, res) => {
  const r = await generateInvoice(
    { project_id: Number(req.body?.project_id), period: String(req.body?.period || ''), resource: req.body?.resource || null, byUserId: req.user.id }
  );
  if (r.error) return bad(res, r.code, r.error);
  await audit(
    req,
    'invoice_generated',
    'invoice',
    r.invoice_id,
    `${r.invoice_no}, ${r.mode}`
  );
  res.json(r);
}));
api.post('/invoices/:id/promises', h(async (req, res) => {
  const inv = await get('SELECT id, owner_id, status FROM invoices WHERE id = ?', [req.params.id]);
  if (!inv || (!isLead(req.user) && inv.owner_id !== req.user.id)) return noOne(res);
  const { promised_on, promised_by, note } = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(promised_on)) || Number.isNaN(Date.parse(promised_on))) return bad(res, 400, 'Pick the date the client promised to pay.');
  if (promised_on > nowStr(new Date(clockMs() + 120 * 864e5)).slice(0, 10)) return bad(res, 400, 'That date is too far ahead.');
  if (!String(promised_by || '').trim()) return bad(res, 400, 'Say who at the client made the promise.');
  if (inv.status === 'paid') return bad(res, 409, 'This invoice is already paid.');
  await run(
    'INSERT INTO promises (invoice_id, promised_on, promised_by, note, created_by) VALUES (?,?,?,?,?)',
    [inv.id, promised_on, text(promised_by, 80), text(note, 200) || null, req.user.id]
  );
  await audit(
    req,
    'promise_logged',
    'invoice',
    inv.id,
    `${text(promised_by, 80)} by ${promised_on}`
  );
  res.json(await invoiceDetail(inv.id));
}));
api.post('/invoices/:id/payments', lead, h(async (req, res) => {
  const b = req.body || {};
  const r = await recordPayment(
    { invoice_id: Number(req.params.id), amount: b.amount, tds_amount: b.tds_amount, paid_on: b.paid_on, method: b.method, reference: b.reference, note: b.note, actor: req.user }
  );
  if (r.error) return bad(res, r.code, r.error);
  await audit(
    req,
    'payment_recorded',
    'invoice',
    req.params.id,
    `₹${b.amount || 0}${Number(b.tds_amount) > 0 ? ` plus TDS ₹${b.tds_amount}` : ''} via ${b.method}${b.reference ? ` ref ${text(b.reference, 80)}` : ''}${r.settled ? ', invoice settled' : ''}`
  );
  res.json({ ...r, ...(await invoiceDetail(req.params.id)) });
}));
api.patch('/invoices/:id/irn', adminOnly, h(async (req, res) => {
  const inv = await get(
    'SELECT id, invoice_no, status FROM invoices WHERE id = ?',
    [req.params.id]
  );
  if (!inv) return noOne(res);
  if (inv.status === 'raised') return bad(res, 409, 'Approve the invoice before recording its IRN.');
  const irn = text(req.body?.irn, 64).toLowerCase();
  const date = text(req.body?.irn_date, 10);
  if (irn && !/^[0-9a-f]{64}$/.test(irn)) return bad(res, 400, 'An IRN is 64 letters and digits (0 to 9, a to f). Copy it from the e-invoice portal.');
  if (irn && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return bad(res, 400, 'Add the date the IRN was generated.');
  await run(
    'UPDATE invoices SET irn = ?, irn_date = ? WHERE id = ?',
    [irn || null, irn ? date : null, inv.id]
  );
  await audit(
    req,
    irn ? 'irn_recorded' : 'irn_cleared',
    'invoice',
    inv.id,
    inv.invoice_no
  );
  res.json(await invoiceDetail(inv.id));
}));
api.post('/payments/:id/void', adminOnly, h(async (req, res) => {
  const r = await voidPayment(
    { payment_id: Number(req.params.id), reason: req.body?.reason, actor: req.user }
  );
  if (r.error) return bad(res, r.code, r.error);
  await audit(
    req,
    'payment_reversed',
    'payment',
    req.params.id,
    text(req.body?.reason, 200)
  );
  res.json(await invoiceDetail(r.invoice_id));
}));
api.get('/invoices/:id/audit', h(async (req, res) => {
  const d = await visibleInvoice(req, res);
  if (!d) return;
  await audit(req, 'audit_pack_opened', 'invoice', d.invoice.id);
  sendDoc(res, auditPack(d));
}));
api.get('/invoices/:id/document', h(async (req, res) => {
  const d = await visibleInvoice(req, res);
  if (!d) return;
  await audit(req, 'invoice_document_opened', 'invoice', d.invoice.id);
  sendDoc(res, invoiceDocument(d, await getSettings()));
}));

const sendLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `send${req.user.id}`, validate: false, message: { error: 'You have reached the hourly limit for sending invoices. Try again later.' } });
api.post('/invoices/:id/send', sendLimiter, h(async (req, res) => {
  const d = await visibleInvoice(req, res);
  if (!d) return;
  const r = await sendInvoice({ invoiceId: d.invoice.id, actor: req.user, mode: req.body?.mode, note: req.body?.note });
  if (r.error) return bad(res, r.code || 400, r.error);
  await audit(req, 'invoice_sent', 'invoice', d.invoice.id, `${r.channel} ${r.status}${r.resend ? ' (resend)' : ''}`);
  res.json({ ...r, ...(await invoiceDetail(d.invoice.id)), today: todayStr() });
}));
api.get('/invoices/:id/pdf', h(async (req, res) => {
  const d = await visibleInvoice(req, res);
  if (!d) return;
  if (d.invoice.status === 'raised') return bad(res, 409, 'This invoice has not been approved yet, so there is no PDF to send.');
  await audit(req, 'invoice_pdf_downloaded', 'invoice', d.invoice.id);
  const pdf = await invoicePdf(d, await getSettings());
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${pdfName(d.invoice.invoice_no)}"`, 'Cache-Control': 'no-store', 'Content-Length': pdf.length }).send(pdf);
}));

// ---------------------------------------------------------------- finance views (managers and finance only)
api.get('/billing', lead, h(async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.period) { where.push('br.period = ?'); params.push(String(req.query.period).slice(0, 7)); }
  if (req.query.state === 'unbilled') { where.push('br.invoice_id IS NULL AND br.period < ?'); params.push(periodNow()); }
  if (req.query.q) { where.push('(r.name LIKE ? OR p.name LIKE ? OR c.name LIKE ?)'); params.push(...Array(3).fill(`%${String(req.query.q).slice(0, 80)}%`)); }
  const rows = await q(`SELECT br.id, br.period, br.billable_days, br.rate, ROUND(br.billable_days * br.rate, 2) AS amount, r.name AS resource, p.name AS project, c.name AS client,
      p.rate_per_day AS expected_rate, i.invoice_no, (ABS(br.rate - p.rate_per_day) > p.rate_per_day * 0.03) AS off_rate
    FROM billing_records br JOIN resources r ON r.id = br.resource_id JOIN projects p ON p.id = br.project_id JOIN clients c ON c.id = p.client_id LEFT JOIN invoices i ON i.id = br.invoice_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY br.period DESC, p.name, r.name LIMIT 400`, params);
  const periods = await q('SELECT DISTINCT period FROM billing_records ORDER BY period DESC');
  res.json({ rows: rows.map((r) => ({ ...r, off_rate: !!r.off_rate })), periods: periods.map((p) => p.period) });
}));

api.get('/resources', lead, h(async (req, res) => res.json(await capacity())));
api.get('/clients', lead, h(async (req, res) => {
  const extra = Object.fromEntries((await all('SELECT id, gstin, state_code, address, contact_email FROM clients')).map((c) => [c.id, c]));
  res.json((await clientsOverview()).map((c) => ({ ...c, ...extra[c.id] })));
}));
api.patch('/clients/:id', lead, h(async (req, res) => {
  const c = await get('SELECT * FROM clients WHERE id = ?', [req.params.id]);
  if (!c) return noOne(res);
  const b = req.body || {};
  if (c.source_ref) {
    const locked = ['name', 'gstin', 'state_code', 'address', 'contact_email', 'payment_terms_days'].filter((k) => b[k] !== undefined && String(b[k] ?? '') !== String(c[k] ?? ''));
    if (locked.length) return bad(res, 409, 'These details come from the customer system and cannot be changed here. Ask the owner of that system to change them, and they will arrive on the next sync.', { fields: locked });
  }
  const gstin = b.gstin !== undefined ? text(b.gstin, 15).toUpperCase() : c.gstin;
  const state = b.state_code !== undefined ? text(b.state_code, 2) : c.state_code;
  const terms = b.payment_terms_days !== undefined ? Number(b.payment_terms_days) : c.payment_terms_days;
  const email = b.contact_email !== undefined ? text(b.contact_email, 120) : c.contact_email;
  if (gstin && !GSTIN_RE.test(gstin)) return bad(res, 400, 'That GSTIN does not look right. It has 15 characters, for example 29ABCDE1234F1Z5.');
  if (gstin && state && gstin.slice(0, 2) !== state) return bad(res, 400, 'The first two digits of the GSTIN must match the state code.');
  if (state && !STATES[state]) return bad(res, 400, 'Choose a state from the list.');
  if (!Number.isInteger(terms) || terms < 0 || terms > 180) return bad(res, 400, 'Payment terms must be between 0 and 180 days.');
  if (email && !EMAIL_RE.test(email)) return bad(res, 400, 'Enter a valid email address.');
  await run(
    'UPDATE clients SET gstin = ?, state_code = ?, address = ?, contact_email = ?, payment_terms_days = ? WHERE id = ?',
    [gstin || null, state || null, b.address !== undefined ? text(b.address, 300) || null : c.address, email || null, terms, c.id]
  );
  await audit(req, 'client_updated', 'client', c.id, c.name);
  res.json(await get(
    'SELECT id, gstin, state_code, address, contact_email, payment_terms_days FROM clients WHERE id = ?',
    [c.id]
  ));
}));

api.get('/team', lead, h(async (req, res) => {
  const rows = await q(`SELECT u.id, u.name, COUNT(t.id) AS open_tasks, COALESCE(SUM(t.due_date < today()), 0) AS overdue, COALESCE(SUM(t.status = 'blocked'), 0) AS blocked,
      COALESCE(SUM(t.amount_at_stake), 0) AS amount FROM users u LEFT JOIN tasks t ON t.owner_id = u.id AND t.status <> 'done' WHERE u.role = 'employee' AND u.active = 1 GROUP BY u.id ORDER BY amount DESC`);
  const done = await q(`SELECT owner_id, COUNT(*) AS n FROM tasks WHERE status = 'done' AND completed_at >= DATE_SUB(utcnow(), INTERVAL 30 DAY) GROUP BY owner_id`);
  const dm = Object.fromEntries(done.map((d) => [d.owner_id, d.n]));
  res.json({ people: rows.map((r) => ({ ...r, done_30d: dm[r.id] || 0 })), tasks: await listTasks(), bottlenecks: await bottlenecks() });
}));

api.get('/leakage', lead, h(async (req, res) => res.json(await leakage())));
api.post('/leakage/task', lead, h(async (req, res) => {
  const { project_id, period, resource } = req.body || {};
  const row = await one(`SELECT SUM(br.billable_days * br.rate) AS amount, p.name AS project, p.owner_id FROM billing_records br JOIN projects p ON p.id = br.project_id JOIN resources r ON r.id = br.resource_id
    WHERE br.invoice_id IS NULL AND br.project_id = ? AND br.period = ? ${resource ? 'AND r.name = ?' : ''} GROUP BY p.name, p.owner_id`, resource ? [project_id, period, resource] : [project_id, period]);
  if (!row) return bad(res, 404, 'Nothing unbilled was found for that item.');
  const title = resource ? `Add ${resource} to the ${monthName(period)} invoice for ${row.project}` : `Raise ${monthName(period)} invoice for ${row.project}`;
  if (await one("SELECT id FROM tasks WHERE title = ? AND status <> 'done'", [title])) return bad(res, 409, 'A task for this already exists.');
  const { id } = await run(
    'INSERT INTO tasks (title, kind, project_id, owner_id, due_date, amount_at_stake) VALUES (?,?,?,?,?,?)',
    [title, 'raise_invoice', project_id, row.owner_id, todayStr(), row.amount]
  );
  await run(
    'INSERT INTO task_history (task_id, to_status, note, by_user_id) VALUES (?,?,?,?)',
    [id, 'open', 'Created from the leakage check', req.user.id]
  );
  await audit(req, 'leakage_task_created', 'task', id, title);
  res.json({ id, title });
}));

api.post('/import/preview', lead, h(async (req, res) => {
  if (!Array.isArray(req.body?.rows) || !req.body.rows.length) return bad(res, 400, 'The file has no rows to check.');
  res.json({ rows: await checkRows(req.body.rows) });
}));
api.post('/import/commit', lead, h(async (req, res) => {
  if (await get("SELECT 1 AS x FROM sync_feed WHERE entity = 'timesheet' AND enabled = 1")) return bad(res, 409, 'Billing lines come from the timesheet feed, so manual imports are switched off. Fix the hours in the timesheet system instead.');
  if (!Array.isArray(req.body?.rows) || !req.body.rows.length) return bad(res, 400, 'There is nothing to import.');
  const r = await commitRows(req.body.rows);
  await audit(
    req,
    'billing_import',
    'billing_records',
    null,
    `${r.added} lines, ${r.people} new people`
  );
  res.json(r);
}));

api.get('/notifications', lead, h(async (req, res) => res.json(await q(`SELECT n.id, n.task_id, n.channel, n.trigger_type, n.subject, n.body, n.status, n.error, n.drafted_by, n.created_at, u.name AS recipient_name, s.name AS sender_name, t.title AS task_title
  FROM notification_logs n JOIN users u ON u.id = n.recipient_user_id LEFT JOIN users s ON s.id = n.by_user_id LEFT JOIN tasks t ON t.id = n.task_id ORDER BY n.created_at DESC, n.id DESC LIMIT 150`))));
api.get('/rules', lead, h(async (req, res) => res.json({ rules: await q('SELECT * FROM escalation_rules ORDER BY step'), templates: await q('SELECT code, label, subject, body FROM message_templates ORDER BY id') })));
api.patch('/rules/:id', lead, h(async (req, res) => {
  await run(
    'UPDATE escalation_rules SET active = ? WHERE id = ?',
    [req.body?.active ? 1 : 0, req.params.id]
  );
  await audit(
    req,
    'rule_changed',
    'escalation_rule',
    req.params.id,
    req.body?.active ? 'switched on' : 'switched off'
  );
  res.json(await q('SELECT * FROM escalation_rules ORDER BY step'));
}));
api.post('/escalation/run', lead, h(async (req, res) => {
  const out = await runEscalation({ send: !!req.body?.send });
  if (req.body?.send) await audit(req, 'escalation_run', 'system', null, `${out.length} messages`);
  res.json(out);
}));

api.get('/ask/examples', lead, (req, res) => res.json(EXAMPLES.map(({ id, label }) => ({ id, label }))));
api.post('/ask', lead, (req, res, next) => (req.body?.example ? next() : aiLimiter(req, res, next)), h(async (req, res) => {
  let sql;
  let explanation;
  let source = 'saved';
  if (req.body?.example) {
    const ex = EXAMPLES.find((e) => e.id === req.body.example);
    if (!ex) return bad(res, 404, 'That saved question does not exist.');
    ({ sql } = ex);
    explanation = ex.label;
  } else {
    if (!aiEnabled()) return bad(res, 503, 'Typing your own question needs a Gemini key. Add GEMINI_API_KEY to server/.env, or pick a saved question.');
    if (!String(req.body?.question || '').trim()) return bad(res, 400, 'Type a question first.');
    ({ sql, explanation } = await askGemini(text(req.body.question, 400)));
    source = 'gemini';
  }
  const result = await runReadOnly(sql);
  await audit(
    req,
    source === 'gemini' ? 'ask_ai' : 'ask_saved',
    'query',
    null,
    text(req.body?.question || req.body?.example, 200)
  );
  res.json({ source, explanation, ...result });
}));
api.get('/ai/digest', lead, aiLimiter, h(async (req, res) => { await audit(req, 'ai_digest', 'system'); res.json(await weeklyDigest(await dashboard())); }));
api.use(dataApi);
