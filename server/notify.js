// Who gets which email, and what it says.
import { all, get, run, sqlTime, getSetting } from './db.js';
import { enqueue } from './mailer.js';
import { usersWith, permsOf } from './perms.js';
import { surveyToken } from './csat.js';

const BASE = (process.env.APP_BASE_URL || `http://localhost:${process.env.PORT || 3000}`).trim().replace(/\/$/, '');
const BRAND = 'DIFM IT Hub';

export const EVENTS = {
  ticket_created: 'New ticket: confirmation to the requester and alert to IT',
  ticket_assigned: 'Ticket assigned to a technician',
  ticket_reply: 'Replies on a ticket and reopened tickets',
  ticket_resolved: 'Ticket resolved: asks the requester to confirm or reopen',
  sla_breach: 'SLA resolution target missed',
  asset_assigned: 'Equipment issued to an employee',
  asset_returned: 'Equipment return receipt to the employee',
  task_assigned: 'Project task assigned',
  warranty: 'Asset warranties expiring within 30 days (to IT team)',
  user_welcome: 'Welcome email for new accounts (when ticked; never contains a password)',
  password_reset: 'Security notice when IT resets someone\'s password (to the account owner)',
  low_csat: 'Low satisfaction rating (1 or 2 out of 5) to the technician and IT team',
};
export const eventEnabled = (e) => getSetting(`notify.${e}`, '1') === '1';
export const itTeamEmail = () => getSetting('it_team_email', '') || '';

// ---------- Helpers ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PREFIX = { incident: 'INC', request: 'REQ', problem: 'PRB', change: 'CHG' };
const ticketNo = (t) => `${PREFIX[t.type] || 'TKT'}-${1000 + t.id}`;
const label = (s) => String(s ?? '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const fmt = (s) => (s ? new Date(s.length <= 10 ? s + 'T00:00:00Z' : s.replace(' ', 'T') + 'Z').toUTCString().replace(/:\d\d GMT$/, ' UTC') : '—');
const fmtDay = (s) => (s ? new Date(s + 'T00:00:00Z').toDateString() : '—');
const clip = (s, n = 1200) => (String(s || '').length > n ? String(s).slice(0, n) + '…' : String(s || ''));

function users(ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return [];
  return all(`SELECT id, name, email FROM users WHERE active = 1 AND id IN (${list.map(() => '?').join(',')})`, ...list);
}
const emailsOf = (ids, excludeId) => users(ids).filter((u) => u.id !== excludeId).map((u) => u.email);
function teamRecipients(excludeId) {
  const team = itTeamEmail();
  if (team) return team.split(/[;,\s]+/).filter(Boolean);
  return usersWith('tickets.manage').filter((u) => u.id !== excludeId).map((u) => u.email);
}

/** Branded, email-client-safe HTML (tables + inline styles) and a plain-text version. */
function render({ heading, intro, rows = [], quote, quoteLabel, cta, note, ratingUrl }) {
  const rowsHtml = rows.filter((r) => r && r[1] != null && r[1] !== '').map(([k, v]) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#6b7890;font-size:13px;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:6px 0;font-size:14px;color:#0f1a2b">${esc(v)}</td></tr>`).join('');
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f3f5f9;font-family:Segoe UI,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f9;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid #e3e8f0;border-radius:10px">
<tr><td style="background:#0c1626;padding:16px 24px;border-radius:10px 10px 0 0"><span style="display:inline-block;background:#1f5eff;color:#fff;font-weight:700;font-size:12px;padding:6px 8px;border-radius:6px">IT</span>
<span style="color:#ffffff;font-weight:600;font-size:15px;margin-left:8px">${BRAND}</span></td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 10px;font-size:19px;color:#0f1a2b">${esc(heading)}</h1>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#44526a">${esc(intro)}</p>
${rowsHtml ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">${rowsHtml}</table>` : ''}
${quote ? `${quoteLabel ? `<div style="font-size:12px;color:#6b7890;margin:0 0 6px">${esc(quoteLabel)}</div>` : ''}<div style="border-left:3px solid #1f5eff;background:#f5f8ff;padding:10px 14px;margin:0 0 18px;font-size:14px;line-height:1.5;color:#0f1a2b;white-space:pre-wrap">${esc(clip(quote))}</div>` : ''}
${cta ? `<a href="${esc(cta.url)}" style="display:inline-block;background:#1f5eff;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:8px">${esc(cta.label)}</a>` : ''}
${ratingUrl ? `<div style="margin:22px 0 0;padding:14px 16px;background:#f7f9fd;border:1px solid #e3e8f0;border-radius:10px"><div style="font-size:14px;font-weight:600;color:#0f1a2b;margin-bottom:8px">How did we do?</div>
${[[5, '😀', 'Excellent'], [4, '🙂', 'Good'], [3, '😐', 'OK'], [2, '🙁', 'Poor'], [1, '😠', 'Very poor']].map(([n, e, l]) => `<a href="${esc(ratingUrl)}&amp;r=${n}" title="${l}" style="display:inline-block;text-decoration:none;font-size:26px;margin-right:10px">${e}</a>`).join('')}
<div style="font-size:12px;color:#6b7890;margin-top:4px">One click: it takes 5 seconds.</div></div>` : ''}
${note ? `<p style="margin:18px 0 0;font-size:13px;color:#6b7890;line-height:1.5">${esc(note)}</p>` : ''}
</td></tr>
<tr><td style="padding:14px 24px;border-top:1px solid #eef1f6;font-size:12px;color:#7a879c">This is an automated message from ${BRAND}. Please reply through the link above rather than replying to this email.</td></tr>
</table></td></tr></table></body></html>`;
  const text = [heading, '', intro, '', ...rows.filter((r) => r && r[1] != null && r[1] !== '').map(([k, v]) => `${k}: ${v}`),
    quote ? `\n${quoteLabel || ''}\n${clip(quote)}` : '', cta ? `\n${cta.label}: ${cta.url}` : '', note ? `\n${note}` : '',
    `\n— ${BRAND} (automated message)`].join('\n');
  return { html, text };
}

function send(event, to, subject, content) {
  if (!eventEnabled(event) || !to?.length) return 0;
  const { html, text } = render(content);
  return enqueue({ to, subject, html, text, event });
}

const loadTicket = (id) => get(
  `SELECT t.*, r.name AS requester_name, a.name AS assignee_name, c.name AS category_name
   FROM tickets t JOIN users r ON r.id = t.requester_id LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN categories c ON c.id = t.category_id WHERE t.id = ?`, id);
const ticketRows = (t) => [
  ['Ticket', ticketNo(t)], ['Subject', t.subject], ['Priority', label(t.priority)], ['Status', label(t.status)],
  ['Category', t.category_name], ['Requester', t.requester_name], ['Assigned to', t.assignee_name || 'Not yet assigned'],
];
const ticketLink = (t) => ({ url: `${BASE}/#/tickets/${t.id}`, label: `Open ${ticketNo(t)}` });
/** Requesters without IT access use the employee portal (no password needed), so link them there. */
function requesterUrl(t) {
  const u = get('SELECT * FROM users WHERE id = ?', t.requester_id);
  return permsOf(u).length || u?.is_master ? `${BASE}/#/tickets/${t.id}` : `${BASE}/portal#/t/${t.id}`;
}

// ---------- Ticket events ----------
export function ticketCreated(id, actor) {
  const t = loadTicket(id);
  if (!t) return;
  const no = ticketNo(t);
  send('ticket_created', emailsOf([t.requester_id]), `[${no}] We've received your request: ${t.subject}`, {
    heading: `We've received your ${t.type === 'request' ? 'request' : 'ticket'}`,
    intro: `Hi ${t.requester_name.split(' ')[0]}, thanks for contacting IT. Your ticket number is ${no}. We'll be in touch, and you can follow progress or add details at any time using the link below.`,
    rows: [...ticketRows(t), ['Target resolution', fmt(t.resolve_due)]],
    quote: t.description, quoteLabel: 'Your description',
    cta: { url: requesterUrl(t), label: `Open ${no}` },
  });
  // IT side: the assignee if set (and not the person who created it), otherwise the IT team
  const it = t.assignee_id ? emailsOf([t.assignee_id], actor?.id) : teamRecipients(actor?.id);
  send(t.assignee_id ? 'ticket_assigned' : 'ticket_created', it, `[${no}] ${t.assignee_id ? 'Assigned to you' : 'New ticket'} (${label(t.priority)}): ${t.subject}`, {
    heading: t.assignee_id ? 'A new ticket is assigned to you' : 'New ticket in the queue',
    intro: `${t.requester_name} raised a ${label(t.priority).toLowerCase()} priority ${t.type}. First response is due by ${fmt(t.response_due)}.`,
    rows: ticketRows(t), quote: t.description, quoteLabel: 'Description', cta: ticketLink(t),
  });
}

export function ticketUpdated(before, actor) {
  const t = loadTicket(before.id);
  if (!t) return;
  const no = ticketNo(t);
  if (t.assignee_id && t.assignee_id !== before.assignee_id && t.assignee_id !== actor.id) {
    send('ticket_assigned', emailsOf([t.assignee_id]), `[${no}] Assigned to you (${label(t.priority)}): ${t.subject}`, {
      heading: 'A ticket has been assigned to you',
      intro: `${actor.name} assigned ${no} to you. Resolution is due by ${fmt(t.resolve_due)}.`,
      rows: ticketRows(t), quote: t.description, quoteLabel: 'Description', cta: ticketLink(t),
    });
  }
  if (t.status === 'resolved' && before.status !== 'resolved' && t.requester_id !== actor.id) {
    send('ticket_resolved', emailsOf([t.requester_id]), `[${no}] Resolved: ${t.subject}`, {
      heading: 'Your ticket has been resolved',
      intro: `Hi ${t.requester_name.split(' ')[0]}, ${actor.name} has marked ${no} as resolved. Please open the ticket to confirm and close it, or reopen it if the problem isn't fixed.`,
      rows: ticketRows(t), quote: t.resolution, quoteLabel: 'Resolution', cta: { url: requesterUrl(t), label: 'Confirm or reopen' },
      note: 'If you do nothing, IT may close the ticket after a few days.',
      ratingUrl: `${BASE}/survey?t=${surveyToken(t)}`,
    });
  }
  if (before.status === 'resolved' && t.status === 'open' && actor.id === t.requester_id) {
    const to = t.assignee_id ? emailsOf([t.assignee_id]) : teamRecipients(actor.id);
    send('ticket_reply', to, `[${no}] Reopened by requester: ${t.subject}`, {
      heading: 'Ticket reopened',
      intro: `${actor.name} says the issue is not fixed and has reopened ${no}.`,
      rows: ticketRows(t), cta: ticketLink(t),
    });
  }
}

export function ticketComment(ticketId, body, internal, actor) {
  if (internal) return;
  const t = loadTicket(ticketId);
  if (!t) return;
  const no = ticketNo(t);
  if (actor.id !== t.requester_id) {
    send('ticket_reply', emailsOf([t.requester_id]), `[${no}] New reply from IT: ${t.subject}`, {
      heading: `${actor.name} replied to your ticket`,
      intro: `There's a new update on ${no}. Open the ticket to reply.`,
      rows: [['Ticket', no], ['Subject', t.subject], ['Status', label(t.status)]],
      quote: body, cta: { url: requesterUrl(t), label: 'View and reply' },
    });
  } else {
    const to = t.assignee_id ? emailsOf([t.assignee_id]) : teamRecipients(actor.id);
    send('ticket_reply', to, `[${no}] Requester replied: ${t.subject}`, {
      heading: `${actor.name} added a reply`,
      intro: `The requester added information to ${no}.`,
      rows: [['Ticket', no], ['Subject', t.subject], ['Priority', label(t.priority)], ['Status', label(t.status)]],
      quote: body, cta: ticketLink(t),
    });
  }
}

// ---------- Assets ----------
export function assetAssigned(assetId, actor) {
  const a = get(`SELECT a.*, t.name AS type_name, u.name AS holder, s.condition_out, s.notes AS issue_notes, s.expected_return
    FROM assets a LEFT JOIN asset_types t ON t.id = a.type_id JOIN users u ON u.id = a.assigned_to
    LEFT JOIN asset_assignments s ON s.asset_id = a.id AND s.returned_at IS NULL WHERE a.id = ?`, assetId);
  if (!a) return;
  send('asset_assigned', emailsOf([a.assigned_to]), `Equipment issued to you: ${a.name} (${a.tag})`, {
    heading: 'Equipment has been issued to you',
    intro: `Hi ${a.holder.split(' ')[0]}, ${actor.name} from IT has recorded the following equipment as issued to you. Please check the details and tell IT straight away if anything is wrong.`,
    rows: [['Asset tag', a.tag], ['Item', a.name], ['Type', a.type_name], ['Brand / model', [a.brand, a.model].filter(Boolean).join(' ')],
      ['Serial number', a.serial], ['Condition', a.condition_out], ['Accessories / notes', a.issue_notes], ['Expected return', a.expected_return ? fmtDay(a.expected_return) : null]],
    cta: { url: `${BASE}/#/assets/${a.id}`, label: 'View my equipment' },
    note: 'This equipment remains company property and is for business use. Report loss, theft or damage to IT immediately, and return it to IT when asked or when you leave the company.',
  });
}

export function assetReturned(assetId, userId, actor) {
  const a = get('SELECT a.*, t.name AS type_name FROM assets a LEFT JOIN asset_types t ON t.id = a.type_id WHERE a.id = ?', assetId);
  const s = get('SELECT * FROM asset_assignments WHERE asset_id = ? AND user_id = ? ORDER BY returned_at DESC LIMIT 1', assetId, userId);
  const u = users([userId])[0];
  if (!a || !u) return;
  send('asset_returned', [u.email], `Return receipt: ${a.name} (${a.tag})`, {
    heading: 'Equipment return confirmed',
    intro: `Hi ${u.name.split(' ')[0]}, this confirms that IT (${actor.name}) received the following item back from you on ${fmt(s?.returned_at || sqlTime())}.`,
    rows: [['Asset tag', a.tag], ['Item', a.name], ['Serial number', a.serial], ['Condition on return', s?.condition_in]],
    note: 'Keep this email as your receipt.',
  });
}

// ---------- Account security ----------
export function passwordReset(userId, actor) {
  const [u] = users([userId]);
  if (!u) return;
  send('password_reset', [u.email], 'Your IT Hub password was reset', {
    heading: 'Your password was reset',
    intro: `Hi ${u.name.split(' ')[0]}, ${actor.name} reset your DIFM IT Hub password on ${fmt(sqlTime())}. You have been signed out everywhere. Use the new password they give you to sign in.`,
    cta: { url: `${BASE}/`, label: 'Sign in to IT Hub' },
    note: 'If you did not expect this, contact the IT manager straight away. Your password is never sent by email.',
  });
}

export function mfaReset(userId, actor) {
  const [u] = users([userId]);
  if (!u) return;
  send('password_reset', [u.email], 'Your IT Hub two-factor sign-in was reset', {
    heading: 'Your two-factor sign-in was reset',
    intro: `Hi ${u.name.split(' ')[0]}, ${actor.name} reset the two-factor sign-in (authenticator app) on your DIFM IT Hub account on ${fmt(sqlTime())}. You have been signed out everywhere. At your next sign-in you will be asked to set up your authenticator app again.`,
    cta: { url: `${BASE}/`, label: 'Sign in to IT Hub' },
    note: 'If you did not ask for this (for example because you lost your phone), contact the IT manager straight away.',
  });
}

// One email to each person listing everything that moved (not one per asset).
export function assetsTransferred(assetIds, fromId, toId, actor) {
  if (!assetIds.length) return;
  const items = all(`SELECT a.tag, a.name, a.serial FROM assets a WHERE a.id IN (${assetIds.map(() => '?').join(',')}) ORDER BY a.tag`, ...assetIds);
  const rows = items.map((a) => [a.tag, a.name + (a.serial ? ` · S/N ${a.serial}` : '')]);
  const [from] = users([fromId]);
  const [to] = users([toId]);
  const n = items.length === 1 ? `${items[0].name} (${items[0].tag})` : `${items.length} items`;
  if (to) send('asset_assigned', [to.email], `Equipment transferred to you: ${n}`, {
    heading: 'Equipment has been transferred to you',
    intro: `Hi ${to.name.split(' ')[0]}, ${actor.name} from IT has transferred the following equipment to you${from ? ` from ${from.name}` : ''}. Please check it and tell IT straight away if anything is missing or damaged.`,
    rows,
    cta: { url: `${BASE}/#/assets`, label: 'View my equipment' },
    note: 'This equipment remains company property and is for business use. Report loss, theft or damage to IT immediately.',
  });
  if (from) send('asset_returned', [from.email], `Equipment handed over: ${n}`, {
    heading: 'Equipment handover confirmed',
    intro: `Hi ${from.name.split(' ')[0]}, this confirms that the following equipment is no longer recorded against you. IT (${actor.name}) transferred it to ${to ? to.name : 'another employee'} on ${fmt(sqlTime())}.`,
    rows,
    note: 'Keep this email as your receipt.',
  });
}

// ---------- Tasks ----------
export function taskAssigned(taskId, actor) {
  const t = get(`SELECT t.*, p.name AS project, p.code FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?`, taskId);
  if (!t?.assignee_id || t.assignee_id === actor.id) return;
  send('task_assigned', emailsOf([t.assignee_id]), `[${t.code || 'Project'}] Task assigned: ${t.title}`, {
    heading: 'A project task has been assigned to you',
    intro: `${actor.name} assigned you a task on ${t.project}.`,
    rows: [['Project', `${t.code ? t.code + ' · ' : ''}${t.project}`], ['Task', t.title], ['Priority', label(t.priority)], ['Status', label(t.status)], ['Due', t.due_date ? fmtDay(t.due_date) : null]],
    quote: t.description, cta: { url: `${BASE}/#/projects/${t.project_id}`, label: 'Open project board' },
  });
}

// ---------- Scheduled checks (run every minute by the mailer) ----------
export function scheduledChecks() {
  // SLA breaches: once per ticket
  const breached = all(`SELECT id FROM tickets WHERE status IN ('open','in_progress') AND resolve_due < datetime('now') AND sla_notified_at IS NULL LIMIT 50`);
  for (const { id } of breached) {
    run('UPDATE tickets SET sla_notified_at = ? WHERE id = ?', sqlTime(), id);
    const t = loadTicket(id);
    const to = [...emailsOf([t.assignee_id]), ...(itTeamEmail() ? teamRecipients() : t.assignee_id ? [] : teamRecipients())];
    send('sla_breach', to, `[${ticketNo(t)}] SLA breached (${label(t.priority)}): ${t.subject}`, {
      heading: 'SLA resolution target missed',
      intro: `${ticketNo(t)} passed its resolution target at ${fmt(t.resolve_due)} and is still ${label(t.status).toLowerCase()}. Please update the requester and prioritise it.`,
      rows: ticketRows(t), cta: ticketLink(t),
    });
  }
  // Warranties expiring within 30 days: one digest per run, each asset reported once
  const expiring = all(`SELECT a.id, a.tag, a.name, a.warranty_end, u.name AS holder FROM assets a LEFT JOIN users u ON u.id = a.assigned_to
    WHERE a.status <> 'retired' AND a.warranty_end BETWEEN date('now') AND date('now','+30 days') AND a.warranty_notified_at IS NULL ORDER BY a.warranty_end`);
  if (expiring.length) {
    for (const a of expiring) run('UPDATE assets SET warranty_notified_at = ? WHERE id = ?', sqlTime(), a.id);
    send('warranty', teamRecipients(), `${expiring.length} asset warrant${expiring.length === 1 ? 'y expires' : 'ies expire'} within 30 days`, {
      heading: 'Warranties expiring soon',
      intro: 'The following assets reach the end of their warranty within 30 days. Consider renewal, extended support or replacement planning.',
      rows: expiring.map((a) => [a.tag, `${a.name} · ends ${fmtDay(a.warranty_end)} · ${a.holder || 'in stock'}`]),
      cta: { url: `${BASE}/#/assets?warranty=30`, label: 'View in IT Hub' },
    });
  }
}

// ---------- Satisfaction ----------
export function lowRating(ticketId, rating, comment) {
  const t = loadTicket(ticketId);
  if (!t) return;
  const to = [...emailsOf([t.assignee_id]), ...teamRecipients()];
  send('low_csat', to, `[${ticketNo(t)}] Unhappy customer: rated ${rating}/5`, {
    heading: `${t.requester_name} rated ${ticketNo(t)} ${rating} out of 5`,
    intro: 'A requester was not happy with how their ticket was handled. It is worth a quick follow-up call.',
    rows: ticketRows(t), quote: comment, quoteLabel: 'Their comment', cta: ticketLink(t),
  });
}

// ---------- Accounts ----------
export function userWelcome(userId, actor, { sso, hasPassword }) {
  const u = get('SELECT u.name, u.email, r.name AS role FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = ?', userId);
  if (!u) return;
  const how = sso
    ? 'Sign in with your company Microsoft 365 account using the "Sign in with Microsoft" button.'
    : hasPassword
      ? 'IT will give you a temporary password separately. You will be asked to choose your own password the first time you sign in.'
      : 'IT will tell you how to sign in.';
  send('user_welcome', [u.email], `Your ${BRAND} account is ready`, {
    heading: `Welcome to ${BRAND}`,
    intro: `Hi ${u.name.split(' ')[0]}, ${actor.name} has created an account for you. Use it to raise IT requests, follow your tickets and see the equipment issued to you.`,
    rows: [['Sign in at', BASE], ['Your sign-in email', u.email], ['Access', u.role]],
    cta: { url: BASE, label: `Open ${BRAND}` },
    note: `${how} IT will never ask for your password by email or phone.`,
  });
}

export function testEmail(to, actor) {
  const { html, text } = render({
    heading: 'Test email', intro: `${actor.name} sent this test from ${BRAND} settings. If you can read this, email notifications are working.`,
    rows: [['Sent at', fmt(sqlTime())], ['App address', BASE]], cta: { url: BASE, label: `Open ${BRAND}` },
  });
  return enqueue({ to, subject: `${BRAND} test email`, html, text, event: 'test' });
}
