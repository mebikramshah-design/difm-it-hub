// Two-factor sign-in (TOTP, RFC 6238) with authenticator apps, recovery codes and the 2FA policy.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import qrcode from 'qrcode-generator';
import { DB_PATH, all, get, run, tx, sqlTime, getSetting } from './db.js';
import { permsOf } from './perms.js';

const ISSUER = 'DIFM IT Hub';
const STEP = 30; // seconds per code
const CHALLENGE_MINUTES = 5;
const MAX_CODE_ATTEMPTS = 5;

// ---------- Secret encryption (AES-256-GCM) ----------
// Key: APP_SECRET env var (recommended in production, e.g. from Azure Key Vault), otherwise a random key file
// created next to the database on first use. Either way the TOTP secrets in the database are useless on their own.
function loadKey() {
  if (process.env.APP_SECRET) return crypto.createHash('sha256').update(process.env.APP_SECRET).digest();
  const file = path.join(path.dirname(DB_PATH), 'app.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  return crypto.createHash('sha256').update(fs.readFileSync(file, 'utf8').trim()).digest();
}
const KEY = loadKey();
/** Short HMAC signature for signed links (e.g. satisfaction surveys), using the same secret key. */
export const sign = (data) => crypto.createHmac('sha256', KEY).update(`sig:${data}`).digest('base64url').slice(0, 32);
export const verifySig = (data, sig) => {
  const good = Buffer.from(sign(data));
  const given = Buffer.from(String(sig || ''));
  return good.length === given.length && crypto.timingSafeEqual(good, given);
};
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}
function decrypt(blob) {
  const [v, iv, tag, ct] = String(blob).split(':');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

// ---------- TOTP ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function hotp(secretB32, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const currentStep = (t = Date.now()) => Math.floor(t / 1000 / STEP);
/** Returns the matching time step (allowing ±1 step of clock drift), or null. Steps at or before lastStep are rejected (no replay). */
export function verifyTotp(secretB32, code, lastStep = 0) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = currentStep();
  for (const step of [now - 1, now, now + 1]) {
    if (step <= (lastStep || 0)) continue;
    if (crypto.timingSafeEqual(Buffer.from(hotp(secretB32, step)), Buffer.from(c))) return step;
  }
  return null;
}

// ---------- Policy ----------
export const POLICIES = {
  privileged: 'Master account and administrators (recommended minimum)',
  it: 'Everyone with any IT permission',
  all: 'Everyone, including employees',
};
// Permissions that make an account an "administrator" for 2FA purposes
export const PRIVILEGED = ['people.manage', 'roles.manage', 'settings.servicedesk', 'settings.email', 'audit.view'];
export const mfaPolicy = () => (POLICIES[getSetting('security.mfa_required')] ? getSetting('security.mfa_required') : 'privileged');
/** REVIEW_MODE=1: a shared demo copy for reviewers. Nobody is forced into 2FA (shared demo logins would lock each other out). */
export const REVIEW_MODE = process.env.REVIEW_MODE === '1';

/** Must this person use 2FA when signing in with a password? The master always must (except in a review copy). */
export function requiresMfa(user) {
  if (!user || REVIEW_MODE) return false;
  if (user.is_master) return true;
  const p = mfaPolicy();
  if (p === 'all') return true;
  const perms = permsOf(user);
  if (p === 'it') return perms.length > 0;
  return PRIVILEGED.some((k) => perms.includes(k));
}

// ---------- Enrolment ----------
export function startSetup(user) {
  const secret = base32Encode(crypto.randomBytes(20));
  run('UPDATE users SET totp_pending = ? WHERE id = ?', encrypt(secret), user.id);
  const label = encodeURIComponent(`${ISSUER}:${user.email}`);
  const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=6&period=${STEP}`;
  const q = qrcode(0, 'M');
  q.addData(uri);
  q.make();
  const svg = q.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
  return { secret: secret.replace(/(.{4})/g, '$1 ').trim(), qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` };
}

const normRecovery = (c) => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const hashRecovery = (c) => crypto.createHash('sha256').update(normRecovery(c)).digest('hex');
function newRecoveryCodes(userId) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const codes = Array.from({ length: 10 }, () => {
    const raw = Array.from(crypto.randomBytes(8), (b) => alphabet[b % alphabet.length]).join('');
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
  tx(() => {
    run('DELETE FROM mfa_recovery_codes WHERE user_id = ?', userId);
    for (const c of codes) run('INSERT INTO mfa_recovery_codes(user_id, code_hash) VALUES (?, ?)', userId, hashRecovery(c));
  });
  return codes;
}

/** Confirm setup with a code from the app. Returns the recovery codes (shown once). */
export function finishSetup(userId, code) {
  const u = get('SELECT totp_pending FROM users WHERE id = ?', userId);
  if (!u?.totp_pending) throw new Error('Start the setup again');
  const secret = decrypt(u.totp_pending);
  const step = verifyTotp(secret, code);
  if (step === null) throw new Error('That code is not correct. Check the time on your phone is set automatically, and try the newest code.');
  run('UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_enabled = 1, totp_last_step = ?, totp_enabled_at = ? WHERE id = ?',
    encrypt(secret), step, sqlTime(), userId);
  return newRecoveryCodes(userId);
}

/** Check a 6-digit code or a recovery code for a user with 2FA on. Returns 'totp' | 'recovery' | null. */
export function checkSecondFactor(userId, code) {
  const u = get('SELECT totp_secret, totp_last_step, totp_enabled FROM users WHERE id = ?', userId);
  if (!u?.totp_enabled || !u.totp_secret) return null;
  const c = String(code || '').trim();
  if (/^\d{3}\s?\d{3}$/.test(c)) {
    const step = verifyTotp(decrypt(u.totp_secret), c, u.totp_last_step);
    if (step === null) return null;
    run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, userId);
    return 'totp';
  }
  const row = get('SELECT id FROM mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL', userId, hashRecovery(c));
  if (!row) return null;
  run('UPDATE mfa_recovery_codes SET used_at = ? WHERE id = ?', sqlTime(), row.id);
  return 'recovery';
}
export const regenerateRecoveryCodes = (userId) => newRecoveryCodes(userId);
export const recoveryCodesLeft = (userId) => get('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL', userId).n;
export function resetMfa(userId) {
  tx(() => {
    run('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled = 0, totp_last_step = NULL, totp_enabled_at = NULL WHERE id = ?', userId);
    run('DELETE FROM mfa_recovery_codes WHERE user_id = ?', userId);
    run('DELETE FROM mfa_challenges WHERE user_id = ?', userId);
  });
}

// ---------- Sign-in challenges (password OK, waiting for the code) ----------
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export function createChallenge(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  run("DELETE FROM mfa_challenges WHERE expires_at < datetime('now') OR user_id = ?", userId);
  run('INSERT INTO mfa_challenges(token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha(token), userId,
    sqlTime(new Date(Date.now() + CHALLENGE_MINUTES * 60e3)));
  return token;
}
/** Verify the code for a pending sign-in. Returns { user, method } or throws an Error with .status. */
export function completeChallenge(token, code) {
  const err = (status, msg) => Object.assign(new Error(msg), { status });
  const ch = get("SELECT * FROM mfa_challenges WHERE token_hash = ? AND expires_at > datetime('now')", sha(token));
  if (!ch) throw err(401, 'Your sign-in expired. Please enter your email and password again.');
  const user = get('SELECT * FROM users WHERE id = ? AND active = 1', ch.user_id);
  if (!user) throw err(401, 'Account not available');
  const method = checkSecondFactor(user.id, code);
  if (!method) {
    const attempts = ch.attempts + 1;
    if (attempts >= MAX_CODE_ATTEMPTS) {
      run('DELETE FROM mfa_challenges WHERE token_hash = ?', ch.token_hash);
      throw err(401, 'Too many incorrect codes. Please sign in again.');
    }
    run('UPDATE mfa_challenges SET attempts = ? WHERE token_hash = ?', attempts, ch.token_hash);
    throw err(401, `Incorrect code. ${MAX_CODE_ATTEMPTS - attempts} attempt${MAX_CODE_ATTEMPTS - attempts === 1 ? '' : 's'} left.`);
  }
  run('DELETE FROM mfa_challenges WHERE token_hash = ?', ch.token_hash);
  return { user, method };
}

export const mfaStats = () => all('SELECT id, totp_enabled FROM users WHERE active = 1');
