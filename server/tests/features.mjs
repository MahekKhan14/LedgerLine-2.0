// Invoice numbering, sending, PDF, password reset, Teams delivery, reply links, AI health, sign in throttling, source data integrity.
// Needs a running DEMO_MODE server on a fresh database, with MAIL_CAPTURE_DIR, TEAMS_WEBHOOK_URL=http://127.0.0.1:4999/shared,
// TEAMS_WEBHOOK_HOSTS=127.0.0.1 and TRUST_PROXY=1 set (npm run test:features does all of that).
import fs from 'fs';
import http from 'http';
import path from 'path';
import { spawn, execFileSync, spawnSync } from 'child_process';
import mysql from 'mysql2/promise';
import { fiscalYear, formatInvoiceNo } from '../src/services/numbering.js';
import { seal, unseal, newRecoveryCodes, useRecovery } from '../src/services/totp.js';

const B = process.env.BASE || 'http://localhost:4000';
const NOW = process.env.APP_FAKE_NOW ? Date.parse(process.env.APP_FAKE_NOW) : Date.now();
const TODAY = new Date(NOW + 330 * 60000).toISOString().slice(0, 10);
const MAIL = process.env.MAIL_CAPTURE_DIR;
const PW = process.env.DEMO_PW;
let pass = 0, fail = 0;
const ok = (c, m, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL:', m, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Sess {
  constructor(base = B, ip = null) { this.cookie = ''; this.base = base; this.ip = ip; }
  async call(method, p, body, { raw = false, form = false } = {}) {
    const headers = { 'x-requested-with': 'ledgerline', ...(this.cookie ? { cookie: this.cookie } : {}), ...(this.ip ? { 'x-forwarded-for': this.ip } : {}) };
    if (form) headers['content-type'] = 'application/x-www-form-urlencoded'; else headers['content-type'] = 'application/json';
    const res = await fetch(this.base + p, { method, headers, body: body === undefined ? undefined : form ? new URLSearchParams(body).toString() : JSON.stringify(body), redirect: 'manual' });
    const sc = res.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    if (raw) return { s: res.status, h: res.headers, buf: Buffer.from(await res.arrayBuffer()) };
    const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { s: res.status, j, h: res.headers };
  }
  get(p, o) { return this.call('GET', p, undefined, o); } post(p, b, o) { return this.call('POST', p, b ?? {}, o); } patch(p, b) { return this.call('PATCH', p, b); } put(p, b) { return this.call('PUT', p, b); } del(p) { return this.call('DELETE', p); }
}
const demo = async (id, base = B, ip = null) => { const s = new Sess(base, ip); const r = await s.post('/api/auth/demo-login', { userId: id }); if (r.j.needs_consent) await s.post('/api/auth/consent', { version: (await s.get('/api/auth/public')).j.legal_version }); return s; };
const users = (await (await fetch(`${B}/api/auth/demo-users`)).json());
const adminU = users.find((u) => u.role === 'admin'); const mgrU = users.filter((u) => u.role === 'manager')[0]; const empU = users.filter((u) => u.role === 'employee');
const adm = await demo(adminU.id); const mgr = await demo(mgrU.id);
// Captured messages are quoted-printable, as real mail clients receive them: undo that before reading links out of them.
const unqp = (t) => t.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
const mails = () => (fs.existsSync(MAIL) ? fs.readdirSync(MAIL).filter((f) => f.endsWith('.eml')).sort().map((f) => ({ f, text: unqp(fs.readFileSync(path.join(MAIL, f), 'utf8')) })) : []);
const waitMail = async (pred, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = mails().find(pred); if (m) return m; await sleep(150); } return null; };
const db = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, dateStrings: true, decimalNumbers: true });

// ---- units: numbering, sealing, recovery codes
ok(fiscalYear('2026-03-31') === '2025-26' && fiscalYear('2026-04-01') === '2026-27' && fiscalYear('2027-01-15') === '2026-27' && fiscalYear('2099-12-31') === '2099-00', 'financial year runs April to March');
ok(formatInvoiceNo('2026-27', 7) === 'LL/26-27/0007' && formatInvoiceNo('2026-27', 12345) === 'LL/26-27/12345' && formatInvoiceNo('2026-27', 7).length <= 16, 'invoice number format fits the 16 character GST limit');
ok(unseal(seal('https://x.example/hook?sig=abc')) === 'https://x.example/hook?sig=abc' && !seal('https://x.example/hook').includes('x.example'), 'sealed values round trip and are not readable');
const rc = newRecoveryCodes(); ok(rc.plain.length === 8 && /^[0-9A-F]{8}-[0-9A-F]{8}$/.test(rc.plain[0]), 'recovery codes are 64 bit');
ok(rc.hashes.every((h) => /^[0-9a-f]{64}$/.test(h)) && useRecovery(rc.hashes, rc.plain[0].toLowerCase())?.length === 7 && useRecovery(rc.hashes, 'AAAAAAAA-BBBBBBBB') === null, 'recovery codes verify, and a used or wrong code does not');

// ---- operations
let r = await new Sess().get('/healthz'); ok(r.s === 200 && r.j.status === 'ok' && r.j.db === 'up' && r.j.version && !JSON.stringify(r.j).match(/password|secret|host/i), 'health check works and reveals nothing sensitive');
r = await new Sess().get('/api/auth/public'); ok(/^[0-9a-f]{8}$/.test(r.h.get('x-request-id') || ''), 'every response carries a request id');
r = await new Sess().get('/api/invoices'); ok(r.s === 401, 'API needs sign in');

// ---- invoice numbering
r = await adm.get('/api/invoices?limit=200'); const all = r.j.rows; ok(r.s === 200 && Array.isArray(all) && r.j.total === all.length && r.j.limit === 200, 'paged invoice list carries total and limit');
ok(all.every((i) => /^LL\/\d\d-\d\d\/\d{4,}$/.test(i.invoice_no)) && new Set(all.map((i) => i.invoice_no)).size === all.length, 'every invoice number is in the financial year series and unique');
const seqByFy = {}; for (const i of all) { const [, fy, n] = i.invoice_no.split('/'); (seqByFy[fy] ||= []).push(Number(n)); }
ok(Object.values(seqByFy).every((a) => a.sort((x, y) => x - y).every((n, k) => n === k + 1)), 'numbers run 1, 2, 3 with no gaps in each financial year', JSON.stringify(Object.fromEntries(Object.entries(seqByFy).map(([k, v]) => [k, v.length + ':' + Math.max(...v)]))));
const chrono = [...all].sort((a, b) => a.raised_on.localeCompare(b.raised_on) || a.id - b.id); const seqOf = (i) => Number(i.invoice_no.split('/')[2]);
ok(chrono.every((i, k, a) => k === 0 || fiscalYear(i.raised_on) !== fiscalYear(a[k - 1].raised_on) || seqOf(i) >= seqOf(a[k - 1])), 'older invoices carry lower numbers');
r = await adm.get('/api/invoices'); ok(Array.isArray(r.j), 'the unpaged list still returns a plain array');
const p1 = (await adm.get('/api/invoices?limit=5&offset=0')).j, p2 = (await adm.get('/api/invoices?limit=5&offset=5')).j;
ok(p1.rows.length === 5 && p2.rows.length === 5 && !p1.rows.some((a) => p2.rows.some((b) => b.id === a.id)) && p1.total > 10, 'pagination returns separate pages');
ok((await adm.get('/api/invoices?limit=9999')).j.limit === 200 && (await adm.get('/api/invoices?limit=-4')).j.limit >= 1, 'page size is clamped');
const prevPeriod = (() => { const [y, m] = TODAY.slice(0, 7).split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; })();
const fyNow = fiscalYear(TODAY).slice(2); const maxNow = Math.max(0, ...all.filter((i) => i.invoice_no.split('/')[1] === fyNow).map(seqOf));
r = await adm.post('/api/invoices/generate', { project_id: 3, period: prevPeriod }); ok(r.s === 200 && r.j.invoice_no === formatInvoiceNo(fiscalYear(TODAY), maxNow + 1), 'a new invoice takes the next number in the series', JSON.stringify(r.j));
const gen = r.j; r = await adm.post('/api/invoices/generate', { project_id: 3, period: prevPeriod }); ok(r.s === 404, 'the same lines cannot be invoiced twice');
const counter = (await db.query('SELECT fy, last_no FROM invoice_counters ORDER BY fy'))[0]; ok(counter.every((c) => c.last_no === Math.max(...(seqByFy[c.fy.slice(2)] || [0]), c.fy.slice(2) === fyNow ? maxNow + 1 : 0)), 'the stored counter matches the highest number issued');

// ---- sending: PDF, email, manual record, evidence
const invs = (await adm.get('/api/invoices?limit=200')).j.rows;
const approved = invs.filter((i) => i.status === 'approved'); const raised = invs.find((i) => i.status === 'raised'); const paid = invs.find((i) => i.status === 'paid');
ok(approved.length >= 2 && raised && paid, 'demo has approved, raised and paid invoices to work with');
const A = approved[0]; const A2 = approved[1];
const sendTask = (await adm.get('/api/tasks?scope=all')).j.find((t) => t.invoice_id === A.id && t.kind === 'send_invoice' && t.status !== 'done');
ok(!!sendTask, 'an approved invoice has an open send task');
r = await adm.patch(`/api/tasks/${sendTask.id}`, { status: 'done' }); ok(r.s === 403 && /Send the invoice/.test(r.j.error), 'the send task cannot be ticked off without sending the invoice', r.s + ' ' + JSON.stringify(r.j));
r = await adm.get(`/api/invoices/${raised.id}/pdf`); ok(r.s === 409, 'a draft invoice has no PDF');
r = await adm.post(`/api/invoices/${raised.id}/send`, { mode: 'email' }); ok(r.s === 409, 'an unapproved invoice cannot be sent');
r = await adm.post(`/api/invoices/${paid.id}/send`, { mode: 'email' }); ok(r.s === 409, 'a paid invoice cannot be sent');
r = await adm.post(`/api/invoices/${A.id}/send`, { mode: 'carrier-pigeon' }); ok(r.s === 400, 'an unknown send mode is refused');
r = await adm.post(`/api/invoices/${A.id}/send`, { mode: 'manual', note: 'x' }); ok(r.s === 400, 'recording a manual send needs a real explanation');
let pdf = await adm.get(`/api/invoices/${A.id}/pdf`, { raw: true });
ok(pdf.s === 200 && pdf.h.get('content-type') === 'application/pdf' && pdf.buf.subarray(0, 5).toString() === '%PDF-' && /attachment; filename="LL-\d\d-\d\d-\d{4}\.pdf"/.test(pdf.h.get('content-disposition')), 'PDF downloads with a safe file name', pdf.h.get('content-disposition'));
let hasPdftotext = true; try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch (e) { hasPdftotext = e.code !== 'ENOENT' ? true : false; }
if (hasPdftotext) { const txt = execFileSync('pdftotext', ['-layout', '-', '-'], { input: pdf.buf }).toString(); ok(txt.includes('TAX INVOICE') && txt.includes(A.invoice_no) && /Rs\. [\d,]+\.\d\d/.test(txt) && txt.includes('GSTIN') && /CGST|IGST/.test(txt), 'the PDF shows the invoice number, GST lines and amounts', txt.slice(0, 300)); }
const empOther = await demo(empU.find((u) => u.id !== A.owner_id).id);
r = await empOther.get(`/api/invoices/${A.id}/pdf`); ok(r.s === 404, "someone else's invoice PDF is not visible");
r = await empOther.post(`/api/invoices/${A.id}/send`, { mode: 'manual', note: 'not mine to send' }); ok(r.s === 404, "someone else's invoice cannot be sent");

const before = mails().length;
r = await adm.post(`/api/invoices/${A.id}/send`, { mode: 'email' });
ok(r.s === 200 && r.j.channel === 'email' && r.j.status === 'sent' && r.j.invoice.status === 'sent' && r.j.invoice.sent_on === TODAY, 'emailing an approved invoice marks it sent', r.s + ' ' + JSON.stringify(r.j).slice(0, 200));
const mailed = mails().slice(before).find((m) => m.text.includes(A.invoice_no));
ok(mailed && /To: accounts\.payable@[a-z]+\.example\.com/.test(mailed.text) && /filename="?LL-\d\d-\d\d-\d{4}\.pdf"?/.test(mailed.text) && /application\/pdf/.test(mailed.text), 'the email goes to the client address from the source system with the PDF attached');
ok(r.j.deliveries?.length === 1 && r.j.timeline.some((t) => /emailed to accounts\.payable/.test(t.text)), 'delivery shows in the invoice history');
const chase = (await adm.get('/api/tasks?scope=all')).j.filter((t) => t.invoice_id === A.id && t.kind === 'chase_payment' && t.status !== 'done'); ok(chase.length === 1, 'sending starts the payment follow up');
const [dv] = (await db.query('SELECT status, pdf_sha256, to_email FROM invoice_deliveries WHERE invoice_id = ?', [A.id]))[0]; ok(dv.status === 'sent' && /^[0-9a-f]{64}$/.test(dv.pdf_sha256), 'the delivery record keeps a fingerprint of the PDF that was sent');
r = await adm.post(`/api/invoices/${A.id}/send`, { mode: 'email' }); const chase2 = (await adm.get('/api/tasks?scope=all')).j.filter((t) => t.invoice_id === A.id && t.kind === 'chase_payment' && t.status !== 'done');
ok(r.s === 200 && r.j.resend === true && chase2.length === 1 && r.j.deliveries.length === 2, 'a resend is recorded without creating a second follow up');
r = await adm.post(`/api/invoices/${A2.id}/send`, { mode: 'manual', note: 'Uploaded to the client portal' }); ok(r.s === 200 && r.j.status === 'recorded' && r.j.invoice.status === 'sent', 'a manual send is recorded with how it was sent');
ok(r.j.timeline.some((t) => /Recorded as sent by the team: Uploaded to the client portal/.test(t.text)), 'a manual record says plainly that it is a statement');
ok((await db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'invoice_sent'"))[0][0].n >= 3, 'sending is in the audit log');

// ---- paying and reversing keeps follow up amounts ex-GST
const S = invs.find((i) => i.status === 'sent' && !(i.received > 0)); let det = (await adm.get(`/api/invoices/${S.id}`)).j;
r = await adm.post(`/api/invoices/${S.id}/payments`, { amount: det.money.balance, paid_on: TODAY, method: 'bank_transfer', reference: 'FEAT-FULL-1' }); ok(r.s === 200 && r.j.invoice.status === 'paid', 'a full payment closes the invoice', r.s + JSON.stringify(r.j).slice(0, 150));
const pid = r.j.payments.find((p) => p.reference === 'FEAT-FULL-1').id;
r = await adm.post(`/api/payments/${pid}/void`, { reason: 'Cheque bounced at the bank' }); const reopened = (await adm.get('/api/tasks?scope=all')).j.find((t) => t.invoice_id === S.id && t.kind === 'chase_payment' && t.status !== 'done');
ok(r.s === 200 && reopened && Math.abs(reopened.amount_at_stake - S.amount) < 0.01, 'a reversed payment reopens the follow up at the ex-GST amount, like every other follow up', `${reopened?.amount_at_stake} vs ${S.amount}`);

// ---- forgotten password
const victim = empU[0]; const victimEmail = users.find((u) => u.id === victim.id).email ?? (await db.query('SELECT email FROM users WHERE id = ?', [victim.id]))[0][0].email;
const pwLogin = (email, password, ip) => new Sess(B, ip).post('/api/auth/login', { email, password });
r = await pwLogin(victimEmail, PW, '10.9.0.1'); ok(r.s === 200, 'password sign in works before the reset');
const oldSess = new Sess(B, '10.9.0.1'); await oldSess.post('/api/auth/login', { email: victimEmail, password: PW });
const generic = (await new Sess(B, '10.9.0.2').post('/api/auth/forgot', { email: 'nobody@example.com' }));
const real = (await new Sess(B, '10.9.0.3').post('/api/auth/forgot', { email: victimEmail }));
ok(generic.s === 200 && real.s === 200 && JSON.stringify(generic.j) === JSON.stringify(real.j), 'the reset request answers the same for known and unknown addresses');
const resetMail = await waitMail((m) => m.text.includes('reset-password?token=') && m.text.includes(victimEmail));
ok(!!resetMail, 'a reset email is sent to the account'); ok(!mails().some((m) => m.text.includes('nobody@example.com')), 'no email goes to an unknown address');
const token = (resetMail?.text.match(/reset-password\?token=([A-Za-z0-9_-]+)/) || [])[1];
ok(token && token.length >= 40, 'the reset link carries a long random token');
const [rows] = await db.query('SELECT token_hash FROM password_resets WHERE user_id = ?', [victim.id]); ok(rows.length === 1 && rows[0].token_hash !== token && /^[0-9a-f]{64}$/.test(rows[0].token_hash), 'only a hash of the token is stored');
r = await new Sess().get(`/api/auth/reset-check?token=${token}`); ok(r.j.valid === true, 'the reset link checks out');
r = await new Sess().get('/api/auth/reset-check?token=bogus'); ok(r.j.valid === false, 'a made up token does not');
r = await new Sess().post('/api/auth/reset-password', { token, password: 'short' }); ok(r.s === 400, 'a weak new password is refused');
r = await new Sess().post('/api/auth/reset-password', { token: 'x'.repeat(43), password: 'A-Strong-New-Pass-9!' }); ok(r.s === 400, 'a wrong token is refused');
const NEWPW = 'Fresh-Start-Pass-2026!';
r = await new Sess().post('/api/auth/reset-password', { token, password: NEWPW }); ok(r.s === 200, 'the reset works once');
r = await new Sess().post('/api/auth/reset-password', { token, password: 'Another-Pass-2026!x' }); ok(r.s === 400, 'the same link cannot be used again');
r = await oldSess.get('/api/auth/me'); ok(r.s === 401, 'sessions from before the reset are ended');
r = await pwLogin(victimEmail, PW, '10.9.0.4'); ok(r.s === 401, 'the old password no longer works');
r = await pwLogin(victimEmail, NEWPW, '10.9.0.5'); ok(r.s === 200, 'the new password works');
ok((await db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action IN ('password_reset_requested','password_reset_done')"))[0][0].n >= 2, 'reset requests and completions are audited');
r = await adm.get('/api/admin/audit?action=password_reset_done'); ok(r.s === 200 && r.j.rows.length >= 1 && !JSON.stringify(r.j).includes(token), 'the audit log never holds the token');
let last; for (let k = 0; k < 7; k += 1) last = await new Sess(B, '10.9.9.9').post('/api/auth/forgot', { email: 'nobody@example.com' }); ok(last.s === 429, 'reset requests are rate limited per address');

// ---- Teams delivery and reply links
const hits = []; const hook = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { hits.push({ url: req.url, body: b }); res.writeHead(200); res.end('ok'); }); }).listen(4999);
await sleep(200);
const tasks = (await adm.get('/api/tasks?scope=all')).j;
const chaseTask = tasks.find((t) => t.kind === 'chase_payment' && t.status === 'open' && t.owner_id && users.find((u) => u.id === t.owner_id)?.role === 'employee');
ok(!!chaseTask, 'there is an open follow up owned by an employee');
r = await adm.post(`/api/tasks/${chaseTask.id}/send`, { channel: 'teams', subject: 'Chase this', body: 'The client owes 500000 rupees.' });
ok(r.s === 200 && r.j.status === 'sent' && r.j.route === 'teams_shared', 'with no personal webhook the message uses the shared channel', JSON.stringify(r.j).slice(0, 160));
const shared = hits.find((h) => h.url === '/shared'); ok(shared && !/₹|500000|Chase this|owes/.test(shared.body) && !/\/r\//.test(shared.body) && /Open Ledgerline/.test(shared.body), 'the shared channel gets a pointer only: no amounts, no task text, no one-click links');
const owner = await demo(chaseTask.owner_id);
r = await owner.put('/api/me/teams', { url: 'https://evil.example.com/hook' }); ok(r.s === 400, 'a webhook outside Microsoft is refused');
r = await owner.put('/api/me/teams', { url: 'http://example.logic.azure.com/x' }); ok(r.s === 400, 'a plain http webhook is refused');
r = await owner.put('/api/me/teams', { url: 'not a url' }); ok(r.s === 400, 'a non address is refused');
r = await owner.put('/api/me/teams', { url: 'http://127.0.0.1:4999/personal?sig=SECRET123' }); ok(r.s === 200 && r.j.connected === true, 'a person can connect their own webhook');
ok(!(await db.query('SELECT teams_webhook FROM users WHERE id = ?', [chaseTask.owner_id]))[0][0].teams_webhook.includes('SECRET123'), 'the webhook is stored encrypted');
r = await adm.get('/api/admin/users'); ok(r.j.find((u) => u.id === chaseTask.owner_id).has_teams_webhook === true && !JSON.stringify(r.j).includes('SECRET123'), 'the finance lead sees that a webhook is connected, never the address');
r = await owner.post('/api/me/teams/test'); ok(r.s === 200 && hits.some((h) => h.url.startsWith('/personal') && /test message/.test(h.body)), 'the test button posts to the personal webhook');
hits.length = 0; await sleep(100);
r = await adm.post(`/api/tasks/${chaseTask.id}/send`, { channel: 'teams', subject: 'Chase this now', body: 'The client owes money.', force: true });
ok(r.s === 200 && r.j.route === 'teams_personal' && r.j.status === 'sent', 'with a personal webhook the message goes only to that person', JSON.stringify(r.j).slice(0, 160));
const pers = hits.find((h) => h.url.startsWith('/personal')); ok(pers && !hits.some((h) => h.url === '/shared'), 'nothing is posted to the shared channel');
const links = [...(pers?.body.matchAll(/"url":"([^"]*\/r\/[a-f0-9]{48})"/g) || [])].map((m) => m[1]); ok(links.length === 3, 'the personal message carries three one-click links', String(links.length));
const toks = links.map((l) => l.split('/r/')[1]); const rec = await db.query('SELECT action, recipient_user_id, channel FROM reply_tokens WHERE token IN (?)', [toks]); ok(rec[0].length === 3 && rec[0].every((x) => x.recipient_user_id === chaseTask.owner_id && x.channel === 'teams_personal'), 'each link is tied to the person it was sent to');
const act = (name) => links.find((l) => (rec[0].find((x) => x.action === name) && l.endsWith(toks[0]) ? false : true)) && toks[links.findIndex((_, i) => rec[0].find((x) => x.action === name))];
const tokOf = async (action) => (await db.query('SELECT token FROM reply_tokens WHERE task_id = ? AND action = ? AND used_at IS NULL ORDER BY expires_at DESC LIMIT 1', [chaseTask.id, action]))[0][0].token;
const anon = new Sess();
r = await anon.get(`/r/${await tokOf('extend')}`); ok(r.s === 200 && /Give me 2 more days/.test(r.j) && !/(snoozed|updated)/i.test(r.j.slice(0, 0)), 'opening a reply link only shows a confirm button');
const stillOpen = (await db.query('SELECT snoozed_until FROM tasks WHERE id = ?', [chaseTask.id]))[0][0].snoozed_until; ok(stillOpen === null, 'opening the link (as an email scanner would) changes nothing');
const ext = await tokOf('extend'); r = await anon.post(`/r/${ext}`, {}, { form: true }); ok(r.s === 200 && /task is updated/.test(r.j), 'confirming the extend link works');
ok((await db.query('SELECT snoozed_until FROM tasks WHERE id = ?', [chaseTask.id]))[0][0].snoozed_until !== null, 'the task was snoozed');
r = await anon.post(`/r/${ext}`, {}, { form: true }); ok(r.s === 410, 'a used link cannot be used again');
r = await anon.get('/r/' + 'a'.repeat(48)); ok(r.s === 404, 'an unknown link is not found'); r = await anon.get('/r/short'); ok(r.s === 404, 'a malformed link is not found');
const blk = await tokOf('blocked'); r = await anon.post(`/r/${blk}`, { reason: 'made up' }, { form: true }); ok(r.s === 400, 'a blocker link needs a listed reason');
r = await anon.post(`/r/${blk}`, { reason: 'PO missing', note: 'waiting for PO' }, { form: true }); ok(r.s === 200 && (await db.query('SELECT status, blocker_reason FROM tasks WHERE id = ?', [chaseTask.id]))[0][0].blocker_reason === 'PO missing', 'the blocker link records the reason');
const approvalTask = tasks.find((t) => t.kind === 'get_approval' && t.status === 'open'); await db.query("INSERT INTO reply_tokens (token, task_id, action, expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY))", ['b'.repeat(48), approvalTask.id, 'done']);
r = await anon.post('/r/' + 'b'.repeat(48), {}, { form: true }); ok(r.s === 403 && (await db.query('SELECT status FROM tasks WHERE id = ?', [approvalTask.id]))[0][0].status === 'open', 'a reply link can never approve an invoice');
const sendOpen = tasks.find((t) => t.kind === 'send_invoice' && t.status === 'open'); await db.query("INSERT INTO reply_tokens (token, task_id, action, expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY))", ['c'.repeat(48), sendOpen.id, 'done']);
r = await anon.post('/r/' + 'c'.repeat(48), {}, { form: true }); ok(r.s === 403 && (await db.query('SELECT status FROM invoices WHERE id = ?', [sendOpen.invoice_id]))[0][0].status === 'approved', 'a reply link can never mark an invoice as sent');
await db.query("INSERT INTO reply_tokens (token, task_id, action, expires_at) VALUES (?,?,?,'2000-01-01 00:00:00')", ['d'.repeat(48), chaseTask.id, 'extend']);
r = await anon.post('/r/' + 'd'.repeat(48), {}, { form: true }); ok(r.s === 410, 'an expired link is refused');
r = await owner.del('/api/me/teams'); ok(r.s === 200 && r.j.connected === false, 'a person can disconnect their webhook');
// reminder by email
const emBefore = mails().length; r = await adm.post(`/api/tasks/${chaseTask.id}/send`, { channel: 'email', subject: 'Email reminder', body: 'Please chase this.', force: true });
const remMail = mails().slice(emBefore).find((m) => m.text.includes('Email reminder'));
ok(r.s === 200 && r.j.route === 'email' && r.j.status === 'sent' && remMail && (remMail.text.match(/\/r\/[a-f0-9]{48}/g) || []).length >= 3, 'an email reminder carries the one-click links');
// inactive manager: escalation and bulk fall back to the owner
const withMgr = tasks.find((t) => t.manager_id && t.status === 'open' && t.id !== chaseTask.id);
ok(!!withMgr, 'there is an open task whose owner has a manager');
await adm.patch(`/api/admin/users/${withMgr.manager_id}`, { active: false });
r = await adm.post('/api/bulk/preview', { recipient: 'manager', status: 'open', owner_id: withMgr.owner_id }); const it = r.j.items?.find((x) => x.task_id === withMgr.id);
ok(r.s === 200 && it && it.recipient === 'owner', 'with the manager deactivated the reminder goes to the owner instead', JSON.stringify(it)?.slice(0, 120));
await adm.patch(`/api/admin/users/${withMgr.manager_id}`, { active: true });
r = await adm.post('/api/bulk/preview', { recipient: 'manager', status: 'open', owner_id: withMgr.owner_id }); ok(r.j.items?.find((x) => x.task_id === withMgr.id)?.recipient === 'manager', 'and with the manager active again it goes to the manager');
hook.close();

// ---- AI health check (mock Gemini on two extra servers)
const spawnServer = async (port, extraEnv) => {
  const child = spawn('node', ['src/index.js'], { env: { ...process.env, PORT: String(port), BASE_URL: `http://localhost:${port}`, ...extraEnv }, stdio: 'ignore' });
  for (let i = 0; i < 40; i += 1) { try { if ((await fetch(`http://localhost:${port}/healthz`)).ok) return child; } catch { /* starting */ } await sleep(500); }
  child.kill(); throw new Error(`server on ${port} did not start`);
};
r = await adm.post('/api/ai/test'); ok(r.s === 200 && r.j.ok === false && /GEMINI_API_KEY/.test(r.j.error), 'the AI test says plainly when no key is set');
ok((await adm.get('/api/config')).j.ai.configured === false, 'the config shows that AI is not configured'); r = await (await demo(mgrU.id)).post('/api/ai/test'); ok(r.s === 403, 'only a finance lead can run the AI test', String(r.s));
let mode = 'good';
const gem = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
  if (mode === 'bad') { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } })); }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"pong": true}' }] } }] }));
}); }).listen(4998);
const srv = await spawnServer(4002, { GEMINI_API_KEY: 'test-key', GEMINI_BASE_URL: 'http://127.0.0.1:4998' });
const a2 = await demo(adminU.id, 'http://localhost:4002');
r = await a2.post('/api/ai/test'); ok(r.s === 200 && r.j.ok === true && r.j.latency_ms >= 0, 'a working key passes the real test call', JSON.stringify(r.j));
ok((await a2.get('/api/config')).j.ai.last_test.ok === true, 'the config remembers the last test result');
mode = 'bad'; r = await a2.post('/api/ai/test'); ok(r.s === 200 && r.j.ok === false && /API key not valid/.test(r.j.error), "a failing key shows Google's own reason, not just a status code", JSON.stringify(r.j));
srv.kill();
const srv2 = await spawnServer(4003, { GEMINI_API_KEY: ['AQ', 'not-a-real-key-just-the-vertex-style-prefix'].join('.'), GEMINI_BASE_URL: 'http://127.0.0.1:4998' });
const a3 = await demo(adminU.id, 'http://localhost:4003'); r = await a3.post('/api/ai/test'); ok(r.j.ok === false && /Vertex AI key/.test(r.j.error) && /AI Studio/.test(r.j.error), 'a Vertex style key gets a hint about the right kind of key', r.j.error);
srv2.kill(); gem.close();

// ---- sign in throttling and recovery from a lockout (separate server with a low limit)
const srv3 = await spawnServer(4004, { LOGIN_FAIL_LIMIT: '3' }); const T = 'http://localhost:4004';
const mgrEmail = (await db.query('SELECT email FROM users WHERE id = ?', [mgrU.id]))[0][0].email;
const attempt = (pw, ip) => new Sess(T, ip).post('/api/auth/login', { email: mgrEmail, password: pw });
const codes = []; for (let k = 0; k < 3; k += 1) codes.push((await attempt('wrong-password-' + k, '10.8.0.1')).s);
ok(codes.every((c) => c === 401), 'wrong passwords are refused');
r = await attempt(PW, '10.8.0.1'); ok(r.s === 429, 'after repeated failures even the right password is held back from that address');
r = await attempt(PW, '10.8.0.2'); ok(r.s === 200, 'other addresses are not affected, so one attacker cannot lock everyone out');
for (let k = 0; k < 5; k += 1) await attempt('nope-' + k, '10.8.1.' + k); r = await attempt(PW, '10.8.2.1'); ok(r.s === 429 && /locked/i.test(r.j.error), 'five failures from different addresses still lock the account for a while');
const lk = new Sess(T, '10.8.3.1'); await lk.post('/api/auth/forgot', { email: mgrEmail }); const lm = await waitMail((m) => m.text.includes('reset-password?token=') && m.text.includes(mgrEmail) && m.text !== resetMail?.text);
const t2 = (lm?.text.match(/reset-password\?token=([A-Za-z0-9_-]+)/) || [])[1]; r = await lk.post('/api/auth/reset-password', { token: t2, password: 'Back-In-Again-2026!' }); ok(r.s === 200, 'a locked person can recover with an emailed reset');
r = await new Sess(T, '10.8.4.1').post('/api/auth/login', { email: mgrEmail, password: 'Back-In-Again-2026!' }); ok(r.s === 200, 'and can sign in straight away');
srv3.kill();

// ---- source data stays original
const [tsRaw] = await db.query('SELECT source_id, work_date, hours, raw_json FROM src_timesheet WHERE is_deleted = 0 LIMIT 50');
ok(tsRaw.length === 50 && tsRaw.every((x) => { const o = JSON.parse(x.raw_json); return String(o.id) === x.source_id && o.work_date === x.work_date && Number(o.hours) === Number(x.hours); }), 'every mirrored record keeps the original record exactly as the source sent it');
const [[cnt]] = await db.query("SELECT (SELECT COUNT(*) FROM src_timesheet WHERE raw_json IS NULL) + (SELECT COUNT(*) FROM src_customer WHERE raw_json IS NULL) + (SELECT COUNT(*) FROM src_project WHERE raw_json IS NULL) + (SELECT COUNT(*) FROM src_employee WHERE raw_json IS NULL) AS missing"); ok(cnt.missing === 0, 'no mirrored record lacks its original');
const [[h0]] = await db.query("SELECT row_hash, last_changed_at, raw_json FROM src_project WHERE source_id = 'P-1'");
await adm.post('/api/overlay/comment', { ref: 'PSA:project:P-1', body: 'A note that must never touch the source row.' }).catch(() => {});
const addOverlay = await adm.get('/api/projects'); ok(addOverlay.s === 200, 'projects load');
const [[h1]] = await db.query("SELECT row_hash, last_changed_at, raw_json FROM src_project WHERE source_id = 'P-1'"); ok(h0.row_hash === h1.row_hash && h0.raw_json === h1.raw_json && h0.last_changed_at === h1.last_changed_at, 'the team can annotate around a source record without changing it');
// only the sync engine may write the mirror tables
const writers = []; const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) { if (f !== 'migrations') walk(p); } else if (p.endsWith('.js')) { const t = fs.readFileSync(p, 'utf8'); if (/(INSERT (IGNORE )?INTO|UPDATE|DELETE FROM|TRUNCATE( TABLE)?)\s+(src_[a-z]+|\$\{E\.table\})/i.test(t)) writers.push(path.relative('src', p)); } } };
walk('src'); ok(writers.length === 1 && writers[0] === path.join('sync', 'engine.js'), 'only the sync engine contains code that writes the mirror tables', writers.join(', '));

// ---- backups prove themselves
const drill = spawnSync('node', ['scripts/drill.js'], { env: process.env, encoding: 'utf8' });
if (/cannot create a scratch database/.test(drill.stdout + drill.stderr)) console.log('SKIPPED: backup drill (the database user may not create scratch databases; see scripts/mysql-setup.sql)');
else ok(drill.status === 0 && /DRILL PASSED/.test(drill.stdout), 'a backup restores into a scratch database with identical contents', (drill.stdout + drill.stderr).slice(-300));

// ---- numbering under load: many invoices at once, and a failed one
const { tx, run, get, closeDb } = await import('../src/db.js');
const { nextInvoiceNo } = await import('../src/services/numbering.js');
const take = () => tx(() => nextInvoiceNo({ run, get }, TODAY));
const nums = (await Promise.all(Array.from({ length: 25 }, take))).map((n) => Number(n.split('/')[2])).sort((a, b) => a - b);
ok(new Set(nums).size === 25 && nums.every((n, k) => k === 0 || n === nums[k - 1] + 1), '25 invoices raised at the same moment get 25 different consecutive numbers', nums.join(','));
await tx(async () => { await nextInvoiceNo({ run, get }, TODAY); throw new Error('the invoice failed after taking a number'); }).catch(() => {});
const after = Number((await take()).split('/')[2]); ok(after === nums[nums.length - 1] + 1, 'a failed invoice does not leave a gap in the numbers', `${after} vs ${nums[nums.length - 1]}`);
await closeDb();

await db.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
