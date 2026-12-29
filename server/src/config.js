import 'dotenv/config';
import crypto from 'crypto';

const env = process.env;
export const IS_PROD = env.NODE_ENV === 'production';
export const DEMO_MODE = env.DEMO_MODE === 'true';
export const BASE_URL = (env.BASE_URL || 'http://localhost:4000').replace(/\/$/, '');
export const SECURE_COOKIES = IS_PROD || BASE_URL.startsWith('https://');
// India Standard Time by default. Business dates (due, overdue, "today") follow this offset, not UTC.
export const UTC_OFFSET_MINUTES = Number.isFinite(Number(env.APP_UTC_OFFSET_MINUTES)) && env.APP_UTC_OFFSET_MINUTES !== '' && env.APP_UTC_OFFSET_MINUTES !== undefined ? Number(env.APP_UTC_OFFSET_MINUTES) : 330;
// Bump this when Terms or Privacy change in a way people must accept again.
export const LEGAL_VERSION = '2026-10-27';
export const SESSION_HOURS = 8;
export const APP_VERSION = '2.0.0';

const fatal = (msg) => { console.error(`\nLedgerline cannot start: ${msg}\n`); process.exit(1); };

if (DEMO_MODE && IS_PROD) fatal('DEMO_MODE=true is not allowed when NODE_ENV=production. Demo mode has one-click sign-in and sample data.');

// A frozen clock, for tests and for presenting the demo on a day that suits the sample data. Never allowed in production.
// Example: APP_FAKE_NOW=2026-10-20T10:00:00Z
let fake = null;
if (env.APP_FAKE_NOW) {
  if (IS_PROD) fatal('APP_FAKE_NOW freezes the clock and must not be set when NODE_ENV=production.');
  fake = Date.parse(env.APP_FAKE_NOW);
  if (!Number.isFinite(fake)) fatal('APP_FAKE_NOW is not a valid date. Example: 2026-10-20T10:00:00Z');
}
export const FAKE_NOW = fake;

let secret = env.JWT_SECRET || '';
if (secret.length < 32 || /change-this|dev-secret/i.test(secret)) {
  if (DEMO_MODE) {
    console.warn('JWT_SECRET is missing or too short, so a random one is used. Everyone is signed out whenever the server restarts. Set JWT_SECRET (32+ characters) in server/.env.');
    secret = crypto.randomBytes(48).toString('base64url');
  } else fatal('set JWT_SECRET in server/.env to a random value of at least 32 characters. Example: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"');
}
export const JWT_SECRET = secret;

// Encrypts two-factor secrets and per-person Teams webhooks. It is separate from JWT_SECRET on purpose, so rotating the
// session secret never locks anyone out of two-factor sign in.
let dataKey = env.DATA_KEY || '';
if (dataKey.length < 32) {
  if (DEMO_MODE) dataKey = crypto.createHash('sha256').update(`demo-data-key|${secret}`).digest('base64url');
  else fatal('set DATA_KEY in server/.env to a random value of at least 32 characters (it encrypts two-factor secrets). Example: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"');
}
export const DATA_KEY = dataKey;

export const DB = {
  host: env.DB_HOST || '127.0.0.1',
  port: Number(env.DB_PORT || 3306),
  user: env.DB_USER || 'ledgerline',
  password: env.DB_PASSWORD ?? '',
  name: env.DB_NAME || 'ledgerline',
  pool: Math.min(50, Math.max(2, Number(env.DB_POOL || 10))),
  ssl: env.DB_SSL === 'true',
  sslRejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
};
if (!env.DB_PASSWORD && IS_PROD) fatal('set DB_PASSWORD (and the other DB_* settings) in server/.env so Ledgerline can reach MySQL.');

export const GEMINI_MODEL_DEFAULT = 'gemini-2.5-flash';
