// Tool calling: the only backend functions the model can ask for. Each one checks the signed-in person's role itself,
// so a clever prompt cannot reach data or actions that person does not have. Tools that change something never run
// from the model's request alone: the graph pauses and the person approves first.
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { all, getSettings } from '../db.js';
import { listTasks, getTask, setTaskStatus, BLOCKERS } from '../services/tasks.js';
import { dashboard, leakage, clientsOverview } from '../services/insights.js';
import { moneyFor } from '../services/payments.js';
import { checkPromise, addPromise } from '../services/promises.js';
import { audit } from '../services/audit.js';
import { retrieve, asSources, asContext } from './rag.js';

const isLead = (u) => u.role !== 'employee';
const json = (v) => JSON.stringify(v);

const readDefs = [
  {
    name: 'search_knowledge', description: 'Search company policy and process documents. Cite the passage numbers you use.',
    schema: z.object({ query: z.string().min(2).max(300) }),
    run: async ({ query }, ctx) => {
      const { hits } = await retrieve(query, { isLead: isLead(ctx.user), k: 4 });
      if (!hits.length) return 'No matching passage was found.';
      const start = ctx.sources.length;
      ctx.sources.push(...asSources(hits, start));
      return asContext(hits, start);
    },
  },
  {
    name: 'list_tasks', description: 'Open tasks, most urgent first. Employees only see their own.',
    schema: z.object({ only_overdue: z.boolean().optional() }),
    run: async ({ only_overdue }, { user }) => {
      let rows = await listTasks({ ownerId: isLead(user) ? null : user.id });
      if (only_overdue) rows = rows.filter((t) => t.days_overdue > 0);
      return json({ total: rows.length, tasks: rows.slice(0, 15).map((t) => ({ task_id: t.id, title: t.title, owner: t.owner_name, client: t.client_name, due: t.due_date, days_overdue: t.days_overdue, status: t.status, blocker: t.blocker_reason, amount_inr: t.amount_at_stake })) });
    },
  },
  {
    name: 'list_invoices', description: 'Invoices with total and balance including GST. Employees only see their own.',
    schema: z.object({ status: z.enum(['any', 'raised', 'approved', 'sent', 'paid', 'late']).optional(), search: z.string().max(60).optional() }),
    run: async ({ status = 'any', search }, { user }) => {
      const where = []; const params = [];
      if (!isLead(user)) { where.push('i.owner_id = ?'); params.push(user.id); }
      if (status === 'late') where.push("i.status = 'sent' AND i.due_on < today()");
      else if (status !== 'any') { where.push('i.status = ?'); params.push(status); }
      if (search) { where.push('(i.invoice_no LIKE ? OR c.name LIKE ? OR p.name LIKE ?)'); params.push(...Array(3).fill(`%${search}%`)); }
      const rows = await all(`SELECT i.*, c.name AS client, c.state_code AS client_state, p.name AS project FROM invoices i JOIN clients c ON c.id = i.client_id JOIN projects p ON p.id = i.project_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY i.due_on, i.id LIMIT 20`, params);
      const settings = await getSettings();
      return json({ shown: rows.length, invoices: await Promise.all(rows.map(async (i) => { const m = await moneyFor(i, settings); return { invoice_id: i.id, invoice_no: i.invoice_no, client: i.client, project: i.project, period: i.period, status: i.status, due_on: i.due_on, total_inr: m.total, balance_inr: m.balance }; })) });
    },
  },
  {
    name: 'billing_overview', description: 'Totals for stuck money, unbilled work, pipeline and expected cash. Managers and finance only.', leadOnly: true,
    schema: z.object({}),
    run: async () => { const d = await dashboard(); return json({ kpis: d.kpis, pipeline: d.pipeline, month_end_readiness: d.readiness }); },
  },
  {
    name: 'unbilled_and_leakage', description: 'Work not invoiced, duplicate invoices and off-rate lines. Managers and finance only.', leadOnly: true,
    schema: z.object({}),
    run: async () => { const l = await leakage(); return json({ totals: l.totals, unbilled: l.unbilled.slice(0, 10), duplicates: l.duplicates.slice(0, 5), off_rate: l.off_rate.slice(0, 5) }); },
  },
  {
    name: 'client_payment_behaviour', description: 'How reliably each client pays. Managers and finance only.', leadOnly: true,
    schema: z.object({}),
    run: async () => json((await clientsOverview()).map((c) => ({ client: c.name, grade: c.grade, score: c.score, terms_days: c.terms, average_days: c.avg_days, past_due_inr_before_gst: c.past_due_amount, advice: c.advice }))),
  },
];

const mayActOn = async (user, id) => { const t = await getTask(id); return t && (isLead(user) || t.owner_id === user.id) ? t : null; };
const refused = (error) => ({ error });

const writeDefs = [
  {
    name: 'set_task_status', description: 'Propose marking a task blocked (with a reason) or open again.',
    schema: z.object({ task_id: z.number().int().positive(), status: z.enum(['open', 'blocked']), blocker_reason: z.enum(BLOCKERS).optional() }),
    async describe({ task_id, status, blocker_reason }, { user }) {
      const t = await mayActOn(user, task_id);
      if (!t) return refused('That task was not found.');
      if (t.status === 'done') return refused('A finished task cannot be changed by the assistant.');
      if (status === 'blocked' && !blocker_reason) return refused(`A blocker reason is needed: ${BLOCKERS.join(', ')}.`);
      return { summary: status === 'blocked' ? `Mark "${t.title}" as blocked: ${blocker_reason}` : `Reopen "${t.title}"` };
    },
    async execute({ task_id, status, blocker_reason }, { user }) {
      const r = await setTaskStatus(task_id, { status, blocker_reason, byUserId: user.id, actor: user });
      return r.error ? refused(r.error) : { ok: true };
    },
  },
  {
    name: 'snooze_task', description: 'Propose giving a task 1 to 14 more days before reminders resume.',
    schema: z.object({ task_id: z.number().int().positive(), days: z.number().int().min(1).max(14) }),
    async describe({ task_id, days }, { user }) {
      const t = await mayActOn(user, task_id);
      if (!t) return refused('That task was not found.');
      if (t.status === 'done') return refused('A finished task cannot be snoozed.');
      return { summary: `Snooze "${t.title}" for ${days} day(s)` };
    },
    async execute({ task_id, days }, { user }) {
      const r = await setTaskStatus(task_id, { snooze_days: days, byUserId: user.id, actor: user });
      return r.error ? refused(r.error) : { ok: true };
    },
  },
  {
    name: 'record_payment_promise', description: 'Propose logging that a client promised to pay an invoice on a date. This does not record a payment.',
    schema: z.object({ invoice_id: z.number().int().positive(), promised_on: z.string().describe('YYYY-MM-DD'), promised_by: z.string().min(1).max(80), note: z.string().max(200).optional() }),
    async describe(args, { user }) {
      const r = await checkPromise(user, args.invoice_id, args);
      return r.error ? refused(r.error) : { summary: `Log a promise on ${r.invoice.invoice_no}: ${args.promised_by.trim()} will pay by ${args.promised_on}` };
    },
    async execute(args, { user }) {
      const r = await addPromise(user, args.invoice_id, args);
      return r.error ? refused(r.error) : { ok: true };
    },
  },
];

export const isWrite = (name) => writeDefs.some((d) => d.name === name);

/** The tools this person may use. ctx = { user, ip, sources: [] } */
export function toolsFor(ctx) {
  const defs = [...readDefs.filter((d) => !d.leadOnly || isLead(ctx.user)), ...writeDefs];
  return defs.map((d) => tool(async () => '', { name: d.name, description: d.description, schema: d.schema }));
}

const find = (list, call, ctx) => {
  const d = list.find((x) => x.name === call.name);
  if (!d || (d.leadOnly && !isLead(ctx.user))) return { problem: 'That tool is not available to you.' };
  const parsed = d.schema.safeParse(call.args || {});
  return parsed.success ? { d, args: parsed.data } : { problem: `The arguments were not valid: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` };
};

export async function runRead(call, ctx) {
  const { d, args, problem } = find(readDefs, call, ctx);
  if (problem) return problem;
  try { return await d.run(args, ctx); } catch (e) { console.error('Assistant tool failed', call.name, e.message); return 'That information could not be loaded.'; }
}

/** Validates a proposed change and writes, from the database, the sentence the person is asked to approve. */
export async function describeWrite(call, ctx) {
  const { d, args, problem } = find(writeDefs, call, ctx);
  if (problem) return refused(problem);
  return d.describe(args, ctx);
}

/** Runs an approved change. Permissions are checked again here, at the moment of writing. */
export async function runWrite(call, ctx) {
  const { d, args, problem } = find(writeDefs, call, ctx);
  if (problem) return refused(problem);
  const check = await d.describe(args, ctx);
  if (check.error) return check;
  const result = await d.execute(args, ctx);
  if (result.ok) {
    try { await audit({ user: ctx.user, ip: ctx.ip }, 'assistant_action', 'assistant', args.task_id ?? args.invoice_id, `${check.summary} (approved on screen)`); }
    catch (e) { console.error('Could not log an assistant change', e.message); } // the change is saved, so report it as done
  }
  return result.ok ? { ok: true, done: check.summary } : result;
}
