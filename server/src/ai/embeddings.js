// A LangChain Embeddings class for the Gemini embedding API. It is written against the REST API so it can ask for a fixed
// vector size and format text the way each model family expects.
import { Embeddings } from '@langchain/core/embeddings';
import { baseUrl, embeddingModelName, EMBEDDING_DIMS, MODEL_TIMEOUT_MS } from './config.js';

const BATCH = 50;

// Vectors are stored with length 1, so cosine similarity is a plain dot product.
export function normalise(v) {
  const len = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / len);
}

export class GeminiEmbeddings extends Embeddings {
  constructor(params = {}) {
    super(params);
    this.model = embeddingModelName();
  }

  // gemini-embedding-2 takes the task as a text prefix; gemini-embedding-001 takes a taskType field.
  request(text, kind, title) {
    const legacy = this.model.includes('embedding-001');
    const body = legacy ? text : kind === 'query' ? `task: search result | query: ${text}` : `title: ${title || 'none'} | text: ${text}`;
    return {
      model: `models/${this.model}`,
      content: { parts: [{ text: body }] },
      outputDimensionality: EMBEDDING_DIMS,
      ...(legacy ? { taskType: kind === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT' } : {}),
    };
  }

  async send(requests) {
    return this.caller.call(async () => {
      const res = await fetch(`${baseUrl()}/v1beta/models/${this.model}:batchEmbedContents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify({ requests }),
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      });
      if (!res.ok) throw Object.assign(new Error(`Gemini embeddings returned ${res.status}.`), { status: res.status });
      const data = await res.json();
      const out = (data.embeddings || []).map((e) => normalise(e.values || []));
      if (out.length !== requests.length || out.some((v) => !v.length)) throw new Error('Gemini returned an incomplete set of embeddings.');
      return out;
    });
  }

  async embedDocuments(texts, title) {
    const out = [];
    for (let i = 0; i < texts.length; i += BATCH) out.push(...(await this.send(texts.slice(i, i + BATCH).map((t) => this.request(t, 'document', title)))));
    return out;
  }

  async embedQuery(text) {
    return (await this.send([this.request(text, 'query')]))[0];
  }
}
