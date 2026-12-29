import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, downloadCsv, fmtDate, fmtTime, inr, inr2, inrShort, monthLabel, openAudit, openDocument, useApi } from '../api.js';
import { Drawer, Empty, ErrorNote, InvoiceBadge, PageHead, Segmented, Spinner, TaskBadge, useAuth, useConfirm, useToast } from '../ui.jsx';
import MessageDrawer from './Message.jsx';

const useDebounced = (value, ms = 250) => {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
};

const PROMISE = { kept: ['Kept', 'ok'], paid_late: ['Paid late', 'warn'], broken: ['Missed', 'bad'], pending: ['Waiting', 'steel'] };

function PromiseForm({ invoiceId, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ promised_on: '', promised_by: '', note: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await api(`/invoices/${invoiceId}/promises`, { method: 'POST', body: f }); setF({ promised_on: '', promised_by: '', note: '' }); toast('Promise logged.'); onSaved(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <div className="promise-form">
      <label className="field"><span>Promised payment date</span><input type="date" value={f.promised_on} onChange={(e) => setF({ ...f, promised_on: e.target.value })} /></label>
      <label className="field"><span>Who at the client said it</span><input value={f.promised_by} maxLength={80} onChange={(e) => setF({ ...f, promised_by: e.target.value })} /></label>
      <label className="field" style={{ gridColumn: '1 / -1' }}><span>What they said (optional)</span><input value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      <div><button className="btn sm" disabled={busy || !f.promised_on || !f.promised_by.trim()} onClick={save}>Log the promise</button></div>
    </div>
  );
}

const METHODS = { bank_transfer: 'Bank transfer', upi: 'UPI', cheque: 'Cheque', card: 'Card', cash: 'Cash', other: 'Other' };

function PaymentForm({ invoiceId, balance, today, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ amount: String(balance), tds_amount: '', paid_on: today, method: 'bank_transfer', reference: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api(`/invoices/${invoiceId}/payments`, { method: 'POST', body: f });
      toast(r.settled ? 'Payment recorded. The invoice is now fully paid.' : `Payment recorded. ${inr2(r.balance)} is still due.`);
      onSaved();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="promise-form" onSubmit={save}>
      <label className="field"><span>Amount received in the bank (₹)</span><input type="number" min="0" step="0.01" max={balance} value={f.amount} onChange={set('amount')} required /></label>
      <label className="field"><span>TDS the client deducted (₹)</span><input type="number" min="0" step="0.01" value={f.tds_amount} onChange={set('tds_amount')} /><small className="muted">Counted towards the invoice. The balance is reduced by cash plus TDS.</small></label>
      <label className="field"><span>Date it arrived</span><input type="date" max={today} value={f.paid_on} onChange={set('paid_on')} required /></label>
      <label className="field"><span>How it was paid</span><select value={f.method} onChange={set('method')}>{Object.entries(METHODS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <label className="field"><span>Bank, UPI or cheque reference</span><input value={f.reference} maxLength={80} onChange={set('reference')} required={f.method !== 'cash'} autoComplete="off" /></label>
      <label className="field" style={{ gridColumn: '1 / -1' }}><span>Note (optional)</span><input value={f.note} maxLength={200} onChange={set('note')} /></label>
      {error && <div className="note bad" role="alert" style={{ gridColumn: '1 / -1' }}>{error}</div>}
      <div><button className="btn sm" disabled={busy}>{busy ? 'Saving…' : 'Record payment'}</button></div>
    </form>
  );
}

function IrnBox({ invoice, canEdit, onSaved }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ irn: invoice.irn || '', irn_date: invoice.irn_date || '' });
  const [err, setErr] = useState(null);
  const save = async (e) => { e.preventDefault(); setErr(null); try { await api(`/invoices/${invoice.id}/irn`, { method: 'PATCH', body: f }); toast('IRN saved.'); setOpen(false); onSaved(); } catch (x) { setErr(x.message); } };
  return (
    <div className="note" style={{ margin: '0 0 18px' }}>
      <strong>E-invoice IRN:</strong> {invoice.irn ? <code style={{ wordBreak: 'break-all' }}>{invoice.irn}</code> : 'not recorded'}{invoice.irn_date && ` (${fmtDate(invoice.irn_date)})`}
      <div className="muted small">Ledgerline does not generate IRNs. If your business is covered by e-invoicing, generate it on the government portal or through your provider and paste it here so it prints on the invoice.</div>
      {canEdit && !open && <button className="link" onClick={() => setOpen(true)}>{invoice.irn ? 'Change' : 'Record IRN'}</button>}
      {open && <form onSubmit={save} style={{ marginTop: 8 }}><label className="field"><span>IRN (64 characters)</span><input value={f.irn} onChange={(e) => setF({ ...f, irn: e.target.value })} maxLength={64} autoComplete="off" /></label><label className="field"><span>Date generated</span><input type="date" value={f.irn_date} onChange={(e) => setF({ ...f, irn_date: e.target.value })} /></label>{err && <div className="note bad" role="alert">{err}</div>}<div className="row"><button className="btn sm">Save</button><button type="button" className="btn ghost sm" onClick={() => setOpen(false)}>Cancel</button></div></form>}
    </div>
  );
}

function SendPanel({ data, onDone }) {
  const { invoice: i, deliveries = [] } = data;
  const toast = useToast();
  const [manual, setManual] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const resend = i.status === 'sent';
  const send = async (body) => {
    setBusy(true);
    try {
      const r = await api(`/invoices/${i.id}/send`, { method: 'POST', body });
      toast(r.simulated ? 'Email is not set up on this server, so nothing was sent. The invoice is marked sent because this is demo mode.' : body.mode === 'email' ? 'Invoice emailed to the client.' : 'Recorded as sent.', r.simulated ? 'warn' : 'ok');
      setManual(false); setNote(''); onDone();
    } catch (e) { toast(e.message, 'bad'); }
    setBusy(false);
  };
  const email = i.client_email;
  return (
    <section style={{ margin: '0 0 26px' }} aria-label="Send to the client">
      <h2 className="h2">{resend ? 'Sent to the client' : 'Send to the client'}</h2>
      {!resend && <p className="muted" style={{ margin: '6px 0 10px' }}>This invoice is approved. Send it from here, so the follow up for payment starts only once it has really gone out.</p>}
      {deliveries.length > 0 && (
        <ul style={{ margin: '6px 0 12px', paddingLeft: 18 }}>
          {deliveries.map((d) => (
            <li key={d.id} className={d.status === 'failed' ? 'bad-text' : ''}>
              {d.channel === 'email'
                ? <>{d.status === 'failed' ? 'Email to' : 'Emailed to'} <strong>{d.to_email}</strong>{d.status === 'simulated' && ' (demo: nothing left the server)'}{d.status === 'failed' && ` failed: ${d.error}`}</>
                : <>Recorded as sent by the team: {d.note}</>}
              <span className="muted small"> · {fmtTime(d.created_at)}{d.by_name ? ` · ${d.by_name}` : ''}</span>
            </li>))}
        </ul>)}
      <div className="row">
        <button className="btn sm" disabled={busy || !email} onClick={() => send({ mode: 'email' })}>{busy ? 'Working…' : resend ? 'Email it again' : 'Email invoice to client'}</button>
        <a className="btn ghost sm" href={`/api/invoices/${i.id}/pdf`} download>Download PDF</a>
        {!resend && !manual && <button className="btn ghost sm" onClick={() => setManual(true)}>I sent it another way</button>}
      </div>
      <p className="muted small" style={{ margin: '8px 0 0' }}>{email ? <>Goes to <strong>{email}</strong>, the billing contact in your customer system, with the PDF attached.</> : 'There is no billing email for this client. That field is kept in the customer system, so add it there. Or record that you sent the invoice another way.'}</p>
      {manual && (
        <div className="note" style={{ marginTop: 12 }}>
          <label className="field" style={{ marginBottom: 8 }}><span>How did you send it?</span><input value={note} maxLength={300} placeholder="For example: uploaded to the client portal" onChange={(e) => setNote(e.target.value)} /></label>
          <div className="muted small" style={{ marginBottom: 8 }}>This is recorded as your statement. It is not proof that the client received it.</div>
          <div className="row"><button className="btn sm" disabled={busy || note.trim().length < 3} onClick={() => send({ mode: 'manual', note })}>Record as sent</button><button className="btn ghost sm" onClick={() => setManual(false)}>Cancel</button></div>
        </div>)}
    </section>
  );
}

function InvoiceDrawer({ id, onClose }) {
  const { data, error, loading, reload } = useApi(`/invoices/${id}`);
  const user = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const [voiding, setVoiding] = useState(null);
  const [reason, setReason] = useState('');
  const doVoid = async () => {
    try { await api(`/payments/${voiding}/void`, { method: 'POST', body: { reason } }); toast('Payment reversed. The invoice is open again.'); setVoiding(null); setReason(''); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  return (
    <Drawer title={data ? data.invoice.invoice_no : 'Invoice'} onClose={onClose} wide>
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} />}
      {data && (() => {
        const { invoice: i, lines, timeline, promises, payments, money: m, late } = data;
        const canLog = i.status !== 'paid' && (user.role !== 'employee' || i.owner_id === user.id);
        return (
          <>
            <div className="row" style={{ marginBottom: 18 }}>
              <button className="btn ghost sm" onClick={() => openDocument(i.id)}>{i.status === 'raised' ? 'Preview invoice' : 'Open invoice (print or PDF)'}</button>
              <button className="btn ghost sm" onClick={() => openAudit(i.id)}>Open the audit pack</button>
            </div>
            <dl className="facts">
              <div><dt>Client</dt><dd>{i.client_name}</dd></div><div><dt>Project</dt><dd>{i.project_name}</dd></div>
              <div><dt>Invoice value</dt><dd>{inr2(m.taxable)}</dd></div><div><dt>Status</dt><dd><InvoiceBadge status={i.status} late={late} /></dd></div>
              <div><dt>GST at {m.rate}% ({m.intra ? 'CGST and SGST' : 'IGST'})</dt><dd>{inr2(m.tax)}</dd></div><div><dt>Total to collect</dt><dd>{inr2(m.total)}</dd></div>
              <div><dt>Received{m.tds > 0 ? ' (plus TDS)' : ''}</dt><dd>{inr2(m.received)}{m.tds > 0 && <span className="muted"> + {inr2(m.tds)} TDS</span>}</dd></div><div><dt>Balance</dt><dd><strong>{inr2(m.balance)}</strong></dd></div>
              <div><dt>Work period</dt><dd>{monthLabel(i.period)}</dd></div><div><dt>Due</dt><dd>{fmtDate(i.due_on)}</dd></div>
              <div><dt>Owner</dt><dd>{i.owner_name}</dd></div><div><dt>{i.approved_by_name ? 'Approved by' : 'Client usually pays in'}</dt><dd>{i.approved_by_name || `${i.avg_days_to_pay} days`}</dd></div>
            </dl>
            {(i.status === 'approved' || i.status === 'sent') && (user.role !== 'employee' || i.owner_id === user.id) && <SendPanel data={data} onDone={reload} />}
            {i.status !== 'raised' && <IrnBox invoice={i} canEdit={user.role === 'admin'} onSaved={reload} />}
            <h2 className="h2">What is on this invoice</h2>
            <table style={{ margin: '8px 0 28px' }}>
              <thead><tr><th>Person</th><th className="num">Days</th><th className="num">Rate</th><th className="num">Amount</th></tr></thead>
              <tbody>{lines.map((l) => <tr key={l.id}><td>{l.resource}</td><td className="num">{l.billable_days}</td><td className="num">{inr(l.rate)}</td><td className="num">{inr(l.amount)}</td></tr>)}</tbody>
            </table>
            <h2 className="h2">Payments</h2>
            {!payments.length && <p className="muted" style={{ margin: '6px 0 14px' }}>{i.status === 'sent' ? 'No payment recorded yet.' : 'Payments can be recorded once the invoice has been sent to the client.'}</p>}
            {payments.length > 0 && (
              <div className="scroll"><table style={{ margin: '8px 0 14px' }}>
                <thead><tr><th>Date</th><th>Method</th><th>Reference</th><th className="num">Amount</th><th /></tr></thead>
                <tbody>{payments.map((p) => (
                  <tr key={p.id} className={p.voided_at ? 'inactive' : ''}>
                    <td>{fmtDate(p.paid_on)}</td><td>{METHODS[p.method] || p.method}</td>
                    <td>{p.reference || <span className="muted">None</span>}<div className="muted small">{p.recorded_by_name ? `Recorded by ${p.recorded_by_name}` : ''}</div></td>
                    <td className="num">{p.voided_at ? <s>{inr2(p.amount)}</s> : inr2(p.amount)}{p.tds_amount > 0 && <div className="muted small">+ {inr2(p.tds_amount)} TDS</div>}{p.voided_at && <div className="bad-text small">Reversed: {p.void_reason}</div>}</td>
                    <td className="num">{!p.voided_at && data.can_void_payment && <button className="btn ghost sm" onClick={() => { setVoiding(p.id); setReason(''); }}>Reverse</button>}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
            {voiding && (
              <div className="note warn"><label className="field" style={{ marginBottom: 8 }}><span>Why is this payment being reversed?</span><input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} data-autofocus /></label>
                <div className="row"><button className="btn warn sm" disabled={reason.trim().length < 5} onClick={doVoid}>Reverse the payment</button><button className="btn ghost sm" onClick={() => setVoiding(null)}>Cancel</button></div></div>
            )}
            {data.can_record_payment && m.balance > 0 && <PaymentForm invoiceId={i.id} balance={m.balance} today={data.today} onSaved={reload} />}
            <h2 className="h2" style={{ marginTop: 28 }}>Promises to pay</h2>
            {!promises.length && <p className="muted" style={{ margin: '6px 0 14px' }}>No promises logged yet.</p>}
            {promises.length > 0 && (
              <ul className="plain" style={{ margin: '8px 0 14px' }}>{promises.map((p) => (
                <li key={p.id} className="row" style={{ justifyContent: 'space-between', padding: '8px 0', borderTop: '1px solid var(--line-soft)' }}>
                  <span>{p.promised_by} said {fmtDate(p.promised_on)}{p.note && <span className="muted small"><br />{p.note}</span>}</span><span className={`badge ${PROMISE[p.state][1]}`}>{PROMISE[p.state][0]}</span>
                </li>))}</ul>
            )}
            {canLog && <PromiseForm invoiceId={i.id} onSaved={reload} />}
            <h2 className="h2" style={{ marginTop: 28 }}>History</h2>
            <ul className="timeline">{timeline.map((t, k) => <li key={k} className={t.kind}><time>{String(t.at).length > 10 ? fmtTime(t.at) : fmtDate(t.at)}</time>{t.text}</li>)}</ul>
          </>
        );
      })()}
    </Drawer>
  );
}

export function Invoices() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') || 'all';
  const [text, setText] = useState('');
  const q = useDebounced(text);
  const [openId, setOpenId] = useState(null);
  const PAGE = 50;
  const query = `status=${status}&q=${encodeURIComponent(q)}`;
  const first = useApi(`/invoices?${query}&limit=${PAGE}&offset=0`);
  const [more, setMore] = useState([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const toast = useToast();
  useEffect(() => { setMore([]); }, [query]);
  const { error, loading } = first;
  const reload = () => { setMore([]); first.reload(); };
  const data = first.data ? [...first.data.rows, ...more] : null;
  const count = first.data?.total ?? 0;
  const showMore = async () => {
    setLoadingMore(true);
    try { const r = await api(`/invoices?${query}&limit=${PAGE}&offset=${data.length}`); setMore((m) => [...m, ...r.rows]); } catch (e) { toast(e.message, 'bad'); }
    setLoadingMore(false);
  };
  const total = (data || []).reduce((s, i) => s + i.total, 0);
  const owed = (data || []).reduce((s, i) => s + (i.status === 'sent' ? i.balance : 0), 0);
  const exportCsv = async () => {
    try {
      let rows = [];
      for (let o = 0; o < 5000; o += 200) { const r = await api(`/invoices?${query}&limit=200&offset=${o}`); rows = rows.concat(r.rows); if (rows.length >= r.total) break; }
      downloadCsv('invoices.csv', [['Invoice', 'invoice_no'], ['Client', 'client_name'], ['Project', 'project_name'], ['Work period', 'period'], ['Value before GST', 'amount'], ['GST', 'gst'], ['Total', 'total'], ['Received', 'received'], ['Balance', 'balance'], ['Status', 'status'], ['Raised on', 'raised_on'], ['Due on', 'due_on'], ['Days late', 'days_late'], ['Owner', 'owner_name']], rows);
    } catch (e) { toast(e.message, 'bad'); }
  };
  return (
    <>
      <PageHead title="Invoices" actions={data?.length > 0 && <button className="btn ghost" onClick={exportCsv}>Export to CSV</button>}>Every invoice with its status. Select a row to see what is on it, record a payment, log a promise to pay, or open the invoice and audit pack. Amounts include GST.</PageHead>
      <div className="row" style={{ marginBottom: 18 }}>
        <Segmented label="Status" value={status} onChange={(v) => setParams(v === 'all' ? {} : { status: v })} options={[['all', 'All'], ['raised', 'Waiting for approval'], ['approved', 'Approved'], ['sent', 'Sent'], ['late', 'Past due'], ['promise_missed', 'Promise missed'], ['paid', 'Paid']]} />
        <input style={{ maxWidth: 260 }} placeholder="Search invoice, client or project" aria-label="Search invoices" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && !data.length && <Empty>No invoices match these filters.</Empty>}
      {data && data.length > 0 && (
        <div className="scroll"><table>
          <thead><tr><th>Invoice</th><th>Client</th><th>Project</th><th>Work period</th><th className="num">Total with GST</th><th className="num">Balance</th><th>Status</th><th>Due</th></tr></thead>
          <tbody>{data.map((i) => (
            <tr key={i.id} className="click" tabIndex={0} onClick={() => setOpenId(i.id)} onKeyDown={(e) => e.key === 'Enter' && setOpenId(i.id)}>
              <td>{i.invoice_no}</td><td>{i.client_name}</td><td>{i.project_name}</td><td>{monthLabel(i.period)}</td><td className="num">{inr(i.total)}</td><td className="num">{i.status === 'paid' ? '–' : inr(i.balance)}</td>
              <td><InvoiceBadge status={i.status} late={i.days_late > 0} />{i.days_late > 0 && <div className="muted small">{i.days_late} days late</div>}</td><td>{fmtDate(i.due_on)}</td>
            </tr>))}</tbody>
          <tfoot><tr><td colSpan="4" className="muted">Showing {data.length} of {count} invoices</td><td className="num"><strong>{inr(total)}</strong></td><td className="num"><strong>{inr(owed)}</strong></td><td colSpan="2" /></tr></tfoot>
        </table></div>
      )}
      {data && data.length < count && <p style={{ marginTop: 14 }}><button className="btn ghost" disabled={loadingMore} onClick={showMore}>{loadingMore ? 'Loading…' : `Show ${Math.min(PAGE, count - data.length)} more`}</button></p>}
      {openId && <InvoiceDrawer id={openId} onClose={() => { setOpenId(null); reload(); }} />}
    </>
  );
}

export function Billing() {
  const [period, setPeriod] = useState('');
  const [unbilled, setUnbilled] = useState(false);
  const [text, setText] = useState('');
  const q = useDebounced(text);
  const { data, error, loading, reload } = useApi(`/billing?period=${period}&state=${unbilled ? 'unbilled' : ''}&q=${encodeURIComponent(q)}`);
  const exportCsv = () => downloadCsv('billing-lines.csv', [['Person', 'resource'], ['Project', 'project'], ['Client', 'client'], ['Month', 'period'], ['Days', 'billable_days'], ['Rate per day', 'rate'], ['Amount', 'amount'], ['Invoice', (r) => r.invoice_no || 'Not invoiced']], data.rows);
  return (
    <>
      <PageHead title="Billing" actions={data?.rows.length > 0 && <button className="btn ghost" onClick={exportCsv}>Export to CSV</button>}>Billable days per person per month, and the invoice each line ended up on.</PageHead>
      <div className="row" style={{ marginBottom: 18 }}>
        <select style={{ maxWidth: 200 }} value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Work period">
          <option value="">All months</option>{(data?.periods || []).map((p) => <option key={p} value={p}>{monthLabel(p)}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={unbilled} onChange={(e) => setUnbilled(e.target.checked)} />Only work with no invoice</label>
        <input style={{ maxWidth: 260 }} placeholder="Search person, project or client" aria-label="Search billing" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && !data.rows.length && <Empty>No billing lines match these filters.</Empty>}
      {data && data.rows.length > 0 && (
        <div className="scroll"><table>
          <thead><tr><th>Person</th><th>Project</th><th>Month</th><th className="num">Days</th><th className="num">Rate per day</th><th className="num">Amount</th><th>Invoice</th></tr></thead>
          <tbody>{data.rows.map((r) => (
            <tr key={r.id}>
              <td>{r.resource}</td><td>{r.project}<div className="muted small">{r.client}</div></td><td>{monthLabel(r.period)}</td><td className="num">{r.billable_days}</td>
              <td className="num">{inr(r.rate)}{r.off_rate && <div className="bad-text small">Contract rate is {inr(r.expected_rate)}</div>}</td><td className="num">{inr(r.amount)}</td>
              <td>{r.invoice_no || <span className="bad-text">Not invoiced</span>}</td>
            </tr>))}</tbody>
        </table></div>
      )}
    </>
  );
}

export function Resources() {
  const { data, error, loading, reload } = useApi('/resources');
  if (loading) return <Spinner />;
  if (error) return <ErrorNote error={error} retry={reload} />;
  const { resources, forecast, totals: t } = data;
  const diff = t.last_month ? Math.round(((t.expected - t.last_month) / t.last_month) * 100) : null;
  const spare = resources.filter((r) => r.spare >= 40).length;
  return (
    <>
      <PageHead title="Resources">Who is allocated where, how full each person is, what idle time costs, and what this month should bill.</PageHead>
      <div className="kpis three" style={{ marginBottom: 36 }}>
        <div className="kpi"><div className="v">{inrShort(t.expected)}</div><div className="t">Expected to bill this month</div><div className="d">{diff === null ? '' : diff === 0 ? `In line with last month, which billed ${inrShort(t.last_month)}. ` : `${Math.abs(diff)}% ${diff > 0 ? 'above' : 'below'} last month, which billed ${inrShort(t.last_month)}. `}Allocation percent times {t.working_days} working days times the project day rate.</div></div>
        <div className="kpi"><div className="v">{inrShort(t.idle_cost)}</div><div className="t">Value of idle capacity</div><div className="d">Unallocated time per person, valued at the day rate of their own projects.</div></div>
        <div className="kpi"><div className="v">{spare} people</div><div className="t">With 40 percent or more spare</div><div className="d">The quickest place to put new work, or to question the cost.</div></div>
      </div>
      <div className="scroll"><table>
        <thead><tr><th>Person</th><th>Allocated to</th><th>Capacity used</th><th className="num">Idle cost a month</th><th className="num">Work not invoiced</th></tr></thead>
        <tbody>{resources.map((r) => {
          const cls = r.allocated > 100 ? 'over' : r.spare >= 40 ? 'bench' : '';
          return (
            <tr key={r.id}>
              <td>{r.name}<div className="muted small">{r.title}</div></td><td>{r.projects || 'Nothing yet'}</td>
              <td><div className="row" style={{ gap: 10 }}><div className={`alloc ${cls}`}><i style={{ width: `${Math.min(r.allocated, 100)}%` }} /></div><span>{r.allocated}%</span>{r.allocated > 100 && <span className="badge bad">Over allocated</span>}</div></td>
              <td className="num">{r.idle_cost > 0 ? inr(r.idle_cost) : 'None'}</td>
              <td className="num">{r.unbilled > 0 ? <span className="bad-text">{inr(r.unbilled)}</span> : 'None'}{r.unbilled > 0 && <div className="muted small">{r.unbilled_days} days</div>}</td>
            </tr>);
        })}</tbody>
      </table></div>
      <div className="section">
        <h2 className="h2">This month's billing by project</h2>
        <p className="sub">What current allocations should bill, set against {monthLabel(t.last_period)}.</p>
        <div className="scroll"><table>
          <thead><tr><th>Project</th><th>Client</th><th className="num">Expected this month</th><th className="num">Billed last month</th><th className="num">Difference</th></tr></thead>
          <tbody>{forecast.map((f) => {
            const d = f.expected - f.last_month;
            return <tr key={f.id}><td>{f.project}</td><td>{f.client}</td><td className="num">{inr(f.expected)}</td><td className="num">{inr(f.last_month)}</td><td className="num">{d === 0 ? 'Same' : <span className={d < 0 ? 'bad-text' : 'ok-text'}>{d < 0 ? '-' : '+'}{inr(Math.abs(d))}</span>}</td></tr>;
          })}</tbody>
        </table></div>
      </div>
    </>
  );
}

export function Team() {
  const { data, error, loading, reload } = useApi('/team');
  const [msg, setMsg] = useState(null);
  return (
    <>
      <PageHead title="Team">Who is carrying how much open work, where money gets stuck, and which tasks are late.</PageHead>
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && (
        <>
          <div className="scroll"><table>
            <thead><tr><th>Person</th><th className="num">Open tasks</th><th className="num">Late</th><th className="num">Blocked</th><th className="num">Money waiting</th><th className="num">Finished in 30 days</th></tr></thead>
            <tbody>{data.people.map((p) => (
              <tr key={p.id}><td>{p.name}</td><td className="num">{p.open_tasks}</td><td className="num">{p.overdue > 0 ? <span className="bad-text">{p.overdue}</span> : 0}</td><td className="num">{p.blocked}</td><td className="num">{inr(p.amount)}</td><td className="num">{p.done_30d}</td></tr>))}</tbody>
          </table></div>
          <div className="section cols even">
            <div>
              <h2 className="h2">What blockers cost</h2>
              <p className="sub">Money held up by each reason people gave for being stuck.</p>
              {!data.bottlenecks.by_blocker.length ? <Empty>No task is blocked.</Empty> : (
                <table><thead><tr><th>Reason</th><th className="num">Tasks</th><th className="num">Money held</th><th className="num">Average days late</th></tr></thead>
                  <tbody>{data.bottlenecks.by_blocker.map((b) => <tr key={b.reason}><td>{b.reason}</td><td className="num">{b.count}</td><td className="num">{inr(b.amount)}</td><td className="num">{b.avg_days_late}</td></tr>)}</tbody></table>
              )}
            </div>
            <div>
              <h2 className="h2">Where money slows down</h2>
              <p className="sub">Open work grouped by the step it is stuck at.</p>
              <table><thead><tr><th>Step</th><th className="num">Open</th><th className="num">Late</th><th className="num">Money waiting</th><th className="num">Average days late</th></tr></thead>
                <tbody>{data.bottlenecks.by_stage.map((b) => <tr key={b.stage}><td>{b.stage}</td><td className="num">{b.count}</td><td className="num">{b.late}</td><td className="num">{inr(b.amount)}</td><td className="num">{b.avg_days_late}</td></tr>)}</tbody></table>
            </div>
          </div>
          <div className="section">
            <h2 className="h2">Late and blocked tasks</h2>
            <p className="sub">Write a message from here, or use Send reminders for several at once.</p>
            <div className="scroll"><table>
              <thead><tr><th>Task</th><th>Owner</th><th className="num">Waiting</th><th className="num">Late by</th><th>Status</th><th /></tr></thead>
              <tbody>{data.tasks.filter((t) => t.days_overdue > 0 || t.status === 'blocked').map((t) => (
                <tr key={t.id}><td>{t.title}<div className="muted small">{t.client_name}{t.status === 'blocked' ? `, blocked: ${t.blocker_reason}` : ''}</div></td><td>{t.owner_name}</td>
                  <td className="num">{inr(t.amount_at_stake)}</td><td className="num">{t.days_overdue > 0 ? `${t.days_overdue} days` : 'On time'}</td><td><TaskBadge status={t.status} /></td>
                  <td className="num"><button className="btn ghost sm" onClick={() => setMsg(t)}>Message</button></td></tr>))}</tbody>
            </table></div>
          </div>
        </>
      )}
      {msg && <MessageDrawer task={msg} onClose={() => setMsg(null)} onSent={reload} />}
    </>
  );
}
