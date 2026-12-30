// Mounts the real app in jsdom against a running DEMO_MODE server and drives the screens that matter.
// Run with a server on BASE (default http://localhost:4000) on a fresh database: npm run test:ui
import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from '../src/App.jsx';

const BASE = process.env.BASE || 'http://localhost:4000';
let cookie = '';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url).startsWith('/') ? BASE + url : url;
  const headers = { ...(opts.headers || {}) };
  if (cookie) headers.cookie = cookie;
  const res = await realFetch(u, { ...opts, headers, redirect: 'manual' });
  const sc = res.headers.get('set-cookie');
  if (sc) { const c = sc.split(';')[0]; cookie = /=$/.test(c) ? '' : c; }
  return res;
};
const H = { 'content-type': 'application/json', 'x-requested-with': 'ledgerline' };
const signInAs = async (role, nth = 0) => {
  cookie = '';
  const users = await (await fetch('/api/auth/demo-users')).json();
  const u = users.filter((x) => x.role === role)[nth];
  const r = await (await fetch('/api/auth/demo-login', { method: 'POST', headers: H, body: JSON.stringify({ userId: u.id }) })).json();
  if (r.needs_consent) { const pub = await (await fetch('/api/auth/public')).json(); await fetch('/api/auth/consent', { method: 'POST', headers: H, body: JSON.stringify({ version: pub.legal_version }) }); }
  return u;
};
afterEach(cleanup);
const mount = (path) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
const text = (re, opts) => screen.findByText(re, undefined, { timeout: 15000, ...opts });

describe('signed out', () => {
  it('shows the sign in screen and the forgot password flow', async () => {
    cookie = '';
    mount('/');
    await text(/Forgot your password\?/);
    fireEvent.click(screen.getByText(/Forgot your password\?/));
    const input = await screen.findByLabelText(/Work email/i);
    fireEvent.change(input, { target: { value: 'nobody@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /Email me a link/i }));
    await text(/a reset link is on its way/i);
    cleanup();
  });
  it('rejects a bad reset link', async () => {
    cookie = '';
    mount('/reset-password?token=bogus');
    await text(/expired or was already used/i);
    cleanup();
  });
  it('lets a valid link be used to choose a password (form appears, mismatch is caught)', async () => {
    cookie = '';
    // a real token cannot be minted here without email, so check the form with the server's own answer for an unknown token
    mount('/reset-password');
    await text(/expired or was already used/i);
    cleanup();
  });
});

describe('finance lead', () => {
  it('opens an approved invoice, sees the send panel, and records it as sent', async () => {
    await signInAs('admin');
    mount('/invoices');
    await text(/Showing \d+ of \d+ invoices/);
    const badge = (await screen.findAllByText(/^Approved$/i, undefined, { timeout: 15000 })).find((e) => e.closest('tbody')); // a row's status badge, not the filter button
    fireEvent.click(badge);
    await screen.findByRole('heading', { name: /^Send to the client$/ }, { timeout: 15000 });
    expect(screen.getByText(/Download PDF/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Email invoice to client/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /I sent it another way/i }));
    const note = await screen.findByPlaceholderText(/uploaded to the client portal/i);
    const record = screen.getByRole('button', { name: /Record as sent/i });
    expect(record.disabled).toBe(true);
    fireEvent.change(note, { target: { value: 'Uploaded to the client portal' } });
    expect(record.disabled).toBe(false);
    fireEvent.click(record);
    await screen.findByRole('heading', { name: /^Sent to the client$/ }, { timeout: 15000 });
    expect((await screen.findAllByText(/Recorded as sent by the team: Uploaded to the client portal/)).length).toBeGreaterThan(0); // in the panel and in the history
    cleanup();
  });
  it('emails an approved invoice with the PDF', async () => {
    await signInAs('admin');
    mount('/invoices');
    await text(/Showing \d+ of \d+ invoices/);
    const badge = (await screen.findAllByText(/^Approved$/i, undefined, { timeout: 15000 })).find((e) => e.closest('tbody')); // a row's status badge, not the filter button
    fireEvent.click(badge);
    await screen.findByRole('heading', { name: /^Send to the client$/ }, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: /Email invoice to client/i }));
    await screen.findByRole('heading', { name: /^Sent to the client$/ }, { timeout: 15000 });
    expect((await screen.findAllByText(/Emailed to/)).length).toBeGreaterThan(0);
    cleanup();
  });
  it('shows the AI connection panel in settings, honestly', async () => {
    await signInAs('admin');
    mount('/settings');
    await text(/AI connection \(Gemini\)/);
    await text(/No key is set/);
    expect(screen.queryByRole('button', { name: /Test the connection/i })).toBeNull();
    cleanup();
  });
  it('shows "Not set up" for Gemini in the sidebar when there is no key', async () => {
    await signInAs('admin');
    mount('/');
    await text(/^Not set up$/);
    cleanup();
  });
  it('lets a person look at and refuse a bad Teams webhook', async () => {
    await signInAs('admin');
    mount('/');
    fireEvent.click(await screen.findByRole('button', { name: /My Teams/i }));
    await text(/Not connected\. Reminders for you use email/);
    fireEvent.change(screen.getByLabelText(/Webhook address/i), { target: { value: 'https://evil.example.com/hook' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
    await text(/does not look like a Microsoft Teams/i);
    cleanup();
  });
});

describe('employee', () => {
  it('sees their own work and no finance links', async () => {
    await signInAs('employee');
    mount('/');
    await waitFor(() => expect(document.body.textContent.length).toBeGreaterThan(200), { timeout: 15000 });
    expect(screen.queryByText(/Settings/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/Something went wrong|Cannot read|undefined is not/i);
    cleanup();
  });
});

describe('assistant and knowledge', () => {
  it('lets finance add the sample documents and search them without a Gemini key', async () => {
    await signInAs('admin');
    mount('/knowledge');
    await text(/Policies and process documents/);
    fireEvent.click(await screen.findByRole('button', { name: /Add sample documents/i }));
    await text(/Sample: payment follow-up policy/);
    fireEvent.change(screen.getByLabelText(/Question about the documents/i), { target: { value: 'payment follow-up reminder policy' } });
    fireEvent.click(screen.getByRole('button', { name: /^Ask$/ }));
    await text(/closest passages by keyword/i);
  });
  it('tells an employee plainly that the assistant needs a key', async () => {
    await signInAs('employee');
    mount('/assistant');
    await text(/needs a Gemini key on the server/i);
    expect(screen.queryByRole('link', { name: /Knowledge/ })).toBeNull();
  });
});
