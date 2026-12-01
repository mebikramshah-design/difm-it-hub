// End-to-end two-factor sign-in tests. Usage: node mfa-tests.mjs <baseUrl> <dbPath> <projectDir>
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const [BASE = 'http://localhost:3101', DB, PROJECT] = process.argv.slice(2);
let pass = 0, failN = 0;
const out = [];
const check = (label, got, expect) => {
  const ok = Array.isArray(expect) ? expect.includes(got) : got === expect;
  ok ? pass++ : failN++;
  out.push(`${ok ? 'PASS' : 'FAIL'}  ${label}  →  ${JSON.stringify(got)}${ok ? '' : `  (expected ${JSON.stringify(expect)})`}`);
};
const section = (t) => out.push(`\n== ${t}`);

// Authenticator app stand-in
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32dec = (s) => { let bits = 0, v = 0; const o = []; for (const c of s.replace(/\s/g, '')) { v = (v << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { o.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(o); };
const code = (secret, offset = 0) => {
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(m).digest(); const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
};

class C {
  constructor() { this.cookie = ''; }
  async call(method, path, body) {
    const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ithub', ...(this.cookie ? { Cookie: this.cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc?.startsWith('sid=')) this.cookie = sc.split(';')[0];
    let data = null; try { data = await r.json(); } catch { /* */ }
    return { status: r.status, data, setCookie: !!sc };
  }
  login(email, password = 'Demo@1234') { return this.call('POST', '/api/auth/login', { email, password }); }
}

section('Master must set up 2FA (password sign-in)');
const m1 = new C();
const l = await m1.login('admin@difm.local');
check('login returns session + setup required', `${l.status}/${l.data.mfaSetupRequired}`, '200/true');
check('everything else blocked until set up', (await m1.call('GET', '/api/tickets')).data?.code, 'mfa_setup_required');
check('/me still works and says setup required', (await m1.call('GET', '/api/auth/me')).data.user.mfa_setup_required, true);
const m2 = new C(); await m2.login('admin@difm.local'); // a second session that should be signed out on enable
const setup = (await m1.call('POST', '/api/auth/mfa/setup')).data;
check('setup returns QR + secret', `${setup.qr.startsWith('data:image/svg+xml;base64,')}/${setup.secret.replace(/\s/g, '').length}`, 'true/32');
check('wrong code rejected', (await m1.call('POST', '/api/auth/mfa/enable', { code: '000000' === code(setup.secret) ? '111111' : '000000' })).status, 400);
const en = await m1.call('POST', '/api/auth/mfa/enable', { code: code(setup.secret) });
check('correct code turns 2FA on + 10 recovery codes', `${en.status}/${en.data.recoveryCodes?.length}`, '200/10');
const recovery = en.data.recoveryCodes;
check('pages work now', (await m1.call('GET', '/api/tickets')).status, 200);
check('other sessions were signed out', (await m2.call('GET', '/api/tickets')).status, 401);
const db = new DatabaseSync(DB, { readOnly: true });
const row = db.prepare("SELECT totp_secret FROM users WHERE email = 'admin@difm.local'").get();
check('secret stored encrypted (not readable in database)', `${row.totp_secret.startsWith('v1:')}/${row.totp_secret.includes(setup.secret.replace(/\s/g, ''))}`, 'true/false');
check('recovery codes stored only as hashes', db.prepare('SELECT COUNT(*) n FROM mfa_recovery_codes WHERE code_hash LIKE ?').get(`%${recovery[0]}%`).n, 0);

section('Signing in with 2FA');
const a = new C();
const s1 = await a.login('admin@difm.local');
check('password step returns a challenge, no session cookie', `${s1.data.mfa}/${s1.setCookie}`, 'required/false');
check('cannot use the app with just the password', (await a.call('GET', '/api/tickets')).status, 401);
const bad = await a.call('POST', '/api/auth/login/mfa', { token: s1.data.token, code: '123456' === code(setup.secret, 1) ? '654321' : '123456' });
check('wrong code: rejected with attempts left', `${bad.status}/${/attempts? left/.test(bad.data.error)}`, '401/true');
const nextCode = code(setup.secret, 1); // next 30-second window (allowed for clock drift)
const ok = await a.call('POST', '/api/auth/login/mfa', { token: s1.data.token, code: nextCode });
check('correct code: signed in', `${ok.status}/${ok.setCookie}`, '200/true');
check('app works', (await a.call('GET', '/api/tickets')).status, 200);
check('challenge cannot be reused', (await a.call('POST', '/api/auth/login/mfa', { token: s1.data.token, code: nextCode })).status, 401);
const b = new C();
const s2 = await b.login('admin@difm.local');
check('same code cannot be replayed on a new sign-in', (await b.call('POST', '/api/auth/login/mfa', { token: s2.data.token, code: nextCode })).status, 401);
const rec = await b.call('POST', '/api/auth/login/mfa', { token: s2.data.token, code: recovery[0].toUpperCase() });
check('recovery code works (any case)', `${rec.status}/${rec.data.usedRecovery}/${rec.data.recoveryLeft}`, '200/true/9');
const c = new C();
const s3 = await c.login('admin@difm.local');
check('recovery code works only once', (await c.call('POST', '/api/auth/login/mfa', { token: s3.data.token, code: recovery[0] })).status, 401);
// 1 wrong so far (the reused recovery code); 4 more makes 5
for (let i = 0; i < 3; i++) await c.call('POST', '/api/auth/login/mfa', { token: s3.data.token, code: '999999' });
const fifthWrong = await c.call('POST', '/api/auth/login/mfa', { token: s3.data.token, code: '999998' });
check('5th wrong code ends the sign-in attempt', /sign in again/i.test(fifthWrong.data.error), true);
const after = await c.call('POST', '/api/auth/login/mfa', { token: s3.data.token, code: recovery[1] });
check('…and even a correct code no longer works on it', after.status, 401);
check('made-up challenge token rejected', (await c.call('POST', '/api/auth/login/mfa', { token: 'abc', code: '123456' })).status, 401);

section('Policy and who must use 2FA');
const omar = new C();
const ol = await omar.login('omar.haddad@difm.local');
check('IT Manager not required under default policy', `${ol.data.mfaSetupRequired}/${(await omar.call('GET', '/api/tickets')).status}`, 'false/200');
check('master changes policy to "everyone with IT permissions"', (await a.call('PUT', '/api/security', { policy: 'it' })).status, 200);
check('IT Manager now blocked until set up (existing session)', (await omar.call('GET', '/api/tickets')).data?.code, 'mfa_setup_required');
const emp = new C();
await emp.login('sara.mansoori@difm.local');
check('employee still not required', (await emp.call('GET', '/api/tickets')).status, 200);
const es = (await emp.call('POST', '/api/auth/mfa/setup')).data;
const ee = await emp.call('POST', '/api/auth/mfa/enable', { code: code(es.secret) });
check('employee can opt in', ee.status, 200);
check('employee turning off needs password + code', (await emp.call('POST', '/api/auth/mfa/disable', { password: 'wrong', code: code(es.secret, 1) })).status, 400);
check('employee can turn it off', (await emp.call('POST', '/api/auth/mfa/disable', { password: 'Demo@1234', code: code(es.secret, 1) })).status, 200);
check('master cannot turn off required 2FA', (await a.call('POST', '/api/auth/mfa/disable', { password: 'Demo@1234', code: recovery[2] })).status, 400);
check('new recovery codes need password + code', (await a.call('POST', '/api/auth/mfa/recovery-codes', { password: 'Demo@1234', code: 'nope' })).status, 400);
const rg = await a.call('POST', '/api/auth/mfa/recovery-codes', { password: 'Demo@1234', code: recovery[2] });
check('new recovery codes generated', rg.data.recoveryCodes?.length, 10);
const d = new C(); const s4 = await d.login('admin@difm.local');
check('old recovery codes stop working', (await d.call('POST', '/api/auth/login/mfa', { token: s4.data.token, code: recovery[3] })).status, 401);

section('Admin reset (lost phone) and protections');
const os = (await omar.call('POST', '/api/auth/mfa/setup')).data;
await omar.call('POST', '/api/auth/mfa/enable', { code: code(os.secret) });
const omarId = (await a.call('GET', '/api/users?q=omar')).data[0].id;
const masterId = (await a.call('GET', '/api/users?q=admin@difm')).data[0].id;
check('People list shows 2FA status', (await a.call('GET', '/api/users?q=omar')).data[0].totp_enabled, 1);
check('master resets IT Manager 2FA', (await a.call('PUT', `/api/users/${omarId}`, { reset_mfa: true })).status, 200);
check('…their sessions are signed out', (await omar.call('GET', '/api/tickets')).status, 401);
const o2 = new C();
const ol2 = await o2.login('omar.haddad@difm.local');
check('…next sign-in goes straight to setup', `${ol2.data.mfa}/${ol2.data.mfaSetupRequired}`, 'undefined/true');
check('non-master cannot change policy', (await o2.call('PUT', '/api/security', { policy: 'privileged' })).status, 403);
await a.call('POST', '/api/users', { name: 'Admin Two', email: 'admin2@difm.local', role_id: (await a.call('GET', '/api/roles')).data.find((r) => r.code === 'admin').id, password: 'Admin2Pass1', must_change: false });
const ad2 = new C(); await ad2.login('admin2@difm.local', 'Admin2Pass1');
const a2s = (await ad2.call('POST', '/api/auth/mfa/setup')).data; await ad2.call('POST', '/api/auth/mfa/enable', { code: code(a2s.secret) });
check('audit log records 2FA events', (await a.call('GET', '/api/audit')).data.filter((x) => x.action.startsWith('mfa_')).length >= 4, true);
const tech2 = new C(); await tech2.login('priya.nair@difm.local');
check('a non-Administrator cannot reset the master\'s 2FA', (await tech2.call('PUT', `/api/users/${masterId}`, { reset_mfa: true })).status, 403);

section('Brute-force protection');
let last;
for (let i = 0; i < 10; i++) { const x = new C(); const t = await x.login('admin2@difm.local', 'Admin2Pass1'); last = await x.call('POST', '/api/auth/login/mfa', { token: t.data.token, code: '000001' }); if (last.status === 429) break; }
check('repeated wrong codes from one address get blocked', last.status, 429);

section('Emergency reset from the server console');
const outp = execFileSync('node', ['--disable-warning=ExperimentalWarning', 'scripts/reset-2fa.js', 'admin@difm.local'], { cwd: PROJECT, env: { ...process.env, DB_PATH: DB }, encoding: 'utf8' });
check('console reset works for master', /reset for System Admin \(master account\)/.test(outp), true);
const e = new C();
const el = await e.login('admin@difm.local');
check('master next sign-in: no code asked, setup required', `${el.data.mfa}/${el.data.mfaSetupRequired}`, 'undefined/true');

section('An Administrator resets the master\'s 2FA (lost phone)');
const ms = (await e.call('POST', '/api/auth/mfa/setup')).data;
await e.call('POST', '/api/auth/mfa/enable', { code: code(ms.secret) });
check('master has 2FA again', (await ad2.call('GET', `/api/users/${masterId}`)).data.user.totp_enabled, 1);
check('Administrator resets it', (await ad2.call('PUT', `/api/users/${masterId}`, { reset_mfa: true })).status, 200);
check('…master signed out everywhere', (await e.call('GET', '/api/tickets')).status, 401);
const e2 = await new C().login('admin@difm.local');
check('…next sign-in goes straight to setup', `${e2.data.mfa}/${e2.data.mfaSetupRequired}`, 'undefined/true');
check('…master is still the master', (await ad2.call('GET', `/api/users/${masterId}`)).data.user.is_master, 1);
check('…master gets a security email', (await ad2.call('GET', '/api/email/outbox')).data.some((x) => x.to_addr === 'admin@difm.local' && /two-factor sign-in was reset/.test(x.subject)), true);
check('…recorded in the audit log', (await ad2.call('GET', '/api/audit')).data.some((x) => x.entity === 'user' && x.entity_id === masterId && /two-factor sign-in reset/.test(x.details)), true);

console.log(out.join('\n'));
console.log(`\n${pass} passed, ${failN} failed`);
process.exitCode = failN ? 1 : 0; // no hard exit (libuv assertion on Windows)
