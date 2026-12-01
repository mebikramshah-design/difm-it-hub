// Auto-assignment: the first active rule that matches a new, unassigned ticket decides who gets it.
import { all, get, run } from './db.js';
import { usersWith } from './perms.js';

const OPEN = "('open','in_progress','on_hold')";
export const parseIds = (s) => { try { return JSON.parse(s || '[]').map(Number).filter(Boolean); } catch { return []; } };

/** People in the rule who can currently work tickets (active, with permission). */
function eligible(rule) {
  const ids = parseIds(rule.user_ids);
  const workers = usersWith('tickets.manage').filter((u) => ids.includes(u.id));
  return ids.map((id) => workers.find((w) => w.id === id)).filter(Boolean); // keep the rule's order
}

/** Least-loaded person (fewest open tickets); ties go to whoever was assigned least recently. */
function balanced(people) {
  const ids = people.map((p) => p.id);
  const marks = ids.map(() => '?').join(',');
  const load = Object.fromEntries(all(`SELECT assignee_id AS id, COUNT(*) AS n FROM tickets WHERE status IN ${OPEN} AND assignee_id IN (${marks}) GROUP BY assignee_id`, ...ids).map((r) => [r.id, r.n]));
  const last = Object.fromEntries(all(`SELECT assignee_id AS id, MAX(id) AS t FROM tickets WHERE assignee_id IN (${marks}) GROUP BY assignee_id`, ...ids).map((r) => [r.id, r.t]));
  return [...people].sort((a, b) => (load[a.id] || 0) - (load[b.id] || 0) || (last[a.id] || 0) - (last[b.id] || 0))[0];
}

export function matches(rule, t) {
  return (!rule.category_id || rule.category_id === t.category_id) && (!rule.priority || rule.priority === t.priority) && (!rule.type || rule.type === t.type);
}

export function autoAssign(ticketId) {
  const t = get('SELECT * FROM tickets WHERE id = ?', ticketId);
  if (!t || t.assignee_id) return null;
  for (const rule of all('SELECT * FROM assignment_rules WHERE active = 1 ORDER BY sort, id')) {
    if (!matches(rule, t)) continue;
    const people = eligible(rule);
    if (!people.length) continue; // nobody available in this rule: try the next one
    const pick = rule.method === 'user' ? people[0] : balanced(people);
    run('UPDATE tickets SET assignee_id = ? WHERE id = ?', pick.id, t.id);
    run('INSERT INTO audit_log(user_id, action, entity, entity_id, details) VALUES (NULL, ?, ?, ?, ?)',
      'auto_assign', 'ticket', t.id, `Assigned to ${pick.name} automatically (rule "${rule.name}")`);
    return { user: pick, rule };
  }
  return null;
}
