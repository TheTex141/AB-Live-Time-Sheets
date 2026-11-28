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
    async setupAdmin({ email, password, name }) {
      const cred = await authMod.createUserWithEmailAndPassword(auth, email, password);
      const b = fs.writeBatch(db);
      b.set(d('meta', 'setup'), { adminUid: cred.user.uid, at: Date.now() });
      b.set(d('users', cred.user.uid), { email, name, role: 'admin', active: true, billing: { legalName: name, homeCurrency: 'GBP', nextInvoiceNo: 1 } });
      b.set(d('settings', 'app'), { company: 'AB LIVE', tagline: 'Timesheets', homeCurrency: 'GBP' });
      await b.commit();
      current = await getProfile(cred.user.uid);
      return current;
    },
    async signIn(email, password) { await authMod.signInWithEmailAndPassword(auth, email.trim(), password); },
    async signOut() { await authMod.signOut(auth); },
    async resetPassword(email) { await authMod.sendPasswordResetEmail(auth, email.trim()); },
    async changePassword(pw) { if (!auth.currentUser) throw new Error('Not signed in'); await authMod.updatePassword(auth.currentUser, pw); },

    async getSettings() { const s = await fs.getDoc(d('settings', 'app')); return s.exists() ? s.data() : {}; },
    async saveSettings(s) { await fs.setDoc(d('settings', 'app'), clean(s), { merge: true }); },

    async getUser(id) { return getProfile(id); },
    async listUsers() {
      const q = await fs.getDocs(col('users'));
      return q.docs.map((x) => ({ id: x.id, ...x.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    },
    /** Admin creates a login without being signed out: use a throwaway second app instance,
        then email the person a link to set their own password. */
    async createUser({ email, name, role }) {
      const second = appMod.initializeApp(config, 'create-' + Date.now());
      const a2 = authMod.getAuth(second);
      const tmp = crypto.getRandomValues(new Uint32Array(4)).join('-') + 'Aa!';
      try {
        const cred = await authMod.createUserWithEmailAndPassword(a2, email.trim(), tmp);
        await fs.setDoc(d('users', cred.user.uid), clean({ email: email.trim(), name, role: role || 'crew', active: true,
          billing: { legalName: name, homeCurrency: 'GBP', nextInvoiceNo: 1 } }));
        await authMod.signOut(a2);
        await authMod.sendPasswordResetEmail(auth, email.trim());
        return { id: cred.user.uid, note: `Account created. ${email} has been emailed a link to set their password.` };
      } finally {
        try { await appMod.deleteApp(second); } catch (e) { /* ignore */ }
      }
    },
    async updateUser(id, patch) { await fs.updateDoc(d('users', id), clean(patch)); if (current && id === current.id) Object.assign(current, patch); },
    async deleteUser(id) { await fs.deleteDoc(d('users', id)); },

    async listClients() { const q = await fs.getDocs(col('clients')); return q.docs.map((x) => ({ id: x.id, ...x.data() })).sort((a, b) => a.name.localeCompare(b.name)); },
    async saveClient(c) { const ref = c.id ? d('clients', c.id) : fs.doc(col('clients')); await fs.setDoc(ref, clean({ ...c, id: ref.id })); return ref.id; },
    async deleteClient(id) { await fs.deleteDoc(d('clients', id)); },

    async listJobs() {
      if (current?.role === 'admin') { const q = await fs.getDocs(col('jobs')); return q.docs.map((x) => ({ id: x.id, ...x.data() })); }
      const as = await this.listAssignments({});
      const ids = [...new Set(as.map((a) => a.jobId))];
      const out = [];
      for (const id of ids) { const j = await this.getJob(id); if (j) out.push(j); }
      return out;
    },
    async getJob(id) { const s = await fs.getDoc(d('jobs', id)); return s.exists() ? { id: s.id, ...s.data() } : null; },
    async saveJob(j) { const ref = j.id ? d('jobs', j.id) : fs.doc(col('jobs')); await fs.setDoc(ref, clean({ ...j, id: ref.id, createdAt: j.createdAt || Date.now() })); return ref.id; },
    async deleteJob(id) {
      const q = await fs.getDocs(fs.query(col('assignments'), fs.where('jobId', '==', id)));
      const b = fs.writeBatch(db); q.docs.forEach((x) => b.delete(x.ref)); b.delete(d('jobs', id)); await b.commit();
    },

    async listAssignments({ jobId, userId } = {}) {
      const cons = [];
      if (current?.role !== 'admin') cons.push(fs.where('userId', '==', current?.id || '-'));
      else if (userId) cons.push(fs.where('userId', '==', userId));
      if (jobId) cons.push(fs.where('jobId', '==', jobId));
      const q = await fs.getDocs(fs.query(col('assignments'), ...cons));
      return q.docs.map((x) => ({ id: x.id, ...x.data() }));
    },
    async getAssignment(id) { const s = await fs.getDoc(d('assignments', id)); return s.exists() ? { id: s.id, ...s.data() } : null; },
    async saveAssignment(a) {
      const id = a.id || `${a.jobId}_${a.userId}`;
      const meta = { updatedAt: Date.now(), updatedBy: current?.id || '' };
      if (current?.role === 'admin') { await fs.setDoc(d('assignments', id), clean({ ...a, id, ...meta })); return id; }
      // crew may only touch the fields the rules allow — send just those
      const prev = await this.getAssignment(id);
      const allowed = ['invoices', 'otInvoiced', ...(prev?.crewCanEdit ? ['days'] : [])];
      const patch = {};
      for (const k of allowed) if (JSON.stringify(prev?.[k]) !== JSON.stringify(a[k])) patch[k] = a[k] === undefined ? fs.deleteField() : clean(a[k]);
      await fs.updateDoc(d('assignments', id), { ...patch, ...meta });
      return id;
    },
    async deleteAssignment(id) { await fs.deleteDoc(d('assignments', id)); },
  };
}
