// Microsoft 365 / Entra ID single sign-on (OpenID Connect, authorization code flow + PKCE).
// No extra packages: token signatures are verified with Node's crypto against Microsoft's published keys.
import crypto from 'node:crypto';
import { get, run, sqlTime } from './db.js';
import { hashPassword } from './password.js';
import { employeeRoleId } from './perms.js';

const env = process.env;
const cfg = {
  tenant: env.ENTRA_TENANT_ID?.trim(),
  clientId: env.ENTRA_CLIENT_ID?.trim(),
  secret: env.ENTRA_CLIENT_SECRET?.trim(),
  baseUrl: (env.APP_BASE_URL || `http://localhost:${env.PORT || 3000}`).trim().replace(/\/$/, ''),
  authority: (env.ENTRA_AUTHORITY || 'https://login.microsoftonline.com').trim().replace(/\/$/, ''),
  autoCreate: env.ENTRA_AUTO_CREATE === 'true',
};

export const ssoEnabled = Boolean(cfg.tenant && cfg.clientId && cfg.secret);
// Password sign-in policy: all (default) | admins (break-glass admin accounts only) | off
export const LOCAL_LOGIN = ['all', 'admins', 'off'].includes(env.LOCAL_LOGIN) ? env.LOCAL_LOGIN : 'all';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (ssoEnabled && !GUID.test(cfg.tenant)) {
  console.warn('  ENTRA_TENANT_ID must be the Directory (tenant) ID GUID from the Azure portal. Microsoft sign-in will fail until it is fixed.');
}
if (ssoEnabled) console.log(`  Microsoft 365 sign-in enabled. Redirect URI: ${cfg.baseUrl}/api/auth/entra/callback`);

const redirectUri = `${cfg.baseUrl}/api/auth/entra/callback`;
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64 = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

// ---- Signing keys (cached 6h, refreshed when Microsoft rotates keys) ----
let jwks = { keys: [], at: 0 };
async function signingKey(kid) {
  const stale = Date.now() - jwks.at > 6 * 3600e3;
  if (stale || !jwks.keys.some((k) => k.kid === kid)) {
    const r = await fetch(`${cfg.authority}/${cfg.tenant}/discovery/v2.0/keys`);
    if (!r.ok) throw new Error(`Could not load signing keys (${r.status})`);
    jwks = { keys: (await r.json()).keys || [], at: Date.now() };
  }
  const jwk = jwks.keys.find((k) => k.kid === kid);
  if (!jwk) throw new Error('ID token signed with an unknown key');
  return crypto.createPublicKey({ key: { kty: jwk.kty, n: jwk.n, e: jwk.e }, format: 'jwk' });
}

async function verifyIdToken(token, nonce) {
  const [h, p, s] = String(token || '').split('.');
  if (!h || !p || !s) throw new Error('Malformed ID token');
  const header = fromB64(h);
  if (header.alg !== 'RS256') throw new Error('Unexpected token algorithm');
  const key = await signingKey(header.kid);
  if (!crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) throw new Error('Bad token signature');
  const c = fromB64(p);
  const now = Math.floor(Date.now() / 1000);
  if (c.aud !== cfg.clientId) throw new Error('Token audience mismatch');
  if (String(c.tid).toLowerCase() !== cfg.tenant.toLowerCase()) throw new Error('Token is from another tenant');
  if (c.iss !== `${cfg.authority}/${c.tid}/v2.0`) throw new Error('Token issuer mismatch');
  if (!(c.exp > now - 300)) throw new Error('Token expired');
  if (c.nbf && c.nbf > now + 300) throw new Error('Token not yet valid');
  if (c.nonce !== nonce) throw new Error('Nonce mismatch');
  if (!c.oid) throw new Error('Token has no object ID');
  return c;
}

export function registerSso(app, { createSession, audit, readCookie, secureCookie }) {
  const bindCookie = (res, value, maxAge) =>
    res.append('Set-Cookie', `ssob=${value}; HttpOnly; Path=/api/auth/entra; SameSite=Lax; Max-Age=${maxAge}${secureCookie ? '; Secure' : ''}`);

  // Step 1: send the browser to Microsoft
  app.get('/api/auth/entra/login', (req, res) => {
    if (!ssoEnabled) return res.redirect('/?sso_error=disabled');
    const state = b64url(crypto.randomBytes(24));
    const nonce = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    run("DELETE FROM oauth_states WHERE expires_at < datetime('now')");
    run('INSERT INTO oauth_states(state, nonce, verifier, expires_at) VALUES (?, ?, ?, ?)', state, nonce, verifier, sqlTime(new Date(Date.now() + 10 * 60e3)));
    bindCookie(res, state, 600); // ties the flow to this browser (prevents login CSRF)
    const u = new URL(`${cfg.authority}/${cfg.tenant}/oauth2/v2.0/authorize`);
    u.search = new URLSearchParams({
      client_id: cfg.clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query',
      scope: 'openid profile email', state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
    }).toString();
    res.redirect(u.toString());
  });

  // Step 2: Microsoft sends the browser back with a one-time code
  app.get('/api/auth/entra/callback', async (req, res) => {
    const back = (code) => res.redirect(`/?sso_error=${code}`);
    bindCookie(res, '', 0);
    try {
      if (req.query.error) {
        console.warn('Microsoft sign-in returned an error:', req.query.error, req.query.error_description || '');
        return back(req.query.error === 'access_denied' ? 'denied' : 'provider');
      }
      const state = String(req.query.state || '');
      const code = String(req.query.code || '');
      const row = state ? get("SELECT * FROM oauth_states WHERE state = ? AND expires_at > datetime('now')", state) : null;
      if (row) run('DELETE FROM oauth_states WHERE state = ?', state);
      if (!row || !code || readCookie(req, 'ssob') !== state) return back('expired');

      const tr = await fetch(`${cfg.authority}/${cfg.tenant}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.clientId, client_secret: cfg.secret, grant_type: 'authorization_code',
          code, redirect_uri: redirectUri, code_verifier: row.verifier, scope: 'openid profile email',
        }),
      });
      const tok = await tr.json().catch(() => ({}));
      if (!tr.ok || !tok.id_token) {
        console.warn('Microsoft token exchange failed:', tok.error, tok.error_description || tr.status);
        return back('provider');
      }
      const c = await verifyIdToken(tok.id_token, row.nonce);
      const emails = [...new Set([c.preferred_username, c.email, c.upn].filter(Boolean).map((e) => String(e).toLowerCase()))];

      // Match: already-linked account first, then an unlinked account with the same email/UPN.
      let user = get('SELECT * FROM users WHERE entra_oid = ?', c.oid);
      if (!user && emails.length) {
        const byEmail = get(`SELECT * FROM users WHERE email IN (${emails.map(() => '?').join(', ')})`, ...emails);
        if (byEmail?.entra_oid) return back('conflict'); // email belongs to a different Microsoft account
        if (byEmail) {
          run('UPDATE users SET entra_oid = ? WHERE id = ?', c.oid, byEmail.id);
          audit({ user: byEmail }, 'sso_link', 'user', byEmail.id, 'Linked to Microsoft 365 account');
          user = byEmail;
        }
      }
      if (!user) {
        if (!cfg.autoCreate || !emails[0]) return back('not_registered');
        const { id } = run(
          'INSERT INTO users(name, email, role_id, password_hash, entra_oid, joined_on) VALUES (?, ?, ?, ?, ?, ?)',
          String(c.name || emails[0]).slice(0, 200), emails[0], employeeRoleId(), hashPassword(crypto.randomBytes(32).toString('hex')), c.oid, sqlTime().slice(0, 10),
        );
        user = get('SELECT * FROM users WHERE id = ?', id);
        audit({ user }, 'create', 'user', id, 'Created automatically on first Microsoft 365 sign-in');
      }
      if (!user.active) return back('inactive');
      createSession(req, res, user, 'Microsoft 365');
      res.redirect('/#/dashboard');
    } catch (e) {
      console.warn('Microsoft sign-in failed:', e.message);
      back('failed');
    }
  });
}
