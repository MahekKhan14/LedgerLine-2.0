import { all, get, run, tx, nowStr } from '../db.js';
import { ENTITIES, ORDER } from './entities.js';
import { mapRecord, hashOf } from './mapper.js';
import { fetchBatch } from './adapters.js';
import { projectEntity } from './project.js';
import { reconcile } from './recon.js';
import { detectBillingReview, refreshObservations } from './rules.js';
import { nowMs as clockMs } from '../clock.js';

export const BACKOFF_MINUTES = [5, 30, 120, 360, 1440, 1440];
const MASS_DELETE_SHARE = 0.3;
const running = new Set();
const plusMinutes = (m) => nowStr(new Date(clockMs() + m * 60000));
const jparse = (s, d = {}) => { try { return JSON.parse(s || ''); } catch { return d; } };

export const getFeed = async id => { const f = await get('SELECT * FROM sync_feed WHERE id = ?', [id]); return f && { ...f, config: jparse(f.config), mapping: jparse(f.mapping) }; };
export const listFeeds = async () => (await all('SELECT * FROM sync_feed ORDER BY id')).map((f) => ({ ...f, config: jparse(f.config), mapping: jparse(f.mapping) }));

async function recordError(feed, entity, sourceId, kind, message, payload, runId, severity = 'error') {
  const open = sourceId ? await get(
    "SELECT * FROM sync_error WHERE feed_id = ? AND source_id = ? AND status = 'open' AND severity = ? AND kind = ?",
    [feed.id, sourceId, severity, kind]
  ) : null;
  const now = nowStr();
  if (severity === 'warning') {
    if (open) return;
    await run(
      "INSERT INTO sync_error (feed_id, entity, source_id, kind, severity, message, payload, attempts, status, first_at, last_at, run_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      [feed.id, entity, sourceId, kind, severity, message.slice(0, 500), null, 0, 'open', now, now, runId]
    );
    return;
  }
  if (open) {
    const attempts = open.attempts + 1;
    const parked = attempts > BACKOFF_MINUTES.length;
    await run(
      'UPDATE sync_error SET message = ?, payload = ?, attempts = ?, next_retry_at = ?, status = ?, last_at = ?, run_id = ? WHERE id = ?',
      [message.slice(0, 500), JSON.stringify(payload).slice(0, 20000), attempts, parked ? null : plusMinutes(BACKOFF_MINUTES[attempts - 1]), parked ? 'parked' : 'open', now, runId, open.id]
    );
  } else {
    await run(
      'INSERT INTO sync_error (feed_id, entity, source_id, kind, message, payload, attempts, next_retry_at, status, first_at, last_at, run_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [feed.id, entity, sourceId || null, kind, message.slice(0, 500), JSON.stringify(payload).slice(0, 20000), 1, plusMinutes(BACKOFF_MINUTES[0]), 'open', now, now, runId]
    );
  }
}
const resolveErrors = async (feedId, sourceId, runId) => (await run(
  "UPDATE sync_error SET status = 'resolved', resolved_at = ?, next_retry_at = NULL, run_id = ? WHERE feed_id = ? AND source_id = ? AND status = 'open' AND severity = 'error'",
  [nowStr(), runId, feedId, sourceId]
)).changes;

/** Looks for another active record with the same natural key. It is only a warning: the record is still loaded. */
async function duplicateOf(E, v, sourceId) {
  const keys = E.natural.filter((k) => v[k] !== null && v[k] !== undefined && v[k] !== '');
  if (keys.length !== E.natural.length) return null;
  const where = keys.map((k) => `lower(${k}) = lower(?)`).join(' AND ');
  return await get(
    `SELECT source_id FROM ${E.table} WHERE is_deleted = 0 AND source_id <> ? AND ${where} LIMIT 1`,
    [sourceId, ...keys.map((k) => String(v[k]))]
  );
}

/** One record through map, validate, parent check, duplicate check and an idempotent upsert. Synced rows are only ever written here. */
export async function processRecord(feed, raw, runId, stats, seen = null) {
  const E = ENTITIES[feed.entity];
  const m = mapRecord(feed.entity, raw, feed.mapping);
  if (m.sourceId) seen?.add(m.sourceId);
  if (m.errors.length) { await recordError(
    feed,
    feed.entity,
    m.sourceId,
    'validation',
    m.errors.join(' '),
    raw,
    runId
  ); stats.errors += 1; return 'error'; }
  // Parent check: a task, assignment or timesheet cannot arrive before the project or person it belongs to.
  for (const [field, parent] of Object.entries(E.refs)) {
    const v = m.values[field];
    if (v && !(await get(
      `SELECT 1 AS x FROM ${ENTITIES[parent].table} WHERE source_id = ? AND is_deleted = 0`,
      [String(v)]
    ))) {
      await recordError(
        feed,
        feed.entity,
        m.sourceId,
        'missing_parent',
        `${field} "${v}" is not a known ${parent}. It will be retried.`,
        raw,
        runId
      ); stats.errors += 1; return 'error';
    }
  }
  const sys = feed.source_system;
  const now = nowStr();
  const hash = hashOf(feed.entity, m.values);
  const rawJson = JSON.stringify(raw); // the record exactly as the source sent it, kept beside the mapped columns
  const cols = Object.keys(E.fields);
  const existing = await get(
    `SELECT * FROM ${E.table} WHERE source_system = ? AND source_id = ?`,
    [sys, m.sourceId]
  );
  let result;
  if (m.deleted) {
    if (existing && !existing.is_deleted) {
      await run(
        `UPDATE ${E.table} SET is_deleted = 1, last_seen_at = ?, last_changed_at = ?, run_id = ?, raw_json = ? WHERE id = ?`,
        [now, now, runId, rawJson, existing.id]
      );
      await run(
        'INSERT INTO sync_change (run_id, entity, source_system, source_id, field, old_value, new_value) VALUES (?,?,?,?,?,?,?)',
        [runId, feed.entity, sys, m.sourceId, '(record)', 'present', 'deleted at source']
      );
      stats.deleted += 1; result = 'deleted';
    } else { stats.unchanged += 1; result = 'unchanged'; }
  } else if (!existing) {
    await run(
      `INSERT INTO ${E.table} (source_system, source_id, ${cols.join(', ')}, source_updated_at, row_hash, is_deleted, first_seen_at, last_seen_at, last_changed_at, run_id, raw_json) VALUES (?,?,${cols.map(() => '?').join(',')},?,?,0,?,?,?,?,?)`,
      [sys, m.sourceId, ...cols.map((c) => m.values[c]), m.updatedAt, hash, now, now, now, runId, rawJson]
    );
    stats.inserted += 1; result = 'inserted';
  } else if (existing.row_hash === hash && !existing.is_deleted) {
    await run(
      `UPDATE ${E.table} SET last_seen_at = ?, run_id = ?, source_updated_at = COALESCE(?, source_updated_at), raw_json = ? WHERE id = ?`,
      [now, runId, m.updatedAt, rawJson, existing.id]
    );
    stats.unchanged += 1; result = 'unchanged';
  } else {
    for (const c of cols) {
      if ((existing[c] ?? null) !== (m.values[c] ?? null)) await run(
        'INSERT INTO sync_change (run_id, entity, source_system, source_id, field, old_value, new_value) VALUES (?,?,?,?,?,?,?)',
        [runId, feed.entity, sys, m.sourceId, c, existing[c] == null ? null : String(existing[c]), m.values[c] == null ? null : String(m.values[c])]
      );
    }
    if (existing.is_deleted) await run(
      'INSERT INTO sync_change (run_id, entity, source_system, source_id, field, old_value, new_value) VALUES (?,?,?,?,?,?,?)',
      [runId, feed.entity, sys, m.sourceId, '(record)', 'deleted', 'restored']
    );
    await run(
      `UPDATE ${E.table} SET ${cols.map((c) => `${c} = ?`).join(', ')}, source_updated_at = ?, row_hash = ?, is_deleted = 0, last_seen_at = ?, last_changed_at = ?, run_id = ?, raw_json = ? WHERE id = ?`,
      [...cols.map((c) => m.values[c]), m.updatedAt, hash, now, now, runId, rawJson, existing.id]
    );
    stats.updated += 1; result = 'updated';
  }
  await resolveErrors(feed.id, m.sourceId, runId);
  if (result !== 'deleted' && !m.deleted) {
    const dup = await duplicateOf(E, m.values, m.sourceId);
    if (dup) { await recordError(
      feed,
      feed.entity,
      m.sourceId,
      'possible_duplicate',
      `Looks like the same ${feed.entity} as source id ${dup.source_id} (same ${E.natural.join(' + ')}). Both are kept until the source owner merges them.`,
      null,
      runId,
      'warning'
    ); stats.warnings += 1; }
  }
  return result;
}

/**
 * Runs one feed. mode 'full' means the batch is the complete current set, so anything missing is soft deleted (guarded against mass deletes).
 * mode 'incremental' means the batch only holds changes, and deletions arrive as a deleted flag.
 */
export async function runFeed(feedId, { trigger = 'manual', uploaded = null, userId = null, allowMassDelete = false } = {}) {
  const feed = await getFeed(feedId);
  if (!feed) throw Object.assign(new Error('That data feed does not exist.'), { status: 404 });
  if (!feed.enabled && trigger === 'schedule') return null;
  if (running.has(feed.id)) throw Object.assign(new Error('This feed is already running. Try again in a moment.'), { status: 409 });
  running.add(feed.id);
  const started = nowStr();
  const runId = (await run(
    'INSERT INTO sync_run (feed_id, entity, trigger_type, mode, started_at, by_user_id) VALUES (?,?,?,?,?,?)',
    [feed.id, feed.entity, trigger, feed.mode, started, userId]
  )).id;
  const stats = { fetched: 0, inserted: 0, updated: 0, unchanged: 0, deleted: 0, errors: 0, warnings: 0 };
  let message = null;
  let status = 'success';
  let batch = null;
  try {
    batch = await fetchBatch(feed, { uploaded });
    const records = batch.records;
    stats.fetched = records.length;
    const seen = new Set();
    const inBatch = new Map();
    await tx(async () => {
      for (let i = 0; i < records.length; i += 1) { // later copy of the same source id wins; the repeat is reported, not silently dropped
        const id = String(records[i]?.[feed.mapping.id || 'id'] ?? '');
        if (id && inBatch.has(id)) {
          await recordError(feed, feed.entity, id, 'duplicate_source_id', `Source id ${id} appears more than once in this batch (rows ${inBatch.get(id) + 1} and ${i + 1}). The later one was used.`, null, runId, 'warning');
          stats.warnings += 1;
        }
        inBatch.set(id, i);
      }
      for (let i = 0; i < records.length; i += 1) {
        const raw = records[i];
        const id = String(raw?.[feed.mapping.id || 'id'] ?? '');
        if (id && inBatch.get(id) !== i) continue;
        try { await processRecord(feed, raw, runId, stats, seen); } catch (e) { stats.errors += 1; await recordError(feed, feed.entity, id || null, 'internal', e.message, raw, runId); }
      }
      if (feed.mode === 'full' && !batch.partial) {
        const E = ENTITIES[feed.entity];
        const active = await all(
          `SELECT id, source_id FROM ${E.table} WHERE source_system = ? AND is_deleted = 0`,
          [feed.source_system]
        );
        const gone = active.filter((r) => !seen.has(r.source_id));
        if (gone.length && gone.length > Math.max(5, active.length * MASS_DELETE_SHARE) && !allowMassDelete) {
          message = `${gone.length} of ${active.length} existing records were missing from this batch, so none were removed. If that is expected, run again and allow the removals.`;
          await recordError(
            feed,
            feed.entity,
            null,
            'mass_delete_blocked',
            message,
            null,
            runId,
            'warning'
          ); stats.warnings += 1;
          status = 'partial';
        } else {
          const now = nowStr();
          for (const g of gone) {
            await run(
              `UPDATE ${E.table} SET is_deleted = 1, last_changed_at = ?, run_id = ? WHERE id = ?`,
              [now, runId, g.id]
            );
            await run(
              'INSERT INTO sync_change (run_id, entity, source_system, source_id, field, old_value, new_value) VALUES (?,?,?,?,?,?,?)',
              [runId, feed.entity, feed.source_system, g.source_id, '(record)', 'present', 'no longer in source']
            );
            stats.deleted += 1;
          }
        }
      }
    });
    if (stats.errors) status = status === 'partial' ? 'partial' : 'partial';
    const newest = records.map((r) => String(r?.[feed.mapping.updated_at || 'updated_at'] ?? '')).filter(Boolean).sort().pop();
    await run(
      'UPDATE sync_feed SET `cursor` = COALESCE(?, `cursor`) WHERE id = ?',
      [newest || null, feed.id]
    );
    await batch.finish?.(true);
  } catch (e) {
    status = 'failed'; message = e.message;
    await batch?.finish?.(false, e.message);
    await recordError(feed, feed.entity, null, 'fetch_failed', e.message, null, runId);
    stats.errors += 1;
  } finally { running.delete(feed.id); }
  if (status !== 'failed') {
    try { await projectEntity(feed.entity, runId); } catch (e) { message = `Records were stored but could not be applied to the app: ${e.message}`; status = 'partial'; await recordError(feed, feed.entity, null, 'projection_failed', e.message, null, runId); }
    try { await reconcile(feed, runId, batch?.control, stats); } catch (e) { console.error('Reconciliation failed:', e.message); }
    if (['project', 'assignment', 'attendance', 'task', 'timesheet'].includes(feed.entity)) { try { await detectBillingReview(); await refreshObservations(); } catch (e) { console.error('Billing review failed:', e.message); } }
  }
  await run(
    'UPDATE sync_run SET finished_at = ?, status = ?, fetched = ?, inserted = ?, updated = ?, unchanged = ?, deleted = ?, errors = ?, warnings = ?, message = ? WHERE id = ?',
    [nowStr(), status, stats.fetched, stats.inserted, stats.updated, stats.unchanged, stats.deleted, stats.errors, stats.warnings, message, runId]
  );
  await run(
    'UPDATE sync_feed SET last_run_at = ?, last_status = ? WHERE id = ?',
    [nowStr(), status, feed.id]
  );
  return await get('SELECT * FROM sync_run WHERE id = ?', [runId]);
}

/** Re-processes failed records that are due, using the payload that was stored when they failed. */
export async function retryDue({ feedId = null, force = false } = {}) {
  const now = nowStr();
  const rows = (await all(
    `SELECT * FROM sync_error WHERE status = 'open' AND severity = 'error' AND payload IS NOT NULL AND source_id IS NOT NULL ${feedId ? 'AND feed_id = ?' : ''} ${force ? '' : 'AND next_retry_at <= ?'}`,
    [...(feedId ? [feedId] : []), ...(force ? [] : [now])]
  )).sort((a, b) => ORDER.indexOf(a.entity) - ORDER.indexOf(b.entity));
  const out = { tried: rows.length, fixed: 0, still_failing: 0 };
  const touched = new Set();
  for (const e of rows) {
    const feed = await getFeed(e.feed_id);
    if (!feed) continue;
    const stats = { inserted: 0, updated: 0, unchanged: 0, deleted: 0, errors: 0, warnings: 0 };
    let r;
    try { r = await tx(
      async () => await processRecord(feed, JSON.parse(e.payload), e.run_id || 0, stats)
    ); } catch { r = 'error'; }
    if (r === 'error') out.still_failing += 1; else { out.fixed += 1; touched.add(feed.entity); }
  }
  for (const k of ORDER) if (touched.has(k)) await projectEntity(k, null);
  return out;
}

export async function runDueFeeds() {
  const t = clockMs();
  for (const f of await listFeeds()) {
    if (!f.enabled || f.adapter === 'upload' || !(f.frequency_minutes > 0)) continue;
    if (f.last_run_at && t - Date.parse(`${f.last_run_at.replace(' ', 'T')}Z`) < f.frequency_minutes * 60000 - 20000) continue;
    try { await runFeed(f.id, { trigger: 'schedule' }); } catch (e) { if (e.status !== 409) console.error(`Scheduled sync of ${f.entity} failed:`, e.message); }
  }
}

/** Runs every enabled feed in dependency order (customers before projects, and so on). */
export async function runAll({ trigger = 'manual', userId = null } = {}) {
  const feeds = (await listFeeds()).filter((f) => f.enabled && f.adapter !== 'upload').sort((a, b) => ORDER.indexOf(a.entity) - ORDER.indexOf(b.entity));
  const out = [];
  for (const f of feeds) out.push(await runFeed(f.id, { trigger, userId }));
  return out;
}
