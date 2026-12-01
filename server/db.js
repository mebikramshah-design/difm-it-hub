import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from './password.js';
import { BUILT_IN_ROLES } from './perms.js';

export const DB_PATH = process.env.DB_PATH || path.resolve('data', 'ithub.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const clean = (params) =>
  params.map((v) => (v === undefined || v === '' ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));

export const all = (sql, ...p) => db.prepare(sql).all(...clean(p));
export const get = (sql, ...p) => db.prepare(sql).get(...clean(p));
export const run = (sql, ...p) => {
  const r = db.prepare(sql).run(...clean(p));
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
};
// Key/value settings (the settings table is created below, before any of these are called)
export const getSetting = (key, def = null) => get('SELECT value FROM settings WHERE key = ?', key)?.value ?? def;
export const setSetting = (key, value) =>
  run('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value == null ? null : String(value));

export function tx(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// SQLite-compatible UTC timestamp ("YYYY-MM-DD HH:MM:SS")
export const sqlTime = (d = new Date()) => d.toISOString().slice(0, 19).replace('T', ' ');
export const hoursFrom = (base, h) => sqlTime(new Date(new Date(base.replace(' ', 'T') + 'Z').getTime() + h * 3600e3));

db.exec(`
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  code TEXT
);
CREATE TABLE IF NOT EXISTS designations (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  level INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  emp_code TEXT UNIQUE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  designation_id INTEGER REFERENCES designations(id) ON DELETE SET NULL,
  manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  location TEXT,
  role TEXT NOT NULL DEFAULT 'employee' CHECK (role IN ('employee','technician','manager','admin')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  joined_on TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sla_policies (
  priority TEXT PRIMARY KEY CHECK (priority IN ('low','medium','high','critical')),
  response_hours REAL NOT NULL,
  resolve_hours REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS asset_types (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL DEFAULT 'AST'
);
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY,
  tag TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type_id INTEGER REFERENCES asset_types(id),
  brand TEXT,
  model TEXT,
  serial TEXT,
  status TEXT NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock','assigned','repair','retired','lost')),
  purchase_date TEXT,
  cost REAL,
  vendor TEXT,
  warranty_end TEXT,
  location TEXT,
  notes TEXT,
  assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS asset_assignments (
  id INTEGER PRIMARY KEY,
  asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  assigned_by INTEGER REFERENCES users(id),
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  expected_return TEXT,
  returned_at TEXT,
  returned_to INTEGER REFERENCES users(id),
  condition_out TEXT,
  condition_in TEXT,
  notes TEXT
);
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'incident' CHECK (type IN ('incident','request','problem','change')),
  subject TEXT NOT NULL,
  description TEXT,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','on_hold','resolved','closed')),
  requester_id INTEGER NOT NULL REFERENCES users(id),
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  response_due TEXT,
  resolve_due TEXT,
  first_response_at TEXT,
  resolved_at TEXT,
  closed_at TEXT,
  resolution TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ticket_comments (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  internal INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','on_hold','completed','cancelled')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
  start_date TEXT,
  end_date TEXT,
  budget REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS project_members (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','review','done')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
  due_date TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS ix_tickets_requester ON tickets(requester_id);
CREATE INDEX IF NOT EXISTS ix_tickets_assignee ON tickets(assignee_id);
CREATE INDEX IF NOT EXISTS ix_assets_status ON assets(status);
CREATE INDEX IF NOT EXISTS ix_assets_assigned ON assets(assigned_to);
CREATE INDEX IF NOT EXISTS ix_assign_asset ON asset_assignments(asset_id);
CREATE INDEX IF NOT EXISTS ix_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS ix_audit_entity ON audit_log(entity, entity_id);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS email_outbox (
  id INTEGER PRIMARY KEY,
  event TEXT,
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  text TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','logged','failed')),
  provider TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_outbox_status ON email_outbox(status, next_attempt_at);
`);

// ---- Migrations for existing databases ----
const hasCol = (table, col) => all(`PRAGMA table_info(${table})`).some((c) => c.name === col);
if (!hasCol('users', 'entra_oid')) db.exec('ALTER TABLE users ADD COLUMN entra_oid TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_users_entra_oid ON users(entra_oid)');
if (!hasCol('tickets', 'sla_notified_at')) db.exec('ALTER TABLE tickets ADD COLUMN sla_notified_at TEXT');
if (!hasCol('assets', 'warranty_notified_at')) db.exec('ALTER TABLE assets ADD COLUMN warranty_notified_at TEXT');
if (!hasCol('tickets', 'source')) db.exec("ALTER TABLE tickets ADD COLUMN source TEXT NOT NULL DEFAULT 'portal'");
if (!hasCol('tickets', 'email_conversation_id')) db.exec('ALTER TABLE tickets ADD COLUMN email_conversation_id TEXT');
if (!hasCol('ticket_comments', 'source')) db.exec("ALTER TABLE ticket_comments ADD COLUMN source TEXT NOT NULL DEFAULT 'portal'");
db.exec(`
CREATE INDEX IF NOT EXISTS ix_tickets_conv ON tickets(email_conversation_id);
CREATE TABLE IF NOT EXISTS inbound_emails (
  id INTEGER PRIMARY KEY,
  message_id TEXT UNIQUE,
  conversation_id TEXT,
  from_addr TEXT,
  from_name TEXT,
  subject TEXT,
  body TEXT,
  received_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('ticket_created','comment_added','held','ignored','error')),
  reason TEXT,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_inbound_status ON inbound_emails(status, created_at);
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL CHECK (entity IN ('ticket','asset')),
  entity_id INTEGER NOT NULL,
  comment_id INTEGER REFERENCES ticket_comments(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT,
  storage_key TEXT NOT NULL UNIQUE,
  internal INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'portal',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_attach_entity ON attachments(entity, entity_id);
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT,
  permissions TEXT NOT NULL DEFAULT '[]',
  locked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
if (!hasCol('inbound_emails', 'graph_id')) db.exec('ALTER TABLE inbound_emails ADD COLUMN graph_id TEXT');

// ---- Roles & permissions ----
for (const r of BUILT_IN_ROLES)
  run('INSERT OR IGNORE INTO roles(code, name, description, permissions, locked) VALUES (?, ?, ?, ?, ?)',
    r.code, r.name, r.description, JSON.stringify(r.permissions), r.locked || 0);
if (!hasCol('users', 'role_id')) db.exec('ALTER TABLE users ADD COLUMN role_id INTEGER REFERENCES roles(id)');
if (!hasCol('users', 'is_master')) db.exec('ALTER TABLE users ADD COLUMN is_master INTEGER NOT NULL DEFAULT 0');
if (!hasCol('users', 'must_change_password')) db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_users_master ON users(is_master) WHERE is_master = 1');
db.exec('CREATE INDEX IF NOT EXISTS ix_audit_user ON audit_log(user_id, action, created_at)');

// ---- Two-factor sign-in ----
for (const [col, type] of [['totp_secret', 'TEXT'], ['totp_pending', 'TEXT'], ['totp_enabled', 'INTEGER NOT NULL DEFAULT 0'], ['totp_last_step', 'INTEGER'], ['totp_enabled_at', 'TEXT']])
  if (!hasCol('users', col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${type}`);
if (!hasCol('sessions', 'method')) db.exec("ALTER TABLE sessions ADD COLUMN method TEXT NOT NULL DEFAULT 'password'");

// ---- Business-hours SLA ----
if (!hasCol('sla_policies', 'business_hours')) {
  db.exec('ALTER TABLE sla_policies ADD COLUMN business_hours INTEGER NOT NULL DEFAULT 1');
  db.exec("UPDATE sla_policies SET business_hours = 0 WHERE priority = 'critical'"); // critical issues run 24×7 by default
}
if (!hasCol('tickets', 'sla_paused_at')) db.exec('ALTER TABLE tickets ADD COLUMN sla_paused_at TEXT');
if (!hasCol('tickets', 'sla_paused_minutes')) db.exec('ALTER TABLE tickets ADD COLUMN sla_paused_minutes INTEGER NOT NULL DEFAULT 0');

// ---- Assignment rules & saved replies ----
db.exec(`
CREATE TABLE IF NOT EXISTS assignment_rules (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  priority TEXT,
  type TEXT,
  method TEXT NOT NULL CHECK (method IN ('user','balanced')),
  user_ids TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS canned_responses (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  shared INTEGER NOT NULL DEFAULT 0,
  owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
if (getSetting('seed.canned') !== '1') {
  const defaults = [
    ['Looking into it', 'Hi {{requester_first_name}},\n\nThanks for reporting this. I am looking into it now and will update you here shortly.\n\n{{agent_name}}, IT'],
    ['Need more information', 'Hi {{requester_first_name}},\n\nTo help us fix this, could you please reply with:\n- the exact error message (a screenshot is ideal)\n- when it started\n- whether anyone else near you has the same problem\n\nThanks,\n{{agent_name}}'],
    ['Remote session', 'Hi {{requester_first_name}},\n\nI would like to connect to your computer to take a look. Please keep it switched on and I will call you shortly to start the remote session.\n\n{{agent_name}}, IT'],
    ['Waiting for supplier', 'Hi {{requester_first_name}},\n\nWe have raised this with the supplier and are waiting for their response. The ticket is on hold until then. We will update you as soon as we hear back.\n\n{{agent_name}}'],
    ['Fixed, please confirm', 'Hi {{requester_first_name}},\n\nThis should now be fixed. Please check and confirm on the ticket ({{ticket_number}}). If it is still not working, just reopen it.\n\n{{agent_name}}, IT'],
  ];
  for (const [t, b] of defaults) run('INSERT INTO canned_responses(title, body, shared) VALUES (?, ?, 1)', t, b);
  setSetting('seed.canned', '1');
}

// ---- Customer satisfaction ----
db.exec(`
CREATE TABLE IF NOT EXISTS ticket_feedback (
  ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'app',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// ---- Knowledge base ----
db.exec(`
CREATE TABLE IF NOT EXISTS kb_articles (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  audience TEXT NOT NULL DEFAULT 'public' CHECK (audience IN ('public','internal')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  tags TEXT,
  views INTEGER NOT NULL DEFAULT 0,
  helpful_yes INTEGER NOT NULL DEFAULT 0,
  helpful_no INTEGER NOT NULL DEFAULT 0,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(title, body, tags, content='kb_articles', content_rowid='id', tokenize='porter unicode61');
CREATE TRIGGER IF NOT EXISTS kb_ai AFTER INSERT ON kb_articles BEGIN
  INSERT INTO kb_fts(rowid, title, body, tags) VALUES (new.id, new.title, new.body, IFNULL(new.tags, ''));
END;
CREATE TRIGGER IF NOT EXISTS kb_ad AFTER DELETE ON kb_articles BEGIN
  INSERT INTO kb_fts(kb_fts, rowid, title, body, tags) VALUES ('delete', old.id, old.title, old.body, IFNULL(old.tags, ''));
END;
CREATE TRIGGER IF NOT EXISTS kb_au AFTER UPDATE OF title, body, tags ON kb_articles BEGIN
  INSERT INTO kb_fts(kb_fts, rowid, title, body, tags) VALUES ('delete', old.id, old.title, old.body, IFNULL(old.tags, ''));
  INSERT INTO kb_fts(rowid, title, body, tags) VALUES (new.id, new.title, new.body, IFNULL(new.tags, ''));
END;
`);
// Existing installs: give the built-in IT roles the new "write knowledge articles" permission (once)
if (getSetting('migr.kb_perm') !== '1') {
  for (const r of all("SELECT id, permissions FROM roles WHERE code IN ('technician','agent','manager')")) {
    const p = JSON.parse(r.permissions || '[]');
    if (!p.includes('kb.manage')) run('UPDATE roles SET permissions = ? WHERE id = ?', JSON.stringify([...p, 'kb.manage']), r.id);
  }
  setSetting('migr.kb_perm', '1');
}
// Starter articles (runs after demo data so categories exist on a fresh install)
function seedKnowledgeBase() {
  if (getSetting('seed.kb') === '1') return;
  const cat = (re) => all('SELECT id, name FROM categories').find((c) => re.test(c.name))?.id ?? null;
  const articles = [
    ['Connect to the office Wi-Fi', /network/i, 'wifi wireless internet',
      '## Staff network\n\n1. Open the Wi-Fi settings on your device.\n2. Choose **DIFM-Staff**.\n3. Sign in with your **work email and password**.\n4. If asked about a certificate, choose **Trust** or **Connect**.\n\n## Visitors\n\nGuests use **DIFM-Guest**. Ask reception for today\'s password.\n\n## Still not working?\n\n- Turn Wi-Fi off and on again.\n- Forget the network and connect again.\n- If several people near you have the same problem, report it so IT can check the access point.'],
    ['Locked out or forgot your password', /access|account/i, 'password reset unlock locked account',
      'If you typed your password wrong too many times, your account locks for **15 minutes**. Wait, then try again carefully.\n\n## Reset it yourself\n\nGo to **https://passwordreset.microsoftonline.com** and follow the steps (you need the phone number registered for your account).\n\n## Need IT to help?\n\nReport a problem under **Password & access**. For your security, IT will **never** send a password by email and will never ask you for yours.'],
    ['Printer shows "offline"', /print/i, 'printer offline printing queue',
      '1. Check the printer is switched on and shows no error on its screen.\n2. On your PC open **Settings → Bluetooth & devices → Printers & scanners**, choose the printer, then **Open print queue**.\n3. Cancel any stuck documents, then open the **⋯** menu and untick **Use printer offline**.\n4. Restart your PC.\n\nIf other people can print but you cannot, report it under **Printer** and include the printer name (on the sticker on the front).'],
    ['Set up work email on your phone', /email|collab/i, 'outlook mobile phone email teams',
      '1. Install **Microsoft Outlook** and **Microsoft Teams** from the App Store or Google Play.\n2. Open Outlook and sign in with your **work email**.\n3. Approve the sign-in in Microsoft Authenticator if asked.\n4. If you are asked to install **Company Portal**, accept: it keeps company data separate from your personal data.\n\nDo not use the phone\'s built-in mail app for work email.'],
    ['Lost or stolen laptop or phone', /hardware/i, 'lost stolen device security',
      '**Report it immediately**, even outside working hours. Use the portal and choose **I can\'t work**.\n\nIT will lock the device remotely and protect your data. Also tell your line manager. If it was stolen, report it to the police and send IT the report number.'],
  ];
  for (const [title, re, tags, body] of articles)
    run("INSERT INTO kb_articles(title, body, category_id, audience, status, tags) VALUES (?, ?, ?, 'public', 'published', ?)", title, body, cat(re), tags);
  setSetting('seed.kb', '1');
}

// ---- Contracts (which employees work on which client contract) ----
db.exec(`
CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  client TEXT,
  location TEXT,
  manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  start_date TEXT,
  end_date TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('upcoming','active','on_hold','ended')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
if (!hasCol('users', 'contract_id')) db.exec('ALTER TABLE users ADD COLUMN contract_id INTEGER REFERENCES contracts(id) ON DELETE SET NULL');
db.exec('CREATE INDEX IF NOT EXISTS ix_users_contract ON users(contract_id)');

// ---- Employee portal ----
if (!hasCol('sessions', 'remember')) db.exec('ALTER TABLE sessions ADD COLUMN remember INTEGER NOT NULL DEFAULT 0');
if (!hasCol('users', 'portal_verified')) db.exec('ALTER TABLE users ADD COLUMN portal_verified INTEGER NOT NULL DEFAULT 1');
if (!hasCol('users', 'registered_via')) db.exec('ALTER TABLE users ADD COLUMN registered_via TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_mfa_codes_user ON mfa_recovery_codes(user_id);
CREATE TABLE IF NOT EXISTS mfa_challenges (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL
);
`);

/** Give every user a role (from the old fixed role names) and make sure exactly one master account exists. */
function finishUserMigration() {
  run(`UPDATE users SET role_id = (SELECT id FROM roles WHERE code = CASE users.role
         WHEN 'admin' THEN 'admin' WHEN 'manager' THEN 'manager' WHEN 'technician' THEN 'technician' ELSE 'employee' END)
       WHERE role_id IS NULL`);
  if (!get('SELECT id FROM users WHERE is_master = 1')) {
    const m = get("SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'admin' AND u.active = 1 ORDER BY u.id LIMIT 1")
      || get('SELECT id FROM users WHERE active = 1 ORDER BY id LIMIT 1');
    if (m) {
      run('UPDATE users SET is_master = 1 WHERE id = ?', m.id);
      console.log(`  Master account: ${get('SELECT email FROM users WHERE id = ?', m.id).email}`);
    }
  }
}

// ---------- First-run seed (demo data; change passwords after first login) ----------
function seed() {
  const DEMO_PASSWORD = process.env.SEED_PASSWORD || 'Demo@1234';
  const pw = hashPassword(DEMO_PASSWORD);
  const now = Date.now();
  const ago = (h) => sqlTime(new Date(now - h * 3600e3));
  const day = (d) => new Date(now + d * 86400e3).toISOString().slice(0, 10);

  tx(() => {
    const depts = [
      ['Information Technology', 'IT'], ['Finance', 'FIN'], ['Human Resources', 'HR'],
      ['Operations', 'OPS'], ['Sales & Marketing', 'SAL'], ['Administration', 'ADM'],
    ];
    const D = {};
    for (const [name, code] of depts) D[code] = run('INSERT INTO departments(name, code) VALUES (?, ?)', name, code).id;

    const desigs = [
      ['Head of IT', 'IT', 5], ['IT Manager', 'IT', 4], ['System Administrator', 'IT', 3],
      ['Network Engineer', 'IT', 3], ['IT Support Specialist', 'IT', 2], ['Helpdesk Technician', 'IT', 1],
      ['Software Developer', 'IT', 3], ['Finance Manager', 'FIN', 4], ['Accountant', 'FIN', 2],
      ['HR Manager', 'HR', 4], ['HR Executive', 'HR', 2], ['Operations Supervisor', 'OPS', 3],
      ['Site Engineer', 'OPS', 2], ['Sales Executive', 'SAL', 2], ['Office Administrator', 'ADM', 2],
    ];
    const G = {};
    for (const [t, d, l] of desigs) G[t] = run('INSERT INTO designations(title, department_id, level) VALUES (?, ?, ?)', t, D[d], l).id;

    const users = [
      ['IT-001', 'System Admin', 'admin@difm.local', 'IT', 'Head of IT', 'admin'],
      ['IT-002', 'Omar Haddad', 'omar.haddad@difm.local', 'IT', 'IT Manager', 'manager'],
      ['IT-003', 'Priya Nair', 'priya.nair@difm.local', 'IT', 'System Administrator', 'technician'],
      ['IT-004', 'Daniel Mensah', 'daniel.mensah@difm.local', 'IT', 'IT Support Specialist', 'technician'],
      ['IT-005', 'Lina Farouk', 'lina.farouk@difm.local', 'IT', 'Network Engineer', 'technician'],
      ['FIN-010', 'Sara Al Mansoori', 'sara.mansoori@difm.local', 'FIN', 'Accountant', 'employee'],
      ['HR-011', 'James Carter', 'james.carter@difm.local', 'HR', 'HR Executive', 'employee'],
      ['OPS-012', 'Ahmed Qureshi', 'ahmed.qureshi@difm.local', 'OPS', 'Site Engineer', 'employee'],
      ['SAL-013', 'Maria Lopez', 'maria.lopez@difm.local', 'SAL', 'Sales Executive', 'employee'],
      ['ADM-014', 'Ravi Shankar', 'ravi.shankar@difm.local', 'ADM', 'Office Administrator', 'employee'],
    ];
    const U = {};
    for (const [code, name, email, d, g, role] of users) {
      U[code] = run(
        `INSERT INTO users(emp_code, name, email, phone, department_id, designation_id, role, password_hash, location, joined_on)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        code, name, email, '+971 50 000 ' + code.slice(-3), D[d], G[g], role, pw, 'Head Office', day(-400),
      ).id;
    }
    run('UPDATE users SET manager_id = ? WHERE id <> ? AND department_id = ?', U['IT-002'], U['IT-002'], D.IT);

    const cats = ['Hardware', 'Software', 'Network & Internet', 'Email & Collaboration', 'Access & Accounts', 'Printing', 'New Equipment Request', 'ERP / Business Apps', 'Security'];
    const C = {};
    for (const c of cats) C[c] = run('INSERT INTO categories(name) VALUES (?)', c).id;

    for (const [p, r, s] of [['critical', 0.5, 4], ['high', 1, 8], ['medium', 4, 24], ['low', 8, 72]])
      run('INSERT INTO sla_policies(priority, response_hours, resolve_hours, business_hours) VALUES (?, ?, ?, ?)', p, r, s, p === 'critical' ? 0 : 1);

    const types = [['Laptop', 'LAP'], ['Desktop', 'DSK'], ['Monitor', 'MON'], ['Mobile Phone', 'MOB'], ['Printer', 'PRN'], ['Network Device', 'NET'], ['Software License', 'LIC'], ['Accessory', 'ACC']];
    const T = {};
    for (const [n, p] of types) T[n] = run('INSERT INTO asset_types(name, prefix) VALUES (?, ?)', n, p).id;

    const assets = [
      ['LAP-0001', 'Dell Latitude 5440', 'Laptop', 'Dell', 'Latitude 5440', 'DL5440X01', 4200, day(-300), day(800), 'FIN-010'],
      ['LAP-0002', 'Lenovo ThinkPad T14', 'Laptop', 'Lenovo', 'T14 Gen 4', 'LNT14A22', 4600, day(-200), day(900), 'HR-011'],
      ['LAP-0003', 'HP EliteBook 840', 'Laptop', 'HP', 'EliteBook 840 G10', 'HPE840Z9', 4400, day(-1000), day(20), 'OPS-012'],
      ['LAP-0004', 'Dell Latitude 5440', 'Laptop', 'Dell', 'Latitude 5440', 'DL5440X02', 4200, day(-60), day(1030), null],
      ['LAP-0005', 'MacBook Air 13 M3', 'Laptop', 'Apple', 'MacBook Air M3', 'C02MBA33', 5200, day(-90), day(275), 'SAL-013'],
      ['MON-0001', 'Dell 27" Monitor', 'Monitor', 'Dell', 'P2723D', 'DP27D001', 1100, day(-300), day(700), 'FIN-010'],
      ['MON-0002', 'Dell 27" Monitor', 'Monitor', 'Dell', 'P2723D', 'DP27D002', 1100, day(-300), day(700), null],
      ['MOB-0001', 'iPhone 15', 'Mobile Phone', 'Apple', 'iPhone 15', 'F2LXQ15A', 3400, day(-120), day(245), 'OPS-012'],
      ['PRN-0001', 'HP LaserJet Pro (2nd floor)', 'Printer', 'HP', 'M404dn', 'HPLJ404A', 1800, day(-900), day(-100), null],
      ['NET-0001', 'Core Switch 48-port', 'Network Device', 'Cisco', 'C9300-48P', 'FOC2231X', 28000, day(-700), day(25), null],
      ['DSK-0001', 'Reception Desktop', 'Desktop', 'HP', 'ProDesk 400 G9', 'HPPD400R', 2600, day(-500), day(230), 'ADM-014'],
      ['LIC-0001', 'Microsoft 365 E3 (50 seats)', 'Software License', 'Microsoft', 'M365 E3', 'M365-E3-50', 52000, day(-200), day(165), null],
      ['ACC-0001', 'Logitech Headset', 'Accessory', 'Logitech', 'H390', 'LGH390-11', 150, day(-50), day(315), null],
    ];
    const A = {};
    for (const [tag, name, type, brand, model, serial, cost, pd, we, holder] of assets) {
      const status = holder ? 'assigned' : tag === 'PRN-0001' ? 'repair' : 'in_stock';
      const location = type === 'Network Device' ? 'Server Room' : type === 'Printer' ? '2nd Floor' : 'Head Office';
      A[tag] = run(
        `INSERT INTO assets(tag, name, type_id, brand, model, serial, cost, purchase_date, warranty_end, status, assigned_to, vendor, location)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        tag, name, T[type], brand, model, serial, cost, pd, we, status, holder ? U[holder] : null, 'Gulf IT Supplies LLC', location,
      ).id;
      if (holder)
        run(
          `INSERT INTO asset_assignments(asset_id, user_id, assigned_by, assigned_at, condition_out, notes) VALUES (?, ?, ?, ?, ?, ?)`,
          A[tag], U[holder], U['IT-004'], ago(24 * 30), 'Good', 'Issued with charger and bag',
        );
    }
    // a past (returned) assignment for history
    run(
      `INSERT INTO asset_assignments(asset_id, user_id, assigned_by, assigned_at, returned_at, returned_to, condition_out, condition_in, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      A['LAP-0004'], U['SAL-013'], U['IT-004'], ago(24 * 50), ago(24 * 10), U['IT-004'], 'New', 'Good', 'Replaced by MacBook',
    );

    const sla = Object.fromEntries(all('SELECT * FROM sla_policies').map((s) => [s.priority, s]));
    const tickets = [
      ['incident', 'Laptop not booting after Windows update', 'Black screen after the update last night. Power LED is on.', 'Hardware', 'high', 'in_progress', 'OPS-012', 'IT-004', 'LAP-0003', 6],
      ['request', 'New joiner laptop for Sales team', 'Please prepare a laptop + monitor for a new Sales Executive joining Monday.', 'New Equipment Request', 'medium', 'open', 'SAL-013', null, null, 3],
      ['incident', 'Cannot access shared Finance drive', 'Getting "Access denied" on \\\\fs01\\finance since this morning.', 'Access & Accounts', 'high', 'open', 'FIN-010', 'IT-003', null, 10],
      ['incident', 'Wi-Fi drops in meeting room B', 'Connection drops every 10 minutes during calls.', 'Network & Internet', 'medium', 'on_hold', 'HR-011', 'IT-005', null, 30],
      ['incident', '2nd floor printer paper jam', 'Printer shows paper jam even after clearing.', 'Printing', 'low', 'resolved', 'ADM-014', 'IT-004', 'PRN-0001', 50],
      ['request', 'Install Power BI Desktop', 'Need Power BI Desktop for monthly reporting.', 'Software', 'low', 'closed', 'FIN-010', 'IT-003', 'LAP-0001', 120],
      ['incident', 'Email not syncing on mobile', 'Outlook on iPhone stopped syncing.', 'Email & Collaboration', 'medium', 'resolved', 'OPS-012', 'IT-004', 'MOB-0001', 72],
      ['incident', 'ERP login error for HR module', 'Error 500 when opening the payroll screen.', 'ERP / Business Apps', 'critical', 'in_progress', 'HR-011', 'IT-003', null, 2],
    ];
    for (const [type, subj, desc, cat, prio, status, req, asg, asset, hAgo] of tickets) {
      const created = ago(hAgo);
      const p = sla[prio];
      const done = status === 'resolved' || status === 'closed';
      const resolvedAt = done ? hoursFrom(created, Math.min(p.resolve_hours * 0.7, hAgo - 1)) : null;
      const tid = run(
        `INSERT INTO tickets(type, subject, description, category_id, priority, status, requester_id, assignee_id, asset_id,
           response_due, resolve_due, first_response_at, resolved_at, closed_at, resolution, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        type, subj, desc, C[cat], prio, status, U[req], asg ? U[asg] : null, asset ? A[asset] : null,
        hoursFrom(created, p.response_hours), hoursFrom(created, p.resolve_hours),
        asg ? hoursFrom(created, p.response_hours * 0.5) : null, resolvedAt,
        status === 'closed' ? resolvedAt : null, done ? 'Issue fixed and confirmed with the user.' : null, created, created,
      ).id;
      run('INSERT INTO ticket_comments(ticket_id, user_id, body, created_at) VALUES (?, ?, ?, ?)', tid, U[req], 'Thanks, please let me know if you need anything from me.', hoursFrom(created, 0.2));
      if (asg)
        run('INSERT INTO ticket_comments(ticket_id, user_id, body, internal, created_at) VALUES (?, ?, ?, ?, ?)', tid, U[asg], 'Picked up. Investigating now.', 0, hoursFrom(created, p.response_hours * 0.5));
    }

    const p1 = run(
      `INSERT INTO projects(code, name, description, manager_id, status, priority, start_date, end_date, budget) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'PRJ-001', 'Windows 11 Migration', 'Upgrade all company endpoints to Windows 11 with Intune enrolment.', U['IT-002'], 'active', 'high', day(-30), day(60), 45000,
    ).id;
    const p2 = run(
      `INSERT INTO projects(code, name, description, manager_id, status, priority, start_date, end_date, budget) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'PRJ-002', 'Head Office Network Refresh', 'Replace core switch, add Wi-Fi 6 access points and segment guest VLAN.', U['IT-002'], 'planned', 'medium', day(14), day(120), 120000,
    ).id;
    for (const u of ['IT-002', 'IT-003', 'IT-004']) run('INSERT INTO project_members VALUES (?, ?)', p1, U[u]);
    for (const u of ['IT-002', 'IT-005']) run('INSERT INTO project_members VALUES (?, ?)', p2, U[u]);
    const tasks = [
      [p1, 'Hardware compatibility audit', 'IT-003', 'done', 'high', day(-15)],
      [p1, 'Build Windows 11 golden image', 'IT-003', 'done', 'high', day(-5)],
      [p1, 'Pilot with IT department', 'IT-004', 'in_progress', 'medium', day(7)],
      [p1, 'Finance & HR rollout', 'IT-004', 'todo', 'medium', day(30)],
      [p1, 'User communication & training', 'IT-002', 'review', 'low', day(10)],
      [p2, 'Site survey for Wi-Fi coverage', 'IT-005', 'todo', 'medium', day(20)],
      [p2, 'Vendor quotations (3)', 'IT-002', 'in_progress', 'high', day(10)],
    ];
    for (const [pid, title, a, s, pr, due] of tasks)
      run('INSERT INTO tasks(project_id, title, assignee_id, status, priority, due_date) VALUES (?, ?, ?, ?, ?, ?)', pid, title, U[a], s, pr, due);

    run('INSERT INTO audit_log(user_id, action, entity, details) VALUES (?, ?, ?, ?)', U['IT-001'], 'seed', 'system', 'Initial demo data created');
  });
  console.log(`\n  Seeded demo data. Sign in as admin@difm.local / ${DEMO_PASSWORD}  (change it after first login)\n`);
}

if (get('SELECT COUNT(*) AS n FROM users').n === 0) seed();
finishUserMigration();
seedKnowledgeBase();
seedContracts();

/** Demo contracts (only once, and only when the demo employees exist). */
function seedContracts() {
  if (getSetting('seed.contracts') === '1') return;
  setSetting('seed.contracts', '1');
  if (get('SELECT COUNT(*) AS n FROM contracts').n || !get("SELECT id FROM users WHERE emp_code = 'OPS-012'")) return;
  const day = (d) => new Date(Date.now() + d * 86400e3).toISOString().slice(0, 10);
  const mgr = get("SELECT id FROM users WHERE emp_code = 'IT-002'")?.id ?? null;
  const contracts = [
    ['C-1001', 'Head Office Operations', 'DIFM (internal)', 'Head Office', day(-900), null, ['FIN-010', 'HR-011', 'ADM-014', 'IT-001', 'IT-002', 'IT-003', 'IT-004', 'IT-005']],
    ['C-2041', 'Mall Facilities Management', 'Example Malls LLC', 'Dubai', day(-400), day(700), ['OPS-012']],
    ['C-3107', 'Airport Terminal Maintenance', 'Example Airports', 'Abu Dhabi', day(-120), day(1000), ['SAL-013']],
  ];
  for (const [code, name, client, location, start, end, staff] of contracts) {
    const { id } = run('INSERT INTO contracts(code, name, client, location, manager_id, start_date, end_date, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      code, name, client, location, mgr, start, end, 'active');
    for (const c of staff) run('UPDATE users SET contract_id = ? WHERE emp_code = ?', id, c);
  }
}
