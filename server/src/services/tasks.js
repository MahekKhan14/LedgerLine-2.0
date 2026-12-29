import { q, get, run, tx, parseUtc, nowStr, addDays, todayStr } from '../db.js';
import { nowMs as clockMs } from '../clock.js';

export const BLOCKERS = ['PO missing', 'Waiting on client approval', 'Timesheet pending', 'Rate dispute', 'Other'];

export function escalationFor(t, rules, at = clockMs()) {
  if (t.status === 'done' || t.days_overdue <= 0) return null;
  const rule = rules.find((r) => r.active && r.step === t.nudge_count + 1);
  if (!rule) return null;
  const base = t.last_nudged_at ? parseUtc(t.last_nudged_at) : parseUtc(t.due_date);
  const dueAt = base + rule.after_hours * 3600e3;
  const snoozed = t.snoozed_until && parseUtc(t.snoozed_until) > at;
  return { step: rule.step, name: rule.name, channel: rule.channel, recipient: rule.recipient, tone: rule.tone, due_at: new Date(dueAt).toISOString(), due: !snoozed && at >= dueAt };
}

const LATE = "DATEDIFF(today(), t.due_date)";
const SELECT = `SELECT t.*, u.name AS owner_name, u.manager_id, m.name AS manager_name, i.invoice_no, p.name AS project_name, c.name AS client_name,
  GREATEST(${LATE}, 0) AS days_overdue, ${LATE} AS days_since_due
  FROM tasks t JOIN users u ON u.id = t.owner_id LEFT JOIN users m ON m.id = u.manager_id
  LEFT JOIN invoices i ON i.id = t.invoice_id LEFT JOIN projects p ON p.id = COALESCE(t.project_id, i.project_id)
  LEFT JOIN clients c ON c.id = p.client_id`;

export async function listTasks({ ownerId = null, includeDone = false } = {}) {
  const where = [];
  const params = [];
  if (!includeDone) where.push("t.status <> 'done'");
  if (ownerId) { where.push('t.owner_id = ?'); params.push(ownerId); }
  const rows = await q(`${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.amount_at_stake * (1 + GREATEST(${LATE}, 0)) DESC, t.id`, params);
  const rules = await q('SELECT * FROM escalation_rules ORDER BY step');
  return rows.map((t) => ({ ...t, escalation: escalationFor(t, rules) }));
}

export async function getTask(id) {
  const rows = await q(`${SELECT} WHERE t.id = ?`, [id]);
  if (!rows[0]) return null;
  const rules = await q('SELECT * FROM escalation_rules ORDER BY step');
  return { ...rows[0], escalation: escalationFor(rows[0], rules) };
}

export const isApprover = (actor) => !!actor && (actor.role === 'manager' || actor.role === 'admin');

/** Why this person may not complete the task as "done", or null when they may. */
export async function doneBlocker(task, actor) {
  if (task.kind === 'send_invoice' && task.invoice_id) {
    const sent = await get("SELECT 1 AS x FROM invoice_deliveries WHERE invoice_id = ? AND status IN ('sent','simulated','recorded') LIMIT 1", [task.invoice_id]);
    return sent ? null : 'Send the invoice to the client first: email it from the invoice page, or record how you sent it.';
  }
  if (task.kind !== 'get_approval' || !task.invoice_id) return null;
  const inv = await get('SELECT owner_id, status FROM invoices WHERE id = ?', [task.invoice_id]);
  if (!inv || inv.status !== 'raised') return null;
  if (!actor) return 'Invoices can only be approved inside Ledgerline, by a manager or finance lead.';
  if (!isApprover(actor)) return 'Only a manager or finance lead can approve an invoice.';
  if (actor.id === inv.owner_id) return 'You cannot approve an invoice you own. Ask another manager or finance lead.';
  return null;
}

async function advanceInvoice(task, actor) {
  if (!task.invoice_id) return;
  const inv = await get('SELECT * FROM invoices WHERE id = ?', [task.invoice_id]);
  if (!inv) return;
  const today = todayStr();
  const next = async (kind, title, due) => {
    const { id } = await run(
      'INSERT INTO tasks (title, kind, invoice_id, project_id, owner_id, due_date, amount_at_stake) VALUES (?,?,?,?,?,?,?)',
      [title, kind, inv.id, inv.project_id, inv.owner_id, due, inv.amount]
    );
    await run(
      'INSERT INTO task_history (task_id, to_status, note) VALUES (?,?,?)',
      [id, 'open', 'Task created']
    );
  };
  if (task.kind === 'get_approval' && inv.status === 'raised') {
    await run(
      "UPDATE invoices SET status = 'approved', approved_on = ?, approved_by = ? WHERE id = ?",
      [today, actor?.id ?? null, inv.id]
    );
    await next('send_invoice', `Send ${inv.invoice_no} to the client`, addDays(today, 2));
  } else if (task.kind === 'send_invoice' && inv.status === 'approved') {
    await run(
      "UPDATE invoices SET status = 'sent', sent_on = ? WHERE id = ?",
      [today, inv.id]
    );
    await next('chase_payment', `Follow up on payment for ${inv.invoice_no}`, inv.due_on);
  } else if (task.kind === 'chase_payment' && inv.status === 'sent') {
    // Finishing a follow up never marks the invoice as paid. Payment is recorded on the invoice.
    // If the money has not arrived, keep a follow up open so the invoice is not forgotten.
    await next(
      'chase_payment',
      `Follow up on payment for ${inv.invoice_no}`,
      addDays(today, 7)
    );
  }
}

export async function setTaskStatus(id, { status, blocker_reason, snooze_days, note, byUserId = null, actor = null }) {
  return await tx(async () => {
    const task = await get('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!task) return { error: 'Task not found', code: 404 };
    if (snooze_days) {
      const days = Math.min(14, Math.max(1, Number(snooze_days)));
      await run(
        'UPDATE tasks SET snoozed_until = ? WHERE id = ?',
        [nowStr(new Date(clockMs() + days * 864e5)), id]
      );
      await run(
        'INSERT INTO task_history (task_id, from_status, to_status, note, by_user_id) VALUES (?,?,?,?,?)',
        [id, task.status, task.status, note || `Asked for ${days} more days`, byUserId]
      );
      return { ok: true };
    }
    if (!['open', 'done', 'blocked'].includes(status)) return { error: 'Unknown status', code: 400 };
    if (status === 'blocked' && !blocker_reason) return { error: 'Pick a blocker reason first', code: 400 };
    if (status === 'blocked' && !BLOCKERS.includes(blocker_reason)) return { error: 'Pick one of the listed blocker reasons', code: 400 };
    if (task.status === 'done' && status === 'done') return { error: 'This task is already done', code: 409 };
    if (status === 'done') {
      const why = await doneBlocker(task, actor);
      if (why) return { error: why, code: 403 };
    }
    await run(
      'UPDATE tasks SET status = ?, blocker_reason = ?, completed_at = ?, snoozed_until = NULL WHERE id = ?',
      [status, status === 'blocked' ? blocker_reason : null, status === 'done' ? nowStr() : null, id]
    );
    await run(
      'INSERT INTO task_history (task_id, from_status, to_status, note, by_user_id) VALUES (?,?,?,?,?)',
      [id, task.status, status, String(note || (status === 'blocked' ? blocker_reason : '') || '').slice(0, 300) || null, byUserId]
    );
    if (status === 'done') await advanceInvoice(task, actor);
    return { ok: true };
  });
}
