// Ticket write operations shared by the web API and email-to-ticket.
import { get, run, tx, sqlTime } from './db.js';
import { dueDates } from './sla.js';
import { has } from './perms.js';
import { autoAssign } from './assign.js';

const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const TYPES = ['incident', 'request', 'problem', 'change'];
/** Is this user part of the IT team that works tickets? */
export const worksTickets = (user) => has(user, 'tickets.manage');

/** Insert a ticket with SLA due dates. Returns the new ticket id. */
export function createTicketRecord({
  type = 'incident', subject, description = null, category_id = null, priority = 'medium',
  requester_id, assignee_id = null, asset_id = null, source = 'portal', email_conversation_id = null,
}) {
  if (!PRIORITIES.includes(priority)) priority = 'medium';
  if (!TYPES.includes(type)) type = 'incident';
  const now = sqlTime();
  const id = run(
    `INSERT INTO tickets(type, subject, description, category_id, priority, requester_id, assignee_id, asset_id,
       response_due, resolve_due, created_at, updated_at, source, email_conversation_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    type, subject, description, category_id, priority, requester_id, assignee_id, asset_id,
    ...Object.values(dueDates(now, priority)), now, now, source, email_conversation_id,
  ).id;
  if (!assignee_id) autoAssign(id); // assignment rules (portal, email and web tickets alike)
  return id;
}

/** Add a comment; the first public reply from IT stops the response-SLA clock. */
export function addTicketComment(ticket, user, body, internal = false, source = 'portal') {
  const now = sqlTime();
  return tx(() => {
    const { id } = run('INSERT INTO ticket_comments(ticket_id, user_id, body, internal, created_at, source) VALUES (?, ?, ?, ?, ?, ?)',
      ticket.id, user.id, body, internal ? 1 : 0, now, source);
    if (worksTickets(user) && user.id !== ticket.requester_id && !ticket.first_response_at && !internal)
      run('UPDATE tickets SET updated_at = ?, first_response_at = ? WHERE id = ?', now, now, ticket.id);
    else run('UPDATE tickets SET updated_at = ? WHERE id = ?', now, ticket.id);
    return id;
  });
}
