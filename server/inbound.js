// Email-to-ticket: reads the IT support mailbox via Microsoft Graph, turns new emails into tickets
// and replies into ticket comments. Every message is recorded in inbound_emails (also prevents duplicates).
import crypto from 'node:crypto';
import { all, get, run, sqlTime, getSetting, setSetting } from './db.js';
import { hashPassword } from './password.js';
import { graphAccessToken, resetGraphToken, GRAPH_BASE } from './mailer.js';
import { createTicketRecord, addTicketComment, worksTickets } from './tickets.js';
import { employeeRoleId } from './perms.js';
import * as notify from './notify.js';
import { saveAttachment, FileError, MAX_BYTES } from './files.js';

const env = process.env;
const ENABLED = env.EMAIL_INBOUND === 'graph';
const MAILBOX = (env.INBOUND_MAILBOX || env.EMAIL_FROM || '').trim().toLowerCase();
const SENDER = (env.EMAIL_FROM || '').trim().toLowerCase();
const POLL_SECONDS = Math.max(30, Number(env.INBOUND_POLL_SECONDS) || 60);
const MAX_NEW_PER_HOUR = 10;
const state = { lastPollAt: null, lastError: null, lastCount: 0 };

const PREFIX = { incident: 'INC', request: 'REQ', problem: 'PRB', change: 'CHG' };
const ticketNo = (t) => `${PREFIX[t.type] || 'TKT'}-${1000 + t.id}`;
const TAG_RE = /\[(INC|REQ|PRB|CHG|TKT)-(\d{4,7})\]/i;
const quietly = (fn) => { try { fn(); } catch (e) { console.error('Inbound notification error:', e.message); } };
const audit = (userId, action, entityId, details) =>
  run('INSERT INTO audit_log(user_id, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?)', userId, action, 'ticket', entityId, details);

// ---------- Settings & status ----------
export function inboundSettings() {
  return { unknown: getSetting('inbound.unknown', 'hold'), allowedDomains: getSetting('inbound.allowed_domains', '') };
}
export function saveInboundSettings({ unknown, allowedDomains }) {
  if (unknown !== undefined) {
    if (!['hold', 'create_user'].includes(unknown)) throw new Error('Invalid option for unknown senders');
    setSetting('inbound.unknown', unknown);
  }
  if (allowedDomains !== undefined) {
    const list = String(allowedDomains || '').toLowerCase().split(/[,;\s]+/).map((d) => d.replace(/^@/, '')).filter(Boolean);
    if (list.some((d) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))) throw new Error('Enter domains like yourcompany.com, separated by commas');
    setSetting('inbound.allowed_domains', list.join(', '));
  }
}
export function inboundStatus() {
  const problems = [];
  if (ENABLED && !MAILBOX) problems.push('INBOUND_MAILBOX (or EMAIL_FROM) is not set');
  if (ENABLED && !(env.ENTRA_TENANT_ID && env.ENTRA_CLIENT_ID && env.ENTRA_CLIENT_SECRET)) problems.push('ENTRA_TENANT_ID / ENTRA_CLIENT_ID / ENTRA_CLIENT_SECRET are required');
  const counts = Object.fromEntries(all("SELECT status, COUNT(*) AS n FROM inbound_emails WHERE created_at >= datetime('now','-7 days') GROUP BY status").map((r) => [r.status, r.n]));
  return { enabled: ENABLED, mailbox: MAILBOX || null, pollSeconds: POLL_SECONDS, ...state, problems, counts, ...inboundSettings() };
}

// ---------- Parsing helpers ----------
// Strips reply/forward prefixes, old ticket tags and the wording IT Hub adds to its own notification subjects
const OWN_PREFIX = /^(we've received your request|new reply from it|resolved|requester replied|reopened by requester|sla breached \([^)]*\)|assigned to you \([^)]*\)|new ticket \([^)]*\))\s*:\s*/i;
export function cleanSubject(s) {
  let t = String(s || '').replace(/\s+/g, ' ');
  for (let i = 0; i < 5; i++) {
    const before = t;
    t = t.replace(/^\s*((re|fw|fwd|aw|wg|sv|antw|tr|rv)\s*:\s*)+/i, '').replace(new RegExp('^\\s*' + TAG_RE.source + '\\s*', 'i'), '').replace(OWN_PREFIX, '');
    if (t === before) break;
  }
  return t.trim().slice(0, 200) || '(no subject)';
}

export function cleanBody(text, isUnique) {
  let t = String(text || '').replace(/\r\n?/g, '\n').replace(/ /g, ' ').replace(/\[cid:[^\]]*\]/g, '');
  if (!isUnique) {
    // No "unique body" available: cut the quoted conversation history
    const cut = t.search(/^\s*(-{2,}\s*Original Message\s*-{2,}|_{10,}|From:\s.+|On .+wrote:)\s*$/im);
    if (cut > 0) t = t.slice(0, cut);
  }
  return t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 10000);
}

function automatedReason(from, subject, headers) {
  const h = Object.fromEntries((headers || []).map((x) => [String(x.name).toLowerCase(), String(x.value || '').toLowerCase().trim()]));
  if (h['auto-submitted'] && h['auto-submitted'] !== 'no') return 'Automatic reply (Auto-Submitted header)';
  if (['bulk', 'junk', 'list', 'auto_reply'].includes(h.precedence)) return 'Bulk or automated mail';
  if (h['x-autoreply'] || h['x-autorespond'] || h['x-autoresponder']) return 'Automatic reply';
  if (h['list-id'] || h['list-unsubscribe']) return 'Mailing list or newsletter';
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?)[@+.]/i.test(from)) return 'System or no-reply sender';
  if (/^\s*(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|undeliverable|delivery status notification|mail delivery (failed|failure))/i.test(subject))
    return 'Automatic reply or bounce';
  return null;
}

function createUserFromEmail(addr, name) {
  const display = String(name || '').trim() && !String(name).includes('@')
    ? String(name).trim()
    : addr.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const { id } = run('INSERT INTO users(name, email, role_id, password_hash, joined_on) VALUES (?, ?, ?, ?, ?)',
    display.slice(0, 200), addr, employeeRoleId(), hashPassword(crypto.randomBytes(32).toString('hex')), sqlTime().slice(0, 10));
  run('INSERT INTO audit_log(user_id, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?)', id, 'create', 'user', id, 'Created automatically from an email to IT');
  return get('SELECT * FROM users WHERE id = ?', id);
}

// ---------- Core routing (independent of the mail provider) ----------
/**
 * m: { messageId, conversationId, from, fromName, subject, body, bodyIsUnique, receivedAt, headers, importance, hasAttachments }
 */
export function handleInbound(m) {
  const from = String(m.from || '').trim().toLowerCase();
  if (m.messageId && get('SELECT id FROM inbound_emails WHERE message_id = ?', m.messageId)) return { status: 'duplicate' };
  const subject = String(m.subject || '').trim();
  const body = cleanBody(m.body, m.bodyIsUnique);
  const record = (status, reason, { ticketId = null, userId = null, commentId = null } = {}) => {
    const { id } = run(
      `INSERT INTO inbound_emails(message_id, conversation_id, from_addr, from_name, subject, body, received_at, status, reason, ticket_id, user_id, graph_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      m.messageId || null, m.conversationId || null, from || null, String(m.fromName || '').slice(0, 200), subject.slice(0, 250), body,
      Number.isNaN(new Date(m.receivedAt).getTime()) ? sqlTime() : sqlTime(new Date(m.receivedAt)), status, reason, ticketId, userId, m.graphId || null);
    return { id, status, reason, ticketId, userId, commentId };
  };

  if (!/^[^@\s]+@[^@\s]+$/.test(from)) return record('ignored', 'No valid sender address');
  if (from === MAILBOX || (SENDER && from === SENDER)) return record('ignored', 'Sent by IT Hub itself (loop prevention)');
  const auto = automatedReason(from, subject, m.headers);
  if (auto) return record('ignored', auto);

  let user = get('SELECT * FROM users WHERE email = ?', from);
  if (user && !user.active) return record('held', 'Sender account is deactivated', { userId: user.id });

  // 1) Reply to an existing ticket? Match the [INC-1234] tag first, then the email thread.
  const tag = subject.match(TAG_RE);
  let ticket = tag ? get('SELECT * FROM tickets WHERE id = ?', Number(tag[2]) - 1000) : null;
  if (!ticket && m.conversationId) ticket = get('SELECT * FROM tickets WHERE email_conversation_id = ? ORDER BY id DESC LIMIT 1', m.conversationId);
  let preface = '';
  if (ticket && user) {
    const allowed = user.id === ticket.requester_id || worksTickets(user);
    if (allowed && ticket.status !== 'closed') {
      if (!body && !m.mayHaveFiles) return record('ignored', `Empty reply to ${ticketNo(ticket)}`, { ticketId: ticket.id, userId: user.id });
      const commentId = addTicketComment(ticket, user, body || '(Sent files by email.)', false, 'email');
      audit(user.id, 'email_reply', ticket.id, 'Reply received by email');
      quietly(() => notify.ticketComment(ticket.id, body || '(Sent files by email.)', false, user));
      return record('comment_added', `Reply added to ${ticketNo(ticket)}`, { ticketId: ticket.id, userId: user.id, commentId });
    }
    // Closed ticket, or sender isn't the requester/IT: never touch it. Open a new ticket instead.
    preface = allowed ? `Follow-up to ${ticketNo(ticket)}, which was already closed.\n\n` : `Mentions ${ticketNo(ticket)}, raised by someone else.\n\n`;
  }

  // 2) New ticket. Unknown senders are held for review unless auto-create is allowed for their domain.
  if (!user) {
    const s = inboundSettings();
    const domain = from.split('@')[1];
    const allowedDomains = s.allowedDomains.split(/[,;\s]+/).filter(Boolean);
    if (s.unknown === 'create_user' && allowedDomains.includes(domain)) user = createUserFromEmail(from, m.fromName);
    else return record('held', s.unknown === 'create_user' ? `Unknown sender: @${domain} is not an allowed domain` : 'Unknown sender: not a registered IT Hub user');
  }
  const recent = get("SELECT COUNT(*) AS n FROM inbound_emails WHERE user_id = ? AND status = 'ticket_created' AND created_at >= datetime('now','-1 hour')", user.id).n;
  if (recent >= MAX_NEW_PER_HOUR) return record('held', `Over ${MAX_NEW_PER_HOUR} new tickets from this sender in the last hour`, { userId: user.id });

  const id = createTicketRecord({
    subject: cleanSubject(subject),
    description: preface + (body || '(The email had no message text.)'),
    priority: String(m.importance).toLowerCase() === 'high' ? 'high' : 'medium',
    requester_id: user.id, source: 'email',
    email_conversation_id: ticket ? null : m.conversationId || null,
  });
  audit(user.id, 'create', id, 'Ticket created from email');
  quietly(() => notify.ticketCreated(id, user));
  return record('ticket_created', 'New ticket from email', { ticketId: id, userId: user.id });
}

// ---------- Email attachments → ticket files ----------
const INLINE_MIN_BYTES = 15000; // smaller inline images are usually signature logos
export async function importAttachments(graphId, { ticketId, commentId = null, userId }) {
  const list = (await graph(`/messages/${encodeURIComponent(graphId)}/attachments?$select=id,name,contentType,size,isInline`))?.value || [];
  const imported = [];
  const skipped = [];
  for (const a of list) {
    const name = a.name || 'attachment';
    if (a['@odata.type'] !== '#microsoft.graph.fileAttachment') { skipped.push(`${name} (attached email or cloud link)`); continue; }
    if (a.isInline && !(String(a.contentType).startsWith('image/') && a.size >= INLINE_MIN_BYTES)) continue;
    if (a.size > MAX_BYTES + 4096) { skipped.push(`${name} (too large)`); continue; }
    try {
      const full = await graph(`/messages/${encodeURIComponent(graphId)}/attachments/${encodeURIComponent(a.id)}`);
      const buf = Buffer.from(full?.contentBytes || '', 'base64');
      saveAttachment({ entity: 'ticket', entityId: ticketId, commentId, name, buf, userId, source: 'email' });
      imported.push(name);
    } catch (e) {
      skipped.push(`${name} (${e instanceof FileError ? e.message.replace(/^"[^"]*"\s*:?\s*/, '') : 'download failed'})`);
    }
  }
  return { imported, skipped };
}
function noteImport(inboundId, res, failed) {
  const parts = [];
  if (res?.imported.length) parts.push(`${res.imported.length} file${res.imported.length === 1 ? '' : 's'} attached`);
  if (res?.skipped.length) parts.push(`not imported: ${res.skipped.join(', ')}`);
  if (failed) parts.push(`attachments could not be fetched (${failed})`);
  if (parts.length) run("UPDATE inbound_emails SET reason = reason || ' · ' || ? WHERE id = ?", parts.join(' · ').slice(0, 900), inboundId);
}
export async function importHeldAttachments(inboundId, ticketId, userId) {
  const r = get('SELECT graph_id FROM inbound_emails WHERE id = ?', inboundId);
  if (!ENABLED || !r?.graph_id) return;
  try { noteImport(inboundId, await importAttachments(r.graph_id, { ticketId, userId })); } catch (e) { noteImport(inboundId, null, e.message); }
}

// ---------- Admin actions on held messages ----------
export function convertHeld(inboundId, { requesterId, createUser }, admin) {
  const r = get("SELECT * FROM inbound_emails WHERE id = ? AND status IN ('held','ignored','error')", inboundId);
  if (!r) throw new Error('This email was already handled');
  let user;
  if (createUser) {
    user = get('SELECT * FROM users WHERE email = ?', r.from_addr);
    if (user && !user.active) throw new Error('A deactivated account already uses this email. Reactivate it under People first.');
    if (!user) user = createUserFromEmail(r.from_addr, r.from_name);
  } else {
    user = get('SELECT * FROM users WHERE id = ? AND active = 1', requesterId);
    if (!user) throw new Error('Choose an active requester');
  }
  const id = createTicketRecord({
    subject: cleanSubject(r.subject), description: `${r.body || '(The email had no message text.)'}\n\n[Received by email from ${r.from_addr}]`,
    requester_id: user.id, source: 'email', email_conversation_id: r.conversation_id,
  });
  audit(admin.id, 'create', id, `Ticket created from held email (${r.from_addr})`);
  run("UPDATE inbound_emails SET status = 'ticket_created', ticket_id = ?, user_id = ?, reason = ? WHERE id = ?", id, user.id, `Converted by ${admin.name}`, r.id);
  quietly(() => notify.ticketCreated(id, admin));
  return id;
}
export function dismissHeld(inboundId, admin) {
  run("UPDATE inbound_emails SET status = 'ignored', reason = ? WHERE id = ? AND status IN ('held','error')", `Dismissed by ${admin.name}`, inboundId);
}

// ---------- Microsoft Graph mailbox polling ----------
async function graph(path, opts = {}) {
  const token = await graphAccessToken();
  const r = await fetch(`${GRAPH_BASE}/v1.0/users/${encodeURIComponent(MAILBOX)}${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Prefer: 'outlook.body-content-type="text"', ...opts.headers },
  });
  if (r.status === 401) resetGraphToken();
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(`Graph ${r.status}: ${j.error?.message || j.error?.code || 'request failed'}`);
  }
  return r.status === 200 ? r.json() : null;
}

let polling = false;
export async function pollMailbox() {
  if (!ENABLED || !MAILBOX || polling) return state;
  polling = true;
  try {
    const select = 'id,subject,from,uniqueBody,body,receivedDateTime,internetMessageId,conversationId,hasAttachments,importance,internetMessageHeaders';
    const q = `$filter=${encodeURIComponent('isRead eq false')}&$top=25&$select=${select}`;
    const data = await graph(`/mailFolders/inbox/messages?${q}`);
    const msgs = (data?.value || []).sort((a, b) => String(a.receivedDateTime).localeCompare(String(b.receivedDateTime)));
    let n = 0;
    for (const g of msgs) {
      const unique = g.uniqueBody?.content;
      // hasAttachments is false when the only files are inline (pasted screenshots), so also look for cid: references
      const mayHaveFiles = !!g.hasAttachments || /\[cid:/i.test(`${unique || ''}${g.body?.content || ''}`);
      const msg = {
        messageId: g.internetMessageId || g.id, graphId: g.id, conversationId: g.conversationId,
        from: g.from?.emailAddress?.address, fromName: g.from?.emailAddress?.name, subject: g.subject,
        body: unique ?? g.body?.content, bodyIsUnique: unique != null, receivedAt: g.receivedDateTime,
        headers: g.internetMessageHeaders, importance: g.importance, hasAttachments: g.hasAttachments, mayHaveFiles,
      };
      try {
        const r = handleInbound(msg);
        if (mayHaveFiles && r.ticketId && ['ticket_created', 'comment_added'].includes(r.status)) {
          try { noteImport(r.id, await importAttachments(g.id, { ticketId: r.ticketId, commentId: r.commentId, userId: r.userId })); }
          catch (e) { noteImport(r.id, null, e.message); }
        }
      } catch (e) {
        console.error('Could not process inbound email:', e.message);
        run(`INSERT OR IGNORE INTO inbound_emails(message_id, conversation_id, from_addr, from_name, subject, body, status, reason)
             VALUES (?, ?, ?, ?, ?, ?, 'error', ?)`, msg.messageId, msg.conversationId, String(msg.from || '').toLowerCase(), msg.fromName,
        String(msg.subject || '').slice(0, 250), cleanBody(msg.body, msg.bodyIsUnique), String(e.message).slice(0, 300));
      }
      // Mark as read so it's not fetched again (the message_id check also prevents duplicates)
      await graph(`/messages/${encodeURIComponent(g.id)}`, { method: 'PATCH', body: JSON.stringify({ isRead: true }) });
      n++;
    }
    Object.assign(state, { lastPollAt: sqlTime(), lastError: null, lastCount: n });
  } catch (e) {
    Object.assign(state, { lastPollAt: sqlTime(), lastError: e.message, lastCount: 0 });
    console.warn('Inbound mailbox check failed:', e.message);
  } finally {
    polling = false;
  }
  return state;
}

export function startInbound() {
  if (!ENABLED) return;
  const s = inboundStatus();
  console.log(`  Email-to-ticket: checking ${MAILBOX || '(no mailbox set)'} every ${POLL_SECONDS}s${s.problems.length ? ' (NOT READY: ' + s.problems.join('; ') + ')' : ''}`);
  setTimeout(pollMailbox, 8e3).unref();
  setInterval(pollMailbox, POLL_SECONDS * 1e3).unref();
  // Keep the log for 180 days
  setInterval(() => run("DELETE FROM inbound_emails WHERE created_at < datetime('now','-180 days')"), 6 * 3600e3).unref();
}
