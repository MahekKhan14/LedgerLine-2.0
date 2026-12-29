import { one, inr } from '../db.js';

const plural = (n) => `${n} day${n === 1 ? '' : 's'}`;
const duePhrase = (d) => (d > 0 ? `${plural(d)} ago` : d === 0 ? 'today' : `in ${plural(-d)}`);

export function factsFor(task, recipientKind, sender) {
  const person = recipientKind === 'manager' && task.manager_name ? task.manager_name : task.owner_name;
  return {
    recipient: person,
    first_name: person.split(' ')[0],
    task: task.title,
    client: task.client_name || 'the client',
    amount: inr(task.amount_at_stake),
    days_overdue: task.days_overdue,
    due_phrase: duePhrase(task.days_since_due),
    overdue_phrase: task.days_overdue > 0 ? `${plural(task.days_overdue)} overdue` : 'due now',
    blocker: task.blocker_reason || '',
    sender,
    is_manager: recipientKind === 'manager' && !!task.manager_name,
    task_owner: task.owner_name,
  };
}

export async function fromTemplate(task, tone, recipientKind, sender) {
  const tpl = (await one('SELECT * FROM message_templates WHERE code = ?', [tone])) || (await one("SELECT * FROM message_templates WHERE code = 'polite'"));
  const f = factsFor(task, recipientKind, sender);
  const vars = {
    owner: f.first_name, task: f.task, client: f.client, amount: f.amount, days_overdue: f.days_overdue,
    due_phrase: f.due_phrase, overdue_phrase: f.overdue_phrase, sender,
    context_line: f.is_manager ? `This task is owned by ${f.task_owner}.\n` : '',
    blocker_line: f.blocker ? `Reported blocker: ${f.blocker}.\n` : '',
  };
  const fill = (s) => s.replace(/{{(\w+)}}/g, (_, k) => vars[k] ?? '');
  return { subject: fill(tpl.subject), body: fill(tpl.body).replace(/\n{3,}/g, '\n\n').trim() };
}
