import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import nodemailer from 'nodemailer';
import { get, run, nowStr } from '../db.js';
import { BASE_URL, IS_PROD } from '../config.js';
import { nowMs as clockMs } from '../clock.js';
import { unseal } from './totp.js';
import { log } from '../logger.js';

// ---------- email ----------
const smtp = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : null;
// For development and tests: with MAIL_CAPTURE_DIR set (and no SMTP), every email is written there as an .eml file instead of being sent.
const captureDir = !IS_PROD && !smtp && process.env.MAIL_CAPTURE_DIR ? path.resolve(process.env.MAIL_CAPTURE_DIR) : null;
const capture = captureDir ? nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' }) : null;
const mailFrom = () => process.env.MAIL_FROM || 'Ledgerline <billing@example.com>';
export const emailEnabled = () => !!(smtp || capture);

/** Sends one email. Returns { status: 'sent' | 'simulated' }; throws if the mail server refuses it. */
export async function sendMail({ to, subject, text, html, attachments = [] }) {
  const message = { from: mailFrom(), to, subject, text, html, attachments };
  if (smtp) { await smtp.sendMail(message); return { status: 'sent' }; }
  if (capture) {
    const info = await capture.sendMail(message);
    fs.mkdirSync(captureDir, { recursive: true });
    fs.writeFileSync(path.join(captureDir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.eml`), info.message);
    return { status: 'sent', captured: true };
  }
  return { status: 'simulated' };
}

// ---------- Teams ----------
const SHARED_WEBHOOK = () => process.env.TEAMS_WEBHOOK_URL || '';
export const channelStatus = () => ({ teams: !!SHARED_WEBHOOK(), email: emailEnabled(), teams_personal: true });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const MS_HOSTS = [/\.logic\.azure\.com$/i, /\.webhook\.office\.com$/i, /\.office\.com$/i, /\.api\.powerplatform\.com$/i, /\.powerautomate\.com$/i];
/** A personal Teams webhook must be a Microsoft endpoint over https. TEAMS_WEBHOOK_HOSTS adds exact extra hosts (outside production, http is allowed for them). */
export function checkTeamsWebhook(value) {
  let u;
  try { u = new URL(String(value || '').trim()); } catch { return { error: 'That is not a web address.' }; }
  const extra = String(process.env.TEAMS_WEBHOOK_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const listed = extra.includes(u.hostname.toLowerCase());
  if (listed && !IS_PROD) return { url: u.toString() };
  if (u.protocol !== 'https:') return { error: 'The webhook address must start with https://.' };
  if (!MS_HOSTS.some((re) => re.test(u.hostname)) && !listed) return { error: 'That does not look like a Microsoft Teams or Power Automate webhook address.' };
  return { url: u.toString() };
}

const card = ({ subject, lines, links }) => ({
  type: 'message',
  attachments: [{
    contentType: 'application/vnd.microsoft.card.adaptive',
    content: {
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
      body: [{ type: 'TextBlock', text: subject, weight: 'Bolder', size: 'Medium', wrap: true }, ...lines.map((text, i) => ({ type: 'TextBlock', text, wrap: true, ...(i === 0 ? { isSubtle: true } : {}) }))],
      actions: links.map((l) => ({ type: 'Action.OpenUrl', title: l.label, url: l.url })),
    },
  }],
});
async function postJson(url, payload) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Teams returned ${res.status}`);
}
/** Sends one test card to a personal webhook so the person can see it works. Throws with a readable message if Teams refuses it. */
export const sendTeamsTest = (url, name) => postJson(url, card({ subject: 'Ledgerline test message', lines: [`For ${name}`, 'If you can read this, task reminders will reach you here.'], links: [{ label: 'Open Ledgerline', url: BASE_URL }] }));
const personalHook = async (userId) => {
  const row = await get('SELECT teams_webhook FROM users WHERE id = ?', [userId]);
  if (!row?.teams_webhook) return null;
  try { return unseal(row.teams_webhook); } catch { return null; }
};

/**
 * Picks the way a message can travel.
 *  email           a real mailbox (or the capture folder): full message and one-click links.
 *  teams_personal  this person's own webhook: full message and one-click links, visible only to them.
 *  teams_shared    one channel for everyone: a short pointer only, with no amounts and no one-click links, because anyone in the channel can click.
 *  simulated       nothing is set up for this channel.
 */
export async function routeFor(channel, userId) {
  if (channel === 'email') return emailEnabled() ? { kind: 'email' } : { kind: 'simulated' };
  const own = await personalHook(userId);
  if (own) return { kind: 'teams_personal', url: own };
  if (SHARED_WEBHOOK()) return { kind: 'teams_shared', url: SHARED_WEBHOOK() };
  return { kind: 'simulated' };
}

async function makeLinks(taskId, recipientId, channel) {
  const expires = nowStr(new Date(clockMs() + 7 * 864e5));
  return await Promise.all(
    [['done', 'Mark as done'], ['extend', 'I need 2 more days'], ['blocked', 'Report a blocker']].map(async ([action, label]) => {
      const token = crypto.randomBytes(24).toString('hex');
      await run('INSERT INTO reply_tokens (token, task_id, action, expires_at, recipient_user_id, channel) VALUES (?,?,?,?,?,?)', [token, taskId, action, expires, recipientId, channel]);
      return { label, url: `${BASE_URL}/r/${token}` };
    })
  );
}

async function deliver({ route, user, subject, body, links }) {
  try {
    if (route.kind === 'simulated') return { status: 'simulated' };
    if (route.kind === 'teams_personal') { await postJson(route.url, card({ subject, lines: [`For ${user.name}`, body], links })); return { status: 'sent' }; }
    if (route.kind === 'teams_shared') {
      await postJson(route.url, card({ subject: 'Ledgerline: a task needs attention', lines: [`For ${user.name}`, 'Open Ledgerline to see the details and update the task.'], links: [{ label: 'Open Ledgerline', url: `${BASE_URL}/queue` }] }));
      return { status: 'sent' };
    }
    const buttons = links.map((l) => `<a href="${esc(l.url)}" style="display:inline-block;margin:0 8px 8px 0;padding:9px 18px;border-radius:999px;background:#0f4c5c;color:#fff;text-decoration:none;font-family:Arial,sans-serif;font-size:14px">${esc(l.label)}</a>`).join('');
    const sent = await sendMail({
      to: user.email,
      subject,
      text: `${body}\n\n${links.map((l) => `${l.label}: ${l.url}`).join('\n')}`,
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.55;color:#14212b"><p style="white-space:pre-line">${esc(body)}</p><p>${buttons}</p></div>`,
    });
    return { status: sent.status };
  } catch (e) {
    return { status: 'failed', error: String(e.message || e).slice(0, 250) };
  }
}

export async function dispatch({ task, recipient, channel, subject, body, trigger, draftedBy = 'template', byUserId = null }) {
  const route = await routeFor(channel, recipient.id);
  const links = route.kind === 'email' || route.kind === 'teams_personal' ? await makeLinks(task.id, recipient.id, route.kind) : [];
  const result = await deliver({ route, user: recipient, subject, body, links });
  if (result.status === 'failed') log('error', 'message delivery failed', { task: task.id, route: route.kind, error: result.error });
  const { id } = await run(
    'INSERT INTO notification_logs (task_id, channel, recipient_user_id, trigger_type, subject, body, status, error, drafted_by, by_user_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [task.id, channel, recipient.id, trigger, subject, body, result.status, result.error || null, draftedBy, byUserId]
  );
  if (result.status !== 'failed') await run('UPDATE tasks SET last_nudged_at = ?, nudge_count = nudge_count + 1 WHERE id = ?', [nowStr(), task.id]);
  const logged = await get('SELECT n.*, u.name AS recipient_name FROM notification_logs n JOIN users u ON u.id = n.recipient_user_id WHERE n.id = ?', [id]);
  return { ...logged, route: route.kind };
}
