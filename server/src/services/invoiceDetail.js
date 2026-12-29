import { all, get, getSettings, todayStr } from '../db.js';
import { paymentsFor, moneyFor, METHODS } from './payments.js';
import { PROMISE_STATE } from './insights.js';
import { longDate } from './documents.js';

const STATE_SQL = PROMISE_STATE;

/** Everything about one invoice: header, lines, money, payments, promises, deliveries and a merged timeline. */
export async function invoiceDetail(id) {
  const inv = await get(
    `SELECT i.*, c.name AS client_name, c.avg_days_to_pay, c.gstin AS client_gstin, c.state_code AS client_state, c.address AS client_address, c.contact_email AS client_email, p.name AS project_name,
        u.name AS owner_name, ap.name AS approved_by_name FROM invoices i
      JOIN clients c ON c.id = i.client_id JOIN projects p ON p.id = i.project_id JOIN users u ON u.id = i.owner_id LEFT JOIN users ap ON ap.id = i.approved_by WHERE i.id = ?`,
    [id]
  );
  if (!inv) return null;
  const lines = await all(
    'SELECT br.*, r.name AS resource, ROUND(br.billable_days * br.rate, 2) AS amount FROM billing_records br JOIN resources r ON r.id = br.resource_id WHERE br.invoice_id = ? ORDER BY r.name',
    [inv.id]
  );
  const payments = await paymentsFor(inv.id);
  const money = await moneyFor(inv, await getSettings(), payments);
  const promises = await all(
    `SELECT pr.id, pr.promised_on, pr.promised_by, pr.note, pr.created_at, u.name AS created_by_name, ${STATE_SQL} AS state
      FROM promises pr JOIN invoices i ON i.id = pr.invoice_id LEFT JOIN users u ON u.id = pr.created_by WHERE pr.invoice_id = ? ORDER BY pr.promised_on`,
    [inv.id]
  );
  const timeline = [[inv.raised_on, 'Invoice raised'], [inv.approved_on, `Approved${inv.approved_by_name ? ` by ${inv.approved_by_name}` : ''}`], [inv.sent_on, 'Sent to the client']].filter((e) => e[0]).map(([at, t]) => ({ at, text: t, kind: 'invoice' }));
  for (const p of payments) {
    timeline.push({ at: p.paid_on, kind: 'invoice', text: `Payment of ₹${p.amount.toLocaleString('en-IN')}${p.tds_amount > 0 ? ` plus TDS credit of ₹${p.tds_amount.toLocaleString('en-IN')}` : ''} received (${METHODS[p.method] || p.method}${p.reference ? `, ref ${p.reference}` : ''})${p.recorded_by_name ? `, recorded by ${p.recorded_by_name}` : ''}` });
    if (p.voided_at) timeline.push({ at: p.voided_at, kind: 'invoice', text: `Payment of ₹${p.amount.toLocaleString('en-IN')} reversed: ${p.void_reason}${p.voided_by_name ? ` (${p.voided_by_name})` : ''}` });
  }
  for (const x of await all(
    `SELECT th.at, th.to_status, th.from_status, th.note, t.title, u.name AS by_name FROM task_history th JOIN tasks t ON t.id = th.task_id LEFT JOIN users u ON u.id = th.by_user_id WHERE t.invoice_id = ? AND th.from_status IS NOT NULL ORDER BY th.at`,
    [inv.id]
  )) {
    timeline.push({ at: x.at, kind: 'task', text: `${x.title}: ${x.from_status === x.to_status ? 'update' : `${x.from_status} to ${x.to_status}`}${x.note ? ` (${x.note})` : ''}${x.by_name ? ` by ${x.by_name}` : ''}` });
  }
  const messages = await all(
    `SELECT n.created_at AS at, n.channel, n.status, n.subject, u.name AS name FROM notification_logs n JOIN tasks t ON t.id = n.task_id JOIN users u ON u.id = n.recipient_user_id WHERE t.invoice_id = ? ORDER BY n.created_at`,
    [inv.id]
  );
  for (const m of messages) timeline.push({ at: m.at, kind: 'message', text: `Message to ${m.name} on ${m.channel === 'teams' ? 'Teams' : 'email'} (${m.status})` });
  for (const p of promises) timeline.push({ at: p.created_at, kind: 'promise', text: `Promise logged: ${p.promised_by} will pay by ${longDate(p.promised_on)}` });
  timeline.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const deliveries = await all(
    `SELECT d.id, d.channel, d.status, d.to_email, d.note, d.error, d.created_at, u.name AS by_name FROM invoice_deliveries d LEFT JOIN users u ON u.id = d.by_user_id WHERE d.invoice_id = ? ORDER BY d.id`,
    [inv.id]
  );
  for (const x of deliveries) {
    const text = x.channel === 'email' ? (x.status === 'failed' ? `Emailing the invoice to ${x.to_email} failed` : `Invoice emailed to ${x.to_email}${x.status === 'simulated' ? ' (email is not set up, so nothing left the server)' : ''}`) : `Recorded as sent by the team: ${x.note}`;
    timeline.push({ at: x.created_at, kind: 'invoice', text: `${text}${x.by_name ? ` by ${x.by_name}` : ''}` });
  }
  timeline.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const late = inv.status === 'sent' && inv.due_on < todayStr();
  return { invoice: inv, lines, timeline, promises, messages, payments, money, late, deliveries };
}
