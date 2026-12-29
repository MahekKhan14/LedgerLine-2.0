import crypto from 'crypto';
import { monthName, todayStr } from '../db.js';
import { rupeesInWords } from './money.js';
import { METHODS } from './payments.js';

export const STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
  10: 'Bihar', 11: 'Sikkim', 12: 'Arunachal Pradesh', 13: 'Nagaland', 14: 'Manipur', 15: 'Mizoram', 16: 'Tripura', 17: 'Meghalaya', 18: 'Assam', 19: 'West Bengal', 20: 'Jharkhand', 21: 'Odisha',
  22: 'Chhattisgarh', 23: 'Madhya Pradesh', 24: 'Gujarat', 26: 'Dadra and Nagar Haveli and Daman and Diu', 27: 'Maharashtra', 29: 'Karnataka', 30: 'Goa', 31: 'Lakshadweep', 32: 'Kerala',
  33: 'Tamil Nadu', 34: 'Puducherry', 35: 'Andaman and Nicobar Islands', 36: 'Telangana', 37: 'Andhra Pradesh', 38: 'Ladakh',
};

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const rupees0 = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
export const longDate = (s) => (s ? new Date(`${String(s).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
const stamp = (s) => (String(s).length > 10 ? `${longDate(s)} ${String(s).slice(11, 16)} UTC` : longDate(s));

const CSS = `body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",Arial,sans-serif;color:#14212b;max-width:860px;margin:32px auto;padding:0 20px}
h1{font:600 26px Georgia,serif;margin:0 0 4px}h2{font:600 16px Georgia,serif;margin:26px 0 8px;border-bottom:1px solid #c8d4d2;padding-bottom:4px}
table{width:100%;border-collapse:collapse}td,th{padding:6px 8px;border-bottom:1px solid #e2e8e6;text-align:left;vertical-align:top}th{color:#58696f;font-weight:500}
.r{text-align:right}.muted{color:#58696f}.two{display:grid;grid-template-columns:1fr 1fr;gap:24px}dl{display:grid;grid-template-columns:150px 1fr;gap:4px 12px;margin:0}dt{color:#58696f}dd{margin:0}
.banner{background:#f6e9cf;border-left:4px solid #e0a43a;padding:10px 14px;margin:14px 0;border-radius:0 6px 6px 0}.tot td{border:0;padding:3px 8px}.tot .grand td{border-top:2px solid #14212b;font-weight:600;font-size:16px}
button{margin:0 0 16px;padding:8px 20px;border-radius:999px;border:1px solid #0f4c5c;background:#0f4c5c;color:#fff;font:inherit;cursor:pointer}
@media (max-width:600px){.two{grid-template-columns:1fr}}@media print{button{display:none}body{margin:0}}`;

/** Wraps a body in a page that has no inline event handlers, so a strict CSP can allow only this one script. */
export function shell(title, body) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body>
<button id="print" type="button">Print or save as PDF</button>${body}<script nonce="${nonce}">document.getElementById('print').addEventListener('click',function(){window.print()})</script></body></html>`;
  return { html, csp };
}

const rows = (items, rightFrom = 99) => items.map((r) => `<tr>${r.map((c, k) => `<td${k >= rightFrom ? ' class="r"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('');

export function invoiceDocument(d, s) {
  const { invoice: i, lines, money: m, payments } = d;
  const supplierState = STATES[s.company_state_code] || s.company_state_code || '';
  const placeOfSupply = i.client_state ? `${STATES[i.client_state] || i.client_state} (${i.client_state})` : 'Same state as supplier (client state not on file)';
  const unapproved = i.status === 'raised';
  const body = `
<h1>${unapproved ? 'Draft invoice' : 'Tax invoice'} ${esc(i.invoice_no)}</h1>
<p class="muted">${unapproved ? 'Not valid until approved. ' : ''}Prepared ${esc(longDate(todayStr()))}</p>
${unapproved ? '<div class="banner">This invoice is waiting for approval. Do not send it to the client yet.</div>' : ''}
${s.company_name ? '' : '<div class="banner">Your company name, GSTIN and address are not set. A finance lead can add them in Settings before invoices go to clients.</div>'}
<div class="two">
  <div><h2>From</h2><strong>${esc(s.company_name || 'Company name not set')}</strong><br>${esc(s.company_address).replace(/\n/g, '<br>')}<br>${s.company_gstin ? `GSTIN: ${esc(s.company_gstin)}<br>` : 'GSTIN: not set<br>'}${supplierState ? `State: ${esc(supplierState)} (${esc(s.company_state_code)})<br>` : ''}${esc(s.company_email)}</div>
  <div><h2>Bill to</h2><strong>${esc(i.client_name)}</strong><br>${esc(i.client_address || '').replace(/\n/g, '<br>')}${i.client_address ? '<br>' : ''}${i.client_gstin ? `GSTIN: ${esc(i.client_gstin)}` : 'GSTIN: not on file'}</div>
</div>
<h2>Details</h2>
<dl><dt>Invoice number</dt><dd>${esc(i.invoice_no)}</dd><dt>Invoice date</dt><dd>${esc(longDate(i.raised_on))}</dd><dt>Due date</dt><dd>${esc(longDate(i.due_on))}</dd>
<dt>Service period</dt><dd>${esc(monthName(i.period))}</dd><dt>Project</dt><dd>${esc(i.project_name)}</dd><dt>IRN</dt><dd>${i.irn ? `${esc(i.irn)} (${esc(longDate(i.irn_date))})` : 'Not recorded'}</dd><dt>Place of supply</dt><dd>${esc(placeOfSupply)}</dd><dt>SAC</dt><dd>${esc(s.sac_code)}</dd></dl>
<h2>Services</h2>
<table><tr><th>#</th><th>Description</th><th class="r">Days</th><th class="r">Rate per day</th><th class="r">Amount</th></tr>
${rows(lines.map((l, n) => [n + 1, `${l.resource} (${i.project_name})`, l.billable_days, money(l.rate), money(l.amount)]), 2)}</table>
<table class="tot" style="width:60%;margin-left:auto;margin-top:12px">
<tr><td>Taxable value</td><td class="r">${money(m.taxable)}</td></tr>
${m.intra ? `<tr><td>CGST @ ${m.rate / 2}%</td><td class="r">${money(m.cgst)}</td></tr><tr><td>SGST @ ${m.rate / 2}%</td><td class="r">${money(m.sgst)}</td></tr>` : `<tr><td>IGST @ ${m.rate}%</td><td class="r">${money(m.igst)}</td></tr>`}
<tr class="grand"><td>Total</td><td class="r">${money(m.total)}</td></tr>
${m.received > 0 || m.tds > 0 ? `<tr><td>Received</td><td class="r">${money(m.received)}</td></tr>${m.tds > 0 ? `<tr><td>TDS deducted by client</td><td class="r">${money(m.tds)}</td></tr>` : ''}<tr><td><strong>Balance due</strong></td><td class="r"><strong>${money(m.balance)}</strong></td></tr>` : ''}
</table>
<p class="muted">Amount in words: ${esc(rupeesInWords(m.total))}</p>
${payments.filter((p) => !p.voided_at).length ? `<h2>Payments received</h2><table><tr><th>Date</th><th>Method</th><th>Reference</th><th class="r">TDS</th><th class="r">Amount</th></tr>${rows(payments.filter((p) => !p.voided_at).map((p) => [longDate(p.paid_on), METHODS[p.method] || p.method, p.reference || '', money(p.tds_amount || 0), money(p.amount)]), 3)}</table>` : ''}
${s.bank_details ? `<h2>Payment details</h2><p style="white-space:pre-line">${esc(s.bank_details)}</p>` : ''}
<p class="muted" style="margin-top:28px">${esc(s.invoice_footer)}</p>`;
  return shell(`Invoice ${i.invoice_no}`, body);
}

export function auditPack(d) {
  const { invoice: i, lines, timeline, promises, messages, money: m, payments } = d;
  const body = `<h1>Audit pack: ${esc(i.invoice_no)}</h1><p class="muted">Prepared ${esc(longDate(todayStr()))}, from Ledgerline records</p>
<dl><dt>Client</dt><dd>${esc(i.client_name)}</dd><dt>Project</dt><dd>${esc(i.project_name)}</dd><dt>Work period</dt><dd>${esc(monthName(i.period))}</dd><dt>Taxable value</dt><dd>${esc(money(m.taxable))}</dd><dt>GST (${esc(m.rate)}%)</dt><dd>${esc(money(m.tax))}</dd><dt>Total</dt><dd>${esc(money(m.total))}</dd><dt>Received</dt><dd>${esc(money(m.received))}</dd><dt>TDS credited</dt><dd>${esc(money(m.tds || 0))}</dd><dt>IRN</dt><dd>${esc(i.irn || 'Not recorded')}</dd><dt>Balance</dt><dd>${esc(money(m.balance))}</dd>
<dt>Status</dt><dd>${esc(i.status)}</dd><dt>Raised</dt><dd>${esc(longDate(i.raised_on))}</dd><dt>Approved</dt><dd>${esc(i.approved_on ? `${longDate(i.approved_on)}${i.approved_by_name ? ` by ${i.approved_by_name}` : ''}` : 'Not yet')}</dd><dt>Due</dt><dd>${esc(longDate(i.due_on))}</dd><dt>Owner</dt><dd>${esc(i.owner_name)}</dd></dl>
<h2>Lines on this invoice</h2><table><tr><th>Person</th><th class="r">Days</th><th class="r">Rate</th><th class="r">Amount</th></tr>${rows(lines.map((l) => [l.resource, l.billable_days, rupees0(l.rate), rupees0(l.amount)]), 1)}</table>
<h2>Payments</h2>${payments.length ? `<table><tr><th>Date</th><th>Method</th><th>Reference</th><th>Recorded by</th><th class="r">Amount</th></tr>${rows(payments.map((p) => [`${longDate(p.paid_on)}${p.voided_at ? ' (reversed)' : ''}`, METHODS[p.method] || p.method, p.reference || '', p.recorded_by_name || '', money(p.amount)]), 4)}</table>` : '<p class="muted">None recorded.</p>'}
<h2>History</h2><table>${rows(timeline.map((t) => [stamp(t.at), t.text]))}</table>
<h2>Promises to pay</h2>${promises.length ? `<table><tr><th>Promised by</th><th>Date</th><th>Outcome</th></tr>${rows(promises.map((p) => [p.promised_by, longDate(p.promised_on), { kept: 'Kept', paid_late: 'Paid after the promised date', broken: 'Missed', pending: 'Waiting' }[p.state]]))}</table>` : '<p class="muted">None recorded.</p>'}
<h2>Messages sent about this invoice</h2>${messages.length ? `<table><tr><th>When</th><th>To</th><th>Subject</th><th>Delivery</th></tr>${rows(messages.map((x) => [stamp(x.at), x.name, x.subject, x.status]))}</table>` : '<p class="muted">None.</p>'}`;
  return shell(`Audit pack ${i.invoice_no}`, body);
}
