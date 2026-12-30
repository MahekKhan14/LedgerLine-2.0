// Document ingestion: read the file, split it into overlapping chunks, embed each chunk, store all of it or none of it.
import crypto from 'crypto';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { all, get, run, tx } from '../db.js';
import { embeddings } from './models.js';
import { toBlob } from './vectorstore.js';
import { hasKey, CHUNK_SIZE, CHUNK_OVERLAP, MAX_FILE_BYTES, MAX_DOC_CHARS, MAX_CHUNKS } from './config.js';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const TEXT_FILE = /\.(txt|md|markdown|csv)$/i;

export async function extractText(buffer, filename = '') {
  if (buffer.length > MAX_FILE_BYTES) throw fail('The file is larger than 2 MB.', 413);
  if (/\.pdf$/i.test(filename)) {
    if (buffer.subarray(0, 5).toString() !== '%PDF-') throw fail('That file is not a valid PDF.');
    try {
      const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      if (pdf.numPages > 100) throw fail('The PDF has more than 100 pages. Split it and add the parts.');
      return (await pdfText(pdf, { mergePages: true })).text;
    } catch (e) { throw e.status ? e : fail('The PDF could not be read. It may be damaged or password protected.'); }
  }
  if (!TEXT_FILE.test(filename)) throw fail('Add a .txt, .md, .csv or .pdf file.');
  const text = buffer.toString('utf8');
  if (text.includes('\u0000')) throw fail('That file is not plain text.');
  return text;
}

export async function chunkText(text) {
  const splitter = new RecursiveCharacterTextSplitter({ chunkSize: CHUNK_SIZE, chunkOverlap: CHUNK_OVERLAP });
  return (await splitter.splitText(text)).map((c) => c.trim()).filter(Boolean);
}

async function embedAll(chunks, title) {
  if (!hasKey()) return null; // keyword search still works, and "Rebuild the index" adds vectors later
  const model = embeddings();
  try { return { model: model.model, vectors: await model.embedDocuments(chunks, title) }; }
  catch { throw fail('The embedding service did not respond, so nothing was saved. Try again.', 502); }
}

export async function addDocument({ title, filename = null, visibility = 'lead', text, userId = null }) {
  const name = String(title || '').trim().slice(0, 190);
  if (!name) throw fail('Give the document a title.');
  if (!['all', 'lead'].includes(visibility)) throw fail('Choose who may see the document.');
  const body = String(text || '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (body.length < 20) throw fail('There is no readable text in this document. A scanned PDF needs OCR first.');
  if (body.length > MAX_DOC_CHARS) throw fail('The document is too long. Split it into parts.', 413);
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  const existing = await get('SELECT title FROM kb_document WHERE content_sha = ?', [sha]);
  if (existing) throw fail(`This text is already in the library as "${existing.title}".`, 409);
  const chunks = await chunkText(body);
  const count = (await get('SELECT COUNT(*) AS n FROM kb_chunk')).n;
  if (count + chunks.length > MAX_CHUNKS) throw fail('The library is full. Remove documents you no longer need.', 413);
  const emb = await embedAll(chunks, name);
  return tx(async () => {
    const { id } = await run('INSERT INTO kb_document (title, filename, visibility, content_sha, chars, created_by) VALUES (?,?,?,?,?,?)', [name, filename && String(filename).slice(0, 190), visibility, sha, body.length, userId]);
    for (let i = 0; i < chunks.length; i += 1) {
      await run('INSERT INTO kb_chunk (document_id, seq, content, embedding, embedding_model) VALUES (?,?,?,?,?)', [id, i, chunks[i], emb ? toBlob(emb.vectors[i]) : null, emb ? emb.model : null]);
    }
    return { id, title: name, chunks: chunks.length, indexed: !!emb };
  });
}

/** Embeds every chunk that has no vector for the current embedding model. */
export async function reindex() {
  if (!hasKey()) throw fail('Rebuilding the index needs a Gemini key.', 503);
  const model = embeddings();
  const rows = await all('SELECT c.id, c.content, d.title FROM kb_chunk c JOIN kb_document d ON d.id = c.document_id WHERE c.embedding IS NULL OR c.embedding_model <> ? ORDER BY c.document_id, c.seq', [model.model]);
  const byTitle = new Map();
  for (const r of rows) byTitle.set(r.title, [...(byTitle.get(r.title) || []), r]);
  let done = 0;
  for (const [title, list] of byTitle) {
    let vectors;
    try { vectors = await model.embedDocuments(list.map((r) => r.content), title); }
    catch { throw fail(`The embedding service stopped responding after ${done} passages. Run it again to finish.`, 502); }
    for (let i = 0; i < list.length; i += 1) await run('UPDATE kb_chunk SET embedding = ?, embedding_model = ? WHERE id = ?', [toBlob(vectors[i]), model.model, list[i].id]);
    done += list.length;
  }
  return { indexed: done };
}

export const listDocuments = (isLead) => all(`SELECT d.id, d.title, d.filename, d.visibility, d.chars, d.created_at, u.name AS added_by, COUNT(c.id) AS chunks, COALESCE(SUM(c.embedding IS NOT NULL AND c.embedding_model = ?), 0) AS indexed
  FROM kb_document d LEFT JOIN kb_chunk c ON c.document_id = d.id LEFT JOIN users u ON u.id = d.created_by ${isLead ? '' : "WHERE d.visibility = 'all'"} GROUP BY d.id ORDER BY d.id DESC`, [embeddings().model]);
