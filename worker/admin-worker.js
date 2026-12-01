/**
 * AB LIVE Timesheets — admin helper (Cloudflare Worker)
 *
 * Lets an *admin* of the timesheet site:
 *   - add a new job's client, role and year to the ablive.tech website (merging into an existing client)
 *   - set a new temporary password for another user, and flag them to choose their own at next sign-in
 *   - delete another user completely (their login, profile, username, private Individual data and,
 *     if asked, their timesheets on shared jobs)
 *
 * Settings (Cloudflare → Worker → Settings → Variables and Secrets):
 *   PROJECT_ID       text    ab-live-timesheets
 *   ALLOWED_ORIGINS  text    https://timesheets.ablive.tech,https://thetex141.github.io
 *   SERVICE_ACCOUNT  secret  the whole JSON key file of a Google service account that has the roles
 *                            "Firebase Authentication Admin" and "Cloud Datastore User"
 *
 *   GITHUB_TOKEN     secret  (optional) fine-grained GitHub token with Contents: Read and write on
 *                            TheTex141/ABLive-Website — lets new jobs add their client to ablive.tech
 *   WEBSITE_REPO     text    (optional) defaults to TheTex141/ABLive-Website
 *   WEBSITE_OWNER    text    (optional) Firebase user id allowed to update the website; any admin if unset
 *
 * Request:  POST /reset-password   Authorization: Bearer <Firebase ID token of the signed-in admin>
 *           { "uid": "<user id>", "password": "<new temporary password>" }
 *           POST /delete-user      (same Authorization header)
 *           { "uid": "<user id>", "deleteTimesheets": true|false }
 *           POST /website-job      (same Authorization header)
 *           { "client": "Esports World Cup", "role": "XPression GFX operator", "year": 2026 }
 * Response: { ok: true, … } or { error: "…" }
 */

const enc = new TextEncoder();
const b64urlFromBytes = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlFromString = (s) => b64urlFromBytes(enc.encode(s));
const bytesFromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const stringFromB64url = (s) => new TextDecoder().decode(bytesFromB64url(s));
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

/** Verify a Firebase Auth ID token (RS256, signed by Google's securetoken keys). Returns its payload. */
export async function verifyIdToken(token, projectId, { fetchImpl = fetch, now = Date.now() } = {}) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new HttpError(401, 'Not signed in');
  const [h, p, s] = parts;
  let header, payload;
  try { header = JSON.parse(stringFromB64url(h)); payload = JSON.parse(stringFromB64url(p)); } catch (e) { throw new HttpError(401, 'Bad token'); }
  if (header.alg !== 'RS256' || !header.kid) throw new HttpError(401, 'Bad token');
  const jwks = await (await fetchImpl('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com', { cf: { cacheTtl: 3600 } })).json();
  const jwk = (jwks.keys || []).find((k) => k.kid === header.kid);
  if (!jwk) throw new HttpError(401, 'Token signed with an unknown key — sign in again');
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, RS256, false, ['verify']);
  const ok = await crypto.subtle.verify(RS256, key, bytesFromB64url(s), enc.encode(`${h}.${p}`));
  if (!ok) throw new HttpError(401, 'Bad token signature');
  const t = Math.floor(now / 1000);
  if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) throw new HttpError(401, 'Token is for a different project');
  if (!(payload.exp > t) || payload.iat > t + 300 || !payload.sub) throw new HttpError(401, 'Your sign-in has expired — reload the page');
  return payload;
}

/** OAuth access token for the service account (JWT bearer grant). */
export async function serviceAccessToken(sa, { fetchImpl = fetch, now = Date.now() } = {}) {
  const t = Math.floor(now / 1000);
  const unsigned = `${b64urlFromString(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64urlFromString(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat: t, exp: t + 3600,
  }))}`;
  const pem = String(sa.private_key || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)), RS256, false, ['sign']);
  const jwt = `${unsigned}.${b64urlFromBytes(await crypto.subtle.sign(RS256, key, enc.encode(unsigned)))}`;
  const r = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`,
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new HttpError(500, `Service account sign-in failed: ${j.error_description || j.error || r.status}`);
  return j.access_token;
}

async function g(fetchImpl, url, token, init = {}) {
  const r = await fetchImpl(url, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, json: j };
}

const validUid = (uid) => typeof uid === 'string' && /^[A-Za-z0-9_-]{6,128}$/.test(uid);

/** Checks the caller is a signed-in, active admin of the app; returns what the admin actions need. */
async function adminContext({ idToken, env, fetchImpl, now, what }) {
  const projectId = env.PROJECT_ID;
  if (!projectId || !env.SERVICE_ACCOUNT) throw new HttpError(500, 'Worker is not configured (PROJECT_ID / SERVICE_ACCOUNT)');
  const caller = await verifyIdToken(idToken, projectId, { fetchImpl, now });
  const sa = typeof env.SERVICE_ACCOUNT === 'string' ? JSON.parse(env.SERVICE_ACCOUNT) : env.SERVICE_ACCOUNT;
  const token = await serviceAccessToken(sa, { fetchImpl, now });
  const docs = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  const me = await g(fetchImpl, `${docs}/users/${encodeURIComponent(caller.sub)}`, token);
  const f = me.json.fields || {};
  if (!me.ok || f.role?.stringValue !== 'admin' || f.active?.booleanValue !== true) throw new HttpError(403, `Only admins can ${what}`);
  return { projectId, token, docs, callerUid: caller.sub };
}

export async function resetPassword({ idToken, uid, password, env, fetchImpl = fetch, now = Date.now() }) {
  if (!validUid(uid)) throw new HttpError(400, 'Missing or invalid user id');
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new HttpError(400, 'The temporary password must be 8–128 characters');
  const { projectId, token, docs } = await adminContext({ idToken, env, fetchImpl, now, what: 'reset logins' });
  // the target must exist in the app
  const target = await g(fetchImpl, `${docs}/users/${encodeURIComponent(uid)}`, token);
  if (!target.ok) throw new HttpError(404, 'No such user');
  // set the new password (this also signs them out everywhere)
  const up = await g(fetchImpl, `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:update`, token, { method: 'POST', body: JSON.stringify({ localId: uid, password }) });
  if (!up.ok) throw new HttpError(502, `Couldn't set the password: ${up.json.error?.message || up.status}`);
  // make them choose their own password at next sign-in
  const flag = await g(fetchImpl, `${docs}/users/${encodeURIComponent(uid)}?updateMask.fieldPaths=mustChangePassword&updateMask.fieldPaths=passwordResetAt`, token, {
    method: 'PATCH', body: JSON.stringify({ fields: { mustChangePassword: { booleanValue: true }, passwordResetAt: { integerValue: String(now) } } }),
  });
  if (!flag.ok) throw new HttpError(502, `Password set, but couldn't flag the account: ${flag.json.error?.message || flag.status}`);
  return { ok: true };
}

/** delete every document in a collection (by full collection URL), page by page; returns how many */
async function deleteCollection(fetchImpl, token, colUrl) {
  let n = 0, pageToken = '';
  for (let guard = 0; guard < 50; guard++) {
    const r = await g(fetchImpl, `${colUrl}?pageSize=300&mask.fieldPaths=__name__${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, token);
    if (!r.ok) { if (r.status === 404) return n; throw new HttpError(502, `Couldn't list ${colUrl.split('/documents/')[1]}: ${r.json.error?.message || r.status}`); }
    for (const d of r.json.documents || []) {
      const del = await g(fetchImpl, `https://firestore.googleapis.com/v1/${d.name}`, token, { method: 'DELETE' });
      if (!del.ok && del.status !== 404) throw new HttpError(502, `Couldn't delete a document: ${del.json.error?.message || del.status}`);
      n++;
    }
    pageToken = r.json.nextPageToken; if (!pageToken) return n;
  }
  return n;
}

export async function deleteUser({ idToken, uid, deleteTimesheets = false, env, fetchImpl = fetch, now = Date.now() }) {
  if (!validUid(uid)) throw new HttpError(400, 'Missing or invalid user id');
  const { projectId, token, docs, callerUid } = await adminContext({ idToken, env, fetchImpl, now, what: 'delete users' });
  if (uid === callerUid) throw new HttpError(400, 'You can\'t delete your own account');
  const target = await g(fetchImpl, `${docs}/users/${encodeURIComponent(uid)}`, token);
  if (!target.ok && target.status !== 404) throw new HttpError(502, `Couldn't read that user: ${target.json.error?.message || target.status}`);
  const tf = target.json.fields || {};
  if (tf.role?.stringValue === 'admin') throw new HttpError(400, 'Change this person\'s role from Admin first, then delete them');
  // 1. the login itself — if this fails nothing else is touched
  const del = await g(fetchImpl, `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:delete`, token, { method: 'POST', body: JSON.stringify({ localId: uid }) });
  if (!del.ok && !/USER_NOT_FOUND/.test(del.json.error?.message || '')) throw new HttpError(502, `Couldn't delete the login: ${del.json.error?.message || del.status}`);
  // 2. their private Individual space
  let privateDocs = 0;
  for (const c of ['assignments', 'jobs', 'clients']) privateDocs += await deleteCollection(fetchImpl, token, `${docs}/solo/${encodeURIComponent(uid)}/${c}`);
  // 3. optionally, their timesheets on shared jobs
  let timesheets = 0;
  if (deleteTimesheets) {
    const q = await g(fetchImpl, `${docs}:runQuery`, token, { method: 'POST', body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: 'assignments' }], where: { fieldFilter: { field: { fieldPath: 'userId' }, op: 'EQUAL', value: { stringValue: uid } } } } }) });
    if (!q.ok) throw new HttpError(502, `Login deleted, but couldn't find their timesheets: ${q.json.error?.message || q.status}`);
    for (const row of Array.isArray(q.json) ? q.json : []) {
      if (!row.document) continue;
      const d = await g(fetchImpl, `https://firestore.googleapis.com/v1/${row.document.name}`, token, { method: 'DELETE' });
      if (d.ok || d.status === 404) timesheets++;
    }
  }
  // 4. username and profile
  const username = tf.username?.stringValue;
  if (username) await g(fetchImpl, `${docs}/usernames/${encodeURIComponent(username)}`, token, { method: 'DELETE' });
  const prof = await g(fetchImpl, `${docs}/users/${encodeURIComponent(uid)}`, token, { method: 'DELETE' });
  if (!prof.ok && prof.status !== 404) throw new HttpError(502, `Login deleted, but couldn't remove their profile: ${prof.json.error?.message || prof.status}`);
  return { ok: true, privateDocs, timesheets };
}

// ───────────── ablive.tech work list (data/work.json in the website repo)
// Same rules as ablive.tech/admin: a client that's already on the site (by name, grid name or nickname,
// ignoring case, accents and punctuation) gets the year and role added to its existing entry; never a duplicate.
export const norm = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const slugify = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'client';
const uniqCI = (arr) => { const seen = new Set(); return arr.filter((x) => { const k = String(x).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }); };
const mergeRoles = (a, b) => uniqCI([...String(a || '').split('·'), ...String(b || '').split('·')].map((x) => x.trim()).filter(Boolean)).join(' · ');
const keysOf = (c) => [c.name, ...(c.grid || []), ...(c.aliases || [])].map(norm).filter(Boolean);

/** Pure: apply one job to the work list. Returns { data, action, entry }. action: added | merged | unchanged */
export function applyJobToWork(data, { client, role = '', year }) {
  const d = { version: 1, ...data, clients: (data.clients || []).map((c) => ({ ...c, years: [...(c.years || [])], grid: [...(c.grid || [])], aliases: [...(c.aliases || [])] })) };
  const k = norm(client);
  const hit = d.clients.find((c) => keysOf(c).includes(k));
  if (hit) {
    const before = JSON.stringify(hit);
    if (year) hit.years = [...new Set([...hit.years.map(Number), year])].sort((a, b) => a - b);
    if (role) hit.role = mergeRoles(hit.role, role);
    return { data: d, action: JSON.stringify(hit) === before ? 'unchanged' : 'merged', entry: hit };
  }
  let id = slugify(client); while (d.clients.some((c) => c.id === id)) id += '-2';
  const entry = { id, name: client, grid: [client], aliases: [], role, years: year ? [year] : [], bio: '', card: false };
  d.clients.unshift(entry);
  return { data: d, action: 'added', entry };
}

const ghHeaders = (token) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ablive-timesheets-worker' });
const b64encUtf8 = (str) => { const b = enc.encode(str); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const b64decUtf8 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(String(b64).replace(/\s/g, '')), (c) => c.charCodeAt(0)));

export async function websiteJob({ idToken, client, role, year, env, fetchImpl = fetch, now = Date.now() }) {
  client = String(client || '').trim().replace(/\s+/g, ' '); role = String(role || '').trim().replace(/\s+/g, ' ');
  year = Number(year) || new Date(now).getUTCFullYear();
  if (!client || client.length > 80) throw new HttpError(400, 'Give the website client a name (up to 80 characters)');
  if (role.length > 120) throw new HttpError(400, 'Role is too long');
  if (!(year >= 2000 && year <= 2100)) throw new HttpError(400, 'That year doesn\'t look right');
  if (!env.GITHUB_TOKEN) throw new HttpError(501, 'Website updates aren\'t set up yet (GITHUB_TOKEN on the Worker)');
  const { callerUid } = await adminContext({ idToken, env, fetchImpl, now, what: 'update the website' });
  if (env.WEBSITE_OWNER && env.WEBSITE_OWNER !== callerUid) throw new HttpError(403, 'Only the website owner can add jobs to the website');
  const repo = env.WEBSITE_REPO || 'TheTex141/ABLive-Website';
  const url = `https://api.github.com/repos/${repo}/contents/data/work.json`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await fetchImpl(`${url}?ref=main`, { headers: ghHeaders(env.GITHUB_TOKEN) });
    const cj = await cur.json().catch(() => ({}));
    if (!cur.ok) throw new HttpError(502, cur.status === 401 ? 'GitHub refused the Worker\'s token (expired?)' : `Couldn't read the website's work list: ${cj.message || cur.status}`);
    const { data, action, entry } = applyJobToWork(JSON.parse(b64decUtf8(cj.content)), { client, role, year });
    if (action === 'unchanged') return { ok: true, action, name: entry.name, years: entry.years };
    const put = await fetchImpl(url, { method: 'PUT', headers: { ...ghHeaders(env.GITHUB_TOKEN), 'Content-Type': 'application/json' }, body: JSON.stringify({
      message: `${action === 'added' ? 'Add' : 'Update'} ${entry.name} (${year}) from Timesheets`, content: b64encUtf8(JSON.stringify(data, null, 2) + '\n'), sha: cj.sha, branch: 'main' }) });
    if (put.ok) return { ok: true, action, name: entry.name, years: entry.years };
    if (put.status !== 409 && put.status !== 422) { const pj = await put.json().catch(() => ({})); throw new HttpError(502, `Couldn't save to the website: ${pj.message || put.status}`); }
  }
  throw new HttpError(409, 'The website was being edited at the same moment — try again');
}

function cors(origin, env) {
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin);
  return { ok, headers: ok ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } : { Vary: 'Origin' } };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const c = cors(origin, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: c.ok ? 204 : 403, headers: c.headers });
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...c.headers } });
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/') return reply(200, { service: 'AB LIVE Timesheets admin helper', ok: true });
    if (!c.ok) return reply(403, { error: 'Origin not allowed' });
    if (request.method !== 'POST' || !['/reset-password', '/delete-user', '/website-job'].includes(url.pathname)) return reply(404, { error: 'Not found' });
    try {
      const body = await request.json().catch(() => ({}));
      const idToken = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      if (url.pathname === '/website-job') return reply(200, await websiteJob({ idToken, client: body.client, role: body.role, year: body.year, env }));
      if (url.pathname === '/delete-user') return reply(200, await deleteUser({ idToken, uid: body.uid, deleteTimesheets: body.deleteTimesheets === true, env }));
      return reply(200, await resetPassword({ idToken, uid: body.uid, password: body.password, env }));
    } catch (e) {
      return reply(e.status || 500, { error: e.message || 'Something went wrong' });
    }
  },
};
