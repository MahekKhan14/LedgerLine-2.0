import { all, get, run, todayStr, addDays, nowStr } from '../db.js';
import { runFeed } from './engine.js';
import { detectBillingReview, refreshObservations } from './rules.js';

/**
 * Sample source systems for demo mode. The records are derived from the sample company, then loaded through the same
 * mapping, validation, retry and reconciliation pipeline a real system would use. A few records are wrong on purpose.
 */
const slug = (n) => n.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');
const isoWeekday = (s) => { const w = new Date(`${s}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6; };
const weekdaysIn = (a, b) => { const out = []; for (let d = a; d <= b; d = addDays(d, 1)) if (isoWeekday(d)) out.push(d); return out; };
const monthRange = (p, today) => { const first = `${p}-01`; const end = new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5)), 0)).toISOString().slice(0, 10); return [first, end < today ? end : today]; };

export async function loadDemoSources() {
  const today = todayStr();
  const period = today.slice(0, 7);
  const sources = [['PSA', 'Sample project system (demo)'], ['HRMS', 'Sample HR system (demo)'], ['TIME', 'Sample timesheet system (demo)']];
  for (const [code, name] of sources) await run(
    'INSERT IGNORE INTO sync_source (code, name, notes) VALUES (?,?,?)',
    [code, name, 'Sample data generated for the demo. Replace with your real system in Data sync.']
  );
  const feed = async (entity, system, wb = 0) => (await run(
    "INSERT INTO sync_feed (entity, source_system, adapter, mode, enabled, writeback_enabled) VALUES (?,?,'upload','full',1,?)",
    [entity, system, wb]
  )).id;
  const feeds = { customer: await feed('customer', 'PSA'), employee: await feed('employee', 'HRMS'), project: await feed('project', 'PSA', 1), assignment: await feed('assignment', 'PSA'), attendance: await feed('attendance', 'HRMS'), task: await feed('task', 'PSA', 1), timesheet: await feed('timesheet', 'TIME') };

  const clients = await all('SELECT * FROM clients ORDER BY id');
  const users = Object.fromEntries((await all('SELECT id, email FROM users')).map((u) => [u.id, u.email]));
  const projects = await all('SELECT * FROM projects ORDER BY id');
  const people = await all('SELECT * FROM resources ORDER BY id');
  const allocs = await all('SELECT * FROM allocations ORDER BY id');
  const brs = await all(
    'SELECT br.*, i.status AS inv_status FROM billing_records br LEFT JOIN invoices i ON i.id = br.invoice_id ORDER BY br.id'
  );

  // Billing contacts come from the customer system, like everything else about a customer. Example addresses only: nothing is ever sent to them unless SMTP is set up.
  const slug = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const customers = clients.map((c) => ({ id: `C-${c.id}`, name: c.name, state_code: c.state_code, contact_email: `accounts.payable@${slug(c.name)}.example.com`, payment_terms_days: c.payment_terms_days, status: 'active', updated_at: `${today}T06:00:00Z` }));
  customers.push({ id: 'C-BAD1', name: 'Zenith Foods', gstin: 'NOT-A-GSTIN', state_code: '29', payment_terms_days: 30 }); // fails validation on purpose
  const employees = people.map((r) => ({ id: `E-${r.id}`, name: r.name, email: `${slug(r.name)}@example.com`, title: r.title, department: 'Delivery', status: 'active' }));
  employees.push({ ...employees[0] }); // the same id twice in one file: reported as a warning
  const projRows = projects.map((p) => ({
    id: `P-${p.id}`, customer_id: `C-${p.client_id}`, name: p.name, billing_type: p.billing_type, rate_per_day: p.rate_per_day, owner_email: users[p.owner_id],
    status: p.id === 8 ? 'On Hold' : 'active', start_date: addDays(today, -420), end_date: p.id === 4 ? addDays(today, 25) : addDays(today, 170),
  }));
  const rateFor = (r) => (r.name === 'Tara Bose' ? null : null);
  const assigns = allocs.map((a) => ({ id: `A-${a.id}`, employee_id: `E-${a.resource_id}`, project_id: `P-${a.project_id}`, start_date: a.start_date, end_date: a.end_date, allocation_pct: a.billable_pct, billable_pct: 100, rate_per_day: rateFor(a) }));

  // ---- attendance: one company holiday this month, a few leaves, and one leave that conflicts with logged hours
  const hol = (() => { let d = `${period}-15`; while (!isoWeekday(d)) d = addDays(d, -1); return d; })();
  const attendance = [];
  let n = 0;
  const wdThisMonth = weekdaysIn(`${period}-01`, today).filter((d) => d !== hol);
  // The scenarios below need days that are old enough to matter. Early in a month there are too few weekdays, so they fall back to a rolling
  // window that reaches into last month (where every person already has approved hours), and the demo looks the same on every date.
  const rolling = weekdaysIn(addDays(today, -40), addDays(today, -10));
  const pick = (i) => wdThisMonth[i] || rolling[Math.max(0, rolling.length - 1 - i)];
  if (hol <= addDays(today, 40)) for (const e of employees.slice(0, people.length)) attendance.push({ id: `L-${++n}`, employee_id: e.id, work_date: hol, kind: 'Public holiday' });
  const leaveOf = (name, offset, kind = 'sick') => { const e = people.find((r) => r.name === name); const d = pick(offset); if (e && d) { attendance.push({ id: `L-${++n}`, employee_id: `E-${e.id}`, work_date: d, kind, reason: 'not stored' }); return d; } return null; };
  leaveOf('Neha Joshi', 1); leaveOf('Neha Joshi', 2, 'casual'); leaveOf('Rohan Das', 3, 'earned'); leaveOf('Sameer Khan', 4, 'sick');
  const conflictDay = leaveOf('Isha Kapoor', 5, 'sick'); // she also logs hours on this day below
  const upcoming = (() => { let d = addDays(today, 3); while (!isoWeekday(d)) d = addDays(d, 1); return d; })();
  attendance.push({ id: `L-${++n}`, employee_id: `E-${people.find((r) => r.name === 'Harsh Vora')?.id}`, work_date: upcoming, kind: 'leave' });

  // ---- tasks and milestones
  const T = (pid, key, title, status, off, ms = 0, who = null) => ({ id: `T-${pid}-${key}`, project_id: `P-${pid}`, title, status, due_date: addDays(today, off), is_milestone: ms, assignee_id: who });
  const lead = (pid) => { const a = allocs.find((x) => x.project_id === pid); return a ? `E-${a.resource_id}` : null; };
  const tasks = [
    T(1, 'a', 'Checkout flow', 'in_progress', 5, 0, lead(1)), T(1, 'b', 'Payment gateway', 'done', -14, 0, lead(1)), T(1, 'c', 'Load test', 'blocked', -3, 0, lead(1)), T(1, 'd', 'Beta release', 'todo', 12, 1),
    T(2, 'a', 'Data model sign-off', 'todo', -2, 0, lead(2)), T(2, 'b', 'Refund report', 'in_progress', 9, 0, lead(2)), T(2, 'c', 'Dashboard v1', 'done', -20, 1),
    T(3, 'a', 'Data export', 'blocked', -4, 0, lead(3)), T(3, 'b', 'Access review', 'in_progress', 3, 0, lead(3)), T(3, 'c', 'UAT sign-off', 'todo', -6, 1),
    T(4, 'a', 'Device onboarding', 'done', -10, 0, lead(4)), T(4, 'b', 'Route optimisation', 'in_progress', 10, 0, lead(4)), T(4, 'c', 'Go-live', 'todo', 25, 1),
    T(5, 'a', 'Sensor integration', 'todo', -9, 0, lead(5)), T(5, 'b', 'Alert tuning', 'todo', -5, 0, lead(5)), T(5, 'c', 'Runbook', 'todo', -2, 0, lead(5)), T(5, 'd', 'Phase 2 kickoff', 'todo', 30, 1),
    T(6, 'a', 'Month-end report pack', 'in_progress', 2, 0, lead(6)), T(6, 'b', 'Reconciliation view', 'todo', 8, 0, lead(6)), T(6, 'c', 'Audit demo', 'todo', 15, 1),
    T(7, 'a', 'Cutover plan', 'done', -7, 0, lead(7)), T(7, 'b', 'Parallel run', 'in_progress', 4, 0, lead(7)), T(7, 'c', 'Cutover', 'todo', 20, 1),
    T(8, 'a', 'Network scan', 'done', -30, 0, lead(8)), T(8, 'b', 'Findings report', 'todo', -12, 0, lead(8)),
  ];

  // ---- timesheets: daily lines that add up to the billing lines already on the books
  const sheets = [];
  let tn = 0;
  const byEmp = new Map();
  for (const b of brs) { const k = `${b.resource_id}|${b.period}`; if (!byEmp.has(k)) byEmp.set(k, []); byEmp.get(k).push(b); }
  const [firstInv] = brs.filter((b) => b.invoice_id && b.inv_status === 'sent');
  for (const [key, lines] of byEmp) {
    const [rid, p] = key.split('|');
    const [a, b] = monthRange(p, today);
    const days = weekdaysIn(a, b);
    if (!days.length) continue;
    const totalDays = lines.reduce((s, l) => s + l.billable_days, 0);
    let cursor = 0;
    for (const l of lines) {
      let hours = l.billable_days * 8;
      if (firstInv && l.id === firstInv.id) hours += 8; // a day added at the source after the invoice went out
      const share = Math.max(1, Math.min(days.length - cursor, Math.round((days.length * l.billable_days) / Math.max(totalDays, days.length))));
      const slice = days.slice(cursor, cursor + share);
      cursor += share;
      let left = hours;
      slice.forEach((d, i) => {
        const h = i === slice.length - 1 ? Math.round(left * 100) / 100 : Math.round((hours / slice.length) * 100) / 100;
        left -= h;
        sheets.push({ id: `T${++tn}`, employee_id: `E-${rid}`, project_id: `P-${l.project_id}`, work_date: d, hours: h, billable: 1, approval: 'approved' });
      });
    }
  }
  // current month: daily hours up to today, newer weeks still waiting for approval
  const asgByEmp = new Map();
  for (const a of assigns) { if (!asgByEmp.has(a.employee_id)) asgByEmp.set(a.employee_id, []); asgByEmp.get(a.employee_id).push(a); }
  const leaveSet = new Set(attendance.filter((x) => ['leave', 'sick', 'casual', 'earned'].includes(String(x.kind).toLowerCase()) || /holiday/i.test(x.kind)).map((x) => `${x.employee_id}|${x.work_date}`));
  const isha = people.find((r) => r.name === 'Isha Kapoor');
  for (const [emp, list] of asgByEmp) {
    for (const d of wdThisMonth.concat(hol <= today ? [] : [])) {
      if (leaveSet.has(`${emp}|${d}`) && !(isha && emp === `E-${isha.id}` && d === conflictDay)) continue;
      for (const a of list) {
        const h = Math.round((8 * a.allocation_pct) / 100 * 100) / 100;
        if (!h) continue;
        const age = (Date.parse(today) - Date.parse(d)) / 86400000;
        sheets.push({ id: `T${++tn}`, employee_id: emp, project_id: a.project_id, work_date: d, hours: h, billable: a.project_id === 'P-8' ? 1 : 1, approval: age > 14 ? 'approved' : age > 7 ? (tn % 7 === 0 ? 'draft' : 'approved') : 'submitted' });
      }
    }
  }
  // Early in the month nothing this month is old enough to be overdue for approval, so keep that case alive with late timesheets from last month.
  if (!sheets.some((x) => ['draft', 'submitted'].includes(x.approval) && x.work_date < addDays(today, -7) && x.work_date >= addDays(today, -62))) {
    const ritu = people.find((r) => r.name === 'Ritu Agarwal');
    if (ritu) for (const d of rolling.slice(-3)) sheets.push({ id: `T${++tn}`, employee_id: `E-${ritu.id}`, project_id: 'P-5', work_date: d, hours: 8, billable: 1, approval: 'submitted' });
  }
  const harsh = people.find((r) => r.name === 'Harsh Vora');
  if (harsh && wdThisMonth[8]) sheets.push({ id: `T${++tn}`, employee_id: `E-${harsh.id}`, project_id: 'P-4', work_date: wdThisMonth[8], hours: 7, billable: 1, approval: 'approved', task_id: 'T-4-b' });
  const aditya = people.find((r) => r.name === 'Aditya Rao');
  if (aditya) { const p1 = addDays(`${period}-01`, -3).slice(0, 7); const d = weekdaysIn(`${p1}-05`, `${p1}-12`)[0]; if (d) sheets.push({ id: `T${++tn}`, employee_id: `E-${aditya.id}`, project_id: 'P-4', work_date: d, hours: 8, billable: 1, approval: 'approved' }); }
  sheets.push({ id: 'T-NEWPROJ-1', employee_id: `E-${people[0].id}`, project_id: 'P-NEW', work_date: wdThisMonth[0] || today, hours: 6, billable: 1, approval: 'submitted' }); // its project has not arrived yet: retried later

  const load = async (entity, records, control) => await runFeed(feeds[entity], { trigger: 'upload', uploaded: { records, control } });
  await load('customer', customers, { count: customers.length });
  await load('employee', employees);
  await load('project', projRows, { count: projRows.length });
  await load('assignment', assigns);
  await load('attendance', attendance);
  await load('task', tasks);
  await load('timesheet', sheets, { count: sheets.length });

  // ---- application-only information, kept apart from the source records
  const ref = (sys, entity, id) => `${sys}:${entity}:${id}`;
  const p = (pid) => ref('PSA', 'project', `P-${pid}`);
  await run(
    'INSERT INTO app_blocker (ref, reason, severity, raised_by) VALUES (?,?,?,?)',
    [ref('PSA', 'task', 'T-3-a'), 'Client has not shared the data dump needed for the export. Waiting on their IT team.', 'high', 1]
  );
  await run(
    'INSERT INTO app_blocker (ref, reason, severity, raised_by) VALUES (?,?,?,?)',
    [ref('PSA', 'task', 'T-1-c'), 'Test environment is shared with another team until Friday.', 'medium', 1]
  );
  await run(
    'INSERT INTO app_followup (ref, title, owner_id, due_date, created_by) VALUES (?,?,?,?,?)',
    [p(5), 'Ask the client sponsor to confirm the Phase 2 scope before we plan resources', 3, addDays(today, -2), 1]
  );
  await run(
    'INSERT INTO app_followup (ref, title, owner_id, due_date, created_by) VALUES (?,?,?,?,?)',
    [p(3), 'Escalate the data dump request to the client programme manager', 5, addDays(today, 2), 1]
  );
  await run(
    'INSERT INTO app_followup (ref, title, owner_id, due_date, created_by) VALUES (?,?,?,?,?)',
    [p(6), 'Confirm the audit demo date with the bank', 4, addDays(today, 6), 2]
  );
  await run(
    'INSERT INTO app_flag (ref, flag, set_by) VALUES (?,?,?)',
    [p(5), 'watch', 1]
  );
  await run(
    'INSERT INTO app_flag (ref, flag, set_by) VALUES (?,?,?)',
    [p(3), 'client_sensitive', 2]
  );
  await run(
    'INSERT INTO app_comment (ref, body, author_id, created_at) VALUES (?,?,?,?)',
    [p(1), 'Client asked for a weekly status call on Thursdays. Checkout flow is the priority before the beta.', 1, nowStr()]
  );
  await run(
    'INSERT INTO app_comment (ref, body, author_id, created_at) VALUES (?,?,?,?)',
    [ref('PSA', 'task', 'T-5-a'), 'Vendor delayed the sensor SDK. Raised with their account manager.', 3, nowStr()]
  );
  await detectBillingReview();
  await refreshObservations();
}
