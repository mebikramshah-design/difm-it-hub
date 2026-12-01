// Permission catalogue, role lookups and anti-escalation rules.
import { all, get } from './db.js';

export const PERMISSIONS = [
  { key: 'tickets.view_all', group: 'Service desk', label: 'View all tickets', hint: 'Without this, people only see tickets they raised themselves.' },
  { key: 'tickets.manage', group: 'Service desk', label: 'Work on tickets', hint: 'Assign, change status and priority, reply as IT, add internal notes, raise tickets for others. Can be assigned tickets.', implies: ['tickets.view_all'] },
  { key: 'assets.view', group: 'Assets', label: 'View asset inventory and assignments' },
  { key: 'assets.manage', group: 'Assets', label: 'Add and edit assets, upload asset documents', implies: ['assets.view'] },
  { key: 'assets.assign', group: 'Assets', label: 'Issue and return equipment', implies: ['assets.view'] },
  { key: 'projects.view', group: 'Projects', label: 'View projects' },
  { key: 'projects.tasks', group: 'Projects', label: 'Add and update project tasks', implies: ['projects.view'] },
  { key: 'projects.manage', group: 'Projects', label: 'Create and edit projects, team members, delete tasks', implies: ['projects.tasks'] },
  { key: 'kb.manage', group: 'Knowledge base', label: 'Write and publish knowledge base articles', hint: 'Everyone can read published articles; IT can also read internal ones.' },
  { key: 'people.view', group: 'People', label: 'View staff directory and profiles' },
  { key: 'people.manage', group: 'People', label: 'Create and edit user accounts, reset passwords', hint: 'Can only give out roles whose permissions they hold themselves.', implies: ['people.view'] },
  { key: 'org.manage', group: 'People', label: 'Manage departments and designations' },
  { key: 'reports.view', group: 'Reports', label: 'View reports and dashboards' },
  { key: 'reports.export', group: 'Reports', label: 'Export data to CSV', hint: 'Exports only include data the person can already see.', implies: ['reports.view'] },
  { key: 'settings.servicedesk', group: 'Administration', label: 'SLA policies, ticket categories, asset types' },
  { key: 'settings.email', group: 'Administration', label: 'Email notifications and email-to-ticket' },
  { key: 'roles.manage', group: 'Administration', label: 'Create and edit roles', hint: 'Can only include permissions they hold themselves.', implies: ['people.view'] },
  { key: 'audit.view', group: 'Administration', label: 'View audit log' },
];
export const ALL_KEYS = PERMISSIONS.map((p) => p.key);
const BY_KEY = Object.fromEntries(PERMISSIONS.map((p) => [p.key, p]));

/** Keep valid keys only and add implied permissions (e.g. "work on tickets" ⇒ "view all tickets"). */
export function expand(list) {
  const out = new Set();
  const add = (k) => { if (BY_KEY[k] && !out.has(k)) { out.add(k); (BY_KEY[k].implies || []).forEach(add); } };
  (Array.isArray(list) ? list : []).forEach(add);
  return ALL_KEYS.filter((k) => out.has(k));
}
const parse = (json) => { try { return expand(JSON.parse(json || '[]')); } catch { return []; } };

// Built-in roles. "code" ties them to the old fixed roles for migration. Locked roles can't be edited.
export const BUILT_IN_ROLES = [
  { code: 'employee', name: 'Employee', locked: 1, description: 'Self-service only: raise and follow their own tickets, see equipment issued to them.', permissions: [] },
  { code: 'technician', name: 'Technician', description: 'Works tickets, manages and issues equipment, updates project tasks.',
    permissions: ['tickets.manage', 'assets.manage', 'assets.assign', 'projects.tasks', 'people.view', 'kb.manage'] },
  { code: 'agent', name: 'Service Desk Agent', description: 'Front-line support: works tickets only, can look up assets and people.',
    permissions: ['tickets.manage', 'assets.view', 'people.view', 'kb.manage'] },
  { code: 'assets', name: 'Asset Coordinator', description: 'Looks after the inventory and equipment handovers. No ticket access beyond their own.',
    permissions: ['assets.manage', 'assets.assign', 'people.view', 'reports.view'] },
  { code: 'manager', name: 'IT Manager', description: 'Everything an IT team needs day to day, plus projects and reports. No system settings or user administration.',
    permissions: ['tickets.manage', 'assets.manage', 'assets.assign', 'projects.manage', 'people.view', 'reports.export', 'kb.manage'] },
  { code: 'admin', name: 'Administrator', locked: 1, description: 'Full access to every feature and setting.', permissions: ALL_KEYS },
];

// ---------- Lookups ----------
export const roleById = (id) => get('SELECT * FROM roles WHERE id = ?', id);
export const employeeRoleId = () => get("SELECT id FROM roles WHERE code = 'employee'")?.id;
export const rolePerms = (role) => (role ? (role.locked && role.code === 'admin' ? ALL_KEYS : parse(role.permissions)) : []);

/** All permissions of a user row (works for req.user and plain DB rows). The master has everything. */
export function permsOf(user) {
  if (!user) return [];
  if (user.is_master) return ALL_KEYS;
  if (Array.isArray(user._perms)) return user._perms;
  const p = rolePerms(user.role_id ? roleById(user.role_id) : null);
  user._perms = p;
  return p;
}
export const has = (user, key) => permsOf(user).includes(key);
export const hasAny = (user, keys) => keys.some((k) => has(user, k));
export const isSubset = (needed, held) => needed.every((k) => held.includes(k));

/** Active users holding a permission (used for "assignable technicians" and IT team alerts). */
export function usersWith(key) {
  const roles = Object.fromEntries(all('SELECT * FROM roles').map((r) => [r.id, rolePerms(r)]));
  return all('SELECT id, name, email, role_id, is_master FROM users WHERE active = 1')
    .filter((u) => u.is_master || (roles[u.role_id] || []).includes(key));
}
export function rolePermMap() {
  return Object.fromEntries(all('SELECT * FROM roles').map((r) => [r.id, rolePerms(r)]));
}

// ---------- Anti-escalation ----------
/** Can `actor` hand out this set of permissions? Only if they hold all of them (master can do anything). */
export const canGrant = (actor, perms) => !!actor.is_master || isSubset(perms, permsOf(actor));

/** Can `actor` edit `target`'s account? Returns null if allowed, otherwise the reason. */
/** A full Administrator: holds every permission (the built-in Administrator role, or the master). */
export const isFullAdmin = (user) => !!user && (!!user.is_master || isSubset(ALL_KEYS, permsOf(user)));

export function editBlockReason(actor, target) {
  // Administrators can edit everyone's profile and password, the master included.
  // (What stays with the master alone, such as role, deactivation, 2FA reset and transfer, is enforced in the route.)
  if (target.is_master && actor.id !== target.id) return isFullAdmin(actor) ? null : 'The master account can only be changed by its owner or an Administrator';
  if (actor.is_master || isFullAdmin(actor)) return null;
  if (!isSubset(permsOf(target), permsOf(actor))) return 'This person has permissions you do not have, so only someone with higher access can change their account';
  return null;
}
