import crypto from 'crypto';
import { DEMO_MODE } from './config.js';

const pretty = process.env.LOG_FORMAT ? process.env.LOG_FORMAT === 'pretty' : DEMO_MODE;
// Reply links carry a secret in the path. It never reaches the logs.
const clean = (p) => String(p || '').replace(/^\/r\/[A-Za-z0-9_-]+/, '/r/***');

export function log(level, msg, extra = {}) {
  const line = pretty
    ? `${new Date().toISOString().slice(11, 19)} ${level.toUpperCase().padEnd(5)} ${msg}${Object.keys(extra).length ? ` ${JSON.stringify(extra)}` : ''}`
    : JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra });
  (level === 'error' ? console.error : console.log)(line);
}

/** Tags every request with an id (also returned as X-Request-Id) and logs one line when it finishes. */
export function requestLogger(req, res, next) {
  const id = crypto.randomUUID().slice(0, 8);
  req.id = id;
  res.set('X-Request-Id', id);
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    if (req.path === '/healthz') return;
    const ms = Number((process.hrtime.bigint() - start) / 1000000n);
    const level = res.statusCode >= 500 && res.statusCode !== 503 ? 'error' : res.statusCode === 503 ? 'warn' : 'info';
    if (level === 'info' && !req.path.startsWith('/api') && !req.path.startsWith('/r/')) return; // static files are not interesting
    log(level, 'http', { id, method: req.method, path: clean(req.originalUrl.split('?')[0]), status: res.statusCode, ms, user: req.user?.id ?? null });
  });
  next();
}

/** Optional: ALERT_WEBHOOK_URL receives {"text": "..."} (Slack, Teams workflows and most chat tools accept this) when something breaks. */
let lastAlert = 0;
export async function alertOps(text) {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url || Date.now() - lastAlert < 60000) return; // at most one a minute, so a failure loop cannot flood a channel
  lastAlert = Date.now();
  try {
    await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: `Ledgerline: ${String(text).slice(0, 500)}` }), signal: AbortSignal.timeout(5000) });
  } catch (e) { log('error', 'alert webhook failed', { error: e.message }); }
}
