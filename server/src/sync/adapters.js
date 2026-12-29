import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SYNC_DIR = process.env.SYNC_DIR ? path.resolve(process.env.SYNC_DIR) : path.resolve(here, '../../data/sync');
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_RECORDS = 50000;
const MAX_PAGES = 50;

export const ADAPTERS = {
  upload: 'Controlled import (an approved person uploads a file)',
  file: 'Scheduled file drop (a folder the source system exports into)',
  http: 'Approved API (the source system is called on a schedule)',
};

const hostsAllowed = () => String(process.env.SYNC_ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
export const feedDir = (feed, sub) => path.join(SYNC_DIR, `feed-${feed.id}`, sub);

/** Only https hosts that an administrator listed in SYNC_ALLOWED_HOSTS can be called. Redirects are refused. */
export function checkUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Error('The API address is not a valid URL.'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && process.env.SYNC_ALLOW_HTTP === 'true')) throw new Error('The API address must start with https://.');
  if (u.username || u.password) throw new Error('Do not put a username or password in the API address.');
  if (!hostsAllowed().includes(u.hostname.toLowerCase())) throw new Error(`The host ${u.hostname} is not approved. Add it to SYNC_ALLOWED_HOSTS in server/.env first.`);
  return u;
}
export const tokenEnvOk = (name) => !name || /^SYNC_TOKEN_[A-Z0-9_]{1,40}$/.test(name);

const normalise = (body) => {
  const records = Array.isArray(body) ? body : body?.records;
  if (!Array.isArray(records)) throw new Error('The data must be a list of records, or an object with a "records" list.');
  if (records.length > MAX_RECORDS) throw new Error(`Too many records in one batch (limit ${MAX_RECORDS}).`);
  return { records, control: Array.isArray(body) ? null : body.control || null };
};

async function httpBatch(feed) {
  const base = checkUrl(feed.config.url);
  const headers = { Accept: 'application/json', 'User-Agent': 'Ledgerline-sync/1' };
  if (feed.config.token_env) {
    const t = process.env[feed.config.token_env];
    if (!tokenEnvOk(feed.config.token_env) || !t) throw new Error(`The access token ${feed.config.token_env} is not set on the server.`);
    headers.Authorization = `Bearer ${t}`;
  }
  if (feed.mode === 'incremental' && feed.cursor) base.searchParams.set(feed.config.since_param || 'updated_since', feed.cursor);
  let url = base.toString();
  const records = [];
  let control = null;
  let partial = false;
  for (let page = 0; url && page < MAX_PAGES; page += 1) {
    checkUrl(url);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    let res;
    try { res = await fetch(url, { headers, signal: ctl.signal, redirect: 'error' }); } catch (e) { throw new Error(`The source system could not be reached (${e.name === 'AbortError' ? 'timed out' : e.cause?.code || e.message}).`); } finally { clearTimeout(timer); }
    if (!res.ok) throw new Error(`The source system answered with HTTP ${res.status}.`);
    const textBody = await res.text();
    if (textBody.length > MAX_BYTES) throw new Error('The response is larger than the 10 MB limit.');
    let body;
    try { body = JSON.parse(textBody); } catch { throw new Error('The source system did not return valid JSON.'); }
    const n = normalise(body);
    records.push(...n.records);
    control = n.control || control;
    url = body?.next || null;
    if (url) { const nu = checkUrl(url); if (nu.host !== base.host) throw new Error('The next page points to a different host, so it was not followed.'); }
  }
  if (url) partial = true;
  return { records, control, partial };
}

function fileBatch(feed) {
  const inbox = feedDir(feed, 'inbox');
  fs.mkdirSync(inbox, { recursive: true, mode: 0o700 });
  const files = fs.readdirSync(inbox).filter((f) => /\.json$/i.test(f)).sort();
  const records = [];
  let control = null;
  for (const f of files) {
    const full = path.join(inbox, f);
    if (fs.statSync(full).size > MAX_BYTES) throw new Error(`${f} is larger than the 10 MB limit.`);
    let n;
    try { n = normalise(JSON.parse(fs.readFileSync(full, 'utf8'))); } catch (e) { throw new Error(`${f}: ${e.message}`); }
    records.push(...n.records);
    control = n.control || control;
  }
  // A folder of change files is a set of increments, so it never counts as the complete list.
  return {
    records, control, partial: files.length > 1 && feed.mode === 'full',
    finish: async (ok, why) => {
      const to = feedDir(feed, ok ? 'processed' : 'failed');
      fs.mkdirSync(to, { recursive: true, mode: 0o700 });
      for (const f of files) { try { fs.renameSync(path.join(inbox, f), path.join(to, `${Date.now()}-${f}`)); } catch { /* already moved */ } }
      if (!ok && why) fs.writeFileSync(path.join(to, `${Date.now()}-error.txt`), why);
    },
  };
}

export async function fetchBatch(feed, { uploaded } = {}) {
  if (uploaded) { const n = normalise(uploaded); return { ...n, partial: false }; }
  if (feed.adapter === 'http') return await httpBatch(feed);
  if (feed.adapter === 'file') return fileBatch(feed);
  throw new Error('This feed is fed by controlled imports. Upload a file from the Data sync page.');
}

/** Sends one approved update to the source system. File feeds write a JSON file the source picks up. */
export async function sendOutbound(feed, item) {
  const body = { id: item.id, action: item.action, ref: item.ref, payload: JSON.parse(item.payload), idempotency_key: item.idempotency_key, requested_at: item.created_at };
  if (feed.adapter === 'http' && feed.writeback_url) {
    const u = checkUrl(feed.writeback_url);
    const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': item.idempotency_key, 'User-Agent': 'Ledgerline-sync/1' };
    if (feed.config.token_env && process.env[feed.config.token_env]) headers.Authorization = `Bearer ${process.env[feed.config.token_env]}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const res = await fetch(u, { method: 'POST', headers, body: JSON.stringify(body), signal: ctl.signal, redirect: 'error' });
      if (!res.ok) throw new Error(`The source system answered with HTTP ${res.status}.`);
    } finally { clearTimeout(timer); }
    return;
  }
  const dir = feedDir(feed, 'outbox');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, `${String(item.id).padStart(6, '0')}-${crypto.randomBytes(3).toString('hex')}.json`), JSON.stringify(body, null, 2), { mode: 0o600 });
}
