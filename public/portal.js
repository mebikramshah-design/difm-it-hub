/* DIFM IT Hub: Employee portal (report IT problems with employee number + name). No build step. */
'use strict';

// ---------- Utilities ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toDate = (s) => (s ? new Date(s.length <= 10 ? s + 'T00:00:00' : s.replace(' ', 'T') + 'Z') : null);
const fmtDT = (s) => (s ? toDate(s).toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
function ago(s) {
  const m = Math.round((Date.now() - toDate(s).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}
const PREFIX = { incident: 'INC', request: 'REQ', problem: 'PRB', change: 'CHG' };
const STATUS = {
  open: ['New', 'info'], in_progress: ['Being worked on', 'purple'], on_hold: ['Waiting', 'warn'], resolved: ['Fixed? Please confirm', 'ok'], closed: ['Closed', 'grey'],
};
const statusBadge = (s) => `<span class="badge t-${(STATUS[s] || [s, 'grey'])[1]}">${esc((STATUS[s] || [s])[0])}</span>`;
const fmtSize = (b) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);
const initials = (n) => String(n || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const S = { cfg: null, me: null, meta: null, files: [] };
const HEADERS = { 'X-Requested-With': 'ithub', 'X-Client': 'portal' };

async function api(method, url, body) {
  const res = await fetch(url, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...HEADERS },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && !url.startsWith('/api/portal/login')) { S.me = null; render(); throw new Error('Please sign in again'); }
  if (!res.ok) throw new Error(data?.error || `Something went wrong (${res.status})`);
  return data;
}
async function upload(files, params) {
  const errors = [];
  for (const f of files) {
    try {
      const r = await fetch('/api/attachments?' + new URLSearchParams(params), {
        method: 'POST', credentials: 'same-origin', body: f,
        headers: { ...HEADERS, 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) },
      });
      if (!r.ok) errors.push((await r.json().catch(() => ({}))).error || `${f.name}: upload failed`);
    } catch { errors.push(`${f.name}: upload failed`); }
  }
  return errors;
}
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (bad ? ' error' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = 'toast'), 4000);
}

// ---------- Category tiles (matched to the IT team's ticket categories by name) ----------
const TILES = [
  { ico: '💻', label: 'Laptop or PC', hint: "Slow, broken, won't start", match: /hardware/i },
  { ico: '📧', label: 'Email & Teams', hint: 'Outlook, Teams, calendar', match: /email|collab/i },
  { ico: '🖨️', label: 'Printer', hint: 'Printing or scanning', match: /print/i },
  { ico: '📶', label: 'Internet & Wi-Fi', hint: 'No connection, VPN', match: /network|internet/i },
  { ico: '🔑', label: 'Password & access', hint: 'Locked out, permissions', match: /access|account/i },
  { ico: '🧩', label: 'Software & apps', hint: 'Errors, installs, ERP', match: /software|erp|business/i },
  { ico: '📦', label: 'Request equipment', hint: 'Laptop, phone, accessories', match: /request|equipment/i, type: 'request' },
  { ico: '❓', label: 'Something else', hint: 'Anything IT', match: null },
];
const tileCategory = (t) => (t.match ? S.meta?.categories.find((c) => t.match.test(c.name))?.id : null) || null;

// ---------- Events (delegated; no inline handlers so the strict CSP holds) ----------
const A = {};
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]');
  if (!a) return;
  e.preventDefault();
  A[a.dataset.act]?.(a, e);
});
document.addEventListener('change', (e) => { const a = e.target.closest('[data-change]'); if (a) A[a.dataset.change]?.(a, e); });
document.addEventListener('input', (e) => { const a = e.target.closest('[data-input]'); if (a) A[a.dataset.input]?.(a, e); });
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('form[data-submit]');
  if (!f) return;
  e.preventDefault();
  const btn = f.querySelector('[type=submit]');
  if (btn) { btn.disabled = true; btn.dataset.label = btn.textContent; btn.textContent = 'Please wait…'; }
  try { await A[f.dataset.submit]?.(f); } finally { if (btn && document.contains(btn)) { btn.disabled = false; btn.textContent = btn.dataset.label; } }
});
window.addEventListener('hashchange', () => render());
const form = (f) => Object.fromEntries([...f.elements].filter((x) => x.name).map((x) => [x.name, x.type === 'checkbox' ? x.checked : x.value]));
const view = (html) => { $('#p-view').innerHTML = html; $('#p-view').focus({ preventScroll: true }); window.scrollTo(0, 0); };
const errBox = (id) => `<p class="form-error" id="${id}"></p>`;
const showErr = (id, msg) => { const el = $(`#${id}`); if (el) el.textContent = msg; else toast(msg, true); };

// ---------- Start ----------
async function start() {
  S.cfg = await fetch('/api/portal/config').then((r) => r.json()).catch(() => ({ enabled: false }));
  if (S.cfg.review && !document.querySelector('.review-pill')) document.body.insertAdjacentHTML('beforeend', '<div class="review-pill" role="note">Review copy · sample data only</div>');
  if (!S.cfg.enabled) {
    view('<div class="p-card p-auth"><h1>IT Help Hub</h1><p>The IT Help Hub is not available right now. Please contact the IT helpdesk.</p></div>');
    return;
  }
  try {
    S.me = await api('GET', '/api/portal/me');
    S.meta = await api('GET', '/api/meta');
  } catch { S.me = null; }
  render();
}

function header() {
  $('#p-user').innerHTML = S.me
    ? `<span class="who">${esc(S.me.name)}</span><a href="#/profile" class="avatar" title="My details" aria-label="My details">${esc(initials(S.me.name))}</a>`
    : '<a href="/">IT staff sign-in</a>';
}

async function render() {
  header();
  const [path, q] = (location.hash.slice(1) || '/').split('?');
  const query = Object.fromEntries(new URLSearchParams(q || ''));
  if (!S.me) return path === '/register' && S.cfg.selfRegister ? pageRegister() : pageSignIn();
  try {
    if (path === '/new') return await pageNew(query);
    const m = path.match(/^\/t\/(\d+)$/);
    if (m) return await pageTicket(m[1]);
    if (path === '/profile') return await pageProfile();
    if (path === '/kb') return await pageKb(query);
    const k = path.match(/^\/kb\/(\d+)$/);
    if (k) return await pageArticle(k[1]);
    return await pageHome();
  } catch (ex) {
    view(`<div class="p-card"><h2>Something went wrong</h2><p class="muted">${esc(ex.message)}</p><a class="btn" href="#/">Back</a></div>`);
  }
}

// ---------- Sign in / register ----------
function pageSignIn() {
  const saved = store.get('itportal.who');
  view(`<div class="p-card p-auth">
    <div><h1>Welcome to IT Help Hub</h1><p class="p-sub">Report IT problems and follow them up. Sign in with your employee number and name. You'll only need to do this once on this device.</p></div>
    <form data-submit="signin" autocomplete="on">
      <label>Employee number<input name="emp_code" required autocapitalize="characters" autocomplete="username" value="${esc(saved?.code || '')}" placeholder="e.g. OPS-012"></label>
      <label>Full name<input name="name" required autocomplete="name" value="${esc(saved?.name || '')}" placeholder="First and last name"></label>
      <label class="p-check"><input type="checkbox" name="remember" checked><span>Keep me signed in on this device<small>Untick this on a shared or public computer.</small></span></label>
      ${errBox('signin-err')}
      <button class="btn primary block" type="submit">Continue</button>
    </form>
    ${S.cfg.selfRegister ? '<div class="divider"><span>First time here?</span></div><a class="btn block p-big" href="#/register">Create your account (1 minute)</a>' : ''}
    <div class="p-links">${S.cfg.selfRegister ? '' : '<span class="muted small">Not registered? Contact IT.</span>'}
      ${saved ? '<a href="#" data-act="forget">Not you?</a>' : ''}</div>
  </div>`);
  setTimeout(() => $(saved ? 'button[type=submit]' : 'input[name=emp_code]')?.focus(), 30);
}
A.forget = () => { store.del('itportal.who'); pageSignIn(); };
A.signin = async (f) => {
  const d = form(f);
  try {
    await api('POST', '/api/portal/login', d);
    if (d.remember) store.set('itportal.who', { code: d.emp_code.trim(), name: d.name.trim() }); else store.del('itportal.who');
    location.hash = '#/';
    await start();
  } catch (ex) { showErr('signin-err', ex.message); }
};
function pageRegister() {
  view(`<div class="p-card p-auth">
    <div><h1>Create your account</h1><p class="p-sub">Tell us who you are, then report your problem straight away. You only do this once.</p></div>
    <form data-submit="register" autocomplete="on">
      <label>Employee number *<input name="emp_code" required autocapitalize="characters" placeholder="As on your ID card or payslip"></label>
      <label>Full name *<input name="name" required autocomplete="name" placeholder="First and last name"></label>
      <label><span>Email ID${S.cfg.requireEmail ? ' *' : ' <span class="muted" style="font-weight:400">(optional)</span>'}</span><input name="email" type="email" autocomplete="email" inputmode="email" placeholder="name@company.com" ${S.cfg.requireEmail ? 'required' : ''}>
        <small class="muted" style="font-weight:400">We email you when IT replies or fixes your problem.</small></label>
      <label>Department<select name="department_id"><option value="">Choose…</option>${S.cfg.departments.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></label>
      <label>Site or office<input name="location" placeholder="e.g. Al Quoz site, Head Office 2nd floor"></label>
      <label>Mobile number${S.cfg.requireEmail ? '' : ' *'}<input name="phone" type="tel" autocomplete="tel" placeholder="+971 5x xxx xxxx"></label>
      <label class="p-check"><input type="checkbox" name="remember" checked><span>Keep me signed in on this device<small>Untick this on a shared or public computer.</small></span></label>
      ${errBox('reg-err')}
      <button class="btn primary block" type="submit">Create account and continue</button>
    </form>
    <div class="p-links"><a href="#/">Already registered? Sign in</a></div>
  </div>`);
}
A.register = async (f) => {
  const d = form(f);
  try {
    await api('POST', '/api/portal/register', d);
    if (d.remember) store.set('itportal.who', { code: d.emp_code.trim(), name: d.name.trim() });
    location.hash = '#/';
    await start();
    toast('Welcome! You can report a problem now.');
  } catch (ex) { showErr('reg-err', ex.message); }
};

// ---------- Home ----------
async function pageHome() {
  const [tickets, assets] = await Promise.all([api('GET', '/api/tickets'), api('GET', '/api/assets')]);
  const open = tickets.filter((t) => !['closed'].includes(t.status));
  const closed = tickets.filter((t) => t.status === 'closed').slice(0, 5);
  const item = (t) => `<a class="p-item" href="#/t/${t.id}"><b>${esc(t.subject)}</b>${statusBadge(t.status)}
    <span class="meta">${esc(t.number)} · updated ${ago(t.updated_at)}</span></a>`;
  view(`<div class="p-hello"><div><h1>Hi ${esc(S.me.name.split(' ')[0])} 👋</h1><p class="p-sub">What can IT help you with today?</p></div></div>
    
    <a class="btn primary p-big" href="#/new">Report an IT problem</a>
    <form class="p-search" data-submit="kb-search" role="search"><input name="q" type="search" placeholder="🔍 Search help articles (e.g. printer, Wi-Fi, password)" aria-label="Search help articles"></form>
    <div class="tiles">${TILES.map((t, i) => `<a class="tile" href="#/new?c=${i}"><span class="ico" aria-hidden="true">${t.ico}</span>${esc(t.label)}<small>${esc(t.hint)}</small></a>`).join('')}</div>
    ${open.some((t) => t.status === 'resolved') ? '<div class="notice">IT has fixed something for you. Please confirm it\'s working.</div>' : ''}
    <section class="p-card"><h2>My tickets</h2>
      ${open.length ? `<div class="p-list">${open.map(item).join('')}</div>` : '<p class="muted" style="margin:0">No open tickets. 🎉</p>'}
      ${closed.length ? `<details><summary class="small muted">Recently closed (${closed.length})</summary><div class="p-list" style="margin-top:8px">${closed.map(item).join('')}</div></details>` : ''}
    </section>
    ${assets.length ? `<section class="p-card"><h2>My equipment</h2><div class="p-list">${assets.map((a) => `
      <div class="p-item"><b>${esc(a.name)}</b><a class="btn sm" href="#/new?asset=${a.id}">Report a problem</a><span class="meta">${esc(a.tag)}${a.serial ? ' · S/N ' + esc(a.serial) : ''}</span></div>`).join('')}</div></section>` : ''}`);
}

// ---------- New ticket ----------
async function pageNew(q) {
  const assets = await api('GET', '/api/assets');
  S.files = [];
  S.tile = q.c != null && TILES[q.c] ? Number(q.c) : q.asset ? 0 : null;
  view(`<a href="#/" class="small">← Back</a>
    <div><h1>Report an IT problem</h1><p class="p-sub">The more detail you give, the faster IT can fix it.</p></div>
    <form class="p-card p-form" data-submit="create">
      <div><b>What is it about?</b><div class="tiles" style="margin-top:8px">${TILES.map((t, i) => `<button type="button" class="tile ${S.tile === i ? 'on' : ''}" data-act="pick" data-i="${i}"><span class="ico" aria-hidden="true">${t.ico}</span>${esc(t.label)}</button>`).join('')}</div></div>
      <label>What's the problem? *<input name="subject" required maxlength="200" placeholder="e.g. Laptop won't turn on" data-input="suggest" autocomplete="off"></label>
      <div id="p-suggest" class="kb-suggest"></div>
      <label>Tell us more<textarea name="description" rows="4" placeholder="What happened? Any error message? When did it start? Who else is affected?"></textarea></label>
      <fieldset class="urgency" style="border:0;padding:0;margin:0"><legend style="font-weight:600;margin-bottom:8px">How much is it affecting you?</legend>
        <label><input type="radio" name="priority" value="low"><span>It can wait<small>Minor issue or a question</small></span></label>
        <label><input type="radio" name="priority" value="medium" checked><span>It's slowing me down<small>I can work, but it's a problem</small></span></label>
        <label><input type="radio" name="priority" value="high"><span>I can't work<small>Completely blocked</small></span></label>
      </fieldset>
      ${assets.length ? `<label>Which equipment? (optional)<select name="asset_id"><option value="">Not sure / not listed</option>${assets.map((a) => `<option value="${a.id}" ${String(q.asset) === String(a.id) ? 'selected' : ''}>${esc(a.name)} (${esc(a.tag)})</option>`).join('')}</select></label>` : ''}
      <div class="row2">
        <label>Where are you?<input name="location" value="${esc(S.me.location || '')}" placeholder="Site, building, floor"></label>
        <label>Phone to reach you<input name="phone" type="tel" value="${esc(S.me.phone || '')}" placeholder="+971 5x xxx xxxx"></label>
      </div>
      <div class="p-photo"><b>Photo or screenshot (optional)</b>
        <label class="btn"><span>📷 Add a photo or file</span><input type="file" id="p-files" multiple hidden accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.log,.zip" data-change="files"></label>
        <div id="p-picked" class="small muted"></div></div>
      ${errBox('new-err')}
      <button class="btn primary p-big" type="submit">Send to IT</button>
      <p class="p-note">Your location and phone number are saved, so you won't need to type them next time.</p>
    </form>`);
  setTimeout(() => $('input[name=subject]')?.focus({ preventScroll: true }), 30);
}
A.pick = (el) => {
  S.tile = Number(el.dataset.i);
  document.querySelectorAll('.p-form .tile').forEach((t) => t.classList.toggle('on', t === el));
};
A.files = (el) => {
  S.files.push(...el.files);
  el.value = '';
  $('#p-picked').innerHTML = S.files.map((f) => `📎 ${esc(f.name)} (${fmtSize(f.size)})`).join('<br>');
};
A.create = async (f) => {
  const d = form(f);
  if (!d.subject.trim()) return showErr('new-err', 'Please describe the problem in a few words');
  const tile = TILES[S.tile] || null;
  try {
    // Save contact details on the profile so they're pre-filled next time (and IT can see them)
    if ((d.location || '') !== (S.me.location || '') || (d.phone || '') !== (S.me.phone || '')) {
      await api('PUT', '/api/portal/me', { location: d.location, phone: d.phone });
      Object.assign(S.me, { location: d.location, phone: d.phone });
    }
    const type = tile?.type || 'incident';
    const { id } = await api('POST', '/api/tickets', {
      type, subject: d.subject, description: d.description, priority: d.priority, category_id: tile ? tileCategory(tile) : null, asset_id: d.asset_id || null,
    });
    const errs = S.files.length ? await upload(S.files, { entity: 'ticket', entity_id: id }) : [];
    S.files = [];
    view(`<div class="p-card p-done">
      <div class="big">✅</div><h1>Sent to IT</h1>
      <p style="margin:0">Your ticket number is</p><div class="p-num">${PREFIX[type]}-${1000 + id}</div>
      <p class="muted" style="margin:0">You can follow it here${S.me.email ? ', and we\'ll email you updates' : ''}. IT may call you on ${esc(S.me.phone || 'your phone')}.</p>
      ${errs.length ? `<div class="notice">Some files could not be attached: ${esc(errs.join(' · '))}</div>` : ''}
      <div style="display:grid;gap:8px;margin-top:8px"><a class="btn primary p-big" href="#/t/${id}">View my ticket</a><a class="btn" href="#/">Back to home</a></div>
    </div>`);
  } catch (ex) { showErr('new-err', ex.message); }
};

// ---------- Ticket ----------
async function pageTicket(id) {
  const { ticket: t, comments, attachments, feedback } = await api('GET', `/api/tickets/${id}`);
  S.ticket = t;
  S.files = [];
  const files = (cid) => attachments.filter((a) => a.comment_id === cid).map((a) => /^image\//.test(a.content_type)
    ? `<a href="/api/attachments/${a.id}/download?inline=1" target="_blank" rel="noopener"><img src="/api/attachments/${a.id}/download?inline=1" alt="${esc(a.filename)}" style="max-width:160px;max-height:120px;border-radius:8px;border:1px solid var(--line);display:block;margin-top:6px"></a>`
    : `<div style="margin-top:6px">📎 <a href="/api/attachments/${a.id}/download">${esc(a.filename)}</a> <span class="muted small">${fmtSize(a.size)}</span></div>`).join('');
  view(`<a href="#/" class="small">← My tickets</a>
    <div><div class="muted small mono">${esc(t.number)}</div><h1>${esc(t.subject)}</h1>
      <div style="margin-top:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">${statusBadge(t.status)}<span class="muted small">Reported ${fmtDT(t.created_at)}${t.assignee_name ? ` · ${esc(t.assignee_name)} from IT is handling it` : ''}</span></div></div>
    ${t.status === 'resolved' ? `<div class="p-card" style="border-color:#bfe5cf;background:#f3fbf6"><b>IT says this is fixed. Is it working now?</b>
      ${t.resolution ? `<div class="prewrap small">${esc(t.resolution)}</div>` : ''}
      <div class="row2" style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><button class="btn primary" data-act="close">Yes, it's fixed</button><button class="btn" data-act="reopen">No, still a problem</button></div></div>` : ''}
    ${['resolved', 'closed'].includes(t.status) ? (feedback ? `<div class="p-card"><b>Your feedback</b><div style="font-size:22px">${'★'.repeat(feedback.rating)}<span style="color:var(--line)">${'★'.repeat(5 - feedback.rating)}</span></div>${feedback.comment ? `<div class="small">“${esc(feedback.comment)}”</div>` : ''}<p class="p-note">Thank you!</p></div>` : `<form class="p-card p-form rate-form" data-submit="rate"><b>How did we do?</b><div class="rate">${[[5, '😀', 'Excellent'], [4, '🙂', 'Good'], [3, '😐', 'OK'], [2, '🙁', 'Poor'], [1, '😠', 'Very poor']].map(([n, e, l]) => `<label title="${l}"><input type="radio" name="rating" value="${n}" required><span>${e}</span><small>${l}</small></label>`).join('')}</div><textarea name="comment" rows="2" placeholder="Anything to add? (optional)"></textarea><div><button class="btn primary" type="submit">Send feedback</button></div></form>`) : ''}
    <section class="p-card"><b>What you reported</b><div class="prewrap">${t.description ? esc(t.description) : '<span class="muted">No details given.</span>'}</div>${files(null)}</section>
    <section class="p-card"><b>Updates</b>
      ${comments.length ? `<div class="timeline">${comments.map((c) => `<div class="msg"><span class="avatar">${esc(initials(c.author))}</span><div class="bubble">
        <div class="meta"><b>${esc(c.author_it ? c.author : 'You')}</b>${c.author_it ? '<span class="badge plain t-info">IT</span>' : ''}<span>${fmtDT(c.created_at)}</span></div>
        <div class="text">${esc(c.body)}</div>${files(c.id)}</div></div>`).join('')}</div>` : '<p class="muted" style="margin:0">No updates yet. IT will reply here.</p>'}
    </section>
    ${t.status === 'closed' ? '<div class="p-card"><b>This ticket is closed.</b><p class="muted" style="margin:0">Still need help? <a href="#/new">Report a new problem</a>.</p></div>' : `
    <form class="p-card p-form" data-submit="reply"><b>Add more information</b>
      <textarea name="body" rows="3" placeholder="Reply to IT, or add details…"></textarea>
      <div class="p-photo"><label class="btn"><span>📷 Add a photo or file</span><input type="file" multiple hidden accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.log,.zip" data-change="files"></label><div id="p-picked" class="small muted"></div></div>
      ${errBox('reply-err')}
      <button class="btn primary" type="submit">Send</button></form>`}`);
}
A.reply = async (f) => {
  const body = form(f).body.trim();
  const tid = S.ticket.id;
  if (!body && !S.files.length) return showErr('reply-err', 'Write a message or add a photo');
  try {
    if (body) {
      const { id } = await api('POST', `/api/tickets/${tid}/comments`, { body, has_files: S.files.length > 0 });
      if (S.files.length) { await upload(S.files, { entity: 'ticket', entity_id: tid, comment_id: id }); await api('POST', `/api/tickets/${tid}/comments/${id}/notify`); }
    } else await upload(S.files, { entity: 'ticket', entity_id: tid });
    toast('Sent to IT');
    render();
  } catch (ex) { showErr('reply-err', ex.message); }
};
A.rate = async (f) => {
  const rating = f.querySelector('input[name=rating]:checked')?.value;
  try { await api('POST', `/api/tickets/${S.ticket.id}/feedback`, { rating, comment: form(f).comment }); toast('Thank you for your feedback!'); render(); } catch (ex) { toast(ex.message, true); }
};
A.close = async () => { try { await api('PATCH', `/api/tickets/${S.ticket.id}`, { status: 'closed' }); toast('Thanks! Ticket closed. How did we do?'); render(); } catch (ex) { toast(ex.message, true); } };
A.reopen = async () => { try { await api('PATCH', `/api/tickets/${S.ticket.id}`, { status: 'open' }); toast('Ticket reopened. IT has been told.'); render(); } catch (ex) { toast(ex.message, true); } };

// ---------- Help articles ----------
const marks = (s) => esc(s || '').replace(/\u0002/g, '<mark>').replace(/\u0003/g, '</mark>').replace(/[#*_`>]/g, '');
let sugTimer;
A.suggest = (el) => {
  clearTimeout(sugTimer);
  sugTimer = setTimeout(async () => {
    const box = $('#p-suggest');
    const q = el.value.trim();
    if (!box) return;
    if (q.length < 4) { box.innerHTML = ''; return; }
    const list = await api('GET', `/api/kb/suggest?q=${encodeURIComponent(q)}`).catch(() => []);
    box.innerHTML = list.length ? `<div class="small muted">💡 Before you send it: these might fix it in a minute</div>${list.map((a) => `<a href="#/kb/${a.id}" target="_blank" rel="noopener">${esc(a.title)}</a>`).join('')}` : '';
  }, 300);
};
A['kb-search'] = (f) => { location.hash = `#/kb?q=${encodeURIComponent(form(f).q.trim())}`; };
async function pageKb(q) {
  const list = await api('GET', '/api/kb' + (q.q ? `?q=${encodeURIComponent(q.q)}` : ''));
  view(`<a href="#/" class="small">← Home</a><h1>Help articles</h1>
    <form class="p-search" data-submit="kb-search" role="search"><input name="q" type="search" value="${esc(q.q || '')}" placeholder="🔍 Search help articles" aria-label="Search help articles"></form>
    ${list.length ? `<div class="p-list">${list.map((a) => `<a class="p-item" href="#/kb/${a.id}"><b>${esc(a.title)}</b><span></span><span class="meta">${marks(a.snippet)}</span></a>`).join('')}</div>`
      : `<div class="p-card"><p style="margin:0">No articles found${q.q ? ` for "${esc(q.q)}"` : ''}.</p><a class="btn primary" href="#/new">Report the problem to IT</a></div>`}`);
}
async function pageArticle(id) {
  const a = await api('GET', `/api/kb/${id}`);
  S.article = a;
  view(`<a href="#/kb" class="small">← Help articles</a><h1>${esc(a.title)}</h1>
    <article class="p-card kb-body">${window.renderMarkdown(a.body)}</article>
    <div class="p-card" id="p-helpful"><b>Did this fix it?</b><div class="row2" style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
      <button class="btn primary" data-act="helpful" data-v="1">👍 Yes, thanks</button><button class="btn" data-act="helpful" data-v="0">👎 No</button></div></div>`);
}
A.helpful = async (el) => {
  await api('POST', `/api/kb/${S.article.id}/helpful`, { helpful: el.dataset.v === '1' }).catch(() => {});
  $('#p-helpful').innerHTML = el.dataset.v === '1' ? '<b>Great! 🎉 No ticket needed.</b><a class="btn" href="#/">Back to home</a>'
    : '<b>Sorry about that.</b><a class="btn primary p-big" href="#/new">Report the problem to IT</a>';
};

// ---------- My details ----------
async function pageProfile() {
  S.me = await api('GET', '/api/portal/me');
  view(`<a href="#/" class="small">← Home</a><h1>My details</h1>
    <div class="p-card"><dl class="kv"><dt>Name</dt><dd>${esc(S.me.name)}</dd><dt>Employee no.</dt><dd class="mono">${esc(S.me.emp_code || '—')}</dd>
</dl>
      <p class="p-note">To correct your name or employee number, please contact IT.</p></div>
    <form class="p-card p-form" data-submit="save-me"><b>Contact details</b>
      <label>Mobile number<input name="phone" type="tel" value="${esc(S.me.phone || '')}"></label>
      <label>Email ID${S.cfg.requireEmail ? ' *' : ' (optional)'}<input name="email" type="email" value="${esc(S.me.email || '')}" placeholder="name@company.com" ${S.cfg.requireEmail ? 'required' : ''}></label>
      <label>Site or office<input name="location" value="${esc(S.me.location || '')}"></label>
      <label>Department<select name="department_id"><option value="">—</option>${S.cfg.departments.map((d) => `<option value="${d.id}" ${d.id === S.me.department_id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label>
      ${errBox('me-err')}
      <button class="btn primary" type="submit">Save</button></form>
    <div class="p-card"><b>This device</b>
      <p class="muted small" style="margin:0">${S.me.remembered ? `You stay signed in on this device for up to ${S.cfg.rememberDays} days after your last visit.` : 'You will be signed out when you close the browser.'}</p>
      <button class="btn" data-act="signout">Sign out</button></div>`);
}
A['save-me'] = async (f) => {
  try { await api('PUT', '/api/portal/me', form(f)); toast('Saved'); render(); } catch (ex) { showErr('me-err', ex.message); }
};
A.signout = async () => {
  await api('POST', '/api/portal/logout').catch(() => {});
  S.me = null;
  location.hash = '#/';
  render();
};

start();
