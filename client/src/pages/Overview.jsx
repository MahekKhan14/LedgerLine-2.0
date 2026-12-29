import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, fmtDate, fmtTime, inr, inrShort, monthLabel, useApi } from '../api.js';
import { ErrorNote, PageHead, Spinner, TaskBadge, useAuth, useToast } from '../ui.jsx';

const SEG = {
  unbilled: ['s-unbilled', '/leakage'], raised: ['s-raised', '/invoices?status=raised'], approved: ['s-approved', '/invoices?status=approved'],
  sent: ['s-sent', '/invoices?status=sent'], late: ['s-late', '/invoices?status=late'],
};

function Pipeline({ pipeline }) {
  const nav = useNavigate();
  const total = pipeline.reduce((s, p) => s + p.amount, 0) || 1;
  return (
    <section className="pipeline" aria-label="Money still to collect">
      <div className="pipe-total"><strong>{inrShort(pipeline.reduce((s, p) => s + p.amount, 0))}</strong><span>still to collect, from work done to cash received</span></div>
      <div className="bar">
        {pipeline.filter((p) => p.amount > 0).map((p) => (
          <button key={p.key} className={SEG[p.key][0]} style={{ flex: `${p.amount / total} 0 0` }} title={`${p.label}: ${inr(p.amount)}`} aria-label={`${p.label}, ${inr(p.amount)}`} onClick={() => nav(SEG[p.key][1])} />
        ))}
      </div>
      <div className="legend">
        {pipeline.map((p) => (
          <button key={p.key} onClick={() => nav(SEG[p.key][1])}>
            <span className="l-amt">{inrShort(p.amount)}</span>
            <span className="l-name"><i className={`sw ${SEG[p.key][0]}`} />{p.label}</span>
            <span className="muted small">{p.count} {p.key === 'unbilled' ? 'items' : 'invoices'}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function MonthChart({ periods }) {
  const W = 520, H = 220, base = 190, top = 24;
  const max = Math.max(...periods.map((p) => p.invoiced + p.unbilled), 1);
  const bw = 64, gap = (W - periods.length * bw) / (periods.length + 1);
  const h = (v) => (v / max) * (base - top);
  return (
    <div>
      <div className="key"><span><i style={{ background: 'var(--petrol)' }} />Invoiced</span><span><i style={{ background: 'var(--bad)' }} />Not invoiced</span></div>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Invoiced and not invoiced work by month">
        <line x1="0" x2={W} y1={base} y2={base} stroke="var(--line)" />
        {periods.map((p, i) => {
          const x = gap + i * (bw + gap);
          return (
            <g key={p.period}>
              <rect x={x} y={base - h(p.invoiced)} width={bw} height={h(p.invoiced)} fill="var(--petrol)" />
              {p.unbilled > 0 && <rect x={x} y={base - h(p.invoiced) - h(p.unbilled)} width={bw} height={h(p.unbilled)} fill="var(--bad)" />}
              <text x={x + bw / 2} y={base - h(p.invoiced + p.unbilled) - 6} textAnchor="middle">{inrShort(p.invoiced + p.unbilled).replace(' crore', ' Cr').replace(' lakh', 'L')}</text>
              <text x={x + bw / 2} y={base + 18} textAnchor="middle">{new Date(`${p.period}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export default function Overview() {
  const { data, error, loading, reload } = useApi('/dashboard');
  const feed = useApi('/activity');
  const user = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const [digest, setDigest] = useState(null);
  const [busy, setBusy] = useState(false);
  const lead = user.role !== 'employee';
  const writeDigest = async () => {
    setBusy(true);
    try { setDigest(await api('/ai/digest')); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  if (loading) return <Spinner />;
  if (error) return <ErrorNote error={error} retry={reload} />;
  const { kpis: k, readiness: r } = data;
  return (
    <>
      <PageHead title="Where the money is" actions={lead && <button className="btn ghost" onClick={writeDigest} disabled={busy}>{busy ? 'Writing' : 'Write the weekly summary'}</button>}>
        Everything that has been worked, billed or is owed, as of today.
      </PageHead>
      {digest && (
        <div className="digest">
          <p>{digest.summary}</p>
          <ul>{digest.actions.map((a) => <li key={a}>{a}</li>)}</ul>
          <p className="muted small" style={{ marginTop: 12 }}>{digest.drafted_by === 'gemini' ? 'Written by Gemini from the figures on this page.' : digest.note || 'Written directly from the figures on this page.'}</p>
        </div>
      )}
      <Pipeline pipeline={data.pipeline} />
      <div className="kpis three">
        <div className="kpi"><div className="v">{inrShort(k.blocked_amount)}</div><div className="t">Held up by late tasks</div><div className="d">{k.overdue_tasks} of {k.open_tasks} open tasks are past their due date.</div></div>
        <div className="kpi"><div className="v">{r.score} out of 100</div><div className="t">{monthLabel(r.period)} close readiness</div><div className="d">{r.parts.invoiced}% invoiced, {r.parts.approved}% approved, {r.parts.on_track}% of tasks on time. Weighted 50, 30 and 20.</div></div>
        <div className="kpi"><div className="v">{inrShort(k.cash_30d)}</div><div className="t">Expected in the next 30 days</div><div className="d">{k.cash_30d_count} invoices, timed by how long each client usually takes to pay. {k.slipped_count > 0 && `${k.slipped_count} more (${inrShort(k.slipped)}) are already later than that.`}</div></div>
        <div className="kpi"><div className="v">{k.duplicates + k.off_rate} to review</div><div className="t">Billing checks</div><div className="d">{k.duplicates} duplicate invoice, {k.off_rate} lines billed off the contract rate. <button className="link" onClick={() => nav('/leakage')}>Open the leakage check</button></div></div>
        <div className="kpi"><div className="v">{inrShort(k.expected_billing)}</div><div className="t">Expected to bill this month</div><div className="d">{k.last_billing ? (Math.abs(k.expected_billing - k.last_billing) / k.last_billing < 0.01 ? `In line with last month (${inrShort(k.last_billing)}), from current allocations.` : `${Math.abs(Math.round(((k.expected_billing - k.last_billing) / k.last_billing) * 100))}% ${k.expected_billing >= k.last_billing ? 'above' : 'below'} last month (${inrShort(k.last_billing)}), from current allocations.`) : 'From current allocations.'}</div></div>
        <div className="kpi"><div className="v">{inrShort(k.idle_cost)}</div><div className="t">Value of idle capacity</div><div className="d">Unallocated time at each person's project rate. <button className="link" onClick={() => nav('/resources')}>See who has spare time</button></div></div>
      </div>
      <div className="section cols">
        <div>
          <h2 className="h2">Needs attention first</h2>
          <p className="sub">Ranked by the amount waiting and how long it has waited.</p>
          <div className="scroll"><table>
            <thead><tr><th>Task</th><th>Owner</th><th className="num">Waiting</th><th className="num">Late by</th><th>Status</th></tr></thead>
            <tbody>{data.attention.map((t) => (
              <tr key={t.id} className="click" onClick={() => nav(lead ? '/team' : '/queue')}>
                <td>{t.title}<div className="muted small">{t.client_name}</div></td><td>{t.owner_name}</td><td className="num">{inr(t.amount_at_stake)}</td>
                <td className="num">{t.days_overdue > 0 ? `${t.days_overdue} days` : `Due ${fmtDate(t.due_date)}`}</td><td><TaskBadge status={t.status} /></td>
              </tr>))}</tbody>
          </table></div>
        </div>
        <div>
          <h2 className="h2">Work billed by month</h2>
          <p className="sub">Red is work that was done but never made it onto an invoice.</p>
          <MonthChart periods={data.periods} />
          <div className="aging"><h2 className="h2" style={{ fontSize: 17 }}>Sent invoices by lateness</h2>
            <ul className="plain">{data.aging.map((a) => <li key={a.label}><span>{a.label} <span className="muted small">({a.count})</span></span><strong>{inr(a.amount)}</strong></li>)}</ul>
          </div>
        </div>
      </div>
      {feed.data?.length > 0 && (
        <div className="section">
          <h2 className="h2">What happened recently</h2>
          <ul className="plain feed">{feed.data.map((e, i) => <li key={i}><span>{e.text}</span><time className="muted small">{fmtTime(e.at)}</time></li>)}</ul>
        </div>
      )}
    </>
  );
}
