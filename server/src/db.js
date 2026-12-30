import crypto from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import mysql from 'mysql2/promise';
import initSqlJs from 'sql.js';
import { DEMO_MODE, UTC_OFFSET_MINUTES, DB, FAKE_NOW } from './config.js';
import { nowMs, nowDate } from './clock.js';
import { seedDatabase, seedDefaults } from './seed.js';
import { hashPasswordSync, passwordProblem, temporaryPassword } from './services/passwords.js';
import { MIGRATIONS } from './migrations/index.js';

// sql.js is only used by the "Ask your data" sandbox: a throwaway in-memory copy that the model's SQL runs against.
export const SQL = await initSqlJs();

const pad = (n) => String(n).padStart(2, '0');
// Timestamps stored in the database are UTC, written as 'YYYY-MM-DD HH:MM:SS'.
export const nowStr = (d = nowDate()) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
// "Today" is the business calendar date (IST by default), so overdue counts do not flip at 5:30 am.
export const todayStr = () => nowStr(new Date(nowMs() + UTC_OFFSET_MINUTES * 60000)).slice(0, 10);
export const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return nowStr(d).slice(0, 10); };
export const periodNow = () => todayStr().slice(0, 7);
export const parseUtc = (s) => Date.parse(`${String(s).replace(' ', 'T')}${String(s).length <= 10 ? 'T00:00:00' : ''}Z`);
export const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
export const monthName = (p) => new Date(`${p}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** Whole days from a date column to today (business date). */
export const daysSince = (col) => `DATEDIFF(today(), ${col})`;
export const randomToken = (n = 24) => crypto.randomBytes(n).toString('hex');

const norm = (p = []) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v instanceof Date ? nowStr(v) : v));
// today() and utcnow() are written in SQL for readability and replaced with literals, so the business clock (and a frozen test clock) is honoured.
const expand = (sql) => (sql.includes('today()') || sql.includes('utcnow()') ? sql.replace(/\btoday\(\)/g, `'${todayStr()}'`).replace(/\butcnow\(\)/g, `'${nowStr()}'`) : sql);

// ---------- connection pool ----------
const STRICT_MODE = 'STRICT_TRANS_TABLES,ONLY_FULL_GROUP_BY,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';
export const pool = mysql.createPool({
  host: DB.host, port: DB.port, user: DB.user, password: DB.password, allowPublicKeyRetrieval: ['127.0.0.1', 'localhost', '::1'].includes(DB.host), database: DB.name,
  waitForConnections: true, connectionLimit: DB.pool, queueLimit: 0,
  dateStrings: true, decimalNumbers: true, charset: 'utf8mb4', timezone: 'Z', enableKeepAlive: true,
  ...(DB.ssl ? { ssl: { rejectUnauthorized: DB.sslRejectUnauthorized } } : {}),
});
// Every connection speaks UTC, with strict SQL rules, so behaviour does not depend on how the server was configured.
pool.on('connection', (c) => {
  c.query(`SET time_zone = '+00:00', SESSION sql_mode = '${STRICT_MODE}'${FAKE_NOW ? `, timestamp = ${Math.floor(FAKE_NOW / 1000)}` : ''}`);
});

const als = new AsyncLocalStorage();
const runner = () => als.getStore()?.conn ?? pool;

export async function all(sql, params = []) {
  const [rows] = await runner().query(expand(sql), norm(params));
  return rows;
}
export const get = async (sql, params = []) => (await all(sql, params))[0] || null;
export async function run(sql, params = []) {
  const [r] = await runner().query(expand(sql), norm(params));
  return { id: r.insertId, changes: r.affectedRows };
}
/** Runs several statements written for schema work (no parameters, no semicolons inside strings). */
export async function exec(script) {
  for (const stmt of String(script).split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean)) await runner().query(expand(stmt));
}
/** Everything inside fn runs on one connection in one transaction. A nested tx joins the outer one. */
export async function tx(fn) {
  if (als.getStore()) return fn();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const r = await als.run({ conn }, fn);
    await conn.commit();
    return r;
  } catch (e) {
    try { await conn.rollback(); } catch { /* the connection is already gone */ }
    throw e;
  } finally { conn.release(); }
}
export const q = all;
export const one = get;
export const ping = async () => { const r = await get('SELECT 1 AS ok'); return r?.ok === 1; };
export const dbInfo = async () => (await get('SELECT VERSION() AS version, DATABASE() AS name')) || {};

// ---------- settings ----------
export const DEFAULT_SETTINGS = {
  company_name: '', company_gstin: '', company_state_code: '', company_address: '', company_email: '',
  sac_code: '998313', default_gst_rate: '18', bank_details: '', invoice_footer: 'This is a computer generated invoice.',
  privacy_contact_name: '', privacy_contact_email: '', retention_years: '8', hours_per_day: '8', require_2fa: 'admins',
};
export const getSettings = async () => ({ ...DEFAULT_SETTINGS, ...Object.fromEntries((await all('SELECT `key`, `value` FROM settings')).map((r) => [r.key, r.value])) });
export const setSetting = (k, v) => run('INSERT INTO settings (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)', [k, String(v)]);

// ---------- schema migrations ----------
/** Applies every pending migration, once, in order. A MySQL named lock keeps two servers starting together from racing. */
export async function migrate() {
  const conn = await pool.getConnection();
  try {
    const [[lock]] = await conn.query("SELECT GET_LOCK('ledgerline_migrate', 60) AS got");
    if (lock.got !== 1) throw new Error('Could not get the migration lock within 60 seconds. Is another copy of Ledgerline starting up?');
    await conn.query('CREATE TABLE IF NOT EXISTS schema_migrations (id VARCHAR(80) NOT NULL PRIMARY KEY, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
    const [done] = await conn.query('SELECT id FROM schema_migrations');
    const have = new Set(done.map((r) => r.id));
    const applied = [];
    for (const m of MIGRATIONS) {
      if (have.has(m.id)) continue;
      await als.run({ conn }, async () => { await m.up({ all, get, run, exec }); });
      await conn.query('INSERT INTO schema_migrations (id) VALUES (?)', [m.id]);
      applied.push(m.id);
    }
    await conn.query("SELECT RELEASE_LOCK('ledgerline_migrate')");
    return applied;
  } finally { conn.release(); }
}

/** Empties every table except the migration record. Demo mode only. */
async function truncateAll() {
  const conn = await pool.getConnection();
  try {
    const [tables] = await conn.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations'");
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const { t } of tables) await conn.query(`TRUNCATE TABLE \`${t}\``);
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  } finally { conn.release(); }
}

// ---------- accounts ----------
export const DEMO_PASSWORD = process.env.DEMO_PASSWORD || (DEMO_MODE ? `${temporaryPassword()}` : '');
async function bootstrapUsers() {
  const any = (await all('SELECT 1 AS x FROM users LIMIT 1')).length > 0;
  const missing = await all('SELECT id, name, email FROM users WHERE password_hash IS NULL');
  if (any && !missing.length) return;
  if (!any) {
    // Brand new, empty installation outside demo mode: create the first finance lead.
    const email = adminEmailOrExit();
    const name = String(process.env.ADMIN_NAME || 'Administrator').trim();
    let password = process.env.ADMIN_PASSWORD || '';
    let generated = false;
    if (!password || passwordProblem(password, { email, name })) { password = temporaryPassword(); generated = true; }
    await run('INSERT INTO users (name, email, role, password_hash, must_change_password) VALUES (?,?,?,?,?)', [name, email, 'admin', hashPasswordSync(password), 1]);
    console.log(`\nFirst finance lead created: ${email}${generated ? `\nOne-time password (shown once, you must change it at first sign in): ${password}` : '\nSign in with the password from ADMIN_PASSWORD, then change it.'}\n`);
    return;
  }
  if (DEMO_MODE) {
    const hash = hashPasswordSync(DEMO_PASSWORD);
    for (const u of missing) await run('UPDATE users SET password_hash = ? WHERE id = ?', [hash, u.id]);
    return;
  }
  console.log('\nAccounts without a password were found. One-time passwords (shown once, each person must change theirs at first sign in):');
  for (const u of missing) {
    const pw = temporaryPassword();
    await run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', [hashPasswordSync(pw), u.id]);
    console.log(`  ${u.email}  ${pw}`);
  }
  console.log('');
}

/** A new installation outside demo mode needs ADMIN_EMAIL. Checked before anything is written, so a mistake here leaves nothing behind. */
function adminEmailOrExit() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.error('\nLedgerline cannot start: this is a new installation. Set ADMIN_EMAIL (and optionally ADMIN_NAME and ADMIN_PASSWORD) in server/.env so the first finance lead can be created.\n');
    process.exit(1);
  }
  return email;
}
const helpers = { all, get, run, exec, tx, todayStr };
export async function loadDemoSources() { const m = await import('./sync/demo.js'); await m.loadDemoSources(); }

/** Connects, migrates, and fills a brand new database. Safe to call on every start. */
export async function initDb() {
  let lastErr;
  for (let i = 0; i < 20; i += 1) {
    try { await ping(); lastErr = null; break; } catch (e) {
      lastErr = e;
      // Only wait and retry when MySQL may simply still be starting. A wrong password or missing database will not fix itself.
      if (!['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'PROTOCOL_CONNECTION_LOST', 'ECONNRESET'].includes(e.code)) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (lastErr) {
    console.error(`\nLedgerline cannot reach MySQL at ${DB.host}:${DB.port} as "${DB.user}" (database "${DB.name}"): ${lastErr.code || ''} ${lastErr.message}\nCheck the DB_* settings in server/.env, that the database exists, and that the user may use it.\n`);
    process.exit(1);
  }
  const applied = await migrate();
  if (applied.length) console.log(`Database ready (applied: ${applied.join(', ')}).`);
  const fresh = !(await get('SELECT 1 AS x FROM users LIMIT 1'));
  if (fresh) {
    if (!DEMO_MODE) adminEmailOrExit();
    // All or nothing: if anything fails part way, nothing is left behind and the next start begins clean.
    await tx(() => (DEMO_MODE ? seedDatabase(helpers) : seedDefaults(helpers)));
  }
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) await run('INSERT IGNORE INTO settings (`key`, `value`) VALUES (?, ?)', [k, v]);
  await bootstrapUsers();
}

export async function resetDemo() {
  if (!DEMO_MODE) throw new Error('Resetting data is only possible in demo mode.');
  await truncateAll();
  await seedDatabase(helpers);
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) await run('INSERT IGNORE INTO settings (`key`, `value`) VALUES (?, ?)', [k, v]);
  await bootstrapUsers();
  await loadDemoSources();
}

// Sample source systems go through the same sync pipeline as real ones.
export const needsDemoSources = async () => DEMO_MODE && !(await get('SELECT 1 AS x FROM sync_feed LIMIT 1'));
export const closeDb = () => pool.end();
