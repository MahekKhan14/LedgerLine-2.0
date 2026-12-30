// npm test              runs every server suite, each on a brand new database and a fresh server
// npm test -- --ui      also runs the browser-less UI tests in ../client
// npm test -- --real-clock   uses today's date instead of the frozen mid-month date (the demo data works on any date)
// Needs a MySQL user that may create and drop the test database (TEST_DB_NAME, default "<DB_NAME>_test").
// For the backup drill to run, that user also needs CREATE on `<TEST_DB_NAME>_drill_%`.* (see scripts/mysql-setup.sql).
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import mysql from 'mysql2/promise';
import 'dotenv/config';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const PORT = Number(process.env.TEST_PORT || 4000);
const env0 = process.env;
const db = { host: env0.DB_HOST || '127.0.0.1', port: Number(env0.DB_PORT || 3306), user: env0.TEST_DB_ADMIN_USER || env0.DB_USER || 'ledgerline', password: env0.TEST_DB_ADMIN_PASSWORD ?? env0.DB_PASSWORD ?? '' };
const appUser = { user: env0.DB_USER || 'ledgerline', password: env0.DB_PASSWORD ?? '' };
const dbName = env0.TEST_DB_NAME || `${env0.DB_NAME || 'ledgerline'}_test`;
if (dbName === (env0.DB_NAME || 'ledgerline')) { console.error('TEST_DB_NAME must differ from DB_NAME. The tests drop and recreate it.'); process.exit(1); }
const rand = (n = 36) => crypto.randomBytes(n).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const testEnv = () => {
  const e = { ...env0 };
  for (const k of ['GEMINI_API_KEY', 'GEMINI_MODEL', 'TEAMS_WEBHOOK_URL', 'SMTP_HOST', 'APP_FAKE_NOW', 'NODE_ENV', 'ADMIN_EMAIL', 'GEMINI_BASE_URL', 'GEMINI_EMBEDDING_MODEL', 'RAG_MIN_SCORE', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING_V2']) delete e[k];
  Object.assign(e, {
    DEMO_MODE: 'true', DB_NAME: dbName, DB_HOST: db.host, DB_PORT: String(db.port), DB_USER: appUser.user, DB_PASSWORD: appUser.password,
    JWT_SECRET: rand(), DATA_KEY: rand(), DEMO_PASSWORD: `Demo-${rand(9)}-2026!`, PORT: String(PORT), BASE_URL: `http://localhost:${PORT}`, BASE: `http://localhost:${PORT}`,
    LOGIN_FAIL_LIMIT: '500', TRUST_PROXY: '1', TEAMS_WEBHOOK_HOSTS: '127.0.0.1', TEAMS_WEBHOOK_URL: 'http://127.0.0.1:4999/shared', MAIL_CAPTURE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'll-mail-')), GEMINI_API_KEY: '',
  });
  if (!args.has('--real-clock')) e.APP_FAKE_NOW = '2026-10-21T10:00:00Z';
  e.DEMO_PW = e.DEMO_PASSWORD;
  return e;
};
const freshDatabase = async () => {
  let c;
  try { c = await mysql.createConnection({ host: db.host, port: db.port, user: db.user, password: db.password }); } catch (e) {
    console.error(`\nCannot reach MySQL at ${db.host}:${db.port} as "${db.user}" (${e.code || e.message}).\nStart MySQL and check DB_HOST, DB_PORT, DB_USER and DB_PASSWORD in server/.env. That user must be allowed to create and drop "${dbName}" (see scripts/mysql-setup.sql).`);
    process.exit(1);
  }
  try { await c.query(`DROP DATABASE IF EXISTS \`${dbName}\``); await c.query(`CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`); } finally { await c.end(); }
};
const runCmd = (cmd, argv, opts) => new Promise((resolve) => {
  const p = spawn(cmd, argv, { stdio: 'inherit', ...opts });
  p.on('close', (code) => resolve(code));
});
async function suite(name, runner, { noServer = false } = {}) {
  console.log(`\n=== ${name} ===`);
  await freshDatabase();
  const env = testEnv();
  if (noServer) return runner(env); // the suite starts the servers it needs
  const server = spawn('node', ['src/index.js'], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  server.stderr.on('data', (c) => { stderr += c; });
  let up = false;
  for (let i = 0; i < 90 && !up; i += 1) { try { up = (await fetch(`http://localhost:${PORT}/healthz`)).ok; } catch { /* starting */ } if (!up) await sleep(500); }
  let code = 1;
  if (!up) console.error(`The server did not start.\n${stderr.slice(-1500)}`);
  else code = await runner(env);
  server.kill('SIGTERM'); await sleep(500);
  return code;
}

const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice(7).split(',') : null;
const results = [];
for (const name of ['smoke', 'data', 'features'].filter((n) => !only || only.includes(n))) {
  results.push([name, await suite(name, (env) => runCmd('node', [`tests/${name === 'smoke' ? 'smoke' : name}.mjs`], { cwd: root, env }))]);
}
if (!only || only.includes('secure')) results.push(['secure', await suite('secure', (env) => runCmd('node', ['tests/secure.mjs'], { cwd: root, env }), { noServer: true })]);
if (!only || only.includes('assistant')) results.push(['assistant', await suite('assistant', (env) => runCmd('node', ['tests/assistant.mjs'], { cwd: root, env }), { noServer: true })]);
if (args.has('--ui')) results.push(['ui', await suite('ui', (env) => runCmd('npx', ['vitest', 'run'], { cwd: path.join(root, '..', 'client'), env: { ...env, DEBUG_PRINT_LIMIT: '0' } }))]);
console.log('\n--- summary');
for (const [n, c] of results) console.log(`${c === 0 ? 'PASS' : 'FAIL'}  ${n}`);
process.exit(results.every(([, c]) => c === 0) ? 0 : 1);
