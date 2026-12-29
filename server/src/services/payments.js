import { all, get, run, tx, todayStr, addDays, getSettings } from '../db.js';
import { gstTotals, paise, r2 } from './money.js';

export const METHODS = { bank_transfer: 'Bank transfer', upi: 'UPI', cheque: 'Cheque', card: 'Card', cash: 'Cash', other: 'Other' };

const invoiceRow = async id => await get(
  'SELECT i.*, c.state_code AS client_state FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ?',
  [id]
);
export const paymentsFor = async invoiceId => await all(
  `SELECT p.*, u.name AS recorded_by_name, v.name AS voided_by_name FROM payments p LEFT JOIN users u ON u.id = p.recorded_by LEFT JOIN users v ON v.id = p.voided_by
    WHERE p.invoice_id = ? ORDER BY p.paid_on, p.id`,
  [invoiceId]
);

/** Tax split, amount received and balance for one invoice row (needs client_state on the row). */
export async function moneyFor(inv, settings = null, payments = null) {
  const cfg = settings || (await getSettings());
  const totals = gstTotals(inv.amount, inv.gst_rate, cfg.company_state_code, inv.client_state);
  const list = payments || (await all(
    'SELECT amount, tds_amount FROM payments WHERE invoice_id = ? AND voided_at IS NULL',
    [inv.id]
  ));
  const live = list.filter((p) => !p.voided_at);
  const received = r2(live.reduce((s, p) => s + p.amount, 0));
  const tds = r2(live.reduce((s, p) => s + (p.tds_amount || 0), 0)); // tax the client deducted and pays to the government, credited against the invoice
  return { ...totals, received, tds, balance: r2(Math.max(0, totals.total - received - tds)) };
}

const fail = (error, code = 400) => ({ error, code });

export async function recordPayment(
  { invoice_id, amount, tds_amount, paid_on, method, reference, note, actor }
) {
  return await tx(async () => {
    const inv = await invoiceRow(invoice_id);
    if (!inv) return fail('Invoice not found.', 404);
    if (inv.status === 'paid') return fail('This invoice is already fully paid.', 409);
    if (inv.status !== 'sent') return fail('Payments can only be recorded once the invoice has been sent to the client.', 409);
    const amt = r2(Number(amount || 0));
    const tds = r2(Number(tds_amount || 0));
    if (!Number.isFinite(amt) || amt < 0 || !Number.isFinite(tds) || tds < 0) return fail('Amounts cannot be negative.');
    if (amt <= 0 && tds <= 0) return fail('Enter the amount received, or the TDS the client deducted.');
    if (amt <= 0 && method !== 'other') return fail('A TDS only entry is recorded with the method Other.');
    if (!METHODS[method]) return fail('Choose how the payment was made.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(paid_on)) || Number.isNaN(Date.parse(paid_on))) return fail('Pick the date the money arrived.');
    if (paid_on > todayStr()) return fail('The payment date cannot be in the future.');
    if (paid_on < inv.raised_on) return fail('The payment date cannot be before the invoice was raised.');
    const ref = String(reference || '').trim().slice(0, 80);
    if (method !== 'cash' && !ref) return fail('Add the bank, UPI or cheque reference so the payment can be matched later.');
    if (ref && (await get(
      'SELECT 1 AS x FROM payments WHERE invoice_id = ? AND reference = ? AND voided_at IS NULL',
      [inv.id, ref]
    ))) return fail('A payment with that reference is already recorded on this invoice.', 409);
    const m = await moneyFor(inv);
    if (tds > m.taxable) return fail('The TDS cannot be more than the taxable value of the invoice.');
    if (paise(amt) + paise(tds) > paise(m.balance)) return fail(`That is more than the balance of ₹${m.balance.toLocaleString('en-IN')} still due (cash plus TDS).`);
    const { id } = await run(
      'INSERT INTO payments (invoice_id, amount, tds_amount, paid_on, method, reference, note, recorded_by) VALUES (?,?,?,?,?,?,?,?)',
      [inv.id, amt, tds, paid_on, method, ref || null, String(note || '').trim().slice(0, 200) || null, actor?.id ?? null]
    );
    const settled = paise(m.balance) - paise(amt) - paise(tds) <= 0;
    if (!settled) await run(
      "UPDATE tasks SET amount_at_stake = ? WHERE invoice_id = ? AND kind = 'chase_payment' AND status <> 'done'",
      [r2((m.balance - amt - tds) / (1 + inv.gst_rate / 100)), inv.id]
    );
    if (settled) {
      await run(
        "UPDATE invoices SET status = 'paid', paid_on = ? WHERE id = ?",
        [paid_on, inv.id]
      );
      for (const t of await all(
        "SELECT id, status FROM tasks WHERE invoice_id = ? AND kind = 'chase_payment' AND status <> 'done'",
        [inv.id]
      )) {
        await run(
          "UPDATE tasks SET status = 'done', completed_at = utcnow(), snoozed_until = NULL WHERE id = ?",
          [t.id]
        );
        await run(
          'INSERT INTO task_history (task_id, from_status, to_status, note, by_user_id) VALUES (?,?,?,?,?)',
          [t.id, t.status, 'done', 'Closed automatically: payment received in full', actor?.id ?? null]
        );
      }
    }
    return { ok: true, id, settled, balance: r2(m.balance - amt - tds) };
  });
}

export async function voidPayment({ payment_id, reason, actor }) {
  return await tx(async () => {
    const p = await get('SELECT * FROM payments WHERE id = ?', [payment_id]);
    if (!p) return fail('Payment not found.', 404);
    if (p.voided_at) return fail('This payment has already been reversed.', 409);
    const why = String(reason || '').trim().slice(0, 200);
    if (why.length < 5) return fail('Say why the payment is being reversed (at least a few words).');
    await run(
      "UPDATE payments SET voided_at = utcnow(), voided_by = ?, void_reason = ? WHERE id = ?",
      [actor?.id ?? null, why, p.id]
    );
    const inv = await invoiceRow(p.invoice_id);
    const m = await moneyFor(inv);
    await run(
      "UPDATE tasks SET amount_at_stake = ? WHERE invoice_id = ? AND kind = 'chase_payment' AND status <> 'done'",
      [r2(m.balance / (1 + inv.gst_rate / 100)), inv.id]
    );
    if (inv.status === 'paid' && paise(m.balance) > 0) {
      await run(
        "UPDATE invoices SET status = 'sent', paid_on = NULL WHERE id = ?",
        [inv.id]
      );
      if (!(await get(
        "SELECT 1 AS x FROM tasks WHERE invoice_id = ? AND kind = 'chase_payment' AND status <> 'done'",
        [inv.id]
      ))) {
        const t = (await run(
          'INSERT INTO tasks (title, kind, invoice_id, project_id, owner_id, due_date, amount_at_stake) VALUES (?,?,?,?,?,?,?)',
          [`Follow up on payment for ${inv.invoice_no}`, 'chase_payment', inv.id, inv.project_id, inv.owner_id, addDays(todayStr(), 2), r2(m.balance / (1 + inv.gst_rate / 100))]  // ex-GST, like every other follow up
        )).id;
        await run(
          'INSERT INTO task_history (task_id, to_status, note, by_user_id) VALUES (?,?,?,?)',
          [t, 'open', 'Reopened because a payment was reversed', actor?.id ?? null]
        );
      }
    }
    return { ok: true, invoice_id: inv.id };
  });
}
