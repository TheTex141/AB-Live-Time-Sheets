/* Live exchange rates — no API key needed.
   1st choice: Frankfurter (European Central Bank reference rates, updated each working day ~16:00 CET).
   Fallback:   open.er-api.com (daily). Results are cached for an hour in memory + localStorage. */
const TTL = 60 * 60 * 1000;
const KEY = 'ablive-fx-v1';
const mem = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } })();
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch (e) { /* ignore */ } };
const inflight = {};

async function getJson(url, ms = 6000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r.json(); }
  finally { clearTimeout(t); }
}

async function fromFrankfurter(base) {
  const j = await getJson(`https://api.frankfurter.dev/v1/latest?base=${base}`);
  if (!j?.rates) throw new Error('No rates');
  return { rates: { ...j.rates, [base]: 1 }, date: j.date, source: 'European Central Bank (Frankfurter)' };
}
async function fromErApi(base) {
  const j = await getJson(`https://open.er-api.com/v6/latest/${base}`);
  if (j?.result !== 'success' || !j.rates) throw new Error('No rates');
  return { rates: j.rates, date: new Date(j.time_last_update_unix * 1000 || Date.parse(j.time_last_update_utc)).toISOString().slice(0, 10), source: 'open.er-api.com' };
}

/** All rates for a base currency (cached). */
export async function ratesFor(base, { force } = {}) {
  const hit = mem[base];
  if (!force && hit && Date.now() - hit.at < TTL) return hit;
  if (inflight[base]) return inflight[base];
  inflight[base] = (async () => {
    let res;
    try { res = await fromFrankfurter(base); } catch (e) { res = await fromErApi(base); }
    mem[base] = { ...res, at: Date.now() }; persist();
    return mem[base];
  })().finally(() => { delete inflight[base]; });
  return inflight[base];
}

/** { rate, date, source, at } for 1 `from` in `to`, or throws if both services are unreachable. */
export async function liveRate(from, to, opts) {
  if (from === to) return { rate: 1, date: '', source: '', at: Date.now() };
  const r = await ratesFor(from, opts);
  const rate = r.rates[to];
  if (!rate) throw new Error(`No live rate for ${from} → ${to}`);
  return { rate, date: r.date, source: r.source, at: r.at };
}

/** Synchronous lookup of whatever is cached (even if older than an hour), or null. */
export function cachedRate(from, to) {
  if (from === to) return { rate: 1 };
  const r = mem[from]; const rate = r?.rates?.[to];
  return rate ? { rate, date: r.date, source: r.source, at: r.at } : null;
}

/** Never throws — returns null when offline. */
export async function tryLiveRate(from, to, opts) { try { return await liveRate(from, to, opts); } catch (e) { return null; } }
