import { nextInvoiceNo } from './services/numbering.js';
const TEMPLATES = [
  ['polite', 'Gentle reminder', 'Quick check: {{task}}', 'Hi {{owner}},\n\nA gentle reminder about "{{task}}" for {{client}} ({{amount}}). It was due {{due_phrase}}.\n{{context_line}}\nCould you update the status when you have a moment?\n\nThanks,\n{{sender}}'],
  ['firm', 'Firm follow up', 'Action needed: {{task}}', 'Hi {{owner}},\n\n"{{task}}" for {{client}} is {{overdue_phrase}} and {{amount}} is waiting on it.\n{{context_line}}\nPlease complete it, or tell me what is blocking it.\n\nRegards,\n{{sender}}'],
  ['urgent', 'Escalation', 'Escalation: {{task}} is {{overdue_phrase}}', 'Hi {{owner}},\n\n{{amount}} for {{client}} is on hold because "{{task}}" is still open ({{overdue_phrase}}).\n{{context_line}}{{blocker_line}}\nThis needs a decision today.\n\n{{sender}}'],
];
const RULES = [
  [1, 'First reminder to the task owner on Teams', 24, 'teams', 'owner', 'polite'],
  [2, 'Follow up to the task owner by email', 24, 'email', 'owner', 'firm'],
  [3, 'Escalate to the manager by email', 48, 'email', 'manager', 'urgent'],
    ];

export async function seedDefaults({ run }, demo = false) {
  const tpl = TEMPLATES;
  for (const t of tpl) await run(
    'INSERT INTO message_templates (code,label,subject,body) VALUES (?,?,?,?)',
    t
  );
  for (const r of RULES) await run(
    'INSERT INTO escalation_rules (step,name,after_hours,channel,recipient,tone) VALUES (?,?,?,?,?,?)',
    r
  );
  const base = { sac_code: '998313', default_gst_rate: '18', invoice_footer: 'This is a computer generated invoice.', retention_years: '8' };
  const sample = demo ? { company_name: 'Ledgerline Demo Services Pvt Ltd (sample)', company_state_code: '29', company_address: 'Sample address, Bengaluru, Karnataka', company_email: 'billing@example.com', bank_details: 'Sample bank, account details are not real', privacy_contact_name: 'Sample privacy contact', privacy_contact_email: 'privacy@example.com' } : {};
  for (const [k, v] of Object.entries({ ...base, ...sample })) await run('INSERT INTO settings (`key`, `value`) VALUES (?,?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)', [k, v]);
}

export async function seedDatabase({ run, exec, tx, get, todayStr }) {
  const ins = async (sql, p) => (await run(sql, p)).id;

  const today = todayStr();
  const now = new Date(`${today}T00:00:00Z`);
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
  const periodOf = (off) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + off, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };
  const periodEnd = (p) => { const [y, m] = p.split('-').map(Number); return ymd(new Date(Date.UTC(y, m, 0))); };
  const monthName = (p) => new Date(`${p}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const earlier = (a, b) => (a < b ? a : b);

  let seed = 20260101;
  const rand = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  await tx(async () => {
    const users = [
      [1, 'Meera Iyer', 'meera.iyer@example.com', 'manager', null, 'teams'],
      [2, 'Arjun Rao', 'arjun.rao@example.com', 'admin', null, 'email'],
      [3, 'Rahul Verma', 'rahul.verma@example.com', 'employee', 1, 'teams'],
      [4, 'Ananya Singh', 'ananya.singh@example.com', 'employee', 1, 'email'],
      [5, 'Kabir Mehta', 'kabir.mehta@example.com', 'employee', 1, 'teams'],
      [6, 'Divya Nair', 'divya.nair@example.com', 'employee', 1, 'teams'],
    ];
    for (const u of users) await ins(
      'INSERT INTO users (id,name,email,role,manager_id,channel_pref) VALUES (?,?,?,?,?,?)',
      u
    );

    const clients = [
      [1, 'Northwind Retail', 30, 34, '27'], [2, 'Helix Pharma', 45, 41, '24'], [3, 'Orbit Logistics', 30, 62, '29'],
      [4, 'Lumen Energy', 30, 29, '07'], [5, 'Kestrel Bank', 60, 58, '27'], [6, 'Vantage Telecom', 45, 47, '33'],
    ];
    for (const c of clients) await ins(
      'INSERT INTO clients (id,name,payment_terms_days,avg_days_to_pay,state_code) VALUES (?,?,?,?,?)',
      c
    );

    const projects = [
      [1, 1, 'Storefront Replatform', 'TM', 4500, 3], [2, 1, 'Order Analytics', 'TM', 5200, 4],
      [3, 2, 'Trial Data Portal', 'TM', 6000, 5], [4, 3, 'Fleet Tracking', 'TM', 4200, 6],
      [5, 4, 'Grid Monitoring', 'TM', 5500, 3], [6, 5, 'Core Banking Reports', 'TM', 6500, 4],
      [7, 6, 'Billing Migration', 'TM', 4800, 5], [8, 6, 'Network Audit Tool', 'TM', 5000, 6],
    ];
    for (const p of projects) await ins(
      'INSERT INTO projects (id,client_id,name,billing_type,rate_per_day,owner_id) VALUES (?,?,?,?,?,?)',
      p
    );
    const proj = Object.fromEntries(projects.map((p) => [p[0], { id: p[0], client: p[1], name: p[2], rate: p[4], owner: p[5] }]));
    const client = Object.fromEntries(clients.map((c) => [c[0], { id: c[0], name: c[1], terms: c[2], avg: c[3] }]));

    const people = [
      ['Isha Kapoor', 'Frontend Engineer', [[1, 100]]], ['Vikram Shah', 'Backend Engineer', [[1, 100]]],
      ['Neha Joshi', 'QA Analyst', [[1, 60], [2, 40]]], ['Rohan Das', 'Data Engineer', [[2, 100]]],
      ['Pooja Menon', 'BI Developer', [[2, 100]]], ['Sameer Khan', 'Data Scientist', [[3, 100]]],
      ['Tara Bose', 'Backend Engineer', [[3, 100]]], ['Aditya Rao', 'Frontend Engineer', [[3, 100]]],
      ['Lakshmi Pillai', 'Business Analyst', [[3, 50]]], ['Harsh Vora', 'Mobile Developer', [[4, 100]]],
      ['Simran Gill', 'Backend Engineer', [[4, 100]]], ['Dev Malhotra', 'QA Analyst', [[4, 100]]],
      ['Ritu Agarwal', 'Data Engineer', [[5, 100]]], ['Yash Trivedi', 'Backend Engineer', [[5, 60], [7, 60]]],
      ['Meghna Roy', 'BI Developer', [[6, 100]]], ['Nikhil Saxena', 'Backend Engineer', [[6, 100]]],
      ['Farah Ali', 'Business Analyst', [[7, 100]]], ['Gaurav Pandey', 'Frontend Engineer', [[8, 100]]],
      ['Kavya Reddy', 'QA Analyst', [[8, 100]]], ['Omkar Patil', 'Solutions Architect', [[5, 30], [8, 30]]],
    ];
    const allocStart = addDays(today, -400);
    const allocEnd = addDays(today, 180);
    const records = [];
    for (const [name, title, allocs] of people) {
      const rid = await ins('INSERT INTO resources (name,title) VALUES (?,?)', [name, title]);
      for (const [pid, pct] of allocs) {
        await ins(
          'INSERT INTO allocations (resource_id,project_id,start_date,end_date,billable_pct) VALUES (?,?,?,?,?)',
          [rid, pid, allocStart, allocEnd, pct]
        );
        for (const off of [-3, -2, -1]) {
          const jitter = [-1, 0, 0, 1][Math.floor(rand() * 4)];
          const days = Math.max(1, Math.round((22 * pct) / 100) + jitter);
          let rate = proj[pid].rate;
          if (name === 'Tara Bose' && off === -2) rate = 6600;
          if (name === 'Nikhil Saxena' && off === -1) rate = 6200;
          records.push({ resource: rid, name, project: pid, period: periodOf(off), days, rate, invoice: null });
        }
      }
    }

    const p2 = periodOf(-2), p1 = periodOf(-1);
    const skipGroup = (r) => r.project === 3 && r.period === p1;
    const skipLine = (r) => (r.name === 'Pooja Menon' && r.period === p2) || (r.name === 'Simran Gill' && r.period === p1);
    const forced = {
      [`${p2}|7`]: 'approved', [`${p2}|5`]: 'raised', [`${p1}|1`]: 'sent', [`${p1}|2`]: 'approved',
      [`${p1}|4`]: 'raised', [`${p1}|5`]: 'raised', [`${p1}|6`]: 'approved', [`${p1}|7`]: 'raised', [`${p1}|8`]: 'sent',
    };
    const groups = new Map();
    for (const r of records) {
      if (skipGroup(r) || skipLine(r)) continue;
      const key = `${r.period}|${r.project}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }

    const invoices = [];
    const raisedOn = (key) => { const [period, pid] = key.split('|'); return addDays(periodEnd(period), 3 + (proj[Number(pid)].id % 3)); };
    const insertInvoice = async (key, lines, duplicate = false) => {
      const [period, pid] = key.split('|');
      const p = proj[Number(pid)];
      const c = client[p.client];
      const amount = lines.reduce((s, l) => s + l.days * l.rate, 0);
      const raised = addDays(periodEnd(period), 3 + (p.id % 3));
      const due = addDays(raised, c.terms);
      let status = forced[key];
      if (!status) status = c.id !== 3 && c.id !== 5 && addDays(raised, c.avg) <= today ? 'paid' : 'sent';
      const approved = status === 'raised' ? null : addDays(raised, 2);
      const sent = status === 'sent' || status === 'paid' ? addDays(raised, 3) : null;
      const paid = status === 'paid' ? earlier(today, addDays(raised, c.avg + (p.id % 5) - 2)) : null;
      const no = await nextInvoiceNo({ run, get }, raised); // consecutive per financial year, oldest first
      const id = await ins(
        'INSERT INTO invoices (invoice_no,client_id,project_id,period,amount,status,raised_on,due_on,approved_on,sent_on,paid_on,owner_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [no, c.id, p.id, period, amount, status, raised, due, approved, sent, paid, p.owner]
      );
      invoices.push({ id, no, amount, status, raised, due, approved, sent, project: p, client: c, period });
      return id;
    };
    for (const [key, lines] of [...groups].sort((a, b) => raisedOn(a[0]).localeCompare(raisedOn(b[0])))) {
      const id = await insertInvoice(key, lines);
      for (const l of lines) l.invoice = id;
      if (key === `${p2}|6`) await insertInvoice(key, lines, true); // an accidental second copy, so the duplicate check has something to find
    }
    for (const r of records) await ins(
      'INSERT INTO billing_records (resource_id,project_id,period,billable_days,rate,invoice_id) VALUES (?,?,?,?,?,?)',
      [r.resource, r.project, r.period, r.days, r.rate, r.invoice]
    );

    const addTask = async (t, blocker) => {
      const created = `${addDays(t.due, -5)} 09:00:00`;
      const id = await ins(
        'INSERT INTO tasks (title,kind,invoice_id,project_id,owner_id,due_date,status,blocker_reason,amount_at_stake,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [t.title, t.kind, t.invoice || null, t.project, t.owner, t.due, blocker ? 'blocked' : 'open', blocker || null, t.amount, created]
      );
      await ins(
        'INSERT INTO task_history (task_id,from_status,to_status,note,at) VALUES (?,?,?,?,?)',
        [id, null, 'open', 'Task created', created]
      );
      if (blocker) await ins(
        'INSERT INTO task_history (task_id,from_status,to_status,note,by_user_id,at) VALUES (?,?,?,?,?,?)',
        [id, 'open', 'blocked', blocker, t.owner, `${addDays(t.due, 1)} 10:30:00`]
      );
    };
    for (const inv of invoices) {
      if (inv.status === 'paid') continue;
      const base = { invoice: inv.id, project: inv.project.id, owner: inv.project.owner, amount: inv.amount };
      let blocker = null;
      if (inv.client.id === 3 && inv.status === 'sent') blocker = 'Waiting on client approval';
      if (inv.period === p1 && inv.project.id === 7) blocker = 'PO missing';
      if (inv.status === 'raised') await addTask(
        { ...base, kind: 'get_approval', title: `Get approval for ${inv.no}`, due: addDays(inv.raised, 5) },
        blocker
      );
      if (inv.status === 'approved') await addTask(
        { ...base, kind: 'send_invoice', title: `Send ${inv.no} to ${inv.client.name}`, due: addDays(inv.approved, 2) },
        blocker
      );
      if (inv.status === 'sent') await addTask(
        { ...base, kind: 'chase_payment', title: `Follow up on payment for ${inv.no}`, due: inv.due },
        blocker
      );
    }
    const leakTotal = records.filter(skipGroup).reduce((s, r) => s + r.days * r.rate, 0);
    await addTask(
      { invoice: null, project: 3, owner: proj[3].owner, kind: 'raise_invoice', title: `Raise ${monthName(p1)} invoice for ${proj[3].name}`, due: addDays(periodEnd(p1), 7), amount: leakTotal },
      null
    );

    const orbit = invoices.filter((i) => i.client.id === 3 && i.status === 'sent');
    const kestrel = invoices.filter((i) => i.client.id === 5 && i.status === 'sent');
    if (orbit[0]) {
      await ins(
        'INSERT INTO promises (invoice_id,promised_on,promised_by,note,created_by,created_at) VALUES (?,?,?,?,?,?)',
        [orbit[0].id, addDays(today, -26), 'Sunil Arora, accounts payable', 'Said the payment run on the 5th would include it', 1, `${addDays(today, -33)} 11:00:00`]
      );
      await ins(
        'INSERT INTO promises (invoice_id,promised_on,promised_by,note,created_by,created_at) VALUES (?,?,?,?,?,?)',
        [orbit[0].id, addDays(today, -11), 'Sunil Arora, accounts payable', 'Asked for a copy of the approved purchase order first', 1, `${addDays(today, -25)} 15:20:00`]
      );
    }
    if (kestrel[0]) await ins(
      'INSERT INTO promises (invoice_id,promised_on,promised_by,note,created_by) VALUES (?,?,?,?,?)',
      [kestrel[0].id, addDays(today, 4), 'Pallavi Desai, finance', 'Payment is with the treasury team for release', 1]
    );

    await seedDefaults({ run }, true);
  });
  return await get(
    'SELECT (SELECT COUNT(*) FROM invoices) AS invoices, (SELECT COUNT(*) FROM billing_records) AS `lines`, (SELECT COUNT(*) FROM tasks) AS tasks'
  );
}
