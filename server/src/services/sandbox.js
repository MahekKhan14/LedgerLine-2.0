import { Worker } from 'worker_threads';
import { all, todayStr } from '../db.js';

// The only tables and columns "Ask your data" can see. No emails, password hashes, tokens,
// message bodies or AI logs are ever copied into the sandbox.
export const SANDBOX_TABLES = {
  users: ['id', 'name', 'role', 'manager_id'],
  clients: ['id', 'name', 'payment_terms_days', 'avg_days_to_pay'],
  projects: ['id', 'client_id', 'name', 'billing_type', 'rate_per_day', 'owner_id'],
  resources: ['id', 'name', 'title'],
  allocations: ['id', 'resource_id', 'project_id', 'start_date', 'end_date', 'billable_pct'],
  invoices: ['id', 'invoice_no', 'client_id', 'project_id', 'period', 'amount', 'status', 'raised_on', 'due_on', 'approved_on', 'sent_on', 'paid_on', 'owner_id', 'gst_rate'],
  billing_records: ['id', 'resource_id', 'project_id', 'period', 'billable_days', 'rate', 'invoice_id'],
  tasks: ['id', 'title', 'kind', 'invoice_id', 'project_id', 'owner_id', 'due_date', 'status', 'blocker_reason', 'amount_at_stake', 'nudge_count', 'completed_at'],
  task_history: ['task_id', 'from_status', 'to_status', 'at'],
  notification_logs: ['task_id', 'channel', 'recipient_user_id', 'trigger_type', 'status', 'created_at'],
  promises: ['id', 'invoice_id', 'promised_on', 'promised_by', 'note'],
  payments: ['id', 'invoice_id', 'amount', 'paid_on', 'method'],
};

const fail = (message) => Object.assign(new Error(message), { status: 400 });

/** Runs one SELECT against a throwaway in-memory copy, in a worker that is stopped after 4 seconds. */
export async function runSandboxed(sql) {
  const tables = await Promise.all(Object.entries(SANDBOX_TABLES).map(async ([name, columns]) => ({
    name,
    columns,

    rows: (await all(
      `SELECT ${columns.join(', ')} FROM ${name}${name === 'payments' ? ' WHERE voided_at IS NULL' : ''}`
    )).map((r) => columns.map((c) => r[c]))
  })));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./sandbox-worker.js', import.meta.url), { workerData: { tables, sql, today: todayStr() }, resourceLimits: { maxOldGenerationSizeMb: 192 } });
    const timer = setTimeout(() => { worker.terminate(); reject(fail('That question took too long to answer. Try something narrower.')); }, 4000);
    worker.once('message', (m) => { clearTimeout(timer); worker.terminate(); if (m.error) reject(fail('The database could not run that query. Try rephrasing the question.')); else resolve(m); });
    worker.once('error', () => { clearTimeout(timer); reject(fail('The database could not run that query. Try rephrasing the question.')); });
  });
}
