import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, downloadCsv, parseCsv } from '../api.js';
import { ErrorNote, PageHead, useToast } from '../ui.jsx';

const STATUS = { ok: ['Ready', 'ok'], warning: ['Check the rate', 'warn'], skip: ['Skipped', 'steel'], error: ['Fix this line', 'bad'] };

export default function Import() {
  const toast = useToast();
  const fileRef = useRef(null);
  const [rows, setRows] = useState(null);
  const [checked, setChecked] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);

  const template = () => {
    const d = new Date(); d.setUTCMonth(d.getUTCMonth() - 1);
    const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    downloadCsv('billing-lines-template.csv', [['person', 'person'], ['project', 'project'], ['month', 'month'], ['days', 'days'], ['rate', 'rate']], [
      { person: 'Example Person', project: 'Fleet Tracking', month, days: 18, rate: '' },
    ]);
  };
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null); setDone(null); setName(file.name);
    try {
      const parsed = parseCsv(await file.text());
      if (!parsed.length) throw new Error('The file has no rows. Use the template as a starting point.');
      if (!['person', 'project', 'month', 'days'].every((k) => k in parsed[0])) throw new Error('The first row must have the headings person, project, month, days and rate.');
      setRows(parsed);
      setBusy(true);
      setChecked((await api('/import/preview', { method: 'POST', body: { rows: parsed } })).rows);
    } catch (err) { setError(err.message); setRows(null); setChecked(null); } finally { setBusy(false); e.target.value = ''; }
  };
  const importable = (checked || []).filter((r) => r.status === 'ok' || r.status === 'warning').length;
  const commit = async () => {
    setBusy(true);
    try {
      const r = await api('/import/commit', { method: 'POST', body: { rows } });
      setDone(r); setRows(null); setChecked(null);
      toast(`Imported ${r.added} billing lines${r.people ? ` and added ${r.people} new people` : ''}.`);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const counts = (checked || []).reduce((a, r) => ({ ...a, [r.status]: (a[r.status] || 0) + 1 }), {});
  return (
    <>
      <PageHead title="Import billing data" actions={<button className="btn ghost" onClick={template}>Download the template</button>}>
        Bring in billable days from a CSV file. Every line is checked first, and nothing is saved until you confirm.
      </PageHead>
      <div className="row">
        <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={onFile} style={{ display: 'none' }} aria-label="Choose a CSV file" />
        <button className="btn" onClick={() => fileRef.current.click()} disabled={busy}>Choose a CSV file</button>
        {name && <span className="muted">{name}</span>}
      </div>
      <p className="muted small" style={{ marginTop: 10, maxWidth: 70 + 'ch' }}>Columns: person, project (must match an existing project name), month (like 2026-09), days, and rate. Leave rate empty to use the contract rate. People who are not in the system yet are added.</p>
      {error && <ErrorNote error={{ message: error }} />}
      {done && (
        <div className="note">Imported {done.added} lines. They now count as work that is not invoiced. Open the <Link to="/leakage">leakage check</Link> to generate the invoice.</div>
      )}
      {checked && (
        <section className="section">
          <h2 className="h2">{checked.length} lines checked</h2>
          <p className="sub">{counts.ok || 0} ready, {counts.warning || 0} with a rate to check, {counts.skip || 0} skipped as duplicates, {counts.error || 0} with errors. Lines with errors are left out.</p>
          <div className="scroll"><table>
            <thead><tr><th>Line</th><th>Person</th><th>Project</th><th>Month</th><th className="num">Days</th><th className="num">Rate</th><th>Result</th></tr></thead>
            <tbody>{checked.map((r) => (
              <tr key={r.line}><td>{r.line}</td><td>{r.person}</td><td>{r.project}</td><td>{r.month}</td><td className="num">{Number.isFinite(r.days) ? r.days : ''}</td><td className="num">{r.rate ?? ''}</td>
                <td><span className={`badge ${STATUS[r.status][1]}`}>{STATUS[r.status][0]}</span>{r.messages.map((m) => <div key={m} className="muted small">{m}</div>)}</td></tr>))}</tbody>
          </table></div>
          <div className="row" style={{ marginTop: 18 }}>
            <button className="btn" disabled={!importable || busy} onClick={commit}>{busy ? 'Importing' : `Import ${importable} lines`}</button>
            <button className="btn ghost" onClick={() => { setRows(null); setChecked(null); }}>Cancel</button>
          </div>
        </section>
      )}
    </>
  );
}
