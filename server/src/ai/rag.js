// Retrieval augmented generation: find passages, ask the model to answer only from them, then check what it wrote.
import { StringOutputParser } from '@langchain/core/output_parsers';
import { search } from './vectorstore.js';
import { chatModel } from './models.js';
import { ANSWER_PROMPT } from './prompts.js';
import { checkInput, checkOutput, looksInjected, redact } from './guardrails.js';
import { hasKey, MODEL_TIMEOUT_MS } from './config.js';

/** Search, then drop passages that try to give the model orders. */
export async function retrieve(query, opts) {
  const { mode, hits } = await search(query, opts);
  const safe = hits.filter((h) => !looksInjected(h.content));
  return { mode, hits: safe, skipped: hits.length - safe.length };
}

export const asSources = (hits, start = 0) => hits.map((h, i) => ({ n: start + i + 1, title: h.title, document_id: h.document_id, excerpt: redact(h.content).slice(0, 320), score: Number(h.score.toFixed(3)) }));
export const asContext = (hits, start = 0) => hits.map((h, i) => `[${start + i + 1}] (${h.title})\n${redact(h.content)}`).join('\n\n');

export async function answerFromDocuments(question, { isLead = false } = {}) {
  const input = checkInput(question);
  if (!input.ok) return { answer: input.reason, blocked: true, sources: [], warnings: [], mode: null };
  const { mode, hits, skipped } = await retrieve(input.text, { isLead });
  const warnings = skipped ? [`${skipped} passage(s) were left out because they contain instructions aimed at the assistant.`] : [];
  const sources = asSources(hits);
  if (!hits.length) return { answer: 'I could not find this in the documents you can see.', sources, warnings, mode };
  if (!hasKey()) return { answer: null, sources, warnings: [...warnings, 'No Gemini key is set, so these are the closest passages by keyword, without a written answer.'], mode };
  const context = asContext(hits);
  const chain = ANSWER_PROMPT.pipe(chatModel()).pipe(new StringOutputParser());
  const raw = await chain.invoke({ context, question: input.text }, { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) });
  const out = checkOutput(raw, { evidence: context, sourceCount: hits.length, needsCitation: true });
  return { answer: out.text, sources, warnings: [...warnings, ...out.warnings], mode };
}
