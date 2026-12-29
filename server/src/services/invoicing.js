import { all, get, run, tx, addDays, todayStr, monthName, getSettings } from '../db.js';
import { r2 } from './money.js';
import { nextInvoiceNo } from './numbering.js';

export async function generateInvoice({ project_id, period, resource = null, byUserId = null }) {
  return await tx(async () => {
    const project = await get(
      'SELECT p.*, c.payment_terms_days AS terms, c.name AS client_name FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.id = ?',
      [project_id]
    );
    if (!project) return { error: 'That project does not exist.', code: 404 };
    const lines = await all(
      `SELECT br.id, br.billable_days * br.rate AS amount FROM billing_records br JOIN resources r ON r.id = br.resource_id
        WHERE br.invoice_id IS NULL AND br.project_id = ? AND br.period = ? ${resource ? 'AND r.name = ?' : ''}`,
      resource ? [project_id, period, resource] : [project_id, period]
    );
    if (!lines.length) return { error: 'Nothing is waiting to be invoiced for that item.', code: 404 };
    const total = r2(lines.reduce((s, l) => s + l.amount, 0));
    const today = todayStr();
    const existing = await get(
      'SELECT * FROM invoices WHERE project_id = ? AND period = ? ORDER BY id LIMIT 1',
      [project_id, period]
    );
    let id; let no; let mode;
    if (existing && existing.status === 'raised') {
      id = existing.id; no = existing.invoice_no; mode = 'added';
      await run(
        'UPDATE invoices SET amount = ROUND(amount + ?, 2) WHERE id = ?',
        [total, id]
      );
      await run(
        "UPDATE tasks SET amount_at_stake = amount_at_stake + ? WHERE invoice_id = ? AND status <> 'done'",
        [total, id]
      );
    } else {
      no = await nextInvoiceNo({ run, get }, today);
      mode = existing ? 'supplementary' : 'created';
      id = (await run(
        'INSERT INTO invoices (invoice_no, client_id, project_id, period, amount, status, raised_on, due_on, owner_id, gst_rate) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [no, project.client_id, project.id, period, total, 'raised', today, addDays(today, project.terms), project.owner_id, Number((await getSettings()).default_gst_rate) || 0]
      )).id;
      const t = (await run(
        'INSERT INTO tasks (title, kind, invoice_id, project_id, owner_id, due_date, amount_at_stake) VALUES (?,?,?,?,?,?,?)',
        [`Get approval for ${no}`, 'get_approval', id, project.id, project.owner_id, addDays(today, 5), total]
      )).id;
      await run(
        'INSERT INTO task_history (task_id, to_status, note, by_user_id) VALUES (?,?,?,?)',
        [t, 'open', 'Task created when the invoice was generated', byUserId]
      );
    }
    for (const l of lines) await run('UPDATE billing_records SET invoice_id = ? WHERE id = ?', [id, l.id]);
    const title = resource ? `Add ${resource} to the ${monthName(period)} invoice for ${project.name}` : `Raise ${monthName(period)} invoice for ${project.name}`;
    for (const t of await all("SELECT id FROM tasks WHERE title = ? AND status <> 'done'", [title])) {
      await run(
        "UPDATE tasks SET status = 'done', completed_at = utcnow() WHERE id = ?",
        [t.id]
      );
      await run(
        'INSERT INTO task_history (task_id, from_status, to_status, note, by_user_id) VALUES (?,?,?,?,?)',
        [t.id, 'open', 'done', `Invoice ${no} ${mode === 'added' ? 'updated' : 'generated'}`, byUserId]
      );
    }
    return { invoice_id: id, invoice_no: no, mode, amount: total, lines: lines.length };
  });
}
