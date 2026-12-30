import React, { useEffect, useRef, useState } from 'react';
import { api, useApi, fmtTime } from '../api.js';
import { PageHead, Spinner, ErrorNote, useConfirm, useToast } from '../ui.jsx';

const STARTERS = ['Show my overdue tasks', 'Which invoices are past due?', 'What is our payment follow-up policy?'];

export const Sources = ({ list }) => (list?.length ? (
  <details className="sources"><summary>{list.length} source passage{list.length > 1 ? 's' : ''}</summary>
    <ol>{list.map((s) => <li key={s.n} value={s.n}><strong>{s.title}</strong><p className="muted small">{s.excerpt}</p></li>)}</ol>
  </details>) : null);

export default function Assistant() {
  const toast = useToast();
  const confirm = useConfirm();
  const status = useApi('/assistant/status');
  const threads = useApi('/assistant/threads');
  const [chat, setChat] = useState({ thread_id: null, messages: [], pending: [] });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'nearest' }); }, [chat.messages.length, chat.pending.length, busy]);

  const call = async (fn, onFail) => {
    setBusy(true); setError(null);
    try { const r = await fn(); setChat(r); if (r.notice) toast(r.notice); } catch (e) { setError(e.message); onFail?.(); } finally { setBusy(false); threads.reload(); }
  };
  const send = (message) => {
    const m = message.trim();
    if (!m || busy) return;
    const before = chat;
    setText(''); setChat({ ...chat, messages: [...chat.messages, { role: 'you', text: m }] });
    call(() => api('/assistant/chat', { method: 'POST', body: { message: m, thread_id: chat.thread_id } }), () => { setChat(before); setText(m); });
  };
  const decide = (approve) => call(() => api('/assistant/approve', { method: 'POST', body: { thread_id: chat.thread_id, approve, ids: chat.pending.map((p) => p.id) } }));
  const open = (id) => call(() => api(`/assistant/threads/${id}`));
  const fresh = () => { setChat({ thread_id: null, messages: [], pending: [] }); setError(null); };
  const remove = async (id) => {
    if (!(await confirm({ title: 'Delete this conversation?', body: 'It cannot be brought back. Changes you approved stay in place.', confirmLabel: 'Delete', danger: true }))) return;
    try { await api(`/assistant/threads/${id}`, { method: 'DELETE' }); if (id === chat.thread_id) fresh(); threads.reload(); } catch (e) { toast(e.message, 'bad'); }
  };

  if (status.loading && !status.data) return <Spinner />;
  if (status.error) return <ErrorNote error={status.error} retry={status.reload} />;
  const ready = status.data.ready;
  return (
    <>
      <PageHead title="Assistant" actions={chat.thread_id && <button className="btn ghost" disabled={busy} onClick={fresh}>New conversation</button>}>
        Ask about your tasks, invoices and company documents. It can propose a few changes, and nothing changes until you approve it.
      </PageHead>
      {!ready && <div className="note warn">The assistant needs a Gemini key on the server. Add GEMINI_API_KEY to server/.env and restart.</div>}
      <div className="chat">
        <div className="chat-log" aria-live="polite">
          {chat.messages.map((m, i) => (
            <div key={i} className={`bubble ${m.role}`}>
              <span className="who-said">{m.role === 'you' ? 'You' : 'Assistant'}</span>
              <p>{m.text}</p>
              {m.warnings?.map((w) => <div key={w} className="note warn small">{w}</div>)}
              <Sources list={m.sources} />
            </div>
          ))}
          {chat.pending.length > 0 && (
            <div className="approval" role="group" aria-label="Change waiting for your approval">
              <strong>Approve this change?</strong>
              <ul>{chat.pending.map((p) => <li key={p.id}>{p.summary}</li>)}</ul>
              <div className="row"><button className="btn" disabled={busy} onClick={() => decide(true)}>Approve</button><button className="btn ghost" disabled={busy} onClick={() => decide(false)}>Reject</button></div>
            </div>
          )}
          {busy && <p className="muted small">Working…</p>}
          <div ref={end} />
        </div>
        {!chat.messages.length && <div className="chips">{STARTERS.map((s) => <button key={s} className="chip" disabled={!ready || busy} onClick={() => send(s)}>{s}</button>)}</div>}
        {error && <div className="note bad" role="alert">{error}</div>}
        <form className="row" onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <input style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} maxLength={1500} aria-label="Your message" placeholder={chat.pending.length ? 'Approve or reject the change first' : 'Type a message'} disabled={!ready || chat.pending.length > 0} />
          <button className="btn" disabled={!ready || busy || !text.trim() || chat.pending.length > 0}>Send</button>
        </form>
        <p className="muted small">AI can be wrong. Check amounts and dates on the record itself.</p>
      </div>
      {threads.data?.length > 0 && (
        <section className="section">
          <h2 className="h2">Earlier conversations</h2>
          <p className="sub">Only you can see these. They are removed after 30 days without use.</p>
          <ul className="plain rules">{threads.data.map((t) => (
            <li key={t.id}>
              <div><button className="link" disabled={busy} onClick={() => open(t.id)}>{t.title}</button><div className="muted small">{fmtTime(t.updated_at)}{t.status === 'waiting' ? ', waiting for your approval' : ''}</div></div>
              <button className="btn sm ghost" disabled={busy} onClick={() => remove(t.id)}>Delete</button>
            </li>))}
          </ul>
        </section>
      )}
    </>
  );
}
