import { get } from '../db.js';
import { listTasks } from './tasks.js';
import { fromTemplate } from './messages.js';

const autoTone = (days) => (days >= 30 ? 'urgent' : days >= 10 ? 'firm' : 'polite');

export async function bulkPreview(f, senderName) {
  const minDays = Math.min(365, Math.max(0, Number(f.min_days) || 0));
  const tasks = (await listTasks()).filter((t) => t.days_overdue >= minDays && (minDays > 0 || t.days_overdue >= 0)
    && (!f.kind || f.kind === 'any' || t.kind === f.kind)
    && (!f.status || f.status === 'any' || t.status === f.status)
    && (!f.owner_id || t.owner_id === Number(f.owner_id)));
  const items = [];
  let skipped = 0;
  for (const t of tasks.slice(0, 60)) {
    const active = (id) => (id ? get('SELECT id, name, channel_pref FROM users WHERE id = ? AND active = 1', [id]) : null);
    let to = f.recipient === 'manager' ? await active(t.manager_id) : null;
    if (!to) to = await active(t.owner_id);
    if (!to) { skipped += 1; continue; } // nobody active to receive it
    const toManager = to.id === t.manager_id && to.id !== t.owner_id;
    const tone = ['polite', 'firm', 'urgent'].includes(f.tone) ? f.tone : autoTone(t.days_overdue);
    const msg = await fromTemplate(t, tone, toManager ? 'manager' : 'owner', senderName);
    const recent = await get(
      `SELECT 1 AS x FROM notification_logs WHERE task_id = ? AND recipient_user_id = ? AND status <> 'failed' AND created_at > DATE_SUB(utcnow(), INTERVAL 60 MINUTE)`,
      [t.id, to.id]
    );
    items.push({ task_id: t.id, title: t.title, client: t.client_name, amount: t.amount_at_stake, days_overdue: t.days_overdue, owner: t.owner_name,
      recipient: toManager ? 'manager' : 'owner', recipient_name: to.name, channel: to.channel_pref, tone, ...msg, recently_messaged: !!recent });
  }
  return { items, total_matching: tasks.length, skipped_no_recipient: skipped };
}
