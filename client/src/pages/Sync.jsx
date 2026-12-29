import React, { useRef, useState } from 'react';
import { api, fmtDate, fmtTime, useApi } from '../api.js';
import { Drawer, ErrorNote, PageHead, Spinner, useToast } from '../ui.jsx';

const STATUS = { success: 'ok', partial: 'warn', failed: 'bad', running: 'steel' };
const FREQ = [[0, 'Only when started by a person'], [15, 'Every 15 minutes'], [60, 'Every hour'], [360, 'Every 6 hours'], [1440, 'Once a day']];

function FeedForm({ feed, entity, label, overview, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    source_system: feed?.source_system || '', source_name: overview.sources.find((s) => s.code === feed?.source_system)?.name || '', adapter: feed?.adapter || 'upload', mode: feed?.mode || 'full', frequency_minutes: feed?.frequency_minutes || 0,
    url: feed?.config?.url || '', token_env: feed?.config?.token_env || '', since_param: feed?.config?.since_param || '', mapping: JSON.stringify(feed?.mapping || {}, null, 2), writeback_enabled: !!feed?.writeback_enabled, writeback_url: feed?.writeback_url || '', enabled: feed ? !!feed.enabled : true,
  }));
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (e) => {
    e.preventDefault(); setErr(null);
    let mapping;
    try { mapping = JSON.parse(f.mapping || '{}'); } catch { return setErr('The field mapping is not valid JSON.'); }
    try {
      await api(`/sync/feeds/${entity}`, { method: 'PUT', body: { source_system: f.source_system, source_name: f.source_name, adapter: f.adapter, mode: f.mode, frequency_minutes: Number(f.frequency_minutes), mapping, enabled: f.enabled, writeback_enabled: f.writeback_enabled, writeback_url: f.writeback_url, config: { url: f.url, token_env: f.token_env, since_param: f.since_param } } });
      toast('Feed saved.'); onSaved();
    } catch (x) { setErr(x.message); }
  };
  return (
    <Drawer title={`${label}: where it comes from`} onClose={onClose} wide>
      <form onSubmit={save}>
        <label className="field"><span>Source system code</span><input value={f.source_system} onChange={set('source_system')} maxLength={20} placeholder="for example HRMS" required /><small className="muted">Stored with every record so it can always be traced back. It cannot change after the first load.</small></label>
        <label className="field"><span>Source system name</span><input value={f.source_name} onChange={set('source_name')} maxLength={80} /></label>
        <label className="field"><span>How data arrives</span><select value={f.adapter} onChange={set('adapter')}>{Object.entries(overview.adapters).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {f.adapter === 'http' && <>
          <label className="field"><span>API address (https only)</span><input value={f.url} onChange={set('url')} placeholder="https://hr.example.com/api/employees" required /><small className="muted">Approved hosts: {overview.approved_hosts.join(', ') || 'none yet. Add them to SYNC_ALLOWED_HOSTS in server/.env.'}</small></label>
          <label className="field"><span>Name of the server setting that holds the access token</span><input value={f.token_env} onChange={set('token_env')} placeholder="SYNC_TOKEN_HRMS" /><small className="muted">The token itself lives in server/.env and is never shown or stored here.</small></label>
          <label className="field"><span>Query parameter for changes since the last run</span><input value={f.since_param} onChange={set('since_param')} placeholder="updated_since" /></label></>}
        {f.adapter === 'file' && <p className="note">Drop .json files into <code>server/data/sync/feed-{feed?.id || 'N'}/inbox</code>. Each file is moved to processed or failed after it is read.</p>}
        <label className="field"><span>What each batch contains</span><select value={f.mode} onChange={set('mode')}><option value="full">The complete list (records missing from it are marked removed)</option><option value="incremental">Only what changed (removals arrive with a deleted flag)</option></select></label>
        {f.adapter !== 'upload' && <label className="field"><span>How often</span><select value={f.frequency_minutes} onChange={set('frequency_minutes')}>{FREQ.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
        <label className="field"><span>Field mapping (source name for each Ledgerline field)</span><textarea value={f.mapping} onChange={set('mapping')} style={{ minHeight: 140, fontFamily: 'monospace' }} spellCheck={false} />
          <small className="muted">Example: {'{ "id": "employeeCode", "updated_at": "modifiedOn", "fields": { "name": "fullName" }, "values": { "status": { "Working": "active" } } }'}. Ledgerline fields: {feed?.fields?.join(', ') || 'see the list below'}.</small></label>
        <label className="field"><input type="checkbox" checked={f.writeback_enabled} onChange={set('writeback_enabled')} /> Allow approved updates to be sent back to this source</label>
        {f.writeback_enabled && f.adapter === 'http' && <label className="field"><span>Address that receives updates</span><input value={f.writeback_url} onChange={set('writeback_url')} /></label>}
        <label className="field"><input type="checkbox" checked={f.enabled} onChange={set('enabled')} /> Feed is switched on</label>
        {err && <div className="note bad" role="alert">{err}</div>}
        <div className="row"><button className="btn">Save</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Drawer>
  );
}

function RunDrawer({ id, onClose }) {
  const { data } = useApi(`/sync/runs/${id}`);
  return (
    <Drawer title={`Run ${id}`} onClose={onClose} wide>
      {!data ? <Spinner /> : <>
        <p>{data.run.entity}, {data.run.trigger_type}, started {fmtTime(data.run.started_at)}. Received {data.run.fetched}, added {data.run.inserted}, changed {data.run.updated}, unchanged {data.run.unchanged}, removed {data.run.deleted}, failed {data.run.errors}.</p>
        {data.run.message && <div className="note warn">{data.run.message}</div>}
        <h2 className="h2">Reconciliation</h2>
        <ul className="plain">{data.recon.map((c) => <li key={c.id} style={{ padding: '5px 0' }}><span className={`badge ${c.status === 'ok' ? 'ok' : c.status === 'fail' ? 'bad' : 'warn'}`}>{c.status}</span> {c.check_name}: expected {c.expected ?? 'n/a'}, found {c.actual ?? 'n/a'}{c.detail && <div className="muted small">{c.detail}</div>}</li>)}</ul>
        <h2 className="h2" style={{ marginTop: 20 }}>Changes made to stored records</h2>
        {!data.changes.length ? <p className="muted">None.</p> : <div className="scroll"><table><thead><tr><th>Record</th><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>{data.changes.map((c) => <tr key={c.id}><td>{c.source_id}</td><td>{c.field}</td><td>{c.old_value ?? ''}</td><td>{c.new_value ?? ''}</td></tr>)}</tbody></table></div>}
      </>}
    </Drawer>
  );
}

export default function Sync() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi('/sync/overview');
  const [edit, setEdit] = useState(null);
  const [run, setRun] = useState(null);
  const [busy, setBusy] = useState(null);
  const fileFor = useRef(null);
  const act = async (key, fn, ok) => { setBusy(key); try { const r = await fn(); toast(typeof ok === 'function' ? ok(r) : ok); reload(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(null); } };
  const summary = (r) => (r ? `${r.status}: ${r.inserted} added, ${r.updated} changed, ${r.errors} failed.${r.message ? ` ${r.message}` : ''}` : 'Done.');
  const upload = (feed, allow) => { fileFor.current = { feed, allow }; document.getElementById('sync-file').click(); };
  const onFile = async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    const { feed, allow } = fileFor.current;
    let body;
    try { body = JSON.parse(await file.text()); } catch { return toast('That file is not valid JSON.', 'bad'); }
    if (allow) body = { records: Array.isArray(body) ? body : body.records, control: body.control, allow_removals: true };
    act(`up${feed.id}`, () => api(`/sync/upload/${feed.id}`, { method: 'POST', body }), summary);
  };
  return (
    <>
      <PageHead title="Data sync">Projects, people, assignments, leave, tasks and hours stay in their own systems. Ledgerline reads them in, keeps a copy it never edits, and keeps its own notes beside it.</PageHead>
      <input id="sync-file" type="file" accept=".json,application/json" hidden onChange={onFile} />
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && <>
        <div className="row" style={{ marginBottom: 14 }}>
          <button className="btn" disabled={busy === 'all'} onClick={() => act('all', () => api('/sync/run-all', { method: 'POST' }), 'All scheduled feeds were run.')}>Run all feeds now</button>
          <button className="btn ghost" disabled={busy === 'retry'} onClick={() => act('retry', () => api('/sync/retry', { method: 'POST', body: { force: true } }), (r) => `${r.tried} retried, ${r.fixed} fixed, ${r.still_failing} still failing.`)}>Retry failed records</button>
          <span className="muted small">Pending updates to send back: {data.outbox.pending} · failed: {data.outbox.failed}</span>
        </div>
        <div className="scroll"><table>
          <thead><tr><th>Data</th><th>Source of truth</th><th>Arrives</th><th className="num">Records</th><th>Last run</th><th className="num">Failed</th><th /></tr></thead>
          <tbody>
            {data.feeds.map((f) => (
              <tr key={f.id}>
                <td><strong>{f.label}</strong><div className="muted small">{f.group}</div></td>
                <td>{f.source_system}<div className="muted small">{f.authority}</div></td>
                <td className="small">{f.adapter === 'upload' ? 'Controlled import' : f.adapter === 'file' ? 'File drop' : 'API'}<div className="muted">{f.mode === 'full' ? 'full list' : 'changes only'}{f.frequency_minutes ? `, every ${f.frequency_minutes} min` : ''}{!f.enabled ? ', off' : ''}</div></td>
                <td className="num">{f.records.active}</td>
                <td>{f.last_run ? <button className="link" onClick={() => setRun(f.last_run.id)}><span className={`badge ${STATUS[f.last_run.status]}`}>{f.last_run.status}</span> {fmtTime(f.last_run.finished_at || f.last_run.started_at)}</button> : <span className="muted">Never</span>}
                  {f.recon.some((c) => c.status !== 'ok') && <div className="small" style={{ color: 'var(--warn)' }}>{f.recon.filter((c) => c.status !== 'ok').length} reconciliation check(s) need a look</div>}</td>
                <td className="num">{f.errors.open + f.errors.parked || ''}</td>
                <td className="num"><div className="row" style={{ justifyContent: 'flex-end' }}>
                  {f.adapter === 'upload' ? <button className="btn sm" disabled={busy === `up${f.id}`} onClick={() => upload(f, false)}>Upload file</button> : <button className="btn sm" disabled={busy === `run${f.id}`} onClick={() => act(`run${f.id}`, () => api(`/sync/feeds/${f.id}/run`, { method: 'POST' }), summary)}>Run now</button>}
                  <button className="btn ghost sm" onClick={() => setEdit(f)}>Set up</button></div></td>
              </tr>))}
            {data.missing.map((m) => <tr key={m.entity}><td><strong>{m.label}</strong><div className="muted small">{m.group}</div></td><td colSpan={5} className="muted">Not connected. Expected from: {m.authority}.</td><td className="num"><button className="btn sm" onClick={() => setEdit({ entity: m.entity, label: m.label, fields: m.fields })}>Connect</button></td></tr>)}
          </tbody></table></div>
        <p className="muted small">Upload takes a JSON list of records, or an object with a records list and optional control totals. Need the shape? Open <code>/api/sync/sample/&lt;kind&gt;</code> while signed in (for example employee, project, timesheet). A file that leaves out many existing records is refused so a partial export cannot wipe your data. To allow removals, use “Upload full list (allow removals)” below.</p>
        <p>{data.feeds.filter((f) => f.adapter === 'upload').map((f) => <button key={f.id} className="link" style={{ marginRight: 14 }} onClick={() => upload(f, true)}>Upload full list for {f.label.toLowerCase()} (allow removals)</button>)}</p>

        <h2 className="h2" style={{ marginTop: 28 }}>Failed records ({data.errors.length})</h2>
        {!data.errors.length ? <p className="muted">Nothing is failing.</p> : <div className="scroll"><table><thead><tr><th>Kind</th><th>Record</th><th>What went wrong</th><th className="num">Tries</th><th>Next try</th><th /></tr></thead><tbody>{data.errors.map((e) => (
          <tr key={e.id}><td>{e.entity}<div className="muted small"><span className={`badge ${e.severity === 'error' ? 'bad' : 'warn'}`}>{e.severity === 'error' ? e.kind.replace(/_/g, ' ') : `warning: ${e.kind.replace(/_/g, ' ')}`}</span></div></td><td>{e.source_id || ''}</td><td className="small">{e.message}</td><td className="num">{e.severity === 'error' ? e.attempts : ''}</td><td className="small">{e.status === 'parked' ? 'Parked. Fix at the source.' : e.next_retry_at ? fmtTime(e.next_retry_at) : ''}</td>
            <td className="num">{e.severity === 'error' && <button className="btn ghost sm" onClick={() => act(`e${e.id}`, () => api(`/sync/errors/${e.id}/retry`, { method: 'POST' }), (r) => `${r.fixed} fixed, ${r.still_failing} still failing.`)}>Retry</button>} <button className="btn ghost sm" onClick={() => { const note = window.prompt('Why can this be ignored?'); if (note) act(`i${e.id}`, () => api(`/sync/errors/${e.id}/ignore`, { method: 'POST', body: { note } }), 'Ignored.'); }}>Ignore</button></td></tr>))}</tbody></table></div>}
        <p className="muted small">Failed records are kept exactly as received and retried after 5 minutes, 30 minutes, 2, 6 and 24 hours. After that they are parked until the source is fixed or the source sends a corrected record, which clears them on its own.</p>

        <h2 className="h2" style={{ marginTop: 28 }}>Recent runs</h2>
        <div className="scroll"><table><thead><tr><th>When</th><th>Data</th><th>How</th><th>Result</th><th className="num">Received</th><th className="num">Added</th><th className="num">Changed</th><th className="num">Removed</th><th className="num">Failed</th></tr></thead><tbody>{data.runs.map((r) => <tr key={r.id} className="click" onClick={() => setRun(r.id)}><td>{fmtTime(r.started_at)}</td><td>{r.entity}</td><td className="small">{r.trigger_type}{r.by_name ? `, ${r.by_name}` : ''}</td><td><span className={`badge ${STATUS[r.status]}`}>{r.status}</span></td><td className="num">{r.fetched}</td><td className="num">{r.inserted}</td><td className="num">{r.updated}</td><td className="num">{r.deleted}</td><td className="num">{r.errors}</td></tr>)}</tbody></table></div>

        <h2 className="h2" style={{ marginTop: 28 }}>Who owns what</h2>
        <div className="scroll"><table><thead><tr><th>Data</th><th>Edited only in</th><th>Fields the source owns</th><th>Ledgerline may change</th></tr></thead><tbody>{[...data.feeds, ...data.missing].map((f) => <tr key={f.entity}><td>{f.label}</td><td>{f.authority}</td><td className="small">{(f.fields || []).join(', ')}</td><td className="small">Nothing in the synced record. Its own notes only: {data.overlays.join(', ').toLowerCase()}.</td></tr>)}</tbody></table></div>
        <p className="muted small">Sent back to a source, only when switched on and approved by a second person: {Object.values(data.writeback_actions).join('; ').toLowerCase()}.</p>
      </>}
      {edit && data && <FeedForm feed={edit.id ? edit : null} entity={edit.entity} label={edit.label} overview={data} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {run && <RunDrawer id={run} onClose={() => setRun(null)} />}
    </>
  );
}
