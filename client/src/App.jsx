import React, { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, useApi } from './api.js';
import { AuthCtx, ConfigCtx, ConfirmProvider, Drawer, Icon, Spinner, ToastProvider, useConfirm, useToast } from './ui.jsx';
import Overview from './pages/Overview.jsx';
import Queue from './pages/Queue.jsx';
import { Invoices, Billing, Resources, Team } from './pages/Records.jsx';
import { Leakage, Alerts, Ask } from './pages/Insight.jsx';
import Clients from './pages/Clients.jsx';
import Remind from './pages/Remind.jsx';
import Import from './pages/Import.jsx';
import { People, Settings, Activity } from './pages/Admin.jsx';
import { Terms, Privacy } from './pages/Legal.jsx';
import { Projects, Hours, Review, Followups, Reports } from './pages/Delivery.jsx';
import Sync from './pages/Sync.jsx';
import Assistant from './pages/Assistant.jsx';
import Knowledge from './pages/Knowledge.jsx';
import { TwoFactorSetup, TwoFactorPanel } from './pages/TwoFactor.jsx';

const Mark = () => (
  <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#fff" fillOpacity=".14" /><path d="M10 7v18h13" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" /><path d="M15 17h8" stroke="#e0a43a" strokeWidth="3.2" strokeLinecap="round" /></svg>
);
const ROLE_TEXT = { manager: 'Manager', admin: 'Finance lead', employee: 'Employee' };

function Login({ onLogin, pub }) {
  const demoUsers = useApi(pub?.demo ? '/auth/demo-users' : '/auth/public');
  const [f, setF] = useState({ email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState('');
  const [forgot, setForgot] = useState(null); // null, or { email, sent, message }
  const requestReset = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { const r = await api('/auth/forgot', { method: 'POST', body: { email: forgot.email } }); setForgot({ ...forgot, sent: true, message: r.message }); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api('/auth/login', { method: 'POST', body: f });
      if (r.needs_2fa) { setChallenge(r.challenge); setBusy(false); } else onLogin(r);
    } catch (err) { setError(err.message); setBusy(false); }
  };
  const second = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { onLogin(await api('/auth/login/2fa', { method: 'POST', body: { challenge, code } })); } catch (err) { setError(err.message); setBusy(false); if (/took too long|Start again/.test(err.message)) setChallenge(null); }
  };
  const demo = async (id) => {
    setBusy(id); setError(null);
    try { onLogin(await api('/auth/demo-login', { method: 'POST', body: { userId: id } })); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <div className="login">
      <div className="left">
        <div className="brand" style={{ padding: 0 }}><Mark /> Ledgerline</div>
        <div>
          <h1>Know where every rupee of billing stands.</h1>
          <p>Billing, invoicing and resource data in one place, with task reminders that reach people on Teams and email.</p>
        </div>
        <div className="small"><Link to="/terms" className="plain-link">Terms of use</Link><Link to="/privacy" className="plain-link">Privacy policy</Link></div>
      </div>
      <main className="right" id="main">
        <h2>Sign in</h2>
        {challenge ? (
          <form onSubmit={second} noValidate>
            <p>Enter the 6 digit code from your authenticator app. Lost your phone? Use one of your recovery codes.</p>
            <label className="field"><span>Code</span><input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required autoFocus /></label>
            {error && <div className="note bad" role="alert">{error}</div>}
            <div className="row"><button className="btn" disabled={busy || !code}>{busy ? 'Checking…' : 'Sign in'}</button><button type="button" className="btn ghost" onClick={() => { setChallenge(null); setCode(''); setError(null); }}>Back</button></div>
          </form>
        ) : forgot ? (
          <form onSubmit={requestReset} noValidate>
            {forgot.sent ? <div className="note" role="status">{forgot.message}</div> : <>
              <p>Enter your work email. If it belongs to an account, we send a link that lets you choose a new password.</p>
              <label className="field"><span>Work email</span><input type="email" autoComplete="username" value={forgot.email} onChange={(e) => setForgot({ ...forgot, email: e.target.value })} required autoFocus /></label>
              {error && <div className="note bad" role="alert">{error}</div>}
              <div className="row"><button className="btn" disabled={busy || !forgot.email}>{busy ? 'Sending…' : 'Email me a link'}</button></div>
            </>}
            <p style={{ marginTop: 14 }}><button type="button" className="btn ghost sm" onClick={() => { setForgot(null); setError(null); }}>Back to sign in</button></p>
          </form>
        ) : <>
        <form onSubmit={submit} noValidate>
          <label className="field"><span>Work email</span><input type="email" autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required autoFocus /></label>
          <label className="field"><span>Password</span><input type="password" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></label>
          {error && <div className="note bad" role="alert">{error}</div>}
          <button className="btn" disabled={busy || !f.email || !f.password}>{busy === true ? 'Signing in…' : 'Sign in'}</button>
          <p className="muted small" style={{ marginTop: 14 }}><button type="button" className="plain-link" style={{ background: 'none', border: 0, padding: 0, font: 'inherit', cursor: 'pointer', textDecoration: 'underline' }} onClick={() => { setForgot({ email: f.email, sent: false }); setError(null); }}>Forgot your password?</button> Five wrong passwords lock the account for 15 minutes. A reset link unlocks it.</p>
        </form>
        {pub?.demo && (
          <section className="demo-box" aria-label="Demo sign in">
            <span className="demo-flag">Demo data</span>
            <p className="muted small">Every record here is sample data. Pick a person to explore. This shortcut exists only in demo mode and is switched off for real use.</p>
            {demoUsers.data && Array.isArray(demoUsers.data) && demoUsers.data.map((u) => (
              <div key={u.id} className="person">
                <div><strong>{u.name}</strong><div className="muted small">{ROLE_TEXT[u.role]}</div></div>
                <button className="btn ghost sm" disabled={!!busy} onClick={() => demo(u.id)}>{busy === u.id ? 'Signing in…' : 'Continue'}</button>
              </div>))}
          </section>
        )}
        </>}
      </main>
    </div>
  );
}

function MyTeamsPanel() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi('/me/teams');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (fn, ok) => { setBusy(true); try { await fn(); if (ok) toast(ok); reload(); } catch (e) { toast(e.message, 'bad'); } setBusy(false); };
  if (loading) return <Spinner />;
  if (error) return <div className="note bad">{error}</div>;
  return (
    <div>
      <p>By default, Teams reminders go to a shared channel as a short pointer with no amounts. Connect your own Teams to get the full reminder, with the one-click buttons, privately.</p>
      <p className="muted small">In Teams, create a Power Automate workflow that starts with <em>When a Teams webhook request is received</em> and posts the card to you in a chat. Paste the address it gives you here. It is stored encrypted and never shown again.</p>
      <div className="note" role="status" style={{ margin: '12px 0' }}>{data.connected ? 'Your Teams is connected. Reminders for you arrive there.' : 'Not connected. Reminders for you use email, or the shared channel as a pointer.'}</div>
      <label className="field"><span>{data.connected ? 'Replace the webhook address' : 'Webhook address'}</span><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…logic.azure.com/…" autoComplete="off" spellCheck="false" /></label>
      <div className="row">
        <button className="btn sm" disabled={busy || !url.trim()} onClick={() => act(async () => { await api('/me/teams', { method: 'PUT', body: { url } }); setUrl(''); }, 'Teams connected.')}>Save</button>
        {data.connected && <button className="btn ghost sm" disabled={busy} onClick={() => act(() => api('/me/teams/test', { method: 'POST' }), 'Test message sent. Check Teams.')}>Send a test message</button>}
        {data.connected && <button className="btn ghost sm" disabled={busy} onClick={() => act(() => api('/me/teams', { method: 'DELETE' }), 'Teams disconnected.')}>Disconnect</button>}
      </div>
    </div>
  );
}

function ResetPassword({ pub }) {
  const token = new URLSearchParams(useLocation().search).get('token') || '';
  const [valid, setValid] = useState(null);
  const [f, setF] = useState({ next: '', again: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  useEffect(() => { api(`/auth/reset-check?token=${encodeURIComponent(token)}`).then((r) => setValid(!!r.valid)).catch(() => setValid(false)); }, [token]);
  const submit = async (e) => {
    e.preventDefault(); setError(null);
    if (f.next !== f.again) return setError('The two passwords do not match.');
    setBusy(true);
    try { await api('/auth/reset-password', { method: 'POST', body: { token, password: f.next } }); setDone(true); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <div className="login">
      <div className="left">
        <div className="brand" style={{ padding: 0 }}><Mark /> Ledgerline</div>
        <div><h1>Choose a new password.</h1><p>The link works once and expires 30 minutes after it was sent.</p></div>
        <div className="small"><Link to="/terms" className="plain-link">Terms of use</Link><Link to="/privacy" className="plain-link">Privacy policy</Link></div>
      </div>
      <main className="right" id="main">
        <h2>Reset your password</h2>
        {valid === null ? <Spinner /> : done ? (
          <><div className="note" role="status">Your password has been changed. Every session that was open has been signed out.</div><p style={{ marginTop: 14 }}><Link className="btn" to="/">Go to sign in</Link></p></>
        ) : !valid ? (
          <><div className="note bad" role="alert">This reset link has expired or was already used.</div><p style={{ marginTop: 14 }}><Link className="btn ghost" to="/">Back to sign in to request a new one</Link></p></>
        ) : (
          <form onSubmit={submit} noValidate>
            <label className="field"><span>New password</span><input type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required autoFocus /></label>
            <label className="field"><span>Type it again</span><input type="password" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} required /></label>
            <p className="muted small">At least 12 characters, mixing at least three of: lower case, upper case, numbers and symbols. Avoid your name and common passwords.</p>
            {error && <div className="note bad" role="alert">{error}</div>}
            <button className="btn" disabled={busy || !f.next || !f.again}>{busy ? 'Saving…' : 'Save new password'}</button>
          </form>
        )}
      </main>
    </div>
  );
}

function PasswordForm({ onDone, forced, onCancel }) {
  const [f, setF] = useState({ current: '', next: '', again: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault(); setError(null);
    if (f.next !== f.again) return setError('The two new passwords do not match.');
    setBusy(true);
    try { onDone(await api('/auth/change-password', { method: 'POST', body: { current: f.current, next: f.next } })); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <form onSubmit={submit}>
      <label className="field"><span>{forced ? 'One-time password you were given' : 'Current password'}</span><input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required data-autofocus /></label>
      <label className="field"><span>New password</span><input type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required minLength={12} aria-describedby="pw-rules" /></label>
      <label className="field"><span>New password again</span><input type="password" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} required /></label>
      <p id="pw-rules" className="muted small">At least 12 characters, mixing three of: lower case, upper case, numbers and symbols. Do not reuse a password from elsewhere. Changing it signs you out on other devices.</p>
      {error && <div className="note bad" role="alert">{error}</div>}
      <div className="row"><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>{onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}</div>
    </form>
  );
}

function Gate({ title, children, onSignOut }) {
  return (
    <div className="gate"><main className="gate-card" id="main"><div className="brand dark"><Mark /> Ledgerline</div><h1>{title}</h1>{children}<p className="small" style={{ marginTop: 18 }}><button className="link" onClick={onSignOut}>Sign out</button></p></main></div>
  );
}

function ConsentGate({ pub, onDone, onSignOut }) {
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const accept = async () => {
    setBusy(true); setError(null);
    try { onDone(await api('/auth/consent', { method: 'POST', body: { version: pub.legal_version } })); } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <Gate title="Before you start" onSignOut={onSignOut}>
      <p>Please read how Ledgerline works with your data and what is expected of you. You will be asked again only if these documents change in a way that matters.</p>
      <ul className="gate-links"><li><a href="/terms" target="_blank" rel="noopener">Terms of use <span className="muted small">(opens in a new tab)</span></a></li><li><a href="/privacy" target="_blank" rel="noopener">Privacy policy <span className="muted small">(opens in a new tab)</span></a></li></ul>
      <label className="check"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><span>I have read the Terms of use and Privacy policy and I accept them.</span></label>
      {error && <div className="note bad" role="alert">{error}</div>}
      <button className="btn" style={{ marginTop: 16 }} disabled={!agree || busy} onClick={accept}>{busy ? 'Saving…' : 'Continue'}</button>
    </Gate>
  );
}

function Layout({ user, config, pub, onSignOut, onUser }) {
  const lead = user.role !== 'employee';
  const admin = user.role === 'admin';
  const confirm = useConfirm();
  const loc = useLocation();
  const [menu, setMenu] = useState(false);
  const [pw, setPw] = useState(false);
  const [tf, setTf] = useState(false);
  const [tm, setTm] = useState(false);
  useEffect(() => { setMenu(false); }, [loc.pathname]);
  const groups = [
    [null, [lead && ['/', 'overview', 'Overview'], ['/queue', 'queue', 'My queue'], lead && ['/team', 'team', 'Team'], ['/invoices', 'invoices', lead ? 'Invoices' : 'My invoices'], lead && ['/clients', 'clients', 'Clients'], lead && ['/billing', 'billing', 'Billing'], lead && ['/resources', 'resources', 'Resources'], lead && ['/leakage', 'radar', 'Leakage check'], lead && ['/remind', 'remind', 'Send reminders'], lead && ['/alerts', 'alerts', 'Alerts'], lead && ['/import', 'import', 'Import data'], lead && ['/ask', 'ask', 'Ask your data'], ['/assistant', 'ask', 'Assistant'], lead && ['/knowledge', 'log', 'Knowledge']]],
    lead && ['Delivery and hours', [['/projects', 'projects', 'Projects'], ['/hours', 'hours', 'Hours and capacity'], ['/review', 'review', 'Billing review'], ['/followups', 'followups', 'Follow-ups and blockers'], ['/reports', 'reports', 'Management report']]],
    admin && ['Administration', [['/people', 'people', 'People and access'], ['/sync', 'sync', 'Data sync'], ['/settings', 'settings', 'Settings'], ['/activity', 'log', 'Activity log']]],
  ].filter(Boolean);
  const state = (on) => (on ? 'Connected' : 'Not connected');
  // "Working" only after a real test call succeeded. A key being present proves nothing.
  const aiState = (c) => (!c.ai?.configured ? 'Not set up' : !c.ai.last_test ? 'Key set, not tested' : c.ai.last_test.ok ? 'Working' : 'Failing');
  const reset = async () => {
    if (!(await confirm({ title: 'Reset all demo data?', body: 'Every change made since the last reset will be lost, including payments and settings.', confirmLabel: 'Reset', danger: true }))) return;
    try { await api('/admin/reset', { method: 'POST' }); window.location.reload(); } catch (e) { window.alert(e.message); }
  };
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <aside className={`side ${menu ? 'open' : ''}`}>
        <div className="side-top">
          <Link className="brand" to={lead ? '/' : '/queue'}><Mark /> Ledgerline</Link>
          <button className="menu-btn" aria-expanded={menu} aria-controls="side-body" onClick={() => setMenu(!menu)}><Icon name={menu ? 'close' : 'menu'} />Menu</button>
        </div>
        <div id="side-body" className="side-body">
          {groups.map(([title, items]) => (
            <nav key={title || 'main'} className="nav" aria-label={title || 'Main'}>
              {title && <div className="nav-title">{title}</div>}
              {items.filter(Boolean).map(([to, icon, label]) => <NavLink key={to} to={to} end={to === '/'}><Icon name={icon} />{label}</NavLink>)}
            </nav>))}
          <div className="side-foot">
            {config.demo && <span className="demo-flag">Demo data</span>}
            {lead && <dl><dt>Teams</dt><dd>{state(config.teams)}</dd><dt>Email</dt><dd>{state(config.email)}</dd><dt>Gemini</dt><dd>{aiState(config)}</dd></dl>}
            <div className="who">{user.name}</div>
            <div>{ROLE_TEXT[user.role]}</div>
            <div className="foot-links"><button className="link" onClick={() => setPw(true)}>Change password</button><button className="link" onClick={() => setTm(true)}>My Teams</button><button className="link" onClick={() => setTf(true)}>Two-factor sign in</button><button className="link" onClick={onSignOut}>Sign out</button></div>
            {admin && config.demo && <div style={{ marginTop: 8 }}><button className="link" onClick={reset}>Reset the demo data</button></div>}
            <div className="legal"><Link to="/terms">Terms</Link><Link to="/privacy">Privacy</Link></div>
          </div>
        </div>
      </aside>
      <main className="main" id="main" tabIndex={-1}>
        <Routes>
          <Route path="/" element={lead ? <Overview /> : <Navigate to="/queue" replace />} />
          <Route path="/queue" element={<Queue />} />
          <Route path="/invoices" element={<Invoices />} />
          <Route path="/assistant" element={<Assistant />} />
          {lead && <>
            <Route path="/team" element={<Team />} /><Route path="/clients" element={<Clients />} /><Route path="/remind" element={<Remind />} /><Route path="/import" element={<Import />} />
            <Route path="/billing" element={<Billing />} /><Route path="/resources" element={<Resources />} /><Route path="/leakage" element={<Leakage />} /><Route path="/alerts" element={<Alerts />} /><Route path="/knowledge" element={<Knowledge />} /><Route path="/ask" element={<Ask />} />
            <Route path="/projects" element={<Projects />} /><Route path="/hours" element={<Hours />} /><Route path="/review" element={<Review />} /><Route path="/followups" element={<Followups />} /><Route path="/reports" element={<Reports />} />
          </>}
          {admin && <><Route path="/people" element={<People />} /><Route path="/sync" element={<Sync />} /><Route path="/settings" element={<Settings />} /><Route path="/activity" element={<Activity />} /></>}
          <Route path="*" element={<Navigate to={lead ? '/' : '/queue'} replace />} />
        </Routes>
      </main>
      {tm && <Drawer title="Teams reminders" onClose={() => setTm(false)}><MyTeamsPanel /></Drawer>}
      {tf && <Drawer title="Two-factor sign in" onClose={() => setTf(false)}><TwoFactorPanel user={user} onChanged={onUser} /></Drawer>}
      {pw && <Drawer title="Change password" onClose={() => setPw(false)}><PasswordForm onCancel={() => setPw(false)} onDone={(u) => { onUser(u); setPw(false); }} /></Drawer>}
    </div>
  );
}

function Authenticated({ user, pub, onUser, onSignOut }) {
  const config = useApi('/config');
  if (config.loading && !config.data) return <Spinner />;
  return (
    <ConfigCtx.Provider value={config.data || {}}>
      <AuthCtx.Provider value={user}>
        <ToastProvider><ConfirmProvider><Layout user={user} config={config.data || {}} pub={pub} onSignOut={onSignOut} onUser={onUser} /></ConfirmProvider></ToastProvider>
      </AuthCtx.Provider>
    </ConfigCtx.Provider>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const [pub, setPub] = useState(null);
  const nav = useNavigate();
  const refresh = useCallback(() => api('/auth/me').then(setUser).catch(() => setUser(null)), []);
  useEffect(() => {
    api('/auth/public').then(setPub).catch(() => setPub({}));
    refresh().finally(() => setReady(true));
  }, [refresh]);
  useEffect(() => {
    const off = () => setUser(null);
    window.addEventListener('ledgerline:signout', off);
    window.addEventListener('ledgerline:gate', refresh);
    return () => { window.removeEventListener('ledgerline:signout', off); window.removeEventListener('ledgerline:gate', refresh); };
  }, [refresh]);
  const signOut = async () => { try { await api('/auth/logout', { method: 'POST' }); } catch { /* the session may already be gone */ } setUser(null); nav('/'); };
  if (!ready || !pub) return <Spinner />;
  return (
    <Routes>
      <Route path="/terms" element={<Terms pub={pub} signedIn={!!user} />} />
      <Route path="/privacy" element={<Privacy pub={pub} signedIn={!!user} />} />
      <Route path="/reset-password" element={<ResetPassword pub={pub} />} />
      <Route path="*" element={
        !user ? <Login onLogin={setUser} pub={pub} />
          : user.must_change_password ? <Gate title="Choose a new password" onSignOut={signOut}><p>Your password was set for you by an administrator. Choose your own before you continue.</p><PasswordForm forced onDone={setUser} /></Gate>
          : user.needs_2fa_setup ? <Gate title="Set up two-factor sign in" onSignOut={signOut}><p>Your organisation requires a second step when you sign in. It takes about a minute.</p><TwoFactorSetup onDone={refresh} /></Gate>
          : user.needs_consent ? <ConsentGate pub={pub} onDone={setUser} onSignOut={signOut} />
          : <Authenticated user={user} pub={pub} onUser={setUser} onSignOut={signOut} />
      } />
    </Routes>
  );
}
