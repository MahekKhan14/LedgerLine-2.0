// Recording a client's promise to pay. Used by the invoice screen and, after approval, by the assistant.
import { get, run, nowStr } from '../db.js';
import { nowMs as clockMs } from '../clock.js';

const trim = (v, max) => String(v ?? '').trim().slice(0, max);
const fail = (error, code = 400) => ({ error, code });

/** Returns the invoice when this person may record this promise, otherwise { error, code }. */
export async function checkPromise(user, invoiceId, { promised_on, promised_by } = {}) {
  const inv = await get('SELECT id, invoice_no, owner_id, status FROM invoices WHERE id = ?', [invoiceId]);
  if (!inv || (user.role === 'employee' && inv.owner_id !== user.id)) return fail('Not found.', 404);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(promised_on)) || Number.isNaN(Date.parse(promised_on))) return fail('Pick the date the client promised to pay.');
  if (promised_on > nowStr(new Date(clockMs() + 120 * 864e5)).slice(0, 10)) return fail('That date is too far ahead.');
  if (!String(promised_by || '').trim()) return fail('Say who at the client made the promise.');
  if (inv.status === 'paid') return fail('This invoice is already paid.', 409);
  return { invoice: inv };
}

export async function addPromise(user, invoiceId, { promised_on, promised_by, note } = {}) {
  const r = await checkPromise(user, invoiceId, { promised_on, promised_by });
  if (r.error) return r;
  await run('INSERT INTO promises (invoice_id, promised_on, promised_by, note, created_by) VALUES (?,?,?,?,?)',
    [r.invoice.id, promised_on, trim(promised_by, 80), trim(note, 200) || null, user.id]);
  return r;
}
