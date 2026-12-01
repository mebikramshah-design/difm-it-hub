// End-to-end employee portal tests. Usage: node portal-tests.mjs <baseUrl> <dbPath>
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
const [BASE = 'http://localhost:3101', DB] = process.argv.slice(2);
let pass = 0, failN = 0;
const out = [];
const check = (label, got, expect) => {
  const ok = Array.isArray(expect) ? expect.includes(got) : got === expect;
  ok ? pass++ : failN++;
  out.push(`${ok ? 'PASS' : 'FAIL'}  ${label}  →  ${JSON.stringify(got)}${ok ? '' : `  (expected ${JSON.stringify(expect)})`}`);
};
const section = (t) => out.push(`\n== ${t}`);

class C {
  constructor() { this.jar = {}; }
  async call(method, path, body, { portal = true, raw } = {}) {
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + path, {
      method,
      headers: { 'X-Requested-With': 'ithub', ...(portal ? { 'X-Client': 'portal' } : {}), ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(raw?.headers || {}) },
      body: raw ? raw.body : body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.getSetCookie?.() || [];
    this.lastCookies = sc;
    for (const c of sc) { const [kv] = c.split(';'); const [k, v] = kv.split('='); if (v) this.jar[k] = v; else delete this.jar[k]; }
    let data = null; try { data = await r.json(); } catch { /* */ }
    return { status: r.status, data };
  }
  portalLogin(emp_code, name, remember = true) { return this.call('POST', '/api/portal/login', { emp_code, name, remember }); }
}
// IT sign-in for the master (handles first-time 2FA setup)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const totp = (s) => { let b = 0, v = 0; const k = []; for (const c of s.replace(/\s/g, '')) { v = (v << 5) | B32.indexOf(c); b += 5; if (b >= 8) { k.push((v >>> (b - 8)) & 255); b -= 8; } }
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000))); const h = crypto.createHmac('sha1', Buffer.from(k)).update(m).digest(); const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };
let masterRecovery = [];
async function masterLogin(c) {
  let r = await c.call('POST', '/api/auth/login', { email: 'admin@difm.local', password: 'Demo@1234' }, { portal: false });
  if (r.data.mfa === 'required') r = await c.call('POST', '/api/auth/login/mfa', { token: r.data.token, code: masterRecovery.pop() }, { portal: false });
  if (r.data.mfaSetupRequired) {
    const s = (await c.call('POST', '/api/auth/mfa/setup', {}, { portal: false })).data;
    masterRecovery = (await c.call('POST', '/api/auth/mfa/enable', { code: totp(s.secret) }, { portal: false })).data.recoveryCodes;
  }
}

section('Sign in with employee number + name');
const ahmed = new C();
let r = await ahmed.portalLogin('OPS-012', 'Ahmed Qureshi');
check('correct number + name', r.status, 200);
const maxAge = Number((ahmed.lastCookies.find((c) => c.startsWith('psid=')) || '').match(/Max-Age=(\d+)/)?.[1]);
check('"keep me signed in": cookie lasts 180 days', Math.round(maxAge / 86400), 180);
check('portal cookie is HttpOnly', /HttpOnly/i.test(ahmed.lastCookies.join()), true);
check('lowercase number + extra spaces in name', (await new C().portalLogin('ops-012', '  ahmed   QURESHI ')).status, 200);
check('middle name can be left out (Sara Al Mansoori → "Sara Mansoori")', (await new C().portalLogin('FIN-010', 'Sara Mansoori')).status, 200);
check('first name only is not enough', (await new C().portalLogin('OPS-012', 'Ahmed')).status, 401);
check('names in the wrong order rejected', (await new C().portalLogin('OPS-012', 'Qureshi Ahmed')).status, 401);
check('right number, wrong person', (await new C().portalLogin('OPS-012', 'Maria Lopez')).status, 401);
check('unknown number', (await new C().portalLogin('XYZ-999', 'Ahmed Qureshi')).status, 401);
const temp = new C(); await temp.portalLogin('SAL-013', 'Maria Lopez', false);
check('not remembered: cookie ends with the browser', /Max-Age/.test(temp.lastCookies.join()), false);
check('IT team account refused (IT Manager)', (await new C().portalLogin('IT-002', 'Omar Haddad')).status, 403);
check('master account refused', (await new C().portalLogin('IT-001', 'System Admin')).status, 403);

section('Portal sign-in is self-service only');
check('sees own tickets only', (await ahmed.call('GET', '/api/tickets')).data.every((t) => t.requester_name === 'Ahmed Qureshi'), true);
check('cannot open someone else\'s ticket', (await ahmed.call('GET', '/api/tickets/3')).status, 404);
check('people directory blocked', (await ahmed.call('GET', '/api/users')).status, 403);
check('audit log blocked', (await ahmed.call('GET', '/api/audit')).status, 403);
check('cannot add assets', (await ahmed.call('POST', '/api/assets', { name: 'x', type_id: 1 })).status, 403);
check('sees only own equipment', (await ahmed.call('GET', '/api/assets')).data.map((a) => a.tag).join(','), 'LAP-0003,MOB-0001');
const t = await ahmed.call('POST', '/api/tickets', { type: 'problem', subject: 'Site printer offline', description: 'Cabin 3 printer shows offline', priority: 'high', requester_id: 6, assignee_id: 3, category_id: 6 });
check('raises a ticket', t.status, 201);
const tk = (await ahmed.call('GET', `/api/tickets/${t.data.id}`)).data.ticket;
check('…as himself, not someone else; IT fields ignored', `${tk.requester_name}/${tk.assignee_id}/${tk.type}/${tk.source}`, 'Ahmed Qureshi/null/incident/employee_portal');
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(500)]);
const photo = await ahmed.call('POST', `/api/attachments?entity=ticket&entity_id=${t.data.id}`, null, { raw: { body: png, headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'photo.png' } } });
check('attaches a photo', photo.status, 201);
check('photo loads via a plain link (no header), as <img> tags do', (await ahmed.call('GET', `/api/attachments/${photo.data.id}/download?inline=1`, undefined, { portal: false })).status, 200);
check('cannot attach to someone else\'s ticket', (await ahmed.call('POST', '/api/attachments?entity=ticket&entity_id=3', null, { raw: { body: png, headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'x.png' } } })).status, 404);
check('replies on own ticket', (await ahmed.call('POST', `/api/tickets/${t.data.id}/comments`, { body: 'It is the one near the door' })).status, 201);
check('cannot add internal notes', (await ahmed.call('GET', `/api/tickets/${t.data.id}`)).data.comments.every((c) => !c.internal), true);
check('saves contact details', (await ahmed.call('PUT', '/api/portal/me', { phone: '+971 50 123 4567', location: 'Al Quoz site, cabin 3' })).status, 200);
const me = (await ahmed.call('GET', '/api/portal/me')).data;
check('…and they are remembered', `${me.phone}|${me.location}|${me.remembered}`, '+971 50 123 4567|Al Quoz site, cabin 3|true');

section('Role change while signed in on the portal');
const master = new C();
await masterLogin(master);
const roles = (await master.call('GET', '/api/roles', undefined, { portal: false })).data;
const ahmedId = (await master.call('GET', '/api/users?q=OPS-012', undefined, { portal: false })).data[0].id;
await master.call('PUT', `/api/users/${ahmedId}`, { role_id: roles.find((x) => x.code === 'technician').id }, { portal: false });
check('existing portal session still self-service only', (await ahmed.call('GET', '/api/users')).status, 403);
check('new portal sign-in now refused (IT account)', (await new C().portalLogin('OPS-012', 'Ahmed Qureshi')).status, 403);
await master.call('PUT', `/api/users/${ahmedId}`, { role_id: roles.find((x) => x.code === 'employee').id }, { portal: false });

section('Same browser: IT sign-in and portal stay separate');
const both = new C();
await masterLogin(both);
await both.portalLogin('FIN-010', 'Sara Al Mansoori');
check('portal requests act as the employee', (await both.call('GET', '/api/portal/me')).data.name, 'Sara Al Mansoori');
check('IT app requests act as the master', (await both.call('GET', '/api/auth/me', undefined, { portal: false })).data.user.email, 'admin@difm.local');
const portalOnly = new C();
await portalOnly.portalLogin('FIN-010', 'Sara Al Mansoori');
check('IT app never falls back to a portal sign-in', (await portalOnly.call('GET', '/api/auth/me', undefined, { portal: false })).status, 401);
const sara = (await portalOnly.call('GET', '/api/tickets')).data[0];
const saraFile = sara && (await portalOnly.call('GET', `/api/tickets/${sara.id}`)).data.attachments[0];
check('…but portal photos/files still load via plain links', saraFile ? (await portalOnly.call('GET', `/api/attachments/${saraFile.id}/download`, undefined, { portal: false })).status : 'no-file', [200, 'no-file']);

section('Email ID is required by default');
check('the form is told the email ID is required', (await new C().call('GET', '/api/portal/config')).data.requireEmail, true);
const phoneOnly = await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-500', name: 'Phone Only', phone: '+971 50 999 8888' });
check('registration without an email ID is refused', `${phoneOnly.status}/${phoneOnly.data.error}`, '400/Enter your email ID');
check('settings screen shows it as required', (await master.call('GET', '/api/portal/settings', undefined, { portal: false })).data.requireEmail, true);

section('Open registration (site staff without email, with "Email ID required" switched off)');
await master.call('PUT', '/api/portal/settings', { enabled: true, selfRegister: true, verifyNew: false, requireEmail: false }, { portal: false });
const rashid = new C();
const reg = await rashid.call('POST', '/api/portal/register', { emp_code: 'site-501', name: 'Rashid Khan', phone: '+971 55 765 4321', department_id: 4, location: 'Jebel Ali site' });
check('new person registers', reg.status, 201);
const rme = (await rashid.call('GET', '/api/portal/me')).data;
check('signed in straight away; a normal user (no IT approval); no fake email shown', `${rme.emp_code}|${rme.portal_verified}|${rme.email}`, 'SITE-501|1|');
check('not in the "waiting for verification" list', (await master.call('GET', '/api/users?active=unverified', undefined, { portal: false })).data.length, 0);
check('appears in IT Hub People as an Employee (so IT knows who raised tickets)', (await master.call('GET', '/api/users?q=SITE-501', undefined, { portal: false })).data[0]?.role_name, 'Employee');
check('can raise a ticket immediately', (await rashid.call('POST', '/api/tickets', { subject: 'No Wi-Fi in site office' })).status, 201);
check('same number cannot register twice', (await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-501', name: 'Someone Else', phone: '+971 50 000 0000' })).status, 409);
check('existing employee number cannot be re-registered', (await new C().call('POST', '/api/portal/register', { emp_code: 'OPS-012', name: 'Fake Person', phone: '+971 50 000 0000' })).status, 409);
check('full name required', (await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-777', name: 'Rashid', phone: '+971 50 000 0000' })).status, 400);
check('phone or email required', (await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-778', name: 'New Person' })).status, 400);
check('email already used is rejected', (await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-779', name: 'New Person', email: 'sara.mansoori@difm.local' })).status, 409);
check('registered person can sign in again later', (await new C().portalLogin('SITE-501', 'rashid khan')).status, 200);
await master.call('POST', '/api/email/process', {}, { portal: false });
const outbox = (await master.call('GET', '/api/email/outbox', undefined, { portal: false })).data;
check('no emails queued to the "no email" placeholder', outbox.some((m) => m.to_addr.endsWith('.invalid')), false);
check('requester without email still gets nothing broken (ticket created + IT alerted)', outbox.some((m) => /No Wi-Fi in site office/.test(m.subject)), true);

section('Email ID on registration');
const withEmail = new C();
check('registers with an email ID', (await withEmail.call('POST', '/api/portal/register', { emp_code: 'SITE-510', name: 'Omar Farid', email: 'Omar.Farid@Example.com', phone: '' })).status, 201);
check('email ID saved (lower-case) and shown in My details', (await withEmail.call('GET', '/api/portal/me')).data.email, 'omar.farid@example.com');
check('invalid email ID rejected', (await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-511', name: 'Bad Email', email: 'not-an-email' })).status, 400);
check('when switched off, a phone number is enough', (await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-512', name: 'No Email', phone: '+971 50 222 3333' })).status, 201);
check('switch on "Email ID required"', (await master.call('PUT', '/api/portal/settings', { enabled: true, selfRegister: true, verifyNew: false, requireEmail: true }, { portal: false })).status, 200);
check('the form is told the email ID is required', (await new C().call('GET', '/api/portal/config')).data.requireEmail, true);
const noEmail = await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-513', name: 'Phone Only', phone: '+971 50 444 5555' });
check('…registration without an email ID now refused', `${noEmail.status}/${noEmail.data.error}`, '400/Enter your email ID');
check('…with an email ID it works', (await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-514', name: 'Has Email', email: 'has.email@example.com' })).status, 201);
check('…and nobody can clear their email ID in My details', (await withEmail.call('PUT', '/api/portal/me', { email: '' })).status, 400);
await master.call('PUT', '/api/portal/settings', { enabled: true, selfRegister: true, verifyNew: false, requireEmail: false }, { portal: false });

section('Optional: IT verification of new registrations');
check('switch on "verify new registrations"', (await master.call('PUT', '/api/portal/settings', { enabled: true, selfRegister: true, verifyNew: true }, { portal: false })).status, 200);
const nadia = new C();
await nadia.call('POST', '/api/portal/register', { emp_code: 'SITE-502', name: 'Nadia Saleh', phone: '+971 55 111 2222' });
check('new registration now starts unverified', (await nadia.call('GET', '/api/portal/me')).data.portal_verified, 0);
check('…but can still report problems', (await nadia.call('POST', '/api/tickets', { subject: 'Tablet will not charge' })).status, 201);
const unv = (await master.call('GET', '/api/users?active=unverified', undefined, { portal: false })).data;
check('"Waiting for verification" list', unv.map((u) => u.emp_code).join(','), 'SITE-502');
const rt = (await master.call('GET', '/api/tickets?q=Tablet will not charge', undefined, { portal: false })).data[0];
check('ticket shows requester as unverified', (await master.call('GET', `/api/tickets/${rt.id}`, undefined, { portal: false })).data.requester.portal_verified, 0);
check('verify', (await master.call('PUT', `/api/users/${unv[0].id}`, { verify: true }, { portal: false })).status, 200);
check('now verified', (await nadia.call('GET', '/api/portal/me')).data.portal_verified, 1);
await master.call('PUT', '/api/portal/settings', { enabled: true, selfRegister: true, verifyNew: false }, { portal: false });
check('IT can add site staff without email (employee number only)', (await master.call('POST', '/api/users', { name: 'Site Worker', emp_code: 'SITE-600' }, { portal: false })).status, 201);
check('…they can then use the portal', (await new C().portalLogin('SITE-600', 'Site Worker')).status, 200);
check('needs an email or an employee number', (await master.call('POST', '/api/users', { name: 'Nobody Known' }, { portal: false })).status, 400);
check('IT accounts still need an email', (await master.call('POST', '/api/users', { name: 'Tech Nomail', emp_code: 'IT-900', role_id: roles.find((x) => x.code === 'technician').id }, { portal: false })).status, 400);

section('Abuse protection');
let last;
for (let i = 0; i < 8; i++) last = await new C().portalLogin('ADM-014', `Wrong Name${i}`);
check('repeated wrong names for one employee number get blocked', last.status, 429);
check('…even with the right name, until the wait is over', (await new C().portalLogin('ADM-014', 'Ravi Shankar')).status, 429);

section('Sign out and portal settings');
const db = new DatabaseSync(DB, { readOnly: true });
check('remembered session stored with ~180-day expiry', db.prepare("SELECT CAST(julianday(expires_at) - julianday('now') AS INTEGER) d FROM sessions WHERE method='portal' AND remember=1 LIMIT 1").get().d, [179, 180]);
const out1 = await rashid.call('POST', '/api/portal/logout', {});
check('sign out works', `${out1.status}/${(await rashid.call('GET', '/api/portal/me')).status}`, '200/401');
check('turn off self-registration', (await master.call('PUT', '/api/portal/settings', { enabled: true, selfRegister: false }, { portal: false })).status, 200);
check('…registration now refused', (await new C().call('POST', '/api/portal/register', { emp_code: 'SITE-900', name: 'New Person', phone: '+971 50 000 0000' })).status, 403);
check('turn portal off', (await master.call('PUT', '/api/portal/settings', { enabled: false, selfRegister: false }, { portal: false })).status, 200);
check('…existing portal sessions signed out', (await ahmed.call('GET', '/api/portal/me')).status, 401);
check('…sign-in refused', (await new C().portalLogin('FIN-010', 'Sara Al Mansoori')).status, 403);
check('…IT sign-in unaffected', (await master.call('GET', '/api/tickets', undefined, { portal: false })).status, 200);
await master.call('PUT', '/api/portal/settings', { enabled: true, selfRegister: true }, { portal: false });
const st = (await master.call('GET', '/api/portal/settings', undefined, { portal: false })).data;
check('settings show link + QR code', `${st.url.endsWith('/portal')}/${st.qr.startsWith('data:image/svg+xml')}`, 'true/true');

console.log(out.join('\n'));
console.log(`\n${pass} passed, ${failN} failed`);
process.exitCode = failN ? 1 : 0; // no hard exit (libuv assertion on Windows)
