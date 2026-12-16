/* AB LIVE Timesheets — app shell, router and pages */
import { CONFIG } from './config.js';
import { DAY_TYPES, CURRENCIES, dayMinutes, totals, money, fmtHours, fmtDate, parseTime, fmtTime, dateRange, defaultRates, defaultRules, dayCalc, isHourly, defaultHourRates, otRates, rateLabel } from './calc.js';
import { createLocalStore } from './store-local.js';
import { buildTimesheetExport, buildInvoiceExport, createGoogleSheet, createLiveJobsSheet } from './sheets.js';
import { draftInvoice, invoiceRecord, openInvoiceWindow } from './invoice.js';
import { tryLiveRate, cachedRate } from './fx.js';
import { openHoursReport } from './report.js';
import { readSpreadsheet, detect, rowsToDays, mergeDays, matchCrew, FIELD_LABELS } from './importer.js';

// ───────────────────────────── tiny DOM helpers
function h(sel, ...args) {
  const [tag, ...rest] = sel.split(/(?=[.#])/);
  const el = document.createElement(tag || 'div');
  for (const p of rest) { if (p[0] === '.') el.classList.add(p.slice(1)); else el.id = p.slice(1); }
  let attrs = null;
  if (args.length && args[0] && typeof args[0] === 'object' && !(args[0] instanceof Node) && !Array.isArray(args[0])) attrs = args.shift();
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (c) => { if (c === null || c === undefined || c === false) return; if (Array.isArray(c)) c.forEach(add); else el.append(c instanceof Node ? c : document.createTextNode(String(c))); };
  args.forEach(add);
  return el;
}
const $ = (s, r = document) => r.querySelector(s);
const clone = (x) => JSON.parse(JSON.stringify(x ?? null));
const num = (v) => { const n = parseFloat(String(v).replace(/[^\d.\-]/g, '')); return isNaN(n) ? 0 : n; };
const todayIso = () => new Date().toISOString().slice(0, 10);
const curOpts = (sel) => Object.keys(CURRENCIES).map((c) => h('option', { value: c, selected: c === sel }, c));

function toast(msg, kind) {
  let box = $('.toasts'); if (!box) { box = h('div.toasts'); document.body.append(box); }
  const t = h('div.toast' + (kind ? '.' + kind : ''), msg); box.append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 7000 : 3500);
}
function fail(e) { console.error(e); toast(friendly(e), 'err'); }
function friendly(e) {
  const m = String(e?.code || e?.message || e);
  if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(m)) return 'Wrong username or password.';
  if (/email-already-in-use/.test(m)) return 'That email already has an account.';
  if (/weak-password/.test(m)) return 'Password must be at least 6 characters.';
  if (/permission-denied|insufficient permissions/i.test(m)) return 'You don\'t have permission to do that.';
  if (/requires-recent-login/.test(m)) return 'Please sign out and in again, then retry.';
  if (/too-many-requests/.test(m)) return 'Too many attempts — try again in a few minutes.';
  return e?.message || m;
}

function modal(title, body, actions, { wide } = {}) {
  return new Promise((resolve) => {
    const close = (v) => { bg.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const foot = h('div.modal-f', actions.map((a) => h('button.btn' + (a.primary ? '.primary' : '') + (a.danger ? '.danger' : ''), {
      onclick: async () => { if (a.run) { try { const v = await a.run(); if (v === false) return; close(v === undefined ? a.value ?? true : v); } catch (e) { fail(e); } } else close(a.value ?? null); },
    }, a.label)));
    const bg = h('div.modal-bg', { onmousedown: (e) => { if (e.target === bg) close(null); } },
      h('div.modal' + (wide ? '.wide' : ''), h('div.modal-h', h('h2', title), h('button.btn.ghost.icon', { onclick: () => close(null), 'aria-label': 'Close' }, '✕')), h('div.modal-b', body), foot));
    document.addEventListener('keydown', onKey);
    document.body.append(bg);
    setTimeout(() => bg.querySelector('input,select,textarea')?.focus(), 30);
  });
}
const confirmBox = (msg, ok = 'OK', danger) => modal('Please confirm', h('p', msg), [{ label: 'Cancel', value: false }, { label: ok, primary: !danger, danger, value: true }]);

function field(label, input, hint) { return h('label.f', label, input, hint ? h('span.hint', hint) : null); }
function inp(value, attrs = {}) { return h('input.i', { value: value ?? '', ...attrs }); }

function wordmark(cls = '') {
  const c = (S.settings.company || 'AB LIVE').trim();
  const m = /^(.*?)\s*(LIVE)$/i.exec(c);
  return h('div.wordmark' + cls, h('div', h('div.wm-top', m ? [h('span', m[1]), h('span.wm-live', m[2])] : h('span', c)), h('div.wm-tag', S.settings.tagline || 'Timesheets')));
}

// ───────────────────────────── state & boot
const S = { store: null, user: null, settings: {}, dirty: false };
const isAdmin = () => S.user?.role === 'admin';
/** an Individual: runs their own private jobs, nobody else sees them */
const isSolo = () => S.user?.role === 'solo';
/** can create and edit jobs (admins for the shared jobs, Individuals for their own) */
const canManage = () => isAdmin() || isSolo();
const ROLE_LABEL = { admin: 'Admin', crew: 'Crew', solo: 'Individual' };

async function boot() {
  try {
    if (CONFIG.firebase && CONFIG.firebase.apiKey) {
      const { createFirebaseStore } = await import('./store-firebase.js');
      S.store = await createFirebaseStore(CONFIG.firebase);
    } else S.store = createLocalStore();
    await S.store.init();
    watchForSheetSync();
  } catch (e) {
    document.body.replaceChildren(h('div.login', h('div.box', h('div.panel', h('h2', 'Could not start'), h('p.err', friendly(e)), h('p.muted', 'Check js/config.js — see README.md.')))));
    return;
  }
  window.addEventListener('hashchange', route);
// ── keep the installed app up to date: when it comes back to the foreground, check whether the site has
// a newer version (by the app file's ETag / Last-Modified) and reload, unless something is being edited
let appStamp = null;
const appVersion = () => fetch('js/app.js', { method: 'HEAD', cache: 'no-store' })
  .then((r) => (r.ok ? r.headers.get('etag') || r.headers.get('last-modified') || null : null)).catch(() => null);
appVersion().then((v) => { appStamp = v; });
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !appStamp) return;
  const v = await appVersion();
  if (v && v !== appStamp && !S.dirty && !document.querySelector('.modal-bg')) {
    try { const reg = await navigator.serviceWorker?.getRegistration(); await reg?.update(); } catch (e) { /* ignore */ }
    location.reload();
  }
});
document.addEventListener('visibilitychange', () => { // back in the app: refresh the clock
  if (document.visibilityState === 'visible' && S.user && !S.dirty && document.querySelector('.panel.clock')) route();
});
  window.addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
  S.store.onAuth(async (u, msg) => {
    S.user = u && !u.pending ? u : null;
    if (u?.pending) { await S.store.signOut(); toast('Your login exists but has no profile yet — ask an admin to add you.', 'err'); }
    if (msg) toast(msg, 'err');
    if (S.user) { try { S.settings = await S.store.getSettings(); } catch (e) { S.settings = {}; } }
    route();
  });
}

let lastHash = location.hash;
async function route() {
  if (S.dirty && location.hash !== lastHash) {
    if (!(await confirmBox('You have unsaved changes. Leave without saving?', 'Leave', true))) { history.replaceState(null, '', lastHash); return; }
    S.dirty = false;
  }
  lastHash = location.hash;
  if (!S.user) return renderLogin();
  if (S.user.mustChangePassword) return renderForceChange();
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const main = shell(parts[0] || (phoneHome() ? 'today' : ''));
  main.append(h('div.empty', 'Loading…'));
  try {
    const p = parts[0];
    if (!p) await (phoneHome() ? pageToday(main) : canManage() ? pageDashboard(main) : pageMyJobs(main));
    else if (p === 'today') await pageToday(main);
    else if (p === 'jobs' && canManage()) await pageDashboard(main);
    else if (p === 'mine') await pageMyJobs(main);
    else if (p === 'archive') await (canManage() ? pageDashboard(main, { archive: true }) : pageMyJobs(main, { archive: true }));
    else if (p === 'job' && parts[1] && canManage()) await pageJob(main, parts[1]);
    else if (p === 'a' && parts[1]) await pageAssignment(main, decodeURIComponent(parts[1]), parts[2]);
    else if (p === 'users' && isAdmin()) await pageUsers(main);
    else if (p === 'clients' && canManage()) await pageClients(main);
    else if (p === 'settings' && isAdmin()) await pageSettings(main);
    else if (p === 'profile') await pageProfile(main);
    else if (p === 'invoices') await pageInvoices(main);
    else main.replaceChildren(h('div.empty.big', 'Page not found.'));
  } catch (e) { main.replaceChildren(h('div.empty.big', friendly(e))); console.error(e); }
  window.scrollTo(0, 0);
}
const go = (hash) => { location.hash = hash; };

function shell(active) {
  const link = (href, label, key) => h('a' + (active === key ? '.on' : ''), { href }, label);
  const nav = h('nav.nav',
    link('#/today', 'Today', 'today'),
    isAdmin() ? [link('#/jobs', 'Jobs', phoneHome() ? 'jobs' : ''), link('#/archive', 'Archive', 'archive'), link('#/mine', 'My timesheets', 'mine'), link('#/invoices', 'Invoices', 'invoices'), h('div.sec', 'Admin'), link('#/users', 'Users', 'users'), link('#/clients', 'Clients', 'clients'), link('#/settings', 'Settings', 'settings')]
      : isSolo() ? [link('#/jobs', 'My jobs', phoneHome() ? 'jobs' : ''), link('#/archive', 'Archive', 'archive'), link('#/invoices', 'Invoices', 'invoices'), link('#/clients', 'Clients', 'clients')]
      : [link('#/mine', 'My jobs', phoneHome() ? 'mine' : ''), link('#/archive', 'Archive', 'archive'), link('#/invoices', 'Invoices', 'invoices')],
    h('div.sec', 'Account'), link('#/profile', 'My profile & invoicing', 'profile'));
  const sh = h('div.shell',
    h('aside.side', h('a', { href: '#/' }, wordmark('.sm')), nav,
      h('div.me', h('div.n', S.user.name || S.user.email), h('div.muted', S.user.email),
        h('div.row', { style: { marginTop: '8px' } }, h('span.chip' + (isAdmin() ? '.info' : isSolo() ? '.good' : ''), ROLE_LABEL[S.user.role] || 'Crew'), S.store.mode === 'demo' ? h('span.chip.warn', 'Demo') : null, h('span.spacer'),
          h('button.btn.sm.ghost', { onclick: async () => { if (S.dirty && !(await confirmBox('Discard unsaved changes and sign out?', 'Sign out', true))) return; S.dirty = false; await S.store.signOut(); location.hash = ''; } }, 'Sign out')))),
    h('div', h('div.topbar', h('button.btn.icon', { onclick: () => sh.classList.toggle('open'), 'aria-label': 'Menu' }, '☰'), wordmark('.sm')), h('main.main')));
  const jobsHref = canManage() ? '#/jobs' : '#/mine';
  const tab = (href, label, icon, on) => h('a' + (on ? '.on' : ''), { href }, h('span.ti', { html: icon }), h('span', label));
  const I = {
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    jobs: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    inv: '<svg viewBox="0 0 24 24"><path d="M6 3h9l3 3v15H6z"/><path d="M9 10h6M9 14h6M9 18h4"/></svg>',
    more: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  };
  const job = ['jobs', 'mine', 'job', 'a', 'archive'].includes(active) || (active === '' && !phoneHome());
  sh.append(h('nav.tabbar',
    tab('#/today', 'Today', I.clock, active === 'today'),
    tab(jobsHref, 'Jobs', I.jobs, job),
    tab('#/invoices', 'Invoices', I.inv, active === 'invoices'),
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); sh.classList.toggle('open'); } }, h('span.ti', { html: I.more }), h('span', 'More'))));
  sh.querySelector('.side').addEventListener('click', (e) => { if (e.target.closest('a')) sh.classList.remove('open'); });
  const keep = $('.toasts');
  document.body.replaceChildren(sh);
  if (keep) document.body.append(keep);
  return sh.querySelector('main');
}

function head(main, { eyebrow, title, sub, actions, crumbs }) {
  main.replaceChildren(...[
    crumbs ? h('div.crumbs', crumbs.flatMap((c, i) => [i ? ' / ' : '', c[1] ? h('a', { href: c[1] }, c[0]) : c[0]])) : null,
    h('div.page-head', h('div', eyebrow ? h('div.eyebrow', eyebrow) : null, h('h1', title), sub ? h('div.sub', sub) : null), h('div.spacer'), h('div.row', actions || []))].filter(Boolean));
}

// ───────────────────────────── login / first run
async function renderLogin() {
  const err = h('div.err');
  let setup = false;
  try { setup = await S.store.needsSetup(); } catch (e) { /* offline or rules not deployed */ }
  const ident = inp('', { type: setup ? 'email' : 'text', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: setup ? 'you@example.com' : 'Username or email' });
  const pw = inp('', { type: 'password', autocomplete: setup ? 'new-password' : 'current-password' });
  const name = inp('', { placeholder: 'Your name' });
  const uname = inp('', { autocapitalize: 'none', spellcheck: 'false', placeholder: 'e.g. alex' });
  name.addEventListener('input', () => { if (!uname.dataset.touched) uname.value = suggestUsername(name.value); });
  uname.addEventListener('input', () => { uname.dataset.touched = '1'; });
  const btn = h('button.btn.primary', { type: 'submit' }, setup ? 'Create admin account' : 'Sign in');
  const form = h('form.panel', {
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ''; btn.disabled = true;
      try {
        if (setup) {
          if (!name.value.trim()) throw new Error('Enter your name');
          const u = cleanUsername(uname.value); if (uname.value.trim() && !u) throw new Error('Usernames can use letters, numbers, dots, dashes and underscores (3–30 characters)');
          await S.store.setupAdmin({ email: ident.value.trim(), password: pw.value, name: name.value.trim(), username: u || undefined });
        } else await S.store.signIn(ident.value, pw.value);
      } catch (ex) { err.textContent = friendly(ex); btn.disabled = false; }
    },
  },
  h('h2', setup ? 'First-time setup' : 'Sign in'),
  setup ? h('div.banner.info', 'No admin exists yet. The account you create now becomes the admin.') : null,
  S.store.mode === 'demo' ? h('div.banner', 'Demo mode — data is saved in this browser only. Sign in as admin or sam, password demo1234.') : null,
  setup ? field('Name', name) : null, setup ? field('Username', uname, 'Optional — lets you sign in without typing your email') : null,
  field(setup ? 'Email' : 'Username or email', ident), field('Password', pw), err, btn,
  !setup ? h('button.btn.ghost.sm', { type: 'button', onclick: async () => { try { if (!ident.value.trim()) throw new Error('Type your username or email above first'); await S.store.resetPassword(ident.value); toast('Password reset email sent — check your inbox.', 'ok'); } catch (ex) { err.textContent = friendly(ex); } } }, 'Forgot password?') : null);
  document.body.replaceChildren(h('div.login', h('div.box', h('div', { style: { display: 'flex', justifyContent: 'center' } }, wordmark('.lg')), form,
    h('div.small', { style: { textAlign: 'center' } }, h('a.muted', { href: 'privacy.html' }, 'Privacy policy')))));
  ident.focus();
}

/** First sign-in with a temporary password: nothing else is reachable until a new password is set. */
function renderForceChange() {
  const err = h('div.err');
  const p1 = inp('', { type: 'password', autocomplete: 'new-password' }), p2 = inp('', { type: 'password', autocomplete: 'new-password' });
  const btn = h('button.btn.primary', { type: 'submit' }, 'Save my password');
  const form = h('form.panel', {
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (p1.value.length < 8) { err.textContent = 'Use at least 8 characters.'; return; }
      if (p1.value !== p2.value) { err.textContent = 'The two passwords don\'t match.'; return; }
      btn.disabled = true;
      try { await S.store.changePassword(p1.value); S.user.mustChangePassword = false; toast('Password saved — welcome!', 'ok'); route(); }
      catch (ex) { err.textContent = friendly(ex); btn.disabled = false; }
    },
  },
  h('h2', 'Choose your password'),
  h('p', { style: { margin: 0 } }, `Welcome${S.user.name ? ', ' + S.user.name.split(' ')[0] : ''}. You signed in with a temporary password, so please choose your own before carrying on.`),
  field('New password', p1, 'At least 8 characters'), field('Repeat new password', p2), err, btn,
  h('button.btn.ghost.sm', { type: 'button', onclick: async () => { await S.store.signOut(); location.hash = ''; } }, 'Sign out'));
  document.body.replaceChildren(h('div.login', h('div.box', h('div', { style: { display: 'flex', justifyContent: 'center' } }, wordmark('.lg')), form)));
  p1.focus();
}

const cleanUsername = (s) => { const u = String(s || '').trim().toLowerCase(); return /^[a-z0-9][a-z0-9._-]{2,29}$/.test(u) ? u : ''; };
const suggestUsername = (name) => String(name || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 30);
function tempPassword() {
  const words = ['Camera', 'Vision', 'Tally', 'Replay', 'Gallery', 'Studio', 'Signal', 'Switch', 'Fader', 'Preview', 'Program', 'Audio', 'Lens', 'Cable', 'Stage'];
  const r = crypto.getRandomValues(new Uint32Array(3));
  return `${words[r[0] % words.length]}-${1000 + (r[1] % 9000)}-${words[r[2] % words.length]}`;
}
function loginEmail({ user, username, password, by, reset }) {
  const site = location.origin + location.pathname.replace(/index\.html$/, '');
  const first = (user.name || '').split(' ')[0] || 'there';
  const subject = `Your ${S.settings.company || 'AB LIVE'} Timesheets login`;
  const intro = reset ? `Your ${S.settings.company || 'AB LIVE'} Timesheets login has been reset.` : `You've been set up on ${S.settings.company || 'AB LIVE'} Timesheets, where you'll find your jobs, hours, overtime and invoices.`;
  const after = reset ? 'When you sign in you\'ll be asked to choose a new password of your own.' : 'When you sign in for the first time you\'ll be asked to choose your own password.';
  const body = `Hi ${first},\n\n${intro}\n\nWebsite: ${site}\nUsername: ${username || user.email}\nTemporary password: ${password}\n\n${after}\n\nThanks,\n${by || ''}`;
  return { subject: reset ? `Your ${S.settings.company || 'AB LIVE'} Timesheets login has been reset` : subject, body, to: user.email };
}
async function showLoginDetails({ user, username, password, reset }) {
  const m = loginEmail({ user, username, password, reset, by: S.user.name });
  const gmail = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(m.to)}&su=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;
  const mailto = `mailto:${encodeURIComponent(m.to)}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;
  await modal('Send their login details', [
    h('p', { style: { margin: 0 } }, reset ? `${user.name}'s login has been reset and they've been signed out. Send them this email with their new temporary password.` : `${user.name}'s account is ready. Send them this email so they can sign in. They'll be asked to choose their own password the first time.`),
    h('div.panel', { style: { padding: '12px 14px' } },
      h('div.small.muted', `To: ${m.to}`), h('div.small.muted', `Subject: ${m.subject}`),
      h('pre', { style: { whiteSpace: 'pre-wrap', margin: '10px 0 0', font: '13.5px/1.5 var(--body)', color: 'var(--text)' } }, m.body)),
    h('div.row',
      h('a.btn.primary', { href: gmail, target: '_blank', rel: 'noopener' }, 'Open in Gmail'),
      h('a.btn', { href: mailto }, 'Open in mail app'),
      h('button.btn.ghost', { onclick: async () => { try { await navigator.clipboard.writeText(`${m.subject}\n\n${m.body}`); toast('Copied', 'ok'); } catch (e) { toast('Couldn\'t copy — select the text instead', 'err'); } } }, 'Copy text')),
    h('p.hint', { style: { margin: 0 } }, 'The temporary password isn\'t stored anywhere, so send it now. If it gets lost, use "Reset login" on the Users page.'),
  ], [{ label: 'Done', primary: true }], { wide: true });
}

// ───────────────────────────── shared calc helpers
function fx(a, job) {
  const home = a.homeCurrency || 'GBP', cur = job?.currency || 'EUR';
  if (home === cur) return 1;
  if (a.fxLive !== false) { const c = cachedRate(cur, home); if (c) return c.rate; }
  return Number(a.fxRate) || 0;
}
function fxInfo(a, job) {
  const home = a.homeCurrency || 'GBP', cur = job?.currency || 'EUR';
  if (home === cur) return { rate: 1, kind: 'same' };
  const c = a.fxLive !== false ? cachedRate(cur, home) : null;
  if (c) return { rate: c.rate, kind: 'live', date: c.date, source: c.source };
  return { rate: Number(a.fxRate) || 0, kind: a.fxLive === false ? 'fixed' : 'offline' };
}
/** "≈ £12,345.00 at today's rates" for a list of [currency, amount] */
async function approxHome(list, home) {
  let total = 0;
  for (const [cur, v] of list) { if (!v) continue; const r = await tryLiveRate(cur, home); if (!r) return null; total += v * r.rate; }
  return `≈ ${money(total, home)} at today's rates`;
}
function statusChip(st) {
  const map = { planning: ['Planning', 'dim'], live: ['Live', 'live'], wrapped: ['Wrapped', 'warn'], invoiced: ['Invoiced', 'info'], paid: ['Paid', 'good'] };
  const [l, c] = map[st] || map.planning; return h('span.chip.' + c, l);
}
function sumByCur(list) {
  const m = {}; for (const [cur, v] of list) m[cur] = (m[cur] || 0) + v;
  const e = Object.entries(m).filter(([, v]) => Math.abs(v) > 0.004);
  return e.length ? e.map(([c, v]) => money(v, c)).join(' · ') : money(0, list[0]?.[0] || 'EUR');
}

// ───────────────────────────── admin: jobs dashboard
/** jobs marked Paid live on the Archive page instead of the main lists */
const isArchived = (j) => j?.status === 'paid';
const archiveLink = (n) => n ? h('a.archive-link', { href: '#/archive' }, h('span', `Archive · ${n} paid job${n === 1 ? '' : 's'}`), h('span.mono', '→')) : null;

async function pageDashboard(main, { archive = false } = {}) {
  const [allJobs, allAs] = await Promise.all([S.store.listJobs(), S.store.listAssignments({})]);
  const jobs = allJobs.filter((j) => isArchived(j) === archive);
  const archivedCount = archive ? 0 : allJobs.length - jobs.length;
  const keep = new Set(jobs.map((j) => j.id));
  const as = allAs.filter((a) => keep.has(a.jobId));
  const byJob = {}; as.forEach((a) => (byJob[a.jobId] = byJob[a.jobId] || []).push(a));
  const allT = as.map((a) => [a, totals(a), jobs.find((j) => j.id === a.jobId)]);
  const solo = isSolo();
  if (archive) head(main, { eyebrow: solo ? S.user.name : 'Admin', title: 'Archive', sub: 'Jobs marked Paid. To bring one back, open it and change its status.' });
  else head(main, solo ? { eyebrow: S.user.name, title: 'My jobs', sub: 'Your own jobs, timesheets and invoices. Private to you — nobody else can see them.', actions: [h('button.btn.primary', { onclick: () => editJob() }, '+ New job')] }
    : { eyebrow: 'Admin', title: 'Jobs', sub: 'Every job, its crew and where the money is.', actions: [h('button.btn.primary', { onclick: () => editJob() }, '+ New job')] });
  main.append(h('div.tiles',
    tile('Jobs', jobs.length, `${jobs.filter((j) => j.status === 'live').length} live`),
    solo ? null : tile('Crew bookings', as.length),
    tile('Total value', sumByCur(allT.map(([, t, j]) => [j?.currency || 'EUR', t.grand]))),
    tile('Still to invoice', sumByCur(allT.map(([, t, j]) => [j?.currency || 'EUR', t.toInvoice])), null, 'warn'),
    tile('Unpaid', sumByCur(allT.map(([, t, j]) => [j?.currency || 'EUR', t.remaining])), null, 'hi')));
  fillApprox(main, S.settings.homeCurrency || 'GBP', [allT.map(([, t, j]) => [j?.currency || 'EUR', t.grand]), allT.map(([, t, j]) => [j?.currency || 'EUR', t.toInvoice]), allT.map(([, t, j]) => [j?.currency || 'EUR', t.remaining])], solo ? 1 : 2);
  if (!jobs.length) {
    main.append(h('div.panel', h('div.empty.big', archive ? 'Nothing archived yet. Jobs move here when their status is set to Paid.' : archivedCount ? 'No open jobs. Paid jobs are in the Archive.' : solo ? 'No jobs yet. Create one, then fill in your days.' : 'No jobs yet. Create one, add crew, then fill in their days.')));
    if (archiveLink(archivedCount)) main.append(archiveLink(archivedCount));
    return;
  }
  const order = { live: 0, planning: 1, wrapped: 2, invoiced: 3, paid: 4 };
  jobs.sort((x, y) => (order[x.status] ?? 9) - (order[y.status] ?? 9) || String(y.start || '').localeCompare(String(x.start || '')));
  main.append(h('div.cards', jobs.map((j) => {
    const list = byJob[j.id] || []; const ts = list.map(totals);
    const s = (k) => ts.reduce((acc, t) => acc + t[k], 0);
    return h('a.card', { href: solo && list[0] ? `#/a/${encodeURIComponent(list[0].id)}` : `#/job/${j.id}` },
      h('div.row', statusChip(j.status), h('span.spacer'), h('span.mono.muted', j.currency || 'EUR')),
      h('div.t', { style: { marginTop: '10px' } }, j.name || 'Untitled job'),
      h('div.m', [j.billTo?.name, j.location, j.start && `${fmtDate(j.start, 'short')} → ${fmtDate(j.end, 'short')}`].filter(Boolean).join(' · ')),
      h('div.stats', solo ? stat('Hours', fmtHours(s('minutes'))) : stat('Crew', list.length), stat('Value', money(s('grand'), j.currency)), stat('Unpaid', money(s('remaining'), j.currency))));
  })));
  if (archiveLink(archivedCount)) main.append(archiveLink(archivedCount));
}
/** after render: write converted totals under tiles starting at index `from` (doesn't block the page) */
function fillApprox(main, home, lists, from) {
  const tiles = [...main.querySelectorAll('.tiles .tile')];
  lists.forEach(async (list, i) => {
    if (list.every(([c]) => c === home)) return;
    const txt = await approxHome(list, home); const el = tiles[from + i];
    if (txt && el) { (el.querySelector('.s') || el.appendChild(h('div.s'))).textContent = txt; }
  });
}
const tile = (k, v, s, cls) => h('div.tile' + (cls ? '.' + cls : ''), h('div.k', k), h('div.v', v), s ? h('div.s', s) : null);
const stat = (k, v) => h('div', h('div.k', k), h('div.v', v));

// ───────────────────────────── ablive.tech: new jobs add their client to the website (owner only)
const normName = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const websiteOwner = () => isAdmin() && !!CONFIG.website?.ownerName && normName(S.user?.name) === normName(CONFIG.website.ownerName) && (S.store.mode === 'demo' || !!CONFIG.adminApi);
let siteWork = null;
async function loadSiteWork() {
  if (siteWork) return siteWork;
  try { const r = await fetch(`${CONFIG.website.workUrl}?t=${Date.now()}`, { cache: 'no-store' }); siteWork = r.ok ? (await r.json()).clients || [] : []; } catch (e) { siteWork = []; }
  return siteWork;
}
function siteMatch(name) {
  const k = normName(name); if (!k || !siteWork) return null;
  return siteWork.find((c) => [c.name, ...(c.grid || []), ...(c.aliases || [])].some((x) => normName(x) === k)) || null;
}
/** The "Website" section of the New job form. Follows Bill to / role / start date until you type in it. */
function websiteBox(f) {
  const on = h('input', { type: 'checkbox', checked: true });
  const listId = 'site-clients';
  const client = inp(f.billName.value, { list: listId, placeholder: 'e.g. Esports World Cup', autocomplete: 'off' });
  const role = inp(f.role.value, { placeholder: 'Your role on this job' });
  const yearOf = () => Number((f.start.value || '').slice(0, 4)) || new Date().getFullYear();
  const year = inp(yearOf(), { type: 'number', min: '2000', max: '2100', step: '1' });
  const list = h('datalist', { id: listId });
  const hint = h('div.muted.small', { style: { marginTop: '4px' } });
  const touched = { client: false, role: false, year: false };
  const show = () => {
    const name = client.value.trim(), y = Number(year.value), m = siteMatch(name);
    body.style.display = on.checked ? '' : 'none';
    if (!name) { hint.textContent = 'Type the client as it should appear on ablive.tech.'; return; }
    if (!siteWork) { hint.textContent = 'Checking ablive.tech…'; return; }
    hint.textContent = m
      ? (m.years || []).map(Number).includes(y) && (!role.value.trim() || String(m.role || '').toLowerCase().includes(role.value.trim().toLowerCase()))
        ? `Already on ablive.tech as ${m.name} for ${y}. Nothing will change.`
        : `Already on ablive.tech as ${m.name}${(m.years || []).length ? ` (${m.years.join(', ')})` : ''}. ${y} and the role get added to that entry, no duplicate.`
      : `New on ablive.tech: ${name} gets added to your clients for ${y}.`;
  };
  for (const [k, el] of Object.entries({ client, role, year })) el.addEventListener('input', () => { touched[k] = true; show(); });
  f.billName.addEventListener('input', () => { if (!touched.client) { client.value = f.billName.value; show(); } });
  f.role.addEventListener('input', () => { if (!touched.role) { role.value = f.role.value; show(); } });
  f.start.addEventListener('input', () => { if (!touched.year) { year.value = yearOf(); show(); } });
  on.addEventListener('change', show);
  const body = h('div', { style: { marginTop: '8px' } }, h('div.grid3', field('Client on ablive.tech', client), field('Your role', role), field('Year', year)), hint, list);
  const el = h('div', { style: { marginTop: '6px' } }, h('h3', 'Website'), h('label.check', on, 'Add to ablive.tech'), body);
  loadSiteWork().then((w) => { list.replaceChildren(...[...new Set(w.flatMap((c) => [c.name, ...(c.aliases || [])]))].map((n) => h('option', { value: n }))); show(); });
  show();
  return { el, value: () => on.checked ? { client: client.value.trim().replace(/\s+/g, ' '), role: role.value.trim(), year: Number(year.value) || yearOf() } : null };
}
async function addToWebsite(job) {
  if (S.store.mode === 'demo' || !S.store.websiteJob) { toast(`Demo mode: ${job.client} (${job.year}) would be added to ablive.tech`, 'ok'); return; }
  try {
    const r = await S.store.websiteJob(job, CONFIG.adminApi);
    siteWork = null;
    toast(r.action === 'added' ? `${r.name} added to ablive.tech` : r.action === 'merged' ? `ablive.tech: ${r.name} now shows ${r.years.join(', ')}` : `${r.name} was already on ablive.tech`, 'ok');
  } catch (e) { toast(`Job saved, but ablive.tech wasn't updated: ${e.message}`, 'err'); }
}

async function editJob(job) {
  const j = clone(job) || { name: '', status: 'planning', currency: 'EUR', role: 'Broadcast Engineer', start: '', end: '', billTo: { name: '', lines: '' } };
  let clients = []; try { clients = await S.store.listClients(); } catch (e) { /* ignore */ }
  const f = {
    name: inp(j.name, { placeholder: 'e.g. Dreamhack Stockholm Winter 26' }), role: inp(j.role, { placeholder: 'Default crew role' }),
    status: h('select.i', ['planning', 'live', 'wrapped', 'invoiced', 'paid'].map((s) => h('option', { value: s, selected: s === j.status }, s[0].toUpperCase() + s.slice(1)))),
    currency: h('select.i', curOpts(j.currency)), home: h('select.i', curOpts(j.homeCurrency || 'GBP')), start: inp(j.start, { type: 'date' }), end: inp(j.end, { type: 'date' }),
    location: inp(j.location), projectCode: inp(j.projectCode), po: inp(j.po),
    dayRate: rateField(j.currency || S.settings.defaultCurrency || 'EUR', num(S.settings.defaultDayRate) || 450),
    billName: inp(j.billTo?.name), billLines: h('textarea.i', { placeholder: 'Company reg. nr.\nStreet\nPostcode City\nCountry' }, j.billTo?.lines || ''),
  };
  const pick = h('select.i', { onchange: () => { const c = clients.find((x) => x.id === pick.value); if (c) { f.billName.value = c.name; f.billLines.value = c.lines || ''; f.billName.dispatchEvent(new Event('input')); } } },
    h('option', { value: '' }, clients.length ? 'Fill from saved client…' : 'No saved clients yet'), clients.map((c) => h('option', { value: c.id }, c.name)));
  const saveClient = h('label.check', h('input', { type: 'checkbox' }), 'Save to client list');
  const web = !job && websiteOwner() ? websiteBox(f) : null;
  const id = await modal(job ? 'Edit job' : 'New job', [
    field('Job name', f.name), h('div.grid2', field(isSolo() ? 'Your role' : 'Default role', f.role), field('Status', f.status)),
    isSolo() && !job ? f.dayRate.el : null,
    h('div.grid2', field('Start', f.start), field('End', f.end)),
    h('div.grid2', field('Paid in', f.currency, 'The currency the client pays this job in'), field('Your currency', f.home, 'Totals are also shown converted into this, at live rates')),
    h('div.grid3', field('Location', f.location), field('Project code', f.projectCode, 'Shows on invoices'), field('PO number', f.po)),
    h('h3', { style: { marginTop: '6px' } }, 'Bill to'), pick, field('Client name', f.billName), field('Address & details', f.billLines),
    saveClient,
    web ? web.el : null,
  ], [{ label: 'Cancel' }, {
    label: job ? 'Save' : 'Create job', primary: true, run: async () => {
      if (!f.name.value.trim()) throw new Error('Give the job a name');
      if (f.start.value && f.end.value && f.end.value < f.start.value) throw new Error('End date is before start date');
      const homeBefore = job ? (job.homeCurrency || 'GBP') : null;
      Object.assign(j, { name: f.name.value.trim(), role: f.role.value.trim(), status: f.status.value, currency: f.currency.value, homeCurrency: f.home.value, start: f.start.value, end: f.end.value,
        location: f.location.value.trim(), projectCode: f.projectCode.value.trim(), po: f.po.value.trim(), billTo: { name: f.billName.value.trim(), lines: f.billLines.value.trim() } });
      if (saveClient.querySelector('input').checked && j.billTo.name) await S.store.saveClient({ name: j.billTo.name, lines: j.billTo.lines });
      const webJob = web ? web.value() : null;
      if (webJob && !webJob.client) throw new Error('Give the website client a name, or untick "Add to ablive.tech"');
      const jid = await S.store.saveJob(j);
      if (webJob) addToWebsite(webJob);
      // currencies changed on an existing job: carry them through to its timesheets (live rate refetched)
      if (job && (homeBefore !== j.homeCurrency || job.currency !== j.currency)) {
        const as = await S.store.listAssignments({ jobId: job.id }).catch(() => []);
        const rate = (await tryLiveRate(j.currency, j.homeCurrency))?.rate;
        await Promise.all(as.filter((a) => isAdmin() || isSolo() || a.userId === S.user.id)
          .map((a) => S.store.saveAssignment({ ...a, homeCurrency: j.homeCurrency, ...(a.fxLive !== false && rate ? { fxRate: rate } : {}) })));
      }
      if (isSolo() && !job) return { aid: await newAssignment({ ...j, id: jid }, S.user, { role: j.role, rate: f.dayRate.value(), basis: f.dayRate.basis(), crewCanEdit: true }) };
      return jid;
    },
  }], { wide: true });
  if (id?.aid) { toast('Job created', 'ok'); go(`#/a/${encodeURIComponent(id.aid)}`); return; }
  if (id) { toast('Job saved', 'ok'); if (job) route(); else go(`#/job/${id}`); }
}

// ───────────────────────────── admin: job page
async function pageJob(main, jobId) {
  const [job, as, users] = await Promise.all([S.store.getJob(jobId), S.store.listAssignments({ jobId }), isAdmin() ? S.store.listUsers() : [S.user]]);
  if (!job) { main.replaceChildren(h('div.empty.big', 'Job not found.')); return; }
  if (isSolo()) { // Individuals work straight from their timesheet; make one if it's missing
    const mine = as.find((a) => a.userId === S.user.id)
      || { id: await newAssignment(job, S.user, { role: job.role, rate: num(S.settings.defaultDayRate) || 450, crewCanEdit: true }) };
    location.replace(`#/a/${encodeURIComponent(mine.id)}`); return;
  }
  const allRows = as.map((a) => ({ a, t: totals(a), u: users.find((u) => u.id === a.userId) })).sort((x, y) => (x.u?.name || '').localeCompare(y.u?.name || ''));
  let view = 'all'; try { view = localStorage.getItem('ab.jobView') === 'mine' ? 'mine' : 'all'; } catch (e) { /* ignore */ }
  const rows = view === 'mine' ? allRows.filter((r) => r.a.userId === S.user.id) : allRows;
  const s = (k) => rows.reduce((acc, r) => acc + r.t[k], 0);
  const cur = job.currency;
  const setView = (v) => { try { localStorage.setItem('ab.jobView', v); } catch (e) { /* ignore */ } route(); };
  const toggle = h('div.seg', { role: 'group', 'aria-label': 'Show' },
    h('button' + (view === 'mine' ? '.on' : ''), { type: 'button', 'aria-pressed': String(view === 'mine'), onclick: () => view !== 'mine' && setView('mine') }, 'Just me'),
    h('button' + (view === 'all' ? '.on' : ''), { type: 'button', 'aria-pressed': String(view === 'all'), onclick: () => view !== 'all' && setView('all') }, `All crew (${allRows.length})`));
  head(main, {
    crumbs: [['Jobs', '#/jobs'], [job.name]], eyebrow: [job.billTo?.name, job.location].filter(Boolean).join(' · ') || 'Job',
    title: job.name, sub: h('span.row', statusChip(job.status), h('span.mono', `${job.start ? fmtDate(job.start, 'short') : '—'} → ${job.end ? fmtDate(job.end, 'short') : '—'}`), job.projectCode ? h('span.mono.muted', job.projectCode) : null, h('span.mono.muted', { title: 'Paid in → your currency' }, `${job.currency || 'EUR'} → ${job.homeCurrency || 'GBP'}`)),
    actions: [h('button.btn', { onclick: () => editJob(job) }, 'Edit job'), h('button.btn', { disabled: !as.length, title: as.length ? '' : 'Add crew first', onclick: async () => { if (await importTimes({ job, targets: rows.map(({ a, u }) => ({ a, user: u || { id: a.userId, name: a.userName } })) })) route(); } }, 'Import times'), h('button.btn.primary', { onclick: () => addCrew(job, as, users) }, '+ Add crew'),
      h('button.btn.ghost.danger', { onclick: async () => { if (await confirmBox(`Delete "${job.name}" and all ${as.length} timesheets on it? This can't be undone.`, 'Delete', true)) { await S.store.deleteJob(job.id); toast('Job deleted'); go('#/jobs'); } } }, 'Delete')],
  });
  main.append(h('div.row.viewbar', h('span.k', 'Showing'), toggle));
  main.append(h('div.tiles', tile('Crew', rows.length), tile('Hours logged', fmtHours(s('minutes'))), tile('Base pay', money(s('base'), cur)), tile('Overtime', money(s('ot'), cur)),
    tile('Total', money(s('grand'), cur), null, 'hi'), tile('Invoiced', money(s('invoiced'), cur)), tile('Paid', money(s('paid'), cur), null, 'good'), tile('Unpaid', money(s('remaining'), cur), null, 'warn')));
  main.append(h('div.panel', h('div.panel-h', h('h3', view === 'mine' ? 'My timesheet' : 'Crew timesheets')),
    rows.length ? h('div.tbl-wrap', h('table.t', h('thead', h('tr', ['Crew', 'Role', 'Rate', 'Days', 'Hours', 'Base pay', 'OT', 'Total', 'Invoiced', 'Paid', 'Unpaid', ''].map((x, i) => h('th' + (i > 1 ? '.num' : ''), x)))),
      h('tbody', rows.map(({ a, t, u }) => h('tr',
        h('td', h('a.rowlink', { href: `#/a/${encodeURIComponent(a.id)}` }, u?.name || a.userName || 'Unknown'), a.crewCanEdit ? h('span.chip.dim', { style: { marginLeft: '8px' } }, 'Self-logs') : null),
        h('td', a.role || ''), h('td.num', rateLabel(a, cur)), h('td.num', t.daysWorked), h('td.num', fmtHours(t.minutes)), h('td.num', money(t.base, cur)), h('td.num', money(t.ot, cur)),
        h('td.num.strong', money(t.grand, cur)), h('td.num', money(t.invoiced, cur)), h('td.num.good-t', money(t.paid, cur)), h('td.num' + (t.remaining > 0 ? '.warn-t' : ''), money(t.remaining, cur)),
        h('td.num', h('button.btn.sm.ghost.danger', { title: `Remove ${u?.name || a.userName || 'them'} from this job`, onclick: async () => { if (await removeFromJob(job, a, u)) route(); } }, 'Remove')))))))
      : h('div.empty', view === 'mine' && allRows.length ? "You're not on this job's crew. Switch to \"All crew\" to see everyone, or use \"+ Add crew\" to add yourself." : 'Nobody on this job yet — use "+ Add crew".')));
}

/** Admin: take someone off a job (deletes their timesheet for it, with its invoices and payments). */
async function removeFromJob(job, a, u) {
  const name = u?.name || a.userName || 'this person';
  const t = totals(a);
  const facts = [
    t.daysWorked ? `${t.daysWorked} day${t.daysWorked === 1 ? '' : 's'} with times (${fmtHours(t.minutes)} h)` : null,
    (a.invoices || []).length ? `${a.invoices.length} invoice${a.invoices.length === 1 ? '' : 's'} (${money(t.invoiced, job.currency)})` : null,
    (a.payments || []).length ? `${a.payments.length} payment${a.payments.length === 1 ? '' : 's'} (${money(t.paid, job.currency)})` : null,
    (a.expenses || []).length ? `${a.expenses.length} expense${a.expenses.length === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  const msg = facts.length
    ? `Remove ${name} from "${job.name}"? Their timesheet for this job is deleted with it: ${facts.join(', ')}. This can't be undone. To keep a record, export it to Google Sheets or make an hours report first.`
    : `Remove ${name} from "${job.name}"? Their timesheet for this job has nothing logged yet.`;
  if (!(await confirmBox(msg, 'Remove', true))) return false;
  try { await S.store.deleteAssignment(a.id); } catch (e) { fail(e); return false; }
  toast(`${name} removed from ${job.name}`, 'ok');
  return true;
}

/** create a timesheet for `u` on `job` (blank days across the job dates unless given); returns its id */
async function newAssignment(job, u, { role = '', rate = 450, basis = 'day', crewCanEdit = false, days } = {}) {
  if (!days) { const ds = dateRange(job.start, job.end); days = ds.map((d, i) => ({ date: d, type: i === 0 || i === ds.length - 1 ? 'Travel' : 'Live', start: '', finish: '' })); }
  const home = job.homeCurrency || 'GBP';
  const a = { id: `${job.id}_${u.id}`, jobId: job.id, userId: u.id, userName: u.name, role, dayRate: rate, rates: defaultRates(rate),
    rules: { ...defaultRules(), ...(S.settings.defaultRules || {}) }, fxLive: true, fxRate: (await tryLiveRate(job.currency || 'EUR', home))?.rate || num(S.settings.defaultFx) || 0.84, homeCurrency: home,
    crewCanEdit, days, expenses: [], invoices: [], payments: [], otInvoiced: {}, discount: 0 };
  if (basis === 'hour') Object.assign(a, { payBasis: 'hour', hourlyRate: rate, hourRates: defaultHourRates(rate), dayRate: Math.round(rate * 10 * 100) / 100, rates: defaultRates(Math.round(rate * 10 * 100) / 100) });
  await S.store.saveAssignment(a); return a.id;
}

/** rate input with a per day / per hour switch; returns { el, value(), basis() } */
function rateField(cur, dayDefault) {
  const rate = inp(dayDefault, { type: 'number', step: '0.01', min: '0' });
  const per = h('select.i.per', h('option', { value: 'day' }, 'per day'), h('option', { value: 'hour' }, 'per hour'));
  const hint = h('span.hint', 'Travel & dark days default to half');
  per.onchange = () => {
    const v = num(rate.value);
    if (per.value === 'hour' && v > 100) rate.value = Math.round(v / 10 * 100) / 100; // 450/day → 45/hr as a starting point
    if (per.value === 'day' && v && v <= 100) rate.value = Math.round(v * 10 * 100) / 100;
    hint.textContent = per.value === 'hour' ? 'Each day pays its hours × this rate. Travel & dark default to half' : 'Travel & dark days default to half';
  };
  const el = h('div.f', h('span', `Rate (${cur})`), h('div.rate-per', rate, per), hint);
  return { el, value: () => num(rate.value), basis: () => per.value };
}

async function addCrew(job, existing, users) {
  const taken = new Set(existing.map((a) => a.userId));
  const free = users.filter((u) => u.active !== false && !taken.has(u.id));
  if (!free.length) { toast('Everyone is already on this job. Create more users on the Users page.', 'err'); return; }
  const dr = num(S.settings.defaultDayRate) || 450;
  const user = h('select.i', free.map((u) => h('option', { value: u.id }, `${u.name} (${u.email})`)));
  const role = inp(job.role || '');
  const rate = rateField(job.currency, dr);
  const from = h('select.i', h('option', { value: '' }, job.start && job.end ? `Job dates (${dateRange(job.start, job.end).length} days)` : 'Blank — add days later'),
    existing.map((a) => h('option', { value: a.id }, `Copy days & times from ${users.find((u) => u.id === a.userId)?.name || a.userName}`)));
  const selfLog = h('input', { type: 'checkbox' });
  const ok = await modal(`Add crew to ${job.name}`, [
    field('Person', user), h('div.grid2', field('Role', role), rate.el),
    field('Days', from), h('label.check', selfLog, 'Let them log their own start/finish times'),
  ], [{ label: 'Cancel' }, {
    label: 'Add to job', primary: true, run: async () => {
      const u = free.find((x) => x.id === user.value); const r = rate.value();
      let days;
      if (from.value) days = clone(existing.find((a) => a.id === from.value).days).map(({ date, type, start, finish, otOverride, notes }) => ({ date, type, start, finish, otOverride, notes }));
      else { const ds = dateRange(job.start, job.end); days = ds.map((d, i) => ({ date: d, type: i === 0 || i === ds.length - 1 ? 'Travel' : 'Live', start: '', finish: '' })); }
      return newAssignment(job, u, { role: role.value.trim(), rate: r, basis: rate.basis(), crewCanEdit: selfLog.checked, days });
    },
  }]);
  if (ok) { toast('Crew added', 'ok'); route(); }
}

// ───────────────────────────── crew: my jobs
async function pageMyJobs(main, { archive = false } = {}) {
  const mineAll = (await S.store.listAssignments({})).filter((a) => a.userId === S.user.id);
  const jobs = {}; for (const a of mineAll) { try { jobs[a.jobId] = jobs[a.jobId] || await S.store.getJob(a.jobId); } catch (e) { /* hidden */ } }
  const as = mineAll.filter((a) => isArchived(jobs[a.jobId]) === archive);
  const archivedCount = archive ? 0 : mineAll.length - as.length;
  head(main, archive ? { eyebrow: S.user.name, title: 'Archive', sub: 'Your jobs that have been marked Paid.' }
    : { eyebrow: S.user.name, title: isAdmin() ? 'My timesheets' : 'My jobs', sub: 'Your timesheets, overtime and invoices.' });
  const ts = as.map((a) => [a, totals(a), jobs[a.jobId]]);
  main.append(h('div.tiles', tile('Jobs', as.length), tile('Earned', sumByCur(ts.map(([, t, j]) => [j?.currency || 'EUR', t.grand]))),
    tile('To invoice', sumByCur(ts.map(([, t, j]) => [j?.currency || 'EUR', t.toInvoice])), null, 'warn'), tile('Unpaid', sumByCur(ts.map(([, t, j]) => [j?.currency || 'EUR', t.remaining])), null, 'hi')));
  fillApprox(main, S.user.billing?.homeCurrency || S.settings.homeCurrency || 'GBP', [ts.map(([, t, j]) => [j?.currency || 'EUR', t.grand]), ts.map(([, t, j]) => [j?.currency || 'EUR', t.toInvoice]), ts.map(([, t, j]) => [j?.currency || 'EUR', t.remaining])], 1);
  if (!as.length) {
    main.append(h('div.panel', h('div.empty.big', archive ? 'Nothing archived yet. Jobs move here once they\'re marked Paid.' : archivedCount ? 'No open jobs. Paid jobs are in the Archive.' : 'You haven\'t been put on any jobs yet.')));
    if (archiveLink(archivedCount)) main.append(archiveLink(archivedCount));
    return;
  }
  ts.sort((x, y) => String(y[2]?.start || '').localeCompare(String(x[2]?.start || '')));
  main.append(h('div.cards', ts.map(([a, t, j]) => h('a.card', { href: `#/a/${encodeURIComponent(a.id)}` },
    h('div.row', statusChip(j?.status), h('span.spacer'), h('span.mono.muted', a.role || '')),
    h('div.t', { style: { marginTop: '10px' } }, j?.name || 'Job'),
    h('div.m', [j?.location, j?.start && `${fmtDate(j.start, 'short')} → ${fmtDate(j.end, 'short')}`].filter(Boolean).join(' · ')),
    h('div.stats', stat('Hours', fmtHours(t.minutes)), stat('Total', money(t.grand, j?.currency)), stat('Unpaid', money(t.remaining, j?.currency)))))));
  if (archiveLink(archivedCount)) main.append(archiveLink(archivedCount));
}


// ───────────────────────────── Today: clock in / out (the phone app's home screen)
const pad2 = (n) => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const hhmm = (d = new Date()) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const shiftDay = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return localDay(d); };
const OPEN_STATUSES = ['planning', 'live'];
/** phones and the installed app open on Today */
let installEvt = null; // Android/Chrome "install app" prompt, kept for the Today banner
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (document.querySelector('.panel.clock') && !document.querySelector('.install-banner') && !S.dirty) route(); });
addEventListener('appinstalled', () => { installEvt = null; document.querySelector('.install-banner')?.remove(); });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function installBanner() {
  if (isStandalone()) return null;
  try { if (localStorage.getItem('ab.installDismissed')) return null; } catch (e) { /* ignore */ }
  const close = h('button.btn.sm.ghost', { onclick: (e) => { try { localStorage.setItem('ab.installDismissed', '1'); } catch (x) { /* ignore */ } e.target.closest('.install-banner').remove(); } }, 'Not now');
  if (installEvt) return h('div.banner.info.install-banner', h('div', h('b', 'Install the app. '), 'Put Timesheets on your home screen and clock in with one tap.'),
    h('div.row', h('button.btn.sm.primary', { onclick: async () => { const ev = installEvt; installEvt = null; ev.prompt(); await ev.userChoice.catch(() => null); route(); } }, 'Install'), close));
  if (isIos()) return h('div.banner.info.install-banner', h('div', h('b', 'Get the app. '), 'In Safari tap the Share button ', h('span.share-ic', { html: '<svg viewBox="0 0 24 24"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11v9h12v-9"/></svg>' }), ' then ', h('b', 'Add to Home Screen'), '.'), h('div.row', close));
  return null;
}
/** "app mode": phones, tablets (iPad etc., touch screens up to 1366px wide) and the installed app.
    Opens on Today, shows the bottom tab bar and tucks the menu into a drawer. */
const phoneHome = () => matchMedia('(max-width: 700px)').matches || isStandalone()
  || (matchMedia('(pointer: coarse)').matches && matchMedia('(max-width: 1366px)').matches)
  || (isIos() && navigator.maxTouchPoints > 1); // iPadOS can report a desktop browser
let appMode = null;
function syncAppMode() {
  const m = phoneHome();
  document.documentElement.classList.toggle('app', m);
  const changed = appMode !== null && appMode !== m;
  appMode = m;
  return changed;
}
syncAppMode();
let resizeT;
addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (syncAppMode() && S.user && !S.dirty) route(); }, 200); });

async function myWork() {
  const as = (await S.store.listAssignments({})).filter((a) => a.userId === S.user.id);
  const jobs = {};
  await Promise.all([...new Set(as.map((a) => a.jobId))].map(async (id) => { try { jobs[id] = await S.store.getJob(id); } catch (e) { /* hidden */ } }));
  return as.filter((a) => jobs[a.jobId]).map((a) => ({ a, job: jobs[a.jobId], t: totals(a) }));
}

/** When the open shift started, in ms. Follows the start time saved on the timesheet, so editing it
    after clocking in moves the timer. Uses the exact clock-in moment (for the seconds) only while the
    saved start still matches it. */
function shiftStartMs(d) {
  if (!d?.start) return d?.clockIn || Date.now();
  const mins = parseTime(d.start); // accepts 09:00, 9:00, 0900, 9.00, 9
  if (mins === null) return d.clockIn || NaN; // unreadable start: only a real clock-in counts
  const t = new Date(d.date + 'T12:00:00'); t.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
  if (d.clockIn) { const c = new Date(d.clockIn); if (localDay(c) === d.date && hhmm(c) === fmtTime(mins)) return d.clockIn; }
  return t.getTime();
}

/** a shift that's been clocked in but not out (today, or yesterday for overnight work) */
function findOpenShift(items) {
  const today = localDay(), yest = shiftDay(today, -1), now = Date.now();
  // clocked in with the button (today, or yesterday for overnight work)
  for (const it of items) for (const d of it.a.days || []) if (d.clockIn && d.start && !d.finish && (d.date === today || d.date === yest)) return { ...it, day: d };
  // a start time saved on today's row with no finish counts as clocked in once that time arrives
  for (const it of items) for (const d of it.a.days || []) if (d.date === today && d.start && !d.finish && shiftStartMs(d) <= now) return { ...it, day: d, auto: true };
  return null;
}

/** today's row with a start time later today and no finish (it clocks in on its own at that time) */
function findPendingShift(items) {
  const today = localDay(), now = Date.now();
  let best = null;
  for (const it of items) for (const d of it.a.days || []) if (d.date === today && d.start && !d.finish && shiftStartMs(d) > now && (!best || shiftStartMs(d) < shiftStartMs(best.day))) best = { ...it, day: d };
  return best;
}

async function pageToday(main) {
  const items = await myWork();
  const now = new Date(), today = localDay(now);
  const open = findOpenShift(items);
  const pending = open ? null : findPendingShift(items);
  const onToday = (it) => (it.job.start && it.job.end && it.job.start <= today && today <= it.job.end) || (it.a.days || []).some((d) => d.date === today);
  const todays = items.filter(onToday);
  const others = items.filter((it) => !onToday(it) && OPEN_STATUSES.includes(it.job.status || 'planning'));
  const first = (S.user.name || '').split(' ')[0];
  head(main, { eyebrow: now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }), title: first ? `Hi ${first}` : 'Today' });
  const ib = installBanner(); // shown under the clock, so the button is always first on screen

  // ── the clock panel
  const timer = h('div.clock-timer');
  const status = h('div.clock-status');
  const panel = h('div.panel.clock' + (open ? '.running' : ''));
  let pick = todays[0] || null;
  const canLog = (it) => canManage() || it.a.crewCanEdit;

  const tick = () => {
    if (!timer.isConnected) { clearInterval(iv); return; }
    if (open) {
      const ms = Date.now() - shiftStartMs(open.day);
      const m = Math.max(0, Math.floor(ms / 60000)), sec = Math.max(0, Math.floor(ms / 1000) % 60);
      timer.textContent = `${Math.floor(m / 60)}:${pad2(m % 60)}:${pad2(sec)}`;
    } else timer.textContent = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  };
  const iv = setInterval(tick, 1000);
  // every 30s, look for changes made elsewhere (the timesheet page, an admin, another device) to the
  // shift rows Today depends on, and refresh if the start/finish times moved
  const sig = (list) => list.map((it) => (it.a.days || []).filter((d) => d.date === today || d.date === shiftDay(today, -1)).map((d) => `${it.a.id}|${d.date}|${d.start}|${d.finish}`).join(',')).join(';');
  const watched = items.filter((it) => (open && it.a.id === open.a.id) || onToday(it));
  const before = sig(watched);
  const poll = setInterval(async () => {
    if (!timer.isConnected) { clearInterval(poll); return; }
    if (document.visibilityState !== 'visible' || S.dirty || document.querySelector('.modal-bg')) return;
    try {
      const fresh = (await Promise.all(watched.map((it) => S.store.getAssignment(it.a.id)))).map((a, i) => ({ a: a || watched[i].a }));
      if (timer.isConnected && sig(fresh) !== before) route();
    } catch (e) { /* offline: try again next time */ }
  }, 30000);

  async function save(it, mutate) {
    const fresh = clone(await S.store.getAssignment(it.a.id) || it.a);
    fresh.days = fresh.days || [];
    mutate(fresh);
    fresh.days.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    await S.store.saveAssignment(fresh);
  }
  async function clockIn(it) {
    if (!it) return;
    if (!canLog(it)) { toast('Your admin needs to turn on "Crew can log their own times" for this job first.', 'err'); return; }
    const existing = (it.a.days || []).find((d) => d.date === today);
    if (existing?.start && existing?.finish && !(await confirmBox(`You already have ${existing.start}–${existing.finish} for today on ${it.job.name}. Start a new shift and replace those times?`, 'Clock in'))) return;
    btn.disabled = true;
    try {
      const t = hhmm();
      await save(it, (a) => {
        let d = a.days.find((x) => x.date === today);
        if (!d) { d = { date: today, type: 'Live', start: '', finish: '' }; a.days.push(d); }
        d.start = t; d.finish = ''; d.clockIn = Date.now(); delete d.clockOut;
      });
      if (navigator.vibrate) navigator.vibrate(30);
      toast(`Clocked in at ${t}`, 'ok'); route();
    } catch (e) { btn.disabled = false; fail(e); }
  }
  async function clockOut() {
    btn.disabled = true;
    try {
      const t = hhmm();
      await save(open, (a) => { const d = a.days.find((x) => x.date === open.day.date); if (d) { d.finish = t; d.clockOut = Date.now(); } });
      if (navigator.vibrate) navigator.vibrate([30, 60, 30]);
      toast(`Clocked out at ${t}`, 'ok'); route();
    } catch (e) { btn.disabled = false; fail(e); }
  }

  const btn = h('button.clock-btn' + (open ? '.out' : ''), { type: 'button' }, h('span.l1', open ? 'Clock out' : 'Clock in'), h('span.l2', open ? 'End this shift' : 'Start your shift'));
  const choices = h('div.clock-pick');
  const renderChoices = () => {
    choices.replaceChildren(...(todays.length > 1 ? todays : []).map((it) => h('button' + (pick === it ? '.on' : ''), { type: 'button', onclick: () => { pick = it; renderChoices(); } },
      h('b', it.job.name), h('span', it.a.role || it.job.location || ''))));
  };
  if (open) {
    status.append(h('span.chip.live', 'Clocked in'), h('span', ` since ${fmtTime(parseTime(open.day.start)) || open.day.start}`));
    if (open.auto) status.append(h('span.muted', '· from the start time on your timesheet'));
    panel.append(status, h('div.clock-job', open.job.name), h('div.muted.small', [open.a.role, open.day.type, open.day.date !== today ? 'started yesterday' : ''].filter(Boolean).join(' · ')), timer, btn);
    btn.onclick = clockOut;
    if (!canLog(open)) { btn.disabled = true; panel.append(h('div.banner', 'Your admin fills in your times on this job, so they\'ll add your finish time.')); }
  } else if (todays.length) {
    renderChoices();
    if (pending) {
      pick = todays.find((it) => it.a.id === pending.a.id) || pick; renderChoices();
      status.append(h('span.chip.dim', `Starts at ${pending.day.start}`), h('span.muted', '· clocks in automatically'));
      const wait = shiftStartMs(pending.day) - Date.now() + 500;
      if (wait < 24 * 3600e3) setTimeout(() => { if (timer.isConnected && !S.dirty && !document.querySelector('.modal-bg')) route(); }, wait);
    } else status.append(h('span.chip.dim', 'Not clocked in'));
    const done = todays.map((it) => (it.a.days || []).find((d) => d.date === today && d.start && d.finish)).find(Boolean);
    panel.append(status, todays.length === 1 ? h('div.clock-job', todays[0].job.name) : h('div.clock-job', 'Which job?'), choices, timer, btn,
      done ? h('div.muted.small.center', `Today so far: ${done.start}–${done.finish} (${fmtHours(dayMinutes(done))})`) : '');
    btn.onclick = () => clockIn(pick);
    if (!canLog(todays[0]) && todays.length === 1) { btn.disabled = true; panel.append(h('div.banner', 'Your admin fills in your times on this job. Ask them to turn on "Crew can log their own times" if you want to clock in here.')); }
  } else {
    status.append(h('span.chip.dim', 'No job today'));
    const sel = h('select.i', others.map((it) => h('option', { value: it.a.id }, `${it.job.name}${it.job.start ? ` · ${fmtDate(it.job.start, 'short')}` : ''}`)));
    panel.append(status, h('div.clock-job', "You're not booked on anything today"), timer);
    if (others.length) {
      panel.append(field('Clock in on', sel), btn);
      btn.onclick = () => clockIn(others.find((it) => it.a.id === sel.value));
    } else if (canManage()) panel.append(h('button.btn.primary', { onclick: () => (isSolo() ? editJob() : go('#/jobs')) }, isSolo() ? '+ New job' : 'Go to jobs'));
    else panel.append(h('div.muted.small.center', 'When your admin adds you to a job it shows up here.'));
  }
  const wrap = h('div.today'), colA = h('div.today-a'), colB = h('div.today-b');
  wrap.append(colA, colB); main.append(wrap);
  colA.append(panel);
  if (ib) colA.append(ib);
  tick();

  // ── numbers
  const weekStart = shiftDay(today, -((now.getDay() + 6) % 7));
  const week = Array.from({ length: 7 }, (_, i) => shiftDay(weekStart, i));
  const live = open ? Math.max(0, Math.floor((Date.now() - shiftStartMs(open.day)) / 60000)) : 0;
  const minsOn = (date) => items.reduce((acc, it) => acc + (it.a.days || []).filter((d) => d.date === date).reduce((m, d) => m + (dayMinutes(d) || 0), 0), 0) + (open && open.day.date === date ? live : 0);
  const weekMins = week.map(minsOn);
  const cur = items.map((it) => [it.job.currency || 'EUR', it.t.remaining]);
  const focus = open || (todays.length ? { ...pick } : null);
  colB.append(h('div.tiles.today-tiles',
    tile('Today', fmtHours(minsOn(today)), open ? 'running' : null),
    tile('This week', fmtHours(weekMins.reduce((x, y) => x + y, 0)), `${weekMins.filter(Boolean).length} day${weekMins.filter(Boolean).length === 1 ? '' : 's'}`),
    focus ? tile('This job', money(focus.t.grand, focus.job.currency), `${fmtHours(focus.t.minutes)} logged`) : tile('Jobs', items.length),
    tile('Unpaid', sumByCur(cur.length ? cur : [['EUR', 0]]), null, 'hi')));

  // ── week bars
  const max = Math.max(600, ...weekMins);
  colB.append(h('div.panel', h('div.panel-h', h('h3', 'This week')),
    h('div.weekbars', week.map((d, i) => h('div.wb' + (d === today ? '.on' : ''),
      h('div.wb-v', weekMins[i] ? fmtHours(weekMins[i]) : ''),
      h('div.wb-bar', h('i', { style: { height: `${Math.round((weekMins[i] / max) * 100)}%` } }), h('b', { style: { bottom: `${Math.round((600 / max) * 100)}%` }, title: 'Overtime starts after 10 hours' })),
      h('div.wb-d', new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short' })))))));

  // ── jobs
  const rank = (it) => (open && it === open) || onToday(it) ? 0 : (it.job.start || '') >= today ? 1 : 2;
  const list = items.filter((it) => !isArchived(it.job) || it === open).sort((x, y) => rank(x) - rank(y) || (rank(x) === 2 ? String(y.job.start).localeCompare(String(x.job.start)) : String(x.job.start).localeCompare(String(y.job.start)))).slice(0, 8);
  if (list.length) colB.append(h('div.panel', h('div.panel-h', h('h3', 'Your jobs'), h('span.spacer'), h('a.btn.sm.ghost', { href: canManage() ? '#/jobs' : '#/mine' }, 'All')),
    h('div.joblist', list.map((it) => h('a.jl', { href: `#/a/${encodeURIComponent(it.a.id)}` },
      h('div.jl-main', h('div.jl-t', it.job.name), h('div.jl-m', [it.job.start && `${fmtDate(it.job.start, 'short')} → ${fmtDate(it.job.end, 'short')}`, it.job.location].filter(Boolean).join(' · '))),
      h('div.jl-side', onToday(it) ? h('span.chip.live', 'Today') : statusChip(it.job.status), h('div.jl-v', money(it.t.grand, it.job.currency)), h('div.jl-m', `${fmtHours(it.t.minutes)} h`)))))));

  // ── recent days
  const recent = items.flatMap((it) => (it.a.days || []).filter((d) => d.start && d.date <= today).map((d) => ({ it, d, c: dayCalc(it.a, d) })))
    .sort((x, y) => (x.d.date < y.d.date ? 1 : -1)).slice(0, 6);
  if (recent.length) colB.append(h('div.panel', h('div.panel-h', h('h3', 'Recent shifts')),
    h('div.joblist', recent.map(({ it, d, c }) => h('a.jl', { href: `#/a/${encodeURIComponent(it.a.id)}` },
      h('div.jl-main', h('div.jl-t', fmtDate(d.date, 'short')), h('div.jl-m', `${it.job.name} · ${d.type || ''}`)),
      h('div.jl-side', h('div.jl-v.mono', d.finish ? `${d.start}–${d.finish}` : `${d.start}–…`), h('div.jl-m', `${c.minutes !== null ? fmtHours(c.minutes) : 'running'}${c.ot ? ` · ${c.ot} OT` : ''}`)))))));
}

// ───────────────────────────── the timesheet
async function pageAssignment(main, id, tabArg) {
  const saved = await S.store.getAssignment(id);
  if (!saved) { main.replaceChildren(h('div.empty.big', 'Timesheet not found.')); return; }
  const job = await S.store.getJob(saved.jobId);
  const owner = saved.userId === S.user.id ? S.user : await S.store.getUser(saved.userId).catch(() => null);
  const admin = canManage(); // admins on shared jobs, Individuals on their own
  const solo = isSolo();
  const canDays = admin || saved.crewCanEdit;
  const A = clone(saved);
  A.days = A.days || []; A.expenses = A.expenses || []; A.invoices = A.invoices || []; A.payments = A.payments || []; A.otInvoiced = A.otInvoiced || {};
  const cur = job.currency || 'EUR', home = () => A.homeCurrency || 'GBP';
  await tryLiveRate(cur, home());
  let tab = tabArg || 'times';
  const setDirty = (v = true) => { S.dirty = v; saveBar.style.display = v ? 'flex' : 'none'; };

  head(main, {
    crumbs: admin && !solo ? [['Jobs', '#/jobs'], [job.name, `#/job/${job.id}`], [owner?.name || A.userName]] : [['My jobs', solo ? '#/jobs' : '#/mine'], [job.name]],
    eyebrow: [owner?.name || A.userName, A.role].filter(Boolean).join(' · '), title: job.name,
    sub: h('span.row', statusChip(job.status), h('span.mono', `${A.days.length} days · ${cur}${home() !== cur ? ' → ' + home() : ''}`), canDays && !admin ? h('span.chip.info', 'You can log your times') : null),
    actions: [
      h('button.btn', { onclick: exportSheet }, 'Export to Google Sheets'),
      h('button.btn', { onclick: hoursReport }, 'Hours report (PDF)'),
      h('button.btn.primary', { onclick: newInvoice }, 'Generate invoice'),
      admin && !solo ? h('button.btn.ghost.danger', { onclick: async () => { if (await removeFromJob(job, saved, owner)) { S.dirty = false; go(`#/job/${job.id}`); } } }, 'Remove from job') : null,
      solo ? h('button.btn', { onclick: () => editJob(job) }, 'Edit job') : null,
      solo ? h('button.btn.ghost.danger', { onclick: async () => { if (await confirmBox(`Delete "${job.name}" with its timesheet and invoices? This can't be undone.`, 'Delete', true)) { S.dirty = false; await S.store.deleteJob(job.id); toast('Job deleted'); go('#/jobs'); } } }, 'Delete job') : null,
    ].filter(Boolean),
  });
  const tilesBox = h('div');
  const tabsBar = h('div.tabs');
  const body = h('div');
  const saveBar = h('div.savebar', { style: { display: 'none' } }, h('span.strong', 'Unsaved changes'), h('span.spacer'),
    h('button.btn.ghost', { onclick: () => { S.dirty = false; route(); } }, 'Discard'), h('button.btn.primary', { onclick: save }, 'Save'));
  main.append(tilesBox, tabsBar, body, saveBar);

  function renderTiles() {
    const t = totals(A), r = fx(A, job);
    const hm = (v) => (home() !== cur && r ? money(v * r, home()) : null);
    tilesBox.replaceChildren(h('div.tiles',
      tile('Total hours', fmtHours(t.minutes), `${t.daysWorked} days · ${t.travelDays} travel`),
      tile(isHourly(A) ? `Hourly pay · ${t.paidHours} h` : 'Day rates', money(t.base, cur), hm(t.base)),
      tile('Overtime', money(t.ot, cur), `${money(t.otT1, cur)} + ${money(t.otT2, cur)}`),
      tile('Expenses', money(t.expenses, cur), t.discount ? `Discount −${money(t.discount, cur)}` : hm(t.expenses)),
      tile('Grand total', money(t.grand, cur), hm(t.grand) ? `${hm(t.grand)} · ${fxInfo(A, job).kind === 'live' ? 'live rate' : 'fixed rate'}` : null, 'hi'),
      tile('Invoiced', money(t.invoiced, cur), t.toInvoice > 0.004 ? `${money(t.toInvoice, cur)} still to invoice` : 'All invoiced'),
      tile('Paid', money(t.paid, cur), hm(t.paid), 'good'),
      tile('Remaining', money(t.remaining, cur), hm(t.remaining), t.remaining > 0.004 ? 'warn' : 'good')));
  }
  function renderTabs() {
    const list = [['times', 'Timesheet'], ['ot', 'Overtime'], ['rates', admin ? 'Rates & rules' : 'Rates'], ['exp', 'Expenses'], ['money', 'Invoices & payments']];
    tabsBar.replaceChildren(...list.map(([k, l]) => h('button' + (tab === k ? '.on' : ''), { onclick: () => { tab = k; history.replaceState(null, '', `#/a/${encodeURIComponent(id)}/${k}`); lastHash = location.hash; renderTabs(); renderBody(); } }, l)));
  }
  function renderBody() {
    renderTiles();
    ({ times: tabTimes, ot: tabOt, rates: tabRates, exp: tabExp, money: tabMoney }[tab] || tabTimes)();
  }

  /** set (or clear) a hand-entered pay amount for one day */
  async function editDayPay(d, c, upd) {
    const amt = inp(c.payOverridden ? d.payOverride : '', { type: 'number', step: '0.01', min: '0', placeholder: String(c.calcPay ?? ''), autofocus: true });
    const why = inp(d.payNote || '', { placeholder: 'e.g. Agreed flat fee, half day, bonus' });
    const res = await modal(`Pay for ${fmtDate(d.date)}`, [
      h('p', { style: { margin: 0 } }, `Calculated pay: ${money(c.calcPay, cur)}${isHourly(A) && c.paidHours ? ` (${c.paidHours} h × ${money(c.rate, cur)})` : ` (${d.type} rate)`}. Enter a different amount to use instead. Overtime for the day is still added on top.`),
      field(`Pay for this day (${cur})`, amt, 'Leave empty to use the calculated pay'),
      field('Reason (optional)', why, 'Shown as a note on the day'),
    ], [{ label: 'Cancel' }, c.payOverridden ? { label: 'Use calculated pay', value: 'clear' } : null, { label: 'Set pay', primary: true, run: () => {
      if (amt.value.trim() !== '' && !(num(amt.value) >= 0)) throw new Error('Enter an amount of 0 or more');
      return 'set';
    } }].filter(Boolean));
    if (!res) return;
    if (res === 'clear' || amt.value.trim() === '') {
      if (d.payNote && d.notes) d.notes = d.notes.split(' · ').filter((x) => x !== d.payNote).join(' · ');
      d.payOverride = null; delete d.payNote;
    }
    else { d.payOverride = num(amt.value); if (why.value.trim()) d.payNote = why.value.trim(); else delete d.payNote; if (why.value.trim() && !(d.notes || '').includes(why.value.trim())) d.notes = [d.notes, why.value.trim()].filter(Boolean).join(' · '); }
    setDirty(); renderBody();
  }

  // ── Timesheet tab
  function tabTimes() {
    const days = [...A.days].sort((x, y) => (x.date < y.date ? -1 : 1));
    if (canDays) A.days = days;
    const rowsBody = h('tbody'); const foot = h('tfoot');
    const refreshFoot = () => {
      const t = totals(A);
      foot.replaceChildren(h('tr', h('td', { colspan: 4 }, 'Total'), h('td.num', fmtHours(t.minutes)), h('td.num', money(t.base, cur)), h('td.num', t.rows.reduce((s, r) => s + r.ot, 0) || ''), h('td', { colspan: canDays ? 2 : 1 })));
      renderTiles();
    };
    const timeInput = (d, k, onChange) => {
      const el = inp(d[k] || '', { class: 'i tm', placeholder: '--:--', inputmode: 'numeric', readonly: !canDays,
        oninput: () => { d[k] = el.value.trim(); setDirty(); onChange(); },
        onblur: () => { const m = parseTime(el.value); if (el.value.trim() && m === null) { el.style.borderColor = 'var(--bad)'; toast(`"${el.value}" isn't a time — use 24h like 9:00 or 21:46`, 'err'); } else { el.style.borderColor = ''; if (m !== null) { d[k] = fmtTime(m); el.value = d[k]; } } } });
      return el;
    };
    for (const d of days) {
      const hrs = h('td.num'), pay = h('td.num'), ot = h('td.num');
      const tr = h('tr' + (d.type === 'Travel' || d.type === 'Dark' ? '.travel' : ''));
      const upd = () => {
        const c = dayCalc(A, d);
        hrs.textContent = c.minutes === null ? (d.start && !d.finish ? 'running' : '') : fmtHours(c.minutes);
        const sub = c.payOverridden ? h('div.sub-n.ovr', `set by hand · calc ${money(c.calcPay, cur)}`) : isHourly(A) && c.paidHours ? h('div.sub-n', `${c.paidHours} h × ${money(c.rate, cur)}`) : '';
        const amt = h('span' + (c.payOverridden ? '.ovr' : ''), money(c.pay, cur));
        pay.replaceChildren(admin ? h('button.paybtn', { type: 'button', title: 'Change the pay for this day', onclick: () => editDayPay(d, c, upd) }, amt, h('span.pen', '✎')) : amt, sub);
        ot.replaceChildren(c.ot ? h('span' + (c.otOverridden ? '.ovr' : ''), { title: c.otOverridden ? 'Set by hand' : '' }, String(c.ot)) : '');
        tr.classList.toggle('travel', d.type === 'Travel' || d.type === 'Dark');
        refreshFoot();
      };
      const type = h('select.i.ty', { disabled: !canDays, onchange: () => { d.type = type.value; setDirty(); upd(); } }, DAY_TYPES.map((t) => h('option', { value: t, selected: t === d.type }, t)));
      const notes = inp(d.notes || '', { class: 'i wide', placeholder: canDays ? 'Notes' : '', readonly: !canDays, oninput: () => { d.notes = notes.value; setDirty(); } });
      tr.append(
        h('td.mono', fmtDate(d.date)), h('td', type), h('td', timeInput(d, 'start', upd)), h('td', timeInput(d, 'finish', upd)),
        hrs, pay, ot, h('td', notes),
        canDays ? h('td', h('button.btn.sm.ghost.danger', { title: 'Remove day', onclick: async () => { if (await confirmBox(`Remove ${fmtDate(d.date)}?`, 'Remove', true)) { A.days = A.days.filter((x) => x !== d); setDirty(); renderBody(); } } }, '✕')) : null);
      rowsBody.append(tr); upd();
    }
    const t = totals(A);
    body.replaceChildren(h('div.panel',
      h('div.panel-h', h('h3', 'Main time sheet'), canDays ? h('button.btn.sm', { onclick: async () => {
        if (S.dirty) { toast('Save your changes first', 'err'); return; }
        const res = await importTimes({ job, targets: [{ a: A, user: owner || { id: A.userId, name: A.userName } }], single: true });
        if (res) { const fresh = await S.store.getAssignment(A.id); Object.assign(A, fresh); renderBody(); }
      } }, 'Import times') : null, canDays ? h('button.btn.sm', { onclick: addDay }, '+ Add day') : null),
      A.days.length ? h('div.tbl-wrap', h('table.t', h('thead', h('tr', ['Date', 'Type of day', 'Start', 'Finish', 'Hours', 'Pay', 'OT hrs', 'Notes', canDays ? '' : null].filter((x) => x !== null).map((x, i) => h('th' + ([4, 5, 6].includes(i) ? '.num' : ''), x)))), rowsBody, foot))
        : h('div.empty', 'No days yet.' + (canDays ? ' Add the first one.' : '')),
      h('p.hint', { style: { marginTop: '10px' } }, 'Times are 24-hour (9:00, 21:46). A finish earlier than the start counts as past midnight. Travel and dark days are paid at their own rate and never earn overtime.' + (admin ? ' Click a day\'s pay to change it for that day.' : '')),
      t.weeks.length > 1 ? h('div.row', { style: { marginTop: '12px' } }, t.weeks.map((w) => h('span.chip', `Week ${w.week}: ${fmtHours(w.minutes)}`))) : null));
    refreshFoot();
  }
  async function addDay() {
    const last = A.days[A.days.length - 1]?.date;
    const next = last ? new Date(Date.parse(last + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10) : (job.start || todayIso());
    const date = inp(next, { type: 'date' });
    const type = h('select.i', DAY_TYPES.map((t) => h('option', { value: t, selected: t === 'Live' }, t)));
    const ok = await modal('Add day', [h('div.grid2', field('Date', date), field('Type of day', type))], [{ label: 'Cancel' }, {
      label: 'Add', primary: true, run: () => { if (!date.value) throw new Error('Pick a date'); if (A.days.some((d) => d.date === date.value)) throw new Error('That date is already on the timesheet'); A.days.push({ date: date.value, type: type.value, start: '', finish: '' }); return true; },
    }]);
    if (ok) { setDirty(); renderBody(); }
  }

  // ── Overtime tab
  function tabOt() {
    const { rules } = { rules: { ...defaultRules(), ...(A.rules || {}) } };
    const t = totals(A);
    const hourly = otRates(A).hourly;
    const hr = isHourly(A);
    const tb = h('tbody');
    for (const r of t.rows) {
      const d = r.day; const fl = A.otInvoiced[d.date] || {};
      const ovr = inp(d.otOverride ?? '', { class: 'i ot', type: 'number', min: '0', step: '0.25', placeholder: r.eligible ? String(dayCalc({ ...A }, { ...d, otOverride: '' }).ot) : '—', readonly: !admin || !r.eligible,
        onchange: () => { d.otOverride = ovr.value === '' ? null : num(ovr.value); setDirty(); renderBody(); } });
      const box = (k, amt) => h('input', { type: 'checkbox', checked: !!fl[k], disabled: !admin || !amt, onchange: (e) => { A.otInvoiced[d.date] = { ...(A.otInvoiced[d.date] || {}), [k]: e.target.checked }; setDirty(); renderTiles(); } });
      tb.append(h('tr' + (!r.eligible ? '.travel' : ''), h('td.mono', fmtDate(d.date)), h('td', d.type), h('td.num', r.minutes === null ? '' : fmtHours(r.minutes)),
        h('td.num', ovr), h('td.num', money(r.t1Amt, cur)), h('td.num', money(r.t2Amt, cur)),
        h('td', { style: { textAlign: 'center' } }, box('t1', r.t1Amt)), h('td', { style: { textAlign: 'center' } }, box('t2', r.t2Amt))));
    }
    body.replaceChildren(h('div', 
      h('div.panel', h('div.panel-h', h('h3', 'OT calc')),
        h('div.tbl-wrap', h('table.t', h('thead', h('tr', ['Date', 'Type', 'Total time', 'OT hrs', `First ${rules.tier1Hours}hrs`, `After ${rules.tier1Hours}hrs`, 'Inv. first', 'Inv. after'].map((x, i) => h('th' + (i >= 2 && i <= 5 ? '.num' : ''), x)))), tb,
          h('tfoot', h('tr', h('td', { colspan: 4 }, 'Totals'), h('td.num', money(t.otT1, cur)), h('td.num', money(t.otT2, cur)), h('td', { colspan: 2, class: 'num' }, `${money(t.otT1Open + t.otT2Open, cur)} not yet invoiced`))))),
        h('p.hint', { style: { marginTop: '10px' } }, admin ? 'OT hours are worked out automatically. Type a number to override a day by hand (shown in amber); clear it to go back to automatic. The invoiced ticks are set when an invoice includes overtime.' : 'Overtime is worked out from your hours. Your admin can adjust it.')),
      h('div.grid2', { style: { marginTop: '16px', alignItems: 'start' } }, h('div.panel', h('div.panel-h', h('h3', 'Referencing')),
        kv([['OT first ' + rules.tier1Hours + 'hrs', money(hourly * rules.tier1Mult, cur) + ' /hr'], ['OT after ' + rules.tier1Hours + 'hrs', money(hourly * rules.tier2Mult, cur) + ' /hr'],
          ['Days worked', t.daysWorked], ['Travel days', t.travelDays], ['Dark days', t.darkDays], hr ? ['Hourly rate', money(A.hourlyRate, cur) + ' /hr'] : ['Day rate', money(A.dayRate, cur)],
          hr ? ['Paid hours (before OT)', String(t.paidHours)] : null, ['OT starts after', rules.otEnabled === false ? 'No overtime' : rules.otThreshold + ' hrs'], ['Rounding', roundLabel(rules.otRounding)]].filter(Boolean)),
        ), h('div.panel', h('div.panel-h', h('h3', 'Final rate calc')),
        kv([[hr ? 'Hourly pay' : 'Day rates', money(t.base, cur)], ['Overtime', money(t.ot, cur)], ['Expenses', money(t.expenses, cur)], ['Discount', t.discount ? '−' + money(t.discount, cur) : money(0, cur)], ['Final total', h('span.strong', money(t.grand, cur))]])))));
  }
  const roundLabel = (m) => ({ up: 'Every started hour', nearest: 'Nearest hour', half: 'Up to half hour', quarter: 'Up to quarter hour', exact: 'Exact minutes', down: 'Whole hours only' }[m] || 'Every started hour');

  // ── Rates tab
  function tabRates() {
    const ro = !admin;
    const hr = isHourly(A);
    const R = { ...defaultRates(A.dayRate), ...(A.rates || {}) };
    const HR = { ...defaultHourRates(A.hourlyRate), ...(A.hourRates || {}) };
    const rules = { ...defaultRules(), ...(A.rules || {}) };
    if (admin) { A.rates = R; A.rules = rules; if (hr) A.hourRates = HR; }
    const n = (obj, k, attrs = {}) => inp(obj[k], { type: 'number', step: '0.01', readonly: ro, ...attrs, oninput: (e) => { obj[k] = e.target.value === '' ? '' : num(e.target.value); setDirty(); renderTiles(); } });
    const dayRate = inp(A.dayRate, { type: 'number', step: '0.01', min: '0', readonly: ro, oninput: () => { A.dayRate = num(dayRate.value); setDirty(); renderTiles(); } });
    const hourRate = inp(A.hourlyRate ?? '', { type: 'number', step: '0.01', min: '0', readonly: ro, placeholder: '0.00', oninput: () => { A.hourlyRate = num(hourRate.value); setDirty(); renderTiles(); } });
    const half = h('button.btn.sm', { disabled: ro, onclick: () => { if (hr) A.hourRates = defaultHourRates(num(hourRate.value)); else A.rates = defaultRates(num(dayRate.value)); setDirty(); renderBody(); } }, hr ? 'Reset from hourly rate' : 'Reset day-type rates from day rate');
    const rounding = h('select.i', { disabled: ro, onchange: () => { rules.otRounding = rounding.value; setDirty(); renderTiles(); } },
      ['up', 'half', 'quarter', 'nearest', 'exact', 'down'].map((m) => h('option', { value: m, selected: rules.otRounding === m }, roundLabel(m))));
    const hourRound = h('select.i', { disabled: ro, onchange: () => { rules.hourRounding = hourRound.value; setDirty(); renderTiles(); } },
      [['exact', 'Exact minutes'], ['quarter', 'Up to the next ¼ hour'], ['half', 'Up to the next ½ hour'], ['up', 'Every started hour'], ['nearest15', 'Nearest ¼ hour'], ['nearest', 'Nearest hour']]
        .map(([v, l]) => h('option', { value: v, selected: (rules.hourRounding || 'exact') === v }, l)));
    const otOn = h('input', { type: 'checkbox', checked: rules.otEnabled !== false, disabled: ro, onchange: (e) => { rules.otEnabled = e.target.checked; setDirty(); renderBody(); } });
    const basis = h('div.seg', { role: 'group', 'aria-label': 'Pay by' },
      [['day', 'Day rate'], ['hour', 'Hourly rate']].map(([v, l]) => h('button' + ((hr ? 'hour' : 'day') === v ? '.on' : ''), { type: 'button', disabled: ro, 'aria-pressed': String((hr ? 'hour' : 'day') === v),
        onclick: () => {
          if ((hr ? 'hour' : 'day') === v) return;
          A.payBasis = v;
          if (v === 'hour' && !(Number(A.hourlyRate) > 0)) A.hourlyRate = Math.round(((Number(A.dayRate) || 0) / (Number(rules.otBaseHours) || 10)) * 100) / 100;
          if (v === 'hour' && !A.hourRates) A.hourRates = defaultHourRates(A.hourlyRate);
          setDirty(); renderBody();
        } }, l)));
    const homeSel = h('select.i', { disabled: ro, onchange: async () => { A.homeCurrency = homeSel.value; setDirty(); await tryLiveRate(cur, home()); renderBody(); } }, curOpts(home()));
    const role = inp(A.role, { readonly: ro, oninput: () => { A.role = role.value; setDirty(); } });
    const selfLog = h('input', { type: 'checkbox', checked: !!A.crewCanEdit, disabled: ro, onchange: (e) => { A.crewCanEdit = e.target.checked; setDirty(); } });
    const otOnNow = rules.otEnabled !== false;
    body.replaceChildren(...[
      h('div.panel', h('div.panel-h', h('h3', 'Pay'), h('span.spacer'), basis),
        h('div.grid3', field('Role', role, 'Used in invoice line descriptions'),
          hr ? field(`Hourly rate (${cur})`, hourRate, 'Each day pays its hours × this rate') : field(`Day rate (${cur})`, dayRate),
          field('Discount', n(A, 'discount'), 'Taken off the grand total')),
        hr ? h('div.grid3', { style: { marginTop: '12px' } }, field('Round paid hours', hourRound, 'Exact = to the minute')) : null),
      h('div.panel', h('div.panel-h', h('h3', hr ? 'Hourly rate per type of day' : 'Rate per type of day'), admin ? half : null),
        h('div.grid3', DAY_TYPES.map((t) => field(`${t} (${cur}${hr ? '/hr' : ''})`, hr ? n(HR, t) : n(R, t))))),
      h('div.panel', h('div.panel-h', h('h3', 'Overtime rules'), h('span.spacer'), h('label.check', otOn, 'Pay overtime')),
        otOnNow ? h('div.grid3', field('OT starts after (hrs)', n(rules, 'otThreshold'), hr ? 'Hours up to this are paid at the hourly rate' : null),
          hr ? field('OT hourly base', inp(`${money(A.hourlyRate, cur)} /hr`, { readonly: true, tabindex: -1 }), 'Same as the hourly rate') : field('Hourly base = day rate ÷', n(rules, 'otBaseHours'), 'e.g. 10 → €450 day = €45/hr'),
          field('OT rounding', rounding),
          field('First tier (hrs)', n(rules, 'tier1Hours')), field('First tier ×', n(rules, 'tier1Mult')), field('After tier ×', n(rules, 'tier2Mult')))
          : h('p.muted', { style: { margin: 0 } }, hr ? 'No overtime: every hour is paid at the hourly rate.' : 'No overtime: each day pays its day rate whatever the hours.')),
      currencyPanel(ro, homeSel),
      admin && !solo ? h('div.panel', h('label.check', selfLog, `Let ${owner?.name || 'this person'} log their own start and finish times`)) : null].filter(Boolean));
  }

  function currencyPanel(ro, homeSel) {
    const info = fxInfo(A, job);
    const live = A.fxLive !== false;
    const liveBox = h('input', { type: 'checkbox', checked: live, disabled: ro, onchange: async (e) => { A.fxLive = e.target.checked; setDirty(); if (A.fxLive) await tryLiveRate(cur, home(), { force: true }); renderBody(); } });
    const c = cachedRate(cur, home());
    const status = info.kind === 'same' ? h('span.muted', 'Same currency — no conversion.')
      : info.kind === 'live' ? h('span', h('span.chip.good', 'Live'), ' ', h('span.mono.strong', `1 ${cur} = ${info.rate} ${home()}`), h('span.muted', ` · ${info.source}, ${info.date ? fmtDate(info.date, 'long') : 'today'}`))
      : info.kind === 'offline' ? h('span', h('span.chip.warn', 'Offline'), h('span.muted', ` Couldn't reach the rate services — using the fixed rate ${info.rate}.`))
      : h('span', h('span.chip.dim', 'Fixed'), ' ', h('span.mono.strong', `1 ${cur} = ${info.rate} ${home()}`), c ? h('span.muted', ` · today's live rate is ${c.rate}`) : null);
    const fixed = inp(A.fxRate, { type: 'number', step: '0.00001', readonly: ro || (live && info.kind === 'live'), oninput: (e) => { A.fxRate = num(e.target.value); setDirty(); renderTiles(); } });
    return h('div.panel', h('div.panel-h', h('h3', 'Currency'),
      info.kind !== 'same' ? h('button.btn.sm', { onclick: async () => { const r = await tryLiveRate(cur, home(), { force: true }); toast(r ? `Rate updated: ${r.rate}` : 'Couldn\'t reach the rate services', r ? 'ok' : 'err'); renderBody(); } }, 'Refresh rate') : null,
      !ro && c && info.kind !== 'same' ? h('button.btn.sm', { onclick: () => { A.fxRate = c.rate; A.fxLive = false; setDirty(); renderBody(); toast(`Locked at ${c.rate}`); } }, 'Lock today\'s rate') : null),
      h('div.grid3', field('Job currency', inp(cur, { readonly: true }), 'Set on the job'), field('Convert to', homeSel),
        field(`Fixed ${cur} → ${home()} rate`, fixed, live ? 'Only used if the live rate can\'t be reached' : 'Used for all conversions on this timesheet')),
      info.kind !== 'same' ? h('div', { style: { marginTop: '14px', display: 'flex', flexDirection: 'column', gap: '8px' } },
        h('label.check', liveBox, 'Use the live exchange rate (updates every working day)'), h('div', status)) : null);
  }

  // ── Expenses tab
  function tabExp() {
    const can = admin;
    const tb = h('tbody');
    const billed = new Set(A.invoices.flatMap((i) => i.expenseIds || []));
    for (const e of A.expenses) {
      tb.append(h('tr', h('td', inp(e.date, { type: 'date', readonly: !can, oninput: (ev) => { e.date = ev.target.value; setDirty(); } })),
        h('td', inp(e.desc, { class: 'i wide', placeholder: 'e.g. Uber', readonly: !can, oninput: (ev) => { e.desc = ev.target.value; setDirty(); } })),
        h('td.num', inp(e.amount, { class: 'i amt', type: 'number', step: '0.01', readonly: !can, oninput: (ev) => { e.amount = num(ev.target.value); setDirty(); renderTiles(); } })),
        h('td', billed.has(e.id) ? h('span.chip.info', 'Invoiced') : h('span.chip.dim', 'Not invoiced')),
        can ? h('td', h('button.btn.sm.ghost.danger', { onclick: () => { A.expenses = A.expenses.filter((x) => x !== e); setDirty(); renderBody(); } }, '✕')) : null));
    }
    body.replaceChildren(h('div.panel', h('div.panel-h', h('h3', 'Expenses'), can ? h('button.btn.sm', { onclick: () => { A.expenses.push({ id: 'e-' + Date.now().toString(36), date: todayIso(), desc: '', amount: 0 }); setDirty(); renderBody(); } }, '+ Add expense') : null),
      A.expenses.length ? h('div.tbl-wrap', h('table.t', h('thead', h('tr', h('th', 'Date'), h('th', 'Description'), h('th.num', `Amount (${cur})`), h('th', 'Status'), can ? h('th') : null)), tb))
        : h('div.empty', 'No expenses.'), h('p.hint', { style: { marginTop: '10px' } }, 'Each expense becomes its own line on the next invoice, like the UBER line on your example.')));
  }

  // ── Invoices & payments tab
  function tabMoney() {
    const t = totals(A);
    const paidFor = (no) => A.payments.filter((p) => p.invoiceNo === no).reduce((s, p) => s + num(p.amount), 0);
    const inv = h('tbody', A.invoices.map((i) => {
      const pd = paidFor(i.no); const full = pd >= i.amount - 0.004;
      return h('tr', h('td.strong', '#' + i.no), h('td.mono', i.date ? fmtDate(i.date, 'short') : ''), h('td.mono', i.due ? fmtDate(i.due, 'short') : ''), h('td.num', money(i.amount, cur)),
        h('td', full ? h('span.chip.good', 'Paid') : pd ? h('span.chip.warn', `Part paid`) : h('span.chip.dim', 'Unpaid')),
        h('td', h('div.row', { style: { justifyContent: 'flex-end', gap: '6px' } },
          h('button.btn.sm', { onclick: () => { try { openInvoiceWindow(i.snapshot || i); } catch (e) { fail(e); } } }, 'PDF'),
          h('button.btn.sm', { onclick: () => sheetForModule(buildInvoiceExport(i.snapshot)) , disabled: !i.snapshot }, 'Sheet'),
          admin && !full ? h('button.btn.sm', { onclick: () => { A.payments.push({ id: 'p-' + Date.now().toString(36), date: todayIso(), amount: Math.round((i.amount - pd) * 100) / 100, invoiceNo: i.no, note: '' }); setDirty(); renderBody(); } }, 'Mark paid') : null,
          !pd ? h('button.btn.sm.ghost.danger', { title: 'Delete invoice', onclick: async () => {
            if (S.dirty) { toast('Save your changes first', 'err'); return; }
            if (!(await confirmDeleteInvoice(i))) return;
            try { const { freed } = await deleteInvoice(A, i); toast(`Invoice #${i.no} deleted${freed ? ' — number freed for reuse' : ''}`, 'ok'); renderBody(); } catch (e) { fail(e); } } }, '✕') : null)));
    }));
    const pay = h('tbody', A.payments.map((p) => h('tr',
      h('td', inp(p.date, { type: 'date', readonly: !admin, oninput: (e) => { p.date = e.target.value; setDirty(); } })),
      h('td.num', inp(p.amount, { class: 'i amt', type: 'number', step: '0.01', readonly: !admin, oninput: (e) => { p.amount = num(e.target.value); setDirty(); renderTiles(); } })),
      h('td', h('select.i', { disabled: !admin, onchange: (e) => { p.invoiceNo = e.target.value; setDirty(); } }, h('option', { value: '' }, '—'), A.invoices.map((i) => h('option', { value: i.no, selected: String(p.invoiceNo) === String(i.no) }, '#' + i.no)))),
      h('td', inp(p.note, { class: 'i wide', readonly: !admin, placeholder: 'Reference', oninput: (e) => { p.note = e.target.value; setDirty(); } })),
      admin ? h('td', h('button.btn.sm.ghost.danger', { onclick: () => { A.payments = A.payments.filter((x) => x !== p); setDirty(); renderBody(); } }, '✕')) : null)));
    const r = fx(A, job);
    body.replaceChildren(
      h('div.grid3', { style: { marginBottom: '16px' } },
        h('div.panel', h('h3', { style: { marginBottom: '10px' } }, `Total balance (${CURRENCIES[cur]?.symbol.trim() || cur})`), kv([['Grand total', h('span.strong', money(t.grand, cur))], ['Invoiced', money(t.invoiced, cur)], ['Paid', money(t.paid, cur)], ['Remaining', h('span.strong', money(t.remaining, cur))]])),
        home() !== cur ? h('div.panel', h('h3', { style: { marginBottom: '10px' } }, `Total balance (${CURRENCIES[home()]?.symbol.trim() || home()})`), kv([['Grand total', h('span.strong', money(t.grand * r, home()))], ['Invoiced', money(t.invoiced * r, home())], ['Paid', money(t.paid * r, home())], ['Remaining', h('span.strong', money(t.remaining * r, home()))], ['Rate', h('span.mono', `${r} ${({ live: '· live', fixed: '· fixed', offline: '· fixed (offline)' })[fxInfo(A, job).kind] || ''}`)]])) : null,
        h('div.panel', h('h3', { style: { marginBottom: '10px' } }, 'Still to invoice'), kv([['Day rates', money(Math.max(0, t.base - A.invoices.reduce((s, i) => s + num(i.breakdown?.base), 0)), cur)], ['Overtime', money(t.otT1Open + t.otT2Open, cur)], ['Total', h('span.strong', money(Math.max(0, t.toInvoice), cur))]]),
          h('button.btn.primary', { style: { marginTop: '12px' }, onclick: newInvoice }, 'Generate invoice'))),
      h('div.panel', h('div.panel-h', h('h3', 'Currently invoiced')),
        A.invoices.length ? h('div.tbl-wrap', h('table.t', h('thead', h('tr', h('th', 'Invoice'), h('th', 'Date'), h('th', 'Due'), h('th.num', 'Amount'), h('th', 'Status'), h('th'))), inv)) : h('div.empty', 'No invoices yet.')),
      h('div.panel', h('div.panel-h', h('h3', 'Currently paid'), admin ? h('button.btn.sm', { onclick: () => { A.payments.push({ id: 'p-' + Date.now().toString(36), date: todayIso(), amount: 0, invoiceNo: '', note: '' }); setDirty(); renderBody(); } }, '+ Add payment') : null),
        A.payments.length ? h('div.tbl-wrap', h('table.t', h('thead', h('tr', h('th', 'Date'), h('th.num', `Amount (${cur})`), h('th', 'For invoice'), h('th', 'Note'), admin ? h('th') : null)), pay)) : h('div.empty', 'No payments recorded.')));
  }

  // ── actions
  async function save() {
    try {
      for (const d of A.days) for (const k of ['start', 'finish']) if (d[k] && parseTime(d[k]) === null) throw new Error(`${fmtDate(d.date)}: "${d[k]}" isn't a valid time`);
      await S.store.saveAssignment(A);
      setDirty(false); toast('Saved', 'ok'); renderBody();
    } catch (e) { fail(e); }
  }
  async function hoursReport() {
    const ds = A.days.map((d) => d.date).sort();
    const from = inp(ds[0] || '', { type: 'date' }), to = inp(ds[ds.length - 1] || '', { type: 'date' });
    const cb = (on, label) => { const i = h('input', { type: 'checkbox', checked: on }); return [i, h('label.check', i, label)]; };
    const [money_, moneyL] = cb(false, 'Show pay amounts (day rates and overtime)');
    const [notes_, notesL] = cb(true, 'Show day notes');
    let win = null;
    const ok = await modal('Hours report', [
      h('p.muted', { style: { margin: 0 } }, 'A clean record of the hours worked, for sending with your invoice as proof. It opens as a page you can save as a PDF.'),
      h('div.grid2', field('From', from), field('To', to)), moneyL, notesL,
    ], [{ label: 'Cancel' }, { label: 'Open report', primary: true, run: () => { if (from.value && to.value && to.value < from.value) throw new Error('"To" is before "From"'); win = window.open('', '_blank'); return true; } }]);
    if (!ok) return;
    try {
      openHoursReport({ a: A, job, user: owner || { name: A.userName }, company: S.settings.company || 'AB LIVE',
        opts: { from: from.value, to: to.value, money: money_.checked, notes: notes_.checked } }, win);
    } catch (e) { fail(e); }
  }
  async function exportSheet() { await tryLiveRate(cur, home()); await sheetForModule(buildTimesheetExport({ a: { ...A, fxRate: fx(A, job) || A.fxRate }, job, user: owner })); }

  async function newInvoice() {
    if (S.dirty) { toast('Save your changes first', 'err'); return; }
    const inv = draftInvoice(A, job, owner);
    const f = { no: inp(inv.no), date: inp(inv.date, { type: 'date' }), due: inp(inv.due, { type: 'date' }), po: inp(inv.po, { placeholder: '#' }), pc: inp(inv.projectCode),
      billName: inp(inv.billTo.name), billLines: h('textarea.i', inv.billTo.lines || ''), notes: h('textarea.i', { style: { minHeight: '150px' } }, inv.notes) };
    const list = h('div.items'); const totalEl = h('span.strong');
    const drawItems = () => {
      list.replaceChildren(...inv.items.map((it) => h('div.it',
        inp(it.desc, { oninput: (e) => { it.desc = e.target.value; } }),
        inp(it.amount, { type: 'number', step: '0.01', style: { fontFamily: 'var(--mono)', textAlign: 'right' }, oninput: (e) => { it.amount = num(e.target.value); sumUp(); } }),
        h('button.btn.sm.ghost.danger', { onclick: () => { inv.items = inv.items.filter((x) => x !== it); drawItems(); } }, '✕'))));
      sumUp();
    };
    const sumUp = () => { totalEl.textContent = money(inv.items.reduce((s, i) => s + num(i.amount), 0), inv.currency); };
    drawItems();
    const markOt = h('input', { type: 'checkbox', checked: inv.markOt });
    const missing = !owner?.billing?.lines || !owner?.billing?.notes;
    const fin = () => {
      Object.assign(inv, { no: f.no.value.trim(), date: f.date.value, due: f.due.value, po: f.po.value.trim(), projectCode: f.pc.value.trim(), billTo: { name: f.billName.value.trim(), lines: f.billLines.value }, notes: f.notes.value });
      inv.items = inv.items.filter((i) => i.desc.trim() || num(i.amount));
      if (!inv.no) throw new Error('Give the invoice a number');
      if (A.invoices.some((x) => String(x.no) === inv.no)) throw new Error(`Invoice #${inv.no} already exists on this timesheet`);
      if (!inv.items.length) throw new Error('Add at least one line');
      return inv;
    };
    const record = async () => {
      const rec = invoiceRecord(inv);
      rec.otMarked = [];
      if (markOt.checked && inv.items.some((i) => i.kind === 'ot')) {
        for (const r of totals(A).rows) {
          const fl = (A.otInvoiced[r.day.date] = { ...(A.otInvoiced[r.day.date] || {}) }); const m = { date: r.day.date };
          if (r.t1Amt && !fl.t1) { fl.t1 = true; m.t1 = true; } if (r.t2Amt && !fl.t2) { fl.t2 = true; m.t2 = true; }
          if (m.t1 || m.t2) rec.otMarked.push(m);
        }
      }
      A.invoices.push(rec);
      await S.store.saveAssignment(A);
      const b = owner?.billing || {}; const n = Number(b.nextInvoiceNo) || 1;
      if (owner && inv.no === `${b.invoicePrefix || ''}${n}`) { try { await S.store.updateUser(owner.id, { billing: { ...b, nextInvoiceNo: n + 1 } }); owner.billing = { ...b, nextInvoiceNo: n + 1 }; } catch (e) { /* not critical */ } }
      return rec;
    };
    let pdfWin = null;
    const done = await modal(`Invoice #${inv.no}`, [
      missing ? h('div.banner', owner?.id === S.user.id ? 'Your FROM address or payment details are empty — fill them in under My profile & invoicing.' : `${owner?.name || 'This person'} hasn't filled in their FROM address or payment details yet (My profile & invoicing).`) : null,
      h('div.grid3', field('Invoice #', f.no), field('Invoice date', f.date), field('Due date', f.due)),
      h('div.grid2', field('PO number', f.po), field('Project code', f.pc)),
      h('div.grid2', field('Bill to', f.billName), field('Bill-to details', f.billLines)),
      h('h3', 'Invoice items'), list,
      h('div.row', h('button.btn.sm', { onclick: () => { inv.items.push({ desc: '', amount: 0, kind: 'other' }); drawItems(); } }, '+ Add line'), h('span.spacer'), h('span.muted', 'TOTAL'), totalEl),
      inv.items.some((i) => i.kind === 'ot') ? h('label.check', markOt, 'Tick this overtime as invoiced on the OT calc') : null,
      field('Important information (payment details)', f.notes, 'Defaults to the text saved in the invoicer\'s profile'),
    ], [{ label: 'Cancel' },
      { label: 'Save & Google Sheet', run: async () => { fin(); const rec = await record(); return { rec, sheet: true }; } },
      { label: 'Save & PDF', primary: true, run: async () => { fin(); pdfWin = window.open('', '_blank'); const rec = await record(); return { rec, pdf: true }; } }], { wide: true });
    if (!done) return;
    toast(`Invoice #${done.rec.no} saved`, 'ok');
    if (done.pdf) { try { openInvoiceWindow(done.rec.snapshot, pdfWin); } catch (e) { fail(e); } }
    renderBody();
    if (done.sheet) await sheetForModule(buildInvoiceExport(done.rec.snapshot));
  }

  renderTabs(); renderBody();
}
/** Read an image file and return a small data URL (max 600×240, under ~300 KB) so it fits on the profile. */
async function shrinkImage(file) {
  if (file.size > 8e6) throw new Error('That image is over 8 MB — pick a smaller file');
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read the file')); r.readAsDataURL(file); });
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That file isn\'t an image we can read')); i.src = url; });
  const k = Math.min(1, 600 / (img.naturalWidth || 600), 240 / (img.naturalHeight || 240));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round((img.naturalWidth || 600) * k)); c.height = Math.max(1, Math.round((img.naturalHeight || 240) * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  let out = c.toDataURL('image/png');
  if (out.length > 300e3) out = c.toDataURL('image/jpeg', 0.85);
  if (out.length > 400e3) throw new Error('That logo is too detailed to store — try a simpler or smaller image');
  return out;
}
async function sheetForModule(build) {
  if (!CONFIG.googleClientId) {
    await modal('Google Sheets export not connected', [h('p', 'To create Google Sheets, add a Google OAuth client ID to js/config.js and switch on the Google Sheets API — the README walks you through it (about 5 minutes).'),
      h('p.muted', 'Everything else works without it, and invoices can always be saved as PDF.')], [{ label: 'OK', primary: true }]);
    return;
  }
  try {
    toast('Creating Google Sheet…');
    const url = await createGoogleSheet(CONFIG.googleClientId, build);
    await modal('Google Sheet created', [h('p', `"${build.title}" is in your Google Drive.`)], [{ label: 'Close' }, { label: 'Open sheet', primary: true, run: () => { window.open(url, '_blank', 'noopener'); } }]);
  } catch (e) { fail(e); }
}

/** Delete an invoice from an assignment and undo what creating it did:
    un-ticks the overtime it marked as invoiced, frees its expenses, and gives the number back
    if it was the most recent one. Refuses if a payment has been recorded against it. */
async function deleteInvoice(a, inv) {
  if ((a.payments || []).some((p) => String(p.invoiceNo) === String(inv.no))) throw new Error(`Invoice #${inv.no} has a payment recorded against it — remove the payment first.`);
  a.invoices = (a.invoices || []).filter((x) => !(x === inv || (x.id && x.id === inv.id) || (!x.id && String(x.no) === String(inv.no))));
  a.otInvoiced = { ...(a.otInvoiced || {}) };
  if (Array.isArray(inv.otMarked)) {
    for (const m of inv.otMarked) { const fl = { ...(a.otInvoiced[m.date] || {}) }; if (m.t1) delete fl.t1; if (m.t2) delete fl.t2; a.otInvoiced[m.date] = fl; }
  } else if (Number(inv.breakdown?.ot) && !a.invoices.some((x) => Number(x.breakdown?.ot))) {
    a.otInvoiced = {}; // older invoice without a record of what it ticked: clear if no other invoice covers overtime
  }
  await S.store.saveAssignment(a);
  let freed = false;
  try {
    const owner = a.userId === S.user.id ? S.user : await S.store.getUser(a.userId);
    const b = owner?.billing || {}; const n = Number(b.nextInvoiceNo) || 1;
    if (n > 1 && String(inv.no) === `${b.invoicePrefix || ''}${n - 1}`) {
      await S.store.updateUser(owner.id, { billing: { ...b, nextInvoiceNo: n - 1 } });
      if (owner.id === S.user.id) S.user.billing = { ...b, nextInvoiceNo: n - 1 };
      freed = true;
    }
  } catch (e) { /* number stays as is */ }
  return { freed };
}
const invStatus = (a, inv) => {
  const pd = (a.payments || []).filter((p) => String(p.invoiceNo) === String(inv.no)).reduce((s, p) => s + num(p.amount), 0);
  return pd >= num(inv.amount) - 0.004 && pd > 0 ? 'paid' : pd > 0 ? 'part' : 'unpaid';
};
const statusChipInv = (st, overdue) => st === 'paid' ? h('span.chip.good', 'Paid') : st === 'part' ? h('span.chip.warn', 'Part paid') : overdue ? h('span.chip.live', 'Overdue') : h('span.chip.dim', 'Unpaid');
async function confirmDeleteInvoice(inv) {
  return confirmBox(`Delete invoice #${inv.no}? Any overtime and expenses on it go back to "not invoiced", and if it's your most recent invoice its number will be used again for the next one. This can't be undone.`, 'Delete invoice', true);
}

// ───────────────────────────── invoice archive
async function pageInvoices(main) {
  const admin = isAdmin();
  const as = await S.store.listAssignments({});
  const users = admin ? await S.store.listUsers() : [S.user];
  const jobs = {};
  if (canManage()) (await S.store.listJobs()).forEach((j) => { jobs[j.id] = j; });
  else for (const a of as) { try { jobs[a.jobId] = jobs[a.jobId] || await S.store.getJob(a.jobId); } catch (e) { /* hidden */ } }
  const today = todayIso();
  const all = as.flatMap((a) => (a.invoices || []).map((inv) => ({ a, inv, job: jobs[a.jobId] || { name: 'Unknown job' }, user: users.find((u) => u.id === a.userId) || { name: a.userName } })))
    .map((r) => ({ ...r, st: invStatus(r.a, r.inv), cur: r.job.currency || 'EUR' }))
    .sort((x, y) => String(y.inv.date || '').localeCompare(String(x.inv.date || '')) || String(y.inv.no).localeCompare(String(x.inv.no), undefined, { numeric: true }));
  head(main, { eyebrow: admin ? 'All crew' : S.user.name, title: 'Invoices', sub: 'Every invoice created. Re-open as PDF or Google Sheet, or delete the ones you don\'t need.' });
  const q = inp('', { placeholder: 'Search number, job, client' + (admin ? ', crew' : '') + '…', style: { maxWidth: '320px' } });
  const stSel = h('select.i', { style: { maxWidth: '170px' } }, [['', 'All statuses'], ['unpaid', 'Unpaid'], ['overdue', 'Overdue'], ['part', 'Part paid'], ['paid', 'Paid']].map(([v, l]) => h('option', { value: v }, l)));
  const crewSel = admin ? h('select.i', { style: { maxWidth: '200px' } }, h('option', { value: '' }, 'All crew'), users.map((u) => h('option', { value: u.id }, u.name))) : null;
  const tilesBox = h('div'), tableBox = h('div');
  const draw = () => {
    const term = q.value.trim().toLowerCase();
    const rows = all.filter((r) => {
      const overdue = r.st !== 'paid' && r.inv.due && r.inv.due < today;
      if (stSel.value === 'overdue' ? !overdue : stSel.value && r.st !== stSel.value) return false;
      if (crewSel && crewSel.value && r.a.userId !== crewSel.value) return false;
      if (term && ![r.inv.no, r.job.name, r.job.billTo?.name, r.user.name, r.job.projectCode].some((x) => String(x || '').toLowerCase().includes(term))) return false;
      return true;
    });
    const paidOf = (r) => (r.a.payments || []).filter((p) => String(p.invoiceNo) === String(r.inv.no)).reduce((s, p) => s + num(p.amount), 0);
    tilesBox.replaceChildren(h('div.tiles',
      tile('Invoices', rows.length, `${rows.filter((r) => r.st === 'paid').length} paid`),
      tile('Invoiced', sumByCur(rows.map((r) => [r.cur, num(r.inv.amount)]))),
      tile('Outstanding', sumByCur(rows.map((r) => [r.cur, num(r.inv.amount) - paidOf(r)])), `${rows.filter((r) => r.st !== 'paid' && r.inv.due && r.inv.due < today).length} overdue`, 'warn')));
    tableBox.replaceChildren(h('div.panel', rows.length ? h('div.tbl-wrap', h('table.t',
      h('thead', h('tr', ['Invoice', 'Date', 'Due', 'Job', admin ? 'Crew' : null, 'Bill to', 'Amount', 'Status', ''].filter((x) => x !== null).map((x) => h('th' + (x === 'Amount' ? '.num' : ''), x)))),
      h('tbody', rows.map((r) => {
        const overdue = r.st !== 'paid' && r.inv.due && r.inv.due < today;
        return h('tr',
          h('td.strong', '#' + r.inv.no), h('td.mono', r.inv.date ? fmtDate(r.inv.date, 'short') : ''), h('td.mono' + (overdue ? '.bad-t' : ''), r.inv.due ? fmtDate(r.inv.due, 'short') : ''),
          h('td', h('a.rowlink', { href: `#/a/${encodeURIComponent(r.a.id)}/money` }, r.job.name)), admin ? h('td', r.user.name || '') : null,
          h('td', r.inv.snapshot?.billTo?.name || r.job.billTo?.name || ''), h('td.num', money(r.inv.amount, r.cur)), h('td', statusChipInv(r.st, overdue)),
          h('td', h('div.row', { style: { justifyContent: 'flex-end', gap: '6px', flexWrap: 'nowrap' } },
            h('button.btn.sm', { onclick: () => { try { openInvoiceWindow(r.inv.snapshot || r.inv); } catch (e) { fail(e); } } }, 'PDF'),
            h('button.btn.sm', { disabled: !r.inv.snapshot, onclick: () => sheetForModule(buildInvoiceExport(r.inv.snapshot)) }, 'Sheet'),
            h('button.btn.sm.ghost.danger', { title: r.st === 'unpaid' ? 'Delete invoice' : 'Has a payment recorded', disabled: r.st !== 'unpaid', onclick: async () => {
              if (!(await confirmDeleteInvoice(r.inv))) return;
              try { const fresh = await S.store.getAssignment(r.a.id); const target = (fresh.invoices || []).find((x) => (r.inv.id && x.id === r.inv.id) || String(x.no) === String(r.inv.no));
                if (!target) throw new Error('That invoice was already removed');
                const { freed } = await deleteInvoice(fresh, target); toast(`Invoice #${r.inv.no} deleted${freed ? ' — number freed for reuse' : ''}`, 'ok'); route();
              } catch (e) { fail(e); } } }, 'Delete'))));
      }))))
      : h('div.empty.big', all.length ? 'No invoices match.' : 'No invoices yet. Generate one from a timesheet.')));
  };
  [q, stSel, crewSel].filter(Boolean).forEach((el) => el.addEventListener('input', draw));
  main.append(h('div.row', { style: { marginBottom: '14px' } }, q, stSel, crewSel), tilesBox, tableBox);
  draw();
}

/** Import days/times from a spreadsheet into one timesheet, or into several on a job (matched by a crew-name column). */
async function importTimes({ job, targets, single }) {
  let sheets = null, sheetIdx = 0, headerRow = -1, map = {}, mode = 'merge', target = single ? targets[0].a.id : 'byName', fileName = '';
  const body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } });
  const fileInput = h('input', { type: 'file', accept: '.xlsx,.xlsm,.csv,.tsv,.txt', style: { display: 'none' }, onchange: async () => {
    const f = fileInput.files[0]; if (!f) return;
    try {
      sheets = (await readSpreadsheet(f)).filter((s) => s.rows.length);
      if (!sheets.length) throw new Error('That file has no rows');
      fileName = f.name;
      // pick the first sheet that has a recognisable header (e.g. "Main Time Sheet" in your tracker)
      sheetIdx = Math.max(0, sheets.findIndex((sh) => detect(sh.rows).headerRow >= 0));
      redetect(); draw();
    } catch (e) { fail(e); }
  } });
  const redetect = () => { const d = detect(sheets[sheetIdx].rows); headerRow = d.headerRow; map = { ...d.map }; if (!single) target = map.crew !== undefined ? 'byName' : 'all'; };
  const people = targets.map((t) => ({ id: t.a.id, name: t.user?.name || t.a.userName || '', email: t.user?.email || '' }));
  const plan = () => {
    const rows = sheets[sheetIdx].rows; if (headerRow < 0) return null;
    const { days, skipped } = rowsToDays(rows, headerRow, map);
    const per = {}; const unmatched = new Set();
    for (const d of days) {
      let ids;
      if (single) ids = [targets[0].a.id];
      else if (target === 'all') ids = targets.map((t) => t.a.id);
      else if (target === 'byName') { const m = matchCrew(d.crew, people); if (!m) { unmatched.add(d.crew || '(blank name)'); continue; } ids = [m.id]; }
      else ids = [target];
      for (const id of ids) (per[id] = per[id] || []).push(d);
    }
    const results = targets.filter((t) => per[t.a.id]).map((t) => ({ t, ...mergeDays(t.a.days || [], per[t.a.id], mode), incoming: per[t.a.id] }));
    return { days, skipped, unmatched: [...unmatched], results };
  };
  const draw = () => {
    if (!sheets) {
      body.replaceChildren(
        h('p', { style: { margin: 0 } }, single ? 'Bring in days and times from a spreadsheet, for example a timesheet started in Excel or Google Sheets.' : 'Bring in days and times for the crew on this job from one spreadsheet. Add a column with each person\'s name to fill several timesheets at once.'),
        h('div.banner.info', 'Works with .xlsx and .csv files. For a Google Sheet, use File → Download → Microsoft Excel (.xlsx). Your own tracker layout (Date, Start, Finish, Type of day) is recognised automatically.'),
        h('div', h('button.btn.primary', { onclick: () => fileInput.click() }, 'Choose file…'), fileInput));
      return;
    }
    const rows = sheets[sheetIdx].rows;
    const width = Math.max(0, ...rows.slice(0, 60).map((r) => r.length));
    const colName = (c) => { const hdr = headerRow >= 0 ? String(rows[headerRow]?.[c] ?? '').trim() : ''; let L = ''; let n = c + 1; while (n) { L = String.fromCharCode(65 + ((n - 1) % 26)) + L; n = Math.floor((n - 1) / 26); } return hdr ? `${L} · ${hdr}` : `Column ${L}`; };
    const fieldSel = (k) => h('select.i', { onchange: (e) => { map[k] = e.target.value === '' ? undefined : +e.target.value; draw(); } },
      h('option', { value: '' }, '— not in sheet —'), Array.from({ length: width }, (_, c) => h('option', { value: c, selected: map[k] === c }, colName(c))));
    const headerSel = h('select.i', { onchange: (e) => { headerRow = +e.target.value; map = { ...detectFromRow(rows, headerRow) }; draw(); } },
      h('option', { value: -1, selected: headerRow < 0 }, 'Pick the row with the column titles…'),
      rows.slice(0, 25).map((r, i) => h('option', { value: i, selected: i === headerRow }, `Row ${i + 1}: ${(r || []).filter((v) => v !== '' && v !== undefined).slice(0, 5).join(' | ').slice(0, 70)}`)));
    const pl = plan();
    const targetSel = single ? null : h('select.i', { onchange: (e) => { target = e.target.value; draw(); } },
      map.crew !== undefined ? h('option', { value: 'byName', selected: target === 'byName' }, 'Match each row to crew by the name column') : null,
      h('option', { value: 'all', selected: target === 'all' }, 'Everyone on this job (same days and times)'),
      targets.map((t) => h('option', { value: t.a.id, selected: target === t.a.id }, `Only ${t.user?.name || t.a.userName}`)));
    const fieldsGrid = h('div.grid3', ['date', 'start', 'finish', 'type', 'notes', 'ot', ...(single ? [] : ['crew'])].map((k) => field(FIELD_LABELS[k] + (k === 'date' ? ' *' : ''), fieldSel(k))));
    let preview = null, summary = null;
    if (!pl) summary = h('div.banner', 'I couldn\'t find a header row with a Date column. Pick the row with the column titles above.');
    else if (!pl.days.length) summary = h('div.banner', 'No rows with a readable date were found under that header. Check the Date column choice.');
    else {
      const add = pl.results.reduce((s, r) => s + r.added, 0), upd = pl.results.reduce((s, r) => s + r.updated, 0), same = pl.results.reduce((s, r) => s + r.same, 0);
      summary = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
        h('div.row', h('span.chip.good', `${add} new day${add === 1 ? '' : 's'}`), h('span.chip.info', `${upd} updated`), same ? h('span.chip.dim', `${same} unchanged`) : null,
          pl.skipped.length ? h('span.chip.warn', `${pl.skipped.length} row${pl.skipped.length === 1 ? '' : 's'} skipped`) : null,
          !single ? h('span.muted.small', `→ ${pl.results.length} timesheet${pl.results.length === 1 ? '' : 's'}: ${pl.results.map((r) => r.t.user?.name || r.t.a.userName).join(', ')}`) : null),
        pl.unmatched.length ? h('div.banner', `No crew member on this job matches: ${pl.unmatched.join(', ')}. Those rows will be left out. Add them to the job first, or fix the names in the sheet.`) : null,
        pl.skipped.length ? h('details', h('summary.muted.small', { style: { cursor: 'pointer' } }, 'Show skipped rows'), h('div.small.muted', pl.skipped.slice(0, 40).map((x) => h('div', `Row ${x.row}: ${x.reason}`)))) : null);
      const shown = pl.days.slice(0, 80);
      preview = h('div.tbl-wrap', { style: { maxHeight: '280px', overflow: 'auto' } }, h('table.t', h('thead', h('tr', ['Date', single ? null : 'Crew', 'Type', 'Start', 'Finish', 'Hours', 'Notes'].filter((x) => x !== null).map((x) => h('th', x)))),
        h('tbody', shown.map((d) => { const mins = dayMinutes(d); return h('tr' + (d.type === 'Travel' || d.type === 'Dark' ? '.travel' : ''),
          h('td.mono', fmtDate(d.date, 'short')), single ? null : h('td', target === 'all' ? 'Everyone' : target !== 'byName' ? (people.find((x) => x.id === target)?.name || '') : (matchCrew(d.crew, people) ? d.crew : h('span.warn-t', `${d.crew || '(blank)'} — no match`))), h('td', d.type || h('span.muted', 'keep / Live')),
          h('td.mono', d.start || '—'), h('td.mono', d.finish || '—'), h('td.num', mins === null ? '' : fmtHours(mins)), h('td.small', d.notes || '')); }))));
    }
    body.replaceChildren(...[
      h('div.row', h('span.strong', fileName), h('button.btn.sm.ghost', { onclick: () => fileInput.click() }, 'Choose a different file'), fileInput),
      sheets.length > 1 ? field('Sheet', h('select.i', { onchange: (e) => { sheetIdx = +e.target.value; redetect(); draw(); } }, sheets.map((sh, i) => h('option', { value: i, selected: i === sheetIdx }, sh.name)))) : null,
      field('Header row', headerSel), fieldsGrid,
      single ? null : field('Apply to', targetSel),
      field('How to combine', h('select.i', { onchange: (e) => { mode = e.target.value; draw(); } },
        h('option', { value: 'merge', selected: mode === 'merge' }, 'Update matching dates and add new ones (keep the rest)'),
        h('option', { value: 'replace', selected: mode === 'replace' }, 'Replace all days with the sheet\'s days'))),
      summary, preview].filter(Boolean));
  };
  draw();
  return modal(single ? 'Import times' : `Import times · ${job.name}`, body, [{ label: 'Cancel' }, {
    label: 'Import', primary: true, run: async () => {
      const pl = sheets && plan();
      if (!pl || !pl.results.length) throw new Error(sheets ? 'Nothing to import yet — check the columns above' : 'Choose a file first');
      if (mode === 'replace' && !(await confirmBox(`Replace all days on ${pl.results.length} timesheet${pl.results.length === 1 ? '' : 's'} with the ones from the sheet? Days not in the sheet will be removed.`, 'Replace', true))) return false;
      for (const r of pl.results) { const fresh = (await S.store.getAssignment(r.t.a.id)) || r.t.a; const merged = mergeDays(fresh.days || [], r.incoming, mode); await S.store.saveAssignment({ ...fresh, days: merged.days }); }
      toast(`Imported into ${pl.results.length} timesheet${pl.results.length === 1 ? '' : 's'}`, 'ok');
      return true;
    },
  }], { wide: true });
}
function detectFromRow(rows, r) { const d = detect([rows[r] || []]); return d.headerRow === 0 ? d.map : {}; }

function kv(pairs) { return h('table.t', { style: { fontSize: '14px' } }, h('tbody', pairs.map(([k, v]) => h('tr', h('td.muted', k), h('td.num', v))))); }

// ───────────────────────────── admin: users
async function pageUsers(main) {
  const users = await S.store.listUsers();
  head(main, { eyebrow: 'Admin', title: 'Users', sub: 'Everyone who can sign in. Crew only ever see their own timesheets.', actions: [h('button.btn.primary', { onclick: newUser }, '+ New user')] });
  main.append(h('div.panel', h('div.tbl-wrap', h('table.t', h('thead', h('tr', ['Name', 'Username', 'Email', 'Role', 'Status', ''].map((x) => h('th', x)))),
    h('tbody', users.map((u) => {
      const role = h('select.i', { style: { width: '110px' }, disabled: u.id === S.user.id, onchange: async () => { try { await S.store.updateUser(u.id, { role: role.value }); toast('Role updated', 'ok'); } catch (e) { fail(e); } } },
        ['crew', 'solo', 'admin'].map((r) => h('option', { value: r, selected: r === u.role }, ROLE_LABEL[r])));
      return h('tr', h('td.strong', u.name || '—'),
        h('td', h('div.row', { style: { gap: '6px', flexWrap: 'nowrap' } }, u.username ? h('span.mono', u.username) : h('span.muted', '—'), h('button.btn.sm.ghost', { title: 'Change username', onclick: () => editUsername(u) }, '✎'))),
        h('td.mono', u.email), h('td', role),
        h('td', u.active === false ? h('span.chip.dim', 'Disabled') : u.mustChangePassword ? h('span.chip.warn', 'Not signed in yet') : h('span.chip.good', 'Active')),
        h('td', h('div.row', { style: { justifyContent: 'flex-end', gap: '6px', flexWrap: 'nowrap' } },
          u.id !== S.user.id ? h('button.btn.sm', { title: 'Set a new temporary password and email it to them', onclick: () => resetLogin(u) }, 'Reset login') : null,
          u.id !== S.user.id ? h('button.btn.sm' + (u.active === false ? '' : '.danger'), { onclick: async () => { try { await S.store.updateUser(u.id, { active: u.active === false }); route(); } catch (e) { fail(e); } } }, u.active === false ? 'Enable' : 'Disable') : null,
          u.id !== S.user.id ? h('button.btn.sm.ghost.danger', { title: 'Delete this person and their login for good', onclick: () => deleteUserFlow(u) }, 'Delete') : null)));
    }))))),
  h('p.hint', 'Crew work on the jobs you give them. Individuals run their own jobs, timesheets and invoices, which are private to them: they don\'t appear on your Jobs page and you can\'t open them. Switching someone between Crew and Individual doesn\'t move their existing timesheets.'),
  h('p.hint', 'People sign in with their username or email. "Not signed in yet" means they haven\'t replaced their temporary password. Disable stops someone signing in but keeps everything, and can be undone. Delete removes their login for good.'));

  async function newUser() {
    const name = inp(''), email = inp('', { type: 'email' }), uname = inp('', { autocapitalize: 'none', spellcheck: 'false' });
    const pw = inp(tempPassword(), { style: { fontFamily: 'var(--mono)' } });
    const role = h('select.i', ['crew', 'solo', 'admin'].map((r) => h('option', { value: r }, ROLE_LABEL[r])));
    name.addEventListener('input', () => { if (!uname.dataset.touched) uname.value = suggestUsername(name.value); });
    uname.addEventListener('input', () => { uname.dataset.touched = '1'; });
    const res = await modal('New user', [
      h('div.grid2', field('Name', name), field('Email', email, 'Their login details are emailed here')),
      h('div.grid2', field('Username', uname, 'Letters, numbers, dots, dashes — 3 to 30 characters'), field('Role', role, 'Individual = runs their own private jobs')),
      field('Temporary password', h('div.row', { style: { flexWrap: 'nowrap' } }, pw, h('button.btn.sm', { type: 'button', onclick: () => { pw.value = tempPassword(); } }, 'Generate')), 'They\'ll be made to change it the first time they sign in'),
    ], [{ label: 'Cancel' }, { label: 'Create user', primary: true, run: async () => {
      if (!name.value.trim()) throw new Error('Enter their name');
      if (!/.+@.+\..+/.test(email.value)) throw new Error('Enter a valid email');
      const u = cleanUsername(uname.value); if (!u) throw new Error('Choose a username: letters, numbers, dots, dashes or underscores, 3–30 characters');
      if (pw.value.length < 8) throw new Error('Make the temporary password at least 8 characters');
      if (await S.store.usernameTaken(u)) throw new Error(`The username "${u}" is already taken`);
      const r = await S.store.createUser({ name: name.value.trim(), email: email.value.trim(), role: role.value, username: u, password: pw.value });
      return { ...r, user: { name: name.value.trim(), email: email.value.trim() }, username: u, password: pw.value };
    } }], { wide: true });
    if (res) { await showLoginDetails(res); route(); }
  }
  async function resetLogin(u) {
    const live = S.store.mode !== 'demo';
    if (live && !CONFIG.adminApi) {
      const sent = await modal(`Reset ${u.name}'s login`, [
        h('p', { style: { margin: 0 } }, 'Setting a new temporary password needs the small admin helper (a free Cloudflare Worker) that isn\'t connected yet. See worker/README.md in the repo.'),
        h('p.muted', { style: { margin: 0 } }, 'In the meantime you can email them Firebase\'s own reset link so they can choose a new password themselves.'),
      ], [{ label: 'Cancel' }, { label: 'Email reset link', primary: true, run: async () => { await S.store.resetPassword(u.email); return true; } }]);
      if (sent) toast(`Reset link sent to ${u.email}`, 'ok');
      return;
    }
    const pw = inp(tempPassword(), { style: { fontFamily: 'var(--mono)' } });
    const res = await modal(`Reset ${u.name}'s login`, [
      h('p', { style: { margin: 0 } }, `This sets a new temporary password for ${u.name}${u.username ? ` (username ${u.username})` : ''} and signs them out everywhere. They'll have to choose their own password when they next sign in.`),
      field('New temporary password', h('div.row', { style: { flexWrap: 'nowrap' } }, pw, h('button.btn.sm', { type: 'button', onclick: () => { pw.value = tempPassword(); } }, 'Generate'))),
    ], [{ label: 'Cancel' }, { label: 'Reset login', primary: true, danger: false, run: async () => {
      if (pw.value.length < 8) throw new Error('Make the temporary password at least 8 characters');
      await S.store.resetUserPassword(u.id, pw.value, CONFIG.adminApi);
      return { user: u, username: u.username, password: pw.value, reset: true };
    } }], { wide: true });
    if (res) { await showLoginDetails(res); route(); }
  }
  async function deleteUserFlow(u) {
    if (u.role === 'admin') { toast(`${u.name} is an admin. Change their role to Crew first, then delete them.`, 'err'); return; }
    if (S.store.mode !== 'demo' && !CONFIG.adminApi) { toast('Deleting users needs the admin helper — see worker/README.md.', 'err'); return; }
    let shared = [];
    try { shared = await S.store.listAssignments({ userId: u.id }); } catch (e) { /* ignore */ }
    const n = shared.length;
    const alsoTs = h('input', { type: 'checkbox' });
    const confirmName = inp('', { placeholder: u.name, autocomplete: 'off' });
    const res = await modal(`Delete ${u.name}?`, [
      h('p', { style: { margin: 0 } }, `This permanently deletes ${u.name}'s login${u.username ? ` (username ${u.username})` : ''} and profile, including their invoice details. They won't be able to sign in again, and this can't be undone. If you might want them back, use Disable instead.`),
      u.role === 'solo' ? h('p.muted', { style: { margin: 0 } }, 'They\'re an Individual, so their private jobs, timesheets and clients are deleted too.') : null,
      n ? h('label.check', alsoTs, `Also delete their ${n} timesheet${n === 1 ? '' : 's'} on shared jobs, with the invoices and payments recorded on ${n === 1 ? 'it' : 'them'}`) : null,
      n ? h('p.hint', { style: { margin: 0 } }, 'Leave this unticked to keep their timesheets on your jobs (under their name) for your records.') : null,
      field(`Type their name to confirm`, confirmName),
    ], [{ label: 'Cancel' }, { label: 'Delete for good', primary: true, danger: true, run: async () => {
      if (confirmName.value.trim().toLowerCase() !== String(u.name || '').trim().toLowerCase()) throw new Error(`Type "${u.name}" to confirm`);
      return S.store.deleteUser(u.id, { deleteTimesheets: alsoTs.checked }, CONFIG.adminApi);
    } }], { wide: true });
    if (res) { toast(`${u.name} deleted${res.timesheets ? ` with ${res.timesheets} timesheet${res.timesheets === 1 ? '' : 's'}` : ''}`, 'ok'); route(); }
  }
  async function editUsername(u) {
    const uname = inp(u.username || suggestUsername(u.name), { autocapitalize: 'none', spellcheck: 'false' });
    const ok = await modal(`Username for ${u.name}`, [field('Username', uname, 'Letters, numbers, dots, dashes or underscores, 3–30 characters. Leave empty to remove.')],
      [{ label: 'Cancel' }, { label: 'Save', primary: true, run: async () => {
        const v = uname.value.trim() ? cleanUsername(uname.value) : '';
        if (uname.value.trim() && !v) throw new Error('That username isn\'t allowed — use letters, numbers, dots, dashes or underscores (3–30)');
        await S.store.setUsername(u.id, v, u.email); return true;
      } }]);
    if (ok) { toast('Username saved', 'ok'); route(); }
  }
}

// ───────────────────────────── admin: clients
async function pageClients(main) {
  const cl = await S.store.listClients();
  head(main, { eyebrow: isSolo() ? S.user.name : 'Admin', title: 'Clients', sub: isSolo() ? 'Your saved bill-to details, for filling in new jobs quickly. Private to you.' : 'Saved bill-to details, for filling in new jobs quickly.', actions: [h('button.btn.primary', { onclick: () => edit() }, '+ New client')] });
  main.append(h('div.panel', cl.length ? h('div.tbl-wrap', h('table.t', h('thead', h('tr', h('th', 'Client'), h('th', 'Details'), h('th'))),
    h('tbody', cl.map((c) => h('tr', h('td.strong', c.name), h('td.pre.small', c.lines || ''), h('td', h('div.row', { style: { justifyContent: 'flex-end', gap: '6px' } },
      h('button.btn.sm', { onclick: () => edit(c) }, 'Edit'), h('button.btn.sm.ghost.danger', { onclick: async () => { if (await confirmBox(`Delete ${c.name}?`, 'Delete', true)) { await S.store.deleteClient(c.id); route(); } } }, '✕')))))))) : h('div.empty', 'No saved clients.')));
  async function edit(c) {
    const name = inp(c?.name), lines = h('textarea.i', { placeholder: 'Company reg. nr.\nStreet\nPostcode City\nCountry' }, c?.lines || '');
    const ok = await modal(c ? 'Edit client' : 'New client', [field('Name', name), field('Address & details', lines)], [{ label: 'Cancel' }, { label: 'Save', primary: true, run: async () => { if (!name.value.trim()) throw new Error('Enter a name'); return S.store.saveClient({ ...(c || {}), name: name.value.trim(), lines: lines.value.trim() }); } }]);
    if (ok) route();
  }
}

// ───────────────────────────── admin: settings
// ───────────────────────────── live jobs sheet: refresh soon after an admin changes jobs or timesheets
let sheetTimer = null;
function watchForSheetSync() {
  for (const m of ['saveJob', 'deleteJob', 'saveAssignment', 'deleteAssignment']) {
    const orig = S.store[m]; if (typeof orig !== 'function') continue;
    S.store[m] = async function (...args) { const r = await orig.apply(this, args); queueSheetSync(); return r; };
  }
}
function queueSheetSync() {
  if (!isAdmin() || !S.settings?.jobsSheetId || !S.store.jobsSheet || !CONFIG.adminApi) return;
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(() => S.store.jobsSheet('sync', {}, CONFIG.adminApi).catch((e) => console.warn('Jobs sheet sync:', e.message)), 4000);
}
function sheetPanel() {
  const id = S.settings?.jobsSheetId, live = S.store.mode !== 'demo' && !!S.store.jobsSheet;
  const url = id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : '';
  const synced = S.settings?.jobsSheetSyncedAt ? new Date(S.settings.jobsSheetSyncedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const busy = (btn, fn) => async () => { btn.disabled = true; try { await fn(); } catch (e) { fail(e); } btn.disabled = false; };
  const refresh = async () => { S.settings = await S.store.getSettings(); route(); };
  const body = [h('p.muted', { style: { marginTop: 0 } }, 'A Google Sheet listing every job with its client, role, dates, crew, days worked and total time. It updates a few seconds after any change here, and every 10 minutes for hours logged by crew.')];
  if (!live) body.push(h('p.muted', 'Not available in demo mode.'));
  else if (id) {
    const syncBtn = h('button.btn.primary', 'Update now'); syncBtn.onclick = busy(syncBtn, async () => { const r = await S.store.jobsSheet('sync', {}, CONFIG.adminApi); toast(`Jobs sheet updated (${r.jobs} jobs)`, 'ok'); await refresh(); });
    const unlinkBtn = h('button.btn.ghost.danger', 'Stop updating'); unlinkBtn.onclick = busy(unlinkBtn, async () => { if (!(await confirmBox('Stop updating the jobs sheet? The sheet itself is kept in your Google Drive.', 'Stop', true))) return; await S.store.jobsSheet('unlink', {}, CONFIG.adminApi); toast('Jobs sheet unlinked'); await refresh(); });
    body.push(h('p', 'Linked: ', h('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open the jobs sheet ↗'), synced ? h('span.muted', ` · last updated ${synced}`) : null),
      h('div.row', syncBtn, unlinkBtn));
  } else {
    const createBtn = h('button.btn.primary', 'Create the jobs sheet');
    createBtn.onclick = busy(createBtn, async () => {
      const { serviceEmail } = await S.store.jobsSheet('info', {}, CONFIG.adminApi);
      const ss = await createLiveJobsSheet(CONFIG.googleClientId, serviceEmail);
      const r = await S.store.jobsSheet('connect', { sheet: ss.id }, CONFIG.adminApi);
      toast(`Jobs sheet created with ${r.jobs} jobs`, 'ok'); window.open(r.url || ss.url, '_blank', 'noopener'); await refresh();
    });
    const link = inp('', { placeholder: 'https://docs.google.com/spreadsheets/d/…' });
    const useBtn = h('button.btn', 'Use this sheet');
    const infoLine = h('span.hint', 'Share it with the admin helper as Editor first.');
    useBtn.onclick = busy(useBtn, async () => { const r = await S.store.jobsSheet('connect', { sheet: link.value }, CONFIG.adminApi); toast(`Jobs sheet linked (${r.jobs} jobs)`, 'ok'); await refresh(); });
    S.store.jobsSheet('info', {}, CONFIG.adminApi).then((r) => { infoLine.textContent = `Share it with ${r.serviceEmail} as Editor first. It gets a "Jobs" tab; other tabs are left alone.`; }).catch(() => {});
    body.push(h('div.row', createBtn, h('span.muted', 'Makes it in your Google Drive and connects it.')),
      h('details', { style: { marginTop: '12px' } }, h('summary', 'Or use a sheet you already have'), h('div.row', { style: { marginTop: '8px', alignItems: 'flex-end' } }, h('label.f', { style: { flex: 1 } }, 'Google Sheet link', link, infoLine), useBtn)));
  }
  return h('div.panel', h('div.panel-h', h('h3', 'Live jobs sheet')), ...body);
}

async function pageSettings(main) {
  const st = clone(S.settings) || {};
  const rules = { ...defaultRules(), ...(st.defaultRules || {}) };
  const f = { company: inp(st.company || 'AB LIVE'), tagline: inp(st.tagline || 'Timesheets'), home: h('select.i', curOpts(st.homeCurrency || 'GBP')), rate: inp(st.defaultDayRate || 450, { type: 'number' }), fx: inp(st.defaultFx || 0.84, { type: 'number', step: '0.00001' }) };
  const r = {}; for (const k of Object.keys(rules)) r[k] = k === 'otRounding' ? h('select.i', ['up', 'half', 'quarter', 'nearest', 'exact', 'down'].map((m) => h('option', { value: m, selected: rules[k] === m }, m))) : inp(rules[k], { type: 'number', step: '0.01' });
  head(main, { eyebrow: 'Admin', title: 'Settings', actions: [h('button.btn.primary', { onclick: save }, 'Save settings')] });
  main.append(
    h('div.panel', h('div.panel-h', h('h3', 'Branding')), h('div.grid2', field('Company name', f.company, 'Ending in LIVE gives you the red LIVE tag'), field('Tagline', f.tagline))),
    h('div.panel', h('div.panel-h', h('h3', 'Defaults for new crew bookings')), h('div.grid3', field('Day rate', f.rate), field('Convert to currency', f.home), field('Default exchange rate', f.fx)),
      h('div.grid3', { style: { marginTop: '14px' } }, field('OT starts after (hrs)', r.otThreshold), field('Hourly base ÷', r.otBaseHours), field('Rounding', r.otRounding), field('First tier (hrs)', r.tier1Hours), field('First tier ×', r.tier1Mult), field('After tier ×', r.tier2Mult))),
    sheetPanel(),
    h('div.panel', h('div.panel-h', h('h3', 'System')),
      h('p', 'Data store: ', h('span.strong', S.store.mode === 'demo' ? 'Demo (this browser only)' : 'Firebase (shared, live)')),
      h('p', 'Google Sheets export: ', h('span.strong', CONFIG.googleClientId ? 'Connected' : 'Not set up — see README')),
      S.store.mode === 'demo' ? h('button.btn.danger', { onclick: async () => { if (await confirmBox('Wipe all demo data and restore the sample job?', 'Reset demo', true)) { await S.store.resetDemo(); location.hash = ''; location.reload(); } } }, 'Reset demo data') : null));
  async function save() {
    try {
      const dr = {}; for (const k of Object.keys(r)) dr[k] = k === 'otRounding' ? r[k].value : num(r[k].value);
      const next = { company: f.company.value.trim() || 'AB LIVE', tagline: f.tagline.value.trim(), homeCurrency: f.home.value, defaultDayRate: num(f.rate.value), defaultFx: num(f.fx.value), defaultRules: dr };
      await S.store.saveSettings(next); S.settings = { ...S.settings, ...next }; toast('Settings saved', 'ok'); route();
    } catch (e) { fail(e); }
  }
}

// ───────────────────────────── profile & invoicing details
async function pageProfile(main) {
  const me = (await S.store.getUser(S.user.id)) || S.user;
  const b = { homeCurrency: 'GBP', nextInvoiceNo: 1, paymentTermsDays: 30, ...(me.billing || {}) };
  const f = {
    name: inp(me.name), legal: inp(b.legalName, { placeholder: 'Name as it appears on invoices' }), lines: h('textarea.i', { placeholder: 'Street\nTown\nPostcode' }, b.lines || ''),
    phone: inp(b.phone), email: inp(b.email, { type: 'email' }), home: h('select.i', curOpts(b.homeCurrency)), prefix: inp(b.invoicePrefix, { placeholder: 'optional, e.g. AB-' }),
    next: inp(b.nextInvoiceNo, { type: 'number', min: '1' }), terms: inp(b.paymentTermsDays, { type: 'number', min: '0' }), logo: inp(/^data:/.test(b.logoUrl || '') ? '' : b.logoUrl, { placeholder: 'https://… (PNG or JPG)' }),
    notes: h('textarea.i', { style: { minHeight: '230px' }, placeholder: 'Important Information\n\nPlease pay by bank transfer in stated currency on this invoice. The details are below:\n\nBank Transfer:\nName:\nSort Code:\nAccount Number:\nIBAN:\nSWIFT:\n\nThank you' }, b.notes || ''),
  };
  const pw1 = inp('', { type: 'password', autocomplete: 'new-password' }), pw2 = inp('', { type: 'password', autocomplete: 'new-password' });
  head(main, { eyebrow: me.email, title: 'My profile & invoicing', sub: 'These details fill the FROM side and the payment box of your invoices. Only you and admins can see them.', actions: [h('button.btn.primary', { onclick: save }, 'Save')] });
  main.append(
    h('div.panel', h('div.panel-h', h('h3', 'You')), h('div.grid2', field('Display name', f.name), field('Name on invoices', f.legal)),
      h('div.grid2', { style: { marginTop: '14px' } }, field('Username', inp(me.username || '—', { readonly: true }), 'Ask an admin to change it'), field('Email', inp(me.email, { readonly: true })))),
    h('div.panel', h('div.panel-h', h('h3', 'Invoice FROM')), h('div.grid2', field('Address', f.lines), h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } }, field('Phone', f.phone), field('Email (optional)', f.email))),
      logoPanel()),
    h('div.panel', h('div.panel-h', h('h3', 'Numbering & terms')), h('div.grid3', field('Invoice prefix', f.prefix), field('Next invoice number', f.next), field('Payment terms (days)', f.terms)),
      h('div', { style: { marginTop: '14px' } }, field('Convert totals to', f.home))),
    h('div.panel', h('div.panel-h', h('h3', 'Important information box')), field('Shown at the bottom of every invoice — put your bank transfer details here', f.notes)),
    h('div.panel', h('div.panel-h', h('h3', 'Change password')), h('div.grid3', field('New password', pw1), field('Repeat', pw2), h('div', { style: { alignSelf: 'end' } },
      h('button.btn', { onclick: async () => { try { if (pw1.value.length < 6) throw new Error('Use at least 6 characters'); if (pw1.value !== pw2.value) throw new Error('Passwords don\'t match'); await S.store.changePassword(pw1.value); pw1.value = pw2.value = ''; toast('Password changed', 'ok'); } catch (e) { fail(e); } } }, 'Change password')))));
  function logoPanel() {
    const prev = h('div', { style: { width: '220px', height: '90px', borderRadius: '8px', border: '1px dashed var(--line2)', display: 'grid', placeItems: 'center', background: '#fff', overflow: 'hidden' } });
    const show = () => { const src = b.logoUrl || ''; prev.replaceChildren(src ? h('img', { src, alt: 'Logo', style: { maxWidth: '200px', maxHeight: '76px', objectFit: 'contain' } }) : h('span', { style: { color: '#888', fontSize: '13px' } }, 'No logo')); };
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/svg+xml,image/webp', style: { display: 'none' }, onchange: async () => {
      const fl = file.files[0]; if (!fl) return;
      try { b.logoUrl = await shrinkImage(fl); f.logo.value = ''; show(); toast('Logo ready — press Save', 'ok'); } catch (e) { fail(e); }
    } });
    f.logo.addEventListener('input', () => { b.logoUrl = f.logo.value.trim(); show(); });
    show();
    return h('div', { style: { marginTop: '14px' } }, h('label.f', 'Logo'),
      h('div.row', { style: { marginTop: '6px', alignItems: 'flex-start', gap: '16px' } }, prev,
        h('div', { style: { flex: 1, minWidth: '240px', display: 'flex', flexDirection: 'column', gap: '8px' } },
          h('div.row', h('button.btn.sm', { onclick: () => file.click() }, 'Upload logo'), h('button.btn.sm.ghost', { onclick: () => { b.logoUrl = ''; f.logo.value = ''; show(); } }, 'Remove'), file),
          field('…or link to an image', f.logo),
          h('span.hint', 'Shows at the top of your invoices and hours reports. An uploaded logo appears on PDFs; for it to also appear in Google Sheets invoices, use a public image link instead.'))));
  }
  async function save() {
    try {
      const billing = { ...b, legalName: f.legal.value.trim(), lines: f.lines.value.trim(), phone: f.phone.value.trim(), email: f.email.value.trim(), homeCurrency: f.home.value,
        invoicePrefix: f.prefix.value.trim(), nextInvoiceNo: Math.max(1, Math.floor(num(f.next.value)) || 1), paymentTermsDays: Math.max(0, Math.floor(num(f.terms.value))), logoUrl: f.logo.value.trim() || (/^data:/.test(b.logoUrl || '') ? b.logoUrl : ''), notes: f.notes.value };
      await S.store.updateUser(me.id, { name: f.name.value.trim() || me.name, billing });
      S.user = { ...S.user, name: f.name.value.trim() || me.name, billing };
      toast('Profile saved', 'ok'); route();
    } catch (e) { fail(e); }
  }
}

boot();
