/* DIFM IT Hub — single-page client (no build step). */
'use strict';

// ================= Utilities =================
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const label = (s) => String(s ?? '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const toDate = (s) => (s ? new Date(s.length <= 10 ? s + 'T00:00:00' : s.replace(' ', 'T') + 'Z') : null);
const fmtDate = (s) => (s ? toDate(s).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const fmtDT = (s) => (s ? toDate(s).toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const money = (n) => (n == null ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 }));
const initials = (n) => String(n || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const hours = (h) => (h == null ? '—' : h < 1 ? `${Math.round(h * 60)}m` : h < 48 ? `${h.toFixed(1)}h` : `${(h / 24).toFixed(1)}d`);
function ago(s) {
  if (!s) return '—';
  const m = Math.round((Date.now() - toDate(s).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  if (m < 43200) return `${Math.round(m / 1440)}d ago`;
  return fmtDate(s);
}
function untilText(ms) {
  const m = Math.round(Math.abs(ms) / 60000);
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

const S = { me: null, meta: null, navTok: 0, modal: null };
const A = {}; // UI action handlers, looked up by data-act / data-change / data-submit
// Permissions come from the server (/api/auth/me). The server enforces them; the UI only hides what you can't use.
const can = (p) => !!S.me && (!!S.me.is_master || (S.me.perms || []).includes(p));
const canAny = (...ps) => ps.some(can);
const seesTickets = () => can('tickets.view_all');
const worksTickets = () => can('tickets.manage');
const isIT = () => canAny('tickets.view_all', 'assets.view', 'projects.view', 'people.view', 'reports.view', 'org.manage', 'roles.manage', 'settings.servicedesk', 'settings.email', 'audit.view');

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ithub' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && !url.startsWith('/api/auth/login')) { showLogin(); throw new Error('Please sign in again'); }
  if (res.status === 403 && ['mfa_setup_required', 'password_change_required'].includes(data?.code)) { boot(); throw new Error(data.error); }
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}
const GET = (u) => api('GET', u);

function toast(msg, isError) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.className = 'toast'), 3200);
}
const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== '' && v != null) p.set(k, v);
  const s = p.toString();
  return s ? '?' + s : '';
};

// ================= Icons =================
const ICONS = {
  dashboard: 'M4 4h7v7H4z M13 4h7v4h-7z M13 10h7v10h-7z M4 13h7v7H4z',
  ticket: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4z M14 5v14',
  laptop: 'M5 5h14v10H5z M2 19h20',
  swap: 'M7 7h13 M16 3l4 4-4 4 M17 17H4 M8 13l-4 4 4 4',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  users: 'M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 20v-1a4 4 0 0 0-3-3.9 M16 3.1a4 4 0 0 1 0 7.8',
  org: 'M9 3h6v5H9z M3 16h6v5H3z M15 16h6v5h-6z M12 8v4 M6 16v-2h12v2',
  chart: 'M4 20V10 M10 20V4 M16 20v-7 M22 20H2',
  settings: 'M4 6h9 M17 6h3 M15 4v4 M4 12h3 M11 12h9 M9 10v4 M4 18h11 M19 18h1 M17 16v4',
  log: 'M8 6h12 M8 12h12 M8 18h12 M4 6h.01 M4 12h.01 M4 18h.01',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  menu: 'M3 6h18 M3 12h18 M3 18h18',
  home: 'M3 11l9-8 9 8 M5 9v11h14V9',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4',
  book: 'M4 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4z M20 4h-6a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h7z',
  briefcase: 'M3 8h18v11H3z M9 8V5h6v3 M3 13h18',
  idcard: 'M3 5h18v14H3z M8 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4 M5 16c.5-2 1.8-3 3-3s2.5 1 3 3 M14 9h5 M14 13h4',
};
const icon = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;

// ================= Badges =================
const TONE = {
  status: { open: 'info', in_progress: 'purple', on_hold: 'warn', resolved: 'ok', closed: 'grey' },
  priority: { critical: 'bad', high: 'warn', medium: 'info', low: 'grey' },
  asset: { in_stock: 'ok', assigned: 'info', repair: 'warn', retired: 'grey', lost: 'bad' },
  project: { planned: 'grey', active: 'info', on_hold: 'warn', completed: 'ok', cancelled: 'bad' },
  task: { todo: 'grey', in_progress: 'purple', review: 'warn', done: 'ok' },
  role: { admin: 'bad', manager: 'purple', technician: 'info', employee: 'grey' },
  email: { pending: 'info', sent: 'ok', logged: 'purple', failed: 'bad' },
  inbound: { ticket_created: 'ok', comment_added: 'info', held: 'warn', ignored: 'grey', error: 'bad' },
  contract: { upcoming: 'info', active: 'ok', on_hold: 'warn', ended: 'grey' },
};
const badge = (kind, v) => (v ? `<span class="badge t-${TONE[kind]?.[v] || 'grey'}">${esc(label(v))}</span>` : '');

function slaChip(t) {
  if (!t.resolve_due) return '';
  const due = toDate(t.resolve_due).getTime();
  if (t.resolved_at) {
    const met = toDate(t.resolved_at).getTime() <= due;
    return `<span class="badge plain t-${met ? 'ok' : 'bad'}">${met ? 'SLA met' : 'SLA breached'}</span>`;
  }
  if (t.status === 'closed') return '';
  if (t.status === 'on_hold') return '<span class="badge plain t-grey" title="The SLA clock is stopped while the ticket is on hold">⏸ SLA paused</span>';
  const left = due - Date.now();
  const total = due - toDate(t.created_at).getTime();
  if (left < 0) return `<span class="badge plain t-bad">Overdue ${untilText(left)}</span>`;
  const tone = left < total * 0.25 ? 'warn' : 'ok';
  return `<span class="badge plain t-${tone}">Due in ${untilText(left)}</span>`;
}

function opts(list, selected, { value = 'id', text = 'name', blank } = {}) {
  const sel = selected == null ? '' : String(selected);
  return (blank !== undefined ? `<option value="">${esc(blank)}</option>` : '') +
    list.map((o) => {
      const v = typeof o === 'object' ? o[value] : o;
      const t = typeof o === 'object' ? (typeof text === 'function' ? text(o) : o[text]) : label(o);
      return `<option value="${esc(v)}" ${String(v) === sel ? 'selected' : ''}>${esc(t)}</option>`;
    }).join('');
}
const techs = () => S.meta.users.filter((u) => u.can_work);
const empty = (msg) => `<div class="empty">${esc(msg)}</div>`;
function bars(rows, { fmt = (v) => v, tone } = {}) {
  if (!rows.length) return empty('No data yet');
  const max = Math.max(...rows.map((r) => r.value), 1);
  return `<div class="bars">${rows.map((r) => `
    <div class="bar-row"><span class="lbl" title="${esc(label(r.label))}">${esc(label(r.label))}</span>
      <div class="bar"><i style="width:${(r.value / max) * 100}%;${tone ? `background:var(--${tone(r.label)})` : ''}"></i></div>
      <b class="right">${esc(fmt(r.value))}</b></div>`).join('')}</div>`;
}

// ================= Attachments =================
const realEmail = (e) => (e && !String(e).endsWith('@no-email.invalid') ? e : '');
const fmtSize = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const isImg = (a) => /^image\/(png|jpeg|gif|webp)$/.test(a.content_type);
const canDeleteFile = (a) => (a.entity === 'asset' ? can('assets.manage') : worksTickets()) || a.uploaded_by === S.me.id;
function fileList(list) {
  if (!list?.length) return '';
  return `<div class="files">${list.map((a) => `
    <div class="file">
      ${isImg(a)
        ? `<a class="thumb" href="/api/attachments/${a.id}/download?inline=1" target="_blank" rel="noopener"><img src="/api/attachments/${a.id}/download?inline=1" alt="${esc(a.filename)}" loading="lazy"></a>`
        : `<span class="file-ext">${esc((a.filename.split('.').pop() || '').slice(0, 4).toUpperCase())}</span>`}
      <div class="file-meta"><a href="/api/attachments/${a.id}/download" title="Download ${esc(a.filename)}">${esc(a.filename)}</a>
        <span class="muted small">${fmtSize(a.size)}${a.internal ? ' · internal' : ''}${a.source === 'email' ? ' · from email' : ''}</span></div>
      ${canDeleteFile(a) ? `<button type="button" class="icon-btn" data-act="file-delete" data-id="${a.id}" title="Remove" aria-label="Remove ${esc(a.filename)}">✕</button>` : ''}
    </div>`).join('')}</div>`;
}
S.picked = {};
/** File picker (button + drag & drop + paste). `upload` = params to upload immediately on pick. */
function picker(key, { label = 'Attach files', upload } = {}) {
  S.picked[key] = [];
  const cfg = S.meta.attachments;
  return `<div class="picker" data-pick="${key}" ${upload ? `data-upload='${esc(JSON.stringify(upload))}'` : ''}>
    <label class="btn sm">📎 ${esc(label)}<input type="file" multiple hidden data-change="pick-files" accept=".${cfg.extensions.join(',.')}"></label>
    <span class="muted small">or drag files here${key === 'comment' || key === 'newticket' ? ', or paste a screenshot' : ''} · up to ${cfg.maxMb} MB each</span>
    <div class="picked"></div></div>`;
}
function renderPicked(key) {
  const box = document.querySelector(`[data-pick="${key}"] .picked`);
  if (box) box.innerHTML = S.picked[key].map((f, i) => `<span class="chip">${esc(f.name)} <span class="muted">${fmtSize(f.size)}</span><button type="button" data-act="unpick" data-key="${key}" data-i="${i}" aria-label="Remove ${esc(f.name)}">×</button></span>`).join('');
}
async function addPicked(key, list) {
  const cfg = S.meta.attachments;
  const errors = [];
  const ok = list.filter((f) => {
    const ext = f.name.includes('.') ? f.name.split('.').pop().toLowerCase() : '';
    if (!cfg.extensions.includes(ext)) { errors.push(`${f.name}: file type not allowed`); return false; }
    if (f.size > cfg.maxMb * 1048576) { errors.push(`${f.name}: larger than ${cfg.maxMb} MB`); return false; }
    return true;
  });
  if (errors.length) toast(errors.join(' · '), true);
  if (!ok.length) return;
  const el = document.querySelector(`[data-pick="${key}"]`);
  if (el?.dataset.upload) {
    toast(`Uploading ${ok.length} file${ok.length === 1 ? '' : 's'}…`);
    const errs = await uploadFiles(ok, JSON.parse(el.dataset.upload));
    if (errs.length) toast(errs.join(' · '), true); else toast('Uploaded');
    return refresh();
  }
  S.picked[key].push(...ok);
  renderPicked(key);
}
async function uploadFiles(list, params) {
  const errors = [];
  for (const f of list) {
    try {
      const r = await fetch('/api/attachments' + qs(params), {
        method: 'POST', credentials: 'same-origin', body: f,
        headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'ithub', 'X-Filename': encodeURIComponent(f.name) },
      });
      if (!r.ok) errors.push((await r.json().catch(() => ({}))).error || `${f.name}: upload failed (${r.status})`);
    } catch { errors.push(`${f.name}: upload failed`); }
  }
  return errors;
}
A['pick-files'] = (el) => { addPicked(el.closest('[data-pick]').dataset.pick, [...el.files]); el.value = ''; };
A.unpick = (el) => { S.picked[el.dataset.key].splice(Number(el.dataset.i), 1); renderPicked(el.dataset.key); };
A['file-delete'] = async (el) => {
  if (!confirm('Remove this file?')) return;
  try { await api('DELETE', `/api/attachments/${el.dataset.id}`); toast('File removed'); refresh(); } catch (ex) { toast(ex.message, true); }
};
const zoneOf = (e) => e.target.closest?.('[data-dropzone]');
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragover', (e) => { const z = zoneOf(e); if (z && hasFiles(e)) { e.preventDefault(); z.classList.add('dropping'); } });
document.addEventListener('dragleave', (e) => { const z = zoneOf(e); if (z && !z.contains(e.relatedTarget)) z.classList.remove('dropping'); });
document.addEventListener('drop', (e) => {
  const z = zoneOf(e);
  if (!z || !hasFiles(e)) return;
  e.preventDefault();
  z.classList.remove('dropping');
  const key = z.querySelector('[data-pick]')?.dataset.pick;
  if (key) addPicked(key, [...e.dataTransfer.files]);
});
document.addEventListener('paste', (e) => {
  const z = zoneOf(e);
  const key = z?.querySelector('[data-pick]')?.dataset.pick;
  const imgs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!key || !imgs.length) return;
  e.preventDefault();
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  addPicked(key, imgs.map((f, i) => new File([f], `screenshot-${stamp}${i ? '-' + i : ''}.${f.type === 'image/jpeg' ? 'jpg' : 'png'}`, { type: f.type })));
});

// ================= Modal =================
function modal(title, body, { submit = 'Save', onSubmit, size = '', danger } = {}) {
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal-back" data-act="modal-backdrop">
      <form class="modal ${size}" data-submit="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" novalidate>
        <div class="modal-h"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-act="modal-close" aria-label="Close">✕</button></div>
        <div class="modal-b">${body}<p class="form-error" id="modal-error"></p></div>
        <div class="modal-f">
          ${danger ? `<button type="button" class="btn danger" data-act="modal-danger" style="margin-right:auto">${esc(danger.label)}</button>` : ''}
          <button type="button" class="btn" data-act="modal-close">${onSubmit ? 'Cancel' : 'Close'}</button>
          ${onSubmit ? `<button type="submit" class="btn primary">${esc(submit)}</button>` : ''}
        </div>
      </form>
    </div>`;
  S.modal = { onSubmit, danger };
  setTimeout(() => $('.modal input:not([type=hidden]), .modal select, .modal textarea')?.focus(), 30);
}
const closeModal = () => { $('#modal-root').innerHTML = ''; S.modal = null; };
function formData(form) {
  const d = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') d[el.name] = el.checked;
    else d[el.name] = el.value;
  }
  return d;
}
const field = (lbl, inner, cls = '') => `<label class="${cls}">${esc(lbl)}${inner}</label>`;
const input = (name, val = '', attrs = '') => `<input name="${name}" value="${esc(val ?? '')}" ${attrs}>`;
const textarea = (name, val = '', attrs = '') => `<textarea name="${name}" ${attrs}>${esc(val ?? '')}</textarea>`;
const select = (name, inner, attrs = '') => `<select name="${name}" ${attrs}>${inner}</select>`;

// ================= Actions (event delegation; CSP-safe, no inline handlers) =================
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]');
  if (a) {
    if (a.dataset.act === 'modal-backdrop' && e.target !== a) return;
    e.preventDefault();
    A[a.dataset.act]?.(a, e);
    return;
  }
  const r = e.target.closest('[data-href]');
  if (r && !e.target.closest('a,button,select,input,textarea,label')) location.hash = r.dataset.href;
});
document.addEventListener('input', (e) => {
  const a = e.target.closest('[data-input]');
  if (a) A[a.dataset.input]?.(a, e);
});
document.addEventListener('change', (e) => {
  const a = e.target.closest('[data-change]');
  if (a) A[a.dataset.change]?.(a, e);
});
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('form[data-submit]');
  if (!f) return;
  e.preventDefault();
  const btn = f.querySelector('[type=submit]');
  if (btn) btn.disabled = true;
  try { await A[f.dataset.submit]?.(f, e); } finally { if (btn) btn.disabled = false; }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.modal) closeModal(); });

A['modal-close'] = closeModal;
A['modal-backdrop'] = closeModal;
A.modal = async (f) => {
  const err = $('#modal-error');
  err.textContent = '';
  try { await S.modal?.onSubmit?.(formData(f), f); } catch (ex) { err.textContent = ex.message; }
};
A['modal-danger'] = async () => {
  const err = $('#modal-error');
  if (!confirm(S.modal.danger.confirm || 'Are you sure?')) return;
  try { await S.modal.danger.run(); } catch (ex) { err.textContent = ex.message; }
};
A['toggle-nav'] = () => $('#sidebar').classList.toggle('open');

// ================= Auth =================
const SSO_ERRORS = {
  not_registered: 'Your Microsoft account is not registered in IT Hub yet. Please ask the IT team to add you.',
  inactive: 'Your IT Hub account is deactivated. Please contact the IT team.',
  denied: 'Microsoft sign-in was cancelled or not approved.',
  expired: 'The sign-in attempt expired. Please try again.',
  conflict: 'Your email is already linked to a different Microsoft account. Please contact the IT team.',
  disabled: 'Microsoft sign-in is not configured on this server.',
  provider: 'Microsoft sign-in failed. Please try again or contact the IT team.',
  failed: 'Microsoft sign-in failed. Please try again or contact the IT team.',
};
function setupLogin() {
  const { sso, localLogin } = S.auth;
  const details = $('#local-details');
  $('#sso-box').classList.toggle('hidden', !sso);
  $('#divider').classList.toggle('hidden', !sso);
  details.classList.toggle('plain', !sso);
  if (!sso) details.open = true;
  // Even when password sign-in is off, the master account can always use its password (break-glass).
  $('#local-summary').textContent = localLogin === 'off' ? 'Emergency sign-in (master account)' : localLogin === 'admins' ? 'Administrator sign-in' : 'Sign in with password';
}
function showLogin() {
  S.me = null;
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  if (S.auth) setupLogin();
  closeModal();
}
A.login = async (f) => {
  const err = $('#login-error');
  err.textContent = '';
  try {
    const r = await api('POST', '/api/auth/login', formData(f));
    f.reset();
    if (r.mfa === 'required') { S.mfaToken = r.token; return showMfaStep(); }
    await boot();
  } catch (ex) { err.textContent = ex.message; }
};
// ---- Sign-in step 2: authenticator code ----
function showMfaStep() {
  ['#sso-box', '#divider', '#local-details'].forEach((s) => $(s).classList.add('hidden'));
  $('#mfa-form').classList.remove('hidden');
  setRecoveryMode(false);
  setTimeout(() => $('#mfa-code').focus(), 30);
}
function setRecoveryMode(on) {
  S.mfaRecovery = on;
  const c = $('#mfa-code');
  c.value = '';
  c.inputMode = on ? 'text' : 'numeric';
  c.placeholder = on ? 'abcd-efgh' : '123 456';
  $('#mfa-label').textContent = on ? 'Recovery code' : 'Authentication code';
  $('#mfa-hint').textContent = on ? 'Enter one of the recovery codes you saved when you set up two-factor sign-in. Each code works once.'
    : 'Open your authenticator app and enter the 6-digit code for DIFM IT Hub.';
  $('#mfa-toggle').textContent = on ? 'Use the authenticator app instead' : 'Use a recovery code instead';
}
A['mfa-toggle-recovery'] = () => { setRecoveryMode(!S.mfaRecovery); $('#mfa-code').focus(); };
A['mfa-cancel'] = () => {
  S.mfaToken = null;
  $('#mfa-form').classList.add('hidden');
  $('#local-details').classList.remove('hidden');
  $('#login-error').textContent = '';
  setupLogin();
};
A['login-mfa'] = async (f) => {
  const err = $('#login-error');
  err.textContent = '';
  try {
    const r = await api('POST', '/api/auth/login/mfa', { token: S.mfaToken, code: f.code.value });
    f.reset();
    S.mfaToken = null;
    $('#mfa-form').classList.add('hidden');
    $('#local-details').classList.remove('hidden');
    if (r.usedRecovery) toast(`Recovery code used. ${r.recoveryLeft} left. If you've lost your phone, set up two-factor sign-in again under My profile.`, r.recoveryLeft < 3);
    await boot();
  } catch (ex) {
    err.textContent = ex.message;
    if (/sign in again|expired/i.test(ex.message)) A['mfa-cancel']();
  }
};
A.logout = async () => { await api('POST', '/api/auth/logout').catch(() => {}); showLogin(); };

async function boot() {
  if (!S.auth) {
    S.auth = await fetch('/api/auth/config').then((r) => r.json()).catch(() => ({ sso: false, localLogin: 'all' }));
    if (S.auth.review) document.body.insertAdjacentHTML('beforeend', '<div class="review-pill" role="note">Review copy · sample data only</div>');
    const ssoErr = new URLSearchParams(location.search).get('sso_error');
    if (ssoErr) {
      $('#login-error').textContent = SSO_ERRORS[ssoErr] || SSO_ERRORS.failed;
      history.replaceState(null, '', '/' + location.hash);
    }
  }
  try {
    const { user } = await GET('/api/auth/me');
    S.me = user;
  } catch { return showLogin(); }
  if (S.me.must_change_password) return showForcedPassword();
  $('#pwchange').classList.add('hidden');
  if (S.me.mfa_setup_required) return showForcedMfaSetup();
  $('#mfasetup').classList.add('hidden');
  S.meta = await GET('/api/meta');
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  renderShell();
  if (!location.hash || location.hash === '#/' || location.hash === '#') location.hash = '#/dashboard';
  else router();
}
const reloadMeta = async () => { S.meta = await GET('/api/meta'); };

// First sign-in with a temporary password: nothing else is available until a new password is set.
function showForcedPassword() {
  $('#app').classList.add('hidden');
  $('#login').classList.add('hidden');
  $('#pwchange').classList.remove('hidden');
  $('#pw-who').textContent = `Signed in as ${S.me.email}`;
}
A['force-password'] = async (f) => {
  const d = formData(f);
  const err = $('#pw-error');
  err.textContent = '';
  if (d.next !== d.confirm) { err.textContent = 'The new passwords do not match'; return; }
  try {
    await api('POST', '/api/auth/password', { current: d.current, next: d.next });
    f.reset();
    toast('Password set. Welcome!');
    await boot();
  } catch (ex) { err.textContent = ex.message; }
};

// ---- Two-factor setup (used by the forced first-time screen and by My profile) ----
function showForcedMfaSetup() {
  ['#app', '#login', '#pwchange'].forEach((s) => $(s).classList.add('hidden'));
  $('#mfasetup').classList.remove('hidden');
  mfaSetupFlow($('#mfasetup-body'), () => boot());
}
async function mfaSetupFlow(box, onDone) {
  box.innerHTML = '<div class="loading">Preparing…</div>';
  let s;
  try { s = await api('POST', '/api/auth/mfa/setup'); } catch (ex) { box.innerHTML = `<p class="form-error">${esc(ex.message)}</p>`; return; }
  S.mfaDone = onDone;
  box.innerHTML = `
    <ol class="mfa-steps">
      <li>Install <b>Microsoft Authenticator</b> or <b>Google Authenticator</b> on your phone. Both are free.</li>
      <li>In the app, choose <i>Add account</i> and <b>scan this QR code</b>:
        <div class="qr"><img src="${s.qr}" alt="QR code to add DIFM IT Hub to your authenticator app" width="176" height="176"></div>
        <details class="small"><summary>Can't scan it? Type this key instead</summary><div class="mono secret">${esc(s.secret)}</div><div class="muted">Account name: DIFM IT Hub · Type: time-based</div></details></li>
      <li>Enter the 6-digit code the app now shows:
        <form data-submit="mfa-enable" class="mfa-inline"><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123 456" required aria-label="6-digit code">
        <button class="btn primary" type="submit">Turn on</button></form>
        <p class="form-error" id="mfa-setup-error"></p></li>
    </ol>`;
  setTimeout(() => box.querySelector('input[name=code]')?.focus(), 30);
}
A['mfa-enable'] = async (f) => {
  const box = f.closest('.mfa-box') || $('#mfasetup-body');
  try {
    const { recoveryCodes } = await api('POST', '/api/auth/mfa/enable', { code: f.code.value });
    showRecoveryCodes(box, recoveryCodes, 'Two-factor sign-in is on');
  } catch (ex) { $('#mfa-setup-error').textContent = ex.message; }
};
function showRecoveryCodes(box, codes, title) {
  S.recoveryCodes = codes;
  box.innerHTML = `<div class="mfa-done"><b>✅ ${esc(title)}</b>
    <p class="small" style="margin:6px 0">Save these <b>recovery codes</b> somewhere safe, such as your password manager or a printed copy kept securely.
    Each one gets you in <b>once</b> if you lose your phone. They won't be shown again.</p>
    <div class="codes mono">${codes.map((c) => `<span>${esc(c)}</span>`).join('')}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn sm" data-act="codes-copy">Copy</button><button type="button" class="btn sm" data-act="codes-download">Download .txt</button></div>
    <label class="check" style="margin-top:10px"><input type="checkbox" data-change="codes-saved"> I have saved my recovery codes</label>
    <button type="button" class="btn primary block" data-act="mfa-continue" disabled style="margin-top:8px">Continue</button></div>`;
}
const codesText = () => `DIFM IT Hub recovery codes for ${S.me.email}\nGenerated ${new Date().toLocaleString()}\nEach code can be used once.\n\n${S.recoveryCodes.join('\n')}\n`;
A['codes-copy'] = async () => { try { await navigator.clipboard.writeText(codesText()); toast('Copied'); } catch { toast('Copy failed. Select the codes and copy them manually.', true); } };
A['codes-download'] = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([codesText()], { type: 'text/plain' }));
  a.download = 'difm-it-hub-recovery-codes.txt';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
A['codes-saved'] = (el) => { el.closest('.mfa-done').querySelector('[data-act=mfa-continue]').disabled = !el.checked; };
A['mfa-continue'] = () => { S.recoveryCodes = null; const done = S.mfaDone; S.mfaDone = null; done ? done() : refresh(); };

// My profile → Two-factor sign-in card
function securityCard(u) {
  const on = !!u.totp_enabled;
  return `<div class="card"><div class="card-h"><h2>Two-factor sign-in</h2>${on ? '<span class="badge t-ok">On</span>' : u.mfa_required ? '<span class="badge t-warn">Required</span>' : '<span class="badge t-grey">Off</span>'}</div>
    <div class="card-b mfa-box" style="display:grid;gap:12px">
      <p class="muted small" style="margin:0">${on
        ? `Turned on ${fmtDate(u.totp_enabled_at)}. When you sign in with your password you also enter a code from your authenticator app. Recovery codes left: <b>${u.recovery_left}</b>.`
        : 'Protect your account with a code from an authenticator app on your phone, as well as your password.'}
        ${u.mfa_required ? ' Your access level requires it.' : ''}${u.session_method === 'sso' ? ' (Microsoft 365 sign-ins use Microsoft\'s own verification.)' : ''}</p>
      ${on && u.recovery_left < 3 ? '<div class="notice">You are running low on recovery codes. Generate new ones.</div>' : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${on ? '<button class="btn" data-act="mfa-regen-form">New recovery codes</button>' : '<button class="btn primary" data-act="mfa-start">Set up two-factor sign-in</button>'}
        ${on && !u.mfa_required ? '<button class="btn danger" data-act="mfa-off-form">Turn off</button>' : ''}
      </div>
      <div id="security-area"></div>
    </div></div>`;
}
A['mfa-start'] = () => mfaSetupFlow($('#security-area'), () => { toast('Two-factor sign-in is on'); refresh(); });
const confirmForm = (act, label) => `<form data-submit="${act}" style="display:grid;gap:10px">
  ${field('Your password', input('password', '', 'type="password" required autocomplete="current-password"'))}
  ${field('Code from your authenticator app (or a recovery code)', input('code', '', 'required autocomplete="one-time-code"'))}
  <div><button class="btn primary" type="submit">${label}</button></div></form>`;
A['mfa-regen-form'] = () => { $('#security-area').innerHTML = confirmForm('mfa-regen', 'Generate new codes'); };
A['mfa-off-form'] = () => { $('#security-area').innerHTML = confirmForm('mfa-off', 'Turn off two-factor sign-in'); };
A['mfa-regen'] = async (f) => {
  try {
    const { recoveryCodes } = await api('POST', '/api/auth/mfa/recovery-codes', formData(f));
    S.mfaDone = () => refresh();
    showRecoveryCodes($('#security-area'), recoveryCodes, 'New recovery codes created. The old ones no longer work.');
  } catch (ex) { toast(ex.message, true); }
};
A['mfa-off'] = async (f) => {
  try { await api('POST', '/api/auth/mfa/disable', formData(f)); toast('Two-factor sign-in turned off'); refresh(); } catch (ex) { toast(ex.message, true); }
};

function renderShell() {
  const me = S.me;
  const item = (href, ic, text) => `<a class="nav-item" href="#${href}" data-nav="${href}">${icon(ic)}<span>${text}</span></a>`;
  const sec = (title, items) => (items.some(Boolean) ? `<div class="nav-sec">${title}</div>${items.filter(Boolean).join('')}` : '');
  let nav;
  if (!isIT()) {
    nav = item('/dashboard', 'home', 'Home') + item('/tickets', 'ticket', 'My tickets') + item('/kb', 'book', 'Help articles') + item('/assets', 'laptop', 'My equipment') + item('/profile', 'user', 'My profile');
  } else {
    // Each person only sees the areas their role gives them
    nav = sec('Service desk', [item('/dashboard', 'dashboard', 'Dashboard'), item('/tickets', 'ticket', seesTickets() ? 'Tickets' : 'My tickets'), item('/kb', 'book', 'Knowledge base'), worksTickets() && item('/canned', 'log', 'Saved replies')]) +
      sec('Assets', [item('/assets', 'laptop', can('assets.view') ? 'Asset inventory' : 'My equipment'), can('assets.view') && item('/assignments', 'swap', 'Assignments')]) +
      sec('Work', [can('projects.view') && item('/projects', 'folder', 'Projects'), can('people.view') && item('/contracts', 'briefcase', 'Contracts')]) +
      sec('Organisation', [can('people.view') && item('/employees', 'idcard', 'Employees'), can('people.view') && item('/people', 'users', 'People & access'), canAny('people.view', 'org.manage') && item('/organisation', 'org', 'Departments & designations')]) +
      sec('Insights', [can('reports.view') && item('/reports', 'chart', 'Reports')]) +
      sec('Administration', [can('roles.manage') && item('/roles', 'shield', 'Roles & permissions'),
        canAny('settings.servicedesk', 'settings.email') && item('/settings', 'settings', 'Settings'), can('audit.view') && item('/audit', 'log', 'Audit log')]) +
      sec('Me', [item('/profile', 'user', 'My profile')]);
  }
  $('#nav').innerHTML = nav;
  $('#side-user').innerHTML = `<a class="avatar" href="#/profile" title="My profile">${esc(initials(me.name))}</a>
    <div class="who"><b>${esc(me.name)}</b><small>${me.is_master ? 'Master account' : esc(me.role_name || 'Employee')}${me.designation ? ' · ' + esc(me.designation) : ''}</small></div>
    <button data-act="logout" title="Sign out" aria-label="Sign out">${icon('logout')}</button>`;
  $('[data-act=toggle-nav]').innerHTML = icon('menu');
  $('#search-form').classList.toggle('hidden', !canAny('tickets.view_all', 'assets.view', 'people.view', 'projects.view'));
}

// ================= Router =================
const ROUTES = [];
const route = (re, fn) => ROUTES.push([re, fn]);
async function router() {
  if (!S.me) return;
  const [path, q] = (location.hash.slice(1) || '/dashboard').split('?');
  const query = Object.fromEntries(new URLSearchParams(q || ''));
  const tok = ++S.navTok;
  $('#sidebar').classList.remove('open');
  document.querySelectorAll('[data-nav]').forEach((a) => {
    const n = a.dataset.nav;
    a.classList.toggle('active', path === n || (n !== '/dashboard' && path.startsWith(n + '/')) || (n === '/people' && path.startsWith('/people')));
  });
  for (const [re, fn] of ROUTES) {
    const m = path.match(re);
    if (!m) continue;
    const view = $('#view');
    if (!view.dataset.keep) view.innerHTML = '<div class="loading">Loading…</div>';
    try {
      const html = await fn(m, query);
      if (tok === S.navTok) { view.innerHTML = html; view.focus({ preventScroll: true }); }
    } catch (ex) {
      if (tok === S.navTok) view.innerHTML = `<div class="card card-b"><h2>Something went wrong</h2><p class="muted">${esc(ex.message)}</p><a class="btn" href="#/dashboard">Back to dashboard</a></div>`;
    }
    return;
  }
  location.hash = '#/dashboard';
}
window.addEventListener('hashchange', () => { if (S.modal) closeModal(); router(); });
const refresh = () => router();
const go = (h) => { if (location.hash === h) refresh(); else location.hash = h; };

function setFilter(key, value) {
  const [path, q] = location.hash.slice(1).split('?');
  const p = new URLSearchParams(q || '');
  if (value) p.set(key, value); else p.delete(key);
  const s = p.toString();
  location.hash = '#' + path + (s ? '?' + s : '');
}
A.filter = (el) => setFilter(el.name, el.value);
A['filter-q'] = (f) => setFilter('q', f.q.value.trim());

const head = (title, sub, actions = '', crumbs = '') =>
  `<div class="page-head"><div>${crumbs ? `<div class="crumbs">${crumbs}</div>` : ''}<h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div class="actions">${actions}</div></div>`;

// ================= Dashboard =================
route(/^\/dashboard$/, async () => {
  const d = await GET('/api/dashboard');
  if (d.kind === 'employee') {
    return head(`Welcome, ${esc(S.me.name.split(' ')[0])}`, 'Raise a request, follow up on your tickets and see the equipment assigned to you.',
      `<button class="btn primary" data-act="new-ticket">Report an issue</button><button class="btn" data-act="new-ticket" data-type="request">Request equipment / software</button>`) + `
      <div class="kpis">
        <a class="kpi" href="#/tickets?status=active"><div class="k-label">Open tickets</div><div class="k-val">${d.openTickets}</div></a>
        <a class="kpi ok" href="#/tickets?status=resolved"><div class="k-label">Resolved</div><div class="k-val">${d.resolvedTickets}</div></a>
        <a class="kpi" href="#/assets"><div class="k-label">Assigned equipment</div><div class="k-val">${d.myAssets.length}</div></a>
      </div>
      <div class="grid g2">
        <div class="card"><div class="card-h"><h2>My recent tickets</h2><a href="#/tickets">View all</a></div>${ticketTable(d.recent, { compact: true })}</div>
        <div class="card"><div class="card-h"><h2>My equipment</h2></div>
          ${d.myAssets.length ? `<div class="table-wrap"><table><tbody>${d.myAssets.map((a) => `<tr data-href="/assets/${a.id}"><td><b>${esc(a.name)}</b><span class="sub mono">${esc(a.tag)} · ${esc(a.type)}</span></td><td class="right muted small">Warranty ${fmtDate(a.warranty_end)}</td></tr>`).join('')}</tbody></table></div>` : empty('No equipment assigned to you.')}
        </div>
      </div>`;
  }
  // IT dashboard: only the blocks this person's role covers
  const k = d.kpi, s = d.sections;
  const prTone = (p) => ({ critical: 'bad', high: 'warn', medium: 'info', low: 'grey' }[p] || 'info');
  const kpis = [];
  const charts = [];
  const lists = [];
  if (s.tickets) {
    const byPr = ['critical', 'high', 'medium', 'low'].map((p) => ({ label: p, value: d.byPriority.find((x) => x.label === p)?.value || 0 }));
    kpis.push(
      `<a class="kpi" href="#/tickets?status=active"><div class="k-label">Open tickets</div><div class="k-val">${k.open}</div><div class="k-sub">${k.mine} assigned to me</div></a>`,
      `<a class="kpi ${k.unassigned ? 'warn' : ''}" href="#/tickets?status=active&assignee=none"><div class="k-label">Unassigned</div><div class="k-val">${k.unassigned}</div><div class="k-sub">Need an owner</div></a>`,
      `<a class="kpi ${k.overdue ? 'bad' : 'ok'}" href="#/tickets?overdue=1"><div class="k-label">SLA overdue</div><div class="k-val">${k.overdue}</div><div class="k-sub">Past resolve target</div></a>`,
      `<a class="kpi ok" href="#/tickets?status=resolved"><div class="k-label">Resolved · 7 days</div><div class="k-val">${k.resolved7}</div></a>`,
      `<a class="kpi ${k.csat30 == null ? '' : k.csat30 >= 85 ? 'ok' : k.csat30 >= 70 ? 'warn' : 'bad'}" href="${can('reports.view') ? '#/reports' : '#/dashboard'}"><div class="k-label">Satisfaction · 30 days</div><div class="k-val">${k.csat30 == null ? '—' : k.csat30 + '%'}</div><div class="k-sub">rated good or excellent</div></a>`);
    charts.push(`<div class="card"><div class="card-h"><h2>Open by priority</h2></div><div class="card-b">${bars(byPr, { tone: prTone })}</div></div>`,
      `<div class="card"><div class="card-h"><h2>Tickets by category · 30d</h2></div><div class="card-b">${bars(d.byCategory)}</div></div>`);
    lists.push(`<div class="card"><div class="card-h"><h2>SLA at risk</h2><a href="#/tickets?overdue=1">Overdue list</a></div>${ticketTable(d.atRisk, { compact: true, emptyMsg: 'Nothing at risk. Nice work.' })}</div>`,
      `<div class="card"><div class="card-h"><h2>Recently updated</h2><a href="#/tickets">All tickets</a></div>${ticketTable(d.recent, { compact: true })}</div>`);
  }
  if (s.assets) {
    kpis.push(`<a class="kpi" href="#/assets"><div class="k-label">Assets in use</div><div class="k-val">${k.assigned}<span class="muted" style="font-size:15px"> / ${k.assets}</span></div><div class="k-sub">${k.assets ? Math.round((k.assigned / k.assets) * 100) : 0}% utilised</div></a>`,
      `<a class="kpi ${k.warranty30 ? 'warn' : ''}" href="#/assets?warranty=30"><div class="k-label">Warranty ≤ 30 days</div><div class="k-val">${k.warranty30}</div></a>`);
    charts.push(`<div class="card"><div class="card-h"><h2>Assets by status</h2></div><div class="card-b">${bars(d.assetsByStatus, { tone: (x) => TONE.asset[x] || 'info' })}</div></div>`);
    lists.push(`<div class="card"><div class="card-h"><h2>Warranty expiring · 60 days</h2><a href="#/assets?warranty=30">View</a></div>
      ${d.warranty.length ? `<div class="table-wrap"><table><tbody>${d.warranty.map((a) => `<tr data-href="/assets/${a.id}"><td><b class="mono">${esc(a.tag)}</b><span class="sub">${esc(a.name)}</span></td><td>${esc(a.holder || 'In stock')}</td><td class="right nowrap">${fmtDate(a.warranty_end)}</td></tr>`).join('')}</tbody></table></div>` : empty('No warranties expiring soon.')}</div>`);
  }
  if (s.projects) kpis.push(`<a class="kpi" href="#/projects"><div class="k-label">Active projects</div><div class="k-val">${k.projects}</div><div class="k-sub">${k.myTasks} open tasks for me</div></a>`);
  return head('IT dashboard', new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    `${can('assets.manage') ? '<button class="btn" data-act="new-asset">+ Add asset</button>' : ''}<button class="btn primary" data-act="new-ticket">+ New ticket</button>`) + `
    <div class="kpis">${kpis.join('')}</div>
    ${charts.length ? `<div class="grid g3" style="margin-bottom:16px">${charts.join('')}</div>` : ''}
    ${lists.length ? `<div class="grid g2">${lists.join('')}</div>` : ''}`;
});

// ================= Tickets =================
function ticketTable(rows, { compact, emptyMsg = 'No tickets found.' } = {}) {
  if (!rows.length) return empty(emptyMsg);
  return `<div class="table-wrap"><table>
    ${compact ? '' : `<thead><tr><th>Ticket</th><th>Subject</th>${seesTickets() ? '<th>Requester</th>' : ''}<th>Assignee</th><th>Priority</th><th>Status</th><th>SLA</th><th>Updated</th></tr></thead>`}
    <tbody>${rows.map((t) => compact
      ? `<tr data-href="/tickets/${t.id}"><td><span class="mono muted">${esc(t.number)}</span><span class="sub" style="color:var(--ink);font-weight:600">${esc(t.subject)}</span></td><td>${badge('priority', t.priority)}</td><td class="right">${badge('status', t.status)}</td></tr>`
      : `<tr data-href="/tickets/${t.id}">
          <td class="mono nowrap">${esc(t.number)}</td>
          <td><b>${esc(t.subject)}</b><span class="sub">${esc(t.category_name || 'Uncategorised')}${t.asset_tag ? ' · ' + esc(t.asset_tag) : ''}${t.source === 'email' ? ' · via email' : ''}</span></td>
          ${seesTickets() ? `<td>${esc(t.requester_name)}</td>` : ''}
          <td>${t.assignee_name ? esc(t.assignee_name) : '<span class="muted">Unassigned</span>'}</td>
          <td>${badge('priority', t.priority)}</td><td>${badge('status', t.status)}</td><td>${slaChip(t)}</td>
          <td class="muted nowrap">${ago(t.updated_at)}</td></tr>`).join('')}
    </tbody></table></div>`;
}

route(/^\/tickets$/, async (m, q) => {
  const rows = await GET('/api/tickets' + qs(q));
  const statuses = ['active', 'open', 'in_progress', 'on_hold', 'resolved', 'closed'];
  return head(seesTickets() ? 'Tickets' : 'My tickets', `${rows.length} ticket${rows.length === 1 ? '' : 's'}${q.overdue ? ' · SLA overdue' : ''}`,
    `${can('reports.export') && seesTickets() ? '<a class="btn" href="/api/export/tickets.csv">Export CSV</a>' : ''}<button class="btn primary" data-act="new-ticket">+ New ticket</button>`) + `
    <div class="card">
      <form class="toolbar" data-submit="filter-q">
        <input type="search" name="q" value="${esc(q.q || '')}" placeholder="Search subject or number…">
        ${select('status', opts(statuses, q.status, { blank: 'All statuses' }).replace('>Active<', '>Active (not resolved)<'), 'data-change="filter"')}
        ${select('priority', opts(['critical', 'high', 'medium', 'low'], q.priority, { blank: 'Any priority' }), 'data-change="filter"')}
        ${select('type', opts(['incident', 'request', 'problem', 'change'], q.type, { blank: 'Any type' }), 'data-change="filter"')}
        ${seesTickets() ? select('assignee', `<option value="">Anyone</option><option value="me" ${q.assignee === 'me' ? 'selected' : ''}>Assigned to me</option><option value="none" ${q.assignee === 'none' ? 'selected' : ''}>Unassigned</option>` + opts(techs(), q.assignee), 'data-change="filter"') : ''}
        ${select('category', opts(S.meta.categories, q.category, { blank: 'Any category' }), 'data-change="filter"')}
        ${Object.keys(q).length ? '<a class="btn sm" href="#/tickets">Clear</a>' : ''}
      </form>
      ${ticketTable(rows)}
    </div>`;
});

A['new-ticket'] = async (el) => {
  const type = el?.dataset?.type || 'incident';
  let assets = [];
  try { assets = await GET('/api/assets'); } catch { /* ignore */ }
  const preAsset = el?.dataset?.asset || '';
  const cat = type === 'request' ? S.meta.categories.find((c) => /request/i.test(c.name))?.id : '';
  modal(type === 'request' ? 'New service request' : 'New ticket', `
    <div class="form-grid">
      ${field('Type', select('type', opts(['incident', 'request', ...(worksTickets() ? ['problem', 'change'] : [])], type)))}
      ${field('Priority', select('priority', opts(['low', 'medium', 'high', 'critical'], 'medium')))}
      ${field('Subject *', input('subject', '', 'required maxlength="200" placeholder="Short summary of the issue or request" data-input="kb-suggest" autocomplete="off"'), 'full')}
      <div class="full kb-suggest" id="kb-suggest"></div>
      ${field('Category', select('category_id', opts(S.meta.categories, cat, { blank: 'Select…' })))}
      ${field('Related asset', select('asset_id', opts(assets, preAsset, { text: (a) => `${a.tag} — ${a.name}`, blank: 'None' })))}
      ${worksTickets() ? field('Requester', select('requester_id', opts(S.meta.users, S.me.id, { text: (u) => `${u.name}${u.department ? ' · ' + u.department : ''}` }))) : ''}
      ${worksTickets() ? field('Assign to', select('assignee_id', opts(techs(), '', { blank: 'Unassigned' }))) : ''}
      <div class="full" data-dropzone style="display:grid;gap:8px">
        ${field('Description', textarea('description', '', 'rows="5" placeholder="What happened? Steps, error messages, when it started…"'))}
        ${picker('newticket', { label: 'Attach screenshots or files' })}
      </div>
    </div>
    <p class="muted small">SLA targets apply from submission: ${S.meta.sla.map((s) => `${label(s.priority)} ${s.resolve_hours}h`).join(' · ')}.</p>`, {
    submit: 'Submit ticket',
    onSubmit: async (d) => {
      if (!d.subject.trim()) throw new Error('Subject is required');
      const { id } = await api('POST', '/api/tickets', d);
      const errs = S.picked.newticket.length ? await uploadFiles(S.picked.newticket, { entity: 'ticket', entity_id: id }) : [];
      closeModal();
      toast(errs.length ? `Ticket created, but some files failed: ${errs.join(' · ')}` : 'Ticket created', errs.length > 0);
      go(`#/tickets/${id}`);
    },
  });
};

route(/^\/tickets\/(\d+)$/, async (m) => {
  const { ticket: t, comments, history, requester, asset, attachments, feedback } = await GET(`/api/tickets/${m[1]}`);
  S.ticket = t;
  S.ticketRequester = requester;
  S.canned = worksTickets() ? await GET('/api/canned').catch(() => []) : [];
  const filesFor = (cid) => attachments.filter((a) => a.comment_id === cid);
  const items = [
    ...comments.map((c) => ({ at: c.created_at, html: `
      <div class="msg ${c.internal ? 'internal' : ''}"><span class="avatar">${esc(initials(c.author))}</span>
        <div class="bubble"><div class="meta"><b>${esc(c.author)}</b>${c.author_it ? '<span class="badge plain t-info">IT</span>' : ''}${c.internal ? '<span class="badge plain t-warn">Internal note</span>' : ''}${c.source === 'email' ? '<span class="badge plain t-grey">via email</span>' : ''}<span>${fmtDT(c.created_at)}</span></div>
        <div class="text">${esc(c.body)}</div>${fileList(filesFor(c.id))}</div></div>` })),
    ...history.filter((h) => h.details && h.action !== 'create' && h.action !== 'email_reply' && !(h.action === 'attach' && /^(Internal file|File) added/.test(h.details) && attachments.some((a) => a.comment_id && h.details.endsWith(a.filename)))).map((h) => ({ at: h.created_at, html: `<div class="event"><b>${esc(h.actor || 'System')}</b> · ${esc(h.details)} · ${ago(h.created_at)}</div>` })),
  ].sort((a, b) => toDate(a.at) - toDate(b.at));

  const st = worksTickets();
  const props = st ? `
    <form class="card" data-submit="ticket-save">
      <div class="card-h"><h2>Properties</h2><button class="btn primary sm" type="submit">Save</button></div>
      <div class="card-b" style="display:grid;gap:12px">
        ${field('Status', select('status', opts(['open', 'in_progress', 'on_hold', 'resolved', 'closed'], t.status)))}
        ${field('Priority', select('priority', opts(['low', 'medium', 'high', 'critical'], t.priority)))}
        ${field('Assignee', select('assignee_id', opts(techs(), t.assignee_id, { blank: 'Unassigned' })))}
        ${field('Type', select('type', opts(['incident', 'request', 'problem', 'change'], t.type)))}
        ${field('Category', select('category_id', opts(S.meta.categories, t.category_id, { blank: 'Uncategorised' })))}
        ${field('Resolution notes', textarea('resolution', t.resolution, 'rows="3" placeholder="Required when resolving"'))}
        ${t.assignee_id !== S.me.id ? `<button type="button" class="btn sm" data-act="ticket-take">Assign to me</button>` : ''}
      </div>
    </form>` : `
    <div class="card"><div class="card-h"><h2>Details</h2></div><div class="card-b">
      <dl class="kv"><dt>Status</dt><dd>${badge('status', t.status)}</dd><dt>Priority</dt><dd>${badge('priority', t.priority)}</dd>
      <dt>Category</dt><dd>${esc(t.category_name || '—')}</dd><dt>Assigned to</dt><dd>${esc(t.assignee_name || 'Waiting for IT')}</dd></dl>
      ${t.status === 'resolved' ? `<div class="notice" style="margin-top:14px">IT marked this as resolved. Is it fixed?</div>
        <div style="display:flex;gap:8px;margin-top:10px"><button class="btn primary sm" data-act="ticket-close">Yes, close it</button><button class="btn sm" data-act="ticket-reopen">No, reopen</button></div>` : ''}
    </div></div>`;

  return head(esc(t.subject), `${badge('status', t.status)} ${badge('priority', t.priority)} <span class="badge plain t-grey">${esc(label(t.type))}</span>${t.source === 'email' ? ' <span class="badge plain t-grey">Raised by email</span>' : t.source === 'employee_portal' ? ' <span class="badge plain t-grey">Raised on the employee portal</span>' : ''} ${slaChip(t)}`, '',
    `<a href="#/tickets">Tickets</a> / <span class="mono">${esc(t.number)}</span>`) + `
    <div class="detail">
      <div class="stack">
        <div class="card"><div class="card-h"><h2>Description</h2><span class="muted small">Raised ${fmtDT(t.created_at)} by ${esc(t.requester_name)}</span></div>
          <div class="card-b"><div class="prewrap">${t.description ? esc(t.description) : '<span class="muted">No description provided.</span>'}</div>
          ${filesFor(null).length ? `<h3 style="margin:16px 0 8px">Files</h3>${fileList(filesFor(null))}` : ''}</div></div>
        ${t.resolution && !st ? `<div class="card"><div class="card-h"><h2>Resolution</h2></div><div class="card-b prewrap">${esc(t.resolution)}</div></div>` : ''}
        ${feedback ? `<div class="card"><div class="card-h"><h2>Requester feedback</h2><span class="badge t-${feedback.rating >= 4 ? 'ok' : feedback.rating === 3 ? 'warn' : 'bad'}">${feedback.rating}/5</span></div><div class="card-b"><div style="font-size:22px">${'★'.repeat(feedback.rating)}<span style="color:var(--line)">${'★'.repeat(5 - feedback.rating)}</span></div>${feedback.comment ? `<div class="prewrap" style="margin-top:6px">“${esc(feedback.comment)}”</div>` : ''}<div class="muted small" style="margin-top:6px">${fmtDT(feedback.created_at)} · via ${esc(feedback.source)}</div></div></div>`
          : t.requester_id === S.me.id && ['resolved', 'closed'].includes(t.status) ? `<div class="card card-b"><form class="rate-form" data-submit="ticket-rate"><b>How did we do?</b><div class="rate">${[[5, '😀', 'Excellent'], [4, '🙂', 'Good'], [3, '😐', 'OK'], [2, '🙁', 'Poor'], [1, '😠', 'Very poor']].map(([n, e, l]) => `<label title="${l}"><input type="radio" name="rating" value="${n}" required><span>${e}</span><small>${l}</small></label>`).join('')}</div><textarea name="comment" rows="2" placeholder="Anything to add? (optional)"></textarea><div><button class="btn primary" type="submit">Send feedback</button></div></form></div>` : ''}
        <div class="card"><div class="card-h"><h2>Conversation & activity</h2><span class="muted small">${comments.length} comment${comments.length === 1 ? '' : 's'}</span></div>
          <div class="card-b"><div class="timeline">${items.map((i) => i.html).join('') || '<span class="muted">No activity yet.</span>'}</div></div>
          ${t.status !== 'closed' ? `
          <form class="card-b" data-submit="ticket-comment" data-dropzone style="border-top:1px solid var(--line-2);display:grid;gap:10px">
            ${st ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><select data-change="canned-insert" aria-label="Insert a saved reply" style="width:auto;max-width:100%"><option value="">💬 Insert a saved reply…</option>${S.canned.map((c) => `<option value="${c.id}">${esc(c.title)}${c.shared ? '' : ' (mine)'}</option>`).join('')}</select><button type="button" class="btn sm" data-act="kb-link">📄 Link an article</button><a class="small" href="#/canned">Manage saved replies</a></div>` : ''}
            ${textarea('body', '', `rows="3" placeholder="${st ? 'Reply to the requester or add an internal note…' : 'Add more information for IT…'}"`)}
            ${picker('comment')}
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              ${st ? '<label class="check"><input type="checkbox" name="internal"> Internal note (hidden from requester)</label>' : '<span></span>'}
              <button class="btn primary" type="submit">Post</button></div>
          </form>` : ''}
        </div>
      </div>
      <div class="stack">
        ${props}
        <div class="card"><div class="card-h"><h2>SLA</h2>${slaChip(t)}</div><div class="card-b"><dl class="kv">
          <dt>Clock</dt><dd>${S.meta.sla.find((x) => x.priority === t.priority)?.business_hours ? `Business hours<span class="sub">${esc(S.meta.slaCalendar || '')}</span>` : '24×7'}</dd>
          ${t.sla_paused_at ? `<dt>Paused since</dt><dd>${fmtDT(t.sla_paused_at)}</dd>` : ''}${t.sla_paused_minutes ? `<dt>Time on hold</dt><dd>${hours(t.sla_paused_minutes / 60)} (not counted)</dd>` : ''}
          <dt>Response due</dt><dd>${fmtDT(t.response_due)}</dd><dt>First response</dt><dd>${t.first_response_at ? fmtDT(t.first_response_at) : '<span class="muted">Pending</span>'}</dd>
          <dt>Resolve due</dt><dd>${fmtDT(t.resolve_due)}</dd><dt>Resolved</dt><dd>${fmtDT(t.resolved_at)}</dd>
          ${t.closed_at ? `<dt>Closed</dt><dd>${fmtDT(t.closed_at)}</dd>` : ''}</dl></div></div>
        <div class="card"><div class="card-h"><h2>Requester</h2></div><div class="card-b"><dl class="kv">
          <dt>Name</dt><dd>${st ? `<a href="#/people/${requester.id}">${esc(requester.name)}</a>` : esc(requester.name)}</dd>
          <dt>Designation</dt><dd>${esc(requester.designation || '—')}</dd><dt>Department</dt><dd>${esc(requester.department || '—')}</dd>
          <dt>Employee no.</dt><dd class="mono">${esc(requester.emp_code || '—')}</dd><dt>Email</dt><dd>${esc(requester.email || '—')}</dd><dt>Phone</dt><dd>${esc(requester.phone || '—')}</dd><dt>Location</dt><dd>${esc(requester.location || '—')}</dd></dl>
          ${requester.portal_verified ? '' : `<div class="notice" style="margin-top:12px">⚠️ Self-registered on the employee portal and <b>not verified yet</b>. Check they are a genuine employee before sharing anything sensitive.${can('people.manage') ? ` <a href="#/people/${requester.id}">Verify</a>` : ''}</div>`}</div></div>
        ${asset ? `<div class="card"><div class="card-h"><h2>Related asset</h2>${badge('asset', asset.status)}</div><div class="card-b"><a href="#/assets/${asset.id}"><b class="mono">${esc(asset.tag)}</b></a> — ${esc(asset.name)}<div class="muted small">S/N ${esc(asset.serial || '—')}</div></div></div>` : ''}
      </div>
    </div>`;
});

A['ticket-save'] = async (f) => {
  try {
    await api('PATCH', `/api/tickets/${S.ticket.id}`, formData(f));
    toast('Ticket updated');
    await reloadMeta();
    refresh();
  } catch (ex) { toast(ex.message, true); }
};
A['ticket-take'] = async () => {
  try { await api('PATCH', `/api/tickets/${S.ticket.id}`, { assignee_id: S.me.id, ...(S.ticket.status === 'open' ? { status: 'in_progress' } : {}) }); toast('Assigned to you'); refresh(); }
  catch (ex) { toast(ex.message, true); }
};
A['ticket-rate'] = async (f) => {
  const d = formData(f);
  const rating = f.querySelector('input[name=rating]:checked')?.value;
  try { await api('POST', `/api/tickets/${S.ticket.id}/feedback`, { rating, comment: d.comment }); toast('Thank you for your feedback!'); refresh(); } catch (ex) { toast(ex.message, true); }
};
A['ticket-close'] = async () => { try { await api('PATCH', `/api/tickets/${S.ticket.id}`, { status: 'closed' }); toast('Ticket closed. Thank you!'); refresh(); } catch (ex) { toast(ex.message, true); } };
A['ticket-reopen'] = async () => { try { await api('PATCH', `/api/tickets/${S.ticket.id}`, { status: 'open' }); toast('Ticket reopened'); refresh(); } catch (ex) { toast(ex.message, true); } };
A['ticket-comment'] = async (f) => {
  const d = formData(f);
  const pending = S.picked.comment || [];
  if (!d.body.trim() && !pending.length) return toast('Write a reply or attach a file', true);
  const tid = S.ticket.id;
  try {
    let errs = [];
    if (d.body.trim()) {
      const { id } = await api('POST', `/api/tickets/${tid}/comments`, { ...d, has_files: pending.length > 0 });
      if (pending.length) {
        errs = await uploadFiles(pending, { entity: 'ticket', entity_id: tid, comment_id: id });
        await api('POST', `/api/tickets/${tid}/comments/${id}/notify`);
      }
    } else {
      errs = await uploadFiles(pending, { entity: 'ticket', entity_id: tid, internal: d.internal ? 1 : 0 });
    }
    if (errs.length) toast(errs.join(' · '), true);
    refresh();
  } catch (ex) { toast(ex.message, true); }
};

// ================= Assets =================
route(/^\/assets$/, async (m, q) => {
  const rows = await GET('/api/assets' + qs(q));
  if (!can('assets.view')) {
    return head('My equipment', 'IT equipment currently issued to you. Report a problem with any item directly from here.') + `
      <div class="card">${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Asset</th><th>Type</th><th>Serial</th><th>Warranty</th><th></th></tr></thead><tbody>
        ${rows.map((a) => `<tr data-href="/assets/${a.id}"><td><b>${esc(a.name)}</b><span class="sub mono">${esc(a.tag)}</span></td><td>${esc(a.type_name)}</td><td class="mono">${esc(a.serial || '—')}</td><td>${fmtDate(a.warranty_end)}</td>
        <td class="right"><button class="btn sm" data-act="new-ticket" data-asset="${a.id}">Report issue</button></td></tr>`).join('')}</tbody></table></div>` : empty('No equipment is assigned to you.')}</div>`;
  }
  const counts = {};
  for (const a of rows) counts[a.status] = (counts[a.status] || 0) + 1;
  const total = rows.reduce((s, a) => s + (a.cost || 0), 0);
  const today = new Date().toISOString().slice(0, 10);
  return head('Asset inventory', `${rows.length} assets · total value ${money(total)}`,
    `${can('assets.assign') ? '<button class="btn" data-act="xfer" data-picked id="xfer-picked" title="Tick the assets below, then transfer them to another employee">⇄ Transfer</button>' : ''}${can('reports.export') ? '<a class="btn" href="/api/export/assets.csv">Export CSV</a>' : ''}${can('assets.manage') ? '<button class="btn primary" data-act="new-asset">+ Add asset</button>' : ''}`) + `
    <div class="card">
      <form class="toolbar" data-submit="filter-q">
        <input type="search" name="q" value="${esc(q.q || '')}" placeholder="Tag, name, serial, model or holder…">
        ${select('status', opts(['in_stock', 'assigned', 'repair', 'retired', 'lost'], q.status, { blank: 'All statuses' }), 'data-change="filter"')}
        ${select('type', opts(S.meta.asset_types, q.type, { blank: 'All types' }), 'data-change="filter"')}
        ${select('warranty', `<option value="">Any warranty</option><option value="30" ${q.warranty === '30' ? 'selected' : ''}>Expiring ≤ 30 days</option><option value="expired" ${q.warranty === 'expired' ? 'selected' : ''}>Expired</option>`, 'data-change="filter"')}
        ${Object.keys(q).length ? '<a class="btn sm" href="#/assets">Clear</a>' : ''}
        <button type="button" class="btn sm" data-act="labels-print">🏷️ Print labels</button>
        <span class="muted small" style="margin-left:auto">${Object.entries(counts).map(([k, v]) => `${label(k)}: <b>${v}</b>`).join(' · ')}</span>
      </form>
      ${rows.length ? `<div class="table-wrap"><table><thead><tr><th style="width:32px"><input type="checkbox" data-change="label-all" aria-label="Select all assets"></th><th>Tag</th><th>Asset</th><th>Type</th><th>Status</th><th>Assigned to</th><th>Location</th><th>Warranty</th><th class="right">Cost</th></tr></thead><tbody>
        ${rows.map((a) => `<tr data-href="/assets/${a.id}">
          <td><input type="checkbox" class="label-pick" value="${a.id}" data-change="pick-count" aria-label="Select ${esc(a.tag)}"></td>
          <td class="mono nowrap"><b>${esc(a.tag)}</b></td>
          <td><b>${esc(a.name)}</b><span class="sub">${esc([a.brand, a.model].filter(Boolean).join(' '))}${a.serial ? ' · S/N ' + esc(a.serial) : ''}</span></td>
          <td>${esc(a.type_name || '—')}</td><td>${badge('asset', a.status)}</td>
          <td>${a.holder_name ? `${esc(a.holder_name)}<span class="sub">${esc(a.holder_department || '')}</span>` : '<span class="muted">—</span>'}</td>
          <td>${esc(a.location || '—')}</td>
          <td class="nowrap ${a.warranty_end && a.warranty_end < today ? 'muted' : ''}">${fmtDate(a.warranty_end)}</td>
          <td class="right">${money(a.cost)}</td></tr>`).join('')}</tbody></table></div>` : empty('No assets match these filters.')}
    </div>`;
});

function assetForm(a = {}) {
  return `<div class="form-grid">
    ${field('Asset name *', input('name', a.name, 'required placeholder="e.g. Dell Latitude 5440"'), 'full')}
    ${field('Type *', select('type_id', opts(S.meta.asset_types, a.type_id, { blank: 'Select…' }), 'required'))}
    ${field('Asset tag', input('tag', a.tag, 'placeholder="Auto-generated if empty"'))}
    ${field('Brand', input('brand', a.brand))}
    ${field('Model', input('model', a.model))}
    ${field('Serial number', input('serial', a.serial))}
    ${field('Status', select('status', opts(a.status === 'assigned' ? ['assigned'] : ['in_stock', 'repair', 'retired', 'lost'], a.status || 'in_stock')))}
    ${field('Location', input('location', a.location, 'placeholder="Office / floor / room"'))}
    ${field('Vendor', input('vendor', a.vendor))}
    ${field('Purchase date', input('purchase_date', a.purchase_date, 'type="date"'))}
    ${field('Warranty end', input('warranty_end', a.warranty_end, 'type="date"'))}
    ${field('Cost', input('cost', a.cost, 'type="number" min="0" step="0.01"'))}
    ${field('Notes', textarea('notes', a.notes, 'rows="2"'), 'full')}
  </div>`;
}
A['new-asset'] = () => modal('Add asset', assetForm(), {
  submit: 'Add asset',
  onSubmit: async (d) => {
    const { id } = await api('POST', '/api/assets', d);
    closeModal(); toast('Asset added'); go(`#/assets/${id}`);
  },
});

route(/^\/assets\/(\d+)$/, async (m) => {
  const { asset: a, assignments, tickets, history, attachments } = await GET(`/api/assets/${m[1]}`);
  S.asset = a;
  S.assignments = assignments;
  const st = can('assets.view');
  const actions = st ? `
    ${can('assets.manage') ? '<button class="btn" data-act="asset-edit">Edit</button>' : ''}
    <button class="btn" data-act="label-one">🏷️ Print label</button>
    ${can('assets.assign') && a.status === 'in_stock' ? '<button class="btn primary" data-act="asset-assign">Assign to employee</button>' : ''}
    ${can('assets.assign') && a.status === 'assigned' ? `<button class="btn" data-act="asset-print">Print handover form</button><button class="btn" data-act="xfer" data-from="${a.assigned_to}" data-asset="${a.id}">⇄ Transfer</button><button class="btn primary" data-act="asset-return">Return / check in</button>` : ''}
    <button class="btn" data-act="new-ticket" data-asset="${a.id}">Raise ticket</button>` : `<button class="btn primary" data-act="new-ticket" data-asset="${a.id}">Report an issue</button>`;
  const warrantyLeft = a.warranty_end ? Math.round((toDate(a.warranty_end) - Date.now()) / 86400e3) : null;
  return head(`${esc(a.name)}`, `<span class="mono">${esc(a.tag)}</span> ${badge('asset', a.status)} ${warrantyLeft != null ? `<span class="badge plain t-${warrantyLeft < 0 ? 'bad' : warrantyLeft <= 30 ? 'warn' : 'ok'}">${warrantyLeft < 0 ? 'Warranty expired' : `Warranty ${warrantyLeft}d left`}</span>` : ''}`,
    actions, st ? '<a href="#/assets">Assets</a>' : '<a href="#/assets">My equipment</a>') + `
    <div class="detail">
      <div class="stack">
        <div class="card"><div class="card-h"><h2>Details</h2></div><div class="card-b"><dl class="kv cols">
          <dt>Type</dt><dd>${esc(a.type_name || '—')}</dd><dt>Brand / model</dt><dd>${esc([a.brand, a.model].filter(Boolean).join(' ') || '—')}</dd>
          <dt>Serial</dt><dd class="mono">${esc(a.serial || '—')}</dd><dt>Location</dt><dd>${esc(a.location || '—')}</dd>
          <dt>Vendor</dt><dd>${esc(a.vendor || '—')}</dd><dt>Purchased</dt><dd>${fmtDate(a.purchase_date)}</dd>
          <dt>Cost</dt><dd>${money(a.cost)}</dd><dt>Warranty end</dt><dd>${fmtDate(a.warranty_end)}</dd>
          ${a.notes ? `<dt>Notes</dt><dd style="grid-column:span 3" class="prewrap">${esc(a.notes)}</dd>` : ''}
        </dl></div></div>
        <div class="card"><div class="card-h"><h2>Assignment history</h2><span class="muted small">${assignments.length} record${assignments.length === 1 ? '' : 's'}</span></div>
          ${assignments.length ? `<div class="table-wrap"><table><thead><tr><th>Employee</th><th>Issued</th><th>By</th><th>Condition out</th><th>Returned</th><th>Condition in</th></tr></thead><tbody>
          ${assignments.map((s) => `<tr><td>${st ? `<a href="#/people/${s.user_id}">${esc(s.user_name)}</a>` : esc(s.user_name)}<span class="sub">${esc(s.department || '')}</span></td>
            <td class="nowrap">${fmtDate(s.assigned_at)}</td><td>${esc(s.assigned_by_name || '—')}</td><td>${esc(s.condition_out || '—')}</td>
            <td class="nowrap">${s.returned_at ? fmtDate(s.returned_at) : '<span class="badge t-info">With employee</span>'}</td><td>${esc(s.condition_in || '—')}</td></tr>`).join('')}</tbody></table></div>` : empty('Never assigned.')}
        </div>
        <div class="card"><div class="card-h"><h2>Tickets for this asset</h2></div>
          ${tickets.length ? `<div class="table-wrap"><table><tbody>${tickets.map((t) => `<tr data-href="/tickets/${t.id}"><td class="mono">${esc(t.number)}</td><td>${esc(t.subject)}</td><td>${badge('status', t.status)}</td><td class="muted right">${fmtDate(t.created_at)}</td></tr>`).join('')}</tbody></table></div>` : empty('No tickets logged against this asset.')}
        </div>
      </div>
      <div class="stack">
        <div class="card"><div class="card-h"><h2>Current holder</h2></div><div class="card-b">
          ${a.holder_name ? `<div style="display:flex;gap:10px;align-items:center"><span class="avatar">${esc(initials(a.holder_name))}</span><div>${st ? `<a href="#/people/${a.assigned_to}"><b>${esc(a.holder_name)}</b></a>` : `<b>${esc(a.holder_name)}</b>`}<div class="muted small">${esc(a.holder_code || '')} · ${esc(a.holder_department || '')}</div></div></div>`
            : `<span class="muted">Not assigned — ${esc(label(a.status))}</span>`}
        </div></div>
        ${st ? `<div class="card" data-dropzone><div class="card-h"><h2>Documents</h2><span class="muted small">${attachments.length}</span></div>
          <div class="card-b" style="display:grid;gap:12px">
            ${fileList(attachments) || '<span class="muted small">Invoices, warranty certificates, signed handover forms, photos…</span>'}
            ${can('assets.manage') ? picker('asset', { label: 'Upload documents', upload: { entity: 'asset', entity_id: a.id } }) : ''}
          </div></div>` : ''}
        ${st && history.length ? `<div class="card"><div class="card-h"><h2>Activity</h2></div><div class="card-b"><div class="timeline">
          ${history.map((h) => `<div class="small"><b>${esc(h.actor || 'System')}</b> · ${esc(h.details || h.action)}<div class="muted">${fmtDT(h.created_at)}</div></div>`).join('')}</div></div></div>` : ''}
      </div>
    </div>`;
});

A['asset-edit'] = () => modal(`Edit ${S.asset.tag}`, assetForm(S.asset), {
  onSubmit: async (d) => { await api('PUT', `/api/assets/${S.asset.id}`, d); closeModal(); toast('Asset updated'); refresh(); },
});
A['asset-assign'] = () => modal(`Assign ${S.asset.tag}`, `
  <p class="muted" style="margin:0">${esc(S.asset.name)}${S.asset.serial ? ' · S/N ' + esc(S.asset.serial) : ''}</p>
  <div class="form-grid">
    ${field('Employee *', select('user_id', opts(S.meta.users, '', { text: (u) => `${u.name} (${u.emp_code || '—'})${u.department ? ' · ' + u.department : ''}`, blank: 'Select employee…' }), 'required'), 'full')}
    ${field('Condition at issue', select('condition_out', opts(['New', 'Good', 'Fair', 'Damaged'].map((x) => ({ id: x, name: x })), 'Good')))}
    ${field('Expected return (optional)', input('expected_return', '', 'type="date"'))}
    ${field('Notes / accessories issued', textarea('notes', '', 'rows="2" placeholder="Charger, bag, mouse…"'), 'full')}
  </div>`, {
  submit: 'Assign',
  onSubmit: async (d) => {
    if (!d.user_id) throw new Error('Choose an employee');
    await api('POST', `/api/assets/${S.asset.id}/assign`, d);
    closeModal(); toast('Asset assigned. You can print the handover form now.'); refresh();
  },
});
A['asset-return'] = () => modal(`Check in ${S.asset.tag}`, `
  <p class="muted" style="margin:0">Returning from <b>${esc(S.asset.holder_name)}</b></p>
  <div class="form-grid">
    ${field('Condition on return', select('condition_in', opts(['Good', 'Fair', 'Damaged', 'Missing accessories'].map((x) => ({ id: x, name: x })), 'Good')))}
    ${field('Move asset to', select('status_after', opts(['in_stock', 'repair', 'retired', 'lost'], 'in_stock')))}
    ${field('Notes', textarea('notes', '', 'rows="2"'), 'full')}
  </div>`, {
  submit: 'Check in',
  onSubmit: async (d) => { await api('POST', `/api/assets/${S.asset.id}/return`, d); closeModal(); toast('Asset checked in'); refresh(); },
});
// Transfer equipment from one employee to another in one step.
// data-from = current holder; data-asset (optional) = just that asset, otherwise pick from everything they hold.
// data-picked = the assets ticked in the inventory (may be held by different people).
A['xfer'] = async (el) => {
  const picked = el.dataset.picked != null;
  const fromId = picked ? null : Number(el.dataset.from);
  let only;
  if (picked) {
    const ids = [...document.querySelectorAll('.label-pick:checked')].map((c) => Number(c.value));
    if (!ids.length) return toast('Tick the assets you want to transfer first', true);
    let rows;
    try { rows = await GET('/api/assets?status=assigned'); } catch (ex) { return toast(ex.message, true); }
    only = rows.filter((a) => ids.includes(a.id));
    const skipped = ids.length - only.length;
    if (!only.length) return toast('None of the ticked assets are with anyone. Use "Assign to employee" for items in stock.', true);
    if (skipped) toast(`${skipped} ticked item${skipped === 1 ? ' is' : 's are'} not assigned to anyone and ${skipped === 1 ? 'was' : 'were'} left out`);
  } else {
    let held;
    try { held = await GET(`/api/assets?holder=${fromId}&status=assigned`); } catch (ex) { return toast(ex.message, true); }
    only = el.dataset.asset ? held.filter((a) => a.id === Number(el.dataset.asset)) : held;
    if (!only.length) return toast('This person has no equipment to transfer', true);
  }
  const from = only[0];
  const holders = new Set(only.map((a) => a.assigned_to));
  const people = S.meta.users.filter((u) => u.id !== fromId);
  const one = only.length === 1;
  const fromLine = holders.size === 1
    ? `From <b>${esc(from.holder_name)}</b>${from.holder_code ? ` <span class="mono small">${esc(from.holder_code)}</span>` : ''}${from.holder_department ? ' · ' + esc(from.holder_department) : ''}`
    : `From <b>${holders.size} different people</b> (shown next to each item)`;
  modal(one ? `Transfer ${only[0].tag}` : holders.size === 1 ? `Transfer equipment from ${from.holder_name}` : `Transfer ${only.length} items`, `
    <p class="muted" style="margin:0">${fromLine}</p>
    ${one ? `<div class="notice" style="margin:0"><b class="mono">${esc(only[0].tag)}</b> · ${esc(only[0].name)}${only[0].serial ? ` · S/N <span class="mono">${esc(only[0].serial)}</span>` : ''}</div>`
    : `<div><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><b class="small">Equipment to transfer</b>
        <button type="button" class="btn sm" data-act="xfer-all">Untick all</button></div>
      <div class="ct-pick" id="xfer-assets" style="max-height:200px">${only.map((a) => `<label class="check"><input type="checkbox" name="a${a.id}" checked>
        <span><b class="mono">${esc(a.tag)}</b> ${esc(a.name)} <span class="muted small">${esc(a.type_name || '')}${a.serial ? ' · S/N ' + esc(a.serial) : ''}${holders.size > 1 ? ` · with ${esc(a.holder_name)}` : ''}</span></span></label>`).join('')}</div></div>`}
    <label>Transfer to *
      <input type="search" placeholder="Search name or employee no…" data-input="xfer-filter" aria-label="Search employees" style="margin-bottom:6px">
      <select name="to_user_id" id="xfer-to" size="6" required>${people.map((u) => `<option value="${u.id}" data-text="${esc((u.name + ' ' + (u.emp_code || '') + ' ' + (u.department || '')).toLowerCase())}">${esc(u.name)}${u.emp_code ? ` (${esc(u.emp_code)})` : ''}${u.department ? ' · ' + esc(u.department) : ''}</option>`).join('')}</select></label>
    <div class="form-grid">
      ${field('Condition at handover', select('condition', opts(['Good', 'New', 'Fair', 'Damaged', 'Missing accessories'].map((x) => ({ id: x, name: x })), 'Good')))}
      ${field('Notes (optional)', input('notes', '', 'placeholder="Reason, accessories handed over…"'))}
    </div>
    <p class="muted small" style="margin:0">Both people keep the record in their history, and each gets an email confirming the handover.</p>`, {
    submit: 'Transfer',
    onSubmit: async (d) => {
      if (!d.to_user_id) throw new Error('Choose who receives the equipment');
      const ids = one ? [only[0].id] : Object.keys(d).filter((k) => /^a\d+$/.test(k) && d[k]).map((k) => Number(k.slice(1)));
      if (!ids.length) throw new Error('Tick at least one item');
      const r = await api('POST', '/api/assets/transfer', { ...(fromId ? { from_user_id: fromId } : {}), to_user_id: Number(d.to_user_id), asset_ids: ids, condition: d.condition, notes: d.notes });
      const to = people.find((u) => u.id === Number(d.to_user_id));
      closeModal(); toast(`${r.transferred === 1 ? r.tags[0] : r.transferred + ' items'} transferred to ${to ? to.name : 'the new holder'}`); refresh();
    },
  });
};
A['xfer-filter'] = (el) => {
  const q = el.value.trim().toLowerCase();
  const sel = $('#xfer-to');
  sel.querySelectorAll('option').forEach((o) => { o.hidden = !!q && !o.dataset.text.includes(q); });
  const first = [...sel.options].find((o) => !o.hidden);
  if (first && (!sel.selectedOptions[0] || sel.selectedOptions[0].hidden)) sel.value = first.value;
};
A['xfer-all'] = (el) => {
  const boxes = [...document.querySelectorAll('#xfer-assets input[type=checkbox]')];
  const on = !boxes.every((b) => b.checked);
  boxes.forEach((b) => { b.checked = on; });
  el.textContent = on ? 'Untick all' : 'Tick all';
};
A['asset-print'] = () => {
  const a = S.asset;
  const s = S.assignments.find((x) => !x.returned_at) || {};
  $('#print-area').innerHTML = `
    <h1>IT Equipment Handover Form</h1><div>DIFM · Information Technology Department · Ref ${esc(a.tag)}-${esc(String(s.id || ''))}</div>
    <h3 style="margin-top:16px">Employee</h3>
    <table><tr><th>Name</th><td>${esc(s.user_name || a.holder_name)}</td><th>Employee code</th><td>${esc(s.emp_code || a.holder_code || '')}</td></tr>
    <tr><th>Department</th><td>${esc(s.department || a.holder_department || '')}</td><th>Date issued</th><td>${fmtDate(s.assigned_at)}</td></tr></table>
    <h3>Equipment</h3>
    <table><tr><th>Asset tag</th><td>${esc(a.tag)}</td><th>Type</th><td>${esc(a.type_name || '')}</td></tr>
    <tr><th>Description</th><td>${esc(a.name)}</td><th>Brand / model</th><td>${esc([a.brand, a.model].filter(Boolean).join(' '))}</td></tr>
    <tr><th>Serial number</th><td>${esc(a.serial || '')}</td><th>Condition</th><td>${esc(s.condition_out || '')}</td></tr>
    <tr><th>Accessories / notes</th><td colspan="3">${esc(s.notes || '')}</td></tr></table>
    <h3>Terms</h3>
    <ol><li>The equipment remains the property of the company and is issued for business use only.</li>
    <li>The employee is responsible for reasonable care and must report loss, theft or damage to IT immediately.</li>
    <li>Software may not be installed without IT approval. Company security policies apply.</li>
    <li>The equipment must be returned to IT on request, on transfer, or on leaving the company.</li></ol>
    <div class="sig"><div>Employee signature &amp; date</div><div>Issued by (IT): ${esc(s.assigned_by_name || S.me.name)}</div></div>`;
  window.print();
};

route(/^\/assignments$/, async () => {
  const rows = await GET('/api/assignments');
  return head('Equipment assignments', 'Every check-out and check-in across the company.',
    can('reports.export') ? '<a class="btn" href="/api/export/assignments.csv">Export CSV</a>' : '') + `
    <div class="card">${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Asset</th><th>Employee</th><th>Issued</th><th>Issued by</th><th>Condition</th><th>Returned</th></tr></thead><tbody>
      ${rows.map((s) => `<tr data-href="/assets/${s.asset_id}"><td><b class="mono">${esc(s.tag)}</b><span class="sub">${esc(s.asset_name)}</span></td>
        <td>${esc(s.user_name)}<span class="sub">${esc(s.department || '')}</span></td><td class="nowrap">${fmtDate(s.assigned_at)}</td><td>${esc(s.assigned_by_name || '—')}</td>
        <td>${esc(s.condition_out || '—')}${s.condition_in ? ' → ' + esc(s.condition_in) : ''}</td>
        <td>${s.returned_at ? fmtDate(s.returned_at) : '<span class="badge t-info">Active</span>'}</td></tr>`).join('')}</tbody></table></div>` : empty('No assignments yet.')}</div>`;
});

// ================= Projects =================
route(/^\/projects$/, async () => {
  const rows = await GET('/api/projects');
  return head('IT projects', 'Plan and track IT initiatives, owners and tasks.', can('projects.manage') ? '<button class="btn primary" data-act="new-project">+ New project</button>' : '') +
    (rows.length ? `<div class="proj-grid">${rows.map((p) => {
      const pct = p.task_total ? Math.round((p.task_done / p.task_total) * 100) : 0;
      return `<div class="card proj" data-href="/projects/${p.id}">
        <div class="row"><span class="mono">${esc(p.code || '')}</span>${badge('project', p.status)}</div>
        <h2>${esc(p.name)}</h2>
        <div class="muted small" style="min-height:34px">${esc((p.description || '').slice(0, 110))}</div>
        <div class="progress"><i style="width:${pct}%"></i></div>
        <div class="row"><span>${p.task_done}/${p.task_total} tasks · ${pct}%</span><span>${badge('priority', p.priority)}</span></div>
        <div class="row"><span>Lead: <b style="color:var(--ink)">${esc(p.manager_name || '—')}</b></span><span>${fmtDate(p.start_date)} → ${fmtDate(p.end_date)}</span></div>
      </div>`;
    }).join('')}</div>` : `<div class="card">${empty('No projects yet.')}</div>`);
});

function projectForm(p = {}) {
  return `<div class="form-grid">
    ${field('Project name *', input('name', p.name, 'required'), 'full')}
    ${field('Code', input('code', p.code, 'placeholder="Auto e.g. PRJ-003"'))}
    ${field('Project lead', select('manager_id', opts(techs(), p.manager_id ?? S.me.id, { blank: '—' })))}
    ${field('Status', select('status', opts(['planned', 'active', 'on_hold', 'completed', 'cancelled'], p.status || 'planned')))}
    ${field('Priority', select('priority', opts(['low', 'medium', 'high', 'critical'], p.priority || 'medium')))}
    ${field('Start date', input('start_date', p.start_date, 'type="date"'))}
    ${field('Target end date', input('end_date', p.end_date, 'type="date"'))}
    ${field('Budget', input('budget', p.budget, 'type="number" min="0" step="1"'))}
    ${field('Description / scope', textarea('description', p.description, 'rows="3"'), 'full')}
  </div>`;
}
A['new-project'] = () => modal('New project', projectForm(), {
  submit: 'Create project',
  onSubmit: async (d) => { const { id } = await api('POST', '/api/projects', d); closeModal(); toast('Project created'); go(`#/projects/${id}`); },
});

route(/^\/projects\/(\d+)$/, async (m) => {
  const { project: p, members, tasks } = await GET(`/api/projects/${m[1]}`);
  S.project = p; S.members = members; S.tasks = tasks;
  const cols = [['todo', 'To do'], ['in_progress', 'In progress'], ['review', 'Review'], ['done', 'Done']];
  const today = new Date().toISOString().slice(0, 10);
  const done = tasks.filter((t) => t.status === 'done').length;
  const pct = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  return head(esc(p.name), `<span class="mono">${esc(p.code || '')}</span> ${badge('project', p.status)} ${badge('priority', p.priority)}`,
    `${can('projects.manage') ? '<button class="btn" data-act="project-edit">Edit project</button>' : ''}${can('projects.tasks') ? '<button class="btn primary" data-act="task-new">+ Add task</button>' : ''}`, '<a href="#/projects">Projects</a>') + `
    <div class="grid g3" style="margin-bottom:16px">
      <div class="card"><div class="card-h"><h2>Overview</h2></div><div class="card-b"><dl class="kv">
        <dt>Lead</dt><dd>${esc(p.manager_name || '—')}</dd><dt>Timeline</dt><dd>${fmtDate(p.start_date)} → ${fmtDate(p.end_date)}</dd>
        <dt>Budget</dt><dd>${money(p.budget)}</dd><dt>Progress</dt><dd><div class="progress" style="margin:6px 0 4px"><i style="width:${pct}%"></i></div>${done}/${tasks.length} tasks · ${pct}%</dd></dl></div></div>
      <div class="card"><div class="card-h"><h2>Scope</h2></div><div class="card-b prewrap">${esc(p.description || '—')}</div></div>
      <div class="card"><div class="card-h"><h2>Team</h2>${can('projects.manage') ? '<button class="btn sm" data-act="member-add">+ Add</button>' : ''}</div><div class="card-b"><div class="chips">
        ${members.map((u) => `<span class="chip" title="${esc(u.designation || '')}">${esc(u.name)}${can('projects.manage') ? `<button data-act="member-remove" data-id="${u.id}" aria-label="Remove ${esc(u.name)}">×</button>` : '<span style="width:6px"></span>'}</span>`).join('') || '<span class="muted">No members yet.</span>'}
      </div></div></div>
    </div>
    <p class="muted small">Drag cards between columns to update status. Click a card to edit.</p>
    <div class="kanban">${cols.map(([k, name]) => {
      const list = tasks.filter((t) => t.status === k);
      return `<div class="col" data-col="${k}"><div class="col-h"><span>${name}</span><span class="badge plain t-grey">${list.length}</span></div>
        ${list.map((t) => `<div class="task" draggable="true" data-task="${t.id}" data-act="task-edit" data-id="${t.id}">
          <div class="t-title">${esc(t.title)}</div>
          <div class="t-meta"><span>${esc(t.assignee_name || 'Unassigned')}</span>
          <span class="${t.due_date && t.due_date < today && t.status !== 'done' ? 'overdue' : ''}">${t.due_date ? fmtDate(t.due_date) : ''}</span></div>
          <div style="margin-top:6px">${badge('priority', t.priority)}</div></div>`).join('')}
      </div>`;
    }).join('')}</div>`;
});

A['project-edit'] = () => modal('Edit project', projectForm(S.project), {
  onSubmit: async (d) => { await api('PUT', `/api/projects/${S.project.id}`, d); closeModal(); toast('Project updated'); refresh(); },
});
A['member-add'] = () => modal('Add team member', field('Person', select('user_id', opts(techs().filter((u) => !S.members.some((m) => m.id === u.id)), '', { text: (u) => `${u.name}${u.designation ? ' · ' + u.designation : ''}`, blank: 'Select…' }))), {
  size: 'sm', submit: 'Add',
  onSubmit: async (d) => { await api('POST', `/api/projects/${S.project.id}/members`, d); closeModal(); refresh(); },
});
A['member-remove'] = async (el) => { try { await api('DELETE', `/api/projects/${S.project.id}/members/${el.dataset.id}`); refresh(); } catch (ex) { toast(ex.message, true); } };

function taskForm(t = {}) {
  const people = S.members.length ? S.members : techs();
  return `<div class="form-grid">
    ${field('Title *', input('title', t.title, 'required'), 'full')}
    ${field('Assignee', select('assignee_id', opts(people, t.assignee_id, { blank: 'Unassigned' })))}
    ${field('Status', select('status', opts(['todo', 'in_progress', 'review', 'done'], t.status || 'todo')))}
    ${field('Priority', select('priority', opts(['low', 'medium', 'high', 'critical'], t.priority || 'medium')))}
    ${field('Due date', input('due_date', t.due_date, 'type="date"'))}
    ${field('Description', textarea('description', t.description, 'rows="3"'), 'full')}
  </div>`;
}
A['task-new'] = () => modal('New task', taskForm(), {
  submit: 'Add task',
  onSubmit: async (d) => { await api('POST', `/api/projects/${S.project.id}/tasks`, d); closeModal(); refresh(); },
});
A['task-edit'] = (el) => {
  const t = S.tasks.find((x) => String(x.id) === el.dataset.id);
  modal('Edit task', taskForm(t), {
    onSubmit: async (d) => { await api('PATCH', `/api/tasks/${t.id}`, d); closeModal(); refresh(); },
    danger: can('projects.manage') ? { label: 'Delete task', confirm: 'Delete this task?', run: async () => { await api('DELETE', `/api/tasks/${t.id}`); closeModal(); refresh(); } } : null,
  });
};
// Drag & drop (delegated)
document.addEventListener('dragstart', (e) => {
  const c = e.target.closest?.('[data-task]');
  if (c) { e.dataTransfer.setData('text/plain', c.dataset.task); c.classList.add('dragging'); }
});
document.addEventListener('dragend', (e) => e.target.closest?.('[data-task]')?.classList.remove('dragging'));
document.addEventListener('dragover', (e) => {
  const col = e.target.closest?.('[data-col]');
  if (col) { e.preventDefault(); col.classList.add('over'); }
});
document.addEventListener('dragleave', (e) => {
  const col = e.target.closest?.('[data-col]');
  if (col && !col.contains(e.relatedTarget)) col.classList.remove('over');
});
document.addEventListener('drop', async (e) => {
  const col = e.target.closest?.('[data-col]');
  if (!col) return;
  e.preventDefault();
  col.classList.remove('over');
  const id = e.dataTransfer.getData('text/plain');
  const t = S.tasks?.find((x) => String(x.id) === id);
  if (!t || t.status === col.dataset.col) return;
  try { await api('PATCH', `/api/tasks/${id}`, { status: col.dataset.col }); refresh(); } catch (ex) { toast(ex.message, true); }
});

// ================= People & access =================
const roleChip = (u) => (u.is_master ? '<span class="badge t-bad" title="Full access. Only the owner or an Administrator can change this account.">★ Master</span>'
  : `<span class="badge plain t-info">${esc(u.role_name || 'Employee')}</span>`);
/** Roles this person may hand out: only those whose permissions they hold themselves. */
const grantableRoles = () => S.meta.roles.filter((r) => S.me.is_master || r.permissions.every((p) => can(p)));
function permSummary(perms) {
  if (!perms?.length) return '<span class="muted small">Self-service only: raise and follow their own tickets, see equipment issued to them.</span>';
  const groups = {};
  for (const p of S.meta.permissions) if (perms.includes(p.key)) (groups[p.group] ||= []).push(p.label);
  return `<div class="perm-summary">${Object.entries(groups).map(([g, l]) => `<div><b>${esc(g)}</b><span>${l.map(esc).join(' · ')}</span></div>`).join('')}</div>`;
}
function genPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const nums = '23456789';
  const rnd = (set) => set[crypto.getRandomValues(new Uint32Array(1))[0] % set.length];
  let pw = '';
  while (!(/[A-Za-z]/.test(pw) && /\d/.test(pw))) pw = Array.from({ length: 13 }, () => rnd(chars)).join('') + rnd(nums);
  return pw;
}
const mfaBadge = (u) => (u.totp_enabled ? '<span class="badge plain t-ok" title="Two-factor sign-in is on">2FA on</span>'
  : u.mfa_required ? '<span class="badge plain t-warn" title="Will be asked to set up 2FA at next password sign-in">2FA required</span>' : '<span class="muted small">Off</span>');
const signInText = (u) => (u.must_change_password ? '<span class="badge plain t-warn">Temporary password</span>'
  : u.last_login ? `<span class="muted small">${ago(u.last_login)}</span>` : '<span class="muted small">Never</span>');

route(/^\/people$/, async (m, q) => {
  const rows = await GET('/api/users' + qs(q));
  return head('People', `${rows.length} ${q.active === 'all' ? '' : q.active === 'inactive' ? 'inactive ' : 'active '}${rows.length === 1 ? 'person' : 'people'}`,
    `${can('reports.export') ? '<a class="btn" href="/api/export/users.csv">Export CSV</a>' : ''}${can('roles.manage') ? '<a class="btn" href="#/roles">Roles & permissions</a>' : ''}${can('people.manage') ? '<button class="btn primary" data-act="user-new">+ Add user</button>' : ''}`) + `
    <div class="card">
      <form class="toolbar" data-submit="filter-q">
        <input type="search" name="q" value="${esc(q.q || '')}" placeholder="Name, email or employee code…">
        ${select('department', opts(S.meta.departments, q.department, { blank: 'All departments' }), 'data-change="filter"')}
        ${select('role', opts(S.meta.roles, q.role, { blank: 'Any role' }), 'data-change="filter"')}
        ${select('active', `<option value="">Active</option><option value="inactive" ${q.active === 'inactive' ? 'selected' : ''}>Inactive</option><option value="all" ${q.active === 'all' ? 'selected' : ''}>Everyone</option><option value="unverified" ${q.active === 'unverified' ? 'selected' : ''}>Waiting for verification</option>`, 'data-change="filter"')}
      </form>
      ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Person</th><th>Code</th><th>Designation</th><th>Department</th><th>Access</th><th>2FA</th><th>Last sign-in</th><th>Assets</th><th>Status</th></tr></thead><tbody>
        ${rows.map((u) => `<tr data-href="/people/${u.id}">
          <td><div style="display:flex;gap:10px;align-items:center"><span class="avatar">${esc(initials(u.name))}</span><div><b>${esc(u.name)}</b><span class="sub">${esc(realEmail(u.email) || (u.emp_code ? 'No email' : ''))}</span></div></div></td>
          <td class="mono">${esc(u.emp_code || '—')}</td><td>${esc(u.designation || '—')}</td><td>${esc(u.department || '—')}</td>
          <td>${roleChip(u)}</td><td>${mfaBadge(u)}</td><td>${signInText(u)}</td><td>${u.asset_count}</td>
          <td>${u.active ? (u.portal_verified ? '<span class="badge t-ok">Active</span>' : '<span class="badge t-warn" title="Registered themselves on the employee portal">Unverified</span>') : '<span class="badge t-grey">Inactive</span>'}</td></tr>`).join('')}
      </tbody></table></div>` : empty('No people match these filters.')}
    </div>`;
});

function userForm(u = {}) {
  const editing = !!u.id;
  const self = u.id === S.me.id;
  const roles = grantableRoles();
  const roleLocked = u.is_master || (self && !S.me.is_master);
  const startRole = u.role_id || S.meta.roles.find((r) => r.code === 'employee')?.id;
  const startDef = S.meta.roles.find((r) => r.id === startRole);
  const roleField = roleLocked
    ? `<div class="full"><b>Access</b><div style="margin-top:6px">${roleChip(u)} <span class="muted small">${u.is_master ? 'The master account always has full access.' : 'You cannot change your own role.'}</span></div></div>`
    : `${field('Role (what they can do) *', select('role_id', opts(roles, startRole), 'data-change="role-preview"'), 'full')}
       <div class="full role-preview" id="role-perms">${startDef ? `<p class="muted small" style="margin:0 0 6px">${esc(startDef.description || '')}</p>${permSummary(startDef.permissions)}` : ''}</div>
       ${roles.length < S.meta.roles.length ? '<p class="muted small full" style="margin:0">Some roles are hidden because they include permissions you don\'t have.</p>' : ''}`;
  return `<div class="form-grid">
    ${field('Full name *', input('name', u.name, 'required'))}
    ${field('Work email', input('email', realEmail(u.email), 'type="email" placeholder="Leave empty for staff without email"'))}
    ${field('Employee code', input('emp_code', u.emp_code, 'placeholder="e.g. IT-021"'))}
    ${field('Phone', input('phone', u.phone))}
    ${field('Department', select('department_id', opts(S.meta.departments, u.department_id, { blank: '—' })))}
    ${field('Designation', select('designation_id', opts(S.meta.designations, u.designation_id, { text: (g) => `${g.title}${g.department ? ' (' + g.department + ')' : ''}`, blank: '—' })))}
    ${field('Reports to', select('manager_id', opts(S.meta.users.filter((x) => x.id !== u.id), u.manager_id, { blank: '—' })))}
    ${field('Contract', select('contract_id', opts(S.meta.contracts, u.contract_id, { text: (c) => `${c.code} · ${c.name}`, blank: '—' })))}
    ${field('Location', input('location', u.location, 'placeholder="Office / site"'))}
    ${field('Joined on', input('joined_on', u.joined_on, 'type="date"'))}
    <div></div>
    ${roleField}
    <div class="full pw-box">
      <label>${editing ? 'Reset password (leave blank to keep the current one)' : S.auth.sso ? 'Temporary password (optional: they can use Microsoft sign-in)' : 'Temporary password *'}
        <div style="display:flex;gap:8px">${input('password', '', `type="password" autocomplete="new-password" placeholder="Min 8 characters, a letter and a number" ${editing || S.auth.sso ? '' : 'required'}`)}
        <button type="button" class="btn" data-act="gen-password">Generate</button></div></label>
      ${self ? '' : `<label class="check"><input type="checkbox" name="must_change" checked> Must choose their own password at first sign-in</label>`}
      ${editing ? '' : '<label class="check"><input type="checkbox" name="send_welcome" checked> Send a welcome email with the sign-in link (the password is never emailed)</label>'}
    </div>
    ${editing && !self && !u.is_master ? `<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Account active (untick to block sign-in immediately)</label>` : ''}
    ${editing && !self && u.is_master ? '<p class="muted small full" style="margin:0">🔒 You can update the master\'s details, password and two-factor sign-in. Their access level, account status and master ownership stay with the master.</p>' : ''}
    ${editing && !self && u.totp_enabled ? '<label class="check full"><input type="checkbox" name="reset_mfa"> Reset two-factor sign-in (lost phone). They set it up again at their next sign-in.</label>' : ''}
    ${u.sso_linked ? '<label class="check full"><input type="checkbox" name="unlink_sso"> Unlink Microsoft 365 account (re-links automatically by email on their next Microsoft sign-in)</label>' : ''}
  </div>
  ${S.auth.sso ? '<p class="muted small" style="margin:0">With Microsoft 365 sign-in, the email here must match their Microsoft sign-in address.</p>' : ''}`;
}
A['role-preview'] = (el) => {
  const r = S.meta.roles.find((x) => String(x.id) === el.value);
  $('#role-perms').innerHTML = r ? `<p class="muted small" style="margin:0 0 6px">${esc(r.description || '')}</p>${permSummary(r.permissions)}` : '';
};
A['gen-password'] = (el) => {
  const inp = el.closest('label').querySelector('input[name=password]');
  inp.type = 'text';
  inp.value = genPassword();
  inp.select();
  toast('Password generated. Copy it now and share it with the person securely (not by email).');
};
function userPayload(d, editing) {
  const out = { ...d };
  if (!out.password) delete out.password;
  if (editing && !('role_id' in d)) delete out.role_id;
  if (!out.unlink_sso) delete out.unlink_sso;
  if (!out.reset_mfa) delete out.reset_mfa;
  return out;
}
A['user-new'] = () => modal('Add user', userForm(), {
  submit: 'Create user',
  onSubmit: async (d) => {
    const body = userPayload(d, false);
    const { id } = await api('POST', '/api/users', body);
    await reloadMeta();
    closeModal();
    if (body.password) {
      modal('User created', `<p style="margin:0">Give these sign-in details to <b>${esc(body.name)}</b> in person or by phone. Don't send the password by email.</p>
        <dl class="kv"><dt>Sign in at</dt><dd class="mono">${esc(location.origin)}</dd><dt>Email</dt><dd class="mono">${esc(body.email)}</dd><dt>Temporary password</dt><dd class="mono">${esc(body.password)}</dd></dl>
        <p class="muted small" style="margin:0">${body.must_change ? 'They will be asked to choose their own password the first time they sign in. ' : ''}This password will not be shown again.</p>`);
    } else toast('User created');
    go(`#/people/${id}`);
  },
});
A['user-edit'] = () => modal(`Edit ${S.person.name}`, userForm(S.person), {
  onSubmit: async (d) => {
    await api('PUT', `/api/users/${S.person.id}`, userPayload(d, true));
    await reloadMeta();
    closeModal();
    toast(d.password ? 'Saved. Password reset and their other sessions signed out.' : 'Saved');
    if (S.person.id === S.me.id) return boot();
    refresh();
  },
});
A['user-verify'] = async () => {
  try { await api('PUT', `/api/users/${S.person.id}`, { verify: true }); toast(`${S.person.name} verified`); refresh(); } catch (ex) { toast(ex.message, true); }
};
A['make-master'] = () => modal('Transfer master account', `
  <div class="notice">You are about to make <b>${esc(S.person.name)}</b> the master account. They will get full control of IT Hub, including over your account.
  You will stay an <b>Administrator</b>, but the new master can change or remove that.</div>
  ${field('Confirm with your password', input('password', '', 'type="password" required autocomplete="current-password"'))}`, {
  submit: 'Transfer master', size: 'sm',
  onSubmit: async (d) => {
    await api('POST', `/api/users/${S.person.id}/make-master`, { password: d.password });
    closeModal();
    toast(`${S.person.name} is now the master account`);
    await boot();
  },
});

route(/^\/people\/(\d+)$/, async (m) => {
  const { user: u, access, assets, assignments, tickets } = await GET(`/api/users/${m[1]}`);
  S.person = u;
  const editBtn = (access.canEdit && !u.portal_verified ? '<button class="btn primary" data-act="user-verify">✓ Verify employee</button>' : '') +
    (access.canEdit ? '<button class="btn" data-act="user-edit">Edit</button>' : '');
  const masterBtn = S.me.is_master && !u.is_master && u.active ? '<button class="btn" data-act="make-master">Make master</button>' : '';
  return head(esc(u.name), `${esc(u.designation || 'No designation')} · ${esc(u.department || 'No department')} ${roleChip(u)} ${u.active ? '' : '<span class="badge t-grey">Inactive</span>'}`,
    `${editBtn}${masterBtn}${worksTickets() ? '<button class="btn primary" data-act="new-ticket">Raise ticket for them</button>' : ''}`, '<a href="#/people">People</a>') + `
    <div class="detail">
      <div class="stack">
        <div class="card"><div class="card-h"><h2>Access</h2>${roleChip(u)}</div><div class="card-b" style="display:grid;gap:12px">
          ${u.is_master ? '<div class="notice">This is the <b>master account</b>. It has every permission, can always sign in with its password (even when Microsoft sign-in is required). Its details and password can be changed by its owner or an Administrator; its access cannot be reduced.</div>' : ''}
          ${u.portal_verified ? '' : `<div class="notice">Registered themselves on the employee portal${u.registered_via === 'portal' ? '' : ''}. Check the name and employee number against HR records, then click <b>Verify employee</b>.</div>`}
          ${permSummary(access.permissions)}
          ${!access.canEdit && can('people.manage') && u.id !== S.me.id ? `<p class="muted small" style="margin:0">🔒 ${esc(access.reason)}</p>` : ''}
        </div></div>
        ${can('assets.view') || u.id === S.me.id ? `<div class="card"><div class="card-h"><h2>Equipment currently held</h2><span class="muted small">${assets.length} item${assets.length === 1 ? '' : 's'}${assets.length && can('assets.assign') ? ` <button class="btn sm" data-act="xfer" data-from="${u.id}">⇄ Transfer</button>` : ''}</span></div>
          ${assets.length ? `<div class="table-wrap"><table><tbody>${assets.map((a) => `<tr data-href="/assets/${a.id}"><td class="mono"><b>${esc(a.tag)}</b></td><td>${esc(a.name)}</td><td>${esc(a.type_name || '')}</td><td class="right">${badge('asset', a.status)}</td></tr>`).join('')}</tbody></table></div>` : empty('No equipment assigned.')}
        </div>` : ''}
        ${seesTickets() ? `<div class="card"><div class="card-h"><h2>Tickets raised</h2></div>
          ${tickets.length ? `<div class="table-wrap"><table><tbody>${tickets.map((t) => `<tr data-href="/tickets/${t.id}"><td class="mono">${esc(t.number)}</td><td>${esc(t.subject)}</td><td>${badge('status', t.status)}</td><td class="muted right nowrap">${fmtDate(t.created_at)}</td></tr>`).join('')}</tbody></table></div>` : empty('No tickets raised.')}
        </div>` : ''}
        ${can('assets.view') ? `<div class="card"><div class="card-h"><h2>Assignment history</h2></div>
          ${assignments.length ? `<div class="table-wrap"><table><thead><tr><th>Asset</th><th>Issued</th><th>Returned</th></tr></thead><tbody>${assignments.map((s) => `<tr data-href="/assets/${s.asset_id}"><td><b class="mono">${esc(s.tag)}</b> ${esc(s.asset_name)}</td><td>${fmtDate(s.assigned_at)}</td><td>${s.returned_at ? fmtDate(s.returned_at) : '<span class="badge t-info">Holding</span>'}</td></tr>`).join('')}</tbody></table></div>` : empty('No history.')}
        </div>` : ''}
      </div>
      <div class="card"><div class="card-h"><h2>Profile</h2></div><div class="card-b"><dl class="kv">
        <dt>Employee code</dt><dd class="mono">${esc(u.emp_code || '—')}</dd><dt>Email</dt><dd>${esc(realEmail(u.email) || '—')}</dd><dt>Phone</dt><dd>${esc(u.phone || '—')}</dd>
        <dt>Designation</dt><dd>${esc(u.designation || '—')}</dd><dt>Department</dt><dd>${esc(u.department || '—')}</dd>
        <dt>Reports to</dt><dd>${u.manager_id ? `<a href="#/people/${u.manager_id}">${esc(u.manager_name)}</a>` : '—'}</dd>
        <dt>Contract</dt><dd>${u.contract_id ? `<a href="#/contracts/${u.contract_id}">${esc(u.contract_label)}</a>` : '—'}</dd>
        <dt>Location</dt><dd>${esc(u.location || '—')}</dd><dt>Joined</dt><dd>${fmtDate(u.joined_on)}</dd>
        <dt>Last sign-in</dt><dd>${signInText(u)}</dd>
        <dt>Two-factor</dt><dd>${mfaBadge({ ...u, mfa_required: access.mfaRequired })}</dd>
        <dt>Microsoft 365</dt><dd>${u.sso_linked ? '<span class="badge t-ok">Linked</span>' : '<span class="badge t-grey">Not linked</span>'}</dd></dl></div></div>
    </div>`;
});

// ================= Roles & permissions =================
route(/^\/roles$/, async () => {
  if (!can('roles.manage')) throw new Error('You do not have permission to manage roles');
  await reloadMeta();
  const roles = S.meta.roles;
  const mine = (r) => S.me.is_master || r.permissions.every((p) => can(p));
  const groups = [...new Set(S.meta.permissions.map((p) => p.group))];
  return head('Roles & permissions', 'A role is a named set of permissions. Give each person the smallest role that lets them do their job.',
    '<button class="btn primary" data-act="role-new">+ New role</button>') + `
    <div class="card card-b" style="margin-bottom:16px;display:grid;gap:6px">
      <div><b>★ Master account:</b> one person always has full access. Nobody else can change, demote or deactivate it, and only the master can hand it over (People → open the person → <i>Make master</i>).</div>
      <div><b>No privilege escalation:</b> people can only give out roles and permissions they hold themselves, and can't edit anyone with more access than they have.</div>
      <div><b>Built-in roles:</b> <i>Employee</i> and <i>Administrator</i> are locked. Others can be edited, or duplicated to make your own.</div>
    </div>
    <div class="role-grid">${roles.map((r) => `
      <div class="card role-card">
        <div class="card-h"><div><h2>${esc(r.name)}</h2><div class="muted small">${r.locked ? '🔒 Built-in, locked' : r.code ? 'Built-in' : 'Custom'} · <a href="#/people?role=${r.id}&active=all">${r.user_count} ${r.user_count === 1 ? 'person' : 'people'}</a></div></div></div>
        <div class="card-b" style="display:grid;gap:10px">
          <p class="muted small" style="margin:0">${esc(r.description || '')}</p>
          ${r.permissions.length ? permSummary(r.permissions) : ''}
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:auto">
            ${!r.locked && mine(r) ? `<button class="btn sm" data-act="role-edit" data-id="${r.id}">Edit</button>` : ''}
            ${mine(r) ? `<button class="btn sm" data-act="role-dup" data-id="${r.id}">Duplicate</button>` : ''}
            ${!r.code && mine(r) && !r.user_count ? `<button class="btn sm danger" data-act="role-delete" data-id="${r.id}">Delete</button>` : ''}
            ${!mine(r) ? '<span class="muted small">Includes permissions you don\'t have</span>' : ''}
          </div>
        </div>
      </div>`).join('')}
    </div>
    <div class="card" style="margin-top:16px"><div class="card-h"><h2>Compare roles</h2></div>
      <div class="table-wrap"><table class="matrix"><thead><tr><th>Permission</th>${roles.map((r) => `<th>${esc(r.name)}</th>`).join('')}</tr></thead><tbody>
      ${groups.map((g) => `<tr class="grp"><td colspan="${roles.length + 1}">${esc(g)}</td></tr>` + S.meta.permissions.filter((p) => p.group === g).map((p) =>
        `<tr><td>${esc(p.label)}</td>${roles.map((r) => `<td class="center">${r.permissions.includes(p.key) ? '<span class="yes" aria-label="yes">✓</span>' : '<span class="no" aria-label="no">–</span>'}</td>`).join('')}</tr>`).join('')).join('')}
      </tbody></table></div></div>`;
});

function roleForm(r = {}) {
  const have = r.permissions || [];
  const groups = [...new Set(S.meta.permissions.map((p) => p.group))];
  return `${field('Role name *', input('name', r.name, 'required maxlength="60" placeholder="e.g. Network Engineer"'))}
    ${field('Description', input('description', r.description, 'maxlength="300" placeholder="Who is this role for?"'))}
    <div class="perm-groups">${groups.map((g) => `<fieldset><legend>${esc(g)}</legend>
      ${S.meta.permissions.filter((p) => p.group === g).map((p) => {
        const allowed = can(p.key);
        return `<label class="check perm ${allowed ? '' : 'disabled'}" title="${allowed ? '' : 'You can only grant permissions you have yourself'}">
          <input type="checkbox" name="perm:${p.key}" data-change="perm-toggle" ${have.includes(p.key) ? 'checked' : ''} ${allowed ? '' : 'disabled'}>
          <span><b>${esc(p.label)}</b>${p.hint ? `<small>${esc(p.hint)}</small>` : ''}</span></label>`;
      }).join('')}</fieldset>`).join('')}</div>
    <p class="muted small" style="margin:0">Some permissions include others automatically. For example, <i>Work on tickets</i> includes <i>View all tickets</i>.</p>`;
}
// Keep implied permissions consistent while ticking boxes
A['perm-toggle'] = (el) => {
  const form = el.closest('form');
  const key = el.name.slice(5);
  const box = (k) => form.querySelector(`input[name="perm:${k}"]`);
  const P = Object.fromEntries(S.meta.permissions.map((p) => [p.key, p]));
  if (el.checked) {
    const add = (k) => (P[k].implies || []).forEach((i) => { const b = box(i); if (b && !b.checked) { b.checked = true; add(i); } });
    add(key);
  } else {
    const drop = (k) => S.meta.permissions.filter((p) => (p.implies || []).includes(k)).forEach((p) => { const b = box(p.key); if (b?.checked) { b.checked = false; drop(p.key); } });
    drop(key);
  }
};
const rolePayload = (d) => ({ name: d.name, description: d.description, permissions: Object.keys(d).filter((k) => k.startsWith('perm:') && d[k]).map((k) => k.slice(5)) });
A['role-new'] = () => modal('New role', roleForm(), {
  submit: 'Create role',
  onSubmit: async (d) => { await api('POST', '/api/roles', rolePayload(d)); closeModal(); toast('Role created'); refresh(); },
});
A['role-edit'] = (el) => {
  const r = S.meta.roles.find((x) => String(x.id) === el.dataset.id);
  modal(`Edit role: ${r.name}`, roleForm(r) + (r.user_count ? `<div class="notice">Changes apply immediately to the ${r.user_count} ${r.user_count === 1 ? 'person' : 'people'} with this role.</div>` : ''), {
    onSubmit: async (d) => { await api('PUT', `/api/roles/${r.id}`, rolePayload(d)); closeModal(); toast('Role updated'); await boot(); },
  });
};
A['role-dup'] = (el) => {
  const r = S.meta.roles.find((x) => String(x.id) === el.dataset.id);
  modal('New role (copy)', roleForm({ ...r, name: `${r.name} (copy)`, id: undefined }), {
    submit: 'Create role',
    onSubmit: async (d) => { await api('POST', '/api/roles', rolePayload(d)); closeModal(); toast('Role created'); refresh(); },
  });
};
A['role-delete'] = async (el) => {
  const r = S.meta.roles.find((x) => String(x.id) === el.dataset.id);
  if (!confirm(`Delete the "${r.name}" role?`)) return;
  try { await api('DELETE', `/api/roles/${r.id}`); toast('Role deleted'); refresh(); } catch (ex) { toast(ex.message, true); }
};

// ================= Employees =================
const assetMini = (assets) => (assets.length
  ? `<div class="table-wrap"><table class="mini"><thead><tr><th>Tag</th><th>Item</th><th>Type</th><th>Serial</th><th>Issued</th></tr></thead><tbody>${assets.map((a) => `<tr>
      <td class="mono nowrap"><a href="#/assets/${a.id}"><b>${esc(a.tag)}</b></a></td><td>${esc(a.name)}</td><td>${esc(a.type_name || '')}</td>
      <td class="mono small">${esc(a.serial || '—')}</td><td class="nowrap small">${fmtDate(a.issued_at)}</td></tr>`).join('')}</tbody></table></div>`
  : '<p class="muted small" style="margin:0">No equipment issued.</p>');

route(/^\/employees$/, async (m, q) => {
  const rows = await GET('/api/employees' + qs({ q: q.q, contract: q.contract, department: q.department, active: q.active }));
  const assets = rows.reduce((s, e) => s + e.asset_count, 0);
  return head('Employees', `${rows.length} employee${rows.length === 1 ? '' : 's'} · ${assets} asset${assets === 1 ? '' : 's'} held`,
    `${can('reports.export') ? '<a class="btn" href="/api/export/users.csv">Export CSV</a>' : ''}${can('people.manage') ? '<button class="btn primary" data-act="emp-import">⬆ Import employees</button>' : ''}`) + `
    <div class="card">
      <form class="toolbar" data-submit="filter-q">
        <input type="search" name="q" value="${esc(q.q || '')}" placeholder="Name, employee no, email or site…">
        ${select('contract', '<option value="">All contracts</option><option value="none"' + (q.contract === 'none' ? ' selected' : '') + '>Not on a contract</option>' + opts(S.meta.contracts, q.contract, { text: (c) => `${c.code} · ${c.name}` }), 'data-change="filter"')}
        ${select('department', opts(S.meta.departments, q.department, { blank: 'All departments' }), 'data-change="filter"')}
        ${select('active', `<option value="">Active</option><option value="inactive" ${q.active === 'inactive' ? 'selected' : ''}>Left / inactive</option><option value="all" ${q.active === 'all' ? 'selected' : ''}>Everyone</option>`, 'data-change="filter"')}
      </form>
      ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Employee no</th><th>Employee</th><th>Designation</th><th>Department</th><th>Contract</th><th>Site</th><th class="right">Assets</th></tr></thead><tbody>
      ${rows.map((e) => `<tr data-act="emp-view" data-id="${e.id}" style="cursor:pointer">
        <td class="mono nowrap">${esc(e.emp_code || '—')}</td>
        <td><b>${esc(e.name)}</b><span class="sub">${esc(e.email || e.phone || '')}</span></td>
        <td>${esc(e.designation || '—')}</td><td>${esc(e.department || '—')}</td>
        <td>${e.contract_id ? `<span class="mono small">${esc(e.contract_code)}</span><span class="sub">${esc(e.contract_name)}</span>` : '<span class="muted">—</span>'}</td>
        <td>${esc(e.location || '—')}</td>
        <td class="right">${e.asset_count ? `<span class="badge t-info">${e.asset_count}</span>` : '<span class="muted">0</span>'}</td></tr>`).join('')}
      </tbody></table></div>` : empty(q.q || q.contract || q.department ? 'No employees match these filters.' : 'No employees yet. Use "Import employees" to load your staff list.')}
    </div>`;
});

// Quick view: who they are and every asset they hold
A['emp-view'] = async (el) => {
  let e;
  try { e = await GET(`/api/employees/${el.dataset.id}`); } catch (ex) { return toast(ex.message, true); }
  const value = e.assets.reduce((s, a) => s + (a.cost || 0), 0);
  modal(`${e.name}${e.emp_code ? ' · ' + e.emp_code : ''}`, `
    <dl class="kv cols"><dt>Designation</dt><dd>${esc(e.designation || '—')}</dd><dt>Department</dt><dd>${esc(e.department || '—')}</dd>
      <dt>Contract</dt><dd>${e.contract_id ? `<a href="#/contracts/${e.contract_id}">${esc(e.contract_code)} · ${esc(e.contract_name)}</a>` : '—'}</dd><dt>Site</dt><dd>${esc(e.location || '—')}</dd>
      <dt>Email ID</dt><dd>${esc(e.email || '—')}</dd><dt>Mobile</dt><dd>${esc(e.phone || '—')}</dd>
      <dt>Joined</dt><dd>${fmtDate(e.joined_on)}</dd><dt>Status</dt><dd>${e.active ? '<span class="badge t-ok">Active</span>' : '<span class="badge t-grey">Inactive</span>'}</dd></dl>
    <div><h3 style="margin:4px 0 8px">Assets held <span class="muted small">(${e.assets.length}${value ? ` · value ${money(value)}` : ''})</span></h3>${assetMini(e.assets)}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" href="#/people/${e.id}">Open full profile</a>${can('assets.view') ? `<a class="btn" href="#/assets?holder=${e.id}">Open in asset inventory</a>` : ''}${e.assets.length && can('assets.assign') ? `<button type="button" class="btn primary" data-act="xfer" data-from="${e.id}">⇄ Transfer assets</button>` : ''}</div>`);
};

// Bulk import: paste from Excel or upload CSV → preview → import
A['emp-import'] = () => {
  S.importText = '';
  modal('Import employees', `
    <ol class="small" style="margin:0;padding-left:18px;display:grid;gap:4px">
      <li>In Excel, select your employee list <b>including the heading row</b> and copy it (Ctrl+C).</li>
      <li>Paste it in the box below (Ctrl+V), or upload a CSV file.</li>
      <li>Click <b>Check</b> to preview. Nothing is saved until you confirm.</li></ol>
    <p class="muted small" style="margin:0">Columns recognised: <b>Employee No</b>*, <b>Full Name</b>*, Email ID, Mobile, Department, Designation, Contract, Site, Joined On. Extra columns are ignored.
      <a href="/api/employees/template.csv">Download a template</a>. Existing employees (same Employee No) are <b>updated</b>; empty cells never erase data.</p>
    <textarea name="text" rows="9" style="font-family:Consolas,monospace;font-size:12.5px" placeholder="Employee No&#9;Full Name&#9;Email ID&#9;Department&#9;Designation&#9;Contract&#9;Site"></textarea>
    <label class="small" style="font-weight:500">Or upload a CSV file <input type="file" accept=".csv,.txt" data-change="emp-file"></label>
    <label class="check"><input type="checkbox" name="createMissing" checked><span>Create departments, designations and contracts that don't exist yet</span></label>
    <div id="imp-result"></div>`, {
    submit: 'Check',
    onSubmit: async (d) => {
      if (!d.text.trim()) throw new Error('Paste your employee rows first');
      S.importText = d.text;
      S.importCreate = d.createMissing;
      const r = await api('POST', '/api/employees/import', { text: d.text, createMissing: d.createMissing, commit: false });
      const s = r.summary;
      const tone = { new: 'ok', update: 'info', same: 'grey', error: 'bad' };
      const word = { new: 'New', update: 'Update', same: 'No change', error: 'Error' };
      const willSave = s.created + s.updated;
      $('#imp-result').innerHTML = `<div class="card card-b" style="display:grid;gap:10px">
        <div><b>${s.total} rows checked:</b> ${s.created} new · ${s.updated} to update · ${s.unchanged} unchanged · <span style="color:${s.errors ? 'var(--bad)' : 'inherit'}">${s.errors} with errors (will be skipped)</span></div>
        ${s.newDepartments.length || s.newDesignations.length || s.newContracts.length ? `<div class="small muted">Will also create: ${[...s.newDepartments.map((x) => 'department ' + x), ...s.newDesignations.map((x) => 'designation ' + x), ...s.newContracts.map((x) => 'contract ' + x)].map(esc).join(', ')}</div>` : ''}
        <div class="table-wrap" style="max-height:260px;overflow:auto"><table class="mini"><thead><tr><th>Row</th><th>Employee no</th><th>Name</th><th>Result</th></tr></thead><tbody>
        ${r.rows.slice(0, 500).map((x) => `<tr><td>${x.line}</td><td class="mono">${esc(x.emp_code)}</td><td>${esc(x.name)}</td>
          <td><span class="badge plain t-${tone[x.status]}">${word[x.status]}</span> <span class="small ${x.status === 'error' ? '' : 'muted'}">${esc(x.message || (x.changes ? 'changes: ' + x.changes.join(', ') : ''))}</span></td></tr>`).join('')}
        </tbody></table></div>
        ${willSave ? `<button type="button" class="btn primary" data-act="emp-import-commit">Import ${willSave} employee${willSave === 1 ? '' : 's'}</button>` : '<p class="muted small" style="margin:0">Nothing to import. Fix the errors and check again.</p>'}</div>`;
    },
  });
};
A['emp-file'] = async (el) => {
  const f = el.files[0];
  if (!f) return;
  if (f.size > 4 * 1048576) return toast('That file is too large (max 4 MB)', true);
  el.closest('form').querySelector('textarea[name=text]').value = await f.text();
  el.value = '';
  toast('File loaded. Click Check to preview.');
};
A['emp-import-commit'] = async (el) => {
  el.disabled = true;
  el.textContent = 'Importing…';
  try {
    const r = await api('POST', '/api/employees/import', { text: S.importText, createMissing: S.importCreate, commit: true });
    closeModal();
    await reloadMeta();
    toast(`Imported: ${r.summary.created} new, ${r.summary.updated} updated${r.summary.errors ? `, ${r.summary.errors} skipped` : ''}`);
    refresh();
  } catch (ex) { toast(ex.message, true); el.disabled = false; el.textContent = 'Import'; }
};

// ================= Contracts =================
route(/^\/contracts$/, async () => {
  const list = await GET('/api/contracts');
  return head('Contracts', 'Which employees work on each contract, and the equipment they hold.', can('org.manage') ? '<button class="btn primary" data-act="ct-new">+ New contract</button>' : '') + `
    <div class="card">${list.length ? `<div class="table-wrap"><table><thead><tr><th>Code</th><th>Contract</th><th>Site</th><th>Contract manager</th><th>Period</th><th>Status</th><th class="right">Employees</th><th class="right">Assets</th><th class="right">Asset value</th></tr></thead><tbody>
    ${list.map((c) => `<tr data-href="/contracts/${c.id}"><td class="mono nowrap"><b>${esc(c.code)}</b></td><td><b>${esc(c.name)}</b><span class="sub">${esc(c.client || '')}</span></td>
      <td>${esc(c.location || '—')}</td><td>${esc(c.manager_name || '—')}</td><td class="nowrap small">${c.start_date ? fmtDate(c.start_date) : '—'} → ${c.end_date ? fmtDate(c.end_date) : 'open'}</td>
      <td>${badge('contract', c.status)}</td><td class="right">${c.employee_count}</td><td class="right">${c.asset_count}</td><td class="right">${money(c.asset_value)}</td></tr>`).join('')}
    </tbody></table></div>` : empty('No contracts yet.')}</div>`;
});

route(/^\/contracts\/(\d+)$/, async (m) => {
  const d = await GET(`/api/contracts/${m[1]}`);
  const c = d.contract;
  S.contract = d;
  const man = can('org.manage');
  return head(`${esc(c.name)}`, `<span class="mono">${esc(c.code)}</span> ${badge('contract', c.status)}${c.client ? ' · ' + esc(c.client) : ''}`,
    `${can('reports.export') ? `<a class="btn" href="/api/contracts/${c.id}/export.csv">Export CSV</a>` : ''}${man ? '<button class="btn" data-act="ct-edit">Edit</button><button class="btn primary" data-act="ct-add">+ Add employees</button>' : ''}`,
    '<a href="#/contracts">Contracts</a>') + `
    <div class="kpis">
      <div class="kpi"><div class="k-label">Employees</div><div class="k-val">${d.totals.employees}</div></div>
      <div class="kpi"><div class="k-label">Assets held</div><div class="k-val">${d.totals.assets}</div></div>
      <div class="kpi"><div class="k-label">Asset value</div><div class="k-val">${money(d.totals.value)}</div></div>
      <div class="kpi"><div class="k-label">Period</div><div class="k-val" style="font-size:16px">${c.start_date ? fmtDate(c.start_date) : '—'}<br>→ ${c.end_date ? fmtDate(c.end_date) : 'open-ended'}</div></div>
    </div>
    <div class="detail">
      <div class="card"><div class="card-h"><h2>Employees on this contract</h2>${d.employees.length ? '<button class="btn sm" data-act="ct-expand-all">Show all assets</button>' : ''}</div>
        ${d.employees.length ? `<div class="table-wrap"><table><thead><tr><th style="width:28px"></th><th>Employee no</th><th>Employee</th><th>Designation</th><th>Department</th><th class="right">Assets</th>${man ? '<th></th>' : ''}</tr></thead><tbody>
        ${d.employees.map((e) => `<tr data-act="ct-toggle" data-id="${e.id}" style="cursor:pointer${e.active ? '' : ';opacity:.6'}" title="Click to see their assets">
            <td class="chev" aria-hidden="true">▸</td><td class="mono nowrap">${esc(e.emp_code || '—')}</td>
            <td><b>${esc(e.name)}</b>${e.active ? '' : ' <span class="badge plain t-grey">Inactive</span>'}<span class="sub">${esc(e.email || e.phone || '')}</span></td>
            <td>${esc(e.designation || '—')}</td><td>${esc(e.department || '—')}</td>
            <td class="right">${e.assets.length ? `<span class="badge t-info">${e.assets.length}</span>` : '<span class="muted">0</span>'}</td>
            ${man ? `<td class="right"><button class="btn sm" data-act="ct-remove" data-id="${e.id}" title="Remove from contract" aria-label="Remove ${esc(e.name)} from this contract">✕</button></td>` : ''}</tr>
          <tr class="ct-assets hidden" data-for="${e.id}"><td></td><td colspan="${man ? 6 : 5}">${assetMini(e.assets)}
            <div style="margin-top:8px;display:flex;gap:14px;align-items:center"><a class="small" href="#/people/${e.id}">Open full profile →</a>${e.assets.length && can('assets.assign') ? `<button type="button" class="btn sm" data-act="xfer" data-from="${e.id}">⇄ Transfer assets</button>` : ''}</div></td></tr>`).join('')}
        </tbody></table></div>` : empty(man ? 'No employees on this contract yet. Use "Add employees", or set Contract in the employee import.' : 'No employees on this contract yet.')}
      </div>
      <div class="card"><div class="card-h"><h2>Contract details</h2></div><div class="card-b"><dl class="kv">
        <dt>Code</dt><dd class="mono">${esc(c.code)}</dd><dt>Client</dt><dd>${esc(c.client || '—')}</dd><dt>Site</dt><dd>${esc(c.location || '—')}</dd>
        <dt>Manager</dt><dd>${esc(c.manager_name || '—')}</dd><dt>Status</dt><dd>${badge('contract', c.status)}</dd></dl>
        ${c.notes ? `<div class="prewrap small" style="margin-top:12px">${esc(c.notes)}</div>` : ''}</div></div>
    </div>`;
});
A['ct-toggle'] = (el) => {
  const row = document.querySelector(`tr.ct-assets[data-for="${el.dataset.id}"]`);
  const open = row.classList.toggle('hidden') === false;
  el.querySelector('.chev').textContent = open ? '▾' : '▸';
};
A['ct-expand-all'] = (el) => {
  const rows = [...document.querySelectorAll('tr.ct-assets')];
  const open = rows.some((r) => r.classList.contains('hidden'));
  rows.forEach((r) => r.classList.toggle('hidden', !open));
  document.querySelectorAll('tr[data-act="ct-toggle"] .chev').forEach((x) => { x.textContent = open ? '▾' : '▸'; });
  el.textContent = open ? 'Hide all assets' : 'Show all assets';
};
const contractForm = (c = { status: 'active' }) => `<div class="form-grid">
  ${field('Contract code *', input('code', c.code, 'required maxlength="20" placeholder="e.g. C-2041"'))}
  ${field('Status', select('status', opts(['upcoming', 'active', 'on_hold', 'ended'], c.status)))}
  ${field('Contract name *', input('name', c.name, 'required maxlength="160" placeholder="e.g. Mall Facilities Management"'), 'full')}
  ${field('Client', input('client', c.client, 'maxlength="160"'))}
  ${field('Site / location', input('location', c.location, 'maxlength="120"'))}
  ${field('Contract manager', select('manager_id', opts(S.meta.users, c.manager_id, { blank: '—' })))}
  <div></div>
  ${field('Start date', input('start_date', c.start_date, 'type="date"'))}
  ${field('End date', input('end_date', c.end_date, 'type="date"'))}
  ${field('Notes', textarea('notes', c.notes, 'rows="3"'), 'full')}</div>`;
A['ct-new'] = () => modal('New contract', contractForm(), { submit: 'Create contract', onSubmit: async (d) => { const { id } = await api('POST', '/api/contracts', d); await reloadMeta(); closeModal(); toast('Contract created'); go(`#/contracts/${id}`); } });
A['ct-edit'] = () => {
  const c = S.contract.contract;
  modal(`Edit ${c.code}`, contractForm(c), {
    onSubmit: async (d) => { await api('PUT', `/api/contracts/${c.id}`, d); await reloadMeta(); closeModal(); toast('Saved'); refresh(); },
    danger: { label: 'Delete contract', confirm: 'Delete this contract? (Only possible when nobody is on it.)', run: async () => { await api('DELETE', `/api/contracts/${c.id}`); await reloadMeta(); closeModal(); go('#/contracts'); } },
  });
};
A['ct-remove'] = async (el) => {
  const e = S.contract.employees.find((x) => String(x.id) === el.dataset.id);
  if (!confirm(`Remove ${e.name} from ${S.contract.contract.code}?`)) return;
  try { await api('DELETE', `/api/contracts/${S.contract.contract.id}/members/${e.id}`); toast('Removed'); refresh(); } catch (ex) { toast(ex.message, true); }
};
A['ct-add'] = async () => {
  const all = await GET('/api/employees');
  const here = S.contract.contract.id;
  S.ctCandidates = all.filter((e) => e.contract_id !== here);
  modal(`Add employees to ${S.contract.contract.code}`, `
    <input type="search" placeholder="Search name, employee no, site…" data-input="ct-filter" aria-label="Search employees">
    <div class="ct-pick" id="ct-pick">${S.ctCandidates.map((e) => `<label class="check" data-text="${esc((e.name + ' ' + (e.emp_code || '') + ' ' + (e.location || '') + ' ' + (e.department || '')).toLowerCase())}">
      <input type="checkbox" name="u${e.id}"><span><b>${esc(e.name)}</b> <span class="mono small">${esc(e.emp_code || '')}</span>
      <span class="muted small">${esc(e.designation || '')}${e.contract_code ? ` · now on ${esc(e.contract_code)}` : ''}</span></span></label>`).join('') || '<p class="muted">Everyone is already on this contract.</p>'}</div>
    <p class="muted small" style="margin:0">People already on another contract are moved to this one.</p>`, {
    submit: 'Add to contract',
    onSubmit: async (d) => {
      const ids = Object.keys(d).filter((k) => /^u\d+$/.test(k) && d[k]).map((k) => Number(k.slice(1)));
      if (!ids.length) throw new Error('Tick at least one employee');
      await api('POST', `/api/contracts/${here}/members`, { user_ids: ids });
      closeModal(); toast(`${ids.length} added`); refresh();
    },
  });
};
A['ct-filter'] = (el) => {
  const q = el.value.trim().toLowerCase();
  document.querySelectorAll('#ct-pick label').forEach((l) => { l.style.display = !q || l.dataset.text.includes(q) ? '' : 'none'; });
};

// ================= Organisation (departments & designations) =================
route(/^\/organisation$/, async () => {
  await reloadMeta();
  const { departments, designations } = S.meta;
  const adm = can('org.manage');
  return head('Departments & designations', 'Organisation structure used for people, tickets and asset reporting.',
    adm ? '<button class="btn" data-act="lk-new" data-kind="departments">+ Department</button><button class="btn primary" data-act="lk-new" data-kind="designations">+ Designation</button>' : '') + `
    <div class="grid g2">
      <div class="card"><div class="card-h"><h2>Departments</h2><span class="muted small">${departments.length}</span></div>
        <div class="table-wrap"><table><thead><tr><th>Name</th><th>Code</th><th>Headcount</th>${adm ? '<th></th>' : ''}</tr></thead><tbody>
        ${departments.map((d) => `<tr><td><a href="#/people?department=${d.id}"><b>${esc(d.name)}</b></a></td><td class="mono">${esc(d.code || '')}</td><td>${d.headcount}</td>
          ${adm ? `<td class="right"><button class="btn sm" data-act="lk-edit" data-kind="departments" data-id="${d.id}">Edit</button></td>` : ''}</tr>`).join('')}
        </tbody></table></div></div>
      <div class="card"><div class="card-h"><h2>Designations</h2><span class="muted small">${designations.length}</span></div>
        <div class="table-wrap"><table><thead><tr><th>Title</th><th>Department</th><th>Grade</th>${adm ? '<th></th>' : ''}</tr></thead><tbody>
        ${designations.map((g) => `<tr><td><b>${esc(g.title)}</b></td><td>${esc(g.department || '—')}</td><td>L${g.level}</td>
          ${adm ? `<td class="right"><button class="btn sm" data-act="lk-edit" data-kind="designations" data-id="${g.id}">Edit</button></td>` : ''}</tr>`).join('')}
        </tbody></table></div></div>
    </div>`;
});

// ================= Settings (lookups & SLA) =================
const LK = {
  departments: { title: 'Department', list: () => S.meta.departments, form: (r) => field('Name *', input('name', r.name, 'required')) + field('Code', input('code', r.code, 'maxlength="10"')) },
  designations: {
    title: 'Designation', list: () => S.meta.designations,
    form: (r) => field('Title *', input('title', r.title, 'required')) + field('Department', select('department_id', opts(S.meta.departments, r.department_id, { blank: '—' }))) +
      field('Grade level (1 = junior)', input('level', r.level ?? 1, 'type="number" min="1" max="10"')),
  },
  categories: { title: 'Ticket category', list: () => S.meta.categories, form: (r) => field('Name *', input('name', r.name, 'required')) },
  'asset-types': { title: 'Asset type', list: () => S.meta.asset_types, form: (r) => field('Name *', input('name', r.name, 'required')) + field('Tag prefix', input('prefix', r.prefix, 'maxlength="6" placeholder="e.g. LAP"')) },
};
A['lk-new'] = (el) => {
  const k = el.dataset.kind, cfg = LK[k];
  modal(`New ${cfg.title.toLowerCase()}`, cfg.form({}), {
    size: 'sm', submit: 'Create',
    onSubmit: async (d) => { await api('POST', `/api/lookups/${k}`, d); await reloadMeta(); closeModal(); toast(`${cfg.title} added`); refresh(); },
  });
};
A['lk-edit'] = (el) => {
  const k = el.dataset.kind, cfg = LK[k];
  const row = cfg.list().find((r) => String(r.id) === el.dataset.id);
  modal(`Edit ${cfg.title.toLowerCase()}`, cfg.form(row), {
    size: 'sm',
    onSubmit: async (d) => { await api('PUT', `/api/lookups/${k}/${row.id}`, d); await reloadMeta(); closeModal(); toast('Saved'); refresh(); },
    danger: { label: 'Delete', confirm: `Delete this ${cfg.title.toLowerCase()}?`, run: async () => { await api('DELETE', `/api/lookups/${k}/${row.id}`); await reloadMeta(); closeModal(); toast('Deleted'); refresh(); } },
  });
};
A['calendar-save'] = async (f) => {
  const d = formData(f);
  const days = [0, 1, 2, 3, 4, 5, 6].filter((x) => d['day' + x]);
  try { await api('PUT', '/api/sla/calendar', { tz: d.tz, start: d.start, end: d.end, days, holidays: d.holidays }); await reloadMeta(); toast('Business hours saved'); refresh(); }
  catch (ex) { toast(ex.message, true); }
};
A['sla-edit'] = (el) => {
  const s = S.meta.sla.find((x) => x.priority === el.dataset.p);
  modal(`SLA · ${label(s.priority)} priority`, `<div class="form-grid">
    ${field('First response (hours)', input('response_hours', s.response_hours, 'type="number" min="0.1" step="0.1" required'))}
    ${field('Resolution (hours)', input('resolve_hours', s.resolve_hours, 'type="number" min="0.1" step="0.1" required'))}</div>
    <label class="check"><input type="checkbox" name="business_hours" ${s.business_hours ? 'checked' : ''}><span>Count business hours only (${esc(S.meta.slaCalendar || '')}). Untick for a 24×7 clock.</span></label>
    <p class="muted small" style="margin:0">Applies to new tickets and to tickets whose priority changes.</p>`, {
    size: 'sm',
    onSubmit: async (d) => { await api('PUT', `/api/sla/${s.priority}`, d); await reloadMeta(); closeModal(); toast('SLA updated'); refresh(); },
  });
};

route(/^\/settings$/, async (m, q) => {
  await reloadMeta();
  const sd = can('settings.servicedesk'), em = can('settings.email');
  const tabs = [sd && ['sla', 'SLA policies'], sd && ['categories', 'Ticket categories'], sd && ['asset-types', 'Asset types'], sd && ['rules', 'Assignment rules'], sd && ['portal', 'IT Help Hub'],
    em && ['email', 'Email notifications'], em && ['inbound', 'Email-to-ticket'], S.me.is_master && ['security', 'Security'], S.me.is_master && ['backups', 'Backups']].filter(Boolean);
  if (!tabs.length) throw new Error('You do not have permission to change settings');
  const tab = tabs.some(([k]) => k === q.tab) ? q.tab : tabs[0][0];
  let body;
  if (tab === 'email') {
    body = await emailSettings(q);
  } else if (tab === 'rules') {
    body = await rulesTab();
  } else if (tab === 'portal') {
    body = await portalSettingsTab();
  } else if (tab === 'backups') {
    body = await backupsTab();
  } else if (tab === 'security') {
    body = await securitySettings();
  } else if (tab === 'inbound') {
    body = await inboundSettings(q);
  } else if (tab === 'sla') {
    const cal = await GET('/api/sla/calendar');
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const zones = [...new Set([cal.tz, 'Asia/Dubai', 'Asia/Riyadh', 'Asia/Qatar', 'Asia/Kuwait', 'Asia/Bahrain', 'Asia/Muscat', 'Asia/Kolkata', 'Asia/Karachi', 'Europe/London', 'UTC'])];
    body = `<div class="grid g2">
      <div class="card"><div class="card-h"><h2>SLA policies</h2></div><div class="table-wrap"><table>
        <thead><tr><th>Priority</th><th>Respond</th><th>Resolve</th><th>Clock</th><th></th></tr></thead><tbody>
        ${S.meta.sla.map((s) => `<tr><td>${badge('priority', s.priority)}</td><td>${s.response_hours} h</td><td>${s.resolve_hours} h</td>
          <td>${s.business_hours ? 'Business hours' : '<b>24×7</b>'}</td><td class="right"><button class="btn sm" data-act="sla-edit" data-p="${s.priority}">Edit</button></td></tr>`).join('')}
        </tbody></table></div>
        <div class="card-b muted small" style="border-top:1px solid var(--line-2)">While a ticket is <b>On hold</b> (for example waiting for the user or a supplier) its SLA clock is paused, and the due dates move back by the paused time.</div></div>
      <form class="card" data-submit="calendar-save"><div class="card-h"><h2>Business hours</h2><button class="btn primary sm" type="submit">Save</button></div>
        <div class="card-b" style="display:grid;gap:12px">
          <div><b class="small">Working days</b><div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label class="check"><input type="checkbox" name="day${d}" ${cal.days.includes(d) ? 'checked' : ''}><span>${dayNames[d]}</span></label>`).join('')}</div></div>
          <div class="form-grid">${field('Start', input('start', cal.start, 'type="time" required'))}${field('End', input('end', cal.end, 'type="time" required'))}</div>
          ${field('Time zone', select('tz', opts(zones.map((z) => ({ id: z, name: z })), cal.tz)))}
          ${field('Public holidays (one per line: date and name)', textarea('holidays', cal.holidays.map((h) => `${h.date} ${h.name}`.trim()).join('\n'), 'rows="6" placeholder="2026-12-02 National Day"'))}
          <p class="muted small" style="margin:0">Changes apply to new tickets and to priority changes. Existing due dates are not recalculated.</p>
        </div></form>
    </div>`;
  } else {
    const cfg = LK[tab];
    body = `<div class="card"><div class="card-h"><h2>${cfg.title}s</h2><button class="btn primary sm" data-act="lk-new" data-kind="${tab}">+ Add</button></div><div class="table-wrap"><table><tbody>
      ${cfg.list().map((r) => `<tr><td><b>${esc(r.name)}</b>${r.prefix ? ` <span class="mono muted">${esc(r.prefix)}-0001</span>` : ''}</td><td class="right"><button class="btn sm" data-act="lk-edit" data-kind="${tab}" data-id="${r.id}">Edit</button></td></tr>`).join('')}
      </tbody></table></div></div>`;
  }
  return head('Settings', 'Configure service desk and asset options.') +
    `<div class="tabs">${tabs.map(([k, n]) => `<a class="tab ${k === tab ? 'active' : ''}" href="#/settings?tab=${k}">${n}</a>`).join('')}</div>${body}`;
});

// ================= Email notification settings =================
async function emailSettings(q) {
  const [st, outbox] = await Promise.all([GET('/api/email/status'), GET('/api/email/outbox' + qs({ status: q.status }))]);
  const c = st.counts;
  return `
    <div class="grid g2" style="margin-bottom:16px">
      <div class="card"><div class="card-h"><h2>Delivery</h2>${st.ok ? '<span class="badge t-ok">Ready</span>' : '<span class="badge t-bad">Not configured</span>'}</div>
        <div class="card-b" style="display:grid;gap:14px">
          <dl class="kv"><dt>Send via</dt><dd>${esc(st.label)}</dd><dt>From</dt><dd>${esc(st.from || '—')}</dd>
            <dt>Last 7 days</dt><dd>${['sent', 'logged', 'pending', 'failed'].filter((k) => c[k]).map((k) => `${badge('email', k)} ${c[k]}`).join(' ') || '<span class="muted">No emails yet</span>'}</dd></dl>
          ${st.problems.length ? `<div class="notice">${st.problems.map(esc).join('<br>')}</div>` : ''}
          ${st.provider === 'log' ? '<div class="notice">Preview mode: emails are recorded in the outbox below but <b>not sent</b>. Set EMAIL_PROVIDER to <b>graph</b> (Microsoft 365) or <b>smtp</b> on the server to send real email. See the README.</div>' : ''}
          <form data-submit="email-test" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
            <label style="flex:1;min-width:200px">Send a test email to${input('to', S.me.email, 'type="email" required')}</label>
            <button class="btn" type="submit">Send test</button>
          </form>
        </div></div>
      <form class="card" data-submit="email-save"><div class="card-h"><h2>Who gets notified</h2><button class="btn primary sm" type="submit">Save</button></div>
        <div class="card-b" style="display:grid;gap:12px">
          ${field('IT team address (shared mailbox or distribution list)', input('itTeamEmail', st.itTeamEmail, 'placeholder="e.g. itsupport@yourcompany.com"'))}
          <p class="muted small" style="margin:-4px 0 0">Gets new unassigned tickets, SLA breaches and warranty alerts. If left blank, these go to every active technician, manager and admin.</p>
          <div style="display:grid;gap:8px">${st.events.map((e) => `<label class="check"><input type="checkbox" name="ev_${e.key}" ${e.enabled ? 'checked' : ''}> ${esc(e.label)}</label>`).join('')}</div>
        </div></form>
    </div>
    <div class="card"><div class="card-h"><h2>Outbox</h2>
      <div style="display:flex;gap:8px;align-items:center">
        ${select('status', opts(['pending', 'sent', 'logged', 'failed'], q.status, { blank: 'All' }), 'data-change="filter" aria-label="Status"')}
        <button class="btn sm" data-act="email-process">Send pending now</button></div></div>
      ${outbox.length ? `<div class="table-wrap"><table><thead><tr><th>Queued</th><th>To</th><th>Subject</th><th>Event</th><th>Status</th><th></th></tr></thead><tbody>
      ${outbox.map((m) => `<tr><td class="nowrap">${fmtDT(m.created_at)}</td><td>${esc(m.to_addr)}</td>
        <td>${esc(m.subject)}${m.last_error ? `<span class="sub" style="color:var(--bad)">${esc(m.last_error)}${m.status === 'pending' ? ` · retry ${fmtDT(m.next_attempt_at)}` : ''}</span>` : ''}</td>
        <td class="small muted">${esc(label(m.event || ''))}</td><td>${badge('email', m.status)}${m.attempts > 1 ? `<span class="sub">${m.attempts} attempts</span>` : ''}</td>
        <td class="right nowrap"><button class="btn sm" data-act="email-preview" data-id="${m.id}">Preview</button>${m.status === 'failed' ? ` <button class="btn sm" data-act="email-retry" data-id="${m.id}">Retry</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>` : empty('No emails yet. They appear here as tickets, assignments and tasks are created.')}
    </div>`;
}
A['email-save'] = async (f) => {
  const d = formData(f);
  const events = {};
  for (const [k, v] of Object.entries(d)) if (k.startsWith('ev_')) events[k.slice(3)] = v;
  try { await api('PUT', '/api/email/settings', { itTeamEmail: d.itTeamEmail, events }); toast('Email settings saved'); refresh(); } catch (ex) { toast(ex.message, true); }
};
A['email-test'] = async (f) => {
  try { await api('POST', '/api/email/test', { to: f.to.value }); toast('Test email queued'); setTimeout(refresh, 1500); } catch (ex) { toast(ex.message, true); }
};
A['email-process'] = async () => { try { await api('POST', '/api/email/process'); toast('Outbox processed'); refresh(); } catch (ex) { toast(ex.message, true); } };
A['email-retry'] = async (el) => { try { await api('POST', `/api/email/outbox/${el.dataset.id}/retry`); toast('Retrying'); setTimeout(refresh, 1500); } catch (ex) { toast(ex.message, true); } };
A['email-preview'] = async (el) => {
  try {
    const m = await GET(`/api/email/outbox/${el.dataset.id}`);
    modal(m.subject, `<div class="muted small">To ${esc(m.to_addr)} · ${badge('email', m.status)} ${m.sent_at ? '· ' + fmtDT(m.sent_at) : ''}</div>
      <iframe title="Email preview" sandbox="" srcdoc="${esc(m.html)}" style="width:100%;height:62vh;border:1px solid var(--line);border-radius:8px;background:#fff"></iframe>`);
  } catch (ex) { toast(ex.message, true); }
};

// ================= Asset QR labels =================
A['label-all'] = (el) => { document.querySelectorAll('.label-pick').forEach((c) => { c.checked = el.checked; }); A['pick-count'](); };
// Show how many assets are ticked on the Transfer button
A['pick-count'] = () => {
  const b = $('#xfer-picked');
  if (!b) return;
  const n = document.querySelectorAll('.label-pick:checked').length;
  b.textContent = n ? `⇄ Transfer (${n})` : '⇄ Transfer';
  b.classList.toggle('primary', n > 0);
};
async function printLabels(ids) {
  if (!ids.length) return toast('Tick the assets you want labels for (or use the box at the top to select all)', true);
  let labels;
  try { labels = await GET(`/api/assets/labels?ids=${ids.join(',')}`); } catch (ex) { return toast(ex.message, true); }
  $('#print-area').innerHTML = `<div class="labels">${labels.map((l) => `<div class="label">
    <img src="${l.qr}" alt="">
    <div><div class="l-tag">${esc(l.tag)}</div><div class="l-name">${esc(l.name)}</div>${l.serial ? `<div class="l-sn">S/N ${esc(l.serial)}</div>` : ''}
      <div class="l-own">Property of DIFM IT · Problem? Scan me</div></div></div>`).join('')}</div>`;
  window.print();
}
A['labels-print'] = () => printLabels([...document.querySelectorAll('.label-pick:checked')].map((c) => c.value));
A['label-one'] = () => printLabels([S.asset.id]);

// ================= Knowledge base =================
const markText = (s) => esc(s || '').replace(/\u0002/g, '<mark>').replace(/\u0003/g, '</mark>').replace(/[#*_`>]/g, '');
const helpfulPct = (a) => (a.helpful_yes + a.helpful_no ? `${Math.round((a.helpful_yes / (a.helpful_yes + a.helpful_no)) * 100)}% found this helpful` : '');
const kbUrl = (a) => (a.audience === 'public' ? `${location.origin}/portal#/kb/${a.id}` : `${location.origin}/#/kb/${a.id}`);
let kbTimer;
A['kb-suggest'] = (el) => {
  clearTimeout(kbTimer);
  kbTimer = setTimeout(async () => {
    const box = $('#kb-suggest');
    if (!box) return;
    const q = el.value.trim();
    if (q.length < 4) { box.innerHTML = ''; return; }
    const list = await GET(`/api/kb/suggest?q=${encodeURIComponent(q)}`).catch(() => []);
    box.innerHTML = list.length ? `<div class="small muted">💡 These articles might solve it:</div>${list.map((a) => `<a href="#/kb/${a.id}" target="_blank" rel="noopener">${esc(a.title)}</a>`).join('')}` : '';
  }, 300);
};
route(/^\/kb$/, async (m, q) => {
  const list = await GET('/api/kb' + qs({ q: q.q, category: q.category, status: q.status }));
  const writer = can('kb.manage');
  return head(isIT() ? 'Knowledge base' : 'Help articles', isIT() ? 'Answers for staff (public) and for the IT team (internal).' : 'Quick fixes for common IT problems.',
    writer ? '<button class="btn primary" data-act="kb-new">+ New article</button>' : '') + `
    <div class="card">
      <form class="toolbar" data-submit="filter-q">
        <input type="search" name="q" value="${esc(q.q || '')}" placeholder="Search articles…" autofocus>
        ${select('category', opts(S.meta.categories, q.category, { blank: 'All categories' }), 'data-change="filter"')}
        ${writer ? select('status', opts(['published', 'draft'], q.status, { blank: 'Published and drafts' }), 'data-change="filter"') : ''}
      </form>
      ${list.length ? `<ul class="result-list kb-list">${list.map((a) => `<li data-href="/kb/${a.id}" style="cursor:pointer;display:block">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><a href="#/kb/${a.id}"><b>${esc(a.title)}</b></a>
          <span>${a.status === 'draft' ? '<span class="badge plain t-warn">Draft</span>' : ''} ${a.audience === 'internal' ? '<span class="badge plain t-purple">IT only</span>' : ''}</span></div>
        <div class="small muted" style="margin-top:4px">${markText(a.snippet)}</div>
        <div class="small muted" style="margin-top:4px">${esc(a.category_name || 'General')} · ${a.views} views${helpfulPct(a) ? ' · ' + helpfulPct(a) : ''}</div></li>`).join('')}</ul>`
        : empty(q.q ? 'No articles match. Try other words, or report the problem.' : 'No articles yet.')}
    </div>`;
});
route(/^\/kb\/(\d+)$/, async (m) => {
  const a = await GET(`/api/kb/${m[1]}`);
  S.article = a;
  return head(esc(a.title), `${esc(a.category_name || 'General')} ${a.status === 'draft' ? '<span class="badge plain t-warn">Draft</span>' : ''} ${a.audience === 'internal' ? '<span class="badge plain t-purple">IT only</span>' : '<span class="badge plain t-grey">Visible to all staff</span>'}`,
    `${a.audience === 'public' && a.status === 'published' && isIT() ? '<button class="btn" data-act="kb-copy">Copy link for staff</button>' : ''}${a.canEdit ? '<button class="btn" data-act="kb-edit">Edit</button>' : ''}`,
    `<a href="#/kb">${isIT() ? 'Knowledge base' : 'Help articles'}</a>`) + `
    <div class="detail"><article class="card card-b kb-body">${window.renderMarkdown(a.body)}</article>
      <div class="stack">
        ${a.status === 'published' ? `<div class="card card-b" id="kb-helpful"><b>Was this helpful?</b><div style="display:flex;gap:8px;margin-top:8px"><button class="btn" data-act="kb-vote" data-v="1">👍 Yes</button><button class="btn" data-act="kb-vote" data-v="0">👎 No</button></div></div>` : ''}
        <div class="card"><div class="card-b"><dl class="kv"><dt>Views</dt><dd>${a.views}</dd><dt>Helpful</dt><dd>${helpfulPct(a) || '—'}</dd>
          <dt>Updated</dt><dd>${fmtDate(a.updated_at)}${a.updated_by_name ? ' by ' + esc(a.updated_by_name) : ''}</dd>${a.tags ? `<dt>Keywords</dt><dd>${esc(a.tags)}</dd>` : ''}</dl></div></div>
        <div class="card card-b small">Still stuck? <a href="#" data-act="new-ticket">Report the problem</a> and IT will help.</div>
      </div></div>`;
});
A['kb-vote'] = async (el) => {
  await api('POST', `/api/kb/${S.article.id}/helpful`, { helpful: el.dataset.v === '1' }).catch(() => {});
  $('#kb-helpful').innerHTML = el.dataset.v === '1' ? '<b>Great, glad it helped! 🎉</b>' : '<b>Thanks for telling us.</b><div class="small" style="margin-top:6px"><a href="#" data-act="new-ticket">Report the problem</a> and IT will help.</div>';
};
A['kb-copy'] = async () => { try { await navigator.clipboard.writeText(kbUrl(S.article)); toast('Link copied'); } catch { toast(kbUrl(S.article)); } };
const kbForm = (a = { audience: 'public', status: 'draft' }) => `${field('Title *', input('title', a.title, 'required maxlength="160" placeholder="e.g. Printer shows offline"'))}
  <div class="form-grid">${field('Category', select('category_id', opts(S.meta.categories, a.category_id, { blank: 'General' })))}
    ${field('Keywords (help search)', input('tags', a.tags, 'placeholder="e.g. printer queue offline"'))}
    ${field('Who can see it', select('audience', '<option value="public"' + (a.audience === 'public' ? ' selected' : '') + '>All staff (portal too)</option><option value="internal"' + (a.audience === 'internal' ? ' selected' : '') + '>IT team only</option>'))}
    ${field('Status', select('status', '<option value="draft"' + (a.status === 'draft' ? ' selected' : '') + '>Draft</option><option value="published"' + (a.status === 'published' ? ' selected' : '') + '>Published</option>'))}</div>
  ${field('Article', textarea('body', a.body, 'rows="14" style="font-family:Consolas,monospace;font-size:13px"'))}
  <p class="muted small" style="margin:0">Formatting: <span class="mono">## Heading</span> · <span class="mono">**bold**</span> · <span class="mono">- list</span> · <span class="mono">1. steps</span> · <span class="mono">[link](https://…)</span> · <span class="mono">\`code\`</span></p>`;
A['kb-new'] = () => modal('New article', kbForm(), { submit: 'Save', onSubmit: async (d) => { const { id } = await api('POST', '/api/kb', d); closeModal(); toast('Article saved'); go(`#/kb/${id}`); } });
A['kb-edit'] = () => modal('Edit article', kbForm(S.article), {
  onSubmit: async (d) => { await api('PUT', `/api/kb/${S.article.id}`, d); closeModal(); toast('Article saved'); refresh(); },
  danger: { label: 'Delete', confirm: 'Delete this article?', run: async () => { await api('DELETE', `/api/kb/${S.article.id}`); closeModal(); go('#/kb'); } },
});
A['kb-link'] = async () => {
  modal('Link a knowledge article', `<input type="search" placeholder="Search articles…" data-input="kb-link-search" aria-label="Search articles" autofocus><div id="kb-link-results" class="kb-suggest"></div>`);
  A['kb-link-search']({ value: S.ticket?.subject || '' });
};
A['kb-link-search'] = (el) => {
  clearTimeout(kbTimer);
  kbTimer = setTimeout(async () => {
    const list = await GET('/api/kb' + qs({ q: el.value.trim() })).catch(() => []);
    const box = $('#kb-link-results');
    if (box) box.innerHTML = list.filter((a) => a.status === 'published').slice(0, 8).map((a) => `<a href="#" data-act="kb-insert" data-id="${a.id}" data-title="${esc(a.title)}" data-aud="${a.audience}">${esc(a.title)}${a.audience === 'internal' ? ' <span class="badge plain t-purple">IT only</span>' : ''}</a>`).join('') || '<span class="muted small">No published articles match.</span>';
  }, 250);
};
A['kb-insert'] = (el) => {
  const box = document.querySelector('form[data-submit="ticket-comment"] textarea[name=body]');
  const url = kbUrl({ id: el.dataset.id, audience: el.dataset.aud });
  closeModal();
  if (box) { box.value = (box.value.trim() ? box.value.trimEnd() + '\n\n' : '') + `📄 ${el.dataset.title}: ${url}`; box.focus(); }
};

// ================= Saved replies =================
const fillPlaceholders = (text) => {
  const t = S.ticket || {}, r = S.ticketRequester || {};
  const map = {
    requester_first_name: (r.name || '').split(' ')[0], requester_name: r.name || '', ticket_number: t.number || '', ticket_subject: t.subject || '',
    agent_name: S.me.name, agent_first_name: S.me.name.split(' ')[0], portal_link: `${location.origin}/portal#/t/${t.id || ''}`,
  };
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (m0, k) => (k in map ? map[k] : m0));
};
A['canned-insert'] = (el) => {
  const c = S.canned.find((x) => String(x.id) === el.value);
  el.value = '';
  if (!c) return;
  const box = el.closest('form').querySelector('textarea[name=body]');
  box.value = (box.value.trim() ? box.value.trimEnd() + '\n\n' : '') + fillPlaceholders(c.body);
  box.focus();
};
route(/^\/canned$/, async () => {
  if (!worksTickets()) throw new Error('Saved replies are for the IT team');
  S.cannedList = await GET('/api/canned');
  const mine = (c) => (c.shared ? can('settings.servicedesk') : c.owner_id === S.me.id);
  return head('Saved replies', 'Reply to common requests in one click. Placeholders are filled in automatically.', '<button class="btn primary" data-act="canned-new">+ New saved reply</button>') + `
    <div class="card card-b small" style="margin-bottom:16px">Placeholders: <span class="mono">{{requester_first_name}} {{requester_name}} {{ticket_number}} {{ticket_subject}} {{agent_name}} {{agent_first_name}} {{portal_link}}</span></div>
    <div class="role-grid">${S.cannedList.map((c) => `<div class="card role-card"><div class="card-h"><h2>${esc(c.title)}</h2>${c.shared ? '<span class="badge plain t-info">Shared</span>' : '<span class="badge plain t-grey">Mine</span>'}</div>
      <div class="card-b" style="display:grid;gap:10px"><div class="prewrap small">${esc(c.body)}</div>
      ${mine(c) ? `<div style="display:flex;gap:6px;margin-top:auto"><button class="btn sm" data-act="canned-edit" data-id="${c.id}">Edit</button><button class="btn sm danger" data-act="canned-del" data-id="${c.id}">Delete</button></div>` : ''}</div></div>`).join('') || '<div class="card">' + empty('No saved replies yet.') + '</div>'}</div>`;
});
const cannedForm = (c = {}) => `${field('Title *', input('title', c.title, 'required maxlength="100" placeholder="e.g. Printer driver reinstall"'))}
  ${field('Reply text *', textarea('body', c.body, 'rows="9" required placeholder="Hi {{requester_first_name}}, …"'))}
  ${can('settings.servicedesk') ? `<label class="check"><input type="checkbox" name="shared" ${c.shared ? 'checked' : ''}><span>Share with the whole IT team</span></label>` : ''}`;
A['canned-new'] = () => modal('New saved reply', cannedForm(), { submit: 'Save', onSubmit: async (d) => { await api('POST', '/api/canned', d); closeModal(); toast('Saved'); refresh(); } });
A['canned-edit'] = (el) => {
  const c = S.cannedList.find((x) => String(x.id) === el.dataset.id);
  modal('Edit saved reply', cannedForm(c), { onSubmit: async (d) => { await api('PUT', `/api/canned/${c.id}`, d); closeModal(); toast('Saved'); refresh(); } });
};
A['canned-del'] = async (el) => { if (!confirm('Delete this saved reply?')) return; try { await api('DELETE', `/api/canned/${el.dataset.id}`); refresh(); } catch (ex) { toast(ex.message, true); } };

// ================= Assignment rules =================
async function rulesTab() {
  S.rules = await GET('/api/assignment-rules');
  const cond = (r) => [r.category_name ? `Category is <b>${esc(r.category_name)}</b>` : '', r.priority ? `Priority is <b>${esc(label(r.priority))}</b>` : '', r.type ? `Type is <b>${esc(label(r.type))}</b>` : ''].filter(Boolean).join(' and ') || '<b>Any</b> ticket';
  return `<div class="card"><div class="card-h"><h2>Assignment rules</h2><button class="btn primary sm" data-act="rule-new">+ New rule</button></div>
    <div class="card-b muted small" style="border-bottom:1px solid var(--line-2)">New tickets with no assignee (from the portal, email or the IT app) are checked against these rules from top to bottom; the <b>first match</b> wins.
      <i>Share between</i> gives the ticket to whoever has the fewest open tickets. People who are deactivated or no longer allowed to work tickets are skipped.</div>
    ${S.rules.length ? `<div class="table-wrap"><table><thead><tr><th>#</th><th>Rule</th><th>When</th><th>Assign to</th><th>Status</th><th></th></tr></thead><tbody>
    ${S.rules.map((r, i) => `<tr><td>${i + 1}</td><td><b>${esc(r.name)}</b></td><td class="small">${cond(r)}</td>
      <td class="small">${r.method === 'balanced' ? 'Share between ' : ''}${r.user_names.map(esc).join(', ')}</td>
      <td>${r.active ? '<span class="badge t-ok">On</span>' : '<span class="badge t-grey">Off</span>'}</td>
      <td class="right nowrap"><button class="btn sm" data-act="rule-move" data-id="${r.id}" data-dir="up" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
        <button class="btn sm" data-act="rule-move" data-id="${r.id}" data-dir="down" ${i === S.rules.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
        <button class="btn sm" data-act="rule-edit" data-id="${r.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>`
      : empty('No rules yet. Without rules, new tickets wait in the "Unassigned" queue.')}</div>`;
}
function ruleForm(r = { method: 'balanced', user_ids: [], active: 1 }) {
  return `${field('Rule name *', input('name', r.name, 'required maxlength="80" placeholder="e.g. Network tickets to the network team"'))}
    <div class="form-grid">
      ${field('Category', select('category_id', opts(S.meta.categories, r.category_id, { blank: 'Any' })))}
      ${field('Priority', select('priority', opts(['critical', 'high', 'medium', 'low'], r.priority, { blank: 'Any' })))}
      ${field('Type', select('type', opts(['incident', 'request', 'problem', 'change'], r.type, { blank: 'Any' })))}
    </div>
    <div style="display:grid;gap:6px"><b class="small">Assign to</b>
      <label class="check"><input type="radio" name="method" value="balanced" ${r.method === 'balanced' ? 'checked' : ''}><span>Share between the people ticked below (fewest open tickets first)</span></label>
      <label class="check"><input type="radio" name="method" value="user" ${r.method === 'user' ? 'checked' : ''}><span>Always one person (tick one)</span></label></div>
    <div class="perm-groups"><fieldset><legend>People</legend>${techs().map((u) => `<label class="check"><input type="checkbox" name="u${u.id}" ${r.user_ids.includes(u.id) ? 'checked' : ''}><span>${esc(u.name)}${u.designation ? ` <span class="muted small">· ${esc(u.designation)}</span>` : ''}</span></label>`).join('')}</fieldset></div>
    <label class="check"><input type="checkbox" name="active" ${r.active ? 'checked' : ''}><span>Rule is on</span></label>`;
}
const rulePayload = (d, f) => ({ name: d.name, category_id: d.category_id, priority: d.priority, type: d.type, active: d.active,
  method: f.querySelector('input[name=method]:checked')?.value, user_ids: Object.keys(d).filter((k) => /^u\d+$/.test(k) && d[k]).map((k) => Number(k.slice(1))) });
A['rule-new'] = () => modal('New assignment rule', ruleForm(), { submit: 'Create rule', onSubmit: async (d, f) => { await api('POST', '/api/assignment-rules', rulePayload(d, f)); closeModal(); toast('Rule created'); refresh(); } });
A['rule-edit'] = (el) => {
  const r = S.rules.find((x) => String(x.id) === el.dataset.id);
  modal('Edit assignment rule', ruleForm(r), {
    onSubmit: async (d, f) => { await api('PUT', `/api/assignment-rules/${r.id}`, rulePayload(d, f)); closeModal(); toast('Rule saved'); refresh(); },
    danger: { label: 'Delete rule', confirm: 'Delete this rule?', run: async () => { await api('DELETE', `/api/assignment-rules/${r.id}`); closeModal(); refresh(); } },
  });
};
A['rule-move'] = async (el) => { try { await api('POST', `/api/assignment-rules/${el.dataset.id}/move`, { dir: el.dataset.dir }); refresh(); } catch (ex) { toast(ex.message, true); } };

// ================= Employee portal settings =================
async function portalSettingsTab() {
  const p = await GET('/api/portal/settings');
  S.portalCfg = p;
  return `<div class="grid g2">
    <form class="card" data-submit="portal-save"><div class="card-h"><h2>IT Help Hub (staff portal)</h2><button class="btn primary sm" type="submit">Save</button></div>
      <div class="card-b" style="display:grid;gap:12px">
        <p class="muted small" style="margin:0">Site teams and staff report IT problems at <a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.url)}</a>, signing in with their <b>employee number and name</b>. The device remembers them for ${p.rememberDays} days after their last visit.</p>
        <label class="check"><input type="checkbox" name="enabled" ${p.enabled ? 'checked' : ''}><span>IT Help Hub is on</span></label>
        <label class="check"><input type="checkbox" name="selfRegister" ${p.selfRegister ? 'checked' : ''}><span><b>Open registration:</b> anyone can create their own account and report problems straight away. IT doesn't need to add them.</span></label>
        <label class="check"><input type="checkbox" name="verifyNew" ${p.verifyNew ? 'checked' : ''}><span>Optional: mark new registrations <i>unverified</i> until IT confirms them (they can still report problems)</span></label>
        <label class="check"><input type="checkbox" name="requireEmail" ${p.requireEmail ? 'checked' : ''}><span>Make <b>Email ID</b> required when registering (untick if some staff, such as site workers, have no email)</span></label>
        <dl class="kv"><dt>Tickets · 30 days</dt><dd>${p.tickets30}</dd><dt>Registered themselves</dt><dd>${p.registered ? `<a href="#/people">${p.registered} people</a>` : '0'}</dd>
          <dt>Waiting to verify</dt><dd>${p.unverified ? `<a href="#/people?active=unverified">${p.unverified} people</a>` : '0'}</dd></dl>
        <div class="notice">Portal sign-ins can only raise and follow their own tickets and see their own equipment, whatever their role. IT staff always use the normal sign-in. Because an employee number and name aren't secret, <b>never put passwords or other sensitive information in ticket replies</b>.</div>
      </div></form>
    <div class="card"><div class="card-h"><h2>QR code for sites</h2><button class="btn sm" data-act="portal-poster">Print poster</button></div>
      <div class="card-b" style="display:grid;gap:10px;justify-items:center">
        <img src="${p.qr}" alt="QR code linking to the employee portal" width="200" height="200" style="border:1px solid var(--line);border-radius:8px">
        <p class="muted small center" style="margin:0">Put this on notice boards, site cabins and meeting rooms. Scanning it opens the portal on a phone.</p>
        <button class="btn sm" data-act="portal-copy">Copy link</button>
      </div></div>
  </div>`;
}
A['portal-save'] = async (f) => {
  const d = formData(f);
  if (!d.enabled && !confirm('Turning the portal off signs everyone out of it. Continue?')) return;
  try { await api('PUT', '/api/portal/settings', { enabled: d.enabled, selfRegister: d.selfRegister, verifyNew: d.verifyNew, requireEmail: d.requireEmail }); toast('Saved'); refresh(); } catch (ex) { toast(ex.message, true); }
};
A['portal-copy'] = async () => { try { await navigator.clipboard.writeText(S.portalCfg.url); toast('Link copied'); } catch { toast(S.portalCfg.url); } };
A['portal-poster'] = () => {
  const p = S.portalCfg;
  $('#print-area').innerHTML = `<div style="text-align:center;padding-top:20mm">
    <div style="font-size:40px;font-weight:800">Need IT help?</div><div style="font-size:20px;font-weight:600;margin-top:4px">IT Help Hub</div>
    <div style="font-size:22px;margin:8px 0 18px">Scan to report a problem with your laptop, phone, printer, Wi-Fi, email or anything IT</div>
    <img src="${p.qr}" alt="" style="width:110mm;height:110mm">
    <div style="font-size:18px;margin-top:14px">or open <b>${esc(p.url)}</b></div>
    <div style="font-size:16px;margin-top:22px">First time? Tap <b>Create your account</b>. Then just your <b>employee number</b> and <b>name</b>. No password needed.</div>
    <div style="font-size:14px;margin-top:30px;color:#555">DIFM · Information Technology</div></div>`;
  window.print();
};

// ================= Backups (master only) =================
async function backupsTab() {
  const b = await GET('/api/backups');
  const last = b.backups[0];
  const ageH = last ? (Date.now() - new Date(last.created)) / 3600e3 : null;
  const health = !last ? ['bad', 'No backups yet'] : ageH > 36 ? ['bad', `Last backup ${Math.round(ageH)} hours ago`] : ['ok', 'Backups are up to date'];
  return `<div class="grid g2" style="margin-bottom:16px">
    <div class="card"><div class="card-h"><h2>Automatic backups</h2><span class="badge t-${health[0]}">${esc(health[1])}</span></div>
      <div class="card-b" style="display:grid;gap:12px">
        <dl class="kv"><dt>Schedule</dt><dd>${b.schedule === 'off' ? '<b>Off</b> (BACKUP_SCHEDULE=off)' : `Every day at ${esc(b.schedule)} (server time)`}</dd>
          <dt>Kept</dt><dd>Last ${b.keep} backups</dd><dt>Location</dt><dd class="mono small">${esc(b.dir)}</dd></dl>
        ${b.lastError ? `<div class="notice">Last backup error: ${esc(b.lastError)}</div>` : ''}
        <div><button class="btn primary" data-act="backup-now">Back up now</button></div>
        <p class="muted small" style="margin:0">Each backup contains a verified copy of the database, all uploaded files (copied incrementally), and the 2FA encryption key.
          <b>Keep a copy away from this server</b>: set <span class="mono">BACKUP_DIR</span> to a network share or Azure Files, or copy the backups folder off-site regularly.</p>
      </div></div>
    <div class="card"><div class="card-h"><h2>Restoring</h2></div><div class="card-b small" style="display:grid;gap:8px">
      <p style="margin:0">Restoring replaces all current data, so it is done on the server itself with the app stopped:</p>
      <ol style="margin:0;padding-left:18px;display:grid;gap:4px"><li>Stop IT Hub.</li><li>Run <span class="mono">npm run restore-backup</span> to list backups.</li>
        <li>Run <span class="mono">npm run restore-backup -- &lt;name&gt;</span>.</li><li>Start IT Hub again.</li></ol>
      <p class="muted" style="margin:0">The current database is moved aside, never deleted, so a restore can be undone.</p></div></div>
  </div>
  <div class="card"><div class="card-h"><h2>Backups</h2><span class="muted small">${b.backups.length}</span></div>
    ${b.backups.length ? `<div class="table-wrap"><table><thead><tr><th>Created</th><th>Type</th><th>Tickets</th><th>Users</th><th>Assets</th><th>Files</th><th>Size</th><th>Check</th><th></th></tr></thead><tbody>
    ${b.backups.map((x) => x.broken ? `<tr><td colspan="9" class="mono">${esc(x.name)} <span class="badge t-bad">Incomplete</span></td></tr>` : `<tr>
      <td class="nowrap">${new Date(x.created).toLocaleString()}</td><td>${esc(label(x.reason))}${x.by ? `<span class="sub">${esc(x.by)}</span>` : ''}</td>
      <td>${x.counts.tickets}</td><td>${x.counts.users}</td><td>${x.counts.assets}</td><td>${x.attachmentsMirrored}${x.attachmentsNew ? ` <span class="muted small">(+${x.attachmentsNew})</span>` : ''}</td>
      <td class="nowrap">${fmtSize(x.dbBytes)}</td><td>${x.integrity === 'ok' ? '<span class="badge t-ok">Verified</span>' : `<span class="badge t-bad">${esc(x.integrity)}</span>`}</td>
      <td class="right"><a class="btn sm" href="/api/backups/${esc(x.name)}/download">Download</a></td></tr>`).join('')}</tbody></table></div>` : empty('No backups yet. Click "Back up now" to make the first one.')}
  </div>`;
}
A['backup-now'] = async (el) => {
  el.disabled = true;
  el.textContent = 'Backing up…';
  try { const m = await api('POST', '/api/backups'); toast(`Backup created and verified (${m.seconds}s)`); refresh(); }
  catch (ex) { toast(ex.message, true); el.disabled = false; el.textContent = 'Back up now'; }
};

// ================= Security settings (master only) =================
async function securitySettings() {
  const s = await GET('/api/security');
  const privLabels = s.privilegedPermissions.map((k) => S.meta.permissions.find((p) => p.key === k)?.label || k);
  return `<div class="grid g2">
    <form class="card" data-submit="security-save"><div class="card-h"><h2>Who must use two-factor sign-in</h2><button class="btn primary sm" type="submit">Save</button></div>
      <div class="card-b" style="display:grid;gap:10px">
        ${Object.entries(s.policies).map(([k, l]) => `<label class="check"><input type="radio" name="policy" value="${k}" ${s.policy === k ? 'checked' : ''}> ${esc(l)}</label>`).join('')}
        <p class="muted small" style="margin:0"><b>Administrators</b> means anyone whose role includes: ${privLabels.map(esc).join(', ')}. The master account always needs 2FA.</p>
        <p class="muted small" style="margin:0">This applies to password sign-ins. Microsoft 365 sign-ins use Microsoft's own verification. Make sure MFA is turned on in your Microsoft 365 tenant too (Security defaults or Conditional Access).</p>
      </div></form>
    <div class="card"><div class="card-h"><h2>Status</h2><span class="badge ${s.missing.length ? 't-warn' : 't-ok'}">${s.enrolled} / ${s.required} set up</span></div>
      <div class="card-b">${s.missing.length
        ? `<p class="small" style="margin:0 0 8px">These people must set up 2FA. They'll be guided through it at their next password sign-in:</p>
           <ul class="result-list">${s.missing.map((u) => `<li><a href="#/people/${u.id}">${esc(u.name)}</a><span class="muted small">${esc(realEmail(u.email))}</span></li>`).join('')}</ul>`
        : '<p class="muted" style="margin:0">Everyone who needs two-factor sign-in has it set up.</p>'}</div></div>
  </div>`;
}
A['security-save'] = async (f) => {
  const policy = f.querySelector('input[name=policy]:checked')?.value;
  try { await api('PUT', '/api/security', { policy }); toast('Security policy saved'); refresh(); } catch (ex) { toast(ex.message, true); }
};

// ================= Email-to-ticket settings =================
async function inboundSettings(q) {
  const [st, rows] = await Promise.all([GET('/api/inbound/status'), GET('/api/inbound' + qs({ status: q.status }))]);
  S.inboundRows = rows;
  const c = st.counts;
  const order = ['ticket_created', 'comment_added', 'held', 'ignored', 'error'];
  return `
    <div class="grid g2" style="margin-bottom:16px">
      <div class="card"><div class="card-h"><h2>Mailbox</h2>${!st.enabled ? '<span class="badge t-grey">Off</span>' : st.problems.length || st.lastError ? '<span class="badge t-bad">Needs attention</span>' : '<span class="badge t-ok">Active</span>'}</div>
        <div class="card-b" style="display:grid;gap:14px">
          ${st.enabled ? `<dl class="kv"><dt>Mailbox</dt><dd>${esc(st.mailbox || '—')}</dd><dt>Checks</dt><dd>Every ${st.pollSeconds} seconds</dd>
            <dt>Last check</dt><dd>${st.lastPollAt ? `${fmtDT(st.lastPollAt)} · ${st.lastCount} new` : 'Not yet'}</dd>
            <dt>Last 7 days</dt><dd>${order.filter((k) => c[k]).map((k) => `${badge('inbound', k)} ${c[k]}`).join(' ') || '<span class="muted">Nothing received</span>'}</dd></dl>
            ${st.lastError ? `<div class="notice">Last check failed: ${esc(st.lastError)}</div>` : ''}
            ${st.problems.length ? `<div class="notice">${st.problems.map(esc).join('<br>')}</div>` : ''}
            <div><button class="btn" data-act="inbound-poll">Check mailbox now</button></div>`
          : '<div class="notice">Email-to-ticket is off. To turn it on, set <b>EMAIL_INBOUND=graph</b> and <b>INBOUND_MAILBOX</b> on the server (see the README), then restart.</div>'}
          <p class="muted small" style="margin:0">New emails from registered staff become tickets. Replies with a ticket number such as <span class="mono">[INC-1009]</span> in the subject, or in the same email thread, are added to that ticket. Only the requester or IT staff can add to a ticket. Out-of-office replies, bounces and newsletters are ignored.</p>
        </div></div>
      <form class="card" data-submit="inbound-save"><div class="card-h"><h2>Emails from unknown senders</h2><button class="btn primary sm" type="submit">Save</button></div>
        <div class="card-b" style="display:grid;gap:12px">
          <label class="check"><input type="radio" name="unknown" value="hold" ${st.unknown === 'hold' ? 'checked' : ''}> Hold for review (recommended). An admin decides below.</label>
          <label class="check"><input type="radio" name="unknown" value="create_user" ${st.unknown === 'create_user' ? 'checked' : ''}> Create an Employee account automatically, only for these domains:</label>
          ${field('Allowed domains', input('allowedDomains', st.allowedDomains, 'placeholder="e.g. yourcompany.com, yourcompany.ae"'))}
          <p class="muted small" style="margin:0">Senders from any other domain are always held. Spam filtering and sender checks (SPF/DKIM/DMARC) are done by Microsoft 365 before mail reaches the mailbox.</p>
        </div></form>
    </div>
    <div class="card"><div class="card-h"><h2>Received emails</h2>
      ${select('status', opts(order, q.status, { blank: 'All results' }), 'data-change="filter" aria-label="Result"')}</div>
      ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Received</th><th>From</th><th>Subject</th><th>Result</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td class="nowrap">${fmtDT(r.received_at || r.created_at)}</td>
        <td>${esc(r.from_name || r.from_addr)}<span class="sub">${esc(r.from_addr || '')}</span></td>
        <td>${esc(r.subject || '(no subject)')}</td>
        <td>${badge('inbound', r.status)}${r.ticket_id ? ` <a class="mono" href="#/tickets/${r.ticket_id}">${esc(r.ticket_number)}</a>` : ''}<span class="sub">${esc(r.reason || '')}</span></td>
        <td class="right nowrap"><button class="btn sm" data-act="inbound-view" data-id="${r.id}">View</button>
          ${['held', 'error', 'ignored'].includes(r.status) ? ` <button class="btn sm" data-act="inbound-convert" data-id="${r.id}">Create ticket</button>` : ''}
          ${['held', 'error'].includes(r.status) ? ` <button class="btn sm" data-act="inbound-dismiss" data-id="${r.id}">Dismiss</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>` : empty(st.enabled ? 'No emails received yet.' : 'Nothing here until email-to-ticket is turned on.')}
    </div>`;
}
A['inbound-save'] = async (f) => {
  const d = formData(f);
  const unknown = f.querySelector('input[name=unknown]:checked')?.value;
  try { await api('PUT', '/api/inbound/settings', { unknown, allowedDomains: d.allowedDomains }); toast('Saved'); refresh(); } catch (ex) { toast(ex.message, true); }
};
A['inbound-poll'] = async (el) => {
  el.disabled = true;
  try { const s = await api('POST', '/api/inbound/poll'); toast(s.lastError ? `Check failed: ${s.lastError}` : `Mailbox checked: ${s.lastCount} new`, !!s.lastError); refresh(); }
  catch (ex) { toast(ex.message, true); } finally { el.disabled = false; }
};
A['inbound-view'] = async (el) => {
  const r = await GET(`/api/inbound/${el.dataset.id}`);
  modal(r.subject || '(no subject)', `<div class="muted small">From ${esc(r.from_name ? `${r.from_name} <${r.from_addr}>` : r.from_addr)} · ${fmtDT(r.received_at)} · ${badge('inbound', r.status)}</div>
    ${r.reason ? `<div class="notice">${esc(r.reason)}</div>` : ''}
    <div class="card card-b prewrap" style="max-height:50vh;overflow:auto">${r.body ? esc(r.body) : '<span class="muted">(no text)</span>'}</div>`);
};
A['inbound-convert'] = (el) => {
  const r = S.inboundRows.find((x) => String(x.id) === el.dataset.id);
  const known = S.meta.users.find((u) => r.user_name && u.name === r.user_name);
  modal('Create ticket from email', `
    <p class="muted" style="margin:0">From <b>${esc(r.from_addr)}</b>: ${esc(r.subject || '(no subject)')}</p>
    ${field('Requester', select('requester_id', `<option value="new">Create a new Employee account for ${esc(r.from_addr)}</option>` +
      opts(S.meta.users, known?.id, { text: (u) => `${u.name}${u.department ? ' · ' + u.department : ''}` })))}
    <p class="muted small" style="margin:0">The requester gets the usual confirmation email.</p>`, {
    submit: 'Create ticket',
    onSubmit: async (d) => { const { id } = await api('POST', `/api/inbound/${r.id}/convert`, d); await reloadMeta(); closeModal(); toast('Ticket created'); go(`#/tickets/${id}`); },
  });
  if (!known) $('.modal select[name=requester_id]').value = 'new';
};
A['inbound-dismiss'] = async (el) => {
  try { await api('POST', `/api/inbound/${el.dataset.id}/dismiss`); toast('Dismissed'); refresh(); } catch (ex) { toast(ex.message, true); }
};

// ================= Reports =================
route(/^\/reports$/, async (m, q) => {
  const days = q.days || '30';
  const r = await GET(`/api/reports?days=${days}`);
  const comp = r.sla.total ? Math.round((r.sla.met / r.sla.total) * 100) : null;
  return head('Reports', `Service desk performance over the last ${r.days} days.`, `
    ${select('days', opts(['7', '30', '90', '365'].map((d) => ({ id: d, name: `Last ${d} days` })), days), 'data-change="filter" aria-label="Period"')}
    <a class="btn" href="/api/export/tickets.csv">Tickets CSV</a><a class="btn" href="/api/export/assets.csv">Assets CSV</a><a class="btn" href="/api/export/assignments.csv">Assignments CSV</a>`) + `
    <div class="kpis">
      <div class="kpi"><div class="k-label">Tickets created</div><div class="k-val">${r.created}</div></div>
      <div class="kpi"><div class="k-label">Resolved</div><div class="k-val">${r.sla.total}</div></div>
      <div class="kpi ${comp == null ? '' : comp >= 90 ? 'ok' : comp >= 75 ? 'warn' : 'bad'}"><div class="k-label">SLA compliance</div><div class="k-val">${comp == null ? '—' : comp + '%'}</div><div class="k-sub">Target ≥ 90%</div></div>
      <div class="kpi"><div class="k-label">Avg first response</div><div class="k-val">${hours(r.sla.avg_response_h)}</div></div>
      <div class="kpi"><div class="k-label">Avg resolution</div><div class="k-val">${hours(r.sla.avg_resolve_h)}</div></div>
      <div class="kpi ${r.csat.satisfied == null ? '' : r.csat.satisfied >= 85 ? 'ok' : r.csat.satisfied >= 70 ? 'warn' : 'bad'}"><div class="k-label">Satisfaction (CSAT)</div><div class="k-val">${r.csat.satisfied == null ? '—' : r.csat.satisfied + '%'}</div><div class="k-sub">${r.csat.n ? `${r.csat.n} ratings · avg ${Number(r.csat.avg).toFixed(1)}/5` : 'No ratings yet'}</div></div>
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-h"><h2>Technician performance</h2></div><div class="table-wrap"><table>
        <thead><tr><th>Technician</th><th>Assigned</th><th>Open</th><th>Resolved</th><th>SLA met</th><th>Avg resolve</th><th>CSAT</th></tr></thead><tbody>
        ${r.technicians.map((t) => `<tr><td><b>${esc(t.name)}</b></td><td>${t.assigned}</td><td>${t.open || 0}</td><td>${t.resolved || 0}</td>
          <td>${t.resolved ? Math.round(((t.met || 0) / t.resolved) * 100) + '%' : '—'}</td><td>${hours(t.avg_h)}</td><td>${r.techCsat[t.id] ? `${Number(r.techCsat[t.id].avg).toFixed(1)} <span class="muted small">(${r.techCsat[t.id].n})</span>` : '—'}</td></tr>`).join('')}
      </tbody></table></div></div>
      <div class="card"><div class="card-h"><h2>Tickets by department</h2></div><div class="card-b">${bars(r.byDepartment)}</div></div>
      <div class="card"><div class="card-h"><h2>Asset value by type</h2></div><div class="card-b">${bars(r.assetValue, { fmt: money })}</div></div>
      <div class="card"><div class="card-h"><h2>Assigned equipment by department</h2></div><div class="card-b">${bars(r.assetsByDepartment)}</div></div>
      <div class="card"><div class="card-h"><h2>Most-read help articles</h2><a href="#/kb">Knowledge base</a></div>${r.topArticles.length ? `<div class="table-wrap"><table><tbody>${r.topArticles.map((a) => `<tr data-href="/kb/${a.id}"><td>${esc(a.title)}</td><td class="nowrap">${a.views} views</td><td class="nowrap muted small">${a.helpful_yes + a.helpful_no ? Math.round((a.helpful_yes / (a.helpful_yes + a.helpful_no)) * 100) + '% helpful' : ''}</td></tr>`).join('')}</tbody></table></div>` : empty('No articles yet.')}</div>
      <div class="card" style="grid-column:1/-1"><div class="card-h"><h2>Recent feedback</h2></div>${r.csat.recent.length ? `<div class="table-wrap"><table><tbody>${r.csat.recent.map((x) => `<tr data-href="/tickets/${x.ticket_id}"><td class="nowrap"><b>${x.rating}/5</b> ${'★'.repeat(x.rating)}</td><td><span class="mono muted">${esc(x.number)}</span> ${esc(x.subject)}<span class="sub">${x.comment ? '“' + esc(x.comment) + '”' : 'No comment'}</span></td><td class="small">${esc(x.requester)}<span class="sub">handled by ${esc(x.assignee || '—')}</span></td><td class="muted small nowrap">${ago(x.created_at)}</td></tr>`).join('')}</tbody></table></div>` : empty('No feedback in this period yet.')}</div>
    </div>`;
});

// ================= Audit =================
route(/^\/audit$/, async (m, q) => {
  const rows = await GET('/api/audit' + qs({ entity: q.entity }));
  return head('Audit log', 'Who did what, and when. Last 500 events.', select('entity', opts(['ticket', 'asset', 'user', 'project', 'departments', 'designations', 'categories', 'asset_types', 'sla_policies'], q.entity, { blank: 'All entities' }), 'data-change="filter"')) + `
    <div class="card">${rows.length ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>User</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead><tbody>
      ${rows.map((l) => {
        const link = l.entity === 'ticket' ? `#/tickets/${l.entity_id}` : l.entity === 'asset' ? `#/assets/${l.entity_id}` : l.entity === 'user' ? `#/people/${l.entity_id}` : l.entity === 'project' ? `#/projects/${l.entity_id}` : '';
        return `<tr><td class="nowrap">${fmtDT(l.created_at)}</td><td>${esc(l.actor || 'System')}</td><td><span class="badge plain t-grey">${esc(l.action)}</span></td>
          <td>${link && l.entity_id ? `<a href="${link}">${esc(l.entity)} #${l.entity_id}</a>` : esc(l.entity)}</td><td class="small">${esc(l.details || '')}</td></tr>`;
      }).join('')}</tbody></table></div>` : empty('No events.')}</div>`;
});

// ================= Search =================
A.search = (f) => { const v = f.q.value.trim(); if (v) go(`#/search?q=${encodeURIComponent(v)}`); };
route(/^\/search$/, async (m, q) => {
  const r = await GET(`/api/search?q=${encodeURIComponent(q.q || '')}`);
  const block = (title, list, fn) => (list == null ? '' : `<div class="card"><div class="card-h"><h2>${title}</h2><span class="muted small">${list.length}</span></div>${list.length ? `<ul class="result-list">${list.map(fn).join('')}</ul>` : empty('No matches')}</div>`);
  return head(`Search: “${esc(q.q || '')}”`, '') + `<div class="grid g2">
    ${block('Tickets', r.tickets, (t) => `<li><a href="#/tickets/${t.id}"><span class="mono">${esc(t.number)}</span> ${esc(t.subject)}</a>${badge('status', t.status)}</li>`)}
    ${block('Assets', r.assets, (a) => `<li><a href="#/assets/${a.id}"><b class="mono">${esc(a.tag)}</b> ${esc(a.name)}</a>${badge('asset', a.status)}</li>`)}
    ${block('People', r.users, (u) => `<li><a href="#/people/${u.id}">${esc(u.name)}</a><span class="muted small">${esc(u.emp_code || '')}${realEmail(u.email) ? ' · ' + esc(u.email) : ''}</span></li>`)}
    ${block('Projects', r.projects, (p) => `<li><a href="#/projects/${p.id}"><span class="mono">${esc(p.code || '')}</span> ${esc(p.name)}</a>${badge('project', p.status)}</li>`)}
  </div>`;
});

// ================= Profile =================
route(/^\/profile$/, async () => {
  const { user: u } = await GET('/api/auth/me');
  return head('My profile', '') + `<div class="grid g2">
    <div class="card"><div class="card-h"><h2>Details</h2></div><div class="card-b"><dl class="kv">
      <dt>Name</dt><dd>${esc(u.name)}</dd><dt>Employee code</dt><dd class="mono">${esc(u.emp_code || '—')}</dd><dt>Email</dt><dd>${esc(realEmail(u.email) || '—')}</dd>
      <dt>Phone</dt><dd>${esc(u.phone || '—')}</dd><dt>Designation</dt><dd>${esc(u.designation || '—')}</dd><dt>Department</dt><dd>${esc(u.department || '—')}</dd>
      <dt>Access</dt><dd>${roleChip(u)}</dd>
      <dt>Sign-in</dt><dd>${u.sso_linked ? '<span class="badge t-ok">Microsoft 365</span>' : 'Password'}</dd></dl>
      <p class="muted small">To correct your details, raise a ticket under Access &amp; Accounts.</p></div></div>
    ${u.sso_linked && S.auth.localLogin !== 'all' ? `<div class="card"><div class="card-h"><h2>Password</h2></div><div class="card-b muted">You sign in with your Microsoft 365 account. Manage your password and MFA in Microsoft 365.</div></div>` : `
    <form class="card" data-submit="change-password"><div class="card-h"><h2>Change password</h2></div><div class="card-b" style="display:grid;gap:12px">
      ${field('Current password', input('current', '', 'type="password" required autocomplete="current-password"'))}
      ${field('New password', input('next', '', 'type="password" required autocomplete="new-password" placeholder="Min 8 chars, letter + number"'))}
      ${field('Confirm new password', input('confirm', '', 'type="password" required autocomplete="new-password"'))}
      <div><button class="btn primary" type="submit">Update password</button></div></div></form>`}
    ${securityCard(u)}
  </div>`;
});
A['change-password'] = async (f) => {
  const d = formData(f);
  if (d.next !== d.confirm) return toast('New passwords do not match', true);
  try { await api('POST', '/api/auth/password', d); f.reset(); toast('Password updated. Other sessions were signed out.'); } catch (ex) { toast(ex.message, true); }
};

boot();
