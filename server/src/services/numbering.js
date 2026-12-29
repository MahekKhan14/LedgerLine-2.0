/**
 * Invoice numbers run in one consecutive series per financial year (1 April to 31 March), for example LL/26-27/0001.
 * That is 13 characters, within the 16 allowed on a GST invoice, using only letters, digits, "/" and "-".
 * The counter row is locked while a number is taken, and the number is only used if the surrounding transaction commits,
 * so a failed invoice never leaves a gap.
 */
export const INVOICE_PREFIX = (process.env.INVOICE_PREFIX || 'LL').replace(/[^A-Za-z0-9]/g, '').slice(0, 4) || 'LL';

/** '2026-10-21' -> '2026-27'. */
export function fiscalYear(dateStr) {
  const [y, m] = String(dateStr).slice(0, 10).split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
export const formatInvoiceNo = (fy, n) => `${INVOICE_PREFIX}/${fy.slice(2)}/${String(n).padStart(4, '0')}`;

/** Must run inside a transaction. `db` is { run, get }. */
export async function nextInvoiceNo(db, onDate) {
  const fy = fiscalYear(onDate);
  await db.run('INSERT INTO invoice_counters (fy, last_no) VALUES (?, 0) ON DUPLICATE KEY UPDATE fy = fy', [fy]);
  const row = await db.get('SELECT last_no FROM invoice_counters WHERE fy = ? FOR UPDATE', [fy]);
  const n = row.last_no + 1;
  await db.run('UPDATE invoice_counters SET last_no = ? WHERE fy = ?', [n, fy]);
  return formatInvoiceNo(fy, n);
}
