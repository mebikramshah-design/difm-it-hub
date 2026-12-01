// Email transport + reliable outbox. Messages are queued in SQLite and sent by a background worker
// with retries, so a mail-server outage never slows down or breaks the app.
import nodemailer from 'nodemailer';
import { all, run, sqlTime } from './db.js';

const env = process.env;
const PROVIDER = ['graph', 'smtp', 'log'].includes(env.EMAIL_PROVIDER) ? env.EMAIL_PROVIDER : 'log';
const FROM = env.EMAIL_FROM?.trim() || '';
const FROM_NAME = (env.EMAIL_FROM_NAME || 'DIFM IT Support').replace(/["\r\n]/g, '');
const RETRY_MINUTES = [1, 5, 30, 120, 480]; // then marked failed

export function providerInfo() {
  const problems = [];
  if (PROVIDER !== 'log' && !FROM) problems.push('EMAIL_FROM is not set');
  if (PROVIDER === 'smtp' && !env.SMTP_HOST) problems.push('SMTP_HOST is not set');
  if (PROVIDER === 'graph' && !(env.ENTRA_TENANT_ID && env.ENTRA_CLIENT_ID && env.ENTRA_CLIENT_SECRET))
    problems.push('ENTRA_TENANT_ID / ENTRA_CLIENT_ID / ENTRA_CLIENT_SECRET are required for Microsoft Graph');
  const label = { graph: 'Microsoft 365 (Graph API)', smtp: `SMTP (${env.SMTP_HOST || '?'}:${env.SMTP_PORT || 587})`, log: 'Preview only (emails are recorded, not sent)' }[PROVIDER];
  return { provider: PROVIDER, label, from: FROM ? `${FROM_NAME} <${FROM}>` : null, ok: problems.length === 0, problems };
}

// ---------- Transports ----------
let smtp;
function smtpTransport() {
  if (!smtp) {
    const port = Number(env.SMTP_PORT) || 587;
    smtp = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port,
      secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465,
      requireTLS: env.SMTP_REQUIRE_TLS === 'true',
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
      connectionTimeout: 15000,
      socketTimeout: 30000,
    });
  }
  return smtp;
}

export const GRAPH_BASE = (env.GRAPH_BASE || 'https://graph.microsoft.com').replace(/\/$/, '');
let graphToken = { value: null, exp: 0 };
export const resetGraphToken = () => { graphToken = { value: null, exp: 0 }; };
export async function graphAccessToken() {
  if (graphToken.value && Date.now() < graphToken.exp - 60e3) return graphToken.value;
  const authority = (env.ENTRA_AUTHORITY || 'https://login.microsoftonline.com').replace(/\/$/, '');
  const r = await fetch(`${authority}/${env.ENTRA_TENANT_ID}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.ENTRA_CLIENT_ID, client_secret: env.ENTRA_CLIENT_SECRET,
      grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default',
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Graph token: ${j.error_description?.split('\r\n')[0] || j.error || r.status}`);
  graphToken = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return graphToken.value;
}

async function deliver(msg) {
  if (PROVIDER === 'log') {
    console.log(`  [email preview] to ${msg.to_addr}: ${msg.subject}`);
    return 'logged';
  }
  if (PROVIDER === 'smtp') {
    // Auto-Submitted / X-Auto-Response-Suppress stop out-of-office replies looping back into the mailbox
    await smtpTransport().sendMail({
      from: { name: FROM_NAME, address: FROM }, to: msg.to_addr, subject: msg.subject, html: msg.html, text: msg.text || undefined,
      headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
    });
    return 'sent';
  }
  // Microsoft Graph: POST /users/{sender}/sendMail (needs application permission Mail.Send)
  const token = await graphAccessToken();
  const r = await fetch(`${GRAPH_BASE}/v1.0/users/${encodeURIComponent(FROM)}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject: msg.subject, body: { contentType: 'HTML', content: msg.html }, toRecipients: [{ emailAddress: { address: msg.to_addr } }],
        internetMessageHeaders: [{ name: 'X-Auto-Response-Suppress', value: 'All' }],
      },
      saveToSentItems: false,
    }),
  });
  if (r.status === 401) graphToken = { value: null, exp: 0 };
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(`Graph sendMail ${r.status}: ${j.error?.message || j.error?.code || 'error'}`);
  }
  return 'sent';
}

// ---------- Outbox ----------
const clean = (s, max) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const isEmail = (e) => /^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$/.test(e);

/** Queue one email per recipient. Never throws (notifications must not break business actions). */
export function enqueue({ to, subject, html, text, event }) {
  try {
    // ".invalid" = staff without an email address (employee portal): nothing to send
    const list = [...new Set((Array.isArray(to) ? to : [to]).filter(Boolean).map((e) => String(e).trim().toLowerCase()))]
      .filter((e) => isEmail(e) && !e.endsWith('.invalid'));
    for (const addr of list)
      run('INSERT INTO email_outbox(event, to_addr, subject, html, text) VALUES (?, ?, ?, ?, ?)', event, addr, clean(subject, 250), html, text);
    if (list.length) kick();
    return list.length;
  } catch (e) {
    console.error('Could not queue email:', e.message);
    return 0;
  }
}

let busy = false;
let kickTimer = null;
const kick = () => { clearTimeout(kickTimer); kickTimer = setTimeout(processOutbox, 300); };

export async function processOutbox() {
  if (busy) return;
  busy = true;
  try {
    const due = all("SELECT * FROM email_outbox WHERE status = 'pending' AND next_attempt_at <= datetime('now') ORDER BY id LIMIT 25");
    for (const m of due) {
      try {
        const status = await deliver(m);
        run('UPDATE email_outbox SET status = ?, provider = ?, sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?', status, PROVIDER, sqlTime(), m.id);
      } catch (e) {
        const attempts = m.attempts + 1;
        const failed = attempts > RETRY_MINUTES.length;
        const next = sqlTime(new Date(Date.now() + (RETRY_MINUTES[attempts - 1] || 0) * 60e3));
        run('UPDATE email_outbox SET attempts = ?, last_error = ?, status = ?, provider = ?, next_attempt_at = ? WHERE id = ?',
          attempts, String(e.message).slice(0, 500), failed ? 'failed' : 'pending', PROVIDER, next, m.id);
        console.warn(`Email #${m.id} to ${m.to_addr} failed (attempt ${attempts}): ${e.message}`);
      }
    }
  } finally {
    busy = false;
  }
}

export function retryEmail(id) {
  run("UPDATE email_outbox SET status = 'pending', attempts = 0, last_error = NULL, next_attempt_at = datetime('now') WHERE id = ? AND status IN ('failed','pending')", id);
  kick();
}

export const outboxCounts = () =>
  Object.fromEntries(all("SELECT status, COUNT(*) AS n FROM email_outbox WHERE created_at >= datetime('now','-7 days') GROUP BY status").map((r) => [r.status, r.n]));

export function startMailer(periodicJobs) {
  const info = providerInfo();
  console.log(`  Email: ${info.label}${info.from ? ' from ' + info.from : ''}${info.ok ? '' : ' (NOT READY: ' + info.problems.join('; ') + ')'}`);
  setInterval(processOutbox, 15e3).unref();
  // Housekeeping + scheduled checks (SLA breaches, warranty) every minute
  const tick = () => {
    try {
      run("DELETE FROM email_outbox WHERE status IN ('sent','logged') AND created_at < datetime('now','-90 days')");
      periodicJobs?.();
    } catch (e) { console.error('Scheduled email job failed:', e.message); }
  };
  setTimeout(tick, 5e3).unref();
  setInterval(tick, 60e3).unref();
  kick();
}
