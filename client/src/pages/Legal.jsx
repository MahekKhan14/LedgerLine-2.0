import React, { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';

const Mark = () => (
  <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#0f4c5c" /><path d="M10 7v18h13" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" /><path d="M15 17h8" stroke="#e0a43a" strokeWidth="3.2" strokeLinecap="round" /></svg>
);

const versionDate = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
const Unset = ({ children }) => <span className="unset" title="An administrator has not filled this in yet">{children}</span>;

/** Shared page for Terms and Privacy: header, contents list, text, and links to the other document. */
export function LegalPage({ doc, pub, signedIn }) {
  const company = pub?.company_name || '';
  const who = company;
  const { hash, pathname } = useLocation();
  useEffect(() => {
    const el = hash ? document.getElementById(hash.slice(1)) : null;
    if (el) el.scrollIntoView(); else window.scrollTo(0, 0);
  }, [hash, pathname]);
  const content = doc === 'terms' ? termsContent({ pub, company, who }) : privacyContent({ pub, company, who });
  const other = doc === 'terms' ? ['/privacy', 'Privacy policy'] : ['/terms', 'Terms of use'];
  return (
    <div className="legal-page">
      <a className="skip" href="#legal-body">Skip to the text</a>
      <header className="legal-top">
        <Link to="/" className="legal-brand"><Mark /> Ledgerline</Link>
        <nav aria-label="Legal documents" className="legal-tabs">
          <Link to="/terms" aria-current={doc === 'terms' ? 'page' : undefined}>Terms of use</Link>
          <Link to="/privacy" aria-current={doc === 'privacy' ? 'page' : undefined}>Privacy policy</Link>
        </nav>
        <Link className="btn ghost sm" to="/">{signedIn ? 'Back to Ledgerline' : 'Back to sign in'}</Link>
      </header>
      <div className="legal-wrap">
        <div className="legal-head">
          <h1>{content.title}</h1>
          <p className="muted">Version {pub?.legal_version} · Last updated {versionDate(pub?.legal_version)}</p>
          {pub?.demo && <div className="note warn" role="note"><strong>Demo build.</strong> This copy runs on sample data. Treat the text below as a starting point and have it reviewed before real use.</div>}
        </div>
        <div className="legal-grid">
          <nav className="toc" aria-label="On this page">
            <details open={typeof window === 'undefined' || window.innerWidth > 960}>
              <summary>On this page</summary>
              <ol>{content.sections.map((s) => <li key={s.id}><a href={`#${s.id}`}>{s.title}</a></li>)}</ol>
            </details>
          </nav>
          <article id="legal-body" className="legal-body" tabIndex={-1}>
            <div className="summary-box"><h2 className="h-sum">In short</h2><ul>{content.summary.map((t) => <li key={t}>{t}</li>)}</ul></div>
            {content.sections.map((s) => (
              <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`}>
                <h2 id={`${s.id}-h`}>{s.title}</h2>
                {s.body}
              </section>
            ))}
            <footer className="legal-foot">
              <span>Questions about this document? {pub?.privacy_contact_email ? <a href={`mailto:${pub.privacy_contact_email}`}>{pub.privacy_contact_email}</a> : <Unset>Contact your Ledgerline administrator</Unset>}</span>
              <Link to={other[0]} className="btn ghost sm">Read the {other[1]} →</Link>
            </footer>
          </article>
        </div>
      </div>
    </div>
  );
}

function termsContent({ pub, company, who }) {
  return {
    title: 'Terms of use',
    summary: [
      'Ledgerline is a work tool. Use it only for your organisation’s billing, invoicing and resource work.',
      'You are responsible for what is done with your account and for messages you send. AI drafts are suggestions, not decisions.',
      'Figures and tax amounts help you decide; always check them against your accounting records before you rely on them.',
      'Everything that changes money or access is recorded in an audit trail.',
    ],
    sections: [
      { id: 'about', title: '1. About these terms', body: (<>
        <p>These terms cover your use of Ledgerline, the billing, invoicing and resource tool run by {company ? <strong>{company}</strong> : <Unset>your organisation</Unset>} (&ldquo;we&rdquo;). By signing in and accepting them you agree to follow them. If your organisation has a separate written agreement with us, that agreement takes priority where the two differ.</p>
        <p>When these terms change in a way that matters, you will be asked to read and accept the new version before you carry on.</p></>) },
      { id: 'accounts', title: '2. Your account and sign in', body: (<>
        <ul>
          <li>Only people your organisation has authorised may have an account. Accounts are personal. Do not share your password or sign in as someone else.</li>
          <li>Choose a password of at least 12 characters that you do not use anywhere else. A one-time password given to you must be changed at first sign in.</li>
          <li>After five wrong passwords an account is locked for 15 minutes. Sessions end after 8 hours, and when your password is changed or your access is removed.</li>
          <li>Tell your administrator straight away if you think someone else knows your password or has used your account.</li>
        </ul></>) },
      { id: 'use', title: '3. Acceptable use', body: (<>
        <p>Use Ledgerline for your organisation’s own work. Do not:</p>
        <ul>
          <li>look at, change or export records you have no work reason to touch;</li>
          <li>try to get around approvals, access limits, rate limits or the audit trail, or probe the service for weaknesses;</li>
          <li>upload data you have no right to use, or files that contain malicious code;</li>
          <li>use the message tools to harass anyone or to send anything unrelated to the task at hand.</li>
        </ul>
        <p>We may suspend an account while a suspected misuse is looked into.</p></>) },
      { id: 'messages', title: '4. Messages and AI help', body: (<>
        <p>You are responsible for messages you send from Ledgerline. Read every draft before sending, including drafts written with AI. AI can be wrong, can misread a request, and should never be the only check on an amount, a date or a name. Read each change the assistant proposes before you approve it: an approved change is made in your name.</p>
        <p>Each message is logged with who sent it, who received it and whether delivery worked. One-time reply links in a message can change one task, once, within seven days.</p></>) },
      { id: 'figures', title: '5. Invoices, tax and figures', body: (<>
        <p>Totals, forecasts, readiness scores and client grades are calculated from the records in Ledgerline. They are decision support. Check important amounts against your accounting system before acting on them.</p>
        <p>GST on an invoice is worked out from the rate, state codes and GSTINs saved in Settings and on the client. You are responsible for those details being right and for your own tax filings. Ledgerline does not file returns, does not generate an e-invoice reference number (IRN), and is not tax, accounting or legal advice.</p></>) },
      { id: 'controls', title: '6. Approvals, payments and the audit trail', body: (<>
        <ul>
          <li>An invoice is approved by a manager or finance lead who is not the invoice owner.</li>
          <li>Payments are recorded against an invoice by a manager or finance lead, with a date, method and reference. Only a finance lead can reverse a payment, and must give a reason.</li>
          <li>Sign ins, approvals, payments, message sends, imports, exports of documents and changes to settings or access are recorded with the person, time and network address. People cannot edit or delete this record.</li>
        </ul></>) },
      { id: 'availability', title: '7. Availability and changes', body: (<>
        <p>We work to keep Ledgerline available but do not promise it will always be. It may be unavailable for maintenance or because of problems we do not control. A copy of the database is kept each day for 14 days to help recover from mistakes or failures. Features can change.</p></>) },
      { id: 'liability', title: '8. Responsibility', body: (<>
        <p>Ledgerline is provided as a work aid. To the extent the law allows, we are not responsible for losses that come from relying on a figure, draft or reminder without checking it, from delays in messages being delivered by Teams or email, or from events outside our control. Nothing here limits any right you have that cannot be limited by law.</p></>) },
      { id: 'ending', title: '9. Ending your access', body: (<>
        <p>Your administrator can deactivate your account at any time, for example when you leave or change role. Records you created stay in the system for the periods in the <Link to="/privacy#retention">Privacy policy</Link>, because billing and audit records must be kept.</p></>) },
      { id: 'law', title: '10. Law and contact', body: (<>
        <p>The laws that apply, and the courts that can hear a dispute, are set by the agreement between your organisation and us, or, if there is none, by the law of the place where {company ? company : 'your organisation'} is registered. Questions about these terms go to {pub?.privacy_contact_email ? <a href={`mailto:${pub.privacy_contact_email}`}>{pub.privacy_contact_email}</a> : <Unset>your Ledgerline administrator</Unset>}.</p></>) },
    ],
  };
}

function privacyContent({ pub, company, who }) {
  const years = pub?.retention_years || '8';
  return {
    title: 'Privacy policy',
    summary: [
      'We keep the work data Ledgerline needs: people, clients, billing, invoices, payments, tasks and messages.',
      'Passwords are stored only as one-way hashes. The only cookie keeps you signed in; there is no advertising or tracking.',
      'If AI is switched on, the facts needed for each request are sent to Google’s Gemini. The assistant sends records you are allowed to see, and the documents added to Knowledge.',
      'You can ask to see or correct your details. Billing and audit records have to be kept for a set period.',
    ],
    sections: [
      { id: 'who', title: '1. Who is responsible', body: (<>
        <p>{company ? <strong>{company}</strong> : <Unset>Your organisation</Unset>} decides why and how personal data in Ledgerline is used, and is responsible for it. Contact: {pub?.privacy_contact_name ? `${pub.privacy_contact_name}, ` : ''}{pub?.privacy_contact_email ? <a href={`mailto:${pub.privacy_contact_email}`}>{pub.privacy_contact_email}</a> : <Unset>not yet set by your administrator</Unset>}.</p></>) },
      { id: 'collect', title: '2. What is stored', body: (<>
        <ul>
          <li><strong>Account details:</strong> name, work email, role, manager, notification preference, a one-way hash of your password, last sign in time, and failed sign in counts.</li>
          <li><strong>Security records:</strong> the time, account and network address for sign ins, failed attempts, approvals, payments, message sends, document views, imports and setting changes.</li>
          <li><strong>Business records:</strong> client names, addresses, GSTINs and contact emails; projects and billing days; invoices and payment details such as date, method and reference; tasks and their history; promises to pay (including the client contact’s name); and the messages sent through the tool.</li>
          <li><strong>Your acceptance</strong> of these documents: version, time and network address.</li>
        </ul>
        <p>We do not store card numbers or bank passwords.</p></>) },
      { id: 'why', title: '3. Why it is used', body: (<>
        <p>To let you sign in securely; to show dashboards; to rank tasks, send reminders and escalate overdue work; to raise and approve invoices, record payments and produce invoice documents; to find unbilled work; and to keep the audit trail that billing controls need. It is not used for advertising and is not sold.</p></>) },
      { id: 'cookies', title: '4. Cookies and similar storage', body: (<>
        <p>Ledgerline sets one essential cookie, <code>ll_session</code>. It keeps you signed in, cannot be read by scripts on the page, is sent only to this site, and expires after 8 hours. There are no analytics or advertising cookies. Fonts are served from this site, so your address is not sent to a font provider.</p></>) },
      { id: 'sharing', title: '5. Who it is shared with', body: (<>
        <p>Only with services that your administrator has switched on, and only what each needs:</p>
        <ul>
          <li><strong>Microsoft Teams</strong> receives reminder text and the task name through the channel webhook that is set up.</li>
          <li><strong>Your email provider</strong> receives the message text and recipient address.</li>
          <li><strong>Google (Gemini)</strong>, when AI is on: see the next section.</li>
          <li>Hosting and backup providers that run the server for your organisation.</li>
        </ul>
        <p>Some of these may process data outside India. We do not share personal data with anyone else unless the law requires it.</p></>) },
      { id: 'ai', title: '6. AI features', body: (<>
        <p>When a Gemini key is set on the server, the following is sent to Google’s Gemini service. The key stays on the server and is never sent to your browser.</p>
        <ul>
          <li><strong>Message drafts and the weekly summary:</strong> the task title, client name, amount, days overdue, and the first names or full names of the people involved, or summary figures.</li>
          <li><strong>Typing a reminder request:</strong> your sentence and the list of employee names, so it can pick filters.</li>
          <li><strong>Ask your data:</strong> your question and the layout of the tables only. The query then runs on our server, on a restricted copy that leaves out emails, password data, message text and access tokens. The result rows are not sent to Gemini.</li>
          <li><strong>Knowledge documents:</strong> the text of each document added is sent to Gemini to be indexed. When you ask about them, your question and the closest passages are sent.</li>
          <li><strong>Assistant:</strong> your messages, and the results of the look-ups it makes to answer them, such as task titles, client names, invoice numbers, amounts and staff names. It only looks up what your role may see, and it cannot change anything until you approve the change.</li>
        </ul>
        <p>Requests you type and the replies are logged for 90 days. Assistant conversations are kept for up to 30 days after their last use, and you can delete them yourself. Switch AI off by removing the key; Ledgerline then uses fixed templates and saved questions. Send real company data to an external AI service only with your organisation’s approval.</p></>) },
      { id: 'security', title: '7. How it is protected', body: (<>
        <ul>
          <li>Passwords are hashed with a slow, salted method; nobody can read them, including administrators.</li>
          <li>Every request is checked against your role, and access is re-checked each time. Removing someone’s access ends their session at once.</li>
          <li>Sign in attempts and requests are rate limited, accounts lock after repeated failures, and traffic should be served over HTTPS.</li>
          <li>The database is written safely, and a copy is kept daily for 14 days.</li>
          <li>Exported spreadsheets neutralise formula injection.</li>
        </ul>
        <p>No system is perfectly secure. If a breach affects your personal data we will tell the people affected and the relevant authority as the law requires.</p></>) },
      { id: 'access', title: '8. Who can see what', body: (<>
        <div className="scroll"><table className="legal-table">
          <thead><tr><th>Role</th><th>Can see</th></tr></thead>
          <tbody>
            <tr><td>Employee</td><td>Their own tasks and the invoices they own, with their payment history. Their own account details.</td></tr>
            <tr><td>Manager</td><td>All tasks, invoices, clients, billing, resources, the message log, the team view, and the answers to saved questions.</td></tr>
            <tr><td>Finance lead</td><td>Everything a manager sees, plus settings, people and access, reversing payments, and the audit trail.</td></tr>
          </tbody>
        </table></div></>) },
      { id: 'retention', title: '9. How long it is kept', body: (<>
        <ul>
          <li>Invoices, payments, billing records, tasks and the audit trail: {years} years, or longer where the law requires.</li>
          <li>AI request logs: 90 days. One-time reply links: removed after they expire.</li>
          <li>Daily database copies: the last 14 days.</li>
          <li>Accounts of people who have left are deactivated, not erased, because the records they created must stay accurate.</li>
        </ul></>) },
      { id: 'rights', title: '10. Your choices and rights', body: (<>
        <p>You can ask to see the personal data held about you, to have mistakes corrected, to have data erased where no legal duty to keep it applies, to ask for AI features not to be used on your details where that is practical, and to nominate someone to act for you. Contact {pub?.privacy_contact_email ? <a href={`mailto:${pub.privacy_contact_email}`}>{pub.privacy_contact_email}</a> : <Unset>your administrator</Unset>}. If you are not satisfied with the reply, you can complain to the data protection authority that applies to you.</p></>) },
      { id: 'children', title: '11. Children', body: <p>Ledgerline is for working adults. It is not meant for anyone under 18.</p> },
      { id: 'changes', title: '12. Changes to this policy', body: (<>
        <p>When this policy changes in a way that matters, the version date above changes and you will be asked to read and accept it again. Older versions can be provided on request.</p></>) },
    ],
  };
}

export const Terms = (props) => <LegalPage doc="terms" {...props} />;
export const Privacy = (props) => <LegalPage doc="privacy" {...props} />;
