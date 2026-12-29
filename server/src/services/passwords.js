import crypto from 'crypto';

// scrypt with a per-password random salt. Format: scrypt$N$r$p$salt$hash (hex).
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;

export function hashPasswordSync(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPasswordSync(password, stored) {
  try {
    const [scheme, n, r, p, saltHex, hashHex] = String(stored || '').split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

// Used to keep response time similar when the account does not exist.
export const DUMMY_HASH = hashPasswordSync('not-a-real-password');

const COMMON = new Set(['password', 'password123', 'qwerty123456', '123456789012', 'letmein12345', 'welcome12345', 'ledgerline123', 'admin1234567', 'iloveyou1234']);

/** Returns an error message, or null when the password is acceptable. */
export function passwordProblem(password, { email = '', name = '' } = {}) {
  const pw = String(password || '');
  if (pw.length < 12) return 'Use at least 12 characters.';
  if (pw.length > 128) return 'Use 128 characters or fewer.';
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(pw)).length;
  if (classes < 3) return 'Mix at least three of: lower case, upper case, numbers and symbols.';
  const low = pw.toLowerCase();
  if (COMMON.has(low)) return 'That password is too common.';
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 4 && low.includes(local)) return 'The password should not contain your email name.';
  const first = String(name).split(' ')[0].toLowerCase();
  if (first.length >= 4 && low.includes(first)) return 'The password should not contain your name.';
  if (/^(.)\1+$/.test(pw)) return 'That password is too repetitive.';
  return null;
}

/** A readable one-time password for new accounts and resets. */
export function temporaryPassword() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const pick = (set, n) => Array.from({ length: n }, () => set[crypto.randomInt(set.length)]).join('');
  return `${pick(letters, 5)}-${pick(digits, 3)}-${pick(letters, 5)}-${pick(digits, 3)}`;
}
