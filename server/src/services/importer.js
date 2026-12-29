import { all, get, run, tx, periodNow } from '../db.js';

export async function checkRows(rows) {
  const projects = await all('SELECT id, name, rate_per_day FROM projects');
  const byName = new Map(projects.map((p) => [p.name.toLowerCase(), p]));
  const people = new Map((await all('SELECT id, name FROM resources')).map((r) => [r.name.toLowerCase(), r]));
  const seen = new Set();
  return await Promise.all(rows.slice(0, 500).map(async (raw, i) => {
    const row = { line: i + 2, person: String(raw.person || '').trim(), project: String(raw.project || '').trim(), month: String(raw.month || '').trim(), days: Number(raw.days), rate: raw.rate === '' || raw.rate == null ? null : Number(raw.rate) };
    const errors = [];
    const notes = [];
    const p = byName.get(row.project.toLowerCase());
    if (!row.person || row.person.length > 80) errors.push('The person name is missing or too long.');
    if (!p) errors.push(`There is no project called "${row.project}".`);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month)) errors.push('The month must look like 2026-09.');
    else if (row.month > periodNow()) errors.push('That month has not started yet.');
    if (!Number.isFinite(row.days) || row.days <= 0 || row.days > 31) errors.push('Days must be a number between 0 and 31.');
    if (row.rate !== null && (!Number.isFinite(row.rate) || row.rate <= 0)) errors.push('The rate must be a positive number, or left empty.');
    let status = errors.length ? 'error' : 'ok';
    if (!errors.length) {
      const key = `${row.person.toLowerCase()}|${p.id}|${row.month}`;
      const person = people.get(row.person.toLowerCase());
      const exists = person && (await get(
        'SELECT 1 AS x FROM billing_records WHERE resource_id = ? AND project_id = ? AND period = ?',
        [person.id, p.id, row.month]
      ));
      if (exists || seen.has(key)) { status = 'skip'; notes.push('This person already has a line for this project and month.'); }
      seen.add(key);
      if (!person) notes.push('A new person will be added.');
      const rate = row.rate ?? p.rate_per_day;
      if (Math.abs(rate - p.rate_per_day) > p.rate_per_day * 0.03 && status === 'ok') { status = 'warning'; notes.push(`The rate differs from the contract rate of ${p.rate_per_day}.`); }
      row.rate = rate;
      row.project_id = p.id;
    }
    return { ...row, status, messages: [...errors, ...notes] };
  }));
}

export async function commitRows(rows) {
  const checked = (await checkRows(rows)).filter((r) => r.status === 'ok' || r.status === 'warning');
  return await tx(async () => {
    let added = 0;
    let people = 0;
    for (const r of checked) {
      let person = await get('SELECT id FROM resources WHERE lower(name) = lower(?)', [r.person]);
      if (!person) { person = { id: (await run('INSERT INTO resources (name, title) VALUES (?,?)', [r.person, 'Imported'])).id }; people += 1; }
      await run(
        'INSERT INTO billing_records (resource_id, project_id, period, billable_days, rate) VALUES (?,?,?,?,?)',
        [person.id, r.project_id, r.month, r.days, r.rate]
      );
      added += 1;
    }
    return { added, people };
  });
}
