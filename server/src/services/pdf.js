import PDFDocument from 'pdfkit';
import { monthName, todayStr } from '../db.js';
import { rupeesInWords } from './money.js';
import { STATES, longDate } from './documents.js';

// The built in PDF fonts have no rupee sign, so amounts are written as "Rs.".
const rs = (n) => `Rs. ${(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const INK = '#14212b'; const MUTED = '#58696f'; const TEAL = '#0f4c5c'; const RULE = '#c8d4d2';

/** A tax invoice as an A4 PDF. `d` is the result of invoiceDetail(), `s` the settings. Resolves to a Buffer. */
export function invoicePdf(d, s) {
  const { invoice: i, lines, money: m } = d;
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Invoice ${i.invoice_no}`, Author: s.company_name || 'Ledgerline', Subject: `${i.project_name}, ${monthName(i.period)}` } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      const L = 48; const W = doc.page.width - 96;
      const supplierState = STATES[s.company_state_code] || s.company_state_code || '';
      const place = i.client_state ? `${STATES[i.client_state] || i.client_state} (${i.client_state})` : 'Same state as supplier';
      const rule = () => { doc.moveTo(L, doc.y).lineTo(L + W, doc.y).lineWidth(0.5).strokeColor(RULE).stroke(); doc.moveDown(0.4); };
      const h2 = (t) => { doc.moveDown(0.8).font('Helvetica-Bold').fontSize(10).fillColor(TEAL).text(t.toUpperCase(), L, doc.y, { characterSpacing: 0.6 }); doc.moveDown(0.2); rule(); doc.fillColor(INK).font('Helvetica').fontSize(10); };
      const room = (need) => { if (doc.y + need > doc.page.height - 70) doc.addPage(); };

      doc.font('Helvetica-Bold').fontSize(22).fillColor(TEAL).text('TAX INVOICE', L, 48);
      doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(`${i.invoice_no}   |   ${longDate(i.raised_on)}`, L, doc.y + 2);
      doc.moveDown(1);

      const top = doc.y;
      doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED).text('FROM', L, top).text('BILL TO', L + W / 2 + 10, top);
      doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(s.company_name || 'Company name not set', L, top + 14, { width: W / 2 - 10 });
      const yFrom = doc.y;
      doc.font('Helvetica').fontSize(9.5).fillColor(INK).text([s.company_address, s.company_gstin ? `GSTIN: ${s.company_gstin}` : 'GSTIN: not set', supplierState ? `State: ${supplierState} (${s.company_state_code})` : '', s.company_email].filter(Boolean).join('\n'), L, yFrom + 2, { width: W / 2 - 10 });
      const endFrom = doc.y;
      doc.font('Helvetica-Bold').fontSize(11).text(i.client_name, L + W / 2 + 10, top + 14, { width: W / 2 - 10 });
      doc.font('Helvetica').fontSize(9.5).text([i.client_address, i.client_gstin ? `GSTIN: ${i.client_gstin}` : 'GSTIN: not on file'].filter(Boolean).join('\n'), L + W / 2 + 10, doc.y + 2, { width: W / 2 - 10 });
      doc.y = Math.max(endFrom, doc.y);

      h2('Details');
      const details = [['Invoice number', i.invoice_no], ['Invoice date', longDate(i.raised_on)], ['Due date', longDate(i.due_on)], ['Service period', monthName(i.period)], ['Project', i.project_name], ['Place of supply', place], ['SAC', s.sac_code], ['IRN', i.irn ? `${i.irn} (${longDate(i.irn_date)})` : 'Not recorded']];
      for (const [k, v] of details) { const y = doc.y; doc.font('Helvetica').fillColor(MUTED).fontSize(9.5).text(k, L, y, { width: 120 }); doc.fillColor(INK).text(String(v ?? ''), L + 130, y, { width: W - 130 }); }

      h2('Services');
      const col = { n: L, desc: L + 26, days: L + W - 215, rate: L + W - 150, amt: L + W - 75 };
      const head = () => { const y = doc.y; doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED).text('#', col.n, y).text('Description', col.desc, y).text('Days', col.days, y, { width: 55, align: 'right' }).text('Rate / day', col.rate, y, { width: 70, align: 'right' }).text('Amount', col.amt, y, { width: 75, align: 'right' }); doc.moveDown(0.5); rule(); };
      head();
      lines.forEach((l, n) => {
        room(24); if (doc.y < 60) head();
        const y = doc.y; doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(String(n + 1), col.n, y).text(`${l.resource} (${i.project_name})`, col.desc, y, { width: col.days - col.desc - 8 })
          .text(String(l.billable_days), col.days, y, { width: 55, align: 'right' }).text(rs(l.rate), col.rate, y, { width: 70, align: 'right' }).text(rs(l.amount), col.amt, y, { width: 75, align: 'right' });
        doc.y = Math.max(doc.y, y + 14);
      });
      rule();

      room(130);
      const tot = (label, value, bold = false) => { const y = doc.y; doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 10).fillColor(INK).text(label, L + W - 260, y, { width: 150 }).text(value, L + W - 110, y, { width: 110, align: 'right' }); doc.y = y + (bold ? 18 : 15); };
      tot('Taxable value', rs(m.taxable));
      if (m.intra) { tot(`CGST @ ${m.rate / 2}%`, rs(m.cgst)); tot(`SGST @ ${m.rate / 2}%`, rs(m.sgst)); } else tot(`IGST @ ${m.rate}%`, rs(m.igst));
      tot('Total', rs(m.total), true);
      doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(`Amount in words: ${rupeesInWords(m.total)}`, L, doc.y + 6, { width: W });

      if (s.bank_details) { room(80); h2('Payment details'); doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(s.bank_details, L, doc.y, { width: W }); }
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(`${s.invoice_footer || ''}  Generated ${longDate(todayStr())}.`, L, doc.page.height - 62, { width: W, align: 'center' });
      doc.end();
    } catch (e) { reject(e); }
  });
}
