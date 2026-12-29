import crypto from 'crypto';
import { DATA_KEY } from '../config.js';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newSecret = () => { const b = crypto.randomBytes(20); let bits = ''; for (const x of b) bits += x.toString(2).padStart(8, '0'); return bits.match(/.{5}/g).map((c) => B32[parseInt(c, 2)]).join(''); };
const decode = (s) => { let bits = ''; for (const c of s.replace(/=+$/, '').toUpperCase()) bits += B32.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2))); };
const hotp = (secret, step) => {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', decode(secret)).update(buf).digest();
  const o = h[19] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0');
};
export const stepNow = (t = Date.now()) => Math.floor(t / 30000);
/** RFC 6238, 30 second steps, one step either side for clock drift. Returns the matched step so a code cannot be used twice. */
export function verifyTotp(secret, code, lastStep = 0, t = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  for (const d of [0, -1, 1]) {
    const s = stepNow(t) + d;
    const a = Buffer.from(hotp(secret, s));
    if (s > lastStep && crypto.timingSafeEqual(a, Buffer.from(c))) return s;
  }
  return null;
}
export const makeTotp = (secret, t) => hotp(secret, stepNow(t));
export const otpauth = (email, secret) => `otpauth://totp/Ledgerline:${encodeURIComponent(email)}?secret=${secret}&issuer=Ledgerline&digits=6&period=30`;

// Secrets are stored encrypted, so a copy of the database alone does not give out second factors. The key is DATA_KEY, not JWT_SECRET,
// so changing the session secret never locks anyone out of two-factor sign in.
const key = crypto.scryptSync(DATA_KEY, 'ledgerline-data-v1', 32);
const macKey = crypto.createHmac('sha256', key).update('recovery-codes').digest();
export const seal = (s) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key, iv); const e = Buffer.concat([c.update(s, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), e]).toString('base64'); };
export const unseal = (b) => { const raw = Buffer.from(b, 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12)); d.setAuthTag(raw.subarray(12, 28)); return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'); };

// Keyed hash: a leaked database cannot be used to guess recovery codes offline without DATA_KEY.
const hashCode = (c) => crypto.createHmac('sha256', macKey).update(String(c).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
export function newRecoveryCodes(n = 8) {
  const plain = Array.from({ length: n }, () => `${crypto.randomBytes(4).toString('hex')}-${crypto.randomBytes(4).toString('hex')}`.toUpperCase());
  return { plain, hashes: plain.map(hashCode) };
}
/** Returns the remaining hashes if the code matched one, otherwise null. Each recovery code works once. */
export function useRecovery(hashes, code) {
  const h = Buffer.from(hashCode(code));
  const hit = hashes.find((x) => x.length === h.length && crypto.timingSafeEqual(Buffer.from(x), h));
  return hit ? hashes.filter((x) => x !== hit) : null;
}
