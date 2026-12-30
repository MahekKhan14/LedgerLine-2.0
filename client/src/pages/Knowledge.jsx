import React, { useState } from 'react';
import { api, useApi, fmtTime } from '../api.js';
import { PageHead, Spinner, ErrorNote, Empty, useAuth, useConfirm, useToast } from '../ui.jsx';
import { Sources } from './Assistant.jsx';

const toBase64 = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(new Error('The file could not be read.')); r.readAsDataURL(file); });

export default function Knowledge() {
  const user = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const docs = useApi('/knowledge');
  const status = useApi('/assistant/status');
  const [f, setF] = useState({ title: '', visibility: 'lead', file: null, text: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [asking, setAsking] = useState(false);
  const act = async (fn, done) => { setBusy(true); setError(null); try { const r = await fn(); if (done) toast(done(r)); docs.reload(); return true; } catch (e) { setError(e.message); return false; } finally { setBusy(false); } };
  const add = async (e) => {
    e.preventDefault();
    const form = e.target;
    const ok = await act(async () => api('/knowledge', { method: 'POST', body: f.file ? { title: f.title, visibility: f.visibility, filename: f.file.name, content_base64: await toBase64(f.file) } : { title: f.title, visibility: f.visibility, text: f.text } }),
      (r) => `Added ${r.title} in ${r.chunks} passage(s).`);
    if (ok) { setF({ title: '', visibility: f.visibility, file: null, text: '' }); form.reset(); }
  };
  const ask = async (e) => {
    e.preventDefault(); setAsking(true); setError(null); setAnswer(null);
    try { setAnswer(await api('/knowledge/ask', { method: 'POST', body: { question } })); } catch (x) { setError(x.message); } finally { setAsking(false); }
  };
  const remove = async (d) => {
    if (await confirm({ title: `Remove ${d.title}?`, body: 'The assistant will no longer use it.', confirmLabel: 'Remove', danger: true })) await act(() => api(`/knowledge/${d.id}`, { method: 'DELETE' }), () => 'Removed.');
  };
  const unindexed = (docs.data || []).some((d) => d.indexed < d.chunks);
  return (
    <>
      <PageHead title="Knowledge">Policies and process documents that the assistant can search and quote.</PageHead>
      <form className="row" style={{ maxWidth: 760 }} onSubmit={ask}>
        <input style={{ flex: 1 }} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={1500} aria-label="Question about the documents" placeholder="Ask a question about these documents" />
        <button className="btn" disabled={asking || !question.trim()}>{asking ? 'Searching…' : 'Ask'}</button>
      </form>
      {answer && (
        <div className="digest">
          {answer.answer && <p>{answer.answer}</p>}
          {answer.warnings.map((w) => <div key={w} className="note warn small">{w}</div>)}
          <Sources list={answer.sources} />
        </div>
      )}
      {error && <div className="note bad" role="alert">{error}</div>}
      <section className="section">
        <h2 className="h2">Library</h2>
        {docs.loading && !docs.data && <Spinner />}
        {docs.error && <ErrorNote error={docs.error} retry={docs.reload} />}
        {docs.data && !docs.data.length && <Empty>No documents yet. Add one below.</Empty>}
        {docs.data?.length > 0 && (
          <div className="scroll"><table>
            <thead><tr><th>Document</th><th>Who sees it</th><th>Passages</th><th>Added</th><th /></tr></thead>
            <tbody>{docs.data.map((d) => (
              <tr key={d.id}>
                <td>{d.title}{d.filename && <div className="muted small">{d.filename}</div>}</td>
                <td>{d.visibility === 'all' ? 'Everyone' : 'Managers and finance'}</td>
                <td>{d.chunks}{d.indexed < d.chunks && <div className="muted small">keyword search only</div>}</td>
                <td>{fmtTime(d.created_at)}{d.added_by && <div className="muted small">{d.added_by}</div>}</td>
                <td><button className="btn sm ghost" disabled={busy} onClick={() => remove(d)}>Remove</button></td>
              </tr>))}
            </tbody>
          </table></div>
        )}
        <div className="row" style={{ marginTop: 14 }}>
          {unindexed && status.data?.ready && <button className="btn ghost" disabled={busy} onClick={() => act(() => api('/knowledge/reindex', { method: 'POST' }), (r) => `Indexed ${r.indexed} passage(s).`)}>Rebuild the index</button>}
          {status.data?.demo && user.role === 'admin' && <button className="btn ghost" disabled={busy} onClick={() => act(() => api('/knowledge/samples', { method: 'POST' }), (r) => `Added ${r.added} sample document(s).`)}>Add sample documents</button>}
        </div>
      </section>
      <section className="section" style={{ maxWidth: 720 }}>
        <h2 className="h2">Add a document</h2>
        <p className="sub">Text, Markdown, CSV or PDF up to 2 MB. When AI is on, the text is sent to Google’s Gemini to be indexed, so add only what your organisation allows.</p>
        <form onSubmit={add}>
          <label className="field"><span>Title</span><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={190} required /></label>
          <label className="field"><span>Who may see it</span><select value={f.visibility} onChange={(e) => setF({ ...f, visibility: e.target.value })}><option value="lead">Managers and finance</option><option value="all">Everyone</option></select></label>
          <label className="field"><span>File</span><input type="file" accept=".txt,.md,.markdown,.csv,.pdf" onChange={(e) => setF({ ...f, file: e.target.files[0] || null })} /></label>
          {!f.file && <label className="field"><span>Or paste the text</span><textarea value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} style={{ minHeight: 120 }} maxLength={100000} /></label>}
          <button className="btn" disabled={busy || !f.title.trim() || (!f.file && !f.text.trim())}>{busy ? 'Working…' : 'Add document'}</button>
        </form>
      </section>
    </>
  );
}
