import crypto from 'crypto';
import { all, get, run, nowStr } from '../db.js';
import { ENTITIES } from './entities.js';
import { getFeed } from './engine.js';
import { sendOutbound } from './adapters.js';
import { nowMs as clockMs } from '../clock.js';

const clip = (s, n) => String(s ?? '').trim().slice(0, n);
/**
 * The only things Ledgerline may ever send back to a source system. Everything else (hours, approvals, assignments,
 * attendance, customers, people) is read only here and has to be changed in the system of record.
 */
export const ACTIONS = {
  'task.add_comment': { entity: 'task', label: 'Add a comment to a task', clean: (p) => { const comment = clip(p.comment, 1000); if (!comment) throw new Error('The comment is empty.'); return { comment }; } },
  'task.set_blocker_flag': { entity: 'task', label: 'Mark a task as blocked or unblocked', clean: (p) => ({ blocked: !!p.blocked, reason: clip(p.reason, 300) }) },
  'task.update_status': { entity: 'task', label: 'Change a task status', conflict: true, clean: (p) => { if (!['todo', 'in_progress', 'blocked', 'done'].includes(p.status)) throw new Error('Choose a valid status.'); return { status: p.status }; } },
  'project.add_note': { entity: 'project', label: 'Add a note to a project', clean: (p) => { const note = clip(p.note, 1000); if (!note) throw new Error('The note is empty.'); return { note }; } },
};
const BACKOFF = [5, 30, 120, 360, 1440];
const parse = (ref) => { const m = String(ref || '').match(/^([^:]+):(task|project):(.+)$/); return m && { sys: m[1], entity: m[2], id: m[3] }; };

export async function requestWriteback(user, action, ref, payload = {}) {
  const def = ACTIONS[action];
  if (!def) throw Object.assign(new Error('That kind of update cannot be sent back to a source system.'), { status: 400 });
  const r = parse(ref);
  if (!r || r.entity !== def.entity) throw Object.assign(new Error('That update does not apply to this record.'), { status: 400 });
  const row = await get(
    `SELECT * FROM ${ENTITIES[r.entity].table} WHERE source_system = ? AND source_id = ? AND is_deleted = 0`,
    [r.sys, r.id]
  );
  if (!row) throw Object.assign(new Error('That record is not in the synchronised data.'), { status: 404 });
  const feed = (await all('SELECT * FROM sync_feed WHERE entity = ?', [r.entity]))[0];
  if (!feed || !feed.writeback_enabled) throw Object.assign(new Error('Sending updates back is switched off for this source. A finance lead can enable it on the Data sync page.'), { status: 409 });
  let body;
  try { body = def.clean(payload || {}); } catch (e) { throw Object.assign(e, { status: 400 }); }
  const key = crypto.createHash('sha256').update(`${action}|${ref}|${JSON.stringify(body)}|${row.row_hash}`).digest('hex').slice(0, 40);
  const dup = await get('SELECT id, status FROM sync_outbox WHERE idempotency_key = ?', [key]);
  if (dup) return { id: dup.id, status: dup.status, duplicate: true };
  const id = (await run(
    'INSERT INTO sync_outbox (feed_id, action, ref, payload, record_hash, idempotency_key, requested_by) VALUES (?,?,?,?,?,?,?)',
    [feed.id, action, ref, JSON.stringify(body), row.row_hash, key, user.id]
  )).id;
  return { id, status: 'pending', duplicate: false };
}

export async function dispatch(id) {
  const item = await get('SELECT * FROM sync_outbox WHERE id = ?', [id]);
  if (!item || !['approved', 'failed'].includes(item.status)) return item;
  const feed = await getFeed(item.feed_id);
  const def = ACTIONS[item.action];
  const r = parse(item.ref);
  const row = r && (await get(
    `SELECT row_hash FROM ${ENTITIES[r.entity].table} WHERE source_system = ? AND source_id = ?`,
    [r.sys, r.id]
  ));
  if (!feed?.writeback_enabled) { await run(
    "UPDATE sync_outbox SET status = 'rejected', last_error = ? WHERE id = ?",
    ['Sending back was switched off.', id]
  ); return await get('SELECT * FROM sync_outbox WHERE id = ?', [id]); }
  // Optimistic concurrency: a change that replaces a value is not sent if the record changed at the source after it was requested.
  if (def?.conflict && row && row.row_hash !== item.record_hash) {
    await run(
      "UPDATE sync_outbox SET status = 'conflict', last_error = ? WHERE id = ?",
      ['The record changed at the source after this was requested. Review it and ask again.', id]
    );
    return await get('SELECT * FROM sync_outbox WHERE id = ?', [id]);
  }
  try {
    await sendOutbound(feed, item);
    await run(
      "UPDATE sync_outbox SET status = 'sent', sent_at = ?, last_error = NULL, attempts = attempts + 1, next_retry_at = NULL WHERE id = ?",
      [nowStr(), id]
    );
  } catch (e) {
    const attempts = item.attempts + 1;
    await run(
      "UPDATE sync_outbox SET status = 'failed', attempts = ?, last_error = ?, next_retry_at = ? WHERE id = ?",
      [attempts, String(e.message).slice(0, 300), attempts > BACKOFF.length ? null : nowStr(new Date(clockMs() + BACKOFF[attempts - 1] * 60000)), id]
    );
  }
  return await get('SELECT * FROM sync_outbox WHERE id = ?', [id]);
}

export async function retryOutbox() {
  for (const i of await all(
    "SELECT id FROM sync_outbox WHERE status = 'failed' AND next_retry_at IS NOT NULL AND next_retry_at <= ?",
    [nowStr()]
  )) await dispatch(i.id);
}
