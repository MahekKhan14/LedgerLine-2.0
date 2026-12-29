import React, { useEffect, useState } from 'react';
import { api, fmtTime, useApi } from '../api.js';
import { Drawer, Empty, ErrorNote, PageHead, Spinner, useAuth, useConfirm, useToast } from '../ui.jsx';

const ROLE = { employee: 'Employee', manager: 'Manager', admin: 'Finance lead' };

function OneTimePassword({ value, onClose }) {
  const toast = useToast();
  const copy = async () => { try { await navigator.clipboard.writeText(value); toast('Copied.'); } catch { toast('Copy failed. Select the text and copy it.', 'bad'); } };
  return (
    <div className="note warn" role="status">
      <strong>One-time password.</strong> Share it with the person privately. It is shown only now, and they must change it at first sign in.
      <div className="otp"><code>{value}</code><button className="btn ghost sm" onClick={copy}>Copy</button><button className="btn ghost sm" onClick={onClose}>Done</button></div>
    </div>
  );
}

export function People() {
  const me = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/admin/users');
  const [adding, setAdding] = useState(false);
  const [otp, setOtp] = useState(null);
  const leads = (data || []).filter((u) => u.role !== 'employee' && u.active);
  const patch = async (u, body, message) => {
    try { await api(`/admin/users/${u.id}`, { method: 'PATCH', body }); toast(message || 'Saved.'); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  const reset = async (u) => {
    if (!(await confirm({ title: `Reset password for ${u.name}?`, body: 'They will be signed out everywhere and given a one-time password to change at next sign in.', confirmLabel: 'Reset password' }))) return;
    try { const r = await api(`/admin/users/${u.id}/reset-password`, { method: 'POST' }); setOtp({ who: u.name, value: r.temporary_password }); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  const reset2fa = async (u) => {
    if (!(await confirm({ title: `Reset two-factor for ${u.name}?`, body: 'They are signed out and must set it up again at next sign in. Do this only after confirming who they are.', confirmLabel: 'Reset 2FA' }))) return;
    try { await api(`/admin/users/${u.id}/reset-2fa`, { method: 'POST' }); toast('Two-factor sign in was reset.'); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  const toggle = async (u) => {
    if (u.active && !(await confirm({ title: `Deactivate ${u.name}?`, body: 'They are signed out immediately and cannot sign in. Their records stay for audit.', confirmLabel: 'Deactivate', danger: true }))) return;
    patch(u, { active: !u.active }, u.active ? `${u.name} was deactivated.` : `${u.name} can sign in again.`);
  };
  return (
    <>
      <PageHead title="People and access" actions={<button className="btn" onClick={() => setAdding(true)}>Add a person</button>}>Who can sign in, what they can see, and who they report to. Changes to a role or status end that person’s sessions immediately.</PageHead>
      {otp && <><p className="muted small">For {otp.who}:</p><OneTimePassword value={otp.value} onClose={() => setOtp(null)} /></>}
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && (
        <div className="scroll"><table>
          <thead><tr><th>Person</th><th>Role</th><th>Reports to</th><th>Last sign in</th><th>Status</th><th /></tr></thead>
          <tbody>{data.map((u) => (
            <tr key={u.id} className={u.active ? '' : 'inactive'}>
              <td><strong>{u.name}</strong><div className="muted small">{u.email}</div></td>
              <td><select aria-label={`Role for ${u.name}`} value={u.role} disabled={u.id === me.id} onChange={(e) => patch(u, { role: e.target.value })}>{Object.entries(ROLE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
              <td><select aria-label={`Manager for ${u.name}`} value={u.manager_id || ''} onChange={(e) => patch(u, { manager_id: e.target.value || null })}><option value="">No one</option>{leads.filter((l) => l.id !== u.id).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></td>
              <td className="small">{u.last_login_at ? fmtTime(u.last_login_at) : 'Never'}</td>
              <td>{!u.active ? <span className="badge steel">Deactivated</span> : u.locked ? <span className="badge bad">Locked</span> : u.must_change_password ? <span className="badge warn">Must change password</span> : <span className="badge ok">Active</span>}</td>
              <td className="num"><button className="btn ghost sm" onClick={() => reset(u)}>Reset password</button>{u.totp_enabled && <> <button className="btn ghost sm" onClick={() => reset2fa(u)}>Reset 2FA</button></>}{u.id !== me.id && <> <button className="btn ghost sm" onClick={() => toggle(u)}>{u.active ? 'Deactivate' : 'Reactivate'}</button></>}</td>
            </tr>))}</tbody>
        </table></div>
      )}
      {adding && <AddPerson leads={leads} onClose={() => setAdding(false)} onDone={(r) => { setAdding(false); setOtp({ who: r.user.name, value: r.temporary_password }); reload(); }} />}
    </>
  );
}

function AddPerson({ leads, onClose, onDone }) {
  const [f, setF] = useState({ name: '', email: '', role: 'employee', manager_id: '', channel_pref: 'teams' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { onDone(await api('/admin/users', { method: 'POST', body: { ...f, manager_id: f.manager_id || null } })); } catch (err) { setError(err.message); setBusy(false); }
  };
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <Drawer title="Add a person" onClose={onClose}>
      <form onSubmit={save}>
        <label className="field"><span>Full name</span><input value={f.name} onChange={set('name')} maxLength={80} required autoComplete="off" /></label>
        <label className="field"><span>Work email</span><input type="email" value={f.email} onChange={set('email')} maxLength={120} required autoComplete="off" /></label>
        <label className="field"><span>Role</span><select value={f.role} onChange={set('role')}>{Object.entries(ROLE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="field"><span>Reports to</span><select value={f.manager_id} onChange={set('manager_id')}><option value="">No one</option>{leads.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label className="field"><span>Where they get reminders</span><select value={f.channel_pref} onChange={set('channel_pref')}><option value="teams">Teams</option><option value="email">Email</option></select></label>
        {error && <div className="note bad" role="alert">{error}</div>}
        <p className="muted small">A one-time password is created for them. They must choose their own at first sign in.</p>
        <div className="row"><button className="btn" disabled={busy}>{busy ? 'Adding…' : 'Add person'}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Drawer>
  );
}

const FIELDS = [
  ['Your company', [['company_name', 'Legal name', 'text'], ['company_gstin', 'GSTIN', 'text', 'For example 29ABCDE1234F1Z5'], ['company_state_code', 'State', 'state'], ['company_address', 'Address', 'area'], ['company_email', 'Billing email', 'email']]],
  ['Invoices and GST', [['sac_code', 'Service code (SAC)', 'text'], ['default_gst_rate', 'Default GST rate (%)', 'number', 'Used for new invoices. Saved on each invoice when it is raised.'], ['bank_details', 'Bank details shown on invoices', 'area'], ['invoice_footer', 'Invoice footer', 'text']]],
  ['Hours and security', [['hours_per_day', 'Hours in a working day', 'number', 'Used to turn approved billable hours into billing days.'], ['require_2fa', 'Who must use two-factor sign in', 'policy', 'Not enforced in demo mode.']]],
  ['Privacy', [['privacy_contact_name', 'Privacy contact name', 'text'], ['privacy_contact_email', 'Privacy contact email', 'email', 'Shown on the Terms and Privacy pages.'], ['retention_years', 'Years to keep billing and audit records', 'number']]],
];

function AiPanel() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi('/config');
  const [busy, setBusy] = useState(false);
  const test = async () => { setBusy(true); try { const r = await api('/ai/test', { method: 'POST' }); toast(r.ok ? `Gemini answered in ${r.latency_ms} ms.` : 'The test did not pass. See the details below.', r.ok ? 'ok' : 'bad'); reload(); } catch (e) { toast(e.message, 'bad'); } setBusy(false); };
  if (loading || error || !data?.ai) return null;
  const t = data.ai.last_test;
  return (
    <section style={{ marginTop: 34 }} aria-label="AI connection">
      <h2 className="h2">AI connection (Gemini)</h2>
      <p className="muted" style={{ margin: '6px 0 10px' }}>{data.ai.configured ? `A key is set and the model is ${data.ai.model}. "Working" appears only after a real test call succeeds.` : 'No key is set. Drafts and the weekly digest use built in templates, and typed questions are switched off. Add GEMINI_API_KEY to server/.env to turn them on.'}</p>
      {data.ai.configured && <div className="row"><button className="btn sm" disabled={busy} onClick={test}>{busy ? 'Testing…' : 'Test the connection'}</button></div>}
      {t && <div className={`note ${t.ok ? '' : 'bad'}`} style={{ marginTop: 12 }} role="status">{t.ok ? `Last test passed (${t.latency_ms} ms, ${fmtTime(t.at)}).` : `Last test failed (${fmtTime(t.at)}): ${t.error}`}</div>}
    </section>
  );
}

export function Settings() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi('/settings');
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  useEffect(() => { if (data) setF(data.settings); }, [data]);
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api('/settings', { method: 'PUT', body: f }); toast('Settings saved.'); reload(); } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  const missing = f && (!f.company_name || !f.company_gstin || !f.company_state_code);
  return (
    <>
      <PageHead title="Settings">Company details used on invoices, and the contacts shown on the Terms and Privacy pages.</PageHead>
      {loading && !f && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {f && (
        <form onSubmit={save} style={{ maxWidth: 720 }}>
          {missing && <div className="note warn">Add your company name, GSTIN and state before sending invoices to clients. Without them, invoice documents show a warning and GST cannot be split correctly.</div>}
          {FIELDS.map(([title, fields]) => (
            <fieldset key={title} className="fieldset">
              <legend>{title}</legend>
              {fields.map(([k, label, type, hint]) => (
                <label key={k} className="field"><span>{label}</span>
                  {type === 'area' ? <textarea value={f[k] || ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} style={{ minHeight: 84 }} maxLength={400} />
                    : type === 'policy' ? <select value={f[k] || 'admins'} onChange={(e) => setF({ ...f, [k]: e.target.value })}><option value="off">Nobody (optional for everyone)</option><option value="admins">Finance leads</option><option value="leads">Finance leads and managers</option><option value="all">Everyone</option></select>
                    : type === 'state' ? <select value={f[k] || ''} onChange={(e) => setF({ ...f, [k]: e.target.value })}><option value="">Not set</option>{Object.entries(data.states).map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}</select>
                    : <input type={type === 'number' ? 'number' : type === 'email' ? 'email' : 'text'} value={f[k] || ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} step={type === 'number' ? 'any' : undefined} />}
                  {hint && <small className="muted">{hint}</small>}
                </label>))}
            </fieldset>))}
          {err && <div className="note bad" role="alert">{err}</div>}
          <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
        </form>
      )}
      <AiPanel />
    </>
  );
}

export function Activity() {
  const [action, setAction] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(text), 300); return () => clearTimeout(t); }, [text]);
  const { data, error, loading, reload } = useApi(`/admin/audit?action=${encodeURIComponent(action)}&q=${encodeURIComponent(q)}`);
  return (
    <>
      <PageHead title="Activity log">Who did what, and when. Sign ins, approvals, payments, messages, imports, document views and changes to access or settings. Entries cannot be edited or deleted.</PageHead>
      <div className="row" style={{ marginBottom: 18 }}>
        <select style={{ maxWidth: 240 }} aria-label="Type of activity" value={action} onChange={(e) => setAction(e.target.value)}><option value="">All activity</option>{(data?.actions || []).map((a) => <option key={a} value={a}>{a.replace(/_/g, ' ')}</option>)}</select>
        <input style={{ maxWidth: 280 }} placeholder="Search person or detail" aria-label="Search activity" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {loading && !data && <Spinner />}
      {error && <ErrorNote error={error} retry={reload} />}
      {data && !data.rows.length && <Empty>Nothing matches.</Empty>}
      {data && data.rows.length > 0 && (
        <div className="scroll"><table>
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th><th>From</th></tr></thead>
          <tbody>{data.rows.map((r) => (
            <tr key={r.id}><td className="small nowrap">{fmtTime(r.at)}</td><td>{r.user_name || <span className="muted">Not signed in</span>}</td>
              <td><span className={`badge ${/failed|locked|reversed|blocked|reset/.test(r.action) ? 'bad' : 'steel'}`}>{r.action.replace(/_/g, ' ')}</span></td>
              <td className="small">{r.entity && <span className="muted">{r.entity}{r.entity_id ? ` ${r.entity_id}` : ''}: </span>}{r.detail}</td><td className="small muted">{r.ip}</td></tr>))}</tbody>
        </table></div>
      )}
    </>
  );
}
