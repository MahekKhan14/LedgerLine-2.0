// API smoke test. Needs a running server in DEMO_MODE with a fresh database.
//   BASE=http://localhost:4000 DEMO_PW=<DEMO_PASSWORD from server/.env> node server/tests/smoke.mjs
const B = process.env.BASE || 'http://localhost:4000';
const NOW = process.env.APP_FAKE_NOW ? Date.parse(process.env.APP_FAKE_NOW) : Date.now();
const TODAY = new Date(NOW + 330 * 60000).toISOString().slice(0, 10);
let pass = 0, fail = 0;
const ok = (c, m, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL:', m, extra); } };
class Sess {
  constructor() { this.cookie = ''; }
  async call(method, path, body, headers = {}) {
    const res = await fetch(B + path, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'ledgerline', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const sc = res.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { s: res.status, j, h: res.headers };
  }
  get(p) { return this.call('GET', p); } post(p, b) { return this.call('POST', p, b ?? {}); } patch(p, b) { return this.call('PATCH', p, b); }
}
const demo = async (id) => { const s = new Sess(); const r = await s.post('/api/auth/demo-login', { userId: id }); if (r.j.needs_consent) await s.post('/api/auth/consent', { version: r.j.legal_version || (await s.get('/api/auth/public')).j.legal_version }); return s; };
const anon = new Sess();
// ---- unauthenticated + CSRF
ok((await anon.get('/api/tasks')).s === 401, 'tasks unauth 401');
ok((await anon.call('POST', '/api/auth/login', { email: 'a@b.co', password: 'x' }, { 'x-requested-with': '' })).s === 403, 'login without csrf header 403');
ok((await anon.call('POST', '/api/auth/login', { email: 'a@b.co', password: 'x' }, { origin: 'https://evil.example' })).s === 403, 'login with foreign origin 403');
const pub = (await anon.get('/api/auth/public')).j; ok(pub.demo === true && pub.legal_version, 'public config');
ok(!JSON.stringify(pub).toLowerCase().includes('gemini'), 'public config hides integrations');
// ---- password login, lockout
const pw = process.env.DEMO_PW;
let r = await anon.post('/api/auth/login', { email: 'meera.iyer@example.com', password: pw });
ok(r.s === 200 && r.j.role === 'manager', 'password login works', JSON.stringify(r));
const setc = r.h.get('set-cookie') || ''; ok(/HttpOnly/i.test(setc) && /SameSite=Strict/i.test(setc), 'cookie HttpOnly + SameSite=Strict', setc);
ok(r.j.needs_consent === true, 'consent required on first login');
r = await anon.get('/api/tasks'); ok(r.s === 403 && r.j.code === 'consent_required', 'API blocked until consent', JSON.stringify(r.j));
r = await anon.post('/api/auth/consent', { version: 'old' }); ok(r.s === 409, 'old consent version rejected');
r = await anon.post('/api/auth/consent', { version: pub.legal_version }); ok(r.s === 200 && !r.j.needs_consent, 'consent accepted');
const bad = new Sess(); let last;
for (let i = 0; i < 6; i++) last = await bad.post('/api/auth/login', { email: 'kabir.mehta@example.com', password: 'wrong-password-' + i });
ok(last.s === 429 || last.s === 401, 'lockout path reached', last.s);
r = await new Sess().post('/api/auth/login', { email: 'kabir.mehta@example.com', password: pw }); ok(r.s === 429, 'locked account refuses even the right password', r.s);
r = await new Sess().post('/api/auth/login', { email: 'nobody@example.com', password: 'whatever12345' }); ok(r.s === 401 && /not right/.test(r.j.error), 'unknown email generic 401');
// ---- employee access
const emp = await demo(3); // Rahul
for (const p of ['/api/billing', '/api/notifications', '/api/clients', '/api/resources', '/api/rules', '/api/leakage', '/api/dashboard', '/api/team', '/api/users', '/api/settings', '/api/admin/users', '/api/admin/audit', '/api/ask/examples']) {
  const x = await emp.get(p); ok(x.s === 403, `employee blocked from ${p}`, x.s);
}
r = await emp.get('/api/config'); ok(r.s === 200 && r.j.gemini === undefined && r.j.blockers, 'employee config has no integration flags', JSON.stringify(r.j));
const myInv = (await emp.get('/api/invoices')).j; ok(myInv.length > 0 && myInv.every((i) => i.owner_id === 3), 'employee sees only own invoices', myInv.length);
const mgr = await demo(1); const allInv = (await mgr.get('/api/invoices')).j; ok(allInv.length > myInv.length, 'manager sees all invoices');
const other = allInv.find((i) => i.owner_id !== 3); ok((await emp.get('/api/invoices/' + other.id)).s === 404, 'employee cannot open others invoice');
ok((await emp.get('/api/invoices/' + other.id + '/document')).s === 404, 'employee cannot open others invoice document');
const allTasks = (await mgr.get('/api/tasks?scope=all')).j; const otherTask = allTasks.find((t) => t.owner_id !== 3);
ok((await emp.get('/api/tasks/' + otherTask.id)).s === 404, 'employee cannot read others task');
ok((await emp.patch('/api/tasks/' + otherTask.id, { status: 'done' })).s === 404, 'employee cannot patch others task');
ok((await emp.post('/api/auth/logout')).s === 200, 'logout');
ok((await emp.get('/api/tasks')).s === 401, 'session cleared after logout (cookie cleared)') ;
// ---- separation of duties
const emp2 = await demo(3);
const approval = (await emp2.get('/api/tasks')).j.find((t) => t.kind === 'get_approval');
if (approval) {
  r = await emp2.patch('/api/tasks/' + approval.id, { status: 'done' }); ok(r.s === 403 && /manager or finance/.test(r.j.error), 'employee cannot approve own invoice', JSON.stringify(r.j));
  r = await mgr.patch('/api/tasks/' + approval.id, { status: 'done' }); ok(r.s === 200, 'manager can approve', JSON.stringify(r.j));
  const inv = (await mgr.get('/api/invoices/' + approval.invoice_id)).j; ok(inv.invoice.status === 'approved' && inv.invoice.approved_by === 1, 'invoice approved by manager id recorded');
} else console.log('no approval task for Rahul');
// ---- payments
const adm = await demo(2);
const sent = (await adm.get('/api/invoices?status=sent')).j.find((i) => i.balance > 1000 && !i.received);
ok(!!sent, 'have a sent invoice'); const full = sent.total;
const pay = (b) => adm.post(`/api/invoices/${sent.id}/payments`, b);
r = await pay({ amount: full + 1, paid_on: TODAY, method: 'upi', reference: 'X1' }); ok(r.s === 400 && /more than the balance/.test(r.j.error), 'overpayment rejected', JSON.stringify(r.j));
r = await pay({ amount: 100, paid_on: '2099-01-01', method: 'upi', reference: 'X1' }); ok(r.s === 400, 'future date rejected');
r = await pay({ amount: 100, paid_on: TODAY, method: 'upi', reference: '' }); ok(r.s === 400 && /reference/.test(r.j.error), 'reference required');
r = await emp2.post(`/api/invoices/${sent.id}/payments`, { amount: 100, paid_on: TODAY, method: 'upi', reference: 'E1' }); ok(r.s === 403, 'employee cannot record payment');
const part = Math.round(full / 2 * 100) / 100;
r = await pay({ amount: part, paid_on: TODAY, method: 'bank_transfer', reference: 'UTR-001' }); ok(r.s === 200 && !r.j.settled, 'partial payment ok', JSON.stringify(r.j));
let d = (await adm.get('/api/invoices/' + sent.id)).j; ok(d.invoice.status === 'sent' && Math.abs(d.money.balance - (full - part)) < 0.005, 'balance after partial', JSON.stringify(d.money));
r = await pay({ amount: 1, paid_on: TODAY, method: 'bank_transfer', reference: 'UTR-001' }); ok(r.s === 409, 'duplicate reference rejected');
r = await pay({ amount: d.money.balance, paid_on: TODAY, method: 'bank_transfer', reference: 'UTR-002' }); ok(r.s === 200 && r.j.settled, 'final payment settles', JSON.stringify(r.j));
d = (await adm.get('/api/invoices/' + sent.id)).j; ok(d.invoice.status === 'paid' && d.invoice.paid_on === TODAY && d.money.balance === 0, 'invoice paid');
const openChase = (await adm.get('/api/tasks?scope=all')).j.filter((t) => t.invoice_id === sent.id && t.kind === 'chase_payment');
ok(openChase.length === 0, 'chase task closed on settlement', openChase.length);
const pid = d.payments.find((p) => p.reference === 'UTR-002').id;
r = await mgr.post(`/api/payments/${pid}/void`, { reason: 'Cheque bounced' }); ok(r.s === 403, 'manager cannot void payment');
r = await adm.post(`/api/payments/${pid}/void`, { reason: 'ok' }); ok(r.s === 400, 'void needs a real reason');
r = await adm.post(`/api/payments/${pid}/void`, { reason: 'Cheque bounced at bank' }); ok(r.s === 200 && r.j.invoice.status === 'sent' && r.j.invoice.paid_on === null, 'void reopens invoice', JSON.stringify(r.j.invoice?.status));
const reopened = (await adm.get('/api/tasks?scope=all')).j.filter((t) => t.invoice_id === sent.id && t.kind === 'chase_payment'); ok(reopened.length === 1, 'chase task recreated after void');
// ---- documents
const doc = await adm.call('GET', `/api/invoices/${sent.id}/document`); ok(doc.s === 200 && /Tax invoice/.test(doc.j) && /CGST|IGST/.test(doc.j), 'invoice document renders');
ok(/script-src 'nonce-/.test(doc.h.get('content-security-policy') || ''), 'document has strict CSP');
ok(!/onclick=/.test(doc.j), 'no inline handlers');
const aud = await adm.call('GET', `/api/invoices/${sent.id}/audit`); ok(aud.s === 200 && /Audit pack/.test(aud.j), 'audit pack renders');
// ---- headers
const idx = await fetch(B + '/api/auth/public'); for (const h of ['content-security-policy', 'x-content-type-options', 'referrer-policy', 'x-frame-options', 'cross-origin-opener-policy']) ok(idx.headers.get(h), 'header ' + h);
ok(!idx.headers.get('x-powered-by'), 'no x-powered-by'); ok(!idx.headers.get('access-control-allow-origin'), 'no CORS');
// ---- admin
r = await adm.get('/api/admin/users'); ok(r.s === 200 && r.j.every((u) => !('password_hash' in u)), 'admin users list hides hashes');
r = await adm.post('/api/admin/users', { name: 'Test Person', email: 'test.person@example.com', role: 'employee', manager_id: 1 }); ok(r.s === 200 && r.j.temporary_password, 'create user', JSON.stringify(r.j));
const tp = r.j.temporary_password; const nu = new Sess();
r = await nu.post('/api/auth/login', { email: 'test.person@example.com', password: tp }); ok(r.s === 200 && r.j.must_change_password, 'new user must change password');
r = await nu.get('/api/tasks'); ok(r.s === 403 && r.j.code === 'password_change_required', 'API blocked until password changed');
r = await nu.post('/api/auth/change-password', { current: tp, next: 'short' }); ok(r.s === 400, 'weak password rejected');
r = await nu.post('/api/auth/change-password', { current: tp, next: 'Str0ng-Passphrase-42' }); ok(r.s === 200 && !r.j.must_change_password, 'password changed', JSON.stringify(r.j));
r = await nu.post('/api/auth/consent', { version: pub.legal_version }); r = await nu.get('/api/tasks'); ok(r.s === 200, 'new user works after gates');
const uid = (await adm.get('/api/admin/users')).j.find((u) => u.email === 'test.person@example.com').id;
r = await adm.patch('/api/admin/users/' + uid, { active: false }); ok(r.s === 200, 'deactivate');
r = await nu.get('/api/tasks'); ok(r.s === 401, 'deactivated user loses session immediately');
r = await adm.patch('/api/admin/users/2', { role: 'manager' }); ok(r.s === 400, 'cannot demote self');
r = await adm.get('/api/admin/audit'); ok(r.s === 200 && r.j.rows.some((x) => x.action === 'payment_recorded') && r.j.rows.some((x) => x.action === 'login_failed'), 'audit log has payments and failed logins');
r = await adm.put?.('x'); 
r = await adm.call('PUT', '/api/settings', { company_gstin: 'BADGSTIN' }); ok(r.s === 400, 'bad GSTIN rejected');
r = await adm.call('PUT', '/api/settings', { company_name: 'Acme Services Pvt Ltd', company_gstin: '29ABCDE1234F1Z5', company_state_code: '29', privacy_contact_email: 'privacy@acme.example' }); ok(r.s === 200, 'settings saved', JSON.stringify(r.j));
r = await mgr.call('PUT', '/api/settings', { company_name: 'x' }); ok(r.s === 403, 'manager cannot change settings');
// ---- client gst + intra/inter state
const cl = (await adm.get('/api/clients')).j; ok(cl[0].state_code !== undefined, 'clients carry state code');
r = await adm.patch('/api/clients/1', { gstin: '27ABCDE1234F1Z5', state_code: '29' }); ok(r.s === 409, 'synced client fields cannot be edited in the app');
r = await adm.patch('/api/clients/1', { gstin: '27ABCDE1234F1Z5', state_code: '27' }); ok(r.s === 409 && /customer system/.test(r.j.error), 'source owned fields stay read only');
// ---- ask / sandbox
r = await adm.post('/api/ask', { example: 'late30' }); ok(r.s === 200 && r.j.rows.length >= 0 && r.j.columns, 'saved question runs in sandbox', JSON.stringify(r.j).slice(0, 200));
r = await adm.post('/api/ask', { question: 'who owes me money' }); ok([200, 400, 500, 502, 503].includes(r.s), 'typed question path responds', r.s + ' ' + JSON.stringify(r.j).slice(0, 120));
// ---- reset
r = await mgr.post('/api/admin/reset'); ok(r.s === 403, 'manager cannot reset');
console.log(`\n${pass} passed, ${fail} failed`);
