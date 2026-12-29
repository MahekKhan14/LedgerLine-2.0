// Data sync, overlay, billing review, write-back, finance and 2FA checks. Needs a running DEMO_MODE server with a fresh database.
//   BASE=http://localhost:4000 npm run test:data
import { makeTotp, verifyTotp, newSecret } from '../src/services/totp.js';
import { mapRecord } from '../src/sync/mapper.js';
const B = process.env.BASE || 'http://localhost:4000';
const NOW = process.env.APP_FAKE_NOW ? Date.parse(process.env.APP_FAKE_NOW) : Date.now();
const TODAY = new Date(NOW + 330 * 60000).toISOString().slice(0, 10);
let pass = 0, fail = 0;
const ok = (c, m, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL:', m, extra); } };
class Sess {
  constructor() { this.cookie = ''; }
  async call(method, path, body) {
    const res = await fetch(B + path, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'ledgerline', ...(this.cookie ? { cookie: this.cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { s: res.status, j };
  }
  get(p) { return this.call('GET', p); } post(p, b) { return this.call('POST', p, b ?? {}); } patch(p, b) { return this.call('PATCH', p, b); } put(p, b) { return this.call('PUT', p, b); }
}
const demo = async (id) => { const s = new Sess(); const r = await s.post('/api/auth/demo-login', { userId: id }); if (r.j.needs_consent) await s.post('/api/auth/consent', { version: (await s.get('/api/auth/public')).j.legal_version }); return s; };

// ---- unit: mapper, TOTP
let m = mapRecord('customer', { id: 'X1', name: 'Acme', gstin: 'bad' });
ok(m.errors.some((e) => /GSTIN/.test(e)), 'mapper rejects a bad GSTIN');
m = mapRecord('attendance', { id: 'L1', employee_id: 'E1', work_date: '2026-03-04', kind: 'Medical', reason: 'surgery' });
ok(m.values.kind === 'leave' && !JSON.stringify(m.values).includes('surgery'), 'leave reasons are reduced to a coarse type and never kept');
m = mapRecord('project', { pid: 'P1', title: 'Alpha', cust: 'C1', state: 'In Progress' }, { id: 'pid', fields: { name: 'title', customer_id: 'cust', status: 'state' } });
ok(m.sourceId === 'P1' && m.values.name === 'Alpha' && m.values.status === 'active' && !m.errors.length, 'source to target field mapping and value aliases');
ok(mapRecord('timesheet', { id: 'T', employee_id: 'E', project_id: 'P', work_date: '2026-02-30', hours: 8 }).errors.some((e) => /real date/.test(e)), 'impossible dates are rejected');
const sec = newSecret();
ok(verifyTotp(sec, makeTotp(sec), 0) !== null && verifyTotp(sec, '000000', 0) === null, 'TOTP accepts the current code only');
const st = verifyTotp(sec, makeTotp(sec), 0); ok(verifyTotp(sec, makeTotp(sec), st) === null, 'a TOTP code cannot be replayed');
ok(makeTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000) === '287082', 'TOTP matches the RFC 6238 test vector');

// ---- access control
const emp = await demo(3);
for (const p of ['/api/projects', '/api/hours', '/api/review', '/api/reports', '/api/followups', '/api/writeback']) ok((await emp.get(p)).s === 403, `employee blocked from ${p}`);
const mgr = await demo(1); const fin = await demo(2);
ok((await mgr.get('/api/sync/overview')).s === 403, 'manager cannot open the sync console');
// ---- sync console
let ov = (await fin.get('/api/sync/overview')).j;
ok(ov.feeds.length === 7, 'seven feeds configured', ov.feeds.length);
const feed = (e) => ov.feeds.find((f) => f.entity === e);
ok(feed('customer').last_run.errors === 1 && ov.errors.some((e) => e.kind === 'validation' && e.source_id === 'C-BAD1'), 'bad customer is listed as a failed record');
ok(ov.errors.some((e) => e.kind === 'duplicate_source_id'), 'duplicate id in one file reported');
ok(ov.errors.some((e) => e.kind === 'missing_parent' && e.source_id === 'T-NEWPROJ-1'), 'timesheet with unknown project waits for its parent');
ok(feed('timesheet').recon.length >= 2, 'reconciliation checks recorded');
// ---- synced data is read only in the app
const clients = (await fin.get('/api/clients')).j;
const c1 = clients.find((c) => c.name === 'Northwind Retail');
r1: { const r = await fin.patch(`/api/clients/${c1.id}`, { name: 'Renamed' }); ok(r.s === 409 && /customer system/.test(r.j.error), 'source owned client field cannot be edited in the app', JSON.stringify(r)); }
ok((await fin.post('/api/import/commit', { rows: [{ person: 'X', project: 'Fleet Tracking', month: '2026-08', days: 3 }] })).s === 409, 'manual billing import is switched off while timesheets sync');
// ---- retry: the missing project arrives, the waiting timesheet is picked up
const pf = feed('project');
let up = await fin.post(`/api/sync/upload/${pf.id}`, { records: (await fin.get('/api/sync/sample/project')).j.records.map((x) => ({ ...x, id: 'P-NEW', customer_id: 'C-1', name: 'New Mobile App', status: 'active', rate_per_day: 5000 })).concat([]), allow_removals: false });
ok(up.s === 200, 'upload runs', JSON.stringify(up.j));
ok(up.j.deleted === 0 && /missing from this batch/.test(up.j.message || ''), 'mass delete guard protects the other projects', JSON.stringify(up.j));
const all8 = (await fin.get('/api/projects')).j.projects;
ok(all8.length === 9 && all8.some((p) => p.name === 'Fleet Tracking'), 'no project was removed by a partial upload, and the new one arrived', all8.length);
let rt = await fin.post('/api/sync/retry', { force: true }); ok(rt.j.fixed >= 1, 'retry picks up the record whose parent arrived', JSON.stringify(rt.j));
// ---- projects, hours, utilisation, reports
const pj = (await fin.get('/api/projects')).j.projects;
ok(pj.some((p) => p.rag === 'red') && pj.some((p) => p.rag === 'amber'), 'projects carry health ratings');
const grid = pj.find((p) => p.name === 'Grid Monitoring'); ok(grid.rag === 'red' && grid.metrics.overdue_tasks >= 3, 'three overdue tasks make a project red');
const det = (await fin.get(`/api/projects/${grid.id}`)).j;
ok(det.tasks.length && det.team.length && det.overlay.followups.length && det.owned_by_source.includes('rate_per_day'), 'project detail has source data and overlay');
const PREV = (() => { const [y, m] = TODAY.slice(0, 7).split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; })();
const hrs = (await fin.get(`/api/hours?period=${PREV}`)).j; ok(hrs.totals.logged > 1000 && hrs.rows.every((r) => r.name), 'hours summary for the last full month');
ok((await fin.get('/api/hours')).j.rows.length > 0, 'hours summary for the current month has rows');
const ut = (await fin.get('/api/utilisation')).j; ok(ut.rows.length === 20 && ut.rows.some((r) => r.flags.includes('Allocated above 100%')), 'utilisation flags over allocation');
const rep = (await fin.get('/api/reports')).j; ok(rep.health.projects.length >= 8 && rep.billing_review.open > 0, 'management report');
// ---- overlay never touches source rows
const ref = grid.ref;
let r = await mgr.post('/api/overlay/followup', { ref, title: 'Call the sponsor', owner_id: 3, due_date: TODAY }); ok(r.s === 200, 'follow-up added');
r = await mgr.post('/api/overlay/blocker', { ref, reason: 'Waiting on vendor', severity: 'high' }); ok(r.s === 200, 'blocker raised');
r = await mgr.put('/api/overlay/flag', { ref, flag: 'watch', on: true }); ok(r.s === 200, 'flag set');
r = await mgr.post('/api/overlay/comment', { ref, body: 'Checked with the client today.' }); ok(r.s === 200, 'comment added');
r = await mgr.post('/api/overlay/comment', { ref: 'PSA:project:NOPE', body: 'x' }); ok(r.s === 404, 'overlay on an unknown record refused');
const after = (await mgr.get(`/api/projects/${grid.id}`)).j; ok(after.overlay.blockers.length >= 1 && after.overlay.comments.length >= 1 && after.source.source_id === 'P-5', 'overlay linked to the source record');
// ---- billing review
const rv = (await mgr.get('/api/review')).j;
const codes = new Set(rv.rows.map((x) => x.code));
for (const c of ['hours_on_leave', 'changed_after_invoice', 'hours_no_assignment', 'hours_unapproved', 'inactive_project_hours', 'excess_daily_hours']) ok(codes.has(c), `review detects ${c}`);
const item = rv.rows.find((x) => x.code === 'hours_unapproved');
ok((await mgr.patch(`/api/review/${item.id}`, { status: 'excluded' })).s === 400, 'a decision needs a note');
ok((await mgr.patch(`/api/review/${item.id}`, { status: 'excluded', note: 'Hold until approved' })).s === 200, 'item held back');
const high = rv.rows.find((x) => x.code === 'hours_on_leave'); ok((await mgr.patch(`/api/review/${high.id}`, { status: 'approved', note: 'ok' })).s === 403, 'manager cannot approve a high severity item');
await mgr.post('/api/review/detect'); ok(!(await mgr.get('/api/review')).j.rows.some((x) => x.id === item.id), 'a held item stays decided after detection runs again');
// ---- write-back
const taskRef = det.tasks[0].ref;
r = await mgr.post('/api/writeback', { action: 'task.add_comment', ref: taskRef, payload: { comment: 'hello' } }); ok(r.s === 200 && r.j.status === 'pending', 'write-back request is queued', JSON.stringify(r));
const wid = r.j.id;
ok((await mgr.post('/api/writeback', { action: 'task.add_comment', ref: taskRef, payload: { comment: 'hello' } })).j.duplicate === true, 'the same request is not queued twice (idempotency)');
ok((await mgr.post('/api/writeback', { action: 'timesheet.approve', ref: taskRef, payload: {} })).s === 400, 'hours and approvals can never be written back');
ok((await mgr.post(`/api/writeback/${wid}/approve`)).s === 403, 'requester cannot approve their own update');
r = await fin.post(`/api/writeback/${wid}/approve`); ok(r.s === 200 && r.j.status === 'sent', 'second person approves and it is sent', JSON.stringify(r));
const tsRef = (await fin.get('/api/followups')).j; 
// ---- finance: TDS and IRN
const invs = (await fin.get('/api/invoices?status=sent')).j;
const inv = invs.find((i) => i.received === 0 && i.total > 20000);
const total = inv.total, taxable = inv.amount;
const tds = Math.round(taxable * 0.1 * 100) / 100;
r = await fin.post(`/api/invoices/${inv.id}/payments`, { amount: 1000, tds_amount: taxable + 1, paid_on: TODAY, method: 'bank_transfer', reference: 'TDS-T-0' }); ok(r.s === 400, 'TDS above the taxable value is refused');
r = await fin.post(`/api/invoices/${inv.id}/payments`, { amount: 5000, tds_amount: tds, paid_on: TODAY, method: 'bank_transfer', reference: 'TDS-T-1' });
ok(r.s === 200 && Math.abs(r.j.money.balance - (total - 5000 - tds)) < 0.02 && r.j.money.tds === tds, 'cash plus TDS reduce the balance', JSON.stringify(r.j.money || r.j));
const dash = (await fin.get('/api/dashboard')).j;
const owedExGst = (a) => a;
ok(dash.pipeline.find((p) => p.key === 'sent' || p.key === 'late'), 'dashboard still has sent invoices');
r = await fin.patch(`/api/invoices/${inv.id}/irn`, { irn: 'abc', irn_date: TODAY }); ok(r.s === 400, 'short IRN refused');
r = await fin.patch(`/api/invoices/${inv.id}/irn`, { irn: 'a'.repeat(64), irn_date: TODAY }); ok(r.s === 200 && r.j.invoice.irn === 'a'.repeat(64), 'IRN recorded');
const doc = await fetch(`${B}/api/invoices/${inv.id}/document`, { headers: { cookie: fin.cookie } }); ok((await doc.text()).includes('a'.repeat(64)), 'IRN shows on the invoice document');
// ---- two-factor
const sset = (await fin.get('/api/settings')).j.settings; ok(sset.require_2fa === 'admins' && sset.hours_per_day === '8', 'new settings have defaults');
ok((await fin.put('/api/settings', { require_2fa: 'everyone' })).s === 400, 'invalid 2FA policy refused');
const me = new Sess(); await me.post('/api/auth/demo-login', { userId: 4 }); await me.post('/api/auth/consent', { version: (await me.get('/api/auth/public')).j.legal_version });
const su = (await me.post('/api/auth/2fa/setup')).j; ok(su.secret && su.qr.startsWith('<svg') && su.uri.startsWith('otpauth://'), '2FA setup returns a secret and QR');
ok((await me.post('/api/auth/2fa/enable', { code: '123456' })).s === 400, 'wrong code does not enable 2FA');
const en = (await me.post('/api/auth/2fa/enable', { code: makeTotp(su.secret) })).j; ok(en.recovery_codes?.length === 8, '2FA enabled with recovery codes');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
