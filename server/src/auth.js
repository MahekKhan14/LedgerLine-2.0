import crypto from 'crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { DEMO_MODE, JWT_SECRET, SESSION_HOURS, SECURE_COOKIES, BASE_URL, LEGAL_VERSION } from './config.js';
import { all, get, run, tx, nowStr, getSettings } from './db.js';
import { DUMMY_HASH, hashPasswordSync, passwordProblem, verifyPasswordSync } from './services/passwords.js';
import { audit } from './services/audit.js';
import QRCode from 'qrcode';
import { sendMail, emailEnabled } from './services/notify.js';
import { log } from './logger.js';
import { newSecret, verifyTotp, otpauth, seal, unseal, newRecoveryCodes, useRecovery } from './services/totp.js';
import { nowMs as clockMs } from './clock.js';

const COOKIE = 'll_session';
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
const bad = (res, code, error, extra = {}) => res.status(code).json({ error, ...extra });

const parseCookies = (h = '') => Object.fromEntries(String(h).split(';').map((c) => c.trim()).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));
const cookieOpts = { httpOnly: true, sameSite: 'strict', secure: SECURE_COOKIES, path: '/' };
const issue = (res, user) => {
  const token = jwt.sign({ id: user.id, tv: user.token_version }, JWT_SECRET, { algorithm: 'HS256', expiresIn: `${SESSION_HOURS}h` });
  res.cookie(COOKIE, token, { ...cookieOpts, maxAge: SESSION_HOURS * 3600e3 });
};

/** The signed-in user for this request, or null. Checked against the database every time, so
 *  deactivating someone, changing their role or resetting their password takes effect immediately. */
async function sessionUser(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  try {
    const p = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (p.purpose) return null;
    const u = await get(
      'SELECT id, name, email, role, manager_id, active, token_version, must_change_password, totp_enabled FROM users WHERE id = ?',
      [p.id]
    );
    return u && u.active && u.token_version === p.tv ? u : null;
  } catch { return null; }
}
const accepted = async userId => !!(await get(
  'SELECT 1 AS x FROM legal_acceptances WHERE user_id = ? AND version = ?',
  [userId, LEGAL_VERSION]
));
/** Whether the finance lead's policy says this person must use a second factor. Never in demo mode, where sign in is one click. */
const needs2fa = async u => {
  if (DEMO_MODE) return false;
  const p = (await getSettings()).require_2fa;
  return p === 'all' || (p === 'leads' && u.role !== 'employee') || (p === 'admins' && u.role === 'admin');
};
const publicUser = async u => ({
  totp_enabled: !!u.totp_enabled,
  needs_2fa_setup: (await needs2fa(u)) && !u.totp_enabled,
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  manager_id: u.manager_id,
  must_change_password: !!u.must_change_password,
  needs_consent: !(await accepted(u.id))
});

/** Blocks cross-site and scripted-form requests that change data. */
export function csrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-requested-with') !== 'ledgerline') return bad(res, 403, 'This request was blocked for your safety. Reload the page and try again.');
  const origin = req.get('origin');
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { /* malformed origin */ }
    const allowed = [req.get('host'), new URL(BASE_URL).host];
    if (!allowed.includes(host)) return bad(res, 403, 'This request was blocked for your safety. Reload the page and try again.');
  }
  next();
}

/** Signed in, nothing else required (used by the consent and password screens). */
export const requireSession = async (req, res, next) => {
  const u = await sessionUser(req);
  if (!u) return bad(res, 401, 'Your session has ended. Sign in again.');
  req.user = u;
  next();
};
/** Signed in, password changed if it had to be, and current Terms and Privacy accepted. */
export const requireAuth = async (req, res, next) => await requireSession(req, res, async () => {
  if (req.user.must_change_password) return bad(res, 403, 'Choose a new password before continuing.', { code: 'password_change_required' });
  if ((await needs2fa(req.user)) && !req.user.totp_enabled) return bad(res, 403, 'Set up two-factor sign in to continue.', { code: 'two_factor_required' });
  if (!(await accepted(req.user.id))) return bad(res, 403, 'Please accept the Terms of use and Privacy policy to continue.', { code: 'consent_required' });
  next();
});
export const lead = (req, res, next) => (req.user.role === 'employee' ? bad(res, 403, 'This view is for managers and finance.') : next());
export const adminOnly = (req, res, next) => (req.user.role !== 'admin' ? bad(res, 403, 'Only the finance lead can do this.') : next());

// Only failed sign ins count here, so many wrong guesses from one address are slowed down while ordinary use is never affected.
const failLimit = Number(process.env.LOGIN_FAIL_LIMIT || 10);
const loginAttemptLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: failLimit, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many sign in attempts from this address. Wait a few minutes and try again.' } });
const forgotLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.FORGOT_LIMIT || 5), standardHeaders: true, legacyHeaders: false, message: { error: 'Too many reset requests. Wait a few minutes and try again.' } });
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many sign in attempts. Wait a few minutes and try again.' } });

export const authRouter = express.Router();
authRouter.use(csrf);

authRouter.get('/public', async (req, res) => {
  const s = await getSettings();
  res.json({ demo: DEMO_MODE, legal_version: LEGAL_VERSION, company_name: s.company_name, privacy_contact_name: s.privacy_contact_name, privacy_contact_email: s.privacy_contact_email, retention_years: s.retention_years });
});

authRouter.post('/login', loginLimiter, loginAttemptLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 200);
  const password = String(req.body?.password || '').slice(0, 200);
  const who = { ip: req.ip, user: null };
  const fail = async () => { await audit(who, 'login_failed', 'user', null, email); return bad(res, 401, 'The email or password is not right.'); };
  if (!email || !password) return await fail();
  const u = await get('SELECT * FROM users WHERE lower(email) = ?', [email]);
  if (!u || !u.active) { verifyPasswordSync(password, DUMMY_HASH); return await fail(); }
  if (u.locked_until && u.locked_until > nowStr()) { await audit({ ...who, user: u }, 'login_blocked_locked', 'user', u.id); return bad(res, 429, 'Too many wrong passwords. This account is locked for a few minutes. Try again later, or ask the finance lead to reset your password.'); }
  if (!verifyPasswordSync(password, u.password_hash)) {
    const fails = u.failed_logins + 1;
    if (fails >= MAX_FAILS) await run(
      'UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?',
      [nowStr(new Date(clockMs() + LOCK_MINUTES * 60000)), u.id]
    );
    else await run('UPDATE users SET failed_logins = ? WHERE id = ?', [fails, u.id]);
    await audit(
      { ...who, user: u },
      fails >= MAX_FAILS ? 'account_locked' : 'login_failed',
      'user',
      u.id
    );
    return await fail();
  }
  if (u.totp_enabled) {
    const challenge = jwt.sign({ id: u.id, purpose: '2fa' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });
    return res.json({ needs_2fa: true, challenge });
  }
  await finishLogin(req, res, u);
});
async function finishLogin(req, res, u) {
  await run(
    'UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?',
    [nowStr(), u.id]
  );
  issue(res, u);
  await audit({ ip: req.ip, user: u }, 'login', 'user', u.id);
  res.json(await publicUser(await get('SELECT * FROM users WHERE id = ?', [u.id])));
}
authRouter.post('/login/2fa', loginLimiter, loginAttemptLimiter, async (req, res) => {
  let p;
  try { p = jwt.verify(String(req.body?.challenge || ''), JWT_SECRET, { algorithms: ['HS256'] }); } catch { return bad(res, 401, 'That sign in took too long. Start again.'); }
  const u = p.purpose === '2fa' ? await get('SELECT * FROM users WHERE id = ? AND active = 1', [p.id]) : null;
  if (!u || !u.totp_enabled) return bad(res, 401, 'Start again.');
  if (u.locked_until && u.locked_until > nowStr()) return bad(res, 429, 'This account is locked for a few minutes. Try again later.');
  const code = String(req.body?.code || '').trim();
  let ok = false;
  const step = verifyTotp(unseal(u.totp_secret), code, u.totp_last_step);
  if (step) { await run('UPDATE users SET totp_last_step = ? WHERE id = ?', [step, u.id]); ok = true; } else {
    const left = useRecovery(JSON.parse(u.recovery_codes || '[]'), code);
    if (left) { await run(
      'UPDATE users SET recovery_codes = ? WHERE id = ?',
      [JSON.stringify(left), u.id]
    ); await audit(
      { ip: req.ip, user: u },
      'recovery_code_used',
      'user',
      u.id,
      `${left.length} left`
    ); ok = true; }
  }
  if (!ok) {
    const fails = u.failed_logins + 1;
    if (fails >= MAX_FAILS) await run(
      'UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?',
      [nowStr(new Date(clockMs() + LOCK_MINUTES * 60000)), u.id]
    );
    else await run('UPDATE users SET failed_logins = ? WHERE id = ?', [fails, u.id]);
    await audit(
      { ip: req.ip, user: u },
      fails >= MAX_FAILS ? 'account_locked' : 'login_2fa_failed',
      'user',
      u.id
    );
    return bad(res, 401, 'That code is not right. Use the current code from your authenticator app, or a recovery code.');
  }
  await finishLogin(req, res, u);
});

// ---------- forgotten password ----------
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const RESET_MINUTES = 30;
const GENERIC_FORGOT = { ok: true, message: 'If that email belongs to an active account, a reset link is on its way. It works once and expires in 30 minutes.' };

authRouter.post('/forgot', forgotLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 200);
  res.json(GENERIC_FORGOT); // the same answer whether or not the address exists, so this cannot be used to find out who has an account
  if (!email) return;
  try {
    const u = await get('SELECT id, name, email FROM users WHERE lower(email) = ? AND active = 1', [email]);
    if (!u) return;
    const recent = await get('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > DATE_SUB(utcnow(), INTERVAL 1 HOUR)', [u.id]);
    if (recent.n >= 3) return;
    const token = crypto.randomBytes(32).toString('base64url');
    await run('INSERT INTO password_resets (user_id, token_hash, expires_at, ip) VALUES (?,?,?,?)', [u.id, sha256(token), nowStr(new Date(clockMs() + RESET_MINUTES * 60000)), req.ip]);
    await audit({ ip: req.ip, user: u }, 'password_reset_requested', 'user', u.id);
    const link = `${BASE_URL}/reset-password?token=${token}`;
    if (!emailEnabled()) {
      // No mail server: the link can only be shown to whoever runs the server, and only outside production.
      if (DEMO_MODE) log('info', 'password reset link (email is not set up, so it is shown here)', { email: u.email, link });
      else log('warn', 'a password reset was requested but SMTP is not set up, so no email could be sent', { user: u.id });
      return;
    }
    await sendMail({
      to: u.email,
      subject: 'Reset your Ledgerline password',
      text: `Hello ${u.name},\n\nUse this link to choose a new password. It works once and expires in ${RESET_MINUTES} minutes.\n\n${link}\n\nIf you did not ask for this, ignore this email. Your password has not changed.`,
      html: `<p>Hello ${u.name.replace(/[<>&"]/g, '')},</p><p>Use this link to choose a new password. It works once and expires in ${RESET_MINUTES} minutes.</p><p><a href="${link}">Choose a new password</a></p><p>If you did not ask for this, ignore this email. Your password has not changed.</p>`,
    });
  } catch (e) { log('error', 'password reset request failed', { error: e.message }); }
});

const findReset = async (token) => {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(String(token || ''))) return null;
  const r = await get(
    'SELECT pr.id AS reset_id, pr.expires_at, pr.used_at, u.* FROM password_resets pr JOIN users u ON u.id = pr.user_id WHERE pr.token_hash = ?',
    [sha256(token)]
  );
  return r && !r.used_at && r.expires_at > nowStr() && r.active ? r : null;
};
authRouter.get('/reset-check', loginLimiter, async (req, res) => res.json({ valid: !!(await findReset(req.query.token)) }));
authRouter.post('/reset-password', loginLimiter, loginAttemptLimiter, async (req, res) => {
  const r = await findReset(req.body?.token);
  if (!r) return bad(res, 400, 'This reset link has expired or was already used. Ask for a new one.');
  const password = String(req.body?.password || '').slice(0, 200);
  const problem = passwordProblem(password, r);
  if (problem) return bad(res, 400, problem);
  await tx(async () => {
    await run(
      'UPDATE users SET password_hash = ?, token_version = token_version + 1, must_change_password = 0, failed_logins = 0, locked_until = NULL WHERE id = ?',
      [hashPasswordSync(password), r.id]
    );
    await run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', [nowStr(), r.id]);
  });
  await audit({ ip: req.ip, user: r }, 'password_reset_done', 'user', r.id);
  res.json({ ok: true });
});

authRouter.post('/2fa/setup', requireSession, async (req, res) => {
  const u = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (u.totp_enabled) return bad(res, 409, 'Two-factor sign in is already on.');
  const secret = newSecret();
  await run(
    'UPDATE users SET totp_secret = ?, totp_last_step = 0 WHERE id = ?',
    [seal(secret), u.id]
  );
  const uri = otpauth(u.email, secret);
  res.json({ secret, uri, qr: await QRCode.toString(uri, { type: 'svg', margin: 1, width: 200 }) });
});
authRouter.post('/2fa/enable', requireSession, async (req, res) => {
  const u = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (u.totp_enabled || !u.totp_secret) return bad(res, 409, 'Start the setup again.');
  const step = verifyTotp(unseal(u.totp_secret), req.body?.code, 0);
  if (!step) return bad(res, 400, 'That code is not right. Check the time on your phone and try the next code.');
  const rc = newRecoveryCodes();
  await run(
    'UPDATE users SET totp_enabled = 1, totp_last_step = ?, recovery_codes = ? WHERE id = ?',
    [step, JSON.stringify(rc.hashes), u.id]
  );
  await audit(req, '2fa_enabled', 'user', u.id);
  res.json({ recovery_codes: rc.plain });
});
authRouter.post('/2fa/disable', requireSession, async (req, res) => {
  const u = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!u.totp_enabled) return bad(res, 409, 'Two-factor sign in is not on.');
  if (await needs2fa(u)) return bad(res, 403, 'Your organisation requires two-factor sign in, so it cannot be turned off.');
  if (!verifyPasswordSync(String(req.body?.password || ''), u.password_hash)) return bad(res, 401, 'The password is not right.');
  await run(
    'UPDATE users SET totp_enabled = 0, totp_secret = NULL, recovery_codes = NULL WHERE id = ?',
    [u.id]
  );
  await audit(req, '2fa_disabled', 'user', u.id);
  res.json({ ok: true });
});

// One click sign in for the sample users. Exists only when DEMO_MODE=true, and the server refuses to
// start in production with it on.
authRouter.post('/demo-login', loginLimiter, async (req, res) => {
  if (!DEMO_MODE) return bad(res, 404, 'Not found.');
  const u = await get(
    'SELECT * FROM users WHERE id = ? AND active = 1',
    [Number(req.body?.userId)]
  );
  if (!u) return bad(res, 404, 'That user does not exist.');
  issue(res, u);
  await audit({ ip: req.ip, user: u }, 'demo_login', 'user', u.id);
  res.json(await publicUser(u));
});
authRouter.get('/demo-users', async (req, res) => {
  if (!DEMO_MODE) return bad(res, 404, 'Not found.');
  const order = { manager: 0, admin: 1, employee: 2 };
  res.json((await all('SELECT id, name, role FROM users WHERE active = 1')).sort((a, b) => order[a.role] - order[b.role] || a.name.localeCompare(b.name)));
});

authRouter.post('/logout', async (req, res) => {
  const u = await sessionUser(req);
  if (u) await audit({ ip: req.ip, user: u }, 'logout', 'user', u.id);
  res.clearCookie(COOKIE, cookieOpts);
  res.json({ ok: true });
});

authRouter.get('/me', requireSession, async (req, res) => res.json(await publicUser(req.user)));

authRouter.post('/consent', requireSession, async (req, res) => {
  if (String(req.body?.version) !== LEGAL_VERSION) return bad(res, 409, 'The Terms or Privacy policy changed while this page was open. Reload and read them again.');
  if (!(await accepted(req.user.id))) await run(
    'INSERT INTO legal_acceptances (user_id, version, ip) VALUES (?,?,?)',
    [req.user.id, LEGAL_VERSION, req.ip]
  );
  await audit(req, 'legal_accepted', 'user', req.user.id, LEGAL_VERSION);
  res.json(await publicUser(req.user));
});

authRouter.post('/change-password', requireSession, loginLimiter, async (req, res) => {
  const { current, next } = req.body || {};
  const u = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!verifyPasswordSync(String(current || ''), u.password_hash)) { await audit(req, 'password_change_failed', 'user', u.id); return bad(res, 400, 'The current password is not right.'); }
  const problem = passwordProblem(next, u);
  if (problem) return bad(res, 400, problem);
  if (verifyPasswordSync(String(next), u.password_hash)) return bad(res, 400, 'Choose a password you have not used just now.');
  await run(
    'UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1, failed_logins = 0, locked_until = NULL WHERE id = ?',
    [hashPasswordSync(String(next)), u.id]
  );
  const fresh = await get(
    'SELECT id, name, email, role, manager_id, token_version, must_change_password FROM users WHERE id = ?',
    [u.id]
  );
  issue(res, fresh); // every other session of this person is now signed out
  await audit(req, 'password_changed', 'user', u.id);
  res.json(await publicUser(fresh));
});
