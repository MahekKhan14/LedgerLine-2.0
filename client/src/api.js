import { useCallback, useEffect, useState } from 'react';

// Sign in lives in an httpOnly cookie that scripts cannot read, so there is no token to store here.
// The custom header below is required by the server on every request that changes data.
const HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'ledgerline' };

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, { method, headers: HEADERS, credentials: 'same-origin', body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/demo')) window.dispatchEvent(new Event('ledgerline:signout'));
  if (res.status === 403 && (data.code === 'consent_required' || data.code === 'password_change_required' || data.code === 'two_factor_required')) window.dispatchEvent(new Event('ledgerline:gate'));
  if (!res.ok) throw Object.assign(new Error(data.error || 'The request failed. Try again.'), { status: res.status, data });
  return data;
}

export function useApi(path, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const load = useCallback(() => {
    setState((s) => ({ ...s, loading: true, error: null }));
    api(path).then((data) => setState({ data, error: null, loading: false })).catch((error) => setState({ data: null, error, loading: false }));
  }, [path]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [load, ...deps]);
  return { ...state, reload: load };
}

export const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
export const inr2 = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const inrShort = (n) => {
  const v = Number(n) || 0;
  if (Math.abs(v) >= 1e7) return `₹${(v / 1e7).toFixed(2)} crore`;
  if (Math.abs(v) >= 1e5) return `₹${(v / 1e5).toFixed(2)} lakh`;
  return inr(v);
};
export const fmtDate = (s) => (s ? new Date(`${String(s).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
export const fmtTime = (s) => (s ? new Date(`${String(s).replace(' ', 'T')}Z`).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
export const monthLabel = (p) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// Documents open in a new tab straight from the server, using the same sign in cookie.
export const openAudit = (id) => window.open(`/api/invoices/${id}/audit`, '_blank', 'noopener');
export const openDocument = (id) => window.open(`/api/invoices/${id}/document`, '_blank', 'noopener');

export function downloadCsv(filename, columns, rows) {
  // A leading = + - or @ would run as a formula when the file is opened in Excel, so it is neutralised.
  const cell = (v) => { let s = v == null ? '' : String(v); if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [columns.map((c) => cell(c[0])).join(','), ...rows.map((r) => columns.map((c) => cell(typeof c[1] === 'function' ? c[1](r) : r[c[1]])).join(','))];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`\ufeff${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cur = '', quoted = false;
  const src = text.replace(/^\ufeff/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i += 1; row.push(cur); cur = ''; if (row.some((c) => c.trim() !== '')) rows.push(row); row = []; }
    else cur += ch;
  }
  row.push(cur);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, k) => [h, (r[k] ?? '').trim()])));
}
