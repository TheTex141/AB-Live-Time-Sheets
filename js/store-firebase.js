/* Firebase store — Auth (email/password) + Cloud Firestore.
   Access control is enforced server-side by firestore.rules; this file just talks to Firebase. */
const V = '10.12.2';
const base = `https://www.gstatic.com/firebasejs/${V}`;

export async function createFirebaseStore(config) {
  const appMod = await import(`${base}/firebase-app.js`);
  const authMod = await import(`${base}/firebase-auth.js`);
  const fs = await import(`${base}/firebase-firestore.js`);
  const app = appMod.initializeApp(config);
  const auth = authMod.getAuth(app);
  const db = fs.getFirestore(app);
  const d = (...p) => fs.doc(db, ...p);
  const col = (n) => fs.collection(db, n);
  const clean = (x) => JSON.parse(JSON.stringify(x)); // drop undefined
  let current = null; // profile of the signed-in user
  // Individuals keep their own jobs, timesheets and clients under solo/{uid}/… — private to them (see firestore.rules).
  const solo = () => current?.role === 'solo';
  const full = () => current?.role === 'admin' || solo();
  const C = (n) => (solo() ? fs.collection(db, 'solo', current.id, n) : col(n));
  const D = (n, id) => (solo() ? d('solo', current.id, n, id) : d(n, id));

  const getProfile = async (uid) => {
    const s = await fs.getDoc(d('users', uid));
    return s.exists() ? { id: s.id, ...s.data() } : null;
  };

  return {
    mode: 'firebase',
    async init() { return true; },
    onAuth(cb) {
      authMod.onAuthStateChanged(auth, async (u) => {
        if (!u) { current = null; return cb(null); }
        try {
          current = await getProfile(u.uid);
        } catch (e) { current = null; }
        if (!current) return cb({ id: u.uid, email: u.email, pending: true });
        if (!current.active) { await authMod.signOut(auth); return cb(null, 'This account has been disabled.'); }
        cb(current);
      });
    },
    async needsSetup() {
      const s = await fs.getDoc(d('meta', 'setup'));
      return !s.exists();
    },
    /** first-run: create the very first admin (allowed only while meta/setup doesn't exist) */
    async setupAdmin({ email, password, name, username }) {
      const cred = await authMod.createUserWithEmailAndPassword(auth, email, password);
      const b = fs.writeBatch(db);
      b.set(d('meta', 'setup'), { adminUid: cred.user.uid, at: Date.now() });
      b.set(d('users', cred.user.uid), clean({ email, name, username: username || undefined, role: 'admin', active: true, billing: { legalName: name, homeCurrency: 'GBP', nextInvoiceNo: 1 } }));
      if (username) b.set(d('usernames', username), { uid: cred.user.uid, email });
      b.set(d('settings', 'app'), { company: 'AB LIVE', tagline: 'Timesheets', homeCurrency: 'GBP' });
      await b.commit();
      current = await getProfile(cred.user.uid);
      return current;
    },
    /** Sign in with an email address or a username (looked up in /usernames). */
    async signIn(id, password) {
      let email = String(id || '').trim();
      if (!email.includes('@')) {
        const s = await fs.getDoc(d('usernames', email.toLowerCase()));
        if (!s.exists()) throw new Error('Wrong username or password');
        email = s.data().email;
      }
      await authMod.signInWithEmailAndPassword(auth, email, password);
    },
    async signOut() { await authMod.signOut(auth); },
    async resetPassword(id) {
      let email = String(id || '').trim();
      if (!email.includes('@')) { const s = await fs.getDoc(d('usernames', email.toLowerCase())); if (!s.exists()) throw new Error('No account with that username'); email = s.data().email; }
      await authMod.sendPasswordResetEmail(auth, email);
    },
    async changePassword(pw) {
      if (!auth.currentUser) throw new Error('Not signed in');
      await authMod.updatePassword(auth.currentUser, pw);
      if (current?.mustChangePassword) { await fs.updateDoc(d('users', current.id), { mustChangePassword: false }); current.mustChangePassword = false; }
    },
    /** Admin: set a new temporary password for someone via the admin Worker; they must change it at next sign-in. */
    async resetUserPassword(uid, password, apiBase) {
      if (!apiBase) throw new Error('Login resets aren\'t set up yet (adminApi in js/config.js).');
      const idToken = await auth.currentUser.getIdToken(true);
      let r;
      try { r = await fetch(apiBase.replace(/\/+$/, '') + '/reset-password', { method: 'POST', headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ uid, password }) }); }
      catch (e) { throw new Error('Couldn\'t reach the reset service — check your connection and try again.'); }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Reset failed (${r.status})`);
      return j;
    },
    async usernameTaken(username) { return (await fs.getDoc(d('usernames', username))).exists(); },
    /** Admin: give a user a username (or change it). */
    async setUsername(uid, username, email) {
      const b = fs.writeBatch(db);
      const prev = (await fs.getDoc(d('users', uid))).data()?.username;
      if (username && username !== prev) {
        if ((await fs.getDoc(d('usernames', username))).exists()) throw new Error(`The username "${username}" is already taken`);
        b.set(d('usernames', username), { uid, email });
      }
      if (prev && prev !== username) b.delete(d('usernames', prev));
      b.update(d('users', uid), { username: username || fs.deleteField() });
      await b.commit();
    },

    async getSettings() { const s = await fs.getDoc(d('settings', 'app')); return s.exists() ? s.data() : {}; },
    async saveSettings(s) { await fs.setDoc(d('settings', 'app'), clean(s), { merge: true }); },

    async getUser(id) { return getProfile(id); },
    async listUsers() {
      const q = await fs.getDocs(col('users'));
      return q.docs.map((x) => ({ id: x.id, ...x.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    },
    /** Admin creates a login with a username + temporary password, without being signed out
        (uses a throwaway second app instance). The person must change the password on first sign-in. */
    async createUser({ email, name, role, username, password }) {
      if (username && (await fs.getDoc(d('usernames', username))).exists()) throw new Error(`The username "${username}" is already taken`);
      const second = appMod.initializeApp(config, 'create-' + Date.now());
      const a2 = authMod.getAuth(second);
      try {
        const cred = await authMod.createUserWithEmailAndPassword(a2, email.trim(), password);
        const b = fs.writeBatch(db);
        b.set(d('users', cred.user.uid), clean({ email: email.trim(), name, username: username || undefined, role: role || 'crew', active: true, mustChangePassword: true,
          billing: { legalName: name, homeCurrency: 'GBP', nextInvoiceNo: 1 } }));
        if (username) b.set(d('usernames', username), { uid: cred.user.uid, email: email.trim() });
        await b.commit();
        await authMod.signOut(a2);
        return { id: cred.user.uid };
      } finally {
        try { await appMod.deleteApp(second); } catch (e) { /* ignore */ }
      }
    },
    async updateUser(id, patch) { await fs.updateDoc(d('users', id), clean(patch)); if (current && id === current.id) Object.assign(current, patch); },
    /** Admin: delete someone completely via the admin Worker (login, profile, username, private data, optionally shared timesheets). */
    async deleteUser(uid, { deleteTimesheets = false } = {}, apiBase) {
      if (!apiBase) throw new Error('Deleting users needs the admin helper (adminApi in js/config.js).');
      const idToken = await auth.currentUser.getIdToken(true);
      let r;
      try { r = await fetch(apiBase.replace(/\/+$/, '') + '/delete-user', { method: 'POST', headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ uid, deleteTimesheets }) }); }
      catch (e) { throw new Error('Couldn\'t reach the admin helper — check your connection and try again.'); }
      const j = await r.json().catch(() => ({}));
      if (r.status === 404 && j.error === 'Not found') throw new Error('The admin helper needs updating before it can delete users — see worker/README.md.');
      if (!r.ok) throw new Error(j.error || `Delete failed (${r.status})`);
      return j;
    },

    /** Admin: live Jobs sheet via the admin helper (info | connect | sync | unlink). */
    async jobsSheet(action, body, apiBase) {
      if (!apiBase) throw new Error('The live jobs sheet needs the admin helper (adminApi in js/config.js).');
      const idToken = await auth.currentUser.getIdToken();
      let r;
      try { r = await fetch(apiBase.replace(/\/+$/, '') + '/jobs-sheet-' + action, { method: 'POST', headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); }
      catch (e) { throw new Error('Couldn\'t reach the admin helper.'); }
      const j = await r.json().catch(() => ({}));
      if (r.status === 404 && j.error === 'Not found') throw new Error('The admin helper needs updating for the live jobs sheet — see worker/README.md.');
      if (!r.ok) throw new Error(j.error || `Jobs sheet: error ${r.status}`);
      return j;
    },
    /** Owner only: add a new job's client, role and year to ablive.tech via the admin helper. */
    async websiteJob({ client, role, year }, apiBase) {
      if (!apiBase) throw new Error('Website updates need the admin helper (adminApi in js/config.js).');
      const idToken = await auth.currentUser.getIdToken(true);
      let r;
      try { r = await fetch(apiBase.replace(/\/+$/, '') + '/website-job', { method: 'POST', headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ client, role, year }) }); }
      catch (e) { throw new Error('Couldn\'t reach the admin helper to update ablive.tech.'); }
      const j = await r.json().catch(() => ({}));
      if (r.status === 404 && j.error === 'Not found') throw new Error('The admin helper needs updating before it can update ablive.tech — see worker/README.md.');
      if (!r.ok) throw new Error(j.error || `Website update failed (${r.status})`);
      return j;
    },

    async listClients() { const q = await fs.getDocs(C('clients')); return q.docs.map((x) => ({ id: x.id, ...x.data() })).sort((a, b) => a.name.localeCompare(b.name)); },
    async saveClient(c) { const ref = c.id ? D('clients', c.id) : fs.doc(C('clients')); await fs.setDoc(ref, clean({ ...c, id: ref.id })); return ref.id; },
    async deleteClient(id) { await fs.deleteDoc(D('clients', id)); },

    async listJobs() {
      if (full()) { const q = await fs.getDocs(C('jobs')); return q.docs.map((x) => ({ id: x.id, ...x.data() })); }
      const as = await this.listAssignments({});
      const ids = [...new Set(as.map((a) => a.jobId))];
      const out = [];
      for (const id of ids) { const j = await this.getJob(id); if (j) out.push(j); }
      return out;
    },
    async getJob(id) { const s = await fs.getDoc(D('jobs', id)); return s.exists() ? { id: s.id, ...s.data() } : null; },
    async saveJob(j) { const ref = j.id ? D('jobs', j.id) : fs.doc(C('jobs')); await fs.setDoc(ref, clean({ ...j, id: ref.id, createdAt: j.createdAt || Date.now() })); return ref.id; },
    async deleteJob(id) {
      const q = await fs.getDocs(fs.query(C('assignments'), fs.where('jobId', '==', id)));
      const b = fs.writeBatch(db); q.docs.forEach((x) => b.delete(x.ref)); b.delete(D('jobs', id)); await b.commit();
    },

    async listAssignments({ jobId, userId } = {}) {
      const cons = [];
      if (!full()) cons.push(fs.where('userId', '==', current?.id || '-'));
      else if (userId) cons.push(fs.where('userId', '==', userId));
      if (jobId) cons.push(fs.where('jobId', '==', jobId));
      const q = await fs.getDocs(fs.query(C('assignments'), ...cons));
      return q.docs.map((x) => ({ id: x.id, ...x.data() }));
    },
    async getAssignment(id) { const s = await fs.getDoc(D('assignments', id)); return s.exists() ? { id: s.id, ...s.data() } : null; },
    async saveAssignment(a) {
      const id = a.id || `${a.jobId}_${a.userId}`;
      const meta = { updatedAt: Date.now(), updatedBy: current?.id || '' };
      if (full()) { await fs.setDoc(D('assignments', id), clean({ ...a, id, ...meta })); return id; }
      // crew may only touch the fields the rules allow — send just those
      const prev = await this.getAssignment(id);
      const allowed = ['invoices', 'otInvoiced', ...(prev?.crewCanEdit ? ['days'] : [])];
      const patch = {};
      for (const k of allowed) if (JSON.stringify(prev?.[k]) !== JSON.stringify(a[k])) patch[k] = a[k] === undefined ? fs.deleteField() : clean(a[k]);
      await fs.updateDoc(d('assignments', id), { ...patch, ...meta });
      return id;
    },
    async deleteAssignment(id) { await fs.deleteDoc(D('assignments', id)); },
  };
}
