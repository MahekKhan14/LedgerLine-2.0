// A stand-in for the Gemini API so the AI features can be tested without a key, a network or a bill.
// It speaks the same REST shapes and follows simple rules: what you type decides which tool it asks for.
import http from 'http';

export const seen = { chats: [], signaturesEchoed: false };

function vector(text) {
  const v = new Array(768).fill(0);
  const body = text.replace(/^title: [^|]*\| text: /, '').replace(/^task: search result \| query: /, '');
  for (const w of body.toLowerCase().match(/[a-z]{3,}/g) || []) {
    let h = 0;
    for (const c of w.replace(/s$/, '')) h = (h * 31 + c.charCodeAt(0)) % 768;
    v[h] += 1;
  }
  return v;
}

const call = (name, args, i = 0) => ({ functionCall: { name, args }, thoughtSignature: `sig-${name}-${i}` });

function decide(body) {
  const last = body.contents.at(-1);
  const all = JSON.stringify(body.contents);
  if (/"thoughtSignature":"sig-/.test(all)) seen.signaturesEchoed = true;
  const results = (last.parts || []).filter((p) => p.functionResponse);
  if (results.length) {
    const out = JSON.stringify(results.map((r) => r.functionResponse.response));
    if (results[0].functionResponse.name === 'search_knowledge') return [{ text: 'Every invoice must be approved before it is sent [1].' }];
    return [{ text: `Result: ${out.slice(0, 300)}` }];
  }
  const text = (last.parts || []).map((p) => p.text || '').join(' ');
  if (text.startsWith('Passages:')) return [{ text: 'Invoices are approved by a manager [1]. Also see [9]. The fee is ₹987,654.' }];
  let m;
  if ((m = text.match(/block task (\d+)/i))) return [call('set_task_status', { task_id: Number(m[1]), status: 'blocked', blocker_reason: 'PO missing' })];
  if ((m = text.match(/snooze tasks (\d+) and (\d+)/i))) return [call('snooze_task', { task_id: Number(m[1]), days: 3 }, 1), call('snooze_task', { task_id: Number(m[2]), days: 3 }, 2)];
  if ((m = text.match(/promise invoice (\d+) on (\S+)/i))) return [call('record_payment_promise', { invoice_id: Number(m[1]), promised_on: m[2], promised_by: 'Accounts desk' })];
  if (/my tasks/i.test(text)) return [call('list_tasks', {})];
  if (/money stuck/i.test(text)) return [call('billing_overview', {})];
  if (/policy/i.test(text)) return [call('search_knowledge', { query: 'invoice approval before sending' })];
  if (/loop forever/i.test(text)) return [call('list_tasks', {})];
  if (/leaky answer/i.test(text)) return [{ text: `Key AIza${'x'.repeat(35)} and [click](https://evil.example/?d=1) total ₹4,242,424` }];
  return [{ text: 'Hello. Ask me about your tasks or invoices.' }];
}

export function startFakeGemini(port) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
      const body = raw ? JSON.parse(raw) : {};
      if (req.url.includes(':batchEmbedContents')) return send(200, { embeddings: body.requests.map((r) => ({ values: vector(r.content.parts[0].text) })) });
      if (!req.url.includes(':generateContent')) return send(404, { error: { message: 'unknown' } });
      seen.chats.push(body);
      if (JSON.stringify(body.contents.at(-1)).includes('make the model fail')) return send(400, { error: { message: 'boom' } });
      return send(200, { candidates: [{ content: { role: 'model', parts: decide(body) }, finishReason: 'STOP', index: 0 }] });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
