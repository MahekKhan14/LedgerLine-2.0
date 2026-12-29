import React, { useState } from 'react';
import { api, inr, useApi } from '../api.js';
import { Drawer, ErrorNote, PageHead, Spinner, useToast } from '../ui.jsx';

const TONE = { A: 'ok', B: 'ok', C: 'warn', D: 'bad' };

function ClientEditor({ client, states, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ gstin: client.gstin || '', state_code: client.state_code || '', address: client.address || '', contact_email: client.contact_email || '', payment_terms_days: client.terms });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await api(`/clients/${client.id}`, { method: 'PATCH', body: { ...f, gstin: f.gstin.toUpperCase(), payment_terms_days: Number(f.payment_terms_days) } }); toast('Client details saved.'); onSaved(); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <Drawer title={client.name} onClose={onClose}>
      <form onSubmit={save}>
        <p className="muted small">These details appear on the invoice and decide whether GST is split into CGST and SGST (same state as you) or charged as IGST.</p>
        <label className="field"><span>GSTIN</span><input value={f.gstin} onChange={set('gstin')} maxLength={15} placeholder="27ABCDE1234F1Z5" autoComplete="off" /></label>
        <label className="field"><span>State (place of supply)</span><select value={f.state_code} onChange={set('state_code')}><option value="">Not set</option>{Object.entries(states).map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}</select></label>
        <label className="field"><span>Billing address</span><textarea value={f.address} onChange={set('address')} maxLength={300} style={{ minHeight: 84 }} /></label>
        <label className="field"><span>Accounts contact email</span><input type="email" value={f.contact_email} onChange={set('contact_email')} maxLength={120} /></label>
        <label className="field"><span>Payment terms (days)</span><input type="number" min="0" max="180" value={f.payment_terms_days} onChange={set('payment_terms_days')} /></label>
        {error && <div className="note bad" role="alert">{error}</div>}
        <div className="row"><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Drawer>
  );
}

export default function Clients() {
  const { data, error, loading, reload } = useApi('/clients');
  const settings = useApi('/settings');
  const [editing, setEditing] = useState(null);
  return (
    <>
      <PageHead title="Clients">How each client really pays, compared with what their contract says, and how to approach them.</PageHead>
      {loading && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {editing && settings.data && <ClientEditor client={editing} states={settings.data.states} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {data && (
        <>
          <div className="scroll"><table>
            <thead><tr><th>Client</th><th className="num">Terms</th><th className="num">Actually pays in</th><th className="num">Past due</th><th>Promises to pay</th><th>Reliability</th><th>GST details</th></tr></thead>
            <tbody>{data.map((c) => (
              <tr key={c.id}>
                <td><strong>{c.name}</strong><div className="muted small" style={{ maxWidth: 380 }}>{c.advice}</div></td>
                <td className="num">{c.terms} days</td>
                <td className="num">{c.avg_days} days{c.avg_days > c.terms && <div className="bad-text small">{c.avg_days - c.terms} days over terms</div>}</td>
                <td className="num">{c.past_due_amount > 0 ? <span className="bad-text">{inr(c.past_due_amount)}</span> : 'None'}{c.past_due_count > 0 && <div className="muted small">{c.past_due_count} invoices</div>}</td>
                <td className="small">{c.promises.missed > 0 && <div className="bad-text">{c.promises.missed} missed</div>}{c.promises.pending > 0 && <div>{c.promises.pending} waiting</div>}{c.promises.kept > 0 && <div className="ok-text">{c.promises.kept} kept</div>}{!c.promises.missed && !c.promises.pending && !c.promises.kept && <span className="muted">None logged</span>}</td>
                <td><span className={`badge ${TONE[c.grade]}`}>Grade {c.grade}, {c.score}</span></td>
                <td className="small">{c.gstin ? <code>{c.gstin}</code> : <span className="bad-text">No GSTIN</span>}<div><button className="link" onClick={() => setEditing(c)}>Edit</button></div></td>
              </tr>))}</tbody>
          </table></div>
          <div className="section prose">
            <h2>How the grade is worked out</h2>
            <p>Every client starts at 100. It loses 2 points for each day the client pays beyond its terms (up to 40), 12 points for each missed promise to pay (up to 36), and 6 points for each invoice that is past due (up to 24). A is 85 or more, B is 70 or more, C is 50 or more, and D is below that.</p>
            <p>Log promises from an invoice's detail panel on the Invoices page. A promise counts as kept when the invoice is paid on or before the promised date.</p>
          </div>
        </>
      )}
    </>
  );
}
