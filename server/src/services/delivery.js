import crypto from 'crypto';
import { get, run, tx, getSettings } from '../db.js';
import { DEMO_MODE } from '../config.js';
import { invoiceDetail } from './invoiceDetail.js';
import { invoicePdf } from './pdf.js';
import { sendMail, emailEnabled } from './notify.js';
import { setTaskStatus } from './tasks.js';
import { esc } from './documents.js';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const fail = (error, code = 400) => ({ error, code });
export const pdfName = (no) => `${String(no).replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`;

/**
 * Delivers an approved invoice to the client, then completes the "send" task so the follow up for payment starts.
 * mode 'email'  : emails the PDF to the client's address on file. Nothing is marked sent unless the mail server accepts it.
 * mode 'manual' : the person sent it some other way (a portal, their own mailbox) and says how. That is recorded as a statement, not as proof.
 * A resend on an invoice that is already sent records the delivery and changes nothing else.
 */
export async function sendInvoice({ invoiceId, actor, mode, note }) {
  const d = await invoiceDetail(invoiceId);
  if (!d) return fail('Invoice not found.', 404);
  const inv = d.invoice;
  if (inv.status === 'raised') return fail('This invoice has not been approved yet. A manager or finance lead approves it first.', 409);
  if (inv.status === 'paid') return fail('This invoice is already paid.', 409);
  const settings = await getSettings();
  const resend = inv.status === 'sent';
  let delivery;

  if (mode === 'manual') {
    const how = String(note || '').trim().slice(0, 300);
    if (how.length < 3) return fail('Say how you sent it, for example "Uploaded to the client portal" or "Emailed from my own mailbox".');
    delivery = { channel: 'manual', status: 'recorded', to: null, subject: null, error: null, sha: null, note: how };
  } else if (mode === 'email') {
    const to = String(inv.client_email || '').trim();
    if (!EMAIL_RE.test(to)) return fail('This client has no valid email address on file. Add it on the client record, or record that you sent the invoice yourself.', 409);
    if (!String(settings.company_name || '').trim()) return fail('Set your company name (and GSTIN and address) in Settings before invoices go to clients.', 409);
    if (!emailEnabled() && !DEMO_MODE) return fail('Email is not set up on this server (SMTP_HOST in server/.env), so nothing can be sent. Set it up, or record that you sent the invoice yourself.', 409);
    const pdf = await invoicePdf(d, settings);
    const subject = `Invoice ${inv.invoice_no} from ${settings.company_name} for ${inv.project_name}`;
    const text = `Hello,\n\nPlease find invoice ${inv.invoice_no} attached, for ${inv.project_name}.\nAmount due: Rs. ${d.money.total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}. Due date: ${inv.due_on}.\n\nIf anything looks wrong, reply to this email.\n\n${settings.company_name}`;
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.55;color:#14212b"><p>Hello,</p><p>Please find invoice <strong>${esc(inv.invoice_no)}</strong> attached, for ${esc(inv.project_name)}.</p><p>Amount due: <strong>Rs. ${d.money.total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong>. Due date: ${esc(inv.due_on)}.</p><p>If anything looks wrong, reply to this email.</p><p>${esc(settings.company_name)}</p></div>`;
    let sent;
    try { sent = await sendMail({ to, subject, text, html, attachments: [{ filename: pdfName(inv.invoice_no), content: pdf, contentType: 'application/pdf' }] }); } catch (e) {
      await run('INSERT INTO invoice_deliveries (invoice_id, channel, status, to_email, subject, error, by_user_id) VALUES (?,?,?,?,?,?,?)', [inv.id, 'email', 'failed', to, subject, String(e.message || e).slice(0, 400), actor?.id ?? null]);
      return fail(`The email could not be sent: ${String(e.message || e).slice(0, 200)}. The invoice is still approved and has not been marked as sent.`, 502);
    }
    delivery = { channel: 'email', status: sent.status, to, subject, error: null, sha: crypto.createHash('sha256').update(pdf).digest('hex'), note: null };
  } else return fail('Choose how the invoice was sent: email, or recorded as sent by you.');

  return await tx(async () => {
    const { id } = await run(
      'INSERT INTO invoice_deliveries (invoice_id, channel, status, to_email, subject, error, pdf_sha256, note, by_user_id) VALUES (?,?,?,?,?,?,?,?,?)',
      [inv.id, delivery.channel, delivery.status, delivery.to, delivery.subject, delivery.error, delivery.sha, delivery.note, actor?.id ?? null]
    );
    if (!resend) {
      let task = await get("SELECT id FROM tasks WHERE invoice_id = ? AND kind = 'send_invoice' AND status <> 'done' ORDER BY id LIMIT 1", [inv.id]);
      if (!task) {
        const t = await run('INSERT INTO tasks (title, kind, invoice_id, project_id, owner_id, due_date, amount_at_stake) VALUES (?,?,?,?,?,?,?)', [`Send ${inv.invoice_no} to the client`, 'send_invoice', inv.id, inv.project_id, inv.owner_id, inv.due_on, inv.amount]);
        task = { id: t.id };
      }
      const r = await setTaskStatus(task.id, { status: 'done', byUserId: actor?.id ?? null, actor, note: delivery.channel === 'email' ? `Emailed to ${delivery.to}` : `Recorded as sent: ${delivery.note}` });
      if (r.error) throw Object.assign(new Error(r.error), { status: r.code || 409 });
    }
    return { ok: true, delivery_id: id, channel: delivery.channel, status: delivery.status, resend, simulated: delivery.status === 'simulated' };
  });
}
