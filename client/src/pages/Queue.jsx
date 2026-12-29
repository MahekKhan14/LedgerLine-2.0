import React, { useContext, useState } from 'react';
import { api, fmtDate, fmtTime, inr, useApi } from '../api.js';
import { ConfigCtx, Empty, ErrorNote, PageHead, Segmented, Spinner, TaskBadge, useAuth, useToast } from '../ui.jsx';
import MessageDrawer from './Message.jsx';

const AFTER_DONE = {
  get_approval: 'The invoice is now approved, and a task to send it was added.',
  send_invoice: 'The invoice is marked as sent, and a payment follow up was added.',
  chase_payment: 'Follow up logged. Another is booked for 7 days unless the payment is recorded on the invoice.',
  raise_invoice: 'Raise the invoice in your billing system, then it will appear here.',
};
const QUESTION = { get_approval: 'Approve this invoice?', chase_payment: 'Have you followed up?' };
const YES = { get_approval: 'Approve invoice', chase_payment: 'Yes, followed up' };

export function TaskCard({ task, onChanged, onMessage }) {
  const user = useAuth();
  const config = useContext(ConfigCtx);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const mine = user.role !== 'employee' || task.owner_id === user.id;
  const isApproval = task.kind === 'get_approval' && task.invoice_id;
  // Approvals need a manager or finance lead who does not own the invoice.
  const canApprove = user.role !== 'employee' && user.id !== task.owner_id;
  const patch = async (body, message) => {
    setBusy(true);
    try { await api(`/tasks/${task.id}`, { method: 'PATCH', body }); toast(message); setOpen(false); onChanged(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const e = task.escalation;
  return (
    <article className="task">
      <div>
        <h3>{task.title}</h3>
        <div className="meta">{task.client_name}{task.invoice_no ? `, invoice ${task.invoice_no}` : ''}, owner {task.owner_name}</div>
        <div className="row" style={{ marginTop: 8, gap: 8 }}>
          <TaskBadge status={task.status} />
          {task.status === 'blocked' && <span className="small">Blocked: {task.blocker_reason}</span>}
          {task.snoozed_until && <span className="small muted">Asked for more time until {fmtTime(task.snoozed_until)}</span>}
        </div>
      </div>
      <div className="stake">
        <strong>{inr(task.amount_at_stake)}</strong>
        <span>{task.days_overdue > 0 ? `waiting for ${task.days_overdue} days` : `due ${fmtDate(task.due_date)}`}</span>
      </div>
      {mine && (
        <div className="ask">
          {isApproval && !canApprove ? (
            <span className="note" style={{ margin: 0 }}>{user.role === 'employee' ? 'A manager or finance lead needs to approve this invoice.' : 'You own this invoice, so another manager or finance lead has to approve it.'}</span>
          ) : (
            <>
              <b>{QUESTION[task.kind] || 'Is this done?'}</b>
              <button className="btn sm" disabled={busy} onClick={() => patch({ status: 'done' }, `${isApproval ? 'Approved' : 'Marked as done'}. ${AFTER_DONE[task.kind]}`)}>{YES[task.kind] || 'Yes, done'}</button>
            </>
          )}
          <button className="btn ghost sm" aria-expanded={open} onClick={() => setOpen(!open)}>{isApproval && !canApprove ? 'Nudge or report a problem' : 'Not yet'}</button>
          {e && <span className={`next ${e.due ? 'due' : ''}`}>{e.due ? 'Next step is due now' : `Next step ${fmtTime(e.due_at.replace('T', ' ').slice(0, 19))}`}: {e.name.charAt(0).toLowerCase() + e.name.slice(1)}</span>}
        </div>
      )}
      {open && (
        <div className="task-panel">
          <div className="row">
            <button className="btn sm" onClick={() => onMessage(task)}>Write a message</button>
            <button className="btn ghost sm" disabled={busy} onClick={() => patch({ snooze_days: 2 }, 'Noted. Automatic reminders are paused for 2 days.')}>Pause reminders for 2 days</button>
            {task.status === 'blocked' && <button className="btn ghost sm" disabled={busy} onClick={() => patch({ status: 'open' }, 'The task is open again.')}>Remove the blocker</button>}
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <select value={reason} onChange={(ev) => setReason(ev.target.value)} aria-label="What is in the way">
              <option value="">What is in the way?</option>
              {(config.blockers || []).map((b) => <option key={b}>{b}</option>)}
            </select>
            <button className="btn warn sm" disabled={!reason || busy} onClick={() => patch({ status: 'blocked', blocker_reason: reason }, `Marked as blocked: ${reason}.`)}>Mark as blocked</button>
          </div>
        </div>
      )}
    </article>
  );
}

export default function Queue() {
  const user = useAuth();
  const lead = user.role !== 'employee';
  const [scope, setScope] = useState(lead ? 'all' : 'mine');
  const { data, error, loading, reload } = useApi(`/tasks?scope=${scope}`);
  const [msg, setMsg] = useState(null);
  return (
    <>
      <PageHead title={scope === 'mine' ? 'My queue' : 'All open tasks'} actions={lead && <Segmented label="Whose tasks" value={scope} onChange={setScope} options={[['mine', 'Mine'], ['all', 'Everyone']]} />}>
        Ranked by how much money is waiting and for how long, so the first task is the one that matters most.
      </PageHead>
      {loading && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && !data.length && <Empty>Nothing is open. New tasks appear here when an invoice needs approval, sending or a payment follow up.</Empty>}
      {data && data.map((t) => <TaskCard key={t.id} task={t} onChanged={reload} onMessage={setMsg} />)}
      {msg && <MessageDrawer task={msg} onClose={() => setMsg(null)} onSent={reload} />}
    </>
  );
}
