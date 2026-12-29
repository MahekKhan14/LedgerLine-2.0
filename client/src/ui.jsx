import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';

const ICONS = {
  overview: 'M4 20V11M10 20V5M16 20v-6M3 20h18',
  queue: 'M5 6h14M5 12h14M5 18h9',
  team: 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M17 11a3 3 0 100-6M21 20c0-2.8-1.7-5-4-5.7',
  invoices: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7',
  billing: 'M4 6h16v12H4zM4 10h16M8 15h3',
  resources: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4.4 3.6-8 8-8s8 3.6 8 8',
  radar: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7a5 5 0 100 10 5 5 0 000-10zM12 12l6-6',
  alerts: 'M6 17v-6a6 6 0 1112 0v6l2 2H4zM10 21h4',
  ask: 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5',
  clients: 'M4 20V8l8-4 8 4v12M9 20v-6h6v6',
  remind: 'M4 12l16-8-6 16-3-7z',
  import: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  close: 'M6 6l12 12M18 6L6 18',
  menu: 'M4 7h16M4 12h16M4 17h16',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12l2-1-1-3-2 .5-1.5-1.5L17 5l-3-1-1 2h-2L10 4 7 5l.5 2.5L6 9l-2-.5-1 3 2 1v2l-2 1 1 3 2-.5L7.5 19 7 21.5l3 1 1-2h2l1 2 3-1-.5-2.5L18 17l2 .5 1-3-2-1z',
  people: 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 8h5M16 12h5M16 16h3',
  log: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  projects: 'M3 7h18v12H3zM8 7V5h8v2M3 12h18',
  hours: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2',
  review: 'M5 4h14v16H5zM9 9l2 2 4-4M9 15h6',
  followups: 'M5 12l4 4 10-10M5 20h14',
  reports: 'M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3',
  sync: 'M4 12a8 8 0 0113-6l3 3M20 4v5h-5M20 12a8 8 0 01-13 6l-3-3M4 20v-5h5',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z',
};
export const Icon = ({ name, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[name]} /></svg>
);

export const Spinner = () => <div className="loading" role="status" aria-live="polite">Loading…</div>;
export const ErrorNote = ({ error, retry }) => (
  <div className="note bad" role="alert">{error?.message || 'Something went wrong.'} {retry && <button className="link" onClick={retry}>Try again</button>}</div>
);
export const Empty = ({ children }) => <div className="empty">{children}</div>;

const INVOICE = { raised: ['Waiting for approval', 'warn'], approved: ['Approved', 'steel'], sent: ['Sent', 'petrol'], paid: ['Paid', 'ok'], late: ['Past due', 'bad'] };
export const InvoiceBadge = ({ status, late }) => {
  const [label, tone] = INVOICE[late ? 'late' : status] || [status, 'steel'];
  return <span className={`badge ${tone}`}>{label}</span>;
};
const TASK = { open: ['Open', 'steel'], blocked: ['Blocked', 'warn'], done: ['Done', 'ok'] };
export const TaskBadge = ({ status }) => { const [l, t] = TASK[status]; return <span className={`badge ${t}`}>{l}</span>; };
export const DeliveryBadge = ({ status }) => (
  <span className={`badge ${status === 'sent' ? 'ok' : status === 'failed' ? 'bad' : 'steel'}`} title={status === 'simulated' ? 'No channel is connected yet, so the message was logged but not delivered.' : undefined}>
    {status === 'sent' ? 'Delivered' : status === 'failed' ? 'Failed' : 'Logged only'}
  </span>
);

export function Segmented({ value, onChange, options, label }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" className={v === value ? 'on' : ''} aria-pressed={v === value} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Moves focus into a dialog, keeps Tab inside it, closes on Escape, and returns focus afterwards. */
function useDialogFocus(ref, onClose) {
  useEffect(() => {
    const node = ref.current;
    const before = document.activeElement;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const first = node?.querySelector('[data-autofocus]') || node?.querySelector(FOCUSABLE) || node;
    first?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
      if (e.key !== 'Tab' || !node) return;
      const items = [...node.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) { e.preventDefault(); return; }
      const [a, z] = [items[0], items[items.length - 1]];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prevOverflow; if (before && document.contains(before)) before.focus(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

export function Drawer({ title, onClose, children, wide }) {
  const ref = useRef(null);
  const titleId = useId();
  useDialogFocus(ref, onClose);
  return (
    <div className="drawer-wrap">
      <div className="scrim" onClick={onClose} aria-hidden="true" />
      <aside ref={ref} tabIndex={-1} className={`drawer ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header><h2 id={titleId}>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button></header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}

const ConfirmCtx = createContext(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);
export function ConfirmProvider({ children }) {
  const [ask, setAsk] = useState(null);
  const confirm = useCallback((opts) => new Promise((resolve) => setAsk({ ...opts, resolve })), []);
  const done = (v) => { ask.resolve(v); setAsk(null); };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      {ask && <ConfirmDialog {...ask} onDone={done} />}
    </ConfirmCtx.Provider>
  );
}
function ConfirmDialog({ title, body, confirmLabel = 'Confirm', danger, onDone }) {
  const ref = useRef(null);
  const id = useId();
  useDialogFocus(ref, () => onDone(false));
  return (
    <div className="drawer-wrap dialog-wrap">
      <div className="scrim" onClick={() => onDone(false)} aria-hidden="true" />
      <div ref={ref} tabIndex={-1} className="dialog" role="alertdialog" aria-modal="true" aria-labelledby={id}>
        <h2 id={id}>{title}</h2>
        <p className="muted" style={{ margin: '8px 0 20px' }}>{body}</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn ghost" data-autofocus onClick={() => onDone(false)}>Cancel</button>
          <button className={`btn ${danger ? 'warn' : ''}`} onClick={() => onDone(true)}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((text, tone = 'ok') => {
    const id = Math.random().toString(36).slice(2);
    setItems((l) => [...l, { id, text, tone }]);
    setTimeout(() => setItems((l) => l.filter((x) => x.id !== id)), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast ${t.tone}`} role={t.tone === 'bad' ? 'alert' : undefined}>{t.text}</div>)}</div>
    </ToastCtx.Provider>
  );
}

export const ConfigCtx = createContext({});
export const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);
export const PageHead = ({ title, children, actions }) => (
  <div className="page-head"><div><h1>{title}</h1>{children && <p>{children}</p>}</div>{actions && <div className="head-actions">{actions}</div>}</div>
);
