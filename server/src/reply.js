import express from 'express';
import rateLimit from 'express-rate-limit';
import { one, run, nowStr } from './db.js';
import { BASE_URL } from './config.js';
import { setTaskStatus, BLOCKERS } from './services/tasks.js';
import { audit } from './services/audit.js';
import { esc } from './services/documents.js';
import { nowDate } from './clock.js';

// One-time links sent in Teams and email messages. No sign in, so they are tightly limited:
// one task, one action, one use, seven days, and a rate limit per address.
export const reply = express.Router();
reply.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, message: 'Too many attempts. Please wait a few minutes.' }));
reply.use(express.urlencoded({ extended: false, limit: '4kb' }));
reply.use((req, res, next) => {
  res.set({ 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
  next();
});

const page = (title, inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="/favicon.svg">
<style>body{margin:0;background:#edf0ef;font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#14212b;display:grid;min-height:100vh;place-items:center;padding:24px}
main{background:#fff;border:1px solid #cfd8d6;border-radius:10px;padding:32px;max-width:440px;width:100%}h1{font:600 22px/1.3 Georgia,serif;margin:0 0 12px}p{margin:0 0 18px;color:#44545f}
label{display:block;font-weight:600;margin:0 0 6px}select,input[type=text]{width:100%;box-sizing:border-box;border:1px solid #b9c7c5;border-radius:6px;padding:10px 12px;font:inherit;margin-bottom:16px;background:#fff}
button{font:inherit;font-weight:600;border:0;border-radius:999px;background:#0f4c5c;color:#fff;padding:11px 24px;cursor:pointer}button:focus-visible,select:focus-visible,input:focus-visible{outline:3px solid #e0a43a;outline-offset:2px}
footer{margin-top:24px;font-size:13px;color:#566770}footer a{color:#0f4c5c;margin-right:14px}</style></head><body><main>${inner}<footer>Ledgerline. <a href="${esc(BASE_URL)}/terms">Terms</a><a href="${esc(BASE_URL)}/privacy">Privacy</a><a href="${esc(BASE_URL)}/">Open Ledgerline</a></footer></main></body></html>`;

const LABELS = { done: ['Mark this task as done?', 'Yes, it is done'], extend: ['Ask for 2 more days?', 'Give me 2 more days'], blocked: ['Report a blocker', 'Report the blocker'] };
const expired = (t) => !t || t.used_at || new Date(`${t.expires_at.replace(' ', 'T')}Z`) < nowDate();
const loadToken = async (token) => (/^[a-f0-9]{48}$/.test(String(token)) ? await one(
  'SELECT rt.*, t.title, t.status FROM reply_tokens rt JOIN tasks t ON t.id = rt.task_id WHERE rt.token = ?',
  [token]
) : null);
const gone = (res, code = 410) => res.status(code).send(page('Link used', '<h1>This link has already been used or has expired</h1><p>Open Ledgerline to update the task directly.</p>'));

reply.get('/:token', async (req, res, next) => {
  try {
    const t = await loadToken(req.params.token);
    if (!t) return res.status(404).send(page('Link not found', '<h1>This link is not valid</h1><p>Open Ledgerline to update the task directly.</p>'));
    if (expired(t)) return gone(res, 200);
    const [heading, button] = LABELS[t.action];
    const extra = t.action === 'blocked'
      ? `<label for="reason">What is in the way?</label><select id="reason" name="reason" required><option value="">Choose one</option>${BLOCKERS.map((b) => `<option>${esc(b)}</option>`).join('')}</select><label for="note">Anything we should know? (optional)</label><input id="note" name="note" type="text" maxlength="200" autocomplete="off">`
      : '';
    res.send(page(heading, `<h1>${esc(heading)}</h1><p>${esc(t.title)}</p><form method="post">${extra}<button type="submit">${esc(button)}</button></form>`));
  } catch (e) { next(e); }
});

reply.post('/:token', async (req, res, next) => {
  try {
    const t = await loadToken(req.params.token);
    if (!t || expired(t)) return gone(res);
    let input;
    if (t.action === 'done') input = { status: 'done', note: 'Marked done from a reply link' };
    else if (t.action === 'extend') input = { snooze_days: 2, note: 'Asked for 2 more days from a reply link' };
    else {
      const reason = String(req.body?.reason || '');
      if (!BLOCKERS.includes(reason)) return res.status(400).send(page('Choose a reason', '<h1>Please choose a reason</h1><p>Go back and pick what is in the way.</p>'));
      const note = String(req.body?.note || '').trim().slice(0, 200);
      input = { status: 'blocked', blocker_reason: reason, note: `Reported from a reply link${note ? `: ${note}` : ''}` };
    }
    const r = await setTaskStatus(t.task_id, input);
    if (r.error) return res.status(r.code === 403 ? 403 : 409).send(page('Not updated', `<h1>${esc(r.error)}</h1><p>Nothing was changed.</p>`));
    await run('UPDATE reply_tokens SET used_at = ? WHERE token = ?', [nowStr(), t.token]);
    await audit({ ip: req.ip, user: null }, `reply_link_${t.action}`, 'task', t.task_id);
    res.send(page('Thank you', '<h1>Thank you, the task is updated</h1><p>Your manager will see the change on the dashboard.</p>'));
  } catch (e) { next(e); }
});
