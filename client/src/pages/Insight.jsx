import React, { useContext, useState } from 'react';
import { api, downloadCsv, fmtTime, inr, monthLabel, useApi } from '../api.js';
import { ConfigCtx, DeliveryBadge, Empty, ErrorNote, PageHead, Spinner, useAuth, useToast } from '../ui.jsx';

export function Leakage() {
  const { data, error, loading, reload } = useApi('/leakage');
  const user = useAuth();
  const toast = useToast();
  const lead = user.role !== 'employee';
  const [busy, setBusy] = useState(null);
  const generate = async (item, key) => {
    setBusy(`g${key}`);
    try {
      const r = await api('/invoices/generate', { method: 'POST', body: { project_id: item.project_id, period: item.period, resource: item.type === 'missed_line' ? item.resource : undefined } });
      toast(r.mode === 'added' ? `Added to ${r.invoice_no}, which is now ${inr(r.amount)} higher.` : `${r.invoice_no} created for ${inr(r.amount)}${r.mode === 'supplementary' ? ' as an extra invoice, because the original was already sent' : ''}. A task to get it approved was added.`);
      reload();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(null); }
  };
  const makeTask = async (item, key) => {
    setBusy(key);
    try {
      const r = await api('/leakage/task', { method: 'POST', body: { project_id: item.project_id, period: item.period, resource: item.type === 'missed_line' ? item.resource : undefined } });
      toast(`Task created for the project owner: ${r.title}`);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(null); }
  };
  if (loading) return <Spinner />;
  if (error) return <ErrorNote error={error} retry={reload} />;
  return (
    <>
      <PageHead title="Leakage check">Three checks that catch money lost to billing mistakes: work never invoiced, invoices raised twice, and rates that differ from the contract.</PageHead>
      <section>
        <div className="big">{inr(data.totals.unbilled)}</div>
        <p className="muted" style={{ marginBottom: 14 }}>of finished work in closed months has no invoice.</p>
        {!data.unbilled.length && <Empty>Everything worked in closed months has been invoiced.</Empty>}
        {data.unbilled.map((u, i) => (
          <div className="finding" key={i}>
            <div>
              <h3>{u.project}, {monthLabel(u.period)}</h3>
              <p>{u.type === 'missing_invoice' ? `No invoice was raised for ${u.client} this month. Work included: ${u.resources.join(', ')}.` : `${u.resource} was left off the invoice for ${u.client} this month (${u.resources[0]}).`}</p>
              {lead && (
                <div className="row" style={{ marginTop: 10 }}>
                  <button className="btn sm" disabled={busy === `g${i}`} onClick={() => generate(u, i)}>{u.type === 'missing_invoice' ? 'Generate the invoice' : 'Add to the invoice'}</button>
                  <button className="btn ghost sm" disabled={busy === i} onClick={() => makeTask(u, i)}>Create a task for the owner instead</button>
                </div>
              )}
            </div>
            <div className="amt">{inr(u.amount)}</div>
          </div>
        ))}
      </section>
      <section className="section">
        <h2 className="h2">Invoices that may have been raised twice</h2>
        <p className="sub">These share a client, project, month and amount. Confirm the client is not being billed twice.</p>
        {!data.duplicates.length && <Empty>No duplicate invoices found.</Empty>}
        {data.duplicates.map((d, i) => (
          <div className="finding" key={i}><div><h3>{d.project}, {monthLabel(d.period)}</h3><p>{d.client} has {d.copies} invoices for {inr(d.amount)}: {d.invoice_nos}.</p></div><div className="amt">{inr(d.at_risk)} at risk</div></div>
        ))}
      </section>
      <section className="section">
        <h2 className="h2">Lines billed at a different rate than the contract</h2>
        <p className="sub">Flagged when the billed rate differs from the project rate by more than 3 percent.</p>
        {!data.off_rate.length && <Empty>Every line matches its contract rate.</Empty>}
        {data.off_rate.map((o) => (
          <div className="finding" key={o.id}><div><h3>{o.resource}, {o.project}, {monthLabel(o.period)}</h3><p>Billed {o.billable_days} days at {inr(o.rate)} a day. The contract rate is {inr(o.expected)}.</p></div><div className="amt">{o.delta > 0 ? `${inr(o.delta)} over` : `${inr(-o.delta)} under`}</div></div>
        ))}
      </section>
    </>
  );
}

export function Alerts() {
  const user = useAuth();
  const config = useContext(ConfigCtx);
  const toast = useToast();
  const lead = user.role !== 'employee';
  const log = useApi('/notifications');
  const rules = useApi('/rules');
  const [due, setDue] = useState(null);
  const [busy, setBusy] = useState(false);
  const toggle = async (r) => { try { await api(`/rules/${r.id}`, { method: 'PATCH', body: { active: !r.active } }); rules.reload(); } catch (e) { toast(e.message, 'bad'); } };
  const run = async (send) => {
    setBusy(true);
    try {
      const out = await api('/escalation/run', { method: 'POST', body: { send } });
      setDue({ send, out });
      if (send) { toast(out.length ? `${out.length} messages processed.` : 'Nothing was due.'); log.reload(); rules.reload(); }
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const where = (c) => (c === 'teams' ? 'Teams' : 'Email');
  return (
    <>
      <PageHead title="Alerts" actions={log.data?.length > 0 && <button className="btn ghost" onClick={() => downloadCsv('message-log.csv', [['When (UTC)', 'created_at'], ['To', 'recipient_name'], ['Channel', 'channel'], ['Subject', 'subject'], ['Status', 'status'], ['Sent by', (n) => (n.trigger_type === 'escalation' ? 'Escalation ladder' : n.sender_name)], ['Written by', 'drafted_by']], log.data)}>Export the log to CSV</button>}>Every reminder that went out, and the ladder that decides when the next one is sent.</PageHead>
      <section>
        <h2 className="h2">Escalation ladder</h2>
        <p className="sub">A late task moves one step at a time. {config.autosend ? 'The ladder runs by itself every 10 minutes.' : 'Automatic sending is switched off, so messages go out only when you press the button below.'}</p>
        <ul className="plain rules">
          {(rules.data?.rules || []).map((r) => (
            <li key={r.id}>
              <div><span className="step">Step {r.step}: {r.name}</span><div className="muted small">{r.step === 1 ? `${r.after_hours} hours after the due date` : `${r.after_hours} hours after the previous message`}, by {where(r.channel)}, to the {r.recipient === 'owner' ? 'task owner' : 'manager'}, in a {r.tone} tone.</div></div>
              {lead ? <button className={`btn sm ${r.active ? '' : 'ghost'}`} aria-pressed={!!r.active} onClick={() => toggle(r)}>{r.active ? 'On' : 'Off'}</button> : <span className="badge steel">{r.active ? 'On' : 'Off'}</span>}
            </li>
          ))}
        </ul>
        {lead && (
          <div className="row" style={{ marginTop: 18 }}>
            <button className="btn ghost" disabled={busy} onClick={() => run(false)}>See what is due now</button>
            <button className="btn" disabled={busy} onClick={() => run(true)}>Send the due messages</button>
          </div>
        )}
        {due && (
          <div className="note" style={{ maxWidth: 760 }}>
            {!due.out.length ? 'No task has a step due right now.' : (
              <>
                <strong>{due.send ? 'Processed' : 'Due now'}: {due.out.length} tasks</strong>
                <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>{due.out.map((o) => <li key={o.task_id}>{o.title}, step {o.step} by {where(o.channel)} to the {o.recipient === 'owner' ? `owner (${o.owner})` : 'manager'}{o.status ? `, ${o.status === 'sent' ? 'delivered' : o.status === 'failed' ? 'failed' : 'logged only'}` : ''}</li>)}</ul>
              </>
            )}
          </div>
        )}
      </section>
      <section className="section">
        <h2 className="h2">Message log</h2>
        <p className="sub">{config.teams || config.email ? 'Delivered means the channel accepted the message.' : 'No channel is connected yet, so messages are logged but not delivered. Add the Teams webhook or SMTP details on the server to deliver them.'}</p>
        {log.loading && <Spinner />}
        {log.error && <ErrorNote error={log.error} retry={log.reload} />}
        {log.data && !log.data.length && <Empty>No messages yet. Open My queue, choose Not yet on a task, and write one.</Empty>}
        {log.data?.length > 0 && (
          <div className="scroll"><table>
            <thead><tr><th>When</th><th>To</th><th>Channel</th><th>Message</th><th>Status</th></tr></thead>
            <tbody>{log.data.map((n) => (
              <tr key={n.id}>
                <td>{fmtTime(n.created_at)}</td><td>{n.recipient_name}</td><td>{where(n.channel)}</td>
                <td><details><summary>{n.subject}</summary><p className="muted" style={{ whiteSpace: 'pre-line', marginTop: 8, maxWidth: 520 }}>{n.body}</p></details>
                  <div className="muted small">{n.trigger_type === 'escalation' ? 'Sent by the escalation ladder' : `Sent by ${n.sender_name || 'a user'}`}, written by {n.drafted_by === 'gemini' ? 'Gemini' : 'a template'}</div></td>
                <td><DeliveryBadge status={n.status} />{n.error && <div className="bad-text small">{n.error}</div>}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </section>
      {rules.data && (
        <section className="section">
          <h2 className="h2">Message templates</h2>
          <p className="sub">Used whenever Gemini is off or does not respond. Placeholders in double braces are filled from the task.</p>
          {rules.data.templates.map((t) => <details key={t.code} style={{ padding: '10px 0', borderTop: '1px solid var(--line-soft)' }}><summary><strong>{t.label}</strong></summary><p className="muted" style={{ whiteSpace: 'pre-line', marginTop: 8, maxWidth: 620 }}>{t.subject}{'\n\n'}{t.body}</p></details>)}
        </section>
      )}
    </>
  );
}

const money = (col, v) => (typeof v === 'number' && /amount|stake|value/i.test(col) ? inr(v) : v);

export function Ask() {
  const config = useContext(ConfigCtx);
  const examples = useApi('/ask/examples');
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (body) => {
    setBusy(true); setError(null);
    try { setResult(await api('/ask', { method: 'POST', body })); } catch (e) { setError(e.message); setResult(null); } finally { setBusy(false); }
  };
  return (
    <>
      <PageHead title="Ask your data">Ask a question about billing, invoices or tasks. The query is read only, and you can see exactly what was run.</PageHead>
      <div className="row" style={{ maxWidth: 760 }}>
        <input style={{ flex: 1 }} value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && question.trim() && config.gemini && run({ question })}
          placeholder={config.gemini ? 'For example: which client owes us the most right now?' : 'Typing a question needs a Gemini key. The saved questions below work without one.'} disabled={!config.gemini} aria-label="Your question" />
        <button className="btn" disabled={!config.gemini || !question.trim() || busy} onClick={() => run({ question })}>{busy ? 'Asking' : 'Ask'}</button>
      </div>
      <div className="chips">{(examples.data || []).map((e) => <button key={e.id} className="chip" disabled={busy} onClick={() => run({ example: e.id })}>{e.label}</button>)}</div>
      {error && <div className="note bad" role="alert">{error}</div>}
      {result && (
        <div className="section" style={{ marginTop: 28 }}>
          <p><span className={`badge ${result.source === 'gemini' ? 'petrol' : 'steel'}`}>{result.source === 'gemini' ? 'Query written by Gemini' : 'Saved question'}</span> <span className="muted">{result.explanation}</span></p>
          <pre className="sql">{result.sql}</pre>
          {!result.rows.length ? <Empty>The query ran but found no rows.</Empty> : (
            <div className="scroll"><table>
              <thead><tr>{result.columns.map((c) => <th key={c}>{c.replace(/_/g, ' ')}</th>)}</tr></thead>
              <tbody>{result.rows.map((r, i) => <tr key={i}>{result.columns.map((c) => <td key={c} className={typeof r[c] === 'number' ? 'num' : ''}>{money(c, r[c]) ?? ''}</td>)}</tr>)}</tbody>
            </table></div>
          )}
        </div>
      )}
    </>
  );
}
