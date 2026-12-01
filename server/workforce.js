// Workforce: employee directory, bulk import (paste from Excel / CSV) and client contracts.
import crypto from 'node:crypto';
import { db, all, get, run, sqlTime } from './db.js';
import { hashPassword } from './password.js';
import * as P from './perms.js';
import { placeholderEmail, realEmail } from './portal.js';

const CONTRACT_STATUSES = ['upcoming', 'active', 'on_hold', 'ended'];
const isEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
const normCode = (c) => String(c || '').trim().toUpperCase().replace(/\s+/g, '');
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // no spreadsheet formulas
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows, cols) => '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n');

// ---------- Parsing pasted Excel rows or CSV ----------
export function parseTable(text) {
  const src = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim();
  if (!src) return [];
  const first = src.split('\n')[0];
  const delim = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  row.push(cell); rows.push(row);
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean));
}

const COLUMNS = {
  emp_code: ['employee no', 'employee number', 'employee no.', 'emp no', 'emp no.', 'emp code', 'employee code', 'employee id', 'staff no', 'staff number', 'emp id', 'id no'],
  name: ['name', 'full name', 'employee name', 'staff name'],
  email: ['email', 'email id', 'e-mail', 'email address', 'work email'],
  phone: ['phone', 'mobile', 'mobile number', 'mobile no', 'phone number', 'contact number'],
  department: ['department', 'dept', 'division'],
  designation: ['designation', 'job title', 'title', 'position', 'role title', 'job'],
  contract: ['contract', 'contract code', 'contract name', 'contract no', 'project', 'project code'],
  location: ['site', 'location', 'office', 'site/location', 'work location'],
  joined_on: ['joined', 'joined on', 'joining date', 'date of joining', 'doj', 'start date'],
};
export const TEMPLATE_HEADERS = ['Employee No', 'Full Name', 'Email ID', 'Mobile', 'Department', 'Designation', 'Contract', 'Site', 'Joined On'];
function mapHeaders(header) {
  const map = {};
  header.forEach((h, i) => {
    const k = norm(h).replace(/[^a-z0-9/ .-]/g, '');
    for (const [field, names] of Object.entries(COLUMNS)) if (!(field in map) && names.includes(k)) map[field] = i;
  });
  return map;
}
function parseDate(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return fmt(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); // day/month/year (UAE format)
  if (m) return fmt(+m[3], +m[2], +m[1]);
  if (/^\d{5}$/.test(s)) { const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400e3); return d.toISOString().slice(0, 10); } // Excel serial
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().slice(0, 10);
  function fmt(y, mo, d) { const dt = new Date(Date.UTC(y, mo - 1, d)); return dt.getUTCMonth() === mo - 1 ? dt.toISOString().slice(0, 10) : undefined; }
}

/**
 * Import employees. Always runs inside a transaction; a preview (commit=false) is rolled back,
 * so the preview shows exactly what would happen.
 */
export function importEmployees(actor, text, { commit = false, createMissing = true } = {}) {
  const table = parseTable(text);
  if (table.length < 2) throw Object.assign(new Error('Paste the heading row and at least one employee row'), { status: 400 });
  if (table.length > 5001) throw Object.assign(new Error('Import up to 5,000 employees at a time'), { status: 400 });
  const map = mapHeaders(table[0]);
  if (!('emp_code' in map) || !('name' in map))
    throw Object.assign(new Error('The first row must be the column headings, including "Employee No" and "Full Name"'), { status: 400 });
  const cell = (r, f) => (f in map ? (r[map[f]] ?? '').trim() : '');
  const employeeRole = P.employeeRoleId();
  const summary = { total: table.length - 1, created: 0, updated: 0, unchanged: 0, errors: 0, newDepartments: [], newDesignations: [], newContracts: [] };
  const rows = [];
  const seen = new Set();

  db.exec('BEGIN');
  try {
    const findOrCreate = (kind, value, extra = {}) => {
      if (!value) return null;
      if (kind === 'department') {
        const hit = get('SELECT id FROM departments WHERE LOWER(name) = ? OR LOWER(code) = ?', norm(value), norm(value));
        if (hit) return hit.id;
        if (!createMissing) throw new Error(`Unknown department "${value}"`);
        summary.newDepartments.push(value);
        return run('INSERT INTO departments(name) VALUES (?)', value).id;
      }
      if (kind === 'designation') {
        const hit = get('SELECT id FROM designations WHERE LOWER(title) = ? ORDER BY (department_id = ?) DESC LIMIT 1', norm(value), extra.department_id ?? -1);
        if (hit) return hit.id;
        if (!createMissing) throw new Error(`Unknown designation "${value}"`);
        summary.newDesignations.push(value);
        return run('INSERT INTO designations(title, department_id, level) VALUES (?, ?, 1)', value, extra.department_id ?? null).id;
      }
      const hit = get('SELECT id FROM contracts WHERE LOWER(code) = ? OR LOWER(name) = ?', norm(value), norm(value));
      if (hit) return hit.id;
      if (!createMissing) throw new Error(`Unknown contract "${value}"`);
      summary.newContracts.push(value);
      const looksLikeCode = /^[A-Za-z0-9][A-Za-z0-9\-_/.]{0,19}$/.test(value);
      const code = looksLikeCode ? value.toUpperCase() : `C-${String((get('SELECT IFNULL(MAX(id),0) + 1 AS n FROM contracts').n) + 9000)}`;
      return run('INSERT INTO contracts(code, name, status) VALUES (?, ?, ?)', code, looksLikeCode ? value.toUpperCase() : value, 'active').id;
    };

    table.slice(1).forEach((r, i) => {
      const line = i + 2;
      const code = normCode(cell(r, 'emp_code'));
      const name = cell(r, 'name').replace(/\s+/g, ' ');
      const out = { line, emp_code: code, name };
      try {
        if (!code) throw new Error('Employee No is empty');
        if (!/^[A-Z0-9][A-Z0-9\-_/.]{0,29}$/.test(code)) throw new Error('Employee No can only contain letters, numbers and - _ / .');
        if (seen.has(code)) throw new Error('This Employee No appears twice in the file');
        seen.add(code);
        const email = cell(r, 'email').toLowerCase();
        if (email && !isEmail(email)) throw new Error(`"${email}" is not a valid email ID`);
        const joined = parseDate(cell(r, 'joined_on'));
        if (joined === undefined) throw new Error(`Can't read the date "${cell(r, 'joined_on')}" (use 2026-11-30 or 30/11/2026)`);
        const department_id = findOrCreate('department', cell(r, 'department'));
        const designation_id = findOrCreate('designation', cell(r, 'designation'), { department_id });
        const contract_id = findOrCreate('contract', cell(r, 'contract'));
        const existing = get("SELECT * FROM users WHERE UPPER(REPLACE(emp_code, ' ', '')) = ?", code);
        if (email) {
          const owner = get('SELECT id, emp_code FROM users WHERE email = ?', email);
          if (owner && owner.id !== existing?.id) throw new Error(`Email ID ${email} already belongs to employee ${owner.emp_code || '#' + owner.id}`);
        }
        const fields = {
          name: name || null, email: email || null, phone: cell(r, 'phone') || null, department_id, designation_id, contract_id,
          location: cell(r, 'location') || null, joined_on: joined,
        };
        if (!existing) {
          if (!name) throw new Error('Full Name is empty');
          run(`INSERT INTO users(emp_code, name, email, phone, department_id, designation_id, contract_id, location, joined_on, role_id, password_hash, portal_verified, registered_via)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'import')`,
            code, name, email || placeholderEmail(code), fields.phone, department_id, designation_id, contract_id, fields.location, joined,
            employeeRole, hashPassword(crypto.randomBytes(24).toString('hex')));
          summary.created++;
          rows.push({ ...out, status: 'new' });
          return;
        }
        const block = P.editBlockReason(actor, existing);
        if (block) throw new Error(`Not updated: ${block.toLowerCase()}`);
        // Only cells that have a value are applied: an empty cell never wipes existing data
        const changes = {};
        for (const [k, v] of Object.entries(fields)) {
          if (v === null || v === undefined || v === '') continue;
          const cur = k === 'email' ? realEmail(existing.email) : existing[k];
          if (String(cur ?? '') !== String(v)) changes[k] = v;
        }
        if (!Object.keys(changes).length) { summary.unchanged++; rows.push({ ...out, status: 'same' }); return; }
        run(`UPDATE users SET ${Object.keys(changes).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(changes), existing.id);
        summary.updated++;
        rows.push({ ...out, status: 'update', changes: Object.keys(changes).map((k) => k.replace('_id', '').replace('_on', '')) });
      } catch (e) {
        summary.errors++;
        rows.push({ ...out, status: 'error', message: e.message });
      }
    });
    if (commit) {
      run('INSERT INTO audit_log(user_id, action, entity, details) VALUES (?, ?, ?, ?)', actor.id, 'import', 'employees',
        `Employee import: ${summary.created} new, ${summary.updated} updated, ${summary.errors} skipped with errors`);
      db.exec('COMMIT');
    } else db.exec('ROLLBACK');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { committed: commit, summary, rows };
}

// ---------- Queries ----------
const ASSETS_OF = `SELECT a.id, a.tag, a.name, a.serial, a.cost, a.assigned_to, t.name AS type_name,
  (SELECT s.assigned_at FROM asset_assignments s WHERE s.asset_id = a.id AND s.returned_at IS NULL ORDER BY s.id DESC LIMIT 1) AS issued_at
  FROM assets a LEFT JOIN asset_types t ON t.id = a.type_id`;
export const assetsHeldBy = (userIds) => (userIds.length
  ? all(`${ASSETS_OF} WHERE a.assigned_to IN (${userIds.map(() => '?').join(',')}) ORDER BY a.tag`, ...userIds) : []);

export function listEmployees({ q, contract, department, active } = {}) {
  const w = [], p = [];
  if (active === 'inactive') w.push('u.active = 0'); else if (active !== 'all') w.push('u.active = 1');
  if (contract === 'none') w.push('u.contract_id IS NULL');
  else if (contract) { w.push('u.contract_id = ?'); p.push(Number(contract)); }
  if (department) { w.push('u.department_id = ?'); p.push(Number(department)); }
  if (q) { const s = `%${String(q).slice(0, 100)}%`; w.push('(u.name LIKE ? OR u.emp_code LIKE ? OR u.email LIKE ? OR u.location LIKE ?)'); p.push(s, s, s, s); }
  return all(`SELECT u.id, u.emp_code, u.name, u.email, u.phone, u.location, u.active, u.contract_id, c.code AS contract_code, c.name AS contract_name,
      d.name AS department, g.title AS designation,
      (SELECT COUNT(*) FROM assets a WHERE a.assigned_to = u.id) AS asset_count,
      (SELECT IFNULL(SUM(a.cost), 0) FROM assets a WHERE a.assigned_to = u.id) AS asset_value
    FROM users u LEFT JOIN contracts c ON c.id = u.contract_id LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations g ON g.id = u.designation_id
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY u.name LIMIT 10000`, ...p).map((u) => ({ ...u, email: realEmail(u.email) }));
}

export function employeeCard(id) {
  const u = get(`SELECT u.id, u.emp_code, u.name, u.email, u.phone, u.location, u.joined_on, u.active, u.contract_id, c.code AS contract_code, c.name AS contract_name,
      d.name AS department, g.title AS designation, m.name AS manager_name
    FROM users u LEFT JOIN contracts c ON c.id = u.contract_id LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN designations g ON g.id = u.designation_id LEFT JOIN users m ON m.id = u.manager_id WHERE u.id = ?`, id);
  if (!u) return null;
  return { ...u, email: realEmail(u.email), assets: assetsHeldBy([u.id]) };
}

export function listContracts() {
  return all(`SELECT c.*, m.name AS manager_name,
      (SELECT COUNT(*) FROM users u WHERE u.contract_id = c.id AND u.active = 1) AS employee_count,
      (SELECT COUNT(*) FROM assets a JOIN users u ON u.id = a.assigned_to WHERE u.contract_id = c.id) AS asset_count,
      (SELECT IFNULL(SUM(a.cost), 0) FROM assets a JOIN users u ON u.id = a.assigned_to WHERE u.contract_id = c.id) AS asset_value
    FROM contracts c LEFT JOIN users m ON m.id = c.manager_id
    ORDER BY CASE c.status WHEN 'active' THEN 0 WHEN 'upcoming' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END, c.code`);
}

export function contractDetail(id) {
  const c = get('SELECT c.*, m.name AS manager_name FROM contracts c LEFT JOIN users m ON m.id = c.manager_id WHERE c.id = ?', id);
  if (!c) return null;
  const employees = all(`SELECT u.id, u.emp_code, u.name, u.email, u.phone, u.location, u.active, d.name AS department, g.title AS designation
    FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations g ON g.id = u.designation_id
    WHERE u.contract_id = ? ORDER BY u.active DESC, u.name`, id).map((u) => ({ ...u, email: realEmail(u.email) }));
  const assets = assetsHeldBy(employees.map((e) => e.id));
  for (const e of employees) e.assets = assets.filter((a) => a.assigned_to === e.id);
  return { contract: c, employees, totals: { employees: employees.filter((e) => e.active).length, assets: assets.length, value: assets.reduce((s, a) => s + (a.cost || 0), 0) } };
}

export function contractInput(b) {
  const err = (m) => Object.assign(new Error(m), { status: 400 });
  const code = String(b.code || '').trim().toUpperCase();
  const name = String(b.name || '').trim();
  if (!/^[A-Z0-9][A-Z0-9\-_/.]{0,19}$/.test(code)) throw err('Contract code: letters and numbers, up to 20 characters (e.g. C-2041)');
  if (!name) throw err('Give the contract a name');
  const date = (v) => (v ? (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : (() => { throw err('Dates must be valid'); })()) : null);
  const d = {
    code, name: name.slice(0, 160), client: String(b.client || '').trim().slice(0, 160) || null, location: String(b.location || '').trim().slice(0, 120) || null,
    manager_id: Number(b.manager_id) || null, start_date: date(b.start_date), end_date: date(b.end_date),
    status: CONTRACT_STATUSES.includes(b.status) ? b.status : 'active', notes: String(b.notes || '').trim().slice(0, 2000) || null,
  };
  if (d.start_date && d.end_date && d.end_date < d.start_date) throw err('The end date is before the start date');
  return d;
}

export function contractCsv(id) {
  const d = contractDetail(id);
  const rows = [];
  for (const e of d.employees) {
    const base = { contract: d.contract.code, contract_name: d.contract.name, employee_no: e.emp_code, employee: e.name, designation: e.designation, department: e.department, active: e.active ? 'yes' : 'no' };
    if (!e.assets.length) rows.push(base);
    for (const a of e.assets) rows.push({ ...base, asset_tag: a.tag, asset: a.name, type: a.type_name, serial: a.serial, issued: a.issued_at?.slice(0, 10), cost: a.cost });
  }
  return { name: d.contract.code, csv: toCsv(rows, ['contract', 'contract_name', 'employee_no', 'employee', 'designation', 'department', 'active', 'asset_tag', 'asset', 'type', 'serial', 'issued', 'cost']) };
}
export const templateCsv = () => '﻿' + TEMPLATE_HEADERS.join(',') + '\r\n' + ['EMP-1001', 'Example Person', 'example.person@yourcompany.com', '+971 50 000 0000', 'Operations', 'Site Engineer', 'C-2041', 'Dubai', '2026-01-15'].join(',') + '\r\n';
export const now = sqlTime;
