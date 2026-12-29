import React, { useContext, useEffect, useState } from 'react';
import { api } from '../api.js';
import { ConfigCtx, Drawer, Segmented, useAuth, useToast } from '../ui.jsx';

export default function MessageDrawer({ task, onClose, onSent }) {
  const user = useAuth();
  const config = useContext(ConfigCtx);
  const toast = useToast();
  const [tone, setTone] = useState(task.days_overdue > 14 ? 'firm' : 'polite');
  const [recipient, setRecipient] = useState(user.id === task.owner_id && task.manager_id ? 'manager' : 'owner');
  const [useAi, setUseAi] = useState(false);
  const [channel, setChannel] = useState('teams');
  const [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [canForce, setCanForce] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api(`/tasks/${task.id}/draft`, { method: 'POST', body: { tone, recipient, ai: useAi } })
      .then((d) => { if (live) { setDraft(d); setChannel(d.channel); setError(null); setCanForce(false); } })
      .catch((e) => live && setError(e.message))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [task.id, tone, recipient, useAi]);

  const send = async (force = false) => {
    setSending(true);
    setError(null);
    try {
      const log = await api(`/tasks/${task.id}/send`, { method: 'POST', body: { channel, recipient, subject: draft.subject, body: draft.body, drafted_by: draft.drafted_by, force } });
      const where = channel === 'teams' ? 'Teams' : 'email';
      toast(log.status === 'failed' ? `The message to ${draft.recipient.name} did not go out: ${log.error}` : log.status === 'simulated' ? `Message to ${draft.recipient.name} logged. ${where} is not connected yet, so nothing was delivered.` : `Message sent to ${draft.recipient.name} on ${where}.`, log.status === 'failed' ? 'bad' : 'ok');
      onSent?.();
      onClose();
    } catch (e) {
      setError(e.message);
      setCanForce(!!e.data?.can_force);
    } finally { setSending(false); }
  };

  return (
    <Drawer title="Write a message" onClose={onClose}>
      <p style={{ marginBottom: 18 }}><strong>{task.title}</strong><br /><span className="muted">{task.client_name}</span></p>
      <div className="row" style={{ marginBottom: 14 }}>
        <div><div className="small muted" style={{ marginBottom: 4 }}>Tone</div><Segmented label="Tone" value={tone} onChange={setTone} options={[['polite', 'Polite'], ['firm', 'Firm'], ['urgent', 'Urgent']]} /></div>
        <div><div className="small muted" style={{ marginBottom: 4 }}>Send to</div><Segmented label="Recipient" value={recipient} onChange={setRecipient} options={[['owner', task.owner_name.split(' ')[0]], ['manager', task.manager_name ? task.manager_name.split(' ')[0] : 'Manager']]} /></div>
        <div><div className="small muted" style={{ marginBottom: 4 }}>Channel</div><Segmented label="Channel" value={channel} onChange={setChannel} options={[['teams', 'Teams'], ['email', 'Email']]} /></div>
      </div>
      <label className="check" style={{ marginBottom: 16 }}>
        <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} />
        <span>Draft with Gemini{!config.gemini && <span className="muted small"> (not connected, the template will be used)</span>}</span>
      </label>
      {draft?.note && <div className="note warn">{draft.note}</div>}
      {draft && (
        <>
          <label className="field"><span>Subject</span><input value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></label>
          <label className="field"><span>Message</span><textarea value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></label>
          <p className="muted small" style={{ marginBottom: 14 }}>The reply buttons (Mark as done, I need 2 more days, Report a blocker) are added when the message is sent. {draft.drafted_by === 'gemini' ? 'Drafted by Gemini. Read it before you send.' : ''}</p>
        </>
      )}
      {loading && !draft && <p className="muted">Writing a draft</p>}
      {error && <div className="note bad" role="alert">{error}</div>}
      <div className="row">
        <button className="btn" disabled={!draft || loading || sending || !draft.subject.trim() || !draft.body.trim()} onClick={() => send(false)}>{sending ? 'Sending' : `Send to ${draft?.recipient.name.split(' ')[0] || ''} on ${channel === 'teams' ? 'Teams' : 'email'}`}</button>
        {canForce && <button className="btn ghost" onClick={() => send(true)}>Send anyway</button>}
        <button className="btn ghost" onClick={onClose}>Cancel</button>
      </div>
    </Drawer>
  );
}
