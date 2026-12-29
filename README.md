# Ledgerline 2.0

Billing, invoicing and resource management in one place, with task reminders that reach people on Teams and email.

Ledgerline connects three things that usually live in separate files: who worked (resources), what was billable (billing records) and what was charged and collected (invoices and payments). Every invoice step becomes a task, and a "Not yet" opens one-click reminders, escalations and reply links.

Version 2.0 runs on **MySQL 8**, sends invoices to clients for real (PDF by email), numbers them in a GST-style series, keeps every source record exactly as received, and ships with tests that prove it.

## Quick start (demo, 10 minutes)

You need **Node 22.12 or newer** (22.22 or newer to run the interface tests) and **MySQL 8.0 or newer**.

```bash
# 1. Create the database and user (edit the password inside the file first).
mysql -u root -p < server/scripts/mysql-setup.sql

# 2. Configure.
cp server/.env.example server/.env
#    In server/.env set: DEMO_MODE=true, DB_PASSWORD, JWT_SECRET and DATA_KEY (two different random values, 32+ characters):
#    node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"

# 3. Install, build, run.
npm run install:all
npm run build
npm start                # open http://localhost:4000
```

Tables are created automatically on first start (versioned migrations). In demo mode a sample company is loaded, and you can sign in with one click, or with any sample email and the `DEMO_PASSWORD` from `server/.env`. For development with hot reload use `npm run dev` (app on http://localhost:5173).

## Going live (secure mode)

1. In `server/.env`: `DEMO_MODE=false`, `NODE_ENV=production`, `BASE_URL=https://your.address`, `JWT_SECRET`, `DATA_KEY`, the `DB_*` settings, `ADMIN_EMAIL` and `ADMIN_NAME`, and SMTP settings so invoices, reminders and password resets can be emailed.
2. Start. On an empty database the first finance lead is created. If `ADMIN_PASSWORD` is empty or weak, a one-time password is printed once in the server log and must be changed at first sign in. Finance leads must then set up authenticator-app two-factor sign in before anything else works.
3. Use **People and access** to add everyone, and **Settings** for company name, GSTIN, state, address, bank details and the privacy contact. An invoice cannot be emailed until the company name is set.
4. Back up `DATA_KEY` with your other secrets. It encrypts two-factor secrets and personal Teams webhooks. If it is lost, people set those up again.

| | Demo mode | Secure mode |
|---|---|---|
| Data | Sample data, dates relative to today | Empty |
| Sign in | Email and password, plus one-click shortcut | Email and password only, two-factor for finance leads |
| Reset button | Yes | No (the API refuses) |
| With `NODE_ENV=production` | **The server refuses to start** | Yes |

## What is new in 2.0

**Database.** MySQL 8 (InnoDB, utf8mb4) with a connection pool, transactions that stay on one connection, money in `DECIMAL(14,2)`, real `DATE` and `DATETIME` columns in UTC, foreign keys and CHECK constraints, and numbered migrations in `server/src/migrations` (a MySQL lock stops two servers migrating at once). The old single-file database is gone. "Ask your data" still runs the model's SQL on a throwaway in-memory SQLite copy that holds only allowed columns, so the model can never touch MySQL.

**Invoices.**
- Consecutive numbers per financial year (April to March), for example `LL/26-27/0001`: 13 characters, within the 16 allowed on a GST invoice. The counter row is locked while a number is taken, so concurrent invoices never share a number and a failed invoice leaves no gap. Change the prefix with `INVOICE_PREFIX`.
- A real server-side PDF tax invoice (CGST/SGST or IGST, amount in words, bank details).
- **"Sent" now means sent.** An invoice is emailed to the client's billing address (from the customer system) with the PDF attached, or the person records how they sent it another way, in their own words. The send task cannot be ticked off without one of the two, and a one-click reply link can never mark an invoice sent or approve it. Every attempt is kept with a fingerprint of the PDF.
- Pagination on the invoice list (the old 300 row cap is gone) and CSV export of everything that matches.

**Reminders.**
- Teams messages to the **shared channel** are now a short pointer only: no amounts, no task text, no one-click links, because everyone in a channel can read and click. Each person can connect their **own** Teams webhook (My Teams, stored encrypted) to receive the full message and the one-click buttons privately.
- One-click links are tied to the person they were sent to. Opening a link (as an email scanner does) changes nothing; only confirming does.
- Escalation and bulk reminders fall back from a deactivated manager to the owner, and skip cleanly when nobody active can receive them.

**Accounts.**
- Forgotten password by email: a link that works once and expires in 30 minutes, stored only as a hash, with the same answer for known and unknown addresses. A reset also unlocks the account and ends open sessions.
- Sign in attempts are limited per address by **failed** attempts only, so one person guessing cannot lock everyone out.
- Two-factor secrets are encrypted with their own `DATA_KEY` (rotating `JWT_SECRET` no longer breaks two-factor sign in), and recovery codes are 64-bit and stored as keyed hashes.

**AI.**
- Settings has a **Test the connection** button that makes a real call. "Working" appears only after it succeeds, and a failure shows Google's own reason. If the key looks like a Vertex AI key (starts with `AQ.`), the message says Ledgerline needs a Gemini Developer API key from Google AI Studio.

**Operations.**
- `GET /healthz` (database check, no secrets), structured JSON logs with a request id on every response, reply-link secrets masked in logs, an optional `ALERT_WEBHOOK_URL` for unexpected errors, and a graceful shutdown that finishes requests before closing the pool.
- API answers carry `Cache-Control: no-store`.
- `npm run backup`, `npm run restore`, and `npm run drill` (see below).

**Fixes.** Reversing a payment reopens the follow-up at the ex-GST amount like every other follow-up (it used the GST-inclusive figure). The sample data no longer depends on the day of the month (early in a month the review screens used to look thin). The demo schema can no longer be wiped by running a script. A first start without `ADMIN_EMAIL` used to leave half-seeded data and crash on the next start; it now checks before writing anything and seeds atomically.

## Source data stays original

Ledgerline is the working layer, not the master. Projects, people, assignments, leave, tasks and hours stay in the systems that own them. Ledgerline reads them in and never edits what it read.

- Every mirrored record keeps `source_system` and `source_id`, and a column `raw_json` holding the record **exactly as the source sent it**, beside the mapped columns. The mapping is a convenience; the original is always retrievable.
- Only the sync engine writes the mirror tables, and a test fails the build if any other file contains code that does.
- Managers' comments, follow-ups, flags, blockers and AI notes live in their own `app_*` tables, keyed to the source record. A test confirms that annotating a record leaves the source row and its hash untouched.
- Fields that come from a source (for example a client's name, GSTIN, state, address, billing email and terms) cannot be edited in Ledgerline. A client's billing email, for example, is added in the customer system.
- Write-back to a source is off by default, limited to comments, notes, blocked flags and task status, needs approval by a second person, is idempotent, and is refused if the record changed at the source meanwhile.

How feeds work (all in `server/src/sync/`, managed on the **Data sync** page): a controlled upload, a scheduled file drop, or a scheduled call to an approved HTTPS API (hosts in `SYNC_ALLOWED_HOSTS`, tokens in `SYNC_TOKEN_*`, redirects refused); a field mapping per feed; full or incremental loads (with a guard against removing more than 30% at once); validation and duplicate checks; failed records kept as received and retried after 5 min, 30 min, 2 h, 6 h and 24 h; reconciliation of control totals and hours against billing; and an audit of every run and every field-level change.

## Operations

| Task | Command |
|---|---|
| Apply schema changes ahead of time (the server also does this on start) | `npm run migrate` |
| Back up (compressed, consistent; keeps the newest `BACKUP_KEEP`, default 14) | `npm run backup` |
| Restore into an **empty** database (refuses a populated one without `--force`) | `npm run restore -- <file> <database>` |
| Prove a backup restores (restores into a scratch database, compares every table and the invoice totals, deletes the scratch copy) | `npm run drill` |
| Reload the sample company (demo mode only) | `npm run db:setup` |

Backups need `mysqldump` and `mysql` on the PATH. Schedule `npm run backup` daily (cron or Task Scheduler) and run `npm run drill` monthly: a backup you have never restored is a hope, not a backup.

Point an uptime monitor at `/healthz`. Logs are JSON lines on stdout (set `LOG_FORMAT=pretty` for reading); run behind a process manager (systemd, pm2, a container) that restarts the server and a reverse proxy that terminates HTTPS, and set `TRUST_PROXY=1`.

## Tests

```bash
npm test                  # smoke, data, features and secure-mode suites, each on a brand new database and a fresh server
npm run test:ui           # the same, plus the interface tests (jsdom, against the live server)
npm test --prefix server -- --real-clock   # use today's date instead of the frozen mid-month date
```

`npm test` needs a MySQL user that may create and drop `<DB_NAME>_test` (the file `server/scripts/mysql-setup.sql` creates one). It never touches your real database. What each suite covers:

| Suite | Checks | Covers |
|---|---|---|
| smoke | 85 | sign in, lockout, consent, role access, approvals, payments, GST documents, users, audit, settings |
| data | 64 | mapping, sync, retry, removal guard, overlays, billing review, write-back, TDS, IRN, two-factor |
| features | 111 | invoice numbering (including 25 at once and a failed one), sending, PDF, password reset, Teams routes, reply links, AI test, sign-in throttling, backup drill, source integrity |
| secure | 45 | refusal of unsafe settings, first administrator, forced password change, mandatory two-factor, an empty installation on every screen, security headers |
| ui | 9 | forgot password, reset page, send panel, AI panel, My Teams |

## Verification record

This build was run, not just written. On MySQL 8.0.46 with Node 22.23: smoke 85/85, data 64/64, features 111/111, secure 45/45 and ui 9/9, both on a frozen date and on the real date, from a fresh install of the packaged zip. A restore drill passed (43 tables, identical row counts and invoice totals).

**Dependencies:** `npm audit` reports 0 vulnerabilities for the server, for the client's production code, and for the client's build and test tooling (which is why those tools are on recent major versions and need Node 22).

**Not verified, and why:** a real browser was not available, so the interface was checked in jsdom and by build, not by eye (the invoice PDF was rendered and looked at). Real SMTP, Microsoft Teams and Gemini services were not called (SMTP and Teams were tested against local capture and mock endpoints, Gemini against a mock); try each once with the buttons provided (email an invoice to yourself, My Teams, Test the connection). MariaDB and MySQL versions other than 8.0.46 were not tested. No load or performance test was run. The CI file in `.github/workflows` was written but could not be executed here.

## Roles

| Role | Can do |
|---|---|
| Employee | Own queue and own invoices, send messages about own tasks, log promises on own invoices, send own invoices |
| Manager | Everything operational: dashboards, all invoices and clients, approve (not own), record payments, reminders, import, leakage, Ask your data |
| Finance lead | Everything a manager can, plus People and access, Settings, reversing payments, Activity log, AI test |

## Known limits (please read before real use)

- **No upgrade path from 1.x data.** 1.x kept a single database file and 2.0 uses MySQL; there is no importer. Sample data does not matter, but if you entered real invoices or payments in 1.x, export them first. Source data is reloaded through the Data sync page.
- **No real source systems are connected.** The adapters are generic (upload, file drop, HTTPS API) and the demo uses generated data. Which products hold your projects, people, leave and hours decides the field mappings you enter.
- **Not built, because they need something only you can supply:** single sign-on (your identity provider), generating e-invoice IRNs (GST portal or provider credentials; you can paste an IRN), and one-click Teams buttons in a shared channel (a shared channel cannot tell who clicks, so it gets a pointer instead; use personal webhooks, or a Teams bot, for private delivery).
- **Invoice numbers** follow the GST format limits, but confirm the series and any e-invoicing obligations with your CA.
- The PDF uses "Rs." because the standard PDF fonts have no rupee sign.
- "Ask your data" copies the allowed tables for each question. Fine for a team's data; it is not meant for millions of rows.
- Terms and Privacy are a starting text, not legal advice. Have a lawyer review them and update them to cover synced HR and timesheet data.
- Money is exact to the paisa in the database. Line amounts are rounded per line on documents, so a very large invoice can differ from its total by a paisa.

## Project layout

```
server/
  .env.example              settings reference (copy to .env, which is private: never share it)
  scripts/                  mysql-setup.sql, migrate, backup, restore, drill, setup, test-all
  src/config.js             mode, secrets, database, frozen clock
  src/db.js                 pool, transactions, migrations, first start
  src/migrations/           001 core, 002 sync and mirrors, 003 invoicing and accounts
  src/auth.js               sign in, sessions, CSRF, consent, 2FA, password reset
  src/routes.js             API with role checks
  src/routes-data.js        projects, hours, review, overlay, write-back, sync console
  src/reply.js              one-time reply links
  src/sync/                 entities, mapper, engine, adapters, projection, recon, rules, write-back, demo data
  src/services/             invoicing, numbering, delivery, pdf, payments, GST, documents, tasks, notify, insights, ai, sandbox, audit
  tests/                    smoke, data, features, secure
client/src/                 App.jsx, ui.jsx, api.js, pages/
client/tests/               ui.test.jsx
```
