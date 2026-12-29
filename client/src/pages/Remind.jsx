import React, { useContext, useState } from 'react';
import { api, inr, useApi } from '../api.js';
import { ConfigCtx, Empty, ErrorNote, PageHead, Segmented, useToast } from '../ui.jsx';

const KINDS = [['any', 'Any task'], ['raise_invoice', 'Raise the invoice'], ['get_approval', 'Get approval'], ['send_invoice', 'Send to the client'], ['chase_payment', 'Collect payment']];

export default function Remind() {
  const config = useContext(ConfigCtx);
  const toast = useToast();
  const people = useApi('/users');
  const [f, setF] = useState({ kind: 'any', min_days: 7, status: 'any', owner_id: '', recipient: 'owner', tone: 'auto' });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [picked, setPicked] = useState({});
  const [error, setError] = useState(null);
  const set = (k) => (v) => setF((o) => ({ ...o, [k]: v }));

  const understand = async () => {
    setBusy(true); setError(null);
    try { const filters = await api('/ai/command', { method: 'POST', body: { text } }); setF(filters); await preview(filters); } catch (e) { setError(e.message); setBusy(false); }
  };
  const preview = async (filters = f) => {
    setBusy(true); setError(null);
    try {
      const r = await api('/bulk/preview', { method: 'POST', body: filters });
      setResult(r);
      setPicked(Object.fromEntries(r.items.map((i) => [i.task_id, !i.recently_messaged])));
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const count = Object.values(picked).filter(Boolean).length;
  const send = async () => {
    setBusy(true);
    try {
      const items = result.items.filter((i) => picked[i.task_id]);
      const r = await api('/bulk/send', { method: 'POST', body: { items } });
      const parts = [r.sent && `${r.sent} delivered`, r.logged && `${r.logged} logged only, because no channel is connected`, r.failed && `${r.failed} failed`, r.skipped && `${r.skipped} skipped`].filter(Boolean);
      toast(`Done: ${parts.join(', ')}.`, r.failed ? 'bad' : 'ok');
      setResult(null);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHead title="Send reminders">Choose which tasks need a nudge, check every message, then send them all in one go.</PageHead>
      <section>
        <h2 className="h2">Describe what you want</h2>
        <div className="row" style={{ maxWidth: 760 }}>
          <input style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} disabled={!config.gemini} aria-label="Describe the reminders"
            placeholder={config.gemini ? 'For example: remind Kabir about approvals that are more than 5 days late' : 'Typing a request needs a Gemini key. The filters below work without one.'}
            onKeyDown={(e) => e.key === 'Enter' && text.trim() && config.gemini && understand()} />
          <button className="btn" disabled={!config.gemini || !text.trim() || busy} onClick={understand}>Find the tasks</button>
        </div>
        {config.gemini && <p className="muted small" style={{ marginTop: 8 }}>Gemini only sets the filters. Nothing is sent until you review the messages and press send.</p>}
      </section>
      <section className="section">
        <h2 className="h2">Or set the filters yourself</h2>
        <div className="filters">
          <label className="field"><span>Task type</span><select value={f.kind} onChange={(e) => set('kind')(e.target.value)}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="field"><span>Overdue by at least (days)</span><input type="number" min="0" max="365" value={f.min_days} onChange={(e) => set('min_days')(e.target.value)} /></label>
          <label className="field"><span>Status</span><select value={f.status} onChange={(e) => set('status')(e.target.value)}><option value="any">Open or blocked</option><option value="open">Open only</option><option value="blocked">Blocked only</option></select></label>
          <label className="field"><span>Person</span><select value={f.owner_id} onChange={(e) => set('owner_id')(e.target.value)}><option value="">Everyone</option>{(people.data || []).filter((u) => u.role === 'employee').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
          <label className="field"><span>Tone</span><select value={f.tone} onChange={(e) => set('tone')(e.target.value)}><option value="auto">Match how late the task is</option><option value="polite">Polite</option><option value="firm">Firm</option><option value="urgent">Urgent</option></select></label>
          <div className="field"><span>Send to</span><Segmented label="Recipient" value={f.recipient} onChange={set('recipient')} options={[['owner', 'The task owner'], ['manager', 'Their manager']]} /></div>
        </div>
        <button className="btn" disabled={busy} onClick={() => preview()}>{busy ? 'Working' : 'Preview the messages'}</button>
      </section>
      {error && <ErrorNote error={{ message: error }} />}
      {result && (
        <section className="section">
          <h2 className="h2">{result.items.length ? `${result.items.length} messages ready` : 'No matching tasks'}</h2>
          {result.total_matching > result.items.length && <p className="sub">{result.total_matching} tasks match. The first {result.items.length} are shown, so send these and run it again for the rest.</p>}
          {!result.items.length && <Empty>No open task matches those filters. Try a lower number of days.</Empty>}
          {result.items.length > 0 && (
            <>
              <div className="scroll"><table>
                <thead><tr><th /><th>Task</th><th>To</th><th>Channel</th><th>Message</th></tr></thead>
                <tbody>{result.items.map((i) => (
                  <tr key={i.task_id}>
                    <td><input type="checkbox" aria-label={`Send for ${i.title}`} checked={!!picked[i.task_id]} disabled={i.recently_messaged} onChange={(e) => setPicked({ ...picked, [i.task_id]: e.target.checked })} /></td>
                    <td>{i.title}<div className="muted small">{i.client}, {inr(i.amount)}, {i.days_overdue} days overdue</div></td>
                    <td>{i.recipient_name}</td><td>{i.channel === 'teams' ? 'Teams' : 'Email'}</td>
                    <td><details><summary>{i.subject}</summary><p className="muted" style={{ whiteSpace: 'pre-line', marginTop: 8, maxWidth: 480 }}>{i.body}</p></details>
                      <span className={`badge ${i.tone === 'urgent' ? 'bad' : i.tone === 'firm' ? 'warn' : 'steel'}`}>{i.tone}</span>{i.recently_messaged && <span className="muted small"> Messaged in the last hour</span>}</td>
                  </tr>))}</tbody>
              </table></div>
              <div className="row" style={{ marginTop: 18 }}>
                <button className="btn" disabled={!count || busy} onClick={send}>{busy ? 'Sending' : `Send ${count} ${count === 1 ? 'message' : 'messages'}`}</button>
                <button className="btn ghost" onClick={() => setResult(null)}>Cancel</button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
