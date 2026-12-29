import React, { useState } from 'react';
import { api, downloadCsv, fmtDate, inr, monthLabel, useApi } from '../api.js';
import { Drawer, Empty, ErrorNote, PageHead, Segmented, Spinner, useAuth, useConfirm, useToast } from '../ui.jsx';

const RAG = { red: ['Needs attention', 'bad'], amber: ['Watch', 'warn'], green: ['On track', 'ok'] };
const SEV = { high: 'bad', medium: 'warn', low: 'steel', warn: 'warn' };
const TASK = { todo: 'To do', in_progress: 'In progress', blocked: 'Blocked at source', done: 'Done' };
const FLAGS = { watch: 'Watch closely', escalated: 'Escalated', billing_risk: 'Billing risk', client_sensitive: 'Client sensitive', do_not_chase: 'Do not chase yet' };
const periods = () => { const out = []; const d = new Date(); for (let i = 0; i < 6; i += 1) { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)); out.push(`${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`); } return out; };
const hrs = (n) => `${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 })} h`;
const Rag = ({ rag }) => <span className={`badge ${RAG[rag][1]}`}>{RAG[rag][0]}</span>;
const NotSynced = ({ what }) => <div className="note">No {what} have been loaded yet. A finance lead can connect the source system in Data sync.</div>;

function PeriodPicker({ value, onChange }) {
  return <select aria-label="Month" value={value} onChange={(e) => onChange(e.target.value)} style={{ maxWidth: 200 }}>{periods().map((p) => <option key={p} value={p}>{monthLabel(p)}</option>)}</select>;
}

/** Notes, follow-ups, flags and blockers that belong to Ledgerline. They are linked to the source record and never change it. */
function Overlay({ refKey, data, reload, peopleList, kind, canSend }) {
  const toast = useToast();
  const [tab, setTab] = useState('followups');
  const [f, setF] = useState({ text: '', due: '', owner: '', severity: 'medium', send: false });
  const call = async (path, method, body, msg) => { try { const r = await api(path, { method, body }); toast(msg || 'Saved.'); if (r?.outbox) toast('Queued to send back to the source. Someone else must approve it.'); setF({ ...f, text: '' }); reload(); } catch (e) { toast(e.message, 'bad'); } };
  const o = data;
  return (
    <div>
      <p className="muted small" style={{ margin: '0 0 8px' }}>Kept in Ledgerline, linked to the source record. Nothing here changes the source system.</p>
      <div className="row" style={{ gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
        {Object.entries(FLAGS).map(([k, l]) => { const on = o.flags.some((x) => x.flag === k); return <button key={k} className={`btn sm ${on ? '' : 'ghost'}`} aria-pressed={on} onClick={() => call('/overlay/flag', 'PUT', { ref: refKey, flag: k, on: !on }, on ? 'Flag removed.' : 'Flag set.')}>{l}</button>; })}
      </div>
      {o.observations.map((x) => (
        <div key={x.id} className={`note ${x.kind === 'red' ? 'bad' : x.kind === 'amber' ? 'warn' : ''}`}>
          <strong>{x.origin === 'gemini' ? 'AI observation' : 'Rule based observation'}.</strong> {x.body}
          {x.origin === 'gemini' && <span className="muted small"> AI can be wrong. Check it against the data.</span>}
          <button className="link" style={{ marginLeft: 8 }} onClick={() => call(`/overlay/observation/${x.id}/dismiss`, 'POST', {}, 'Dismissed.')}>Dismiss</button>
        </div>))}
      <Segmented label="Notes" value={tab} onChange={setTab} options={[['followups', `Follow-ups (${o.followups.filter((x) => x.status === 'open').length})`], ['blockers', `Blockers (${o.blockers.filter((x) => !x.resolved_at).length})`], ['comments', `Comments (${o.comments.length})`]]} />
      <div style={{ marginTop: 12 }}>
        {tab === 'followups' && <>
          {o.followups.map((x) => <div key={x.id} className="row" style={{ justifyContent: 'space-between', padding: '6px 0', borderTop: '1px solid var(--line-soft)' }}><span><strong style={x.status === 'done' ? { textDecoration: 'line-through' } : null}>{x.title}</strong><br /><span className="muted small">{x.owner_name}, due {fmtDate(x.due_date)}</span></span><button className="btn ghost sm" onClick={() => call(`/overlay/followup/${x.id}`, 'PATCH', { status: x.status === 'done' ? 'open' : 'done' })}>{x.status === 'done' ? 'Reopen' : 'Mark done'}</button></div>)}
          <form className="promise-form" onSubmit={(e) => { e.preventDefault(); call('/overlay/followup', 'POST', { ref: refKey, title: f.text, due_date: f.due, owner_id: Number(f.owner) || undefined }, 'Follow-up added.'); }}>
            <label className="field" style={{ gridColumn: '1 / -1' }}><span>New follow-up</span><input value={f.text} maxLength={200} onChange={(e) => setF({ ...f, text: e.target.value })} required /></label>
            <label className="field"><span>Due</span><input type="date" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} required /></label>
            <label className="field"><span>Owner</span><select value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}><option value="">Me</option>{peopleList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <div><button className="btn sm">Add follow-up</button></div>
          </form></>}
        {tab === 'blockers' && <>
          {o.blockers.map((x) => <div key={x.id} className="row" style={{ justifyContent: 'space-between', padding: '6px 0', borderTop: '1px solid var(--line-soft)' }}><span><span className={`badge ${SEV[x.severity]}`}>{x.severity}</span> {x.reason}<br /><span className="muted small">{x.raised_by_name}, {fmtDate(x.raised_at)}{x.resolved_at ? `, resolved ${fmtDate(x.resolved_at)}${x.resolution ? `: ${x.resolution}` : ''}` : ''}</span></span>{!x.resolved_at && <button className="btn ghost sm" onClick={() => call(`/overlay/blocker/${x.id}`, 'PATCH', {}, 'Blocker resolved.')}>Resolve</button>}</div>)}
          <form className="promise-form" onSubmit={(e) => { e.preventDefault(); call('/overlay/blocker', 'POST', { ref: refKey, reason: f.text, severity: f.severity, send_to_source: f.send }, 'Blocker raised.'); }}>
            <label className="field" style={{ gridColumn: '1 / -1' }}><span>What is blocking the work?</span><input value={f.text} maxLength={500} onChange={(e) => setF({ ...f, text: e.target.value })} required /></label>
            <label className="field"><span>How serious</span><select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
            {kind === 'task' && canSend && <label className="field"><span>Also tell the source system</span><input type="checkbox" checked={f.send} onChange={(e) => setF({ ...f, send: e.target.checked })} /></label>}
            <div><button className="btn sm">Raise blocker</button></div>
          </form></>}
        {tab === 'comments' && <>
          {o.comments.map((x) => <div key={x.id} style={{ padding: '6px 0', borderTop: '1px solid var(--line-soft)' }}>{x.body}<br /><span className="muted small">{x.author}, {fmtDate(x.created_at)}{x.outbox_id ? ', queued for the source' : ''}</span></div>)}
          <form className="promise-form" onSubmit={(e) => { e.preventDefault(); call('/overlay/comment', 'POST', { ref: refKey, body: f.text, send_to_source: f.send }, 'Comment added.'); }}>
            <label className="field" style={{ gridColumn: '1 / -1' }}><span>New comment</span><textarea value={f.text} maxLength={1000} onChange={(e) => setF({ ...f, text: e.target.value })} required style={{ minHeight: 70 }} /></label>
            {canSend && <label className="field"><span>Also add it in the source system</span><input type="checkbox" checked={f.send} onChange={(e) => setF({ ...f, send: e.target.checked })} /></label>}
            <div><button className="btn sm">Add comment</button></div>
          </form></>}
      </div>
    </div>
  );
}

function ProjectDrawer({ id, onClose }) {
  const { data, error, loading, reload } = useApi(`/projects/${id}`);
  const fl = useApi('/followups');
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const ask = async () => { setBusy(true); try { await api('/overlay/observe', { method: 'POST', body: { project_id: id } }); reload(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); } };
  const taskDrawer = useState(null);
  return (
    <Drawer title={data?.project.name || 'Project'} onClose={onClose} wide>
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && (() => {
        const { project: p, health: h, tasks, team, hours, source } = data;
        return (
          <>
            <p className="muted" style={{ margin: 0 }}>{p.client_name}{h && <> · <Rag rag={h.rag} /></>}</p>
            {h?.reasons.length > 0 && <ul className="plain" style={{ margin: '8px 0' }}>{h.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
            <div className="note">
              {p.synced ? <>This project comes from <strong>{source?.source_system}</strong> (id {source?.source_id}), last changed {fmtDate(source?.last_changed_at)}. Name, rate, dates and status are read only here. Change them in the source system.</> : 'This project was created in Ledgerline and is not linked to a source system.'}
            </div>
            <dl className="facts"><dt>Rate per day</dt><dd>{inr(p.rate_per_day)}</dd><dt>Status</dt><dd>{p.status}</dd><dt>Dates</dt><dd>{p.start_date ? `${fmtDate(p.start_date)} to ${fmtDate(p.end_date)}` : 'Not set'}</dd><dt>Hours this month</dt><dd>{hours ? `${hrs(hours.logged)} logged, ${hrs(hours.approved_billable)} approved billable, ${hrs(hours.pending_billable)} waiting` : 'None'}</dd></dl>
            <h2 className="h2" style={{ marginTop: 22 }}>Notes and follow-ups</h2>
            {fl.data && <Overlay refKey={p.ref} data={data.overlay} reload={reload} peopleList={fl.data.people} kind="project" canSend={p.synced} />}
            <div style={{ margin: '10px 0' }}><button className="btn ghost sm" disabled={busy} onClick={ask}>{busy ? 'Asking…' : 'Ask AI for an observation'}</button></div>
            <h2 className="h2" style={{ marginTop: 22 }}>Tasks and milestones</h2>
            {!tasks.length ? <p className="muted">No tasks synced for this project.</p> : (
              <div className="scroll"><table><thead><tr><th>Task</th><th>Status</th><th>Due</th><th>Who</th><th /></tr></thead><tbody>{tasks.map((t) => (
                <tr key={t.ref}><td>{t.is_milestone ? <strong>◆ {t.title}</strong> : t.title}</td><td><span className={`badge ${t.status === 'done' ? 'ok' : t.status === 'blocked' ? 'bad' : 'steel'}`}>{TASK[t.status]}</span></td><td className={t.overdue ? 'bad-text' : ''}>{fmtDate(t.due_date)}{t.overdue && ' (overdue)'}</td><td>{t.assignee || ''}</td>
                  <td className="num"><button className="link" onClick={() => taskDrawer[1](t)}>{t.blockers ? `${t.blockers} blocker` : 'Notes'}{t.followups ? `, ${t.followups} follow-up` : ''}</button></td></tr>))}</tbody></table></div>)}
            <h2 className="h2" style={{ marginTop: 22 }}>Team</h2>
            <div className="scroll"><table><thead><tr><th>Person</th><th>Assignment</th><th className="num">Allocation</th></tr></thead><tbody>{team.map((t, i) => <tr key={i}><td>{t.name}<div className="muted small">{t.title}</div></td><td>{fmtDate(t.start_date)} to {fmtDate(t.end_date)} {t.active && <span className="badge ok">Active</span>}</td><td className="num">{t.allocation_pct}%</td></tr>)}</tbody></table></div>
            {data.review.length > 0 && <><h2 className="h2" style={{ marginTop: 22 }}>Billing review items</h2><ul className="plain">{data.review.map((r) => <li key={r.id} style={{ padding: '6px 0' }}><span className={`badge ${SEV[r.severity]}`}>{r.severity === 'high' ? 'High' : 'Check'}</span> {r.title}<div className="muted small">{r.detail}</div></li>)}</ul></>}
            {data.invoices.length > 0 && <><h2 className="h2" style={{ marginTop: 22 }}>Recent invoices</h2><ul className="plain">{data.invoices.map((i) => <li key={i.id} className="row" style={{ justifyContent: 'space-between', padding: '4px 0' }}><span>{i.invoice_no}</span><span>{inr(i.amount)} · {i.status}</span></li>)}</ul></>}
            {data.changes.length > 0 && <><h2 className="h2" style={{ marginTop: 22 }}>Recent changes at the source</h2><ul className="plain">{data.changes.map((c, i) => <li key={i} className="small" style={{ padding: '3px 0' }}>{c.field}: {c.old_value ?? 'empty'} → {c.new_value ?? 'empty'} <span className="muted">({fmtDate(c.changed_at)})</span></li>)}</ul></>}
          </>
        );
      })()}
      {taskDrawer[0] && fl.data && <TaskNotes task={taskDrawer[0]} people={fl.data.people} onClose={() => { taskDrawer[1](null); reload(); }} />}
    </Drawer>
  );
}

function TaskNotes({ task, people, onClose }) {
  const { data, reload } = useApi(`/overlay?ref=${encodeURIComponent(task.ref)}`);
  return (
    <Drawer title={task.title} onClose={onClose}>
      <p className="muted">{TASK[task.status]}{task.due_date ? `, due ${fmtDate(task.due_date)}` : ''}. Status, dates and owner come from the source system.</p>
      {data ? <Overlay refKey={task.ref} data={data} reload={reload} peopleList={people} kind="task" canSend /> : <Spinner />}
    </Drawer>
  );
}

export function Projects() {
  const { data, error, loading, reload } = useApi('/projects');
  const [open, setOpen] = useState(null);
  const [rag, setRag] = useState('all');
  const rows = (data?.projects || []).filter((p) => rag === 'all' || p.rag === rag);
  return (
    <>
      <PageHead title="Projects" actions={<Segmented label="Health" value={rag} onChange={setRag} options={[['all', 'All'], ['red', 'Needs attention'], ['amber', 'Watch'], ['green', 'On track']]} />}>Delivery health from the synced project, task and hours data, plus your own blockers and follow-ups.</PageHead>
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && !rows.length && <Empty>No projects match.</Empty>}
      {rows.length > 0 && <div className="scroll"><table>
        <thead><tr><th>Project</th><th>Health</th><th className="num">Open tasks</th><th className="num">Overdue</th><th className="num">Blockers</th><th className="num">Unapproved hours</th><th className="num">Team</th></tr></thead>
        <tbody>{rows.map((p) => <tr key={p.id} className="click" onClick={() => setOpen(p.id)}>
          <td><button className="link" onClick={() => setOpen(p.id)}><strong>{p.name}</strong></button><div className="muted small">{p.client} · {p.owner}{!p.synced && ' · not linked to a source'}</div></td>
          <td><Rag rag={p.rag} /><div className="muted small" style={{ maxWidth: 280 }}>{p.reasons[0]}</div></td>
          <td className="num">{p.metrics.open_tasks}</td><td className="num">{p.metrics.overdue_tasks || ''}</td><td className="num">{p.metrics.blockers || ''}</td><td className="num">{p.metrics.pending_hours ? hrs(p.metrics.pending_hours) : ''}</td><td className="num">{p.metrics.team}</td></tr>)}</tbody>
      </table></div>}
      {open && <ProjectDrawer id={open} onClose={() => { setOpen(null); reload(); }} />}
    </>
  );
}

export function Hours() {
  const [period, setPeriod] = useState(periods()[0]);
  const [view, setView] = useState('projects');
  const h = useApi(`/hours?period=${period}`);
  const u = useApi(`/utilisation?period=${period}`);
  return (
    <>
      <PageHead title="Hours and capacity" actions={<><Segmented label="View" value={view} onChange={setView} options={[['projects', 'By project'], ['people', 'By person']]} /><PeriodPicker value={period} onChange={setPeriod} /></>}>Logged and billable hours from the timesheet system, and how much of each person’s available time they used. Hours are read only here.</PageHead>
      {view === 'projects' && <>
        {h.loading && !h.data && <Spinner />}
        {h.data && !h.data.available && <NotSynced what="timesheets" />}
        {h.data?.available && <>
          <div className="kpis three"><div className="kpi"><div className="v">{hrs(h.data.totals.logged)}</div><div className="t">Logged</div><div className="d">{hrs(h.data.totals.nonbillable)} not billable</div></div><div className="kpi"><div className="v">{hrs(h.data.totals.approved_billable)}</div><div className="t">Approved and billable</div><div className="d">Worth about {inr(h.data.totals.value)}</div></div><div className="kpi"><div className="v">{hrs(h.data.totals.pending_billable)}</div><div className="t">Waiting for approval</div><div className="d">{hrs(h.data.totals.rejected)} rejected</div></div></div>
          <div className="scroll" style={{ marginTop: 18 }}><table><thead><tr><th>Project</th><th className="num">People</th><th className="num">Logged</th><th className="num">Approved billable</th><th className="num">Waiting</th><th className="num">Value</th></tr></thead>
            <tbody>{h.data.rows.map((r) => <tr key={r.name}><td>{r.name}</td><td className="num">{r.people}</td><td className="num">{hrs(r.logged)}</td><td className="num">{hrs(r.approved_billable)}</td><td className="num">{r.pending_billable ? hrs(r.pending_billable) : ''}</td><td className="num">{inr(r.value)}</td></tr>)}</tbody></table></div>
          <p><button className="btn ghost sm" onClick={() => downloadCsv(`hours-${period}.csv`, [['Project', 'name'], ['People', 'people'], ['Logged hours', 'logged'], ['Approved billable hours', 'approved_billable'], ['Waiting hours', 'pending_billable'], ['Value', 'value']], h.data.rows)}>Download CSV</button></p></>}
      </>}
      {view === 'people' && <>
        {u.loading && !u.data && <Spinner />}
        {u.data && !u.data.available && <NotSynced what="employees" />}
        {u.data?.available && <>
          <p className="muted small">Capacity is working days to {fmtDate(u.data.through)} minus leave and holidays, at {u.data.hours_per_day} hours a day. Only the kind of day (leave, holiday, half day) is stored, never the reason.</p>
          <div className="scroll"><table><thead><tr><th>Person</th><th className="num">Capacity</th><th className="num">Logged</th><th className="num">Used</th><th className="num">Approved billable</th><th className="num">Allocated</th><th>Flags</th></tr></thead>
            <tbody>{u.data.rows.map((r) => <tr key={r.employee_id}><td>{r.name}<div className="muted small">{r.title}{r.leave_days ? ` · ${r.leave_days} day${r.leave_days > 1 ? 's' : ''} off` : ''}</div></td><td className="num">{hrs(r.capacity_hours)}</td><td className="num">{hrs(r.logged_hours)}</td><td className="num"><span className={`badge ${r.utilisation_pct > 110 ? 'bad' : r.utilisation_pct < 60 ? 'warn' : 'ok'}`}>{r.utilisation_pct}%</span></td><td className="num">{hrs(r.billable_hours)}</td><td className="num">{r.allocated_pct}%</td><td className="small">{r.flags.join(', ')}</td></tr>)}</tbody></table></div>
          <p><button className="btn ghost sm" onClick={() => downloadCsv(`utilisation-${period}.csv`, [['Person', 'name'], ['Capacity hours', 'capacity_hours'], ['Logged hours', 'logged_hours'], ['Used %', 'utilisation_pct'], ['Approved billable hours', 'billable_hours'], ['Allocated %', 'allocated_pct'], ['Flags', (r) => r.flags.join('; ')]], u.data.rows)}>Download CSV</button></p></>}
      </>}
    </>
  );
}

export function Review() {
  const user = useAuth();
  const toast = useToast();
  const [status, setStatus] = useState('open');
  const { data, error, loading, reload } = useApi(`/review?status=${status}`);
  const [pick, setPick] = useState(null);
  const [note, setNote] = useState('');
  const decide = async (id, st) => {
    try { await api(`/review/${id}`, { method: 'PATCH', body: { status: st, note } }); toast('Decision saved.'); setPick(null); setNote(''); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  const detect = async () => { try { const r = await api('/review/detect', { method: 'POST' }); toast(`Checked again. ${r.created} new item${r.created === 1 ? '' : 's'}.`); reload(); } catch (e) { toast(e.message, 'bad'); } };
  return (
    <>
      <PageHead title="Billing review" actions={<button className="btn ghost" onClick={detect}>Check again</button>}>Hours that should be looked at before they are billed. Each decision needs a short note and is recorded in the activity log. Nothing here changes the hours at the source.</PageHead>
      {data && !data.available && <NotSynced what="timesheets" />}
      <div style={{ margin: '12px 0' }}><Segmented label="Status" value={status} onChange={setStatus} options={[['open', `Open (${data?.counts.open || 0})`], ['approved', `Approved (${data?.counts.approved || 0})`], ['excluded', `Held back (${data?.counts.excluded || 0})`], ['cleared', 'Fixed at source']]} /></div>
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && !data.rows.length && <Empty>Nothing here.</Empty>}
      {data?.rows.map((r) => (
        <div key={r.id} className="card" style={{ padding: '14px 16px', marginBottom: 10, border: '1px solid var(--line)', borderRadius: 8, background: '#fff' }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div><span className={`badge ${r.severity === 'high' ? 'bad' : 'warn'}`}>{r.severity === 'high' ? 'High' : 'Check'}</span> <span className="badge steel">{r.code_label}</span> <strong>{r.title}</strong>
              <div className="muted small" style={{ marginTop: 4 }}>{r.detail}</div>
              <div className="muted small">{r.project_name || 'No linked project'} · {monthLabel(r.period)}{r.amount ? ` · about ${inr(r.amount)}` : ''}{r.reviewed_by_name ? ` · ${r.status} by ${r.reviewed_by_name}: ${r.note}` : ''}</div></div>
            {status === 'open' ? <div className="row"><button className="btn sm" onClick={() => setPick({ id: r.id, st: 'approved' })} disabled={r.severity === 'high' && user.role !== 'admin'} title={r.severity === 'high' && user.role !== 'admin' ? 'A finance lead approves high severity items' : ''}>OK to bill</button><button className="btn ghost sm" onClick={() => setPick({ id: r.id, st: 'excluded' })}>Hold back</button></div>
              : status !== 'cleared' && <button className="btn ghost sm" onClick={() => decide(r.id, 'open')}>Reopen</button>}
          </div>
          {pick?.id === r.id && <form className="row" style={{ marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); decide(r.id, pick.st); }}><input autoFocus placeholder="Why? (short note)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} required style={{ flex: 1 }} /><button className="btn sm">{pick.st === 'approved' ? 'Confirm OK to bill' : 'Confirm hold back'}</button><button type="button" className="btn ghost sm" onClick={() => setPick(null)}>Cancel</button></form>}
        </div>))}
    </>
  );
}

export function Followups() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi('/followups');
  const done = async (id, st) => { try { await api(`/overlay/followup/${id}`, { method: 'PATCH', body: { status: st } }); reload(); } catch (e) { toast(e.message, 'bad'); } };
  const solve = async (id) => { try { await api(`/overlay/blocker/${id}`, { method: 'PATCH', body: {} }); reload(); } catch (e) { toast(e.message, 'bad'); } };
  const queue = useApi('/writeback');
  const decide = async (id, d) => { try { const r = await api(`/writeback/${id}/${d}`, { method: 'POST' }); toast(d === 'approve' ? (r.status === 'sent' ? 'Approved and sent.' : `Approved, but: ${r.error || r.status}`) : 'Rejected.'); queue.reload(); } catch (e) { toast(e.message, 'bad'); } };
  return (
    <>
      <PageHead title="Follow-ups and blockers">Everything your team has asked to chase or flagged as stuck, across all projects and tasks. These are Ledgerline notes, linked to the source records.</PageHead>
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && <>
        <h2 className="h2">Blockers ({data.blockers.length})</h2>
        {!data.blockers.length ? <p className="muted">No open blockers.</p> : <div className="scroll"><table><thead><tr><th>Where</th><th>Blocker</th><th>Raised by</th><th className="num">Open for</th><th /></tr></thead><tbody>{data.blockers.map((b) => <tr key={b.id}><td>{b.label}<div className="muted small">{b.parent || b.entity}</div></td><td><span className={`badge ${SEV[b.severity]}`}>{b.severity}</span> {b.reason}</td><td>{b.raised_by_name}</td><td className="num">{b.age_days} days</td><td className="num"><button className="btn ghost sm" onClick={() => solve(b.id)}>Resolve</button></td></tr>)}</tbody></table></div>}
        <h2 className="h2" style={{ marginTop: 26 }}>Follow-ups ({data.followups.length})</h2>
        {!data.followups.length ? <p className="muted">Nothing to follow up.</p> : <div className="scroll"><table><thead><tr><th>Follow-up</th><th>Where</th><th>Owner</th><th>Due</th><th /></tr></thead><tbody>{data.followups.map((f) => <tr key={f.id}><td>{f.title}</td><td>{f.label}</td><td>{f.owner_name}</td><td>{fmtDate(f.due_date)} {f.overdue && <span className="badge bad">Overdue</span>}</td><td className="num"><button className="btn ghost sm" onClick={() => done(f.id, 'done')}>Mark done</button></td></tr>)}</tbody></table></div>}
        {data.flags.length > 0 && <><h2 className="h2" style={{ marginTop: 26 }}>Flags</h2><p>{data.flags.map((f, i) => <span key={i} className="badge steel" style={{ marginRight: 6 }}>{f.flag_label}: {f.label}</span>)}</p></>}
        {data.done.length > 0 && <><h2 className="h2" style={{ marginTop: 26 }}>Recently done</h2><ul className="plain muted small">{data.done.map((f) => <li key={f.id}>{f.title} ({f.owner_name}) <button className="link" onClick={() => done(f.id, 'open')}>Reopen</button></li>)}</ul></>}
      </>}
      <h2 className="h2" style={{ marginTop: 30 }}>Updates waiting to go back to source systems</h2>
      <p className="muted small">Only comments, notes, blocked flags and task status can go back, and only if a finance lead has switched it on for that source. A second person has to approve each one. Hours, approvals, assignments, attendance and people are never sent.</p>
      {queue.data && !queue.data.rows.length && <p className="muted">Nothing has been requested.</p>}
      {queue.data?.rows.length > 0 && <div className="scroll"><table><thead><tr><th>Update</th><th>Record</th><th>Asked by</th><th>Status</th><th /></tr></thead><tbody>{queue.data.rows.map((o) => <tr key={o.id}><td>{o.action_label}<div className="muted small">{Object.values(o.payload).join(' · ')}</div></td><td>{o.label}</td><td>{o.requested_by_name}</td><td><span className={`badge ${o.status === 'sent' ? 'ok' : ['failed', 'conflict', 'rejected'].includes(o.status) ? 'bad' : 'warn'}`}>{o.status}</span>{o.last_error && <div className="muted small">{o.last_error}</div>}</td>
        <td className="num">{o.status === 'pending' && <><button className="btn sm" onClick={() => decide(o.id, 'approve')}>Approve</button> <button className="btn ghost sm" onClick={() => decide(o.id, 'reject')}>Reject</button></>}</td></tr>)}</tbody></table></div>}
    </>
  );
}

export function Reports() {
  const { data: d, error, loading, reload } = useApi('/reports');
  return (
    <>
      <PageHead title="Management report" actions={<button className="btn ghost" onClick={() => window.print()}>Print or save as PDF</button>}>Where delivery, hours and billing stand today. Figures come from the synced systems and the review decisions made in Ledgerline.</PageHead>
      {loading && !d && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {d && <>
        <div className="kpis"><div className="kpi"><div className="v">{d.health.red} / {d.health.amber} / {d.health.green}</div><div className="t">Projects: attention, watch, on track</div></div>
          <div className="kpi"><div className="v">{hrs(d.hours.now.logged)}</div><div className="t">Hours logged this month</div><div className="d">{hrs(d.hours.prev.logged)} last month</div></div>
          <div className="kpi"><div className="v">{d.utilisation.average_pct == null ? 'n/a' : `${d.utilisation.average_pct}%`}</div><div className="t">Average utilisation</div><div className="d">{d.utilisation.under} under, {d.utilisation.over} over</div></div>
          <div className="kpi"><div className="v">{d.billing_review.open}</div><div className="t">Billing review items open</div><div className="d">about {inr(d.billing_review.amount)}</div></div></div>
        <div className="kpis three" style={{ marginTop: 14 }}><div className="kpi"><div className="v">{d.blockers.length}</div><div className="t">Open blockers</div><div className="d">Oldest {d.blockers[0] ? `${d.blockers[0].age_days} days` : 'none'}</div></div><div className="kpi"><div className="v">{d.followups.open}</div><div className="t">Open follow-ups</div><div className="d">{d.followups.overdue} overdue</div></div><div className="kpi"><div className="v">{inr(d.unbilled.amount)}</div><div className="t">Worked, not invoiced</div><div className="d">{d.unbilled.lines} billing lines from earlier months</div></div></div>
        <h2 className="h2" style={{ marginTop: 26 }}>Projects that need a decision</h2>
        <div className="scroll"><table><thead><tr><th>Project</th><th>Health</th><th>Why</th></tr></thead><tbody>{d.health.projects.filter((p) => p.rag !== 'green').map((p) => <tr key={p.id}><td>{p.name}<div className="muted small">{p.client} · {p.owner}</div></td><td><Rag rag={p.rag} /></td><td className="small">{p.reasons.join(' ')}</td></tr>)}</tbody></table></div>
        <h2 className="h2" style={{ marginTop: 26 }}>Billing review by type</h2>
        {!d.billing_review.by_code.length ? <p className="muted">Nothing open.</p> : <ul className="plain">{d.billing_review.by_code.map((c) => <li key={c.code + c.severity} className="row" style={{ justifyContent: 'space-between', padding: '4px 0' }}><span>{c.label}</span><span>{c.n} · {inr(c.amount)}</span></li>)}</ul>}
        <h2 className="h2" style={{ marginTop: 26 }}>Hours by project, {d.label}</h2>
        <div className="scroll"><table><thead><tr><th>Project</th><th className="num">Logged</th><th className="num">Approved billable</th><th className="num">Waiting</th></tr></thead><tbody>{d.hours.by_project.map((r) => <tr key={r.name}><td>{r.name}</td><td className="num">{hrs(r.logged)}</td><td className="num">{hrs(r.approved_billable)}</td><td className="num">{r.pending_billable ? hrs(r.pending_billable) : ''}</td></tr>)}</tbody></table></div>
      </>}
    </>
  );
}
