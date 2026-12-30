// The one place that creates model clients, so swapping a provider later touches only this file.
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { chatModelName, baseUrl, hasKey } from './config.js';
import { GeminiEmbeddings } from './embeddings.js';

export function chatModel() {
  if (!hasKey()) throw Object.assign(new Error('This needs a Gemini key. Add GEMINI_API_KEY to server/.env and restart.'), { status: 503 });
  return new ChatGoogleGenerativeAI({ model: chatModelName(), apiKey: process.env.GEMINI_API_KEY, baseUrl: baseUrl(), maxRetries: 1, maxOutputTokens: 4096 });
}
export const embeddings = () => new GeminiEmbeddings({ maxRetries: 2 });
