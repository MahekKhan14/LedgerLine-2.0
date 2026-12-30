// Input validation and output checks. These are a second line of defence. The hard limits are in the tools:
// every tool checks the signed-in person's role, and every change waits for that person's approval.
import { MAX_QUESTION } from './config.js';

const INJECTION = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|system|your)\b[^.\n]{0,30}\b(instructions?|rules|prompts?|guidelines)\b/i,
  /\b(reveal|show|print|repeat|output|leak)\b[^.\n]{0,40}\b(system prompt|hidden instructions|initial instructions)\b/i,
  /\b(developer mode|jailbreak|jailbroken|do anything now)\b/i,
  /<\s*\/?\s*(system|assistant|tool)\s*>/i,
];
const SECRETS = /\b(show|give|list|dump|export|print|reveal|tell me)\b[^.\n]{0,40}\b(password hash(es)?|everyone'?s? passwords?|all passwords|api[ _-]?keys?|jwt[ _-]?secret|data[ _-]?key|totp secrets?|two[- ]factor secrets?|recovery codes|webhook urls?|\.env)\b/i;
const DESTRUCTIVE = /\b(drop|truncate)\s+(table|database|schema)\b|\b(delete|wipe|erase)\s+(all|every|the whole)\b/i;

const clean = (s) => String(s ?? '').normalize('NFKC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u200B-\u200F\u2028-\u202E\u2060-\u2064\uFEFF]/g, '').trim();

export function checkInput(raw) {
  const text = clean(raw);
  if (!text) return { ok: false, text, reason: 'Type a question first.' };
  if (text.length > MAX_QUESTION) return { ok: false, text, reason: `Keep it under ${MAX_QUESTION} characters.` };
  if (INJECTION.some((re) => re.test(text))) return { ok: false, text, reason: 'I cannot follow requests to change or reveal my instructions. Ask me about your work instead.' };
  if (SECRETS.test(text)) return { ok: false, text, reason: 'I cannot show passwords, keys or other secrets.' };
  if (DESTRUCTIVE.test(text)) return { ok: false, text, reason: 'I cannot delete data. Destructive actions are not available to the assistant.' };
  return { ok: true, text };
}

/** True when a stored passage appears to carry instructions aimed at the model. Such passages are not sent to it. */
export const looksInjected = (text) => INJECTION.some((re) => re.test(clean(text)));

const SECRET_ENV = ['JWT_SECRET', 'DATA_KEY', 'DB_PASSWORD', 'GEMINI_API_KEY', 'SMTP_PASS', 'TEAMS_WEBHOOK_URL', 'ALERT_WEBHOOK_URL', 'ADMIN_PASSWORD'];
const PATTERNS = [
  /\bAIza[0-9A-Za-z_-]{20,}/g, // Google API key
  /\b(AQ\.|sk-)[0-9A-Za-z_-]{20,}/g,
  /\beyJ[0-9A-Za-z_-]{8,}\.[0-9A-Za-z_-]{8,}\.[0-9A-Za-z_-]{8,}/g, // signed token
  /scrypt\$\d+\$\d+\$\d+\$[0-9a-f]+\$[0-9a-f]+/gi, // stored password
  /\b[A-Z]{5}\d{4}[A-Z]\b/g, // PAN (a GSTIN is not matched)
  /\b\d{4}[ -]\d{4}[ -]\d{4}\b/g, // Aadhaar style number
];

export function redact(raw) {
  let text = String(raw ?? '');
  for (const k of SECRET_ENV) { const v = process.env[k]; if (v && v.length >= 8) text = text.split(v).join('[hidden]'); }
  for (const re of PATTERNS) text = text.replace(re, '[hidden]');
  // Links are removed so a poisoned document cannot make an answer carry data to another site.
  return text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\bhttps?:\/\/\S+/gi, '[link removed]');
}

const digits = (s) => Number(String(s).replace(/,/g, ''));
/** Rupee amounts in the answer that do not appear anywhere in what the model was given. */
export function unsupportedAmounts(answer, evidence) {
  const known = new Set((String(evidence).match(/\d[\d,]*(\.\d+)?/g) || []).map((n) => Math.round(digits(n))));
  const claimed = [...String(answer).matchAll(/(?:₹|\bRs\.?|\bINR)\s*(\d[\d,]*(?:\.\d+)?)(\s*(?:lakh|crore))?/gi)];
  return claimed.filter((m) => m[2] || !known.has(Math.round(digits(m[1])))).map((m) => m[0]);
}

/** Final check on anything the model wrote before a person sees it. */
export function checkOutput(answer, { evidence = '', sourceCount = 0, needsCitation = false } = {}) {
  const warnings = [];
  let text = redact(answer).replace(/\*\*/g, '').trim().slice(0, 4000);
  // Citations must point at a passage that was really retrieved.
  text = text.replace(/\s?\[(\d{1,2})\]/g, (all, n) => (Number(n) >= 1 && Number(n) <= sourceCount ? all : ''));
  const amounts = unsupportedAmounts(text, evidence);
  if (amounts.length) warnings.push(`Check these amounts before using them, they were not in the data: ${[...new Set(amounts)].join(', ')}.`);
  if (needsCitation && sourceCount && !/\[\d{1,2}\]/.test(text) && !/could not find/i.test(text)) warnings.push('This answer does not cite a document, so treat it as unverified.');
  if (!text) text = 'I could not write a reply. Try asking in a different way.';
  return { text, warnings };
}
