// Made-up policy documents for trying the assistant in demo mode.
export const SAMPLES = [
  { title: 'Sample: invoicing and approval policy', visibility: 'all', text: `Invoicing and approval policy (sample)

Timesheets for a month must be approved by the project manager by the third working day of the next month.

Invoices are raised by the fifth working day. Every invoice must be approved by a manager or finance lead before it is sent. Nobody may approve an invoice they own.

Approved invoices are sent to the client within two working days, with the PDF attached. If the client needs a purchase order number, the invoice waits until it arrives and the task is marked blocked with the reason PO missing.` },
  { title: 'Sample: payment follow-up policy', visibility: 'all', text: `Payment follow-up policy (sample)

On the due date the task owner sends a polite reminder. Seven days after the due date the owner calls the client's accounts team and records any promise to pay.

If an invoice is more than 30 days late, the manager is informed and new work for that client needs the finance lead's agreement.

A disputed rate is marked as blocked with the reason Rate dispute, and the manager resolves it within five working days.` },
  { title: 'Sample: credit notes and write-offs', visibility: 'lead', text: `Credit notes and write-offs (sample, managers and finance only)

A credit note above 25,000 rupees needs written approval from the finance lead. Write-offs are reviewed once a quarter. No balance is written off before 180 days of documented follow-up.` },
];
