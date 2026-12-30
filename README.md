

# LedgerLine 2.0 — Full-Stack Resource, Billing & Invoicing Management Platform

> A full-stack platform connecting resource management, billing records, invoicing, payment tracking and automated delivery workflows through a unified application.

**Status:** Ongoing Development

---

## What is LedgerLine 2.0?

LedgerLine 2.0 is a full-stack resource and financial operations management platform designed to bring resource records, billing activities and invoice workflows into one centralized system.

The platform connects three essential business areas: **who worked (resources), what was billable (billing records), and what was charged and collected (invoices and payments).**

Built with React, Node.js, Express.js and MySQL 8, it provides structured data synchronization, billing reconciliation, invoice generation, payment tracking, task management and automated reminders.

The platform also integrates Google's Gemini API for AI-assisted insights and natural-language interaction with business data.

---

## Features

### Resource & Workforce Management

- Centralized management of people, projects and resource assignments.
- Resource records covering leave, tasks and working hours.
- Synchronization of resource data from external sources.
- Project observations, follow-ups, comments and operational flags.
- Preservation of original source records alongside mapped application data.

### Billing & Invoicing Management

- Billing record management and reconciliation against resource data.
- Invoice generation with sequential financial-year-based numbering.
- GST-oriented invoice calculations supporting CGST, SGST and IGST.
- Server-side PDF invoice generation with financial and company details.
- Payment tracking, payment recording and reversal workflows.
- Invoice records, client information and financial summaries.

### Data Synchronization & Reconciliation

- Modular synchronization engine with configurable data adapters.
- Support for controlled uploads, scheduled file imports and approved HTTPS API feeds.
- Field mapping, data projection and input validation.
- Duplicate detection and incremental or full data synchronization.
- Reconciliation of resource hours and billing control totals.
- Retry handling for failed records and controlled write-back workflows.
- Audit tracking of synchronization activities and data changes.

### Delivery, Reminders & Workflow Automation

- Task generation for invoice and operational workflows.
- Automated reminders and escalation workflows.
- Email-based invoice delivery with PDF attachments.
- Microsoft Teams notification integration.
- Personal notification channels and one-click reply workflows.
- Queue and task management for pending activities.
- Tracking of invoice delivery attempts and follow-up actions.

### AI-Powered Insights

- Optional Google Gemini API integration.
- AI-assisted financial insights and business summaries.
- Natural-language interaction with business data through Ask Your Data.
- Restricted SQL execution using an isolated in-memory SQLite environment.
- AI connection verification through application settings.

### Assistant and Knowledge

- Document library (text, Markdown, CSV, PDF) with chunking, Gemini embeddings and vector search, filtered by role.
- Grounded answers with source citations, built with LangChain prompt templates and chains.
- A LangGraph agent with role-checked tools. Every change waits for on-screen approval, and saved state survives restarts.
- Guardrails on input and output: blocked requests, hidden secrets and identity numbers, checked citations and rupee amounts.
- Setup, limits and a walkthrough: [docs/AI-GUIDE.md](docs/AI-GUIDE.md).

### Authentication & Application Security

- JWT-based authentication and session management.
- Password hashing and secure password reset workflows.
- Time-based One-Time Password (TOTP) two-factor authentication.
- Role-based access for employees, managers and finance leads.
- Account lockout and sign-in attempt protection.
- Audit logging and controlled access to sensitive operations.
- Encrypted storage of two-factor secrets and personal Teams webhooks.

### Database & System Reliability

- MySQL 8 relational database architecture using InnoDB.
- Version-controlled database migrations.
- Foreign-key relationships and database constraints.
- Transaction-based operations and connection pooling.
- Financial data precision using DECIMAL columns.
- Automated backup, restore and recovery-drill scripts.
- Application health checks and structured logging.
- Automated backend and frontend test suites.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React.js, Vite, JavaScript |
| Backend | Node.js, Express.js |
| Database | MySQL 8, SQL |
| API Development | REST APIs |
| AI / LLM | Google Gemini API, LangChain, LangGraph |
| Authentication | JWT, TOTP, Role-Based Access Control |
| Data Integration | Sync Engine, Adapters, Mapping, Reconciliation |
| Communication | Nodemailer, Microsoft Teams Webhooks |
| Document Generation | PDFKit |
| Testing | Node.js Test Suites, Vitest, Testing Library |
| CI | GitHub Actions |
| Version Control | Git, GitHub |

---

## System Architecture

LedgerLine follows a modular full-stack architecture that separates frontend interactions, backend services, relational database operations, synchronization workflows and AI-assisted functionality.

**Application Flow:**

```text
              React Frontend (Vite)
                       |
                       v
             Node.js / Express Backend
                       |
                       v
              REST API & Services
                       |
          +------------+------------+
          |            |            |
          v            v            v
      MySQL 8      Sync Engine    AI Services
          |            |            |
          v            v            v
     Resource &    Data Mapping   Gemini API
     Billing       Reconciliation
     Records       & Write-back
          |
          v
   Invoicing & Payments
          |
          v
   Delivery & Reminders
          |
          v
   Email / Teams Notifications
```

---

## Database & Data Management

LedgerLine uses MySQL 8 as its primary relational database.

Key database engineering implementations include:

- Relational schema design with foreign-key relationships.
- Versioned migrations for controlled database changes.
- Transaction-based operations for maintaining data consistency.
- Connection pooling for database connectivity.
- Structured financial data storage using precise decimal values.
- Audit records for tracking important application activities.
- Automated backup, restoration and recovery verification.

### Source Data Integrity

A key design principle is that LedgerLine acts as a working layer rather than the master system for resource data.

- Original source records are preserved using source identifiers and raw JSON data.
- Mapped fields are used for application workflows without replacing the original records.
- Application-specific comments, flags and follow-ups are stored separately.
- Source write-back is restricted, approval-based and disabled by default.

---

## AI Integration

LedgerLine integrates Google's Gemini API to extend conventional resource and financial management workflows with AI-assisted functionality.

The AI integration supports:

- AI-assisted financial insights and summaries.
- Natural-language questions about business data.
- Restricted database queries through an isolated SQLite environment.
- Connection testing and configurable API integration.

The database interaction layer uses an isolated copy of permitted data rather than allowing AI-generated queries to access the primary MySQL database directly.

---

## Local Setup

### Prerequisites

- Node.js 22.12 or newer.
- MySQL 8.0 or newer.
- Git and npm.

### Installation

**1. Clone the repository**

```bash
git clone https://github.com/MahekKhan14/LedgerLine-2.0.git
cd LedgerLine-2.0
```

**2. Configure MySQL**

Edit the database credentials in the setup script and create the database:

```bash
mysql -u root -p < server/scripts/mysql-setup.sql
```

**3. Configure environment variables**

Copy the example environment file:

```bash
cp server/.env.example server/.env
```

Configure the required database credentials, application secrets and other environment settings.

For a local demonstration, enable:

```env
DEMO_MODE=true
```

Never commit the actual `.env` file or expose application secrets.

**4. Install dependencies**

```bash
npm run install:all
```

**5. Build and start the application**

```bash
npm run build
npm start
```

Open the application at:

```text
http://localhost:4000
```

### Development Mode

For development with hot reload:

```bash
npm run dev
```

The frontend runs through Vite, while the backend runs with Node.js watch mode.

### Testing

Run the automated backend test suites:

```bash
npm test
```

Run the backend and interface test suites:

```bash
npm run test:ui
```

The test setup uses a separate test database and is designed to avoid modifying the application's main database.

---

## Project Structure

```text
LedgerLine-2.0/
│
├── .github/
│   └── workflows/
│       └── ci.yml
│
├── client/
│   ├── public/
│   ├── src/
│   │   ├── pages/
│   │   │   ├── Overview.jsx
│   │   │   ├── Records.jsx
│   │   │   ├── Clients.jsx
│   │   │   ├── Sync.jsx
│   │   │   ├── Delivery.jsx
│   │   │   ├── Insight.jsx
│   │   │   ├── Admin.jsx
│   │   │   ├── TwoFactor.jsx
│   │   │   └── ...
│   │   ├── App.jsx
│   │   ├── api.js
│   │   ├── ui.jsx
│   │   └── styles.css
│   └── tests/
│
├── server/
│   ├── scripts/
│   │   ├── mysql-setup.sql
│   │   ├── migrate.js
│   │   ├── backup.js
│   │   ├── restore.js
│   │   ├── drill.js
│   │   └── test-all.js
│   │
│   ├── src/
│   │   ├── ai/
│   │   ├── migrations/
│   │   ├── services/
│   │   ├── sync/
│   │   ├── auth.js
│   │   ├── db.js
│   │   ├── routes.js
│   │   ├── routes-data.js
│   │   └── index.js
│   │
│   └── tests/
│       ├── smoke.mjs
│       ├── data.mjs
│       ├── features.mjs
│       ├── secure.mjs
│       └── assistant.mjs
│
├── package.json
└── README.md
```

---

## What This Demonstrates

- **Full-Stack Engineering** — Building a modular application using React, Node.js and Express.js.
- **Backend Engineering** — Developing REST APIs, reusable services and automated business workflows.
- **Database Engineering** — Implementing relational database architecture, MySQL transactions and versioned migrations.
- **Resource & Financial Management** — Connecting resource records, billing activities, invoices and payment workflows.
- **Data Engineering** — Developing synchronization, field mapping, validation and reconciliation mechanisms.
- **AI Integration** — Integrating Gemini API for AI-assisted insights and natural-language data interaction.
- **Application Security** — Implementing JWT authentication, TOTP-based 2FA, role-based access and audit logging.
- **System Reliability** — Building automated tests, backup and restore workflows and application health checks.

---

## Development Purpose

LedgerLine 2.0 is an ongoing full-stack engineering project focused on connecting resource management with billing and invoicing workflows.

The project explores how structured data synchronization, relational database engineering, workflow automation and AI integration can simplify business operations while maintaining data integrity and application security.

---

**Mahek Khan**



