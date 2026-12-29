// Secure mode (DEMO_MODE=false) on an empty database: refusal of unsafe settings, first administrator, forced password change,
// mandatory two-factor, an empty installation not crashing anywhere, and the browser-facing security settings.
// test-all.js runs this with no server of its own: it starts the servers it needs.
import { spawn } from 'child_process';
import { makeTotp } from '../src/services/totp.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c, m, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL:', m, extra); } };
const rnd = () => Buffer.from(Array.from({ length: 40 }, () => Math.floor(Math.random() * 256))).toString('base64url');
const SECRETS = { JWT_SECRET: rnd(), DATA_KEY: rnd() };
const secureEnv = (extra = {}) => {
  const base = { ...process.env }; delete base.APP_FAKE_NOW; delete base.DEMO_PASSWORD; delete base.BASE;
  const e = { ...base, ...SECRETS, DEMO_MODE: 'false', NODE_ENV: 'development', PORT: '4005', BASE_URL: 'http://localhost:4005', ADMIN_EMAIL: '', ADMIN_NAME: '', ADMIN_PASSWORD: '', TRUST_PROXY: '', LOGIN_FAIL_LIMIT: '500', GEMINI_API_KEY: '', SMTP_HOST: '', MAIL_CAPTURE_DIR: '', TEAMS_WEBHOOK_URL: '', LOG_FORMAT: 'json', ...extra };
  return e;
};
const boot = (extra) => { const p = spawn('node', ['src/index.js'], { env: secureEnv(extra), stdio: ['ignore', 'pipe', 'pipe'] }); const out = { text: '' }; p.stdout.on('data', (c) => (out.text += c)); p.stderr.on('data', (c) => (out.text += c)); return { p, out }; };
const exits = (p) => new Promise((res) => { p.on('exit', (code) => res(code)); setTimeout(() => res('still running'), 25000); });

// ---- the server refuses to start in unsafe or incomplete settings
const refuse = async (extra, pattern, label) => { const { p, out } = boot(extra); const code = await exits(p); if (code === 'still running') p.kill(); ok(code === 1 && pattern.test(out.text), label, `${code} ${out.text.slice(0, 200)}`); };
await refuse({ JWT_SECRET: '' }, /JWT_SECRET/, 'refuses to start without a session secret');
await refuse({ JWT_SECRET: 'short' }, /JWT_SECRET/, 'refuses a short session secret');
await refuse({ DATA_KEY: '' }, /DATA_KEY/, 'refuses to start without a data key');
await refuse({ DEMO_MODE: 'true', NODE_ENV: 'production', DB_PASSWORD: 'x' }, /DEMO_MODE/, 'refuses demo mode in production');
await refuse({ APP_FAKE_NOW: '2026-10-21T10:00:00Z', NODE_ENV: 'production', DB_PASSWORD: 'x' }, /APP_FAKE_NOW/, 'refuses a frozen clock in production');
await refuse({ DB_PASSWORD: 'definitely-not-the-password' }, /cannot reach MySQL/i, 'says plainly when MySQL refuses the credentials');
await refuse({ ADMIN_EMAIL: '' }, /new installation.*ADMIN_EMAIL|ADMIN_EMAIL/s, 'a new installation needs ADMIN_EMAIL for the first finance lead');

// ---- first start
const { p: server, out } = boot({ ADMIN_EMAIL: 'owner@example.com', ADMIN_NAME: 'Test Owner' });
let up = false; for (let i = 0; i < 60 && !up; i += 1) { try { up = (await fetch('http://localhost:4005/healthz')).ok; } catch { /* starting */ } if (!up) await sleep(500); }
ok(up, 'the server starts on an empty database with ADMIN_EMAIL set', out.text.slice(0, 300));
const B = 'http://localhost:4005';
const pw = (out.text.match(/One-time password[^:]*:\s*(\S+)/) || [])[1];
ok(pw && pw.length >= 12, 'a one-time password for the first finance lead is shown once in the log');

class Sess {
  constructor() { this.cookie = ''; }
  async call(method, p, body, headers = {}) {
    const res = await fetch(B + p, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'ledgerline', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const sc = res.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { s: res.status, j, h: res.headers };
  }
  get(p) { return this.call('GET', p); } post(p, b) { return this.call('POST', p, b ?? {}); }
}
const a = new Sess();
let r = await a.get('/api/auth/public'); ok(r.s === 200 && r.j.demo === false, 'public info says this is not demo mode', JSON.stringify(r.j).slice(0, 120));
r = await a.get('/api/auth/demo-users'); ok(r.s >= 400 && r.s < 500, 'there is no list of demo users', String(r.s));
r = await a.post('/api/auth/demo-login', { userId: 1 }); ok(r.s >= 400 && r.s < 500 && !a.cookie, 'one-click sign in does not exist', String(r.s));
r = await new Sess().call('POST', '/api/auth/login', { email: 'owner@example.com', password: pw }, { 'x-requested-with': '' }); ok(r.s === 403, 'a sign in without the anti forgery header is refused');
r = await a.post('/api/auth/login', { email: 'owner@example.com', password: 'wrong-password-123' }); ok(r.s === 401 && !/owner|exist/i.test(r.j.error), 'a wrong password does not reveal whether the account exists');
r = await a.post('/api/auth/login', { email: 'nobody@example.com', password: 'wrong-password-123' }); ok(r.s === 401, 'an unknown email gets the same answer');
r = await a.post('/api/auth/login', { email: 'OWNER@example.com', password: pw }); ok(r.s === 200 && r.j.must_change_password === true, 'the first finance lead signs in with the one-time password (any letter case)', JSON.stringify(r.j).slice(0, 160));
const setCookie = r.h.get('set-cookie') || ''; ok(/HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie) && !/Secure/i.test(setCookie), 'the session cookie is HttpOnly and SameSite=Strict (Secure is added on https)', setCookie);
r = await a.get('/api/invoices'); ok(r.s === 403 && /password/i.test(r.j.error + r.j.code), 'nothing works until the one-time password is changed', JSON.stringify(r.j).slice(0, 120));
const NEW = 'Chosen-Strong-Phrase-2026!';
r = await a.post('/api/auth/change-password', { current: pw, next: 'short' }); ok(r.s === 400, 'a weak new password is refused');
r = await a.post('/api/auth/change-password', { current: pw, next: NEW }); ok(r.s === 200 && r.j.must_change_password === false, 'the password is changed', JSON.stringify(r.j).slice(0, 160));
r = await a.get('/api/invoices'); ok(r.s === 403 && /two.?factor/i.test(r.j.error + r.j.code), 'then a finance lead must set up two-factor before anything else', JSON.stringify(r.j).slice(0, 140));
r = await a.post('/api/auth/2fa/setup'); ok(r.s === 200 && r.j.secret && /^data:image\/svg|<svg/.test(r.j.qr || ''), 'two-factor setup returns a secret and a QR code');
const secret = r.j.secret;
r = await a.post('/api/auth/2fa/enable', { code: '000000' }); ok(r.s === 400 || r.s === 401, 'a wrong code does not turn two-factor on');
r = await a.post('/api/auth/2fa/enable', { code: makeTotp(secret) }); ok(r.s === 200 && r.j.recovery_codes?.length === 8, 'the right code turns it on and gives eight recovery codes', JSON.stringify(r.j).slice(0, 160));
const recovery = r.j.recovery_codes;
r = await a.get('/api/invoices'); ok(r.s === 403 && r.j.code === 'consent_required', 'then the Terms and Privacy policy must be accepted', JSON.stringify(r.j).slice(0, 120));
r = await a.post('/api/auth/consent', { version: (await a.get('/api/auth/public')).j.legal_version }); ok(r.s === 200, 'accepting them is recorded');
r = await a.get('/api/invoices'); ok(r.s === 200 && Array.isArray(r.j) && r.j.length === 0, 'now the finance lead is in, on an empty installation');

// ---- an empty installation must not crash anywhere
const gets = ['/api/activity', '/api/admin/audit', '/api/admin/users', '/api/ai/digest', '/api/ask/examples', '/api/billing', '/api/clients', '/api/config', '/api/dashboard', '/api/followups', '/api/hours', '/api/invoices?limit=20', '/api/leakage', '/api/me/teams', '/api/notifications', '/api/overlay', '/api/projects', '/api/reports', '/api/resources', '/api/review', '/api/rules', '/api/settings', '/api/sync/overview', '/api/tasks?scope=all', '/api/team', '/api/users', '/api/utilisation', '/api/writeback'];
const bad = []; for (const g of gets) { const x = await a.get(g); if (x.s >= 500) bad.push(`${g} -> ${x.s}`); }
ok(bad.length === 0, 'no screen fails on an empty installation', bad.join('; '));
r = await a.get('/api/dashboard'); ok(r.s === 200 && r.j.kpis && r.j.kpis.blocked_amount === 0, 'the dashboard shows zeros, not errors');
r = await a.get('/api/settings'); ok(r.s === 200 && r.j.settings.company_name === '' && r.j.settings.require_2fa === 'admins', 'settings start empty with two-factor required for admins');
r = await a.post('/api/ask', { question: 'who owes me money' }); ok([400, 503].includes(r.s), 'typed questions are off without a Gemini key');
r = await a.post('/api/admin/reset'); ok(r.s >= 400 && r.s < 500, 'the demo reset does not exist outside demo mode', String(r.s));
r = await a.get('/api/config'); ok(r.j.demo === false && r.j.gemini === false && r.j.email === false && r.j.ai?.configured === false, 'the config reports what is really set up');

// ---- recovery code sign in, and a second sign in needs the second factor
const b = new Sess();
r = await b.post('/api/auth/login', { email: 'owner@example.com', password: NEW }); ok(r.s === 200 && r.j.needs_2fa === true && r.j.challenge, 'signing in again asks for the second factor', JSON.stringify(r.j).slice(0, 120));
const chal = r.j.challenge;
r = await b.post('/api/auth/login/2fa', { challenge: chal, code: '123456' }); ok(r.s === 401, 'a wrong code is refused');
r = await b.post('/api/auth/login/2fa', { challenge: chal, code: recovery[0] });
ok(r.s === 200, 'a recovery code signs in', `${r.s} ${JSON.stringify(r.j).slice(0, 120)}`);
const c = new Sess(); r = await c.post('/api/auth/login', { email: 'owner@example.com', password: NEW }); const chal2 = r.j.challenge;
r = await c.post('/api/auth/login/2fa', { challenge: chal2, code: recovery[0] }); ok(r.s === 401, 'a recovery code works only once', String(r.s));
r = await c.post('/api/auth/login/2fa', { challenge: chal2, code: recovery[1] }); ok(r.s === 200, 'a different unused recovery code still works');

// ---- password reset when no mail server exists: generic answer, and the link is never written to the log
const logBefore = out.text.length; r = await new Sess().post('/api/auth/forgot', { email: 'owner@example.com' }); await sleep(800);
ok(r.s === 200 && !/reset-password\?token/.test(out.text.slice(logBefore)) && /SMTP is not set up/.test(out.text.slice(logBefore)), 'with no mail server a reset says so in the log and never prints the link');

// ---- browser facing security settings
const home = await fetch(B + '/'); const csp = home.headers.get('content-security-policy') || '';
ok(/default-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && !/unsafe-eval/.test(csp), 'the content security policy blocks framing, other origins and eval', csp.slice(0, 160));
ok(home.headers.get('x-content-type-options') === 'nosniff' && !home.headers.get('x-powered-by') && !home.headers.get('strict-transport-security'), 'nosniff is on, the framework is not advertised, and HSTS is only sent on https');
const apiRes = await fetch(B + '/api/invoices'); ok(apiRes.status === 401 && /no-store|no-cache/.test(apiRes.headers.get('cache-control') || ''), 'API answers are not cached', apiRes.headers.get('cache-control'));
const evil = await fetch(B + '/api/auth/public', { headers: { origin: 'https://evil.example' } }); ok(!evil.headers.get('access-control-allow-origin'), 'there is no CORS: other websites cannot read the API');
const spa = await fetch(B + '/reset-password?token=x'); ok(spa.status === 200 && /<div id="root">/.test(await spa.text()), 'the reset page address is served by the app');
r = await a.get('/api/does-not-exist'); ok(r.s === 404, 'unknown API addresses are a plain 404', String(r.s));

server.kill('SIGTERM'); await sleep(500);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
