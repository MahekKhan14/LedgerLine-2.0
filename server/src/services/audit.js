import { run } from '../db.js';

/**
 * Append one row to the audit log. `who` is a request (req.user and req.ip are read)
 * or any object with the same shape. Logging never breaks the request it describes.
 */
export async function audit(who, action, entity = null, entityId = null, detail = null) {
  try {
    await run(
      'INSERT INTO audit_log (user_id, user_name, action, entity, entity_id, detail, ip) VALUES (?,?,?,?,?,?,?)',
      [who?.user?.id ?? null, who?.user?.name ?? null, action, entity, entityId == null ? null : String(entityId), detail ? String(detail).slice(0, 500) : null, who?.ip ?? null]
    );
  } catch (e) { console.error('Audit log write failed:', e.message); }
}
