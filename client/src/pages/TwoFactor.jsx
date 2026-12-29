import React, { useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../ui.jsx';

export function TwoFactorSetup({ onDone }) {
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const start = async () => { setError(null); try { setSetup(await api('/auth/2fa/setup', { method: 'POST' })); } catch (e) { setError(e.message); } };
  const confirm = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { setCodes((await api('/auth/2fa/enable', { method: 'POST', body: { code } })).recovery_codes); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  if (codes) return (
    <div>
      <div className="note warn"><strong>Save these recovery codes now.</strong> Each works once if you lose your phone. They are shown only this time.</div>
      <pre className="otp" style={{ padding: 12, background: '#fff', border: '1px solid var(--line)', borderRadius: 8, columnCount: 2 }}>{codes.join('\n')}</pre>
      <button className="btn" onClick={() => onDone()}>I have saved them</button>
    </div>
  );
  if (!setup) return <div>{error && <div className="note bad" role="alert">{error}</div>}<button className="btn" onClick={start}>Start setup</button></div>;
  return (
    <form onSubmit={confirm}>
      <ol style={{ paddingLeft: 18 }}>
        <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator, Authy or similar).</li>
        <li>Scan this picture, or type the key by hand.</li>
      </ol>
      <div style={{ maxWidth: 200, background: '#fff', padding: 6 }} dangerouslySetInnerHTML={{ __html: setup.qr }} aria-label="QR code for your authenticator app" role="img" />
      <p className="small">Key: <code>{setup.secret}</code></p>
      <label className="field"><span>3. Enter the 6 digit code the app shows</span><input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required /></label>
      {error && <div className="note bad" role="alert">{error}</div>}
      <button className="btn" disabled={busy || !code}>{busy ? 'Checking…' : 'Turn on'}</button>
    </form>
  );
}

export function TwoFactorPanel({ user, onChanged }) {
  const toast = useToast();
  const [pw, setPw] = useState('');
  const [error, setError] = useState(null);
  const refresh = async () => { try { onChanged(await api('/auth/me')); } catch { /* signed out */ } };
  const off = async (e) => { e.preventDefault(); setError(null); try { await api('/auth/2fa/disable', { method: 'POST', body: { password: pw } }); toast('Two-factor sign in is off.'); setPw(''); refresh(); } catch (x) { setError(x.message); } };
  if (user.totp_enabled) return (
    <form onSubmit={off}>
      <p><span className="badge ok">On</span> You are asked for a code from your authenticator app each time you sign in.</p>
      <label className="field"><span>To turn it off, enter your password</span><input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></label>
      {error && <div className="note bad" role="alert">{error}</div>}
      <button className="btn ghost" disabled={!pw}>Turn off</button>
      <p className="muted small">If your organisation requires two-factor sign in, it cannot be turned off here.</p>
    </form>
  );
  return <div><p>Adds a second step when you sign in, so a stolen password alone is not enough.</p><TwoFactorSetup onDone={() => { toast('Two-factor sign in is on.'); refresh(); }} /></div>;
}
