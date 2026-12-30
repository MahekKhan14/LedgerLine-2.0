import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { spawn, spawnSync } from 'child_process';
import { pipeline } from 'stream/promises';
import { DB } from './config.js';

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
// The password goes in the environment, never on the command line where other users of the machine could see it.
const env = () => ({ ...process.env, MYSQL_PWD: DB.password });
const baseArgs = () => ['-h', DB.host, '-P', String(DB.port), '-u', DB.user];

export const toolsAvailable = () => ['mysqldump', 'mysql'].every((t) => spawnSync(t, ['--version'], { stdio: 'ignore' }).status === 0);

/** Writes a compressed, consistent (single transaction) copy of the database. Returns the file path. */
export async function backupTo(dir, name = DB.name) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `ledgerline-${stamp()}.sql.gz`);
  const dump = spawn('mysqldump', [...baseArgs(), '--single-transaction', '--hex-blob', '--routines', '--no-tablespaces', '--set-gtid-purged=OFF', '--default-character-set=utf8mb4', name], { env: env() });
  let err = '';
  dump.stderr.on('data', (c) => { err += c; });
  const done = new Promise((res, rej) => { dump.on('error', rej); dump.on('close', (code) => (code === 0 ? res() : rej(new Error(`mysqldump failed (${code}): ${err.trim().slice(0, 300)}`)))); });
  try {
    await Promise.all([pipeline(dump.stdout, zlib.createGzip(), fs.createWriteStream(file)), done]);
  } catch (e) { fs.rmSync(file, { force: true }); throw e; }
  return file;
}

/** Loads a backup file into the named database, which must already exist. */
export async function restoreFrom(file, name) {
  const mysql = spawn('mysql', [...baseArgs(), '--default-character-set=utf8mb4', name], { env: env(), stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  mysql.stderr.on('data', (c) => { err += c; });
  const done = new Promise((res, rej) => { mysql.on('error', rej); mysql.on('close', (code) => (code === 0 ? res() : rej(new Error(`mysql failed (${code}): ${err.trim().slice(0, 300)}`)))); });
  await Promise.all([pipeline(fs.createReadStream(file), zlib.createGunzip(), mysql.stdin), done]);
}

/** Keeps the newest `keep` backups in the folder and removes the rest. */
export function prune(dir, keep) {
  const files = fs.readdirSync(dir).filter((f) => /^ledgerline-.*\.sql\.gz$/.test(f)).sort().reverse();
  for (const f of files.slice(keep)) fs.rmSync(path.join(dir, f), { force: true });
  return files.slice(keep).length;
}
