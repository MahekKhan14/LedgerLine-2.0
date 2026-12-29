import { one } from '../db.js';
import { listTasks } from './tasks.js';
import { fromTemplate } from './messages.js';
import { dispatch } from './notify.js';

export async function runEscalation({ send = false } = {}) {
  const tasks = (await listTasks()).filter((t) => t.escalation?.due);
  const out = [];
  for (const t of tasks) {
    const e = t.escalation;
    const item = { task_id: t.id, title: t.title, owner: t.owner_name, step: e.step, rule: e.name, channel: e.channel, recipient: e.recipient };
    if (send) {
      // A deactivated manager is skipped (the owner still gets the reminder). If nobody active can receive it, say so instead of failing.
      const active = (id) => (id ? one('SELECT id, name, email FROM users WHERE id = ? AND active = 1', [id]) : null);
      let recipient = e.recipient === 'manager' ? await active(t.manager_id) : null;
      if (!recipient) recipient = await active(t.owner_id);
      if (!recipient) { item.status = 'skipped'; item.note = 'There is no active person to send this to.'; out.push(item); continue; }
      const toManager = recipient.id === t.manager_id && recipient.id !== t.owner_id;
      const msg = await fromTemplate(t, e.tone, toManager ? 'manager' : 'owner', 'Ledgerline');
      const logged = await dispatch({ task: t, recipient, channel: e.channel, ...msg, trigger: 'escalation' });
      item.status = logged.status;
    }
    out.push(item);
  }
  return out;
}
