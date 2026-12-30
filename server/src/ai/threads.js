// Conversations belong to one person. A status column stops two requests from running the same conversation at once,
// which is what keeps a double click on "Approve" from doing the change twice.
import crypto from 'crypto';
import { all, get, run, nowStr } from '../db.js';
import { send, decide, view, saver } from './agent.js';
import { nowMs } from '../clock.js';

const fail = (message, status) => Object.assign(new Error(message), { status });
const STALE_MS = 10 * 60000; // longer than the slowest possible run
const MAX_MESSAGES = 120; // a run that has not finished by now was cut off, for example by a restart
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function owned(id, user) {
  const t = UUID.test(String(id)) ? await get('SELECT * FROM ai_thread WHERE id = ? AND user_id = ? AND role = ?', [id, user.id, user.role]) : null;
  if (!t) throw fail('That conversation was not found.', 404);
  return t;
}
const setStatus = (id, status) => run('UPDATE ai_thread SET status = ?, updated_at = ? WHERE id = ?', [status, nowStr(), id]);
async function claim(id, from) {
  const r = await run(`UPDATE ai_thread SET status = 'running', updated_at = ? WHERE id = ? AND (status = ? OR (status = 'running' AND updated_at < ?))`, [nowStr(), id, from, nowStr(new Date(nowMs() - STALE_MS))]);
  return r.changes === 1;
}

async function state(id) {
  const v = await view(id);
  // Only the latest saved step is needed once nothing is waiting, so older ones are removed to keep the tables small.
  if (!v.pending.length) await saver.prune(id);
  await setStatus(id, v.pending.length ? 'waiting' : 'idle');
  return { thread_id: id, ...v };
}

export async function chat({ user, ip, threadId, message }) {
  let id = threadId;
  if (id) await owned(id, user);
  else {
    id = crypto.randomUUID();
    await run('INSERT INTO ai_thread (id, user_id, role, title, updated_at) VALUES (?,?,?,?,?)', [id, user.id, user.role, String(message).trim().slice(0, 80), nowStr()]);
  }
  const { pending, messages } = await view(id);
  if (messages.length >= MAX_MESSAGES) throw fail('This conversation is very long. Start a new one.', 409);
  if (pending.length) { await setStatus(id, 'waiting'); throw fail('Approve or reject the waiting change first.', 409); }
  if (!(await claim(id, 'idle')) && !(await claim(id, 'waiting'))) throw fail('This conversation is still working on your last message.', 409);
  try {
    await send(id, message, { user, ip, sources: [], done: [] });
  } catch (e) {
    await setStatus(id, 'idle');
    // Errors from the model library carry their own status codes and wording: never pass those to the screen.
    throw Object.assign(fail('The AI service did not finish the reply. Try again in a moment.', 502), { cause: e });
  }
  return state(id);
}

export async function resolve({ user, ip, threadId, approve, ids }) {
  await owned(threadId, user);
  const { pending } = await view(threadId);
  if (!pending.length) throw fail('There is nothing waiting for approval.', 409);
  // The ids tie the click to what was on screen, so an old tab cannot approve a newer proposal.
  if (!Array.isArray(ids) || ids.length !== pending.length || !pending.every((p) => ids.includes(p.id))) throw fail('The proposed change has changed. Reload and check it again.', 409);
  if (!(await claim(threadId, 'waiting'))) throw fail('This change is already being handled.', 409);
  const ctx = { user, ip, sources: [], done: [] };
  try {
    await decide(threadId, { approve: approve === true, ids }, ctx);
  } catch (e) {
    console.error('Assistant reply after approval failed', e.message);
    const v = await state(threadId);
    // Say what really happened: the change may be saved even though the reply could not be written.
    return { ...v, notice: ctx.done.length ? `${ctx.done.join('. ')}. The assistant could not write its reply.` : 'The assistant could not finish. Nothing was changed.' };
  }
  return state(threadId);
}

export const listThreads = (user) => all('SELECT id, title, status, updated_at FROM ai_thread WHERE user_id = ? AND role = ? ORDER BY updated_at DESC LIMIT 20', [user.id, user.role]);
export async function readThread(user, id) { await owned(id, user); return { thread_id: id, ...(await view(id)) }; }
export async function removeThread(user, id) {
  await owned(id, user);
  await saver.deleteThread(id);
  await run('DELETE FROM ai_thread WHERE id = ?', [id]);
}

/** Conversations are not business records: they are removed after 30 days without use. */
export async function purgeThreads() {
  const old = await all('SELECT id FROM ai_thread WHERE updated_at < DATE_SUB(utcnow(), INTERVAL 30 DAY) LIMIT 500');
  for (const t of old) { await saver.deleteThread(t.id); await run('DELETE FROM ai_thread WHERE id = ?', [t.id]); }
  return old.length;
}
