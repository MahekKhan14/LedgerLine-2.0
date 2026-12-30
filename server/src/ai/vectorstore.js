// Vector search over chunks stored in MySQL. MySQL 8 has no vector distance function, so the vectors are compared here.
// The permission filter runs in SQL, so a passage a person may not see is never even loaded.
import { all } from '../db.js';
import { embeddings } from './models.js';
import { hasKey, TOP_K, minScore, MAX_CHUNKS } from './config.js';

export const toBlob = (v) => Buffer.from(Float32Array.from(v).buffer);
export const fromBlob = (b) => Array.from({ length: b.length / 4 }, (_, i) => b.readFloatLE(i * 4));
export const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 1) s += a[i] * b[i]; return s; };

const STOP = new Set('a an and are as at be by can do does for from how i in is it its of on or our should the their there this to we what when where which who why with you your'.split(' '));
export const words = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => (w.length > 3 ? w.replace(/(ing|es|ed|s)$/, '') : w));

const visible = (isLead) => (isLead ? '1=1' : "d.visibility = 'all'");
const SELECT = 'SELECT c.id, c.document_id, c.seq, c.content, d.title';

/** Returns { mode: 'semantic' | 'keyword', hits: [{ title, content, score, ... }] } */
export async function search(query, { isLead = false, k = TOP_K } = {}) {
  if (hasKey()) {
    const model = embeddings();
    const rows = await all(`${SELECT}, c.embedding FROM kb_chunk c JOIN kb_document d ON d.id = c.document_id WHERE ${visible(isLead)} AND c.embedding IS NOT NULL AND c.embedding_model = ? LIMIT ${MAX_CHUNKS}`, [model.model]);
    if (rows.length) {
      try {
        const q = await model.embedQuery(query);
        const hits = rows.map(({ embedding, ...r }) => ({ ...r, score: dot(q, fromBlob(embedding)) })).filter((r) => r.score >= minScore()).sort((a, b) => b.score - a.score).slice(0, k);
        return { mode: 'semantic', hits };
      } catch (e) { console.error('Embedding the question failed, using keyword search', e.message); }
    }
  }
  const terms = [...new Set(words(query))];
  const rows = await all(`${SELECT} FROM kb_chunk c JOIN kb_document d ON d.id = c.document_id WHERE ${visible(isLead)} LIMIT ${MAX_CHUNKS}`);
  const hits = rows.map((r) => { const have = new Set(words(`${r.title} ${r.content}`)); return { ...r, score: terms.filter((t) => have.has(t)).length / (terms.length || 1) }; })
    .filter((r) => r.score >= 0.3).sort((a, b) => b.score - a.score).slice(0, k);
  return { mode: 'keyword', hits };
}
