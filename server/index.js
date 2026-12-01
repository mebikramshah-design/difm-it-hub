import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, get, run, tx, sqlTime } from './db.js';
import * as sla from './sla.js';
import { hashPassword, verifyPassword, validPassword } from './password.js';
import { registerSso, ssoEnabled, LOCAL_LOGIN } from './sso.js';
import { startMailer, providerInfo, processOutbox, retryEmail, outboxCounts } from './mailer.js';
import * as notify from './notify.js';
import { setSetting } from './db.js';
import { createTicketRecord, addTicketComment } from './tickets.js';
import * as inbound from './inbound.js';
import * as files from './files.js';
import * as P from './perms.js';
import * as mfa from './mfa.js';
import { registerPortal, PORTAL_DAYS, placeholderEmail, NO_EMAIL } from './portal.js';
import * as backup from './backup.js';
import { parseIds } from './assign.js';
import * as csat from './csat.js';
import * as kb from './kb.js';
import qrcode from 'qrcode-generator';
import * as wf from './workforce.js';

// Notifications must never break the business action that triggered them.
const safe = (fn) => { try { fn(); } catch (e) { console.error('Notification error:', e.message); } };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const SESSION_HOURS = Number(process.env.SESSION_HOURS) || 12;
const SECURE_COOKIE = process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production';
const OPEN = "('open','in_progress','on_hold')";

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const jsonBody = express.json({ limit: '1mb' });
app.use((req, res, next) => (req.path === '/api/employees/import' ? next() : jsonBody(req, res, next))); // import has its own 5 MB limit

// ---------- Security headers ----------
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (SECURE_COOKIE) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// ---------- Helpers ----------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, msg) => { throw new HttpError(status, msg); };
const int = (v) => (v === '' || v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v, max = 5000) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null);
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
// Permission helpers (see perms.js). The master account holds every permission.
const can = (u, key) => P.has(u, key);
const seesAllTickets = (u) => can(u, 'tickets.view_all');
const worksTickets = (u) => can(u, 'tickets.manage');
const TYPE_PREFIX = { incident: 'INC', request: 'REQ', problem: 'PRB', change: 'CHG' };
const ticketNo = (t) => `${TYPE_PREFIX[t.type] || 'TKT'}-${1000 + t.id}`;
const withNo = (t) => (t ? { ...t, number: ticketNo(t) } : t);

function audit(req, action, entity, entityId, details) {
  run('INSERT INTO audit_log(user_id, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?)',
    req.user?.id, action, entity, entityId, typeof details === 'string' ? details : details ? JSON.stringify(details) : null);
}

// Build "SET a=?, b=?" from an object
function updateRow(table, id, data) {
  const keys = Object.keys(data);
  if (!keys.length) return;
  run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => data[k]), id);
}

// ---------- Sessions ----------
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}
function setSessionCookie(res, token, maxAge) {
  res.append('Set-Cookie', `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${SECURE_COOKIE ? '; Secure' : ''}`);
}

function auth(req, res, next) {
  // The employee portal uses its own cookie (psid) so it never mixes with an IT sign-in in the same browser.
  // Plain links and <img> tags can't send headers, so file downloads may use the portal cookie as a fallback; nothing else does.
  const portalClient = req.get('X-Client') === 'portal';
  const isDownload = req.method === 'GET' && /^\/api\/attachments\/\d+\/download$/.test(req.originalUrl.split('?')[0]);
  const token = portalClient ? readCookie(req, 'psid') : readCookie(req, 'sid') || (isDownload ? readCookie(req, 'psid') : null);
  if (!token) return res.status(401).json({ error: 'Not signed in' });
  const row = get(
    `SELECT u.*, s.method AS session_method, s.remember AS session_remember, s.expires_at AS session_expires FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.active = 1`, sha(token));
  if (!row) return res.status(401).json({ error: 'Session expired' });
  for (const k of ['password_hash', 'totp_secret', 'totp_pending']) delete row[k];
  req.user = row;
  // Basic CSRF defence (in addition to SameSite=Lax): mutating calls must come from our JS client.
  if (req.method !== 'GET' && req.get('X-Requested-With') !== 'ithub') return res.status(403).json({ error: 'Bad request origin' });
  if (row.session_method === 'portal') {
    // Employee number + name is not a secret, so portal sessions are always self-service only,
    // whatever the account's role: no IT permissions, never the master.
    row._perms = [];
    row.is_master = 0;
    // "Keep me signed in": slide the expiry forward (at most once a day)
    if (row.session_remember && new Date(row.session_expires.replace(' ', 'T') + 'Z') < Date.now() + (PORTAL_DAYS - 1) * 86400e3) {
      run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', sqlTime(new Date(Date.now() + PORTAL_DAYS * 86400e3)), sha(token));
      res.append('Set-Cookie', `psid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${PORTAL_DAYS * 86400}${SECURE_COOKIE ? '; Secure' : ''}`);
    }
    return next();
  }
  const path = req.originalUrl.split('?')[0];
  // Temporary passwords: nothing else works until the person sets their own password.
  if (row.must_change_password && !['/api/auth/me', '/api/auth/password'].includes(path))
    return res.status(403).json({ error: 'Please set a new password before continuing', code: 'password_change_required' });
  // People who must use 2FA and signed in with a password: nothing else works until they set it up.
  if (needsMfaSetup(row) && !['/api/auth/me', '/api/auth/password', '/api/auth/mfa/setup', '/api/auth/mfa/enable'].includes(path))
    return res.status(403).json({ error: 'Please set up two-factor sign-in before continuing', code: 'mfa_setup_required' });
  next();
}
// Microsoft 365 sign-ins are protected by Microsoft's own MFA; the app's 2FA covers password sign-ins.
const needsMfaSetup = (u) => u.session_method !== 'sso' && !u.totp_enabled && mfa.requiresMfa(u);
const DENIED = { error: 'You do not have permission for this action' };
/** Route guard: the user must hold every listed permission. */
const need = (...keys) => (req, res, next) => (keys.every((k) => can(req.user, k)) ? next() : res.status(403).json(DENIED));
/** Route guard: the user must hold at least one of the listed permissions. */
const needAny = (...keys) => (req, res, next) => (keys.some((k) => can(req.user, k)) ? next() : res.status(403).json(DENIED));

// Login throttling: 8 failed attempts per email+IP per 15 minutes
const attempts = new Map();
function throttled(key) {
  const a = attempts.get(key);
  return a && a.count >= 8 && Date.now() - a.first < 15 * 60e3;
}
function noteFail(key) {
  const a = attempts.get(key);
  if (!a || Date.now() - a.first > 15 * 60e3) attempts.set(key, { count: 1, first: Date.now() });
  else a.count++;
}

// ---------- Auth ----------
function createSession(req, res, user, method = 'password') {
  const token = crypto.randomBytes(32).toString('hex');
  run("DELETE FROM sessions WHERE expires_at < datetime('now')");
  run('INSERT INTO sessions(token_hash, user_id, expires_at, method) VALUES (?, ?, ?, ?)', sha(token), user.id,
    sqlTime(new Date(Date.now() + SESSION_HOURS * 3600e3)), method === 'Microsoft 365' ? 'sso' : 'password');
  setSessionCookie(res, token, SESSION_HOURS * 3600);
  req.user = user;
  audit(req, 'login', 'user', user.id, `Signed in with ${method}`);
}

app.get('/api/auth/config', (req, res) => res.json({ sso: ssoEnabled, localLogin: LOCAL_LOGIN, review: mfa.REVIEW_MODE }));

app.post('/api/auth/login', (req, res) => {
  const email = str(req.body?.email, 200)?.toLowerCase();
  const password = String(req.body?.password || '');
  const key = `${email}|${req.ip}`;
  if (throttled(key)) fail(429, 'Too many attempts. Try again in 15 minutes.');
  const user = email && get('SELECT * FROM users WHERE email = ? AND active = 1', email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    noteFail(key);
    fail(401, 'Invalid email or password');
  }
  // Password policy: the master account can always use its password (break-glass if Microsoft 365 is down).
  const allowed = LOCAL_LOGIN === 'all' || user.is_master || (LOCAL_LOGIN === 'admins' && can(user, 'roles.manage'));
  if (!allowed) fail(403, 'Please use "Sign in with Microsoft".');
  attempts.delete(key);
  // Step 2 for people with 2FA on: no session yet, just a short-lived challenge waiting for the code
  if (user.totp_enabled) return res.json({ mfa: 'required', token: mfa.createChallenge(user.id) });
  createSession(req, res, user, 'password');
  res.json({ ok: true, mustChangePassword: !!user.must_change_password, mfaSetupRequired: mfa.requiresMfa(user) });
});

app.post('/api/auth/login/mfa', (req, res) => {
  const token = String(req.body?.token || '');
  const key = `mfa|${req.ip}`;
  if (throttled(key)) fail(429, 'Too many attempts. Try again in 15 minutes.');
  let result;
  try {
    result = mfa.completeChallenge(token, req.body?.code);
  } catch (e) {
    noteFail(key);
    fail(e.status || 401, e.message);
  }
  attempts.delete(key);
  const { user, method } = result;
  createSession(req, res, user, method === 'recovery' ? 'password + recovery code' : 'password + authenticator code');
  const left = mfa.recoveryCodesLeft(user.id);
  res.json({ ok: true, mustChangePassword: !!user.must_change_password, usedRecovery: method === 'recovery', recoveryLeft: left });
});

app.post('/api/auth/logout', (req, res) => {
  const token = readCookie(req, 'sid');
  if (token) run('DELETE FROM sessions WHERE token_hash = ?', sha(token));
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
});

app.get('/api/auth/me', auth, (req, res) => {
  const u = get(
    `SELECT u.id, u.emp_code, u.name, u.email, u.phone, u.location, u.joined_on, u.is_master, u.must_change_password, u.role_id,
       u.totp_enabled, u.totp_enabled_at, r.name AS role_name, d.name AS department, g.title AS designation, (u.entra_oid IS NOT NULL) AS sso_linked
     FROM users u LEFT JOIN roles r ON r.id = u.role_id LEFT JOIN departments d ON d.id = u.department_id
     LEFT JOIN designations g ON g.id = u.designation_id WHERE u.id = ?`, req.user.id);
  res.json({ user: {
    ...u, perms: P.permsOf(req.user),
    mfa_required: mfa.requiresMfa(req.user), mfa_setup_required: needsMfaSetup(req.user),
    recovery_left: u.totp_enabled ? mfa.recoveryCodesLeft(u.id) : 0, session_method: req.user.session_method,
  } });
});

// ---------- Two-factor sign-in (own account) ----------
const needPassword = (req) => {
  const row = get('SELECT password_hash FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(String(req.body?.password || ''), row.password_hash)) fail(400, 'Your password is incorrect');
};
app.post('/api/auth/mfa/setup', auth, (req, res) => {
  if (mfa.REVIEW_MODE) fail(403, 'Two-factor sign-in is switched off in this review copy, because the demo logins are shared.');
  if (req.user.totp_enabled) fail(400, 'Two-factor sign-in is already on. Turn it off first to move it to a new phone.');
  res.json(mfa.startSetup(req.user));
});
app.post('/api/auth/mfa/enable', auth, (req, res) => {
  if (req.user.totp_enabled) fail(400, 'Two-factor sign-in is already on');
  let codes;
  try { codes = mfa.finishSetup(req.user.id, req.body?.code); } catch (e) { fail(400, e.message); }
  // Sign out other sessions: from now on every password sign-in needs the second factor
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', req.user.id, sha(readCookie(req, 'sid')));
  audit(req, 'mfa_enabled', 'user', req.user.id, 'Two-factor sign-in turned on');
  res.json({ recoveryCodes: codes });
});
app.post('/api/auth/mfa/disable', auth, (req, res) => {
  if (!req.user.totp_enabled) fail(400, 'Two-factor sign-in is not on');
  if (mfa.requiresMfa(req.user)) fail(400, 'Two-factor sign-in is required for your account and cannot be turned off');
  needPassword(req);
  if (!mfa.checkSecondFactor(req.user.id, req.body?.code)) fail(400, 'That code is not correct');
  mfa.resetMfa(req.user.id);
  audit(req, 'mfa_disabled', 'user', req.user.id, 'Two-factor sign-in turned off');
  res.json({ ok: true });
});
app.post('/api/auth/mfa/recovery-codes', auth, (req, res) => {
  if (!req.user.totp_enabled) fail(400, 'Two-factor sign-in is not on');
  needPassword(req);
  if (!mfa.checkSecondFactor(req.user.id, req.body?.code)) fail(400, 'That code is not correct');
  const codes = mfa.regenerateRecoveryCodes(req.user.id);
  audit(req, 'mfa_recovery_codes', 'user', req.user.id, 'New recovery codes generated (old ones no longer work)');
  res.json({ recoveryCodes: codes });
});

// ---------- Assignment rules ----------
const RULE_PRIORITIES = ['low', 'medium', 'high', 'critical'];
const RULE_TYPES = ['incident', 'request', 'problem', 'change'];
function ruleInput(b) {
  const name = str(b.name, 80) || fail(400, 'Give the rule a name');
  const method = b.method === 'balanced' ? 'balanced' : 'user';
  const ids = [...new Set((Array.isArray(b.user_ids) ? b.user_ids : []).map(Number).filter(Boolean))];
  if (!ids.length) fail(400, 'Choose who gets the tickets');
  if (method === 'user' && ids.length > 1) fail(400, 'Choose one person, or switch to "share between"');
  const workers = P.usersWith('tickets.manage').map((u) => u.id);
  if (ids.some((id) => !workers.includes(id))) fail(400, 'Everyone in a rule must be able to work on tickets');
  const category_id = int(b.category_id);
  if (category_id && !get('SELECT id FROM categories WHERE id = ?', category_id)) fail(400, 'Unknown category');
  return {
    name, method, user_ids: JSON.stringify(ids), category_id,
    priority: RULE_PRIORITIES.includes(b.priority) ? b.priority : null, type: RULE_TYPES.includes(b.type) ? b.type : null,
    active: b.active === false ? 0 : 1,
  };
}
app.get('/api/assignment-rules', auth, need('settings.servicedesk'), (req, res) => {
  const names = Object.fromEntries(all('SELECT id, name FROM users').map((u) => [u.id, u.name]));
  res.json(all('SELECT r.*, c.name AS category_name FROM assignment_rules r LEFT JOIN categories c ON c.id = r.category_id ORDER BY r.sort, r.id')
    .map((r) => ({ ...r, user_ids: parseIds(r.user_ids), user_names: parseIds(r.user_ids).map((id) => names[id] || '?') })));
});
app.post('/api/assignment-rules', auth, need('settings.servicedesk'), (req, res) => {
  const d = ruleInput(req.body || {});
  const sort = get('SELECT IFNULL(MAX(sort), 0) + 1 AS n FROM assignment_rules').n;
  const { id } = run('INSERT INTO assignment_rules(name, category_id, priority, type, method, user_ids, active, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    d.name, d.category_id, d.priority, d.type, d.method, d.user_ids, d.active, sort);
  audit(req, 'create', 'assignment_rule', id, `Assignment rule "${d.name}" created`);
  res.status(201).json({ id });
});
app.put('/api/assignment-rules/:id', auth, need('settings.servicedesk'), (req, res) => {
  const id = int(req.params.id);
  get('SELECT id FROM assignment_rules WHERE id = ?', id) || fail(404, 'Rule not found');
  const d = ruleInput(req.body || {});
  run('UPDATE assignment_rules SET name = ?, category_id = ?, priority = ?, type = ?, method = ?, user_ids = ?, active = ? WHERE id = ?',
    d.name, d.category_id, d.priority, d.type, d.method, d.user_ids, d.active, id);
  audit(req, 'update', 'assignment_rule', id, `Assignment rule "${d.name}" ${d.active ? 'updated' : 'turned off'}`);
  res.json({ ok: true });
});
app.post('/api/assignment-rules/:id/move', auth, need('settings.servicedesk'), (req, res) => {
  const rules = all('SELECT id FROM assignment_rules ORDER BY sort, id').map((r) => r.id);
  const i = rules.indexOf(int(req.params.id));
  const j = req.body?.dir === 'up' ? i - 1 : i + 1;
  if (i < 0) fail(404, 'Rule not found');
  if (j >= 0 && j < rules.length) [rules[i], rules[j]] = [rules[j], rules[i]];
  tx(() => rules.forEach((id, n) => run('UPDATE assignment_rules SET sort = ? WHERE id = ?', n + 1, id)));
  res.json({ ok: true });
});
app.delete('/api/assignment-rules/:id', auth, need('settings.servicedesk'), (req, res) => {
  const r = get('SELECT * FROM assignment_rules WHERE id = ?', int(req.params.id)) || fail(404, 'Rule not found');
  run('DELETE FROM assignment_rules WHERE id = ?', r.id);
  audit(req, 'delete', 'assignment_rule', r.id, `Assignment rule "${r.name}" deleted`);
  res.json({ ok: true });
});

// ---------- Saved replies ----------
// Personal replies belong to one technician; shared ones are visible to the whole IT team (managed by service desk admins).
app.get('/api/canned', auth, need('tickets.manage'), (req, res) => {
  res.json(all(`SELECT c.*, u.name AS owner_name FROM canned_responses c LEFT JOIN users u ON u.id = c.owner_id
                WHERE c.shared = 1 OR c.owner_id = ? ORDER BY c.shared DESC, c.title`, req.user.id));
});
function cannedInput(req) {
  const b = req.body || {};
  const shared = b.shared ? 1 : 0;
  if (shared && !can(req.user, 'settings.servicedesk')) fail(403, 'Only service desk administrators can create shared replies');
  return { title: str(b.title, 100) || fail(400, 'Give the reply a title'), body: str(b.body, 5000) || fail(400, 'The reply text is empty'), shared };
}
function ownCanned(req) {
  const c = get('SELECT * FROM canned_responses WHERE id = ?', int(req.params.id)) || fail(404, 'Not found');
  if (c.shared ? !can(req.user, 'settings.servicedesk') : c.owner_id !== req.user.id) fail(403, 'You can only change your own replies');
  return c;
}
app.post('/api/canned', auth, need('tickets.manage'), (req, res) => {
  const d = cannedInput(req);
  const { id } = run('INSERT INTO canned_responses(title, body, shared, owner_id) VALUES (?, ?, ?, ?)', d.title, d.body, d.shared, d.shared ? null : req.user.id);
  res.status(201).json({ id });
});
app.put('/api/canned/:id', auth, need('tickets.manage'), (req, res) => {
  const c = ownCanned(req);
  const d = cannedInput(req);
  run("UPDATE canned_responses SET title = ?, body = ?, shared = ?, owner_id = ?, updated_at = datetime('now') WHERE id = ?",
    d.title, d.body, d.shared, d.shared ? null : c.owner_id || req.user.id, c.id);
  res.json({ ok: true });
});
app.delete('/api/canned/:id', auth, need('tickets.manage'), (req, res) => {
  run('DELETE FROM canned_responses WHERE id = ?', ownCanned(req).id);
  res.json({ ok: true });
});

// ---------- Employees (directory + bulk import) ----------
app.get('/api/employees', auth, need('people.view'), (req, res) => {
  res.json(wf.listEmployees({ q: str(req.query.q, 100), contract: req.query.contract, department: int(req.query.department), active: req.query.active }));
});
app.get('/api/employees/template.csv', auth, need('people.manage'), (req, res) => {
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="employee-import-template.csv"' });
  res.send(wf.templateCsv());
});
app.get('/api/employees/:id', auth, need('people.view'), (req, res) => {
  res.json(wf.employeeCard(int(req.params.id)) || fail(404, 'Employee not found'));
});
app.post('/api/employees/import', auth, need('people.manage'), express.json({ limit: '5mb' }), (req, res) => {
  try {
    res.json(wf.importEmployees(req.user, req.body?.text, { commit: req.body?.commit === true, createMissing: req.body?.createMissing !== false }));
  } catch (e) { fail(e.status || 400, e.message); }
});

// ---------- Contracts ----------
app.get('/api/contracts', auth, need('people.view'), (req, res) => res.json(wf.listContracts()));
app.get('/api/contracts/:id', auth, need('people.view'), (req, res) => res.json(wf.contractDetail(int(req.params.id)) || fail(404, 'Contract not found')));
app.get('/api/contracts/:id/export.csv', auth, need('people.view'), need('reports.export'), (req, res) => {
  get('SELECT id FROM contracts WHERE id = ?', int(req.params.id)) || fail(404, 'Contract not found');
  const { name, csv } = wf.contractCsv(int(req.params.id));
  audit(req, 'export', 'contract', int(req.params.id), `Contract ${name}: employees and assets`);
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="contract-${name}-${sqlTime().slice(0, 10)}.csv"` });
  res.send(csv);
});
app.post('/api/contracts', auth, need('org.manage'), (req, res) => {
  let d;
  try { d = wf.contractInput(req.body || {}); } catch (e) { fail(e.status || 400, e.message); }
  const { id } = run('INSERT INTO contracts(code, name, client, location, manager_id, start_date, end_date, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    d.code, d.name, d.client, d.location, d.manager_id, d.start_date, d.end_date, d.status, d.notes);
  audit(req, 'create', 'contract', id, `Contract ${d.code} – ${d.name}`);
  res.status(201).json({ id });
});
app.put('/api/contracts/:id', auth, need('org.manage'), (req, res) => {
  const id = int(req.params.id);
  get('SELECT id FROM contracts WHERE id = ?', id) || fail(404, 'Contract not found');
  let d;
  try { d = wf.contractInput(req.body || {}); } catch (e) { fail(e.status || 400, e.message); }
  run('UPDATE contracts SET code = ?, name = ?, client = ?, location = ?, manager_id = ?, start_date = ?, end_date = ?, status = ?, notes = ? WHERE id = ?',
    d.code, d.name, d.client, d.location, d.manager_id, d.start_date, d.end_date, d.status, d.notes, id);
  audit(req, 'update', 'contract', id, `Contract ${d.code} – ${d.name} (${d.status})`);
  res.json({ ok: true });
});
app.delete('/api/contracts/:id', auth, need('org.manage'), (req, res) => {
  const c = get('SELECT * FROM contracts WHERE id = ?', int(req.params.id)) || fail(404, 'Contract not found');
  const n = get('SELECT COUNT(*) AS n FROM users WHERE contract_id = ?', c.id).n;
  if (n) fail(409, `Move the ${n} employee${n === 1 ? '' : 's'} on this contract to another contract first`);
  run('DELETE FROM contracts WHERE id = ?', c.id);
  audit(req, 'delete', 'contract', c.id, `Contract ${c.code} deleted`);
  res.json({ ok: true });
});
// Put employees on this contract (moves them from any other contract)
app.post('/api/contracts/:id/members', auth, need('org.manage'), (req, res) => {
  const c = get('SELECT * FROM contracts WHERE id = ?', int(req.params.id)) || fail(404, 'Contract not found');
  const ids = [...new Set((Array.isArray(req.body?.user_ids) ? req.body.user_ids : []).map(Number).filter(Boolean))];
  if (!ids.length) fail(400, 'Choose at least one employee');
  const found = all(`SELECT id, name FROM users WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids);
  tx(() => found.forEach((u) => run('UPDATE users SET contract_id = ? WHERE id = ?', c.id, u.id)));
  audit(req, 'update', 'contract', c.id, `Added to ${c.code}: ${found.map((u) => u.name).join(', ')}`);
  res.json({ ok: true, added: found.length });
});
app.delete('/api/contracts/:id/members/:uid', auth, need('org.manage'), (req, res) => {
  const c = get('SELECT * FROM contracts WHERE id = ?', int(req.params.id)) || fail(404, 'Contract not found');
  const u = get('SELECT id, name FROM users WHERE id = ? AND contract_id = ?', int(req.params.uid), c.id) || fail(404, 'Not on this contract');
  run('UPDATE users SET contract_id = NULL WHERE id = ?', u.id);
  audit(req, 'update', 'contract', c.id, `Removed from ${c.code}: ${u.name}`);
  res.json({ ok: true });
});

// ---------- Asset QR labels ----------
const publicBase = (req) => (process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
app.get('/api/assets/labels', auth, need('assets.view'), (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 200);
  if (!ids.length) fail(400, 'Choose at least one asset');
  const rows = all(`SELECT a.id, a.tag, a.name, a.serial, t.name AS type_name FROM assets a LEFT JOIN asset_types t ON t.id = a.type_id
    WHERE a.id IN (${ids.map(() => '?').join(',')}) ORDER BY a.tag`, ...ids);
  const base = publicBase(req);
  res.json(rows.map((a) => {
    const q = qrcode(0, 'M');
    q.addData(`${base}/a/${encodeURIComponent(a.tag)}`);
    q.make();
    return { ...a, url: `${base}/a/${a.tag}`, qr: `data:image/svg+xml;base64,${Buffer.from(q.createSvgTag({ cellSize: 4, margin: 1, scalable: true })).toString('base64')}` };
  }));
});
// Scanning a label: IT goes to the asset record; everyone else to "report a problem" in the portal
function sessionUser(req) {
  for (const name of ['sid', 'psid']) {
    const token = readCookie(req, name);
    if (!token) continue;
    const u = get(`SELECT u.*, s.method AS session_method FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.active = 1`, sha(token));
    if (u) { if (u.session_method === 'portal') { u._perms = []; u.is_master = 0; } return u; }
  }
  return null;
}
app.get('/a/:tag', (req, res) => {
  const a = get('SELECT id FROM assets WHERE tag = ?', String(req.params.tag).slice(0, 40));
  if (!a) return res.redirect('/portal');
  const u = sessionUser(req);
  res.redirect(u && can(u, 'assets.view') ? `/#/assets/${a.id}` : `/portal#/new?asset=${a.id}`);
});

// ---------- Knowledge base ----------
app.get('/api/kb', auth, (req, res) => {
  res.json(kb.listArticles(req.user, { q: str(req.query.q, 200), category: int(req.query.category), status: req.query.status }));
});
// Suggestions while someone describes their problem (published public articles only)
app.get('/api/kb/suggest', auth, (req, res) => {
  res.json(kb.listArticles(req.user, { q: str(req.query.q, 200), limit: 3, publicOnly: true }));
});
app.get('/api/kb/:id', auth, (req, res) => {
  const a = kb.getArticle(int(req.params.id));
  if (!kb.canRead(req.user, a)) fail(404, 'Article not found');
  if (a.status === 'published' && a.author_id !== req.user.id) { kb.addView(a.id); a.views += 1; }
  res.json({ ...a, canEdit: can(req.user, 'kb.manage') });
});
app.post('/api/kb', auth, need('kb.manage'), (req, res) => {
  let d;
  try { d = kb.articleInput(req.body || {}); } catch (e) { fail(e.status || 400, e.message); }
  const { id } = run('INSERT INTO kb_articles(title, body, category_id, audience, status, tags, author_id, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    d.title, d.body, d.category_id, d.audience, d.status, d.tags, req.user.id, req.user.id);
  audit(req, 'create', 'kb_article', id, `Article "${d.title}" (${d.status}, ${d.audience})`);
  res.status(201).json({ id });
});
app.put('/api/kb/:id', auth, need('kb.manage'), (req, res) => {
  const a = kb.getArticle(int(req.params.id)) || fail(404, 'Article not found');
  let d;
  try { d = kb.articleInput(req.body || {}); } catch (e) { fail(e.status || 400, e.message); }
  run("UPDATE kb_articles SET title = ?, body = ?, category_id = ?, audience = ?, status = ?, tags = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?",
    d.title, d.body, d.category_id, d.audience, d.status, d.tags, req.user.id, a.id);
  audit(req, 'update', 'kb_article', a.id, `Article "${d.title}" (${d.status}, ${d.audience})`);
  res.json({ ok: true });
});
app.delete('/api/kb/:id', auth, need('kb.manage'), (req, res) => {
  const a = kb.getArticle(int(req.params.id)) || fail(404, 'Article not found');
  run('DELETE FROM kb_articles WHERE id = ?', a.id);
  audit(req, 'delete', 'kb_article', a.id, `Article "${a.title}" deleted`);
  res.json({ ok: true });
});
const helpfulVotes = new Set(); // one vote per person per article (per server run)
app.post('/api/kb/:id/helpful', auth, (req, res) => {
  const a = kb.getArticle(int(req.params.id));
  if (!kb.canRead(req.user, a) || a.status !== 'published') fail(404, 'Article not found');
  const key = `${req.user.id}:${a.id}`;
  if (!helpfulVotes.has(key)) {
    helpfulVotes.add(key);
    run(`UPDATE kb_articles SET ${req.body?.helpful ? 'helpful_yes = helpful_yes' : 'helpful_no = helpful_no'} + 1 WHERE id = ?`, a.id);
  }
  res.json({ ok: true });
});

// ---------- Customer satisfaction ----------
app.post('/api/tickets/:id/feedback', auth, (req, res) => {
  const t = loadTicket(req);
  if (t.requester_id !== req.user.id) fail(403, 'Only the person who raised the ticket can rate it');
  let f;
  try {
    f = csat.recordFeedback(t, { rating: req.body?.rating, comment: req.body?.comment, userId: req.user.id, source: req.user.session_method === 'portal' ? 'portal' : 'app' });
  } catch (e) { fail(e.status || 400, e.message); }
  if (f.rating <= 2) safe(() => notify.lowRating(t.id, f.rating, f.comment));
  res.status(201).json(f);
});
// Survey page from the email link: no sign-in, signed + expiring link, and a Submit step so email scanners can't vote
app.get('/survey', (req, res) => {
  const tok = String(req.query.t || '');
  const r = csat.readToken(tok);
  res.set('Cache-Control', 'no-store');
  if (r.error) return res.status(400).send(csat.surveyPage({ error: r.error }));
  res.send(csat.surveyPage({ ticket: r.ticket, token: tok, rating: req.query.r, existing: !!csat.feedbackFor(r.ticket.id) }));
});
app.post('/survey', express.urlencoded({ extended: false, limit: '10kb' }), (req, res) => {
  const tok = String(req.body?.t || '');
  const r = csat.readToken(tok);
  res.set('Cache-Control', 'no-store');
  if (r.error) return res.status(400).send(csat.surveyPage({ error: r.error }));
  try {
    const f = csat.recordFeedback(r.ticket, { rating: req.body?.r, comment: req.body?.comment, userId: r.ticket.requester_id, source: 'email' });
    if (f.rating <= 2) safe(() => notify.lowRating(r.ticket.id, f.rating, f.comment));
    res.send(csat.surveyPage({ ticket: r.ticket, done: true }));
  } catch (e) {
    res.status(e.status === 409 ? 200 : 400).send(e.status === 409 ? csat.surveyPage({ ticket: r.ticket, existing: true }) : csat.surveyPage({ error: e.message }));
  }
});

// ---------- Backups (master only: a backup contains everything) ----------
const masterOnly = (req, res, next) => (req.user.is_master ? next() : res.status(403).json({ error: 'Only the master account can manage backups' }));
app.get('/api/backups', auth, masterOnly, (req, res) => res.json({ ...backup.backupStatus(), backups: backup.listBackups() }));
app.post('/api/backups', auth, masterOnly, (req, res) => {
  let m;
  try { m = backup.createBackup('manual', req.user.name); } catch (e) { fail(500, `Backup failed: ${e.message}`); }
  audit(req, 'backup', 'system', null, `Backup ${m.name} created (${m.counts.tickets} tickets, ${m.attachmentsNew} new files)`);
  res.status(201).json(m);
});
app.get('/api/backups/:name/download', auth, masterOnly, (req, res) => {
  const f = backup.backupDbFile(req.params.name) || fail(404, 'Backup not found');
  audit(req, 'backup_download', 'system', null, `Downloaded backup ${req.params.name}`);
  res.download(f, `${req.params.name}.db`);
});

// ---------- Security policy (master only) ----------
app.get('/api/security', auth, (req, res) => {
  if (!req.user.is_master) fail(403, 'Only the master account can change security policy');
  const users = all('SELECT id, name, email, is_master, role_id, totp_enabled FROM users WHERE active = 1');
  const required = users.filter((u) => mfa.requiresMfa(u));
  res.json({
    policy: mfa.mfaPolicy(), policies: mfa.POLICIES, privilegedPermissions: mfa.PRIVILEGED,
    required: required.length, enrolled: required.filter((u) => u.totp_enabled).length,
    missing: required.filter((u) => !u.totp_enabled).map((u) => ({ id: u.id, name: u.name, email: u.email })),
  });
});
app.put('/api/security', auth, (req, res) => {
  if (!req.user.is_master) fail(403, 'Only the master account can change security policy');
  const p = String(req.body?.policy || '');
  if (!mfa.POLICIES[p]) fail(400, 'Choose a valid option');
  setSetting('security.mfa_required', p);
  audit(req, 'update', 'settings', null, `Two-factor sign-in required for: ${mfa.POLICIES[p]}`);
  res.json({ ok: true });
});

app.post('/api/auth/password', auth, (req, res) => {
  const { current, next: nextPw } = req.body || {};
  const row = get('SELECT password_hash FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(current, row.password_hash)) fail(400, 'Current password is incorrect');
  if (!validPassword(nextPw)) fail(400, 'New password must be at least 8 characters and include a letter and a number');
  if (current === nextPw) fail(400, 'Choose a password different from the current one');
  run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(nextPw), req.user.id);
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', req.user.id, sha(readCookie(req, 'sid')));
  audit(req, 'password_change', 'user', req.user.id);
  res.json({ ok: true });
});

// ---------- Meta / lookups ----------
app.get('/api/meta', auth, (req, res) => {
  const roleMap = P.rolePermMap();
  const seesRoles = ['people.view', 'people.manage', 'roles.manage'].some((k) => can(req.user, k));
  res.json({
    permissions: P.PERMISSIONS,
    roles: seesRoles ? listRoles() : [],
    contracts: can(req.user, 'people.view') ? all('SELECT id, code, name, status FROM contracts ORDER BY code') : [],
    users: all(
      `SELECT u.id, u.name, u.emp_code, u.department_id, u.role_id, u.is_master, r.name AS role_name, d.name AS department, g.title AS designation
       FROM users u LEFT JOIN roles r ON r.id = u.role_id LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations g ON g.id = u.designation_id
       WHERE u.active = 1 ORDER BY u.name`)
      .map((u) => ({ ...u, can_work: !!u.is_master || (roleMap[u.role_id] || []).includes('tickets.manage') })),
    departments: all('SELECT d.*, (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id AND u.active = 1) AS headcount FROM departments d ORDER BY name'),
    designations: all('SELECT g.*, d.name AS department FROM designations g LEFT JOIN departments d ON d.id = g.department_id ORDER BY d.name, g.level DESC, g.title'),
    categories: all('SELECT * FROM categories ORDER BY name'),
    asset_types: all('SELECT * FROM asset_types ORDER BY name'),
    attachments: { maxMb: files.MAX_MB, extensions: files.EXTENSIONS },
    sla: all("SELECT * FROM sla_policies ORDER BY CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END"),
    slaCalendar: sla.describeCalendar(),
  });
});

function listRoles() {
  return all(`SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id AND u.active = 1) AS user_count FROM roles r
              ORDER BY CASE r.code WHEN 'employee' THEN 0 WHEN 'admin' THEN 2 ELSE 1 END, r.name`)
    .map((r) => ({ ...r, permissions: P.rolePerms(r) }));
}

const LOOKUPS = {
  departments: { table: 'departments', fields: ['name', 'code'], required: 'name', perm: 'org.manage' },
  designations: { table: 'designations', fields: ['title', 'department_id', 'level'], required: 'title', perm: 'org.manage' },
  categories: { table: 'categories', fields: ['name'], required: 'name', perm: 'settings.servicedesk' },
  'asset-types': { table: 'asset_types', fields: ['name', 'prefix'], required: 'name', perm: 'settings.servicedesk' },
};
const lookupCfg = (req) => {
  const cfg = LOOKUPS[req.params.kind] || fail(404, 'Unknown list');
  if (!can(req.user, cfg.perm)) fail(403, DENIED.error);
  return cfg;
};
function lookupData(cfg, body) {
  const data = {};
  for (const f of cfg.fields) if (f in body) data[f] = f.endsWith('_id') || f === 'level' ? int(body[f]) : str(body[f], 200);
  if ('prefix' in data && data.prefix) data.prefix = data.prefix.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return data;
}
app.post('/api/lookups/:kind', auth, (req, res) => {
  const cfg = lookupCfg(req);
  const data = lookupData(cfg, req.body || {});
  if (!data[cfg.required]) fail(400, `${cfg.required} is required`);
  const keys = Object.keys(data);
  const { id } = run(`INSERT INTO ${cfg.table}(${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => data[k]));
  audit(req, 'create', cfg.table, id, data);
  res.status(201).json({ id });
});
app.put('/api/lookups/:kind/:id', auth, (req, res) => {
  const cfg = lookupCfg(req);
  const data = lookupData(cfg, req.body || {});
  if (cfg.required in data && !data[cfg.required]) fail(400, `${cfg.required} is required`);
  updateRow(cfg.table, int(req.params.id), data);
  audit(req, 'update', cfg.table, int(req.params.id), data);
  res.json({ ok: true });
});
app.delete('/api/lookups/:kind/:id', auth, (req, res) => {
  const cfg = lookupCfg(req);
  run(`DELETE FROM ${cfg.table} WHERE id = ?`, int(req.params.id));
  audit(req, 'delete', cfg.table, int(req.params.id));
  res.json({ ok: true });
});
app.put('/api/sla/:priority', auth, need('settings.servicedesk'), (req, res, next) => {
  if (!sla.policy(req.params.priority)) return next(); // e.g. /api/sla/calendar
  const r = Number(req.body?.response_hours), s = Number(req.body?.resolve_hours);
  if (!(r > 0 && s > 0 && s >= r)) fail(400, 'Hours must be positive and resolve time must be ≥ response time');
  const biz = req.body?.business_hours === undefined ? sla.policy(req.params.priority)?.business_hours ?? 1 : (req.body.business_hours ? 1 : 0);
  run('UPDATE sla_policies SET response_hours = ?, resolve_hours = ?, business_hours = ? WHERE priority = ?', r, s, biz, req.params.priority);
  audit(req, 'update', 'sla_policies', null, `${req.params.priority}: respond ${r}h, resolve ${s}h, ${biz ? 'business hours' : '24×7'}`);
  res.json({ ok: true });
});
app.get('/api/sla/calendar', auth, (req, res) => {
  const cal = sla.calendar();
  res.json({ ...cal, description: sla.describeCalendar(cal), serverTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
});
app.put('/api/sla/calendar', auth, need('settings.servicedesk'), (req, res) => {
  let cal;
  try { cal = sla.saveCalendar(req.body || {}); } catch (e) { fail(400, e.message); }
  audit(req, 'update', 'settings', null, `Business hours: ${sla.describeCalendar(cal)}, ${cal.holidays.length} holidays`);
  res.json({ ok: true, description: sla.describeCalendar(cal) });
});

// ---------- Dashboard ----------
app.get('/api/dashboard', auth, (req, res) => {
  const u = req.user;
  const sections = { tickets: seesAllTickets(u), assets: can(u, 'assets.view'), projects: can(u, 'projects.view') };
  if (!sections.tickets && !sections.assets && !sections.projects) {
    return res.json({
      kind: 'employee',
      openTickets: get(`SELECT COUNT(*) n FROM tickets WHERE requester_id = ? AND status IN ${OPEN}`, u.id).n,
      resolvedTickets: get("SELECT COUNT(*) n FROM tickets WHERE requester_id = ? AND status IN ('resolved','closed')", u.id).n,
      myAssets: all('SELECT a.id, a.tag, a.name, a.warranty_end, t.name AS type FROM assets a LEFT JOIN asset_types t ON t.id = a.type_id WHERE a.assigned_to = ? ORDER BY a.tag', u.id),
      recent: all('SELECT t.*, a.name AS assignee_name FROM tickets t LEFT JOIN users a ON a.id = t.assignee_id WHERE requester_id = ? ORDER BY t.id DESC LIMIT 8', u.id).map(withNo),
    });
  }
  // IT dashboard: each block only appears for people allowed to see that area
  const n = (sql, ...p) => get(sql, ...p).n;
  const out = { kind: 'staff', sections, kpi: {} };
  if (sections.tickets) {
    Object.assign(out.kpi, {
      open: n(`SELECT COUNT(*) n FROM tickets WHERE status IN ${OPEN}`),
      unassigned: n(`SELECT COUNT(*) n FROM tickets WHERE status IN ${OPEN} AND assignee_id IS NULL`),
      overdue: n(`SELECT COUNT(*) n FROM tickets WHERE status IN ('open','in_progress') AND resolve_due < datetime('now')`),
      mine: n(`SELECT COUNT(*) n FROM tickets WHERE status IN ${OPEN} AND assignee_id = ?`, u.id),
      resolved7: n("SELECT COUNT(*) n FROM tickets WHERE resolved_at >= datetime('now','-7 days')"),
      csat30: csat.csatStats('-30 days').satisfied,
    });
    Object.assign(out, {
      byPriority: all(`SELECT priority AS label, COUNT(*) AS value FROM tickets WHERE status IN ${OPEN} GROUP BY priority`),
      byCategory: all(`SELECT IFNULL(c.name,'Uncategorised') AS label, COUNT(*) AS value FROM tickets t LEFT JOIN categories c ON c.id = t.category_id
                       WHERE t.created_at >= datetime('now','-30 days') GROUP BY label ORDER BY value DESC LIMIT 8`),
      atRisk: all(`SELECT t.*, a.name AS assignee_name FROM tickets t LEFT JOIN users a ON a.id = t.assignee_id
                   WHERE t.status IN ('open','in_progress') AND t.resolve_due < datetime('now','+4 hours') ORDER BY t.resolve_due LIMIT 8`).map(withNo),
      recent: all(`SELECT t.*, r.name AS requester_name, a.name AS assignee_name FROM tickets t JOIN users r ON r.id = t.requester_id
                   LEFT JOIN users a ON a.id = t.assignee_id ORDER BY t.updated_at DESC LIMIT 8`).map(withNo),
    });
  }
  if (sections.assets) {
    Object.assign(out.kpi, {
      assets: n("SELECT COUNT(*) n FROM assets WHERE status <> 'retired'"),
      assigned: n("SELECT COUNT(*) n FROM assets WHERE status = 'assigned'"),
      warranty30: n("SELECT COUNT(*) n FROM assets WHERE status <> 'retired' AND warranty_end BETWEEN date('now') AND date('now','+30 days')"),
    });
    Object.assign(out, {
      assetsByStatus: all('SELECT status AS label, COUNT(*) AS value FROM assets GROUP BY status ORDER BY value DESC'),
      warranty: all(`SELECT a.id, a.tag, a.name, a.warranty_end, u.name AS holder FROM assets a LEFT JOIN users u ON u.id = a.assigned_to
                     WHERE a.status <> 'retired' AND a.warranty_end BETWEEN date('now') AND date('now','+60 days') ORDER BY a.warranty_end LIMIT 8`),
    });
  }
  if (sections.projects) {
    Object.assign(out.kpi, {
      projects: n("SELECT COUNT(*) n FROM projects WHERE status = 'active'"),
      myTasks: n("SELECT COUNT(*) n FROM tasks WHERE assignee_id = ? AND status <> 'done'", u.id),
    });
  }
  res.json(out);
});

// ---------- Global search (each result type only if the person may see it) ----------
app.get('/api/search', auth, needAny('tickets.view_all', 'assets.view', 'people.view', 'projects.view'), (req, res) => {
  const u = req.user;
  const q = str(req.query.q, 100) || '';
  const like = `%${q}%`;
  const num = parseInt(q.replace(/\D/g, ''), 10);
  res.json({
    tickets: seesAllTickets(u) ? all('SELECT id, type, subject, status, priority FROM tickets WHERE subject LIKE ? OR description LIKE ? OR id = ? ORDER BY id DESC LIMIT 20', like, like, num ? num - 1000 : -1).map(withNo) : null,
    assets: can(u, 'assets.view') ? all('SELECT id, tag, name, status, serial FROM assets WHERE tag LIKE ? OR name LIKE ? OR serial LIKE ? OR model LIKE ? LIMIT 20', like, like, like, like) : null,
    users: can(u, 'people.view') ? all('SELECT id, name, email, emp_code FROM users WHERE name LIKE ? OR email LIKE ? OR emp_code LIKE ? LIMIT 20', like, like, like) : null,
    projects: can(u, 'projects.view') ? all('SELECT id, code, name, status FROM projects WHERE name LIKE ? OR code LIKE ? LIMIT 10', like, like) : null,
  });
});

// ---------- Tickets ----------
const TICKET_SELECT = `SELECT t.*, r.name AS requester_name, a.name AS assignee_name, c.name AS category_name, ast.tag AS asset_tag
  FROM tickets t JOIN users r ON r.id = t.requester_id LEFT JOIN users a ON a.id = t.assignee_id
  LEFT JOIN categories c ON c.id = t.category_id LEFT JOIN assets ast ON ast.id = t.asset_id`;

app.get('/api/tickets', auth, (req, res) => {
  const u = req.user, w = [], p = [];
  const qy = req.query;
  if (!seesAllTickets(u)) { w.push('t.requester_id = ?'); p.push(u.id); }
  if (qy.status === 'active') w.push(`t.status IN ${OPEN}`);
  else if (qy.status) { w.push('t.status = ?'); p.push(qy.status); }
  if (qy.priority) { w.push('t.priority = ?'); p.push(qy.priority); }
  if (qy.type) { w.push('t.type = ?'); p.push(qy.type); }
  if (qy.category) { w.push('t.category_id = ?'); p.push(int(qy.category)); }
  if (qy.assignee === 'me') { w.push('t.assignee_id = ?'); p.push(u.id); }
  else if (qy.assignee === 'none') w.push('t.assignee_id IS NULL');
  else if (qy.assignee) { w.push('t.assignee_id = ?'); p.push(int(qy.assignee)); }
  if (qy.requester && seesAllTickets(u)) { w.push('t.requester_id = ?'); p.push(int(qy.requester)); }
  if (qy.overdue) w.push(`t.status IN ('open','in_progress') AND t.resolve_due < datetime('now')`);
  if (qy.q) {
    const s = String(qy.q).slice(0, 100), num = parseInt(s.replace(/\D/g, ''), 10);
    w.push('(t.subject LIKE ? OR t.description LIKE ? OR t.id = ?)');
    p.push(`%${s}%`, `%${s}%`, num ? num - 1000 : -1);
  }
  const rows = all(`${TICKET_SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY t.id DESC LIMIT 500`, ...p);
  res.json(rows.map(withNo));
});

function loadTicket(req) {
  const t = get(`${TICKET_SELECT} WHERE t.id = ?`, int(req.params.id)) || fail(404, 'Ticket not found');
  if (!seesAllTickets(req.user) && t.requester_id !== req.user.id) fail(404, 'Ticket not found');
  return t;
}

app.post('/api/tickets', auth, (req, res) => {
  const b = req.body || {}, u = req.user;
  const subject = str(b.subject, 200) || fail(400, 'Subject is required');
  const priority = ['low', 'medium', 'high', 'critical'].includes(b.priority) ? b.priority : 'medium';
  const worker = worksTickets(u);
  const type = TYPE_PREFIX[b.type] && (worker || ['incident', 'request'].includes(b.type)) ? b.type : 'incident';
  const requester = worker && int(b.requester_id) ? int(b.requester_id) : u.id;
  let assetId = int(b.asset_id);
  if (assetId && !can(u, 'assets.view') && !get('SELECT 1 AS x FROM assets WHERE id = ? AND assigned_to = ?', assetId, u.id)) assetId = null;
  let assignee = worker ? int(b.assignee_id) : null;
  if (assignee && !P.has(get('SELECT * FROM users WHERE id = ? AND active = 1', assignee), 'tickets.manage')) fail(400, 'That person cannot be assigned tickets');
  const id = createTicketRecord({
    type, subject, description: str(b.description, 10000), category_id: int(b.category_id), priority,
    requester_id: requester, assignee_id: assignee, asset_id: assetId,
    source: u.session_method === 'portal' ? 'employee_portal' : 'portal',
  });
  audit(req, 'create', 'ticket', id, `Ticket created (${priority})`);
  safe(() => notify.ticketCreated(id, u));
  res.status(201).json({ id });
});

app.get('/api/tickets/:id', auth, (req, res) => {
  const t = loadTicket(req);
  const staff = seesAllTickets(req.user);
  const roleMap = P.rolePermMap();
  const comments = all(
    `SELECT c.*, u.name AS author, u.role_id AS author_role_id, u.is_master AS author_master FROM ticket_comments c JOIN users u ON u.id = c.user_id
     WHERE c.ticket_id = ? ${staff ? '' : 'AND c.internal = 0'} ORDER BY c.created_at`, t.id)
    .map(({ author_role_id, author_master, ...c }) => ({ ...c, author_it: !!author_master || (roleMap[author_role_id] || []).includes('tickets.manage') }));
  const history = staff
    ? all(`SELECT l.*, u.name AS actor FROM audit_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.entity = 'ticket' AND l.entity_id = ? ORDER BY l.id`, t.id)
    : [];
  const requester = get(
    `SELECT u.id, u.name, u.email, u.phone, u.emp_code, u.location, u.portal_verified, u.registered_via, d.name AS department, g.title AS designation
     FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations g ON g.id = u.designation_id WHERE u.id = ?`, t.requester_id);
  if (requester?.email?.endsWith(NO_EMAIL)) requester.email = '';
  const asset = t.asset_id ? get('SELECT id, tag, name, status, serial FROM assets WHERE id = ?', t.asset_id) : null;
  res.json({ ticket: withNo(t), comments, history, requester, asset, attachments: files.listAttachments('ticket', t.id, staff), feedback: csat.feedbackFor(t.id) || null });
});

app.patch('/api/tickets/:id', auth, (req, res) => {
  const t = loadTicket(req);
  const b = req.body || {}, u = req.user;
  const now = sqlTime();
  const data = {};
  if (!worksTickets(u)) {
    // Requesters may close a resolved ticket or reopen it.
    if (t.requester_id !== u.id) fail(403, DENIED.error);
    if (!(t.status === 'resolved' && ['closed', 'open'].includes(b.status))) fail(403, 'You can only close or reopen a resolved ticket');
    data.status = b.status;
  } else {
    if (b.status !== undefined) data.status = b.status;
    if (b.priority !== undefined) data.priority = b.priority;
    if (b.type !== undefined) data.type = b.type;
    if (b.assignee_id !== undefined) {
      data.assignee_id = int(b.assignee_id);
      if (data.assignee_id && data.assignee_id !== t.assignee_id && !P.has(get('SELECT * FROM users WHERE id = ? AND active = 1', data.assignee_id), 'tickets.manage'))
        fail(400, 'That person cannot be assigned tickets');
    }
    if (b.category_id !== undefined) data.category_id = int(b.category_id);
    if (b.asset_id !== undefined) data.asset_id = int(b.asset_id);
    if (b.resolution !== undefined) data.resolution = str(b.resolution, 5000);
  }
  if (data.status && data.status !== t.status) {
    if (data.status === 'resolved') {
      if (!(data.resolution ?? t.resolution)) fail(400, 'Add resolution notes before resolving');
      data.resolved_at = now;
    }
    if (data.status === 'closed') { data.closed_at = now; if (!t.resolved_at) data.resolved_at = now; }
    if (['open', 'in_progress', 'on_hold'].includes(data.status)) {
      data.resolved_at = null; data.closed_at = null;
      if (['resolved', 'closed'].includes(t.status)) data.sla_notified_at = null;
    }
    if (worksTickets(u) && !t.first_response_at) data.first_response_at = now;
  }
  if (data.priority && data.priority !== t.priority) {
    if (!sla.policy(data.priority)) fail(400, 'Invalid priority');
    Object.assign(data, sla.dueDates(t.created_at, data.priority, t.sla_paused_minutes || 0));
    data.sla_notified_at = null;
  }
  // "On hold" stops the SLA clock; leaving it pushes the due dates back by the paused time
  if (data.status && data.status !== t.status) sla.applyPause(t, data.status, data, now);
  // Record a readable change list for the activity timeline
  const changes = [];
  const label = { status: 'Status', priority: 'Priority', assignee_id: 'Assignee', category_id: 'Category', type: 'Type', asset_id: 'Asset' };
  for (const k of Object.keys(label)) {
    if (k in data && data[k] !== t[k]) {
      let from = t[k], to = data[k];
      if (k === 'assignee_id') { from = t.assignee_name || 'Unassigned'; to = to ? get('SELECT name FROM users WHERE id = ?', to)?.name : 'Unassigned'; }
      if (k === 'category_id') { from = t.category_name || '—'; to = to ? get('SELECT name FROM categories WHERE id = ?', to)?.name : '—'; }
      if (k === 'asset_id') { from = t.asset_tag || '—'; to = to ? get('SELECT tag FROM assets WHERE id = ?', to)?.tag : '—'; }
      changes.push(`${label[k]}: ${String(from).replace(/_/g, ' ')} → ${String(to).replace(/_/g, ' ')}`);
    }
  }
  data.updated_at = now;
  updateRow('tickets', t.id, data);
  if (changes.length) audit(req, 'update', 'ticket', t.id, changes.join('; '));
  safe(() => notify.ticketUpdated(t, u));
  res.json({ ok: true });
});

app.post('/api/tickets/:id/comments', auth, (req, res) => {
  const t = loadTicket(req);
  const body = str(req.body?.body, 10000) || fail(400, 'Comment cannot be empty');
  const internal = worksTickets(req.user) && !!req.body?.internal;
  const commentId = addTicketComment(t, req.user, body, internal);
  // When files come with the reply, the client uploads them next and then asks us to notify
  if (!req.body?.has_files) safe(() => notify.ticketComment(t.id, body, internal, req.user));
  res.status(201).json({ ok: true, id: commentId });
});

// ---------- Attachments ----------
// Who may see / add files: tickets follow ticket visibility (internal files are IT-only);
// asset documents need "view assets" to read and "manage assets" to add or remove.
function attachmentTarget(req, entity, entityId, write = false) {
  if (entity === 'ticket') {
    const t = get('SELECT * FROM tickets WHERE id = ?', entityId) || fail(404, 'Ticket not found');
    if (!seesAllTickets(req.user) && t.requester_id !== req.user.id) fail(404, 'Ticket not found');
    return t;
  }
  if (entity === 'asset') {
    if (!can(req.user, write ? 'assets.manage' : 'assets.view')) fail(403, DENIED.error);
    return get('SELECT id FROM assets WHERE id = ?', entityId) || fail(404, 'Asset not found');
  }
  fail(400, 'Unknown attachment target');
}

app.post('/api/attachments', auth, express.raw({ type: () => true, limit: files.MAX_BYTES + 1024 }), (req, res) => {
  const entity = String(req.query.entity || '');
  const entityId = int(req.query.entity_id);
  attachmentTarget(req, entity, entityId, true);
  let internal = worksTickets(req.user) && req.query.internal === '1';
  let commentId = int(req.query.comment_id);
  if (commentId) {
    const c = get('SELECT * FROM ticket_comments WHERE id = ? AND ticket_id = ?', commentId, entityId);
    if (entity !== 'ticket' || !c || c.user_id !== req.user.id) fail(400, 'Invalid comment');
    internal = !!c.internal;
  }
  let name = 'file';
  try { name = decodeURIComponent(req.get('X-Filename') || 'file'); } catch { /* keep default */ }
  if (!Buffer.isBuffer(req.body)) fail(400, 'No file received');
  try {
    const a = files.saveAttachment({ entity, entityId, commentId, name, buf: req.body, internal, userId: req.user.id });
    audit(req, 'attach', entity, entityId, `${internal ? 'Internal file' : 'File'} added: ${a.filename}`);
    if (entity === 'ticket') run("UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", entityId);
    res.status(201).json(a);
  } catch (e) {
    if (e instanceof files.FileError) fail(400, e.message);
    throw e;
  }
});

function loadAttachment(req) {
  const a = files.getAttachment(int(req.params.id), true) || fail(404, 'File not found');
  attachmentTarget(req, a.entity, a.entity_id);
  if (a.internal && !seesAllTickets(req.user)) fail(404, 'File not found');
  return a;
}
app.get('/api/attachments/:id/download', auth, (req, res) => {
  files.sendAttachment(res, loadAttachment(req), req.query.inline === '1');
});
app.delete('/api/attachments/:id', auth, (req, res) => {
  const a = loadAttachment(req);
  const mayRemoveAny = a.entity === 'asset' ? can(req.user, 'assets.manage') : worksTickets(req.user);
  if (!mayRemoveAny && a.uploaded_by !== req.user.id) fail(403, 'You can only remove files you added');
  if (a.entity === 'asset' && !can(req.user, 'assets.manage')) fail(403, DENIED.error);
  files.deleteAttachment(a);
  audit(req, 'detach', a.entity, a.entity_id, `File removed: ${a.filename}`);
  res.json({ ok: true });
});
// Called by the client after a reply's files are uploaded, so the email notification goes out once
app.post('/api/tickets/:id/comments/:cid/notify', auth, (req, res) => {
  const t = loadTicket(req);
  const c = get('SELECT * FROM ticket_comments WHERE id = ? AND ticket_id = ? AND user_id = ?', int(req.params.cid), t.id, req.user.id) || fail(404, 'Comment not found');
  const n = get('SELECT COUNT(*) AS n FROM attachments WHERE comment_id = ?', c.id).n;
  safe(() => notify.ticketComment(t.id, c.body + (n ? `\n\n(${n} file${n === 1 ? '' : 's'} attached. Open the ticket to view.)` : ''), !!c.internal, req.user));
  res.json({ ok: true });
});

// ---------- Assets & assignments ----------
const ASSET_SELECT = `SELECT a.*, t.name AS type_name, u.name AS holder_name, u.emp_code AS holder_code, d.name AS holder_department
  FROM assets a LEFT JOIN asset_types t ON t.id = a.type_id LEFT JOIN users u ON u.id = a.assigned_to LEFT JOIN departments d ON d.id = u.department_id`;
const ASSET_FIELDS = ['name', 'type_id', 'brand', 'model', 'serial', 'status', 'purchase_date', 'cost', 'vendor', 'warranty_end', 'location', 'notes', 'tag'];

function assetData(b) {
  const d = {};
  for (const k of ASSET_FIELDS) if (k in b) d[k] = ['type_id'].includes(k) ? int(b[k]) : k === 'cost' ? (b[k] === '' || b[k] == null ? null : Number(b[k])) : str(b[k], 2000);
  return d;
}

app.get('/api/assets', auth, (req, res) => {
  const u = req.user, w = [], p = [], qy = req.query;
  if (!can(u, 'assets.view')) { w.push('a.assigned_to = ?'); p.push(u.id); }
  if (qy.status) { w.push('a.status = ?'); p.push(qy.status); }
  if (qy.type) { w.push('a.type_id = ?'); p.push(int(qy.type)); }
  if (qy.holder) { w.push('a.assigned_to = ?'); p.push(int(qy.holder)); }
  if (qy.warranty === '30') w.push("a.warranty_end BETWEEN date('now') AND date('now','+30 days')");
  if (qy.warranty === 'expired') w.push("a.warranty_end < date('now') AND a.status <> 'retired'");
  if (qy.q) {
    const s = `%${String(qy.q).slice(0, 100)}%`;
    w.push('(a.tag LIKE ? OR a.name LIKE ? OR a.serial LIKE ? OR a.model LIKE ? OR u.name LIKE ?)');
    p.push(s, s, s, s, s);
  }
  res.json(all(`${ASSET_SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY a.tag LIMIT 1000`, ...p));
});

app.post('/api/assets', auth, need('assets.manage'), (req, res) => {
  const d = assetData(req.body || {});
  if (!d.name) fail(400, 'Asset name is required');
  if (!d.type_id) fail(400, 'Asset type is required');
  if (d.status === 'assigned') fail(400, 'Create the asset as In stock, then use Assign');
  if (!d.tag) {
    const prefix = get('SELECT prefix FROM asset_types WHERE id = ?', d.type_id)?.prefix || 'AST';
    const last = get("SELECT tag FROM assets WHERE tag LIKE ? ORDER BY tag DESC LIMIT 1", `${prefix}-%`);
    const next = (last ? parseInt(last.tag.split('-').pop(), 10) || 0 : 0) + 1;
    d.tag = `${prefix}-${String(next).padStart(4, '0')}`;
  }
  const keys = Object.keys(d);
  const { id } = run(`INSERT INTO assets(${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => d[k]));
  audit(req, 'create', 'asset', id, `Asset ${d.tag} created`);
  res.status(201).json({ id });
});

app.get('/api/assets/:id', auth, (req, res) => {
  const a = get(`${ASSET_SELECT} WHERE a.id = ?`, int(req.params.id)) || fail(404, 'Asset not found');
  const seesAssets = can(req.user, 'assets.view');
  if (!seesAssets && a.assigned_to !== req.user.id) fail(404, 'Asset not found');
  const assignments = all(
    `SELECT s.*, u.name AS user_name, u.emp_code, d.name AS department, b.name AS assigned_by_name, r.name AS returned_to_name
     FROM asset_assignments s JOIN users u ON u.id = s.user_id LEFT JOIN departments d ON d.id = u.department_id
     LEFT JOIN users b ON b.id = s.assigned_by LEFT JOIN users r ON r.id = s.returned_to WHERE s.asset_id = ? ORDER BY s.assigned_at DESC, s.id DESC`, a.id);
  const tickets = all('SELECT id, type, subject, status, priority, created_at FROM tickets WHERE asset_id = ? ORDER BY id DESC', a.id).map(withNo);
  const history = seesAssets
    ? all("SELECT l.*, u.name AS actor FROM audit_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.entity = 'asset' AND l.entity_id = ? ORDER BY l.id DESC LIMIT 50", a.id)
    : [];
  res.json({ asset: a, assignments, tickets, history, attachments: seesAssets ? files.listAttachments('asset', a.id, true) : [] });
});

app.put('/api/assets/:id', auth, need('assets.manage'), (req, res) => {
  const a = get('SELECT * FROM assets WHERE id = ?', int(req.params.id)) || fail(404, 'Asset not found');
  const d = assetData(req.body || {});
  if ('name' in d && !d.name) fail(400, 'Asset name is required');
  if ('tag' in d && !d.tag) delete d.tag;
  if (d.status && d.status !== a.status && (d.status === 'assigned' || a.status === 'assigned'))
    fail(400, 'Use Assign / Return to change assignment status');
  if ('warranty_end' in d && d.warranty_end !== a.warranty_end) d.warranty_notified_at = null;
  d.updated_at = sqlTime();
  updateRow('assets', a.id, d);
  audit(req, 'update', 'asset', a.id, 'Asset details updated');
  res.json({ ok: true });
});

app.post('/api/assets/:id/assign', auth, need('assets.assign'), (req, res) => {
  const a = get('SELECT * FROM assets WHERE id = ?', int(req.params.id)) || fail(404, 'Asset not found');
  if (a.status !== 'in_stock') fail(400, 'Only assets that are In stock can be assigned');
  const user = get('SELECT id, name FROM users WHERE id = ? AND active = 1', int(req.body?.user_id)) || fail(400, 'Choose an active employee');
  tx(() => {
    run(`INSERT INTO asset_assignments(asset_id, user_id, assigned_by, expected_return, condition_out, notes) VALUES (?, ?, ?, ?, ?, ?)`,
      a.id, user.id, req.user.id, str(req.body.expected_return, 20), str(req.body.condition_out, 100) || 'Good', str(req.body.notes, 2000));
    run("UPDATE assets SET status = 'assigned', assigned_to = ?, updated_at = datetime('now') WHERE id = ?", user.id, a.id);
    audit(req, 'assign', 'asset', a.id, `Assigned to ${user.name}`);
  });
  safe(() => notify.assetAssigned(a.id, req.user));
  res.json({ ok: true });
});

app.post('/api/assets/:id/return', auth, need('assets.assign'), (req, res) => {
  const a = get('SELECT a.*, u.name AS holder FROM assets a LEFT JOIN users u ON u.id = a.assigned_to WHERE a.id = ?', int(req.params.id)) || fail(404, 'Asset not found');
  if (a.status !== 'assigned') fail(400, 'Asset is not currently assigned');
  const after = ['in_stock', 'repair', 'retired', 'lost'].includes(req.body?.status_after) ? req.body.status_after : 'in_stock';
  tx(() => {
    run(`UPDATE asset_assignments SET returned_at = datetime('now'), returned_to = ?, condition_in = ?, notes = COALESCE(?, notes)
         WHERE asset_id = ? AND returned_at IS NULL`, req.user.id, str(req.body?.condition_in, 100) || 'Good', str(req.body?.notes, 2000), a.id);
    run("UPDATE assets SET status = ?, assigned_to = NULL, updated_at = datetime('now') WHERE id = ?", after, a.id);
    audit(req, 'return', 'asset', a.id, `Returned by ${a.holder || 'user'} → ${after.replace('_', ' ')}`);
  });
  safe(() => notify.assetReturned(a.id, a.assigned_to, req.user));
  res.json({ ok: true });
});

// Transfer equipment straight from one employee to another (handover, leaver, site move).
// Closes each current assignment and opens a new one in a single step, so both people keep the history.
// Two ways to call it:
//  - from_user_id (+ optional asset_ids): everything / some of what one person holds
//  - asset_ids only: the exact assets picked in the inventory, whoever holds each one
app.post('/api/assets/transfer', auth, need('assets.assign'), (req, res) => {
  const b = req.body || {};
  const to = get('SELECT id, name FROM users WHERE id = ? AND active = 1', int(b.to_user_id)) || fail(400, 'Choose an active employee to receive the equipment');
  const ids = Array.isArray(b.asset_ids) ? [...new Set(b.asset_ids.map(int).filter(Boolean))] : null;
  const HELD = `SELECT a.id, a.tag, a.name, a.status, a.assigned_to, u.name AS holder FROM assets a LEFT JOIN users u ON u.id = a.assigned_to`;
  let list;
  if (b.from_user_id != null && b.from_user_id !== '') {
    const from = get('SELECT id, name FROM users WHERE id = ?', int(b.from_user_id)) || fail(400, 'Choose who the equipment is coming from');
    if (from.id === to.id) fail(400, 'Choose a different employee to transfer to');
    const held = all(`${HELD} WHERE a.assigned_to = ? AND a.status = 'assigned' ORDER BY a.tag`, from.id);
    list = held;
    if (ids) {
      const notHeld = ids.filter((id) => !held.some((a) => a.id === id));
      if (notHeld.length) fail(400, `${notHeld.length === 1 ? 'One of the selected assets is' : 'Some selected assets are'} no longer with ${from.name}. Refresh and try again.`);
      list = held.filter((a) => ids.includes(a.id));
    }
    if (!list.length) fail(400, `${from.name} has no equipment to transfer`);
  } else {
    if (!ids?.length) fail(400, 'Pick at least one asset to transfer');
    list = all(`${HELD} WHERE a.id IN (${ids.map(() => '?').join(',')}) ORDER BY a.tag`, ...ids);
    if (list.length !== ids.length) fail(404, 'One of the selected assets no longer exists. Refresh and try again.');
    const free = list.filter((a) => a.status !== 'assigned' || !a.assigned_to);
    if (free.length) fail(400, `${free.map((a) => a.tag).join(', ')} ${free.length === 1 ? 'is' : 'are'} not with anyone. Use "Assign to employee" for items in stock.`);
    const same = list.filter((a) => a.assigned_to === to.id);
    if (same.length) fail(400, `${same.map((a) => a.tag).join(', ')} ${same.length === 1 ? 'is' : 'are'} already with ${to.name}`);
  }
  const condition = str(b.condition, 100) || 'Good';
  const notes = str(b.notes, 2000);
  tx(() => {
    for (const a of list) {
      run(`UPDATE asset_assignments SET returned_at = datetime('now'), returned_to = ?, condition_in = ?,
           notes = TRIM(COALESCE(notes || char(10), '') || ?) WHERE asset_id = ? AND returned_at IS NULL`,
        req.user.id, condition, `Transferred to ${to.name}`, a.id);
      run(`INSERT INTO asset_assignments(asset_id, user_id, assigned_by, condition_out, notes) VALUES (?, ?, ?, ?, ?)`,
        a.id, to.id, req.user.id, condition, [`Transferred from ${a.holder}`, notes].filter(Boolean).join('\n'));
      run("UPDATE assets SET assigned_to = ?, updated_at = datetime('now') WHERE id = ?", to.id, a.id);
      audit(req, 'transfer', 'asset', a.id, `Transferred from ${a.holder} to ${to.name}`);
    }
  });
  // One email per previous holder (and the receiver), listing what moved
  const byHolder = new Map();
  for (const a of list) byHolder.set(a.assigned_to, [...(byHolder.get(a.assigned_to) || []), a.id]);
  for (const [fromId, aIds] of byHolder) safe(() => notify.assetsTransferred(aIds, fromId, to.id, req.user));
  res.json({ ok: true, transferred: list.length, tags: list.map((a) => a.tag) });
});

app.get('/api/assignments', auth, need('assets.view'), (req, res) => {
  res.json(all(
    `SELECT s.*, a.tag, a.name AS asset_name, u.name AS user_name, d.name AS department, b.name AS assigned_by_name
     FROM asset_assignments s JOIN assets a ON a.id = s.asset_id JOIN users u ON u.id = s.user_id
     LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN users b ON b.id = s.assigned_by
     ORDER BY s.assigned_at DESC, s.id DESC LIMIT 300`));
});

// ---------- Projects & tasks ----------
app.get('/api/projects', auth, need('projects.view'), (req, res) => {
  res.json(all(
    `SELECT p.*, u.name AS manager_name,
       (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_total,
       (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'done') AS task_done,
       (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS member_count
     FROM projects p LEFT JOIN users u ON u.id = p.manager_id ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, p.id DESC`));
});

const PROJECT_FIELDS = ['code', 'name', 'description', 'manager_id', 'status', 'priority', 'start_date', 'end_date', 'budget'];
function projectData(b) {
  const d = {};
  for (const k of PROJECT_FIELDS) if (k in b) d[k] = k === 'manager_id' ? int(b[k]) : k === 'budget' ? (b[k] === '' || b[k] == null ? null : Number(b[k])) : str(b[k], 5000);
  return d;
}

app.post('/api/projects', auth, need('projects.manage'), (req, res) => {
  const d = projectData(req.body || {});
  if (!d.name) fail(400, 'Project name is required');
  if (!d.code) d.code = `PRJ-${String((get('SELECT IFNULL(MAX(id),0) + 1 AS n FROM projects').n)).padStart(3, '0')}`;
  const keys = Object.keys(d);
  const { id } = run(`INSERT INTO projects(${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => d[k]));
  if (d.manager_id) run('INSERT OR IGNORE INTO project_members VALUES (?, ?)', id, d.manager_id);
  audit(req, 'create', 'project', id, d.name);
  res.status(201).json({ id });
});

app.get('/api/projects/:id', auth, need('projects.view'), (req, res) => {
  const p = get('SELECT p.*, u.name AS manager_name FROM projects p LEFT JOIN users u ON u.id = p.manager_id WHERE p.id = ?', int(req.params.id)) || fail(404, 'Project not found');
  res.json({
    project: p,
    members: all(`SELECT u.id, u.name, g.title AS designation FROM project_members m JOIN users u ON u.id = m.user_id
                  LEFT JOIN designations g ON g.id = u.designation_id WHERE m.project_id = ? ORDER BY u.name`, p.id),
    tasks: all(`SELECT t.*, u.name AS assignee_name FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id WHERE t.project_id = ?
                ORDER BY CASE t.priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END, t.due_date`, p.id),
  });
});

app.put('/api/projects/:id', auth, need('projects.manage'), (req, res) => {
  const id = int(req.params.id);
  get('SELECT id FROM projects WHERE id = ?', id) || fail(404, 'Project not found');
  const d = projectData(req.body || {});
  if ('name' in d && !d.name) fail(400, 'Project name is required');
  updateRow('projects', id, d);
  audit(req, 'update', 'project', id, 'Project updated');
  res.json({ ok: true });
});

app.post('/api/projects/:id/members', auth, need('projects.manage'), (req, res) => {
  run('INSERT OR IGNORE INTO project_members VALUES (?, ?)', int(req.params.id), int(req.body?.user_id) || fail(400, 'Choose a person'));
  res.json({ ok: true });
});
app.delete('/api/projects/:id/members/:uid', auth, need('projects.manage'), (req, res) => {
  run('DELETE FROM project_members WHERE project_id = ? AND user_id = ?', int(req.params.id), int(req.params.uid));
  res.json({ ok: true });
});

const TASK_FIELDS = ['title', 'description', 'assignee_id', 'status', 'priority', 'due_date'];
function taskData(b) {
  const d = {};
  for (const k of TASK_FIELDS) if (k in b) d[k] = k === 'assignee_id' ? int(b[k]) : str(b[k], 5000);
  return d;
}
app.post('/api/projects/:id/tasks', auth, need('projects.tasks'), (req, res) => {
  const pid = int(req.params.id);
  get('SELECT id FROM projects WHERE id = ?', pid) || fail(404, 'Project not found');
  const d = taskData(req.body || {});
  if (!d.title) fail(400, 'Task title is required');
  d.project_id = pid;
  const keys = Object.keys(d);
  const { id } = run(`INSERT INTO tasks(${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => d[k]));
  if (d.assignee_id) safe(() => notify.taskAssigned(id, req.user));
  res.status(201).json({ id });
});
app.patch('/api/tasks/:id', auth, need('projects.tasks'), (req, res) => {
  const id = int(req.params.id);
  const before = get('SELECT id, assignee_id FROM tasks WHERE id = ?', id) || fail(404, 'Task not found');
  const d = taskData(req.body || {});
  if ('title' in d && !d.title) fail(400, 'Task title is required');
  d.updated_at = sqlTime();
  updateRow('tasks', id, d);
  if (d.assignee_id && d.assignee_id !== before.assignee_id) safe(() => notify.taskAssigned(id, req.user));
  res.json({ ok: true });
});
app.delete('/api/tasks/:id', auth, need('projects.manage'), (req, res) => {
  run('DELETE FROM tasks WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});
app.get('/api/my/tasks', auth, (req, res) => {
  res.json(all(`SELECT t.*, p.name AS project_name, p.code FROM tasks t JOIN projects p ON p.id = t.project_id
                WHERE t.assignee_id = ? AND t.status <> 'done' ORDER BY t.due_date`, req.user.id));
});

// ---------- People & access ----------
const USER_SELECT = `SELECT u.id, u.emp_code, u.name, u.email, u.phone, u.active, u.location, u.joined_on, u.department_id, u.designation_id, u.manager_id,
  u.role_id, u.is_master, u.must_change_password, u.totp_enabled, u.portal_verified, u.registered_via, r.name AS role_name,
  u.contract_id, (SELECT c.code || ' · ' || c.name FROM contracts c WHERE c.id = u.contract_id) AS contract_label,
  d.name AS department, g.title AS designation, m.name AS manager_name, (u.entra_oid IS NOT NULL) AS sso_linked,
  (SELECT COUNT(*) FROM assets a WHERE a.assigned_to = u.id) AS asset_count,
  (SELECT MAX(l.created_at) FROM audit_log l WHERE l.user_id = u.id AND l.action = 'login') AS last_login
  FROM users u LEFT JOIN roles r ON r.id = u.role_id LEFT JOIN departments d ON d.id = u.department_id
  LEFT JOIN designations g ON g.id = u.designation_id LEFT JOIN users m ON m.id = u.manager_id`;
const USER_FIELDS = ['emp_code', 'name', 'email', 'phone', 'department_id', 'designation_id', 'manager_id', 'contract_id', 'location', 'role_id', 'active', 'joined_on'];
const PW_RULE = 'Password must be at least 8 characters and include a letter and a number';

function userData(b) {
  const d = {};
  for (const k of USER_FIELDS) {
    if (!(k in b)) continue;
    if (k.endsWith('_id')) d[k] = int(b[k]);
    else if (k === 'active') d[k] = b[k] === true || b[k] === 1 || b[k] === '1' || b[k] === 'on' ? 1 : 0;
    else d[k] = str(b[k], 200);
  }
  if ('email' in d) d.email = d.email?.toLowerCase();
  if ('email' in d && d.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) fail(400, 'Enter a valid email');
  return d;
}
/** Check the actor may hand out this role (they must hold every permission in it). Returns the role. */
function grantableRole(actor, roleId) {
  const r = P.roleById(roleId) || fail(400, 'Choose a valid role');
  if (!P.canGrant(actor, P.rolePerms(r))) fail(403, `You can't give the "${r.name}" role because it includes permissions you don't have`);
  return r;
}

app.get('/api/users', auth, need('people.view'), (req, res) => {
  const w = [], p = [], qy = req.query;
  if (qy.department) { w.push('u.department_id = ?'); p.push(int(qy.department)); }
  if (qy.role) { w.push('u.role_id = ?'); p.push(int(qy.role)); }
  if (qy.active === 'unverified') w.push('u.active = 1 AND u.portal_verified = 0');
  else if (qy.active === 'inactive') w.push('u.active = 0');
  else if (qy.active !== 'all') w.push('u.active = 1');
  if (qy.q) { const s = `%${String(qy.q).slice(0, 100)}%`; w.push('(u.name LIKE ? OR u.email LIKE ? OR u.emp_code LIKE ?)'); p.push(s, s, s); }
  const roleMap = P.rolePermMap();
  res.json(all(`${USER_SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY u.is_master DESC, u.name`, ...p)
    .map((u) => ({ ...u, mfa_required: mfa.requiresMfa({ ...u, _perms: roleMap[u.role_id] || [] }) })));
});

app.get('/api/users/:id', auth, need('people.view'), (req, res) => {
  const u = get(`${USER_SELECT} WHERE u.id = ?`, int(req.params.id)) || fail(404, 'User not found');
  const target = get('SELECT * FROM users WHERE id = ?', u.id);
  const block = can(req.user, 'people.manage') ? P.editBlockReason(req.user, target) : 'You do not have permission to manage user accounts';
  res.json({
    user: u,
    access: { permissions: P.permsOf(target), canEdit: !block, reason: block, mfaRequired: mfa.requiresMfa(target) },
    assets: can(req.user, 'assets.view') || u.id === req.user.id
      ? all('SELECT a.id, a.tag, a.name, a.status, t.name AS type_name FROM assets a LEFT JOIN asset_types t ON t.id = a.type_id WHERE a.assigned_to = ? ORDER BY a.tag', u.id) : [],
    assignments: can(req.user, 'assets.view')
      ? all('SELECT s.*, a.tag, a.name AS asset_name FROM asset_assignments s JOIN assets a ON a.id = s.asset_id WHERE s.user_id = ? ORDER BY s.assigned_at DESC, s.id DESC', u.id) : [],
    tickets: seesAllTickets(req.user)
      ? all('SELECT id, type, subject, status, priority, created_at FROM tickets WHERE requester_id = ? ORDER BY id DESC LIMIT 30', u.id).map(withNo) : [],
  });
});

app.post('/api/users', auth, need('people.manage'), (req, res) => {
  const b = req.body || {};
  const d = userData(b);
  if (!d.name) fail(400, 'Name is required');
  // Site staff often have no email: an employee number is enough (they use the employee portal)
  const noEmail = !d.email;
  if (noEmail && !d.emp_code) fail(400, 'Enter an email, or an employee number for staff without email');
  if (noEmail) d.email = placeholderEmail(d.emp_code);
  const role = grantableRole(req.user, d.role_id || P.employeeRoleId());
  if (noEmail && P.rolePerms(role).length) fail(400, 'IT team accounts need an email address to sign in');
  d.role_id = role.id;
  if (b.password) {
    if (!validPassword(b.password)) fail(400, PW_RULE);
    d.password_hash = hashPassword(b.password);
    d.must_change_password = b.must_change === false ? 0 : 1; // temporary password by default
  } else if (ssoEnabled || noEmail) {
    d.password_hash = hashPassword(crypto.randomBytes(32).toString('hex')); // Microsoft sign-in or employee portal only
  } else fail(400, 'Set a temporary password (or turn on Microsoft 365 sign-in)');
  d.active = 1;
  const keys = Object.keys(d);
  const { id } = run(`INSERT INTO users(${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => d[k]));
  audit(req, 'create', 'user', id, `${d.name} created with role "${role.name}"`);
  if (b.send_welcome) safe(() => notify.userWelcome(id, req.user, { sso: ssoEnabled, hasPassword: !!b.password }));
  res.status(201).json({ id });
});

app.put('/api/users/:id', auth, need('people.manage'), (req, res) => {
  const id = int(req.params.id);
  const target = get('SELECT * FROM users WHERE id = ?', id) || fail(404, 'User not found');
  const block = P.editBlockReason(req.user, target);
  if (block) fail(403, block);
  const b = req.body || {};
  const d = userData(b);
  if ('name' in d && !d.name) fail(400, 'Name is required');
  if ('email' in d && !d.email) delete d.email; // blank = keep the current email (or "no email")
  if (b.verify === true && !target.portal_verified) d.portal_verified = 1; // confirm a self-registered employee
  const self = id === req.user.id;
  // An Administrator editing the master: profile, password and 2FA reset yes; their access level stays with the owner.
  if (target.is_master && !self) delete d.role_id;
  if ('role_id' in d && d.role_id !== target.role_id) {
    if (self && !req.user.is_master) fail(400, 'You cannot change your own role. Ask someone with higher access.');
    d.role_id = grantableRole(req.user, d.role_id).id;
  } else delete d.role_id;
  if (d.active === 0 && (self || target.is_master)) fail(400, target.is_master ? 'The master account cannot be deactivated' : 'You cannot deactivate your own account');
  if (b.password) {
    if (!validPassword(b.password)) fail(400, PW_RULE);
    d.password_hash = hashPassword(b.password);
    d.must_change_password = self || b.must_change === false ? 0 : 1;
  }
  if (b.unlink_sso === true) d.entra_oid = null;
  // Lost phone: clear their 2FA so they set it up again at next sign-in (your own goes through My profile instead)
  const resetMfa = b.reset_mfa === true && !self && !!target.totp_enabled;
  updateRow('users', id, d);
  if (resetMfa) mfa.resetMfa(id);
  if (d.active === 0 || (d.password_hash && !self) || 'entra_oid' in d || resetMfa) run('DELETE FROM sessions WHERE user_id = ?', id);
  const changes = Object.keys(d).filter((k) => !['password_hash', 'entra_oid', 'must_change_password', 'role_id', 'portal_verified'].includes(k));
  if (d.portal_verified) changes.push('verified as a genuine employee');
  if ('role_id' in d) changes.push(`role → "${P.roleById(d.role_id).name}"`);
  if (d.password_hash) changes.push('password reset');
  if ('entra_oid' in d) changes.push('Microsoft 365 account unlinked');
  if (resetMfa) changes.push('two-factor sign-in reset');
  audit(req, 'update', 'user', id, changes.join(', '));
  // Security notice to the account owner when someone else resets their password
  if (d.password_hash && !self) safe(() => notify.passwordReset(id, req.user));
  if (resetMfa) safe(() => notify.mfaReset(id, req.user));
  res.json({ ok: true });
});

// Hand the master account to someone else. Only the current master can do this, after re-entering their password.
app.post('/api/users/:id/make-master', auth, (req, res) => {
  if (!req.user.is_master) fail(403, 'Only the master account can transfer master ownership');
  const me = get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(String(req.body?.password || ''), me.password_hash)) fail(400, 'Your password is incorrect');
  const target = get('SELECT * FROM users WHERE id = ? AND active = 1', int(req.params.id)) || fail(400, 'Choose an active user');
  if (target.id === me.id) fail(400, 'You are already the master account');
  const adminRole = get("SELECT id FROM roles WHERE code = 'admin'").id;
  tx(() => {
    run('UPDATE users SET is_master = 0, role_id = ? WHERE id = ?', adminRole, me.id); // previous owner keeps full access as an Administrator
    run('UPDATE users SET is_master = 1 WHERE id = ?', target.id);
  });
  audit(req, 'master_transfer', 'user', target.id, `Master account transferred from ${me.name} to ${target.name}`);
  res.json({ ok: true });
});

// ---------- Roles ----------
app.get('/api/roles', auth, needAny('people.view', 'people.manage', 'roles.manage'), (req, res) => res.json(listRoles()));

function roleInput(req, current) {
  const b = req.body || {};
  const name = str(b.name, 60);
  if (!name) fail(400, 'Role name is required');
  const perms = P.expand(b.permissions);
  if (!P.canGrant(req.user, perms)) fail(403, 'You can only include permissions you have yourself');
  if (current && !P.canGrant(req.user, P.rolePerms(current))) fail(403, 'This role has permissions you do not have, so you cannot change it');
  return { name, description: str(b.description, 300), permissions: JSON.stringify(perms), perms };
}
app.post('/api/roles', auth, need('roles.manage'), (req, res) => {
  const r = roleInput(req);
  const { id } = run('INSERT INTO roles(name, description, permissions) VALUES (?, ?, ?)', r.name, r.description, r.permissions);
  audit(req, 'create', 'role', id, `Role "${r.name}" created: ${r.perms.join(', ') || 'no permissions'}`);
  res.status(201).json({ id });
});
app.put('/api/roles/:id', auth, need('roles.manage'), (req, res) => {
  const role = P.roleById(int(req.params.id)) || fail(404, 'Role not found');
  if (role.locked) fail(403, `The built-in "${role.name}" role cannot be changed. Duplicate it to make your own version.`);
  const r = roleInput(req, role);
  if (role.id === req.user.role_id && !req.user.is_master && !r.perms.includes('roles.manage'))
    fail(400, 'This would remove your own ability to manage roles');
  run('UPDATE roles SET name = ?, description = ?, permissions = ? WHERE id = ?', r.name, r.description, r.permissions, role.id);
  audit(req, 'update', 'role', role.id, `Role "${r.name}": ${r.perms.join(', ') || 'no permissions'}`);
  res.json({ ok: true });
});
app.delete('/api/roles/:id', auth, need('roles.manage'), (req, res) => {
  const role = P.roleById(int(req.params.id)) || fail(404, 'Role not found');
  if (role.code) fail(403, 'Built-in roles cannot be deleted');
  if (!P.canGrant(req.user, P.rolePerms(role))) fail(403, 'This role has permissions you do not have, so you cannot delete it');
  const n = get('SELECT COUNT(*) AS n FROM users WHERE role_id = ?', role.id).n;
  if (n) fail(409, `Move the ${n} ${n === 1 ? 'person' : 'people'} with this role to another role first`);
  run('DELETE FROM roles WHERE id = ?', role.id);
  audit(req, 'delete', 'role', role.id, `Role "${role.name}" deleted`);
  res.json({ ok: true });
});

// ---------- Reports & exports ----------
app.get('/api/reports', auth, need('reports.view'), (req, res) => {
  const days = Math.min(Math.max(int(req.query.days) || 30, 1), 365);
  const since = `-${days} days`;
  const slaStats = get(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN resolved_at <= resolve_due THEN 1 ELSE 0 END) AS met,
       AVG((julianday(resolved_at) - julianday(created_at)) * 24) AS avg_resolve_h,
       AVG((julianday(first_response_at) - julianday(created_at)) * 24) AS avg_response_h
     FROM tickets WHERE resolved_at IS NOT NULL AND created_at >= datetime('now', ?)`, since);
  const satisfaction = csat.csatStats(since);
  const techCsat = Object.fromEntries(satisfaction.byTech.map((x) => [x.id, x]));
  res.json({
    days,
    sla: slaStats,
    csat: { n: satisfaction.n, avg: satisfaction.avg, satisfied: satisfaction.satisfied, recent: satisfaction.recent },
    topArticles: kb.topArticles(),
    techCsat,
    created: get("SELECT COUNT(*) n FROM tickets WHERE created_at >= datetime('now', ?)", since).n,
    technicians: all(
      `SELECT u.id, u.name, COUNT(t.id) AS assigned,
         SUM(CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END) AS resolved,
         SUM(CASE WHEN t.status IN ${OPEN} THEN 1 ELSE 0 END) AS open,
         SUM(CASE WHEN t.resolved_at <= t.resolve_due THEN 1 ELSE 0 END) AS met,
         AVG(CASE WHEN t.resolved_at IS NOT NULL THEN (julianday(t.resolved_at) - julianday(t.created_at)) * 24 END) AS avg_h
       FROM users u LEFT JOIN tickets t ON t.assignee_id = u.id AND t.created_at >= datetime('now', ?)
       WHERE u.active = 1 AND u.id IN (SELECT value FROM json_each(?)) GROUP BY u.id ORDER BY resolved DESC`, since, JSON.stringify(P.usersWith('tickets.manage').map((x) => x.id))),
    byDepartment: all(
      `SELECT IFNULL(d.name,'—') AS label, COUNT(*) AS value FROM tickets t JOIN users u ON u.id = t.requester_id
       LEFT JOIN departments d ON d.id = u.department_id WHERE t.created_at >= datetime('now', ?) GROUP BY label ORDER BY value DESC`, since),
    assetValue: all(
      `SELECT IFNULL(t.name,'—') AS label, COUNT(*) AS count, IFNULL(SUM(a.cost),0) AS value FROM assets a LEFT JOIN asset_types t ON t.id = a.type_id
       WHERE a.status <> 'retired' GROUP BY label ORDER BY value DESC`),
    assetsByDepartment: all(
      `SELECT IFNULL(d.name,'—') AS label, COUNT(*) AS value FROM assets a JOIN users u ON u.id = a.assigned_to
       LEFT JOIN departments d ON d.id = u.department_id GROUP BY label ORDER BY value DESC`),
  });
});

const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // prevent spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const EXPORTS = {
  tickets: () => all(`SELECT t.id, t.type, t.subject, c.name AS category, t.priority, t.status, r.name AS requester, a.name AS assignee,
      t.created_at, t.response_due, t.first_response_at, t.resolve_due, t.resolved_at, t.closed_at,
      CASE WHEN t.resolved_at IS NULL THEN '' WHEN t.resolved_at <= t.resolve_due THEN 'Met' ELSE 'Breached' END AS sla
      FROM tickets t JOIN users r ON r.id = t.requester_id LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN categories c ON c.id = t.category_id ORDER BY t.id`)
    .map((t) => ({ number: ticketNo(t), ...t })),
  assets: () => all(`SELECT a.tag, a.name, t.name AS type, a.brand, a.model, a.serial, a.status, u.name AS assigned_to, a.location,
      a.purchase_date, a.cost, a.vendor, a.warranty_end FROM assets a LEFT JOIN asset_types t ON t.id = a.type_id LEFT JOIN users u ON u.id = a.assigned_to ORDER BY a.tag`),
  assignments: () => all(`SELECT a.tag, a.name AS asset, u.emp_code, u.name AS employee, d.name AS department, s.assigned_at, b.name AS assigned_by,
      s.condition_out, s.returned_at, s.condition_in, s.notes FROM asset_assignments s JOIN assets a ON a.id = s.asset_id JOIN users u ON u.id = s.user_id
      LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN users b ON b.id = s.assigned_by ORDER BY s.assigned_at DESC, s.id DESC`),
  users: () => all(`SELECT u.emp_code, u.name, u.email, u.phone, d.name AS department, g.title AS designation, c.code AS contract, r.name AS role, u.active, u.location, u.joined_on
      FROM users u LEFT JOIN roles r ON r.id = u.role_id LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations g ON g.id = u.designation_id LEFT JOIN contracts c ON c.id = u.contract_id ORDER BY u.name`),
};
app.get('/api/export/:kind.csv', auth, need('reports.export'), (req, res) => {
  const fn = EXPORTS[req.params.kind] || fail(404, 'Unknown export');
  const EXPORT_PERM = { tickets: 'tickets.view_all', assets: 'assets.view', assignments: 'assets.view', users: 'people.view' };
  if (!can(req.user, EXPORT_PERM[req.params.kind])) fail(403, DENIED.error);
  const rows = fn();
  const cols = rows.length ? Object.keys(rows[0]) : ['empty'];
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n');
  audit(req, 'export', req.params.kind, null, `${rows.length} rows`);
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${req.params.kind}-${sqlTime().slice(0, 10)}.csv"` });
  res.send('﻿' + csv);
});

app.get('/api/audit', auth, need('audit.view'), (req, res) => {
  const w = [], p = [];
  if (req.query.entity) { w.push('l.entity = ?'); p.push(req.query.entity); }
  res.json(all(`SELECT l.*, u.name AS actor FROM audit_log l LEFT JOIN users u ON u.id = l.user_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY l.id DESC LIMIT 500`, ...p));
});

// ---------- Email notifications (admin) ----------
app.get('/api/email/status', auth, need('settings.email'), (req, res) => {
  res.json({
    ...providerInfo(),
    itTeamEmail: notify.itTeamEmail(),
    events: Object.entries(notify.EVENTS).map(([key, label]) => ({ key, label, enabled: notify.eventEnabled(key) })),
    counts: outboxCounts(),
  });
});
app.put('/api/email/settings', auth, need('settings.email'), (req, res) => {
  const b = req.body || {};
  if ('itTeamEmail' in b) {
    const list = String(b.itTeamEmail || '').split(/[;,\s]+/).filter(Boolean);
    if (list.some((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))) fail(400, 'Enter valid email address(es), separated by commas');
    setSetting('it_team_email', list.join(', '));
  }
  for (const [k, v] of Object.entries(b.events || {})) if (k in notify.EVENTS) setSetting(`notify.${k}`, v ? '1' : '0');
  audit(req, 'update', 'settings', null, 'Email notification settings changed');
  res.json({ ok: true });
});
app.post('/api/email/test', auth, need('settings.email'), (req, res) => {
  const to = str(req.body?.to, 200) || fail(400, 'Enter an email address');
  if (!notify.testEmail(to, req.user)) fail(400, 'Enter a valid email address');
  res.json({ ok: true });
});
app.get('/api/email/outbox', auth, need('settings.email'), (req, res) => {
  const w = req.query.status ? 'WHERE status = ?' : '';
  res.json(all(`SELECT id, event, to_addr, subject, status, provider, attempts, last_error, created_at, sent_at, next_attempt_at
                FROM email_outbox ${w} ORDER BY id DESC LIMIT 200`, ...(req.query.status ? [req.query.status] : [])));
});
app.get('/api/email/outbox/:id', auth, need('settings.email'), (req, res) => {
  res.json(get('SELECT * FROM email_outbox WHERE id = ?', int(req.params.id)) || fail(404, 'Not found'));
});
app.post('/api/email/outbox/:id/retry', auth, need('settings.email'), (req, res) => {
  retryEmail(int(req.params.id));
  res.json({ ok: true });
});
app.post('/api/email/process', auth, need('settings.email'), async (req, res) => {
  await processOutbox();
  res.json({ ok: true });
});

// ---------- Email-to-ticket (admin) ----------
app.get('/api/inbound/status', auth, need('settings.email'), (req, res) => res.json(inbound.inboundStatus()));
app.put('/api/inbound/settings', auth, need('settings.email'), (req, res) => {
  try { inbound.saveInboundSettings(req.body || {}); } catch (e) { fail(400, e.message); }
  audit(req, 'update', 'settings', null, 'Email-to-ticket settings changed');
  res.json({ ok: true });
});
app.get('/api/inbound', auth, need('settings.email'), (req, res) => {
  const w = req.query.status ? 'WHERE i.status = ?' : '';
  res.json(all(
    `SELECT i.id, i.from_addr, i.from_name, i.subject, i.received_at, i.status, i.reason, i.ticket_id, i.created_at, t.type AS ticket_type, u.name AS user_name
     FROM inbound_emails i LEFT JOIN tickets t ON t.id = i.ticket_id LEFT JOIN users u ON u.id = i.user_id ${w} ORDER BY i.id DESC LIMIT 200`,
    ...(req.query.status ? [req.query.status] : [])).map((r) => ({ ...r, ticket_number: r.ticket_id ? ticketNo({ id: r.ticket_id, type: r.ticket_type }) : null })));
});
app.get('/api/inbound/:id', auth, need('settings.email'), (req, res) => {
  res.json(get('SELECT * FROM inbound_emails WHERE id = ?', int(req.params.id)) || fail(404, 'Not found'));
});
app.post('/api/inbound/:id/convert', auth, need('settings.email'), async (req, res) => {
  let id;
  try {
    id = inbound.convertHeld(int(req.params.id), { requesterId: int(req.body?.requester_id), createUser: req.body?.requester_id === 'new' }, req.user);
  } catch (e) { fail(400, e.message); }
  const requester = get('SELECT requester_id FROM tickets WHERE id = ?', id).requester_id;
  await inbound.importHeldAttachments(int(req.params.id), id, requester);
  res.json({ id });
});
app.post('/api/inbound/:id/dismiss', auth, need('settings.email'), (req, res) => {
  inbound.dismissHeld(int(req.params.id), req.user);
  res.json({ ok: true });
});
app.post('/api/inbound/poll', auth, need('settings.email'), async (req, res) => {
  res.json(await inbound.pollMailbox());
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

registerSso(app, { createSession, audit, readCookie, secureCookie: SECURE_COOKIE });
registerPortal(app, { auth, need, audit, fail, sha, readCookie, secureCookie: SECURE_COOKIE, str, int });
// Employee portal page (simple address to print on posters: /portal)
app.get('/portal', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, '..', 'public', 'portal.html'));
});

// ---------- Static client ----------
// no-cache = browsers revalidate via ETag on each load, so upgrades are picked up immediately
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- Errors ----------
app.use((err, req, res, _next) => {
  const msg = String(err?.message || '');
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: `File is larger than ${files.MAX_MB} MB` });
  if (msg.includes('UNIQUE constraint')) return res.status(409).json({ error: 'A record with this value already exists' + (msg.includes('.') ? ` (${msg.split('.').pop()})` : '') });
  if (msg.includes('FOREIGN KEY constraint')) return res.status(409).json({ error: 'This record is in use by other records and cannot be removed' });
  if (msg.includes('CHECK constraint')) return res.status(400).json({ error: 'One of the values is not allowed' });
  console.error(err);
  res.status(500).json({ error: 'Unexpected server error' });
});

app.listen(PORT, () => {
  console.log(`DIFM IT Hub running on http://localhost:${PORT}`);
  startMailer(notify.scheduledChecks);
  inbound.startInbound();
  backup.startBackups();
});
