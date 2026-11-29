/* Demo store — keeps everything in this browser's localStorage.
   Same interface as store-firebase.js so the app can run with no backend configured. */
const KEY = 'ablive-ts-demo-v2';
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s) return s; } catch (e) { /* ignore */ }
  return null;
}
function save(db) { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* storage full / blocked */ } }
const clone = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

function seed() {
  const admin = { id: 'demo-admin', email: 'admin@demo.local', username: 'admin', name: 'Demo Admin', role: 'admin', active: true, password: 'demo1234',
    billing: { legalName: 'Demo Admin', lines: 'AB LIVE\nBristol\nUnited Kingdom', phone: '+44 0000 000000', email: 'admin@demo.local',
      notes: 'Important Information\n\nPlease pay by bank transfer in the stated currency.\n\nBank Transfer:\nName: Demo Admin\nSort Code: 00-00-00\nAccount Number: 00000000\n\nThank you', invoicePrefix: '', nextInvoiceNo: 261, homeCurrency: 'GBP' } };
  const crew = { id: 'demo-crew', email: 'crew@demo.local', username: 'sam', name: 'Sam Crew', role: 'crew', active: true, password: 'demo1234',
    billing: { legalName: 'Sam Crew', lines: '1 Example Street\nBristol\nBS1 1AA', phone: '+44 0000 111111', email: 'crew@demo.local',
      notes: 'Important Information\n\nPlease pay by bank transfer in the stated currency.\n\nBank details: (add yours in My profile)\n\nThank you', invoicePrefix: 'SC-', nextInvoiceNo: 1, homeCurrency: 'GBP' } };
  const solo = { id: 'demo-solo', email: 'solo@demo.local', username: 'jo', name: 'Jo Solo', role: 'solo', active: true, password: 'demo1234',
    billing: { legalName: 'Jo Solo', lines: '2 Example Road\nBristol\nBS2 2BB', email: 'solo@demo.local', notes: 'Please pay by bank transfer.\n\nThank you', invoicePrefix: 'JS-', nextInvoiceNo: 1, homeCurrency: 'GBP' } };
  const job = { id: 'job-demo', name: 'Demo Esports Stockholm', role: 'Broadcast Engineer', status: 'live', currency: 'EUR', location: 'Stockholm',
    start: '2026-11-21', end: '2026-11-30', projectCode: 'DEMO-001', po: '',
    billTo: { name: 'Demo Events AB', lines: 'Company reg. nr.: 000000-0000\nExample Street 1\nSE-111 11 Stockholm\nCountry: Sweden' },
    createdAt: Date.now() };
  const D = (date, type, start = '', finish = '', extra = {}) => ({ date, type, start, finish, ...extra });
  const days = [D('2026-11-21', 'Travel'), D('2026-11-22', 'Setup', '9:00', '19:00'), D('2026-11-23', 'Setup', '9:00', '21:46'),
    D('2026-11-24', 'Rehearsal', '9:00', '21:52'), D('2026-11-25', 'Rehearsal', '8:00', '22:13'), D('2026-11-26', 'Rehearsal', '9:00', '20:57'),
    D('2026-11-27', 'Live', '8:30', '', { otOverride: 5 }), D('2026-11-28', 'Live'), D('2026-11-29', 'Live'), D('2026-11-30', 'Travel')];
  const mk = (u, rate) => ({ id: `${job.id}_${u.id}`, jobId: job.id, userId: u.id, userName: u.name, role: job.role, dayRate: rate,
    rates: { Travel: rate / 2, Dark: rate / 2, Setup: rate, Rehearsal: rate, Live: rate, Derig: rate },
    rules: { otThreshold: 10, otBaseHours: 10, tier1Hours: 2, tier1Mult: 1.5, tier2Mult: 2, otRounding: 'up' },
    fxRate: 0.83595, homeCurrency: 'GBP', crewCanEdit: false, days: clone(days), expenses: [], invoices: [], payments: [], otInvoiced: {}, discount: 0, updatedAt: Date.now() });
  return {
    settings: { company: 'AB LIVE', tagline: 'Timesheets', homeCurrency: 'GBP', defaultRules: { otThreshold: 10, otBaseHours: 10, tier1Hours: 2, tier1Mult: 1.5, tier2Mult: 2, otRounding: 'up' } },
    users: { [admin.id]: admin, [crew.id]: crew, [solo.id]: solo },
    clients: { 'cl-demo': { id: 'cl-demo', name: 'Demo Events AB', lines: job.billTo.lines } },
    jobs: { [job.id]: job },
    assignments: { [`${job.id}_${admin.id}`]: mk(admin, 450), [`${job.id}_${crew.id}`]: mk(crew, 400) },
    session: null,
  };
}

export function createLocalStore() {
  let db = load() || seed();
  save(db);
  let listener = null;
  const me = () => (db.session ? db.users[db.session] : null);
  const strip = (u) => { if (!u) return u; const { password, ...rest } = u; return clone(rest); };
  const requireAdmin = () => { if (me()?.role !== 'admin') throw new Error('Admins only'); };
  // Individuals ('solo') get their own private set of jobs/timesheets/clients, separate from the shared one.
  const isSolo = () => me()?.role === 'solo';
  const full = () => me()?.role === 'admin' || isSolo();
  const requireFull = () => { if (!full()) throw new Error('Not allowed'); };
  const B = () => {
    if (!isSolo()) return db;
    db.solo = db.solo || {};
    return (db.solo[me().id] = db.solo[me().id] || { jobs: {}, assignments: {}, clients: {} });
  };
  const touch = () => save(db);

  return {
    mode: 'demo',
    async init() { return true; },
    onAuth(cb) { listener = cb; setTimeout(() => cb(strip(me())), 0); },
    async needsSetup() { return false; },
    async signIn(id, password) {
      const key = String(id).trim().toLowerCase();
      const u = Object.values(db.users).find((x) => x.email.toLowerCase() === key || (x.username || '') === key);
      if (!u || u.password !== password) throw new Error('Wrong username or password');
      if (!u.active) throw new Error('This account has been disabled');
      db.session = u.id; touch(); listener?.(strip(u));
    },
    async signOut() { db.session = null; touch(); listener?.(null); },
    async resetPassword() { throw new Error('Password reset emails are not sent in demo mode. Demo passwords are demo1234.'); },
    async changePassword(pw) { const u = me(); if (!u) throw new Error('Not signed in'); u.password = pw; u.mustChangePassword = false; touch(); },
    async resetUserPassword(uid, password) { requireAdmin(); const u = db.users[uid]; if (!u) throw new Error('No such user'); u.password = password; u.mustChangePassword = true; touch(); return { ok: true }; },
    async usernameTaken(username) { return Object.values(db.users).some((u) => u.username === username); },
    async setUsername(uid, username) {
      requireAdmin();
      if (username && Object.values(db.users).some((u) => u.id !== uid && u.username === username)) throw new Error(`The username "${username}" is already taken`);
      db.users[uid].username = username || undefined; touch();
    },
    async resetDemo() { localStorage.removeItem(KEY); db = seed(); save(db); },

    async getSettings() { return clone(db.settings); },
    async saveSettings(s) { requireAdmin(); db.settings = { ...db.settings, ...clone(s) }; touch(); },

    async getUser(id) { return strip(db.users[id]); },
    async listUsers() { requireAdmin(); return Object.values(db.users).map(strip).sort((a, b) => a.name.localeCompare(b.name)); },
    async createUser({ email, name, role, username, password }) {
      requireAdmin();
      if (Object.values(db.users).some((u) => u.email.toLowerCase() === email.toLowerCase())) throw new Error('That email already has an account');
      if (username && Object.values(db.users).some((u) => u.username === username)) throw new Error(`The username "${username}" is already taken`);
      const id = 'u-' + uid();
      db.users[id] = { id, email, name, username, role: role || 'crew', active: true, password, mustChangePassword: true, billing: { legalName: name, homeCurrency: db.settings.homeCurrency || 'GBP', nextInvoiceNo: 1 } };
      touch();
      return { id };
    },
    async updateUser(id, patch) {
      const u = db.users[id]; if (!u) throw new Error('No such user');
      if (me()?.role !== 'admin') {
        if (id !== me()?.id) throw new Error('Not allowed');
        if (['role', 'active', 'email'].some((k) => k in patch)) throw new Error('Not allowed');
      }
      Object.assign(u, clone(patch)); touch();
    },
    async deleteUser(id, { deleteTimesheets = false } = {}) {
      requireAdmin();
      const u = db.users[id]; if (!u) throw new Error('No such user');
      if (id === me().id) throw new Error('You can\'t delete your own account');
      if (u.role === 'admin') throw new Error('Change this person\'s role from Admin first, then delete them');
      let timesheets = 0;
      if (deleteTimesheets) for (const k of Object.keys(db.assignments)) if (db.assignments[k].userId === id) { delete db.assignments[k]; timesheets++; }
      if (db.solo) delete db.solo[id];
      delete db.users[id]; touch();
      return { ok: true, timesheets };
    },

    async listClients() { requireFull(); return Object.values(B().clients).map(clone).sort((a, b) => a.name.localeCompare(b.name)); },
    async saveClient(c) { requireFull(); const id = c.id || 'cl-' + uid(); B().clients[id] = { ...clone(c), id }; touch(); return id; },
    async deleteClient(id) { requireFull(); delete B().clients[id]; touch(); },

    async listJobs() {
      const u = me(); if (!u) return [];
      if (full()) return Object.values(B().jobs).map(clone);
      const ids = new Set(Object.values(db.assignments).filter((a) => a.userId === u.id).map((a) => a.jobId));
      return Object.values(db.jobs).filter((j) => ids.has(j.id)).map(clone);
    },
    async getJob(id) {
      const u = me(); const j = B().jobs[id]; if (!j || !u) return null;
      if (!full() && !db.assignments[`${id}_${u.id}`]) throw new Error('Not allowed');
      return clone(j);
    },
    async saveJob(j) { requireFull(); const id = j.id || 'job-' + uid(); B().jobs[id] = { ...clone(j), id, createdAt: j.createdAt || Date.now() }; touch(); return id; },
    async deleteJob(id) {
      requireFull(); const b = B(); delete b.jobs[id];
      for (const k of Object.keys(b.assignments)) if (b.assignments[k].jobId === id) delete b.assignments[k];
      touch();
    },

    async listAssignments({ jobId, userId } = {}) {
      const u = me(); if (!u) return [];
      let xs = Object.values(B().assignments);
      if (!full()) xs = xs.filter((a) => a.userId === u.id);
      if (jobId) xs = xs.filter((a) => a.jobId === jobId);
      if (userId) xs = xs.filter((a) => a.userId === userId);
      return xs.map(clone);
    },
    async getAssignment(id) {
      const u = me(); const a = B().assignments[id]; if (!a || !u) return null;
      if (!full() && a.userId !== u.id) throw new Error('Not allowed');
      return clone(a);
    },
    async saveAssignment(a) {
      const u = me(); if (!u) throw new Error('Not signed in');
      const id = a.id || `${a.jobId}_${a.userId}`;
      const prev = B().assignments[id];
      if (!full()) {
        if (!prev || prev.userId !== u.id) throw new Error('Not allowed');
        const allowed = new Set(['invoices', 'otInvoiced', 'updatedAt', 'updatedBy', ...(prev.crewCanEdit ? ['days'] : [])]);
        for (const k of new Set([...Object.keys(prev), ...Object.keys(a)])) {
          if (!allowed.has(k) && JSON.stringify(prev[k]) !== JSON.stringify(a[k])) throw new Error(`You can't change ${k}`);
        }
      }
      B().assignments[id] = { ...clone(a), id, updatedAt: Date.now(), updatedBy: u.id }; touch(); return id;
    },
    async deleteAssignment(id) { requireFull(); delete B().assignments[id]; touch(); },
  };
}
