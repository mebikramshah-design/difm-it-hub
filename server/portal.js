// Employee portal: sign in with employee number + name, remembered on the device.
// Portal sessions are deliberately limited to self-service (own tickets, own equipment, own contact details),
// whatever the person's role, because an employee number and a name are not secret.
import crypto from 'node:crypto';
import qrcode from 'qrcode-generator';
import { all, get, run, sqlTime, getSetting, setSetting } from './db.js';
import { hashPassword } from './password.js';
import { employeeRoleId, permsOf } from './perms.js';

export const PORTAL_DAYS = Math.min(Math.max(Number(process.env.PORTAL_SESSION_DAYS) || 180, 1), 400);
export const NO_EMAIL = '@no-email.invalid'; // reserved domain (RFC 2606): never delivered, never shown
export const portalSettings = () => ({
  enabled: getSetting('portal.enabled', '1') === '1',
  selfRegister: getSetting('portal.self_register', '1') === '1',
  // Optional: have IT confirm each new registration. Off by default: anyone who registers is a normal user straight away.
  verifyNew: getSetting('portal.verify_new', '0') === '1',
  // Everyone must give an email ID when registering (on by default; can be switched off for staff without email)
  requireEmail: getSetting('portal.require_email', '1') === '1',
});
export const realEmail = (e) => (e && !String(e).endsWith(NO_EMAIL) ? e : '');
export const placeholderEmail = (code) =>
  `emp-${String(code).toLowerCase().replace(/[^a-z0-9]/g, '')}-${crypto.randomBytes(3).toString('hex')}${NO_EMAIL}`;
export const normCode = (c) => String(c || '').trim().toUpperCase().replace(/\s+/g, '');

// Names: case, accents, punctuation and extra words in the middle don't matter, but first + last name must match.
const tokens = (n) => String(n || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/['’-]/g, '').replace(/[^a-z؀-ۿ\s]/g, ' ').split(/\s+/).filter(Boolean);
export function nameMatches(typed, stored) {
  const t = tokens(typed), s = tokens(stored);
  if (!t.length || !s.length) return false;
  if (t.join(' ') === s.join(' ')) return true;
  if (t.length < 2) return false; // a single name isn't enough when the record has more
  return t[0] === s[0] && t[t.length - 1] === s[s.length - 1] && t.every((x) => s.includes(x));
}
const tidyName = (n) => String(n || '').trim().replace(/\s+/g, ' ').slice(0, 120);

// ---------- Throttling (in memory) ----------
const buckets = new Map();
function limited(key, max, minutes) {
  const b = buckets.get(key);
  return b && b.count >= max && Date.now() - b.first < minutes * 60e3;
}
function hit(key, minutes) {
  const b = buckets.get(key);
  if (!b || Date.now() - b.first > minutes * 60e3) buckets.set(key, { count: 1, first: Date.now() });
  else b.count++;
}

export function registerPortal(app, { auth, need, audit, fail, sha, readCookie, secureCookie, str, int }) {
  const cookie = (res, token, maxAge) =>
    res.append('Set-Cookie', `psid=${token}; HttpOnly; Path=/; SameSite=Lax${maxAge != null ? `; Max-Age=${maxAge}` : ''}${secureCookie ? '; Secure' : ''}`);

  function startSession(req, res, user, remember, how) {
    const token = crypto.randomBytes(32).toString('hex');
    const hours = remember ? PORTAL_DAYS * 24 : 12;
    run("DELETE FROM sessions WHERE expires_at < datetime('now')");
    run('INSERT INTO sessions(token_hash, user_id, expires_at, method, remember) VALUES (?, ?, ?, ?, ?)',
      sha(token), user.id, sqlTime(new Date(Date.now() + hours * 3600e3)), 'portal', remember ? 1 : 0);
    cookie(res, token, remember ? hours * 3600 : null); // not remembered = ends when the browser closes
    audit({ user }, 'login', 'user', user.id, `${how} the employee portal${remember ? ' (remembered on this device)' : ''}`);
  }
  const enabledOrFail = () => { if (!portalSettings().enabled) fail(403, 'The IT Help Hub is turned off. Please contact IT.'); };

  app.get('/api/portal/config', (req, res) => {
    const s = portalSettings();
    if (!s.enabled) return res.json({ enabled: false });
    res.json({ ...s, rememberDays: PORTAL_DAYS, review: process.env.REVIEW_MODE === '1', departments: all('SELECT id, name FROM departments ORDER BY name') });
  });

  app.post('/api/portal/login', (req, res) => {
    enabledOrFail();
    const code = normCode(req.body?.emp_code);
    const name = tidyName(req.body?.name);
    const ipKey = `pl|${req.ip}`, codeKey = `pc|${code}`;
    if (limited(ipKey, 20, 15) || limited(codeKey, 6, 15)) fail(429, 'Too many attempts. Please wait 15 minutes, or contact IT.');
    const user = code ? get("SELECT * FROM users WHERE UPPER(REPLACE(emp_code, ' ', '')) = ?", code) : null;
    if (!user || !user.active || !nameMatches(name, user.name)) {
      hit(ipKey, 15); hit(codeKey, 15);
      fail(401, "We couldn't find that employee number with that name. Check both and try again" + (portalSettings().selfRegister ? ", or register if you're new." : ', or contact IT.'));
    }
    if (user.is_master || permsOf(user).length) fail(403, 'This is an IT team account. Please use the IT Hub sign-in page instead.');
    buckets.delete(codeKey);
    startSession(req, res, user, req.body?.remember !== false, 'Signed in to');
    res.json({ ok: true });
  });

  app.post('/api/portal/register', (req, res) => {
    enabledOrFail();
    if (!portalSettings().selfRegister) fail(403, 'Self-registration is turned off. Please ask IT to add you.');
    const ipKey = `pr|${req.ip}`;
    if (limited(ipKey, 10, 60)) fail(429, 'Too many registrations from this device. Please contact IT.');
    const b = req.body || {};
    const code = normCode(b.emp_code);
    const name = tidyName(b.name);
    const phone = str(b.phone, 40);
    const email = str(b.email, 200)?.toLowerCase() || null;
    if (!/^[A-Z0-9][A-Z0-9\-_/.]{1,19}$/.test(code)) fail(400, 'Enter your employee number (letters and numbers only)');
    if (tokens(name).length < 2) fail(400, 'Enter your full name (first and last name)');
    if (portalSettings().requireEmail && !email) fail(400, 'Enter your email ID');
    if (!phone && !email) fail(400, 'Enter a phone number or an email ID so IT can contact you');
    if (phone && !/^[+\d][\d\s()-]{5,}$/.test(phone)) fail(400, 'Enter a valid phone number');
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, portalSettings().requireEmail ? 'Enter a valid email ID' : 'Enter a valid email ID, or leave it empty');
    hit(ipKey, 60);
    if (get("SELECT 1 AS x FROM users WHERE UPPER(REPLACE(emp_code, ' ', '')) = ?", code))
      fail(409, 'This employee number is already registered. Please sign in instead (or contact IT if that is not you).');
    if (email && get('SELECT 1 AS x FROM users WHERE email = ?', email)) fail(409, 'That email is already used by another account. Leave it empty or contact IT.');
    const deptId = int(b.department_id);
    const { id } = run(
      `INSERT INTO users(emp_code, name, email, phone, department_id, location, role_id, password_hash, portal_verified, registered_via, joined_on)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'portal', ?)`,
      code, name, email || placeholderEmail(code), phone, deptId && get('SELECT id FROM departments WHERE id = ?', deptId) ? deptId : null,
      str(b.location, 120), employeeRoleId(), hashPassword(crypto.randomBytes(32).toString('hex')), portalSettings().verifyNew ? 0 : 1, sqlTime().slice(0, 10));
    const user = get('SELECT * FROM users WHERE id = ?', id);
    audit({ user }, 'create', 'user', id, `Registered on the IT Help Hub (${code})${user.portal_verified ? '' : '; waiting for IT to verify'}`);
    startSession(req, res, user, b.remember !== false, 'Registered on');
    res.status(201).json({ ok: true });
  });

  app.post('/api/portal/logout', (req, res) => {
    const token = readCookie(req, 'psid');
    if (token) run("DELETE FROM sessions WHERE token_hash = ? AND method = 'portal'", sha(token));
    cookie(res, '', 0);
    res.json({ ok: true });
  });

  // Own contact details (saved so forms are pre-filled next time)
  app.get('/api/portal/me', auth, (req, res) => {
    const u = get(`SELECT u.id, u.emp_code, u.name, u.email, u.phone, u.location, u.department_id, u.portal_verified, d.name AS department
                   FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?`, req.user.id);
    res.json({ ...u, email: realEmail(u.email), remembered: !!req.user.session_remember, portal: req.user.session_method === 'portal' });
  });
  app.put('/api/portal/me', auth, (req, res) => {
    const b = req.body || {};
    const d = {};
    if ('phone' in b) {
      d.phone = str(b.phone, 40);
      if (d.phone && !/^[+\d][\d\s()-]{5,}$/.test(d.phone)) fail(400, 'Enter a valid phone number');
    }
    if ('location' in b) d.location = str(b.location, 120);
    if ('department_id' in b) d.department_id = int(b.department_id) && get('SELECT id FROM departments WHERE id = ?', int(b.department_id)) ? int(b.department_id) : null;
    if ('email' in b) {
      const email = str(b.email, 200)?.toLowerCase();
      const current = get('SELECT email, emp_code FROM users WHERE id = ?', req.user.id);
      if (!email) {
        if (realEmail(current.email) && (req.user.session_method !== 'portal' || portalSettings().requireEmail)) fail(400, 'Email ID is required');
        if (realEmail(current.email)) d.email = placeholderEmail(current.emp_code || req.user.id);
      } else if (email !== current.email) {
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, 'Enter a valid email');
        if (get('SELECT 1 AS x FROM users WHERE email = ? AND id <> ?', email, req.user.id)) fail(409, 'That email is already used by another account');
        d.email = email;
      }
    }
    const keys = Object.keys(d);
    if (keys.length) {
      run(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => d[k]), req.user.id);
      audit(req, 'update', 'user', req.user.id, `Updated own contact details: ${keys.join(', ')}`);
    }
    res.json({ ok: true });
  });

  // Admin: portal settings and a QR code for posters at sites
  app.get('/api/portal/settings', auth, need('settings.servicedesk'), (req, res) => {
    const url = `${(process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')}/portal`;
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    const svg = q.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
    const counts = get(`SELECT SUM(CASE WHEN registered_via = 'portal' THEN 1 ELSE 0 END) AS registered,
      SUM(CASE WHEN portal_verified = 0 AND active = 1 THEN 1 ELSE 0 END) AS unverified FROM users`);
    const tickets = get("SELECT COUNT(*) AS n FROM tickets WHERE source = 'employee_portal' AND created_at >= datetime('now','-30 days')").n;
    res.json({ ...portalSettings(), url, rememberDays: PORTAL_DAYS, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, ...counts, tickets30: tickets });
  });
  app.put('/api/portal/settings', auth, need('settings.servicedesk'), (req, res) => {
    const b = req.body || {};
    if ('enabled' in b) setSetting('portal.enabled', b.enabled ? '1' : '0');
    if ('selfRegister' in b) setSetting('portal.self_register', b.selfRegister ? '1' : '0');
    if ('verifyNew' in b) setSetting('portal.verify_new', b.verifyNew ? '1' : '0');
    if ('requireEmail' in b) setSetting('portal.require_email', b.requireEmail ? '1' : '0');
    if (b.enabled === false) run("DELETE FROM sessions WHERE method = 'portal'"); // turning it off signs everyone out
    audit(req, 'update', 'settings', null, `IT Help Hub: ${b.enabled === false ? 'turned off' : 'on'}, registration ${b.selfRegister ? 'open' : 'closed'}, email ID ${b.requireEmail ? 'required' : 'optional'}, IT verification ${b.verifyNew ? 'required' : 'not required'}`);
    res.json({ ok: true });
  });
}
