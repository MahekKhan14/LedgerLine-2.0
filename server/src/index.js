import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import 'express-async-errors'; // lets async route handlers throw: Express 4 forwards the error instead of leaving the request hanging
import helmet from 'helmet';
import cron from 'node-cron';
import { DEMO_MODE, SECURE_COOKIES, BASE_URL, APP_VERSION, FAKE_NOW } from './config.js';
import { initDb, run, ping, closeDb, dbInfo, needsDemoSources, loadDemoSources } from './db.js';
import { log, requestLogger, alertOps } from './logger.js';
import { aiEnabled } from './services/ai.js';
import { authRouter } from './auth.js';
import { api } from './routes.js';
import { reply } from './reply.js';
import { runEscalation } from './services/escalation.js';
import { purgeThreads } from './ai/threads.js';
import { runDueFeeds, retryDue } from './sync/engine.js';
import { retryOutbox } from './sync/writeback.js';

await initDb();
const startedAt = Date.now();
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../client/dist');
const app = express();
app.disable('x-powered-by');
app.use(requestLogger);
// Set TRUST_PROXY=1 when Ledgerline sits behind a load balancer, so rate limits see the real client address.
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'", "'unsafe-inline'"], 'img-src': ["'self'", 'data:'], 'font-src': ["'self'"],
      'connect-src': ["'self'"], 'object-src': ["'none'"], 'base-uri': ["'none'"], 'form-action': ["'self'"], 'frame-ancestors': ["'none'"],
    },
  },
  hsts: SECURE_COOKIES ? { maxAge: 15552000, includeSubDomains: true } : false,
  crossOriginEmbedderPolicy: false,
}));
// Liveness and database check for load balancers and uptime monitors. It reveals no data.
app.get('/healthz', async (req, res) => {
  try {
    const up = await ping();
    res.status(up ? 200 : 503).json({ status: up ? 'ok' : 'degraded', db: up ? 'up' : 'down', version: APP_VERSION, mode: DEMO_MODE ? 'demo' : 'secure', uptime_s: Math.round((Date.now() - startedAt) / 1000) });
  } catch { res.status(503).json({ status: 'degraded', db: 'down', version: APP_VERSION }); }
});
// There is deliberately no CORS: the app and the API share one origin (the dev server proxies /api).
const small = express.json({ limit: '300kb' });
// Data sync uploads are larger, and are read after sign in by their own route.
// Knowledge documents are larger too, and are read after sign in by their own route.
app.use((req, res, next) => (req.path.startsWith('/api/sync/upload/') || (req.method === 'POST' && req.path === '/api/knowledge') ? next() : small(req, res, next)));
app.use('/api/auth', authRouter);
// Answers contain invoices, amounts and people. No browser or proxy should keep a copy.
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use('/api', api);
app.use('/r', reply);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (res, p) => { if (p.endsWith('index.html')) res.set('Cache-Control', 'no-store'); } }));
  app.get('*', (req, res) => res.set('Cache-Control', 'no-store').sendFile(path.join(dist, 'index.html')));
}
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That request is too large.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'That request could not be read.' });
  if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
  log('error', 'unhandled error', { id: req.id, path: String(req.path).replace(/^\/r\/[A-Za-z0-9_-]+/, '/r/***'), error: err.message, stack: String(err.stack || '').split('\n').slice(0, 4).join(' | ') });
  alertOps(`${req.method} ${String(req.path).replace(/^\/r\/[A-Za-z0-9_-]+/, '/r/***')} failed: ${err.message}`);
  res.status(500).json({ error: 'Something went wrong on the server. Try again in a moment.', request_id: req.id });
});

if (process.env.ESCALATION_AUTOSEND === 'true') {
  cron.schedule('*/10 * * * *', () => runEscalation({ send: true }).catch((e) => console.error('Escalation run failed', e)));
  console.log('Escalation ladder is running every 10 minutes.');
}
// Scheduled data sync, retries of failed records, and updates waiting to go back to source systems.
let syncBusy = false;
cron.schedule('* * * * *', async () => { if (syncBusy) return; syncBusy = true; try { await runDueFeeds(); } catch (e) { console.error('Sync schedule failed', e.message); } finally { syncBusy = false; } });
cron.schedule('*/5 * * * *', async () => { try { await retryDue(); await retryOutbox(); } catch (e) { console.error('Sync retry failed', e.message); } });
// Housekeeping: expired reply links, old AI request logs, and a short audit trail of the last year of sign in failures stays untouched.
cron.schedule('17 3 * * *', async () => {
  try {
    await run("DELETE FROM reply_tokens WHERE expires_at < DATE_SUB(utcnow(), INTERVAL 1 DAY) OR used_at < DATE_SUB(utcnow(), INTERVAL 30 DAY)");
    await run("DELETE FROM password_resets WHERE expires_at < DATE_SUB(utcnow(), INTERVAL 1 DAY)");
    await run("DELETE FROM ai_logs WHERE created_at < DATE_SUB(utcnow(), INTERVAL 90 DAY)");
    await purgeThreads();
  } catch (e) { log('error', 'housekeeping failed', { error: e.message }); }
});

if (await needsDemoSources()) await loadDemoSources();
const port = Number(process.env.PORT || 4000);
const server = app.listen(port, async () => {
  const info = await dbInfo().catch(() => ({}));
  console.log(`Ledgerline on ${BASE_URL.startsWith('http://localhost') ? `http://localhost:${port}` : BASE_URL}  (${DEMO_MODE ? 'DEMO MODE: sample data and one-click sign in' : 'secure mode'})`);
  console.log(`Database: MySQL ${info.version || ''}, schema "${info.name || ''}"`);
  console.log(`Gemini: ${aiEnabled() ? 'key loaded from server/.env, used on the server only' : 'not configured, templates are used'}`);
  if (FAKE_NOW) console.log(`The clock is frozen at ${new Date(FAKE_NOW).toISOString()} (APP_FAKE_NOW). Do not use this in production.`);
});

// Finish the requests in flight, then close the database pool, so a restart never cuts a payment in half.
let stopping = false;
const shutdown = (sig) => {
  if (stopping) return;
  stopping = true;
  log('info', 'shutting down', { signal: sig });
  setTimeout(() => process.exit(1), 10000).unref();
  server.close(async () => { try { await closeDb(); } catch { /* already closed */ } process.exit(0); });
};
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => shutdown(sig));
process.on('unhandledRejection', (e) => { log('error', 'unhandled rejection', { error: e?.message || String(e) }); alertOps(`unhandled rejection: ${e?.message || e}`); });
