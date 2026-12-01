// Customer satisfaction: ratings after a ticket is resolved, from the app, the portal or a signed email link.
import { all, get, run } from './db.js';
import { sign, verifySig } from './mfa.js';

export const LINK_DAYS = 30;
const PREFIX = { incident: 'INC', request: 'REQ', problem: 'PRB', change: 'CHG' };
const ticketNo = (t) => `${PREFIX[t.type] || 'TKT'}-${1000 + t.id}`;

/** Signed, expiring survey token tied to the ticket and its requester. */
export function surveyToken(ticket) {
  const issued = Math.floor(Date.now() / 86400e3);
  return `${ticket.id}.${issued}.${sign(`csat:${ticket.id}:${ticket.requester_id}:${issued}`)}`;
}
export function readToken(token) {
  const [id, issued, sig] = String(token || '').split('.');
  const t = get('SELECT * FROM tickets WHERE id = ?', Number(id));
  if (!t || !verifySig(`csat:${t.id}:${t.requester_id}:${issued}`, sig)) return { error: 'This link is not valid.' };
  if (Math.floor(Date.now() / 86400e3) - Number(issued) > LINK_DAYS) return { error: 'This link has expired.', ticket: t };
  return { ticket: t };
}

export const feedbackFor = (ticketId) => get('SELECT f.*, u.name AS user_name FROM ticket_feedback f LEFT JOIN users u ON u.id = f.user_id WHERE f.ticket_id = ?', ticketId);

/** Record a rating once per ticket. Returns the stored feedback or throws an Error with .status. */
export function recordFeedback(ticket, { rating, comment, userId, source }) {
  const err = (status, msg) => Object.assign(new Error(msg), { status });
  const r = Number(rating);
  if (!(r >= 1 && r <= 5 && Number.isInteger(r))) throw err(400, 'Choose a rating from 1 to 5');
  if (!['resolved', 'closed'].includes(ticket.status)) throw err(400, 'You can rate a ticket once it has been resolved');
  if (feedbackFor(ticket.id)) throw err(409, 'Thanks, feedback for this ticket was already received');
  run('INSERT INTO ticket_feedback(ticket_id, rating, comment, user_id, source) VALUES (?, ?, ?, ?, ?)',
    ticket.id, r, String(comment || '').trim().slice(0, 2000) || null, userId, source);
  run('INSERT INTO audit_log(user_id, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?)',
    userId, 'feedback', 'ticket', ticket.id, `Rated ${r}/5${comment ? ' with a comment' : ''}`);
  return feedbackFor(ticket.id);
}

/** Stats for reports: average, % satisfied (4–5), per technician, recent comments. */
export function csatStats(since) {
  const overall = get(`SELECT COUNT(*) AS n, AVG(rating) AS avg, SUM(CASE WHEN rating >= 4 THEN 1 ELSE 0 END) AS happy
    FROM ticket_feedback WHERE created_at >= datetime('now', ?)`, since);
  const byTech = all(`SELECT t.assignee_id AS id, COUNT(*) AS n, AVG(f.rating) AS avg FROM ticket_feedback f JOIN tickets t ON t.id = f.ticket_id
    WHERE f.created_at >= datetime('now', ?) AND t.assignee_id IS NOT NULL GROUP BY t.assignee_id`, since);
  const recent = all(`SELECT f.ticket_id, f.rating, f.comment, f.created_at, t.type, t.subject, u.name AS requester, a.name AS assignee
    FROM ticket_feedback f JOIN tickets t ON t.id = f.ticket_id JOIN users u ON u.id = t.requester_id LEFT JOIN users a ON a.id = t.assignee_id
    WHERE f.created_at >= datetime('now', ?) ORDER BY f.created_at DESC LIMIT 15`, since).map((x) => ({ ...x, number: ticketNo({ id: x.ticket_id, type: x.type }) }));
  return { ...overall, satisfied: overall.n ? Math.round((overall.happy / overall.n) * 100) : null, byTech, recent };
}

// ---------- The no-login survey page (opened from the email) ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FACES = { 5: '😀 Excellent', 4: '🙂 Good', 3: '😐 OK', 2: '🙁 Poor', 1: '😠 Very poor' };
export function surveyPage({ ticket, token, rating, done, error, existing }) {
  const body = error ? `<h1>Sorry</h1><p>${esc(error)}</p>`
    : done || existing ? `<h1>Thank you!</h1><p>Your feedback on <b>${esc(ticketNo(ticket))}</b> helps the IT team improve.</p>${existing && !done ? '<p class="m">Feedback for this ticket was already received.</p>' : ''}`
      : `<h1>How did we do?</h1><p class="m">${esc(ticketNo(ticket))} · ${esc(ticket.subject)}</p>
        <form method="post" action="/survey">
          <input type="hidden" name="t" value="${esc(token)}">
          <div class="opts">${[5, 4, 3, 2, 1].map((n) => `<label><input type="radio" name="r" value="${n}" ${Number(rating) === n ? 'checked' : ''} required> ${FACES[n]}</label>`).join('')}</div>
          <label class="c">Anything to add? (optional)<textarea name="comment" rows="3" maxlength="2000"></textarea></label>
          <button type="submit">Send feedback</button>
        </form>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>IT feedback</title>
<style>body{margin:0;font-family:Segoe UI,system-ui,sans-serif;background:#f3f5f9;color:#0f1a2b;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
.c0{background:#fff;border:1px solid #e3e8f0;border-radius:14px;padding:24px;max-width:420px;width:100%;box-sizing:border-box}h1{font-size:21px;margin:0 0 8px}.m{color:#6b7890;font-size:14px}
.opts{display:grid;gap:8px;margin:16px 0}.opts label{display:flex;gap:10px;align-items:center;border:1px solid #e3e8f0;border-radius:10px;padding:10px 12px;font-size:16px;cursor:pointer}
.c{display:grid;gap:6px;font-size:13px;font-weight:600;color:#44526a}textarea{font:inherit;font-size:15px;border:1px solid #d5dce7;border-radius:8px;padding:8px}
button{margin-top:14px;width:100%;min-height:46px;border:0;border-radius:10px;background:#1f5eff;color:#fff;font:inherit;font-size:16px;font-weight:600;cursor:pointer}</style>
</head><body><div class="c0"><div class="m" style="margin-bottom:10px"><b style="color:#1f5eff">DIFM IT Hub</b></div>${body}</div></body></html>`;
}
