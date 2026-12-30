// HTTP routes for the assistant and the knowledge library. Mounted inside the main API, so sign in, the anti forgery
// header, consent and two-factor rules already apply to everything here.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { run, get } from './db.js';
import { lead, adminOnly } from './auth.js';
import { audit } from './services/audit.js';
import { DEMO_MODE } from './config.js';
import { hasKey, chatModelName, embeddingModelName, MAX_QUESTION } from './ai/config.js';
import { addDocument, extractText, listDocuments, reindex } from './ai/ingest.js';
import { answerFromDocuments, retrieve, asSources } from './ai/rag.js';
import { checkInput } from './ai/guardrails.js';
import { chat, resolve, listThreads, readThread, removeThread } from './ai/threads.js';
import { SAMPLES } from './ai/samples.js';

export const assistantApi = express.Router();
const h = (fn) => async (req, res, next) => {
  try { await fn(req, res, next); }
  catch (e) {
    if (e.cause) console.error('Assistant request failed', e.cause.message);
    if (e.status >= 500 && e.status < 600) return res.status(e.status).json({ error: e.message }); // messages written for people
    next(e);
  }
};
const bad = (res, code, error) => res.status(code).json({ error });
const limiter = (key, limit) => rateLimit({ windowMs: 60 * 60 * 1000, limit, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `${key}${req.user.id}`, validate: false, message: { error: 'You have reached the hourly limit for AI requests. Try again later.' } });
const askLimiter = limiter('asst', Number(process.env.ASSISTANT_HOURLY_LIMIT || 60));
const ingestLimiter = limiter('kb', 30);
const isLead = (u) => u.role !== 'employee';

// Every model request is noted, as other AI features are, and removed after 90 days.
const logged = async (kind, prompt, fn) => {
  const started = Date.now();
  let response = null;
  let ok = 0;
  try { const out = await fn(); ok = 1; response = out.answer ?? out.messages?.at(-1)?.text ?? null; return out; }
  finally { try { await run('INSERT INTO ai_logs (kind, prompt, response, ok, latency_ms) VALUES (?,?,?,?,?)', [kind, String(prompt).slice(0, 8000), response && String(response).slice(0, 8000), ok, Date.now() - started]); } catch { /* logging never breaks a request */ } }
};

assistantApi.get('/assistant/status', h(async (req, res) => res.json({ ready: hasKey(), model: chatModelName(), embedding_model: embeddingModelName(), demo: DEMO_MODE })));

// ---------------------------------------------------------------- knowledge library
assistantApi.get('/knowledge', h(async (req, res) => res.json(await listDocuments(isLead(req.user)))));
const addOne = async (req) => {
  const { title, visibility, filename, content_base64: b64, text } = req.body || {};
  const body = b64 ? await extractText(Buffer.from(String(b64), 'base64'), String(filename || '')) : String(text || '');
  const doc = await addDocument({ title, filename: b64 ? filename : null, visibility, text: body, userId: req.user.id });
  await audit(req, 'knowledge_added', 'knowledge', doc.id, `${doc.title} (${doc.chunks} passages)`);
  return doc;
};
assistantApi.post('/knowledge', lead, ingestLimiter, express.json({ limit: '3mb' }), h(async (req, res) => res.status(201).json(await addOne(req))));
assistantApi.post('/knowledge/samples', adminOnly, ingestLimiter, h(async (req, res) => {
  if (!DEMO_MODE) return bad(res, 403, 'Sample documents are only for demo mode.');
  let added = 0;
  for (const s of SAMPLES) {
    try { await addDocument({ ...s, userId: req.user.id }); added += 1; } catch (e) { if (e.status !== 409) throw e; }
  }
  await audit(req, 'knowledge_samples', 'knowledge', null, `${added} added`);
  res.json({ added });
}));
assistantApi.post('/knowledge/reindex', lead, ingestLimiter, h(async (req, res) => {
  const r = await reindex();
  await audit(req, 'knowledge_reindexed', 'knowledge', null, `${r.indexed} passages`);
  res.json(r);
}));
assistantApi.delete('/knowledge/:id', lead, h(async (req, res) => {
  const d = await get('SELECT id, title FROM kb_document WHERE id = ?', [req.params.id]);
  if (!d) return bad(res, 404, 'Not found.');
  await run('DELETE FROM kb_document WHERE id = ?', [d.id]);
  await audit(req, 'knowledge_removed', 'knowledge', d.id, d.title);
  res.json({ ok: true });
}));
assistantApi.post('/knowledge/search', askLimiter, h(async (req, res) => {
  const input = checkInput(req.body?.query);
  if (!input.ok) return bad(res, 400, input.reason);
  const r = await retrieve(input.text, { isLead: isLead(req.user) });
  res.json({ mode: r.mode, sources: asSources(r.hits) });
}));
assistantApi.post('/knowledge/ask', askLimiter, h(async (req, res) => {
  const question = String(req.body?.question || '').slice(0, MAX_QUESTION + 1);
  if (!question.trim()) return bad(res, 400, 'Type a question first.');
  const out = await logged('rag', question, async () => {
    try { return await answerFromDocuments(question, { isLead: isLead(req.user) }); }
    catch (e) { throw Object.assign(new Error('The AI service did not respond. Try again in a moment.'), { status: 502, cause: e }); }
  });
  await audit(req, out.blocked ? 'assistant_blocked' : 'knowledge_asked', 'knowledge', null, question.slice(0, 200));
  res.json(out);
}));

// ---------------------------------------------------------------- assistant
assistantApi.get('/assistant/threads', h(async (req, res) => res.json(await listThreads(req.user))));
assistantApi.get('/assistant/threads/:id', h(async (req, res) => res.json(await readThread(req.user, req.params.id))));
assistantApi.delete('/assistant/threads/:id', h(async (req, res) => { await removeThread(req.user, req.params.id); res.json({ ok: true }); }));
assistantApi.post('/assistant/chat', askLimiter, h(async (req, res) => {
  if (!hasKey()) return bad(res, 503, 'The assistant needs a Gemini key. Add GEMINI_API_KEY to server/.env and restart.');
  const message = String(req.body?.message || '').trim();
  if (!message) return bad(res, 400, 'Type a message first.');
  if (message.length > MAX_QUESTION) return bad(res, 400, `Keep it under ${MAX_QUESTION} characters.`);
  const out = await logged('assistant', message, () => chat({ user: req.user, ip: req.ip, threadId: req.body.thread_id || null, message }));
  await audit(req, 'assistant_message', 'assistant', out.thread_id, message.slice(0, 200));
  res.json(out);
}));
assistantApi.post('/assistant/approve', h(async (req, res) => {
  const { thread_id: threadId, approve, ids } = req.body || {};
  if (typeof approve !== 'boolean') return bad(res, 400, 'Choose approve or reject.');
  const out = await resolve({ user: req.user, ip: req.ip, threadId, approve, ids });
  await audit(req, approve ? 'assistant_approved' : 'assistant_rejected', 'assistant', threadId);
  res.json(out);
}));
