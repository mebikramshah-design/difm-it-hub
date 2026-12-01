// End-to-end permission tests against a running test copy (default http://localhost:3101).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const BASE = process.argv[2] || 'http://localhost:3101';
let pass = 0, failN = 0;
const results = [];

class Client {
  constructor(name) { this.name = name; this.cookie = ''; }
  async call(method, path, body) {
    const r = await fetch(BASE + path, {
      method, redirect: 'manual',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ithub', ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get('set-cookie');
    if (sc && sc.startsWith('sid=')) this.cookie = sc.split(';')[0];
    let data = null; try { data = await r.json(); } catch { /* not json */ }
    return { status: r.status, data };
  }
  // Signs in like a real person: completes 2FA setup when required, and uses a saved recovery code when 2FA is on.
  async login(email, password = 'Demo@1234') {
    let r = await this.call('POST', '/api/auth/login', { email, password });
    if (r.data?.mfa === 'required') {
      r = await this.call('POST', '/api/auth/login/mfa', { token: r.data.token, code: RECOVERY[email].pop() });
    }
    if (r.data?.mfaSetupRequired && !r.data?.mustChangePassword) {
      const s = (await this.call('POST', '/api/auth/mfa/setup')).data;
      const e = await this.call('POST', '/api/auth/mfa/enable', { code: totp(s.secret) });
      RECOVERY[email] = e.data.recoveryCodes;
    }
    return r;
  }
}
const RECOVERY = {};
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function totp(secret) {
  let bits = 0, v = 0; const k = [];
  for (const c of secret.replace(/\s/g, '')) { v = (v << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { k.push((v >>> (bits - 8)) & 255); bits -= 8; } }
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = require('node:crypto').createHmac('sha1', Buffer.from(k)).update(m).digest(); const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
function check(label, got, expect) {
  const ok = Array.isArray(expect) ? expect.includes(got) : got === expect;
  ok ? pass++ : failN++;
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${label}  →  ${got}${ok ? '' : `  (expected ${expect})`}`);
}
const section = (t) => results.push(`\n== ${t}`);

const master = new Client('master');
await master.login('admin@difm.local');
const roles = (await master.call('GET', '/api/roles')).data;
const roleId = (code) => roles.find((r) => r.code === code).id;
// Look-ups use a fresh list (users are created during the run); a separate master session that isn't transferred
const lookup = new Client('lookup');
await lookup.login('admin@difm.local');
const userIds = {};
const refreshIds = async () => { for (const u of (await lookup.call('GET', '/api/users?active=all')).data || []) userIds[u.email] = u.id; };
await refreshIds();
const uid = (email) => userIds[email];

section('Master builds a limited role and a user for the IT team');
const lead = await master.call('POST', '/api/roles', { name: 'Helpdesk Lead', description: 'Runs the service desk and onboards staff', permissions: ['tickets.manage', 'people.manage', 'reports.view'] });
check('create custom role "Helpdesk Lead"', lead.status, 201);
const leadRole = (await master.call('GET', '/api/roles')).data.find((r) => r.id === lead.data.id);
check('implied permissions added automatically (tickets.view_all, people.view)', ['tickets.view_all', 'people.view'].every((p) => leadRole.permissions.includes(p)), true);
const newUser = await master.call('POST', '/api/users', { name: 'Hana Lead', email: 'hana.lead@difm.local', role_id: lead.data.id, password: 'TempPass123', must_change: true, send_welcome: true });
check('create user with temporary password', newUser.status, 201);

section('First sign-in with temporary password');
const hana = new Client('hana');
const l1 = await hana.login('hana.lead@difm.local', 'TempPass123');
check('login succeeds and says password change needed', `${l1.status}/${l1.data?.mustChangePassword}`, '200/true');
check('other pages blocked until password changed', (await hana.call('GET', '/api/tickets')).data?.code, 'password_change_required');
check('cannot reuse the same password', (await hana.call('POST', '/api/auth/password', { current: 'TempPass123', next: 'TempPass123' })).status, 400);
check('sets own password', (await hana.call('POST', '/api/auth/password', { current: 'TempPass123', next: 'HanaOwnPass9' })).status, 200);
// Her role can manage users (administrator-level), so 2FA setup comes next
check('then 2FA setup is required (admin-level role)', (await hana.call('GET', '/api/tickets')).data?.code, 'mfa_setup_required');
const hs = (await hana.call('POST', '/api/auth/mfa/setup')).data;
RECOVERY['hana.lead@difm.local'] = (await hana.call('POST', '/api/auth/mfa/enable', { code: totp(hs.secret) })).data.recoveryCodes;
check('pages work after 2FA is set up', (await hana.call('GET', '/api/tickets')).status, 200);

section('Helpdesk Lead: only what the role allows');
check('sees all tickets', (await hana.call('GET', '/api/tickets')).data.length > 1, true);
check('asset inventory hidden (only own equipment)', (await hana.call('GET', '/api/assets')).data.length, 0);
check('cannot open someone else\'s asset', (await hana.call('GET', '/api/assets/1')).status, 404);
check('cannot add asset', (await hana.call('POST', '/api/assets', { name: 'x', type_id: 1 })).status, 403);
check('cannot view projects', (await hana.call('GET', '/api/projects')).status, 403);
check('cannot view audit log', (await hana.call('GET', '/api/audit')).status, 403);
check('cannot change email settings', (await hana.call('GET', '/api/email/status')).status, 403);
check('cannot change SLA', (await hana.call('PUT', '/api/sla/low', { response_hours: 1, resolve_hours: 2 })).status, 403);
check('cannot create roles', (await hana.call('POST', '/api/roles', { name: 'Sneaky', permissions: ['audit.view'] })).status, 403);
check('cannot export CSV', (await hana.call('GET', '/api/export/tickets.csv')).status, 403);
check('can view reports', (await hana.call('GET', '/api/reports')).status, 200);
const srch = (await hana.call('GET', '/api/search?q=a')).data;
check('search: tickets + people yes, assets no', `${!!srch.tickets}/${!!srch.users}/${srch.assets === null}`, 'true/true/true');

section('No privilege escalation by the Helpdesk Lead');
check('can create an Employee', (await hana.call('POST', '/api/users', { name: 'New Staff', email: 'new.staff@difm.local', role_id: roleId('employee'), password: 'Welcome123' })).status, 201);
check('cannot create a Technician (has asset permissions she lacks)', (await hana.call('POST', '/api/users', { name: 'X', email: 'x1@difm.local', role_id: roleId('technician'), password: 'Welcome123' })).status, 403);
check('cannot create an Administrator', (await hana.call('POST', '/api/users', { name: 'X', email: 'x2@difm.local', role_id: roleId('admin'), password: 'Welcome123' })).status, 403);
check('can create someone with her own role', (await hana.call('POST', '/api/users', { name: 'Deputy', email: 'deputy@difm.local', role_id: lead.data.id, password: 'Welcome123' })).status, 201);
check('cannot promote an employee to Administrator', (await hana.call('PUT', `/api/users/${uid('james.carter@difm.local')}`, { role_id: roleId('admin') })).status, 403);
check('cannot edit IT Manager (more access than her)', (await hana.call('PUT', `/api/users/${uid('omar.haddad@difm.local')}`, { phone: '1' })).status, 403);
check('cannot reset IT Manager password', (await hana.call('PUT', `/api/users/${uid('omar.haddad@difm.local')}`, { password: 'Hacked1234' })).status, 403);
check('cannot touch master account', (await hana.call('PUT', `/api/users/${uid('admin@difm.local')}`, { password: 'Hacked1234' })).status, 403);
check('cannot change her own role', (await hana.call('PUT', `/api/users/${newUser.data.id}`, { role_id: roleId('admin') })).status, 400);
check('cannot deactivate herself', (await hana.call('PUT', `/api/users/${newUser.data.id}`, { active: false })).status, 400);
check('can reset an employee\'s password', (await hana.call('PUT', `/api/users/${uid('james.carter@difm.local')}`, { password: 'Reset12345' })).status, 200);
const james = new Client('james');
check('…employee must then choose a new password', (await james.login('james.carter@difm.local', 'Reset12345')).data?.mustChangePassword, true);

section('Administrator (not master) vs the master account');
check('master creates a second Administrator', (await master.call('POST', '/api/users', { name: 'Second Admin', email: 'admin2@difm.local', role_id: roleId('admin'), password: 'Admin2Pass1', must_change: false })).status, 201);
await refreshIds();
const admin2 = new Client('admin2');
await admin2.login('admin2@difm.local', 'Admin2Pass1');
check('admin2 can manage roles', (await admin2.call('GET', '/api/roles')).status, 200);
const masterId = uid('admin@difm.local');
check('admin2 (Administrator) can edit the master\'s profile', (await admin2.call('PUT', `/api/users/${masterId}`, { phone: '+971 4 000 0000', location: 'HQ' })).status, 200);
check('…saved', (await master.call('GET', `/api/users/${masterId}`)).data.user.phone, '+971 4 000 0000');
check('…but cannot change the master\'s role (ignored)', (await admin2.call('PUT', `/api/users/${masterId}`, { role_id: roleId('employee') })).status === 200 && (await master.call('GET', '/api/auth/me')).data.user.is_master === 1, true);
check('admin2 cannot deactivate master', (await admin2.call('PUT', `/api/users/${masterId}`, { active: false })).status, 400);
check('admin2 may reset the master\'s 2FA (lost phone)', (await admin2.call('PUT', `/api/users/${masterId}`, { reset_mfa: true })).status, 200);
check('a Helpdesk Lead cannot', (await hana.call('PUT', `/api/users/${masterId}`, { reset_mfa: true })).status, 403);
check('admin2 can reset the master\'s password', (await admin2.call('PUT', `/api/users/${masterId}`, { password: 'NewMaster123', must_change: false })).status, 200);
check('…the master is signed out everywhere', (await master.call('GET', '/api/auth/me')).status, 401);
check('…and the new password works', (await master.login('admin@difm.local', 'NewMaster123')).status, 200);
check('…the master gets a security email', (await master.call('GET', '/api/email/outbox')).data.some((e) => e.to_addr === 'admin@difm.local' && /password was reset/.test(e.subject)), true);
await master.call('PUT', `/api/users/${masterId}`, { password: 'Demo@1234' }); // own password back (for the rest of the run)
check('an Administrator can reset another IT user\'s password', (await admin2.call('PUT', `/api/users/${uid('hana.lead@difm.local')}`, { password: 'HanaReset123' })).status, 200);
check('admin2 cannot take master', (await admin2.call('POST', `/api/users/${uid('admin2@difm.local')}/make-master`, { password: 'Admin2Pass1' })).status, 403);
check('built-in Administrator role is locked', (await admin2.call('PUT', `/api/roles/${roleId('admin')}`, { name: 'Administrator', permissions: [] })).status, 403);
check('built-in Employee role cannot be deleted', (await admin2.call('DELETE', `/api/roles/${roleId('employee')}`)).status, 403);
check('role in use cannot be deleted', (await admin2.call('DELETE', `/api/roles/${lead.data.id}`)).status, 409);
check('master cannot deactivate itself', (await master.call('PUT', `/api/users/${uid('admin@difm.local')}`, { active: false })).status, 400);

section('Role manager cannot grant what they do not have');
const ra = await master.call('POST', '/api/roles', { name: 'Access Admin', permissions: ['roles.manage', 'people.manage'] });
await master.call('POST', '/api/users', { name: 'Access Admin', email: 'access@difm.local', role_id: ra.data.id, password: 'AccessPass1', must_change: false });
const acc = new Client('access');
await acc.login('access@difm.local', 'AccessPass1');
check('cannot create role with audit.view', (await acc.call('POST', '/api/roles', { name: 'Auditor', permissions: ['audit.view'] })).status, 403);
check('cannot add audit.view to own role', (await acc.call('PUT', `/api/roles/${ra.data.id}`, { name: 'Access Admin', permissions: ['roles.manage', 'people.manage', 'audit.view'] })).status, 403);
check('cannot remove own roles.manage (self lock-out)', (await acc.call('PUT', `/api/roles/${ra.data.id}`, { name: 'Access Admin', permissions: ['people.manage'] })).status, 400);
check('cannot edit Helpdesk Lead role (has ticket perms they lack)', (await acc.call('PUT', `/api/roles/${lead.data.id}`, { name: 'HL', permissions: [] })).status, 403);
check('can create a role within own permissions', (await acc.call('POST', '/api/roles', { name: 'Directory Viewer', permissions: ['people.view'] })).status, 201);

section('Other roles');
const coord = new Client('coord');
await master.call('POST', '/api/users', { name: 'Asset Coord', email: 'coord@difm.local', role_id: roleId('assets'), password: 'CoordPass1', must_change: false });
await coord.login('coord@difm.local', 'CoordPass1');
const dash = (await coord.call('GET', '/api/dashboard')).data;
check('Asset Coordinator dashboard: assets only', `${dash.sections.tickets}/${dash.sections.assets}/${'open' in dash.kpi}`, 'false/true/false');
check('Asset Coordinator sees only own tickets', (await coord.call('GET', '/api/tickets')).data.length, 0);
check('Asset Coordinator can issue equipment', (await coord.call('POST', '/api/assets/4/assign', { user_id: uid('sara.mansoori@difm.local') })).status, 200);
const omar = new Client('omar');
await omar.login('omar.haddad@difm.local');
check('IT Manager cannot create users', (await omar.call('POST', '/api/users', { name: 'X', email: 'x3@difm.local', password: 'Welcome123' })).status, 403);
check('IT Manager can export tickets', (await omar.call('GET', '/api/export/tickets.csv')).status, 200);
check('cannot assign a ticket to an employee', (await omar.call('PATCH', '/api/tickets/1', { assignee_id: uid('sara.mansoori@difm.local') })).status, 400);
const emp = new Client('sara');
await emp.login('sara.mansoori@difm.local');
check('Employee cannot list people', (await emp.call('GET', '/api/users')).status, 403);
check('Employee meta has no role list', (await emp.call('GET', '/api/meta')).data.roles.length, 0);

section('Master transfer');
check('wrong password rejected', (await master.call('POST', `/api/users/${uid('admin2@difm.local')}/make-master`, { password: 'nope' })).status, 400);
check('transfer to admin2', (await master.call('POST', `/api/users/${uid('admin2@difm.local')}/make-master`, { password: 'Demo@1234' })).status, 200);
const me1 = (await master.call('GET', '/api/auth/me')).data.user;
check('old master is now Administrator', `${me1.is_master}/${me1.role_name}`, '0/Administrator');
check('old master (now Administrator) can still edit the new master\'s details', (await master.call('PUT', `/api/users/${uid('admin2@difm.local')}`, { phone: '+971 50 000 0002' })).status, 200);
check('…but cannot take back master', (await master.call('POST', `/api/users/${uid('admin@difm.local')}/make-master`, { password: 'Demo@1234' })).status, 403);
check('new master is master', (await admin2.call('GET', '/api/auth/me')).data.user.is_master, 1);
const audit = (await admin2.call('GET', '/api/audit')).data;
check('audit log records the transfer', audit.some((a) => a.action === 'master_transfer'), true);

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${failN} failed`);
process.exitCode = failN ? 1 : 0; // no hard exit (libuv assertion on Windows)
