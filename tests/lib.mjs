// Shared helpers for test suites (each suite is run by tests/run.mjs against its own fresh server).
import crypto from 'node:crypto';

let pass = 0, failN = 0;
const out = [];
export function check(label, got, expect) {
  const ok = Array.isArray(expect) ? expect.includes(got) : got === expect;
  ok ? pass++ : failN++;
  out.push(`${ok ? 'PASS' : 'FAIL'}  ${label}  →  ${JSON.stringify(got)}${ok ? '' : `  (expected ${JSON.stringify(expect)})`}`);
  return ok;
}
export const section = (t) => out.push(`\n== ${t}`);
export function report() {
  console.log(out.join('\n'));
  console.log(`\n${pass} passed, ${failN} failed`);
  // Let Node close open connections itself: a hard process.exit() here can trip a libuv assertion on Windows.
  process.exitCode = failN ? 1 : 0;
}

/** HTTP client with a cookie jar. { portal: true } sends the employee-portal header. */
export class Client {
  constructor(base, { portal = false } = {}) { this.base = base; this.portal = portal; this.jar = {}; }
  async call(method, path, body, { raw, portal = this.portal } = {}) {
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(this.base + path, {
      method, redirect: 'manual',
      headers: { 'X-Requested-With': 'ithub', ...(portal ? { 'X-Client': 'portal' } : {}), ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(raw?.headers || {}) },
      body: raw ? raw.body : body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (v) this.jar[k] = v; else delete this.jar[k]; }
    const text = await r.text();
    let data = null; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, headers: r.headers };
  }
}

// Authenticator-app stand-in
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function totp(secret, offset = 0) {
  let b = 0, v = 0; const k = [];
  for (const c of secret.replace(/\s/g, '')) { v = (v << 5) | B32.indexOf(c); b += 5; if (b >= 8) { k.push((v >>> (b - 8)) & 255); b -= 8; } }
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = crypto.createHmac('sha1', Buffer.from(k)).update(m).digest(); const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const recovery = {};
/** Password sign-in that completes 2FA setup (first time) or uses a saved recovery code (later). */
export async function masterLogin(c, email = 'admin@difm.local', password = 'Demo@1234') {
  let r = await c.call('POST', '/api/auth/login', { email, password });
  if (r.data?.mfa === 'required') r = await c.call('POST', '/api/auth/login/mfa', { token: r.data.token, code: recovery[email].pop() });
  if (r.data?.mfaSetupRequired && !r.data?.mustChangePassword) {
    const s = (await c.call('POST', '/api/auth/mfa/setup')).data;
    recovery[email] = (await c.call('POST', '/api/auth/mfa/enable', { code: totp(s.secret) })).data.recoveryCodes;
  }
  return r;
}
