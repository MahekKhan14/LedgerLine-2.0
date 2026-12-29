import { all, get, periodNow, todayStr } from '../db.js';
import { listTasks } from './tasks.js';
import { nowDate } from '../clock.js';
const APPLIED = `LEFT JOIN (SELECT invoice_id, SUM(amount + tds_amount) AS applied FROM payments WHERE voided_at IS NULL GROUP BY invoice_id) pay ON pay.invoice_id = i.id`;
// What is still owed on an invoice, on the same ex-GST basis as the invoice amount, after part payments and TDS credits.
const OUT = '(GREATEST(0, i.amount - COALESCE(pay.applied, 0) / (1 + i.gst_rate / 100.0)))';

const n = (v) => Number(v) || 0;
const WORKING_DAYS = 22;
const prevPeriod = (back = 1) => {
  const d = nowDate();
  const p = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1));
  return `${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, '0')}`;
};

export const PROMISE_STATE = `CASE WHEN i.status = 'paid' THEN (CASE WHEN i.paid_on <= pr.promised_on THEN 'kept' ELSE 'paid_late' END)
  WHEN pr.promised_on < today() THEN 'broken' ELSE 'pending' END`;

export async function leakage() {
  const unbilled = await all(
    `SELECT br.id, br.period, br.billable_days, br.rate, ROUND(br.billable_days * br.rate, 2) AS amount,
            r.name AS resource, p.id AS project_id, p.name AS project, c.name AS client,
            (SELECT COUNT(*) FROM invoices i WHERE i.project_id = br.project_id AND i.period = br.period) AS project_invoiced
     FROM billing_records br JOIN resources r ON r.id = br.resource_id JOIN projects p ON p.id = br.project_id JOIN clients c ON c.id = p.client_id
     WHERE br.invoice_id IS NULL AND br.period < ? ORDER BY amount DESC`,
    [periodNow()]
  );
  const missing = new Map();
  const lines = [];
  for (const u of unbilled) {
    if (u.project_invoiced === 0) {
      const k = `${u.project_id}|${u.period}`;
      if (!missing.has(k)) missing.set(k, { type: 'missing_invoice', project_id: u.project_id, project: u.project, client: u.client, period: u.period, amount: 0, resources: [] });
      const g = missing.get(k);
      g.amount += u.amount;
      g.resources.push(`${u.resource} (${u.billable_days} days)`);
    } else {
      lines.push({ type: 'missed_line', project_id: u.project_id, project: u.project, client: u.client, period: u.period, amount: u.amount, resources: [`${u.resource} (${u.billable_days} days)`], resource: u.resource });
    }
  }
  const duplicates = (await all(
    `SELECT i.client_id, i.project_id, i.period, i.amount, COUNT(*) AS copies, GROUP_CONCAT(i.invoice_no SEPARATOR ', ') AS invoice_nos, c.name AS client, p.name AS project
     FROM invoices i JOIN clients c ON c.id = i.client_id JOIN projects p ON p.id = i.project_id
     GROUP BY i.client_id, i.project_id, i.period, i.amount HAVING COUNT(*) > 1`
  )).map((d) => ({ type: 'duplicate', ...d, at_risk: d.amount * (d.copies - 1) }));
  const offRate = (await all(
    `SELECT br.id, br.period, br.rate, p.rate_per_day AS expected, br.billable_days, ROUND(br.billable_days * (br.rate - p.rate_per_day), 2) AS delta, r.name AS resource, p.name AS project, c.name AS client
     FROM billing_records br JOIN projects p ON p.id = br.project_id JOIN clients c ON c.id = p.client_id JOIN resources r ON r.id = br.resource_id
     WHERE p.billing_type = 'TM' AND ABS(br.rate - p.rate_per_day) > p.rate_per_day * 0.03 ORDER BY ABS(br.billable_days * (br.rate - p.rate_per_day)) DESC`
  )).map((o) => ({ type: 'off_rate', ...o }));
  const unbilledList = [...missing.values(), ...lines].sort((a, b) => b.amount - a.amount);
  return {
    unbilled: unbilledList, duplicates, off_rate: offRate,
    totals: { unbilled: unbilledList.reduce((s, x) => s + x.amount, 0), duplicates: duplicates.reduce((s, x) => s + x.at_risk, 0), off_rate_net: offRate.reduce((s, x) => s + x.delta, 0) },
  };
}

export async function readiness() {
  const period = prevPeriod(1);
  const r = await get(
    `SELECT COUNT(*) AS total, COALESCE(SUM(br.invoice_id IS NOT NULL), 0) AS invoiced, COALESCE(SUM(i.status IN ('approved','sent','paid')), 0) AS approved
       FROM billing_records br LEFT JOIN invoices i ON i.id = br.invoice_id WHERE br.period = ?`,
    [period]
  );
  const t = await get(
    `SELECT COUNT(*) AS open_n, COALESCE(SUM(due_date < today()), 0) AS late_n FROM tasks WHERE status <> 'done'`
  );
  const total = n(r.total) || 1;
  const invoicedPct = n(r.invoiced) / total;
  const approvedPct = n(r.approved) / total;
  const onTrack = n(t.open_n) ? 1 - n(t.late_n) / n(t.open_n) : 1;
  return {
    period, score: Math.round(100 * (0.5 * invoicedPct + 0.3 * approvedPct + 0.2 * onTrack)),
    parts: { invoiced: Math.round(invoicedPct * 100), approved: Math.round(approvedPct * 100), on_track: Math.round(onTrack * 100) },
  };
}

export async function capacity() {
  const avgRate = n((await get('SELECT AVG(rate_per_day) AS r FROM projects')).r);
  const rows = await all(
    `SELECT r.id, r.name, r.title, COALESCE(SUM(a.billable_pct), 0) AS allocated, GROUP_CONCAT(CONCAT(p.name, ' ', a.billable_pct, '%') SEPARATOR ', ') AS projects, AVG(p.rate_per_day) AS own_rate
      FROM resources r LEFT JOIN allocations a ON a.resource_id = r.id AND a.end_date >= today() LEFT JOIN projects p ON p.id = a.project_id GROUP BY r.id ORDER BY r.name`
  );
  const lost = await all(
    'SELECT resource_id, SUM(billable_days * rate) AS amount, SUM(billable_days) AS days FROM billing_records WHERE invoice_id IS NULL AND period < ? GROUP BY resource_id',
    [periodNow()]
  );
  const lm = Object.fromEntries(lost.map((l) => [l.resource_id, l]));
  const resources = rows.map((r) => {
    const allocated = n(r.allocated);
    const spare = Math.max(0, 100 - allocated);
    const rate = Math.round(n(r.own_rate) || avgRate);
    return { id: r.id, name: r.name, title: r.title, projects: r.projects, allocated, spare, rate, idle_cost: Math.round((spare / 100) * WORKING_DAYS * rate), unbilled: n(lm[r.id]?.amount), unbilled_days: n(lm[r.id]?.days) };
  });
  const expected = await all(
    `SELECT p.id, p.name AS project, c.name AS client, ROUND(SUM(a.billable_pct / 100.0 * ${WORKING_DAYS} * p.rate_per_day)) AS expected
      FROM allocations a JOIN projects p ON p.id = a.project_id JOIN clients c ON c.id = p.client_id WHERE a.start_date <= today() AND a.end_date >= today() GROUP BY p.id ORDER BY p.name`
  );
  const billed = await all(
    'SELECT project_id, SUM(billable_days * rate) AS amount FROM billing_records WHERE period = ? GROUP BY project_id',
    [prevPeriod(1)]
  );
  const bm = Object.fromEntries(billed.map((b) => [b.project_id, n(b.amount)]));
  const forecast = expected.map((f) => ({ ...f, expected: n(f.expected), last_month: bm[f.id] || 0 }));
  return {
    resources, forecast,
    totals: {
      idle_cost: resources.reduce((s, r) => s + r.idle_cost, 0), expected: forecast.reduce((s, f) => s + f.expected, 0),
      last_month: forecast.reduce((s, f) => s + f.last_month, 0), working_days: WORKING_DAYS, last_period: prevPeriod(1),
    },
  };
}

export async function dashboard() {
  const leak = await leakage();
  const stage = await all(
    `SELECT i.status AS status, COUNT(*) AS n, COALESCE(SUM(${OUT}), 0) AS amount, COALESCE(SUM(i.due_on < today()), 0) AS late_n,
        COALESCE(SUM(CASE WHEN i.due_on < today() THEN ${OUT} ELSE 0 END), 0) AS late_amount FROM invoices i ${APPLIED} GROUP BY i.status`
  );
  const s = Object.fromEntries(stage.map((x) => [x.status, x]));
  const f = (k, field) => n(s[k]?.[field]);
  const paid = await get(
    `SELECT COALESCE(SUM(amount), 0) AS amount, COUNT(*) AS n FROM invoices WHERE status = 'paid' AND paid_on >= DATE_SUB(today(), INTERVAL 90 DAY)`
  );
  const pipeline = [
    { key: 'unbilled', label: 'Worked, not invoiced', amount: leak.totals.unbilled, count: leak.unbilled.length },
    { key: 'raised', label: 'Waiting for approval', amount: f('raised', 'amount'), count: f('raised', 'n') },
    { key: 'approved', label: 'Approved, not sent', amount: f('approved', 'amount'), count: f('approved', 'n') },
    { key: 'sent', label: 'Sent, within terms', amount: f('sent', 'amount') - f('sent', 'late_amount'), count: f('sent', 'n') - f('sent', 'late_n') },
    { key: 'late', label: 'Sent, past due', amount: f('sent', 'late_amount'), count: f('sent', 'late_n') },
  ];
  const periods = await all(
    `SELECT period, SUM(CASE WHEN invoice_id IS NULL THEN billable_days * rate ELSE 0 END) AS unbilled,
        SUM(CASE WHEN invoice_id IS NOT NULL THEN billable_days * rate ELSE 0 END) AS invoiced FROM billing_records GROUP BY period ORDER BY period`
  );
  const aging = await all(
    `SELECT CASE WHEN i.due_on >= today() THEN 0 WHEN DATEDIFF(today(), i.due_on) <= 30 THEN 1 WHEN DATEDIFF(today(), i.due_on) <= 60 THEN 2 ELSE 3 END AS bucket,
        COUNT(*) AS n, SUM(${OUT}) AS amount FROM invoices i ${APPLIED} WHERE i.status = 'sent' GROUP BY bucket ORDER BY bucket`
  );
  const labels = ['Within terms', '1 to 30 days late', '31 to 60 days late', 'Over 60 days late'];
  const cash = await get(
    `SELECT COALESCE(SUM(${OUT}), 0) AS amount, COUNT(*) AS n FROM invoices i ${APPLIED} JOIN clients c ON c.id = i.client_id
        WHERE i.status = 'sent' AND DATE_ADD(i.raised_on, INTERVAL c.avg_days_to_pay DAY) BETWEEN today() AND DATE_ADD(today(), INTERVAL 30 DAY)`
  );
  const slipped = await get(
    `SELECT COALESCE(SUM(${OUT}), 0) AS amount, COUNT(*) AS n FROM invoices i ${APPLIED} JOIN clients c ON c.id = i.client_id
        WHERE i.status = 'sent' AND DATE_ADD(i.raised_on, INTERVAL c.avg_days_to_pay DAY) < today()`
  );
  const tasks = await listTasks();
  const overdue = tasks.filter((t) => t.days_overdue > 0);
  const cap = await capacity();
  return {
    pipeline, paid_90d: paid,
    kpis: {
      blocked_amount: overdue.reduce((a, t) => a + t.amount_at_stake, 0), overdue_tasks: overdue.length, open_tasks: tasks.length,
      leakage: leak.totals.unbilled, duplicates: leak.duplicates.length, off_rate: leak.off_rate.length,
      cash_30d: n(cash.amount), cash_30d_count: n(cash.n), slipped: n(slipped.amount), slipped_count: n(slipped.n),
      expected_billing: cap.totals.expected, last_billing: cap.totals.last_month, idle_cost: cap.totals.idle_cost,
    },
    readiness: await readiness(),
    periods: periods.map((p) => ({ period: p.period, unbilled: n(p.unbilled), invoiced: n(p.invoiced) })),
    aging: aging.map((a) => ({ label: labels[a.bucket], count: n(a.n), amount: n(a.amount) })),
    attention: tasks.slice(0, 6),
  };
}

const KIND = { raise_invoice: 'Raise the invoice', get_approval: 'Get approval', send_invoice: 'Send to the client', chase_payment: 'Collect payment' };
export async function bottlenecks() {
  const tasks = await listTasks();
  const by = (keyFn) => {
    const m = new Map();
    for (const t of tasks) {
      const k = keyFn(t);
      if (!k) continue;
      if (!m.has(k)) m.set(k, { key: k, count: 0, amount: 0, late: 0, days: 0 });
      const g = m.get(k);
      g.count += 1; g.amount += t.amount_at_stake; g.days += t.days_overdue; if (t.days_overdue > 0) g.late += 1;
    }
    return [...m.values()].map((g) => ({ ...g, avg_days_late: g.late ? Math.round(g.days / g.late) : 0 })).sort((a, b) => b.amount - a.amount);
  };
  return {
    by_blocker: by((t) => (t.status === 'blocked' ? t.blocker_reason : null)).map((g) => ({ reason: g.key, count: g.count, amount: g.amount, avg_days_late: g.avg_days_late })),
    by_stage: by((t) => t.kind).map((g) => ({ stage: KIND[g.key], count: g.count, late: g.late, amount: g.amount, avg_days_late: g.avg_days_late })),
  };
}

export async function activity(limit = 10) {
  const hist = (await all(
    `SELECT th.at AS at, th.from_status, th.to_status, th.note, t.title, u.name AS by_name FROM task_history th JOIN tasks t ON t.id = th.task_id
      LEFT JOIN users u ON u.id = th.by_user_id WHERE th.from_status IS NOT NULL ORDER BY th.at DESC LIMIT 25`
  )).map((h) => ({
    at: h.at, kind: 'task',
    text: `${h.title}: ${h.from_status === h.to_status ? 'updated' : h.to_status === 'done' ? 'marked done' : h.to_status === 'blocked' ? 'marked blocked' : `moved from ${h.from_status} to ${h.to_status}`}${h.by_name ? ` by ${h.by_name}` : ''}${h.note && h.to_status !== 'blocked' ? ` (${h.note})` : ''}`,
  }));
  const msgs = (await all(
    `SELECT n.created_at AS at, n.channel, n.status, n.trigger_type, u.name AS to_name, s.name AS by_name, t.title FROM notification_logs n
      JOIN users u ON u.id = n.recipient_user_id LEFT JOIN users s ON s.id = n.by_user_id LEFT JOIN tasks t ON t.id = n.task_id ORDER BY n.created_at DESC LIMIT 25`
  )).map((m) => ({
    at: m.at, kind: 'message',
    text: `${m.trigger_type === 'escalation' ? 'Escalation' : m.by_name || 'A user'} messaged ${m.to_name} on ${m.channel === 'teams' ? 'Teams' : 'email'} about ${m.title || 'a task'}`,
  }));
  return [...hist, ...msgs].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

const ADVICE = {
  A: 'Reliable payer. Standard reminders are enough.',
  B: 'Mostly reliable. A reminder a few days before the due date is enough.',
  C: 'Often late. Start with a firm reminder and call before the due date.',
  D: 'High risk. Confirm payment dates in writing, escalate early, and consider asking for payment before starting new work.',
};
export async function clientsOverview() {
  const rows = await all(
    `SELECT c.id, c.name, c.payment_terms_days AS terms, c.avg_days_to_pay AS avg_days,
        COALESCE(SUM(CASE WHEN i.status IN ('raised','approved','sent') THEN ${OUT} END), 0) AS open_amount,
        COALESCE(SUM(CASE WHEN i.status = 'sent' AND i.due_on < today() THEN ${OUT} END), 0) AS past_due_amount,
        COALESCE(SUM(i.status = 'sent' AND i.due_on < today()), 0) AS past_due_count, COUNT(i.id) AS invoices
      FROM clients c LEFT JOIN invoices i ON i.client_id = c.id ${APPLIED} GROUP BY c.id ORDER BY past_due_amount DESC, c.name`
  );
  const pr = await all(
    `SELECT i.client_id, ${PROMISE_STATE} AS state, COUNT(*) AS n FROM promises pr JOIN invoices i ON i.id = pr.invoice_id GROUP BY i.client_id, state`
  );
  return rows.map((c) => {
    const mine = pr.filter((p) => p.client_id === c.id);
    const count = (...s) => mine.filter((p) => s.includes(p.state)).reduce((a, p) => a + p.n, 0);
    const broken = count('broken', 'paid_late');
    const late = Math.min(40, Math.max(0, c.avg_days - c.terms) * 2);
    const prom = Math.min(36, broken * 12);
    const pd = Math.min(24, n(c.past_due_count) * 6);
    const score = Math.max(0, Math.round(100 - late - prom - pd));
    const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'D';
    return {
      ...c, open_amount: n(c.open_amount), past_due_amount: n(c.past_due_amount), past_due_count: n(c.past_due_count),
      promises: { kept: count('kept'), pending: count('pending'), missed: broken },
      score, grade, advice: ADVICE[grade], loss: { late, promises: prom, past_due: pd },
    };
  });
}
export { todayStr };
