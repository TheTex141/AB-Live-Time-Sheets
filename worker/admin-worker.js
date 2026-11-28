/**
 * AB LIVE Timesheets — admin helper (Cloudflare Worker)
 *
 * One job: let an *admin* of the timesheet site set a new temporary password for another user,
 * and flag that user to choose their own password on next sign-in.
 *
 * Settings (Cloudflare → Worker → Settings → Variables and Secrets):
 *   PROJECT_ID       text    ab-live-timesheets
 *   ALLOWED_ORIGINS  text    https://timesheets.ablive.tech,https://thetex141.github.io
 *   SERVICE_ACCOUNT  secret  the whole JSON key file of a Google service account that has the roles
 *                            "Firebase Authentication Admin" and "Cloud Datastore User"
 *
 * Request:  POST /reset-password   Authorization: Bearer <Firebase ID token of the signed-in admin>
 *           { "uid": "<user id>", "password": "<new temporary password>" }
 * Response: { ok: true } or { error: "…" }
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

export async function resetPassword({ idToken, uid, password, env, fetchImpl = fetch, now = Date.now() }) {
  const projectId = env.PROJECT_ID;
  if (!projectId || !env.SERVICE_ACCOUNT) throw new HttpError(500, 'Worker is not configured (PROJECT_ID / SERVICE_ACCOUNT)');
  if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{6,128}$/.test(uid)) throw new HttpError(400, 'Missing or invalid user id');
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new HttpError(400, 'The temporary password must be 8–128 characters');
  const caller = await verifyIdToken(idToken, projectId, { fetchImpl, now });
  const sa = typeof env.SERVICE_ACCOUNT === 'string' ? JSON.parse(env.SERVICE_ACCOUNT) : env.SERVICE_ACCOUNT;
  const token = await serviceAccessToken(sa, { fetchImpl, now });
  const docs = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  // the caller must be an active admin in the app's own user list
  const me = await g(fetchImpl, `${docs}/users/${encodeURIComponent(caller.sub)}`, token);
  const f = me.json.fields || {};
  if (!me.ok || f.role?.stringValue !== 'admin' || f.active?.booleanValue !== true) throw new HttpError(403, 'Only admins can reset logins');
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
    if (request.method !== 'POST' || url.pathname !== '/reset-password') return reply(404, { error: 'Not found' });
    try {
      const body = await request.json().catch(() => ({}));
      const idToken = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      return reply(200, await resetPassword({ idToken, uid: body.uid, password: body.password, env }));
    } catch (e) {
      return reply(e.status || 500, { error: e.message || 'Something went wrong' });
    }
  },
};
