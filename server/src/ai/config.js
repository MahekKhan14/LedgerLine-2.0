// Settings for the AI layer. Everything has a safe default; server/.env can override the model choices.
import { GEMINI_MODEL_DEFAULT } from '../config.js';

const num = (v, d, min, max) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : d);

export const hasKey = () => !!process.env.GEMINI_API_KEY;
export const chatModelName = () => process.env.GEMINI_MODEL || GEMINI_MODEL_DEFAULT;
export const embeddingModelName = () => process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-2';
export const baseUrl = () => (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');

export const EMBEDDING_DIMS = 768;
export const CHUNK_SIZE = 900; // characters
export const CHUNK_OVERLAP = 150;
export const TOP_K = 5;
// Passages scoring below this are treated as unrelated. Raise it in server/.env if answers cite irrelevant passages.
export const minScore = () => num(process.env.RAG_MIN_SCORE, 0.35, 0, 1);
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_DOC_CHARS = 200000;
// Vectors are compared in the Node process, so the library is capped. Beyond this, move to a dedicated vector store.
export const MAX_CHUNKS = 5000;
export const MAX_QUESTION = 1500;
export const MAX_AGENT_STEPS = 6;
export const HISTORY_MESSAGES = 20;
export const MODEL_TIMEOUT_MS = 45000;
