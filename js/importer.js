/* Timesheet import — reads .xlsx (built-in reader, no library) and .csv, finds the header row,
   guesses which column is which, and turns rows into timesheet days. */
import { DAY_TYPES, fmtTime } from './calc.js';

// ───────────── tiny .xlsx reader (zip + XML), using the browser's DecompressionStream
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const out = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(out);
}
async function unzip(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This doesn\'t look like an .xlsx file');
  const count = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
  const files = {}; const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    files[name] = { method, csize, off };
    p += 46 + nlen + xlen + clen;
  }
  return {
    names: Object.keys(files),
    async text(name) {
      const f = files[name]; if (!f) return null;
      const lo = f.off, start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
      const raw = u8.subarray(start, start + f.csize);
      const data = f.method === 0 ? raw : f.method === 8 ? await inflateRaw(raw) : null;
      if (!data) throw new Error('Unsupported compression in this file');
      return new TextDecoder().decode(data);
    },
  };
}
const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
const kids = (el, tag) => [...el.getElementsByTagName(tag)];
const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

/** -> [{ name, rows: any[][] }] */
export async function readXlsx(buf) {
  const z = await unzip(buf);
  const wb = xml(await z.text('xl/workbook.xml') || '');
  const rels = xml(await z.text('xl/_rels/workbook.xml.rels') || '<x/>');
  const relMap = {}; kids(rels, 'Relationship').forEach((r) => { relMap[r.getAttribute('Id')] = r.getAttribute('Target'); });
  const ssXml = await z.text('xl/sharedStrings.xml');
  const shared = ssXml ? kids(xml(ssXml), 'si').map((si) => kids(si, 't').map((t) => t.textContent).join('')) : [];
  const sheets = [];
  for (const s of kids(wb, 'sheet')) {
    const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let target = relMap[rid] || ''; target = target.replace(/^\/?xl\//, '').replace(/^\//, '');
    const doc = await z.text('xl/' + target); if (!doc) continue;
    const rows = [];
    for (const r of kids(xml(doc), 'row')) {
      const ri = (+r.getAttribute('r') || rows.length + 1) - 1; const row = [];
      for (const c of kids(r, 'c')) {
        const t = c.getAttribute('t'), v = c.getElementsByTagName('v')[0]?.textContent;
        let val;
        if (t === 's') val = shared[+v] ?? '';
        else if (t === 'inlineStr') val = kids(c, 't').map((x) => x.textContent).join('');
        else if (t === 'str') val = v ?? '';
        else if (t === 'b') val = v === '1';
        else if (t === 'e') val = '';
        else val = v === undefined ? '' : (isNaN(+v) ? v : +v);
        row[colIndex(c.getAttribute('r') || 'A1')] = val;
      }
      rows[ri] = row;
    }
    sheets.push({ name: s.getAttribute('name'), rows: Array.from(rows, (r) => r || []) });
  }
  return sheets;
}

export function readCsv(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const delim = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : (first.includes('\t') ? '\t' : ',');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return [{ name: 'CSV', rows }];
}

export async function readSpreadsheet(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.tsv') || name.endsWith('.txt')) return readCsv(await file.text());
  if (name.endsWith('.xlsx') || name.endsWith('.xlsm')) return readXlsx(await file.arrayBuffer());
  if (name.endsWith('.xls')) throw new Error('Old-style .xls files aren\'t supported — open it and save as .xlsx or .csv first.');
  if (name.endsWith('.numbers') || name.endsWith('.ods')) throw new Error('Export it as .xlsx or .csv first (File → Export).');
  try { return await readXlsx(await file.arrayBuffer()); } catch (e) { return readCsv(await file.text()); }
}

// ───────────── understanding the rows
const FIELDS = {
  date: /^(date|day|dato|datum|work ?date|shift date)$|\bdate\b/i,
  type: /type|day ?type|kind|category|activity/i,
  start: /^(start|in|call|call ?time|begin|from|clock ?in|time ?in|start ?time)$|\bstart\b|\bcall\b/i,
  finish: /^(finish|end|out|wrap|to|stop|clock ?out|time ?out|finish ?time|end ?time)$|\bfinish\b|\bend\b|\bwrap\b/i,
  notes: /note|comment|description|remarks|details/i,
  ot: /^(ot|overtime|ot ?hrs|ot ?hours)$/i,
  crew: /^(name|crew|person|employee|staff|operator|who|crew ?member|freelancer)$/i,
};
export const FIELD_LABELS = { date: 'Date', type: 'Type of day', start: 'Start', finish: 'Finish', notes: 'Notes', ot: 'OT hours (override)', crew: 'Crew name' };

/** Find the header row and guess columns. */
export function detect(rows) {
  let best = { row: -1, score: 0, map: {} };
  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const map = {}; let score = 0;
    (rows[r] || []).forEach((v, c) => {
      const s = String(v ?? '').trim(); if (!s || s.length > 40) return;
      for (const [k, re] of Object.entries(FIELDS)) if (map[k] === undefined && re.test(s)) { map[k] = c; score += k === 'date' ? 3 : k === 'start' || k === 'finish' ? 2 : 1; break; }
    });
    if (map.date !== undefined && score > best.score) best = { row: r, score, map };
  }
  return best.row < 0 ? { headerRow: -1, map: {} } : { headerRow: best.row, map: best.map };
}

const pad = (n) => String(n).padStart(2, '0');
export function toIsoDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date && !isNaN(v)) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  if (typeof v === 'number') {
    if (v > 20000 && v < 80000) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 864e5); return d.toISOString().slice(0, 10); }
    return null;
  }
  let s = String(v).trim().replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, '').replace(/\s+/g, ' ');
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = /^(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{2,4})$/.exec(s); // UK order: day/month/year
  if (m) { let y = +m[3]; if (y < 100) y += 2000; const d = +m[1], mo = +m[2]; if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${pad(mo)}-${pad(d)}`; }
  if (!/\d/.test(s) || !/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\b/i.test(s)) return null; // free text must name a month, e.g. "21 Nov 2026"
  const t = Date.parse(s + (/\d{4}/.test(s) ? '' : ' ' + new Date().getFullYear()));
  if (!isNaN(t)) { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  return null;
}
export function toTime(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') {
    const frac = v >= 1 && v < 80000 && v % 1 !== 0 && v > 25 ? v % 1 : v; // a full date-time serial → keep the time part
    if (frac >= 0 && frac < 1) return fmtTime(Math.round(frac * 1440) % 1440);
    if (v >= 1 && v <= 24 && Number.isInteger(v)) return `${v % 24}:00`;
    return null;
  }
  const s = String(v).trim().toLowerCase();
  const m = /^(\d{1,2})(?:[:.h](\d{2}))?(?::(\d{2}))?\s*(am|pm)?$/.exec(s);
  if (!m) return null;
  let h = +m[1]; const mi = +(m[2] || 0);
  if (m[4] === 'pm' && h < 12) h += 12; if (m[4] === 'am' && h === 12) h = 0;
  if (h > 24 || mi > 59) return null;
  return fmtTime((h % 24) * 60 + mi);
}
const TYPE_WORDS = [
  ['Travel', /travel|flight|transit|drive/i], ['Dark', /dark|off|rest|day ?off|free/i], ['Rehearsal', /rehe?a?rs|tech ?run|run ?through|reh\b/i],
  ['Setup', /set ?up|build|load ?in|rig\b|install|prep/i], ['Derig', /de-?rig|load ?out|strike|derig|tear ?down|pack ?down/i], ['Live', /live|show|event|broadcast|match|game|tx\b|on ?air/i],
];
export function toType(v) {
  const s = String(v ?? '').trim(); if (!s) return null;
  const exact = DAY_TYPES.find((t) => t.toLowerCase() === s.toLowerCase()); if (exact) return exact;
  for (const [t, re] of TYPE_WORDS) if (re.test(s)) return t;
  return null;
}

/** -> { days: [{date,type,start,finish,notes,otOverride?, crew?}], skipped: [{row, reason}] } */
export function rowsToDays(rows, headerRow, map) {
  const days = [], skipped = [];
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || []; const get = (k) => (map[k] === undefined || map[k] === '' ? undefined : row[map[k]]);
    if (!row.some((v) => v !== '' && v !== undefined && v !== null)) continue;
    const rawDate = get('date'); const date = toIsoDate(rawDate);
    if (!date) { const label = String(rawDate ?? '').trim(); if (label) skipped.push({ row: r + 1, reason: `"${label.slice(0, 30)}" isn't a date` }); continue; }
    const start = toTime(get('start')), finish = toTime(get('finish'));
    if (start === null || finish === null) { skipped.push({ row: r + 1, reason: `couldn't read the ${start === null ? 'start' : 'finish'} time` }); continue; }
    const d = { date, start: start || '', finish: finish || '' };
    const ty = toType(get('type')); if (ty) d.type = ty;
    const notes = get('notes'); if (notes !== undefined && String(notes).trim()) d.notes = String(notes).trim();
    const ot = get('ot'); if (ot !== undefined && ot !== '' && !isNaN(+ot)) d.otOverride = +ot;
    const crew = get('crew'); if (crew !== undefined && String(crew).trim()) d.crew = String(crew).trim();
    days.push(d);
  }
  return { days, skipped };
}

/** Merge imported days into a timesheet. mode: 'merge' (update dates that match, add new) | 'replace' */
export function mergeDays(existing, incoming, mode = 'merge') {
  const out = mode === 'replace' ? [] : existing.map((d) => ({ ...d }));
  let added = 0, updated = 0, same = 0;
  for (const inc of incoming) {
    const { crew, ...d } = inc;
    const i = out.findIndex((x) => x.date === d.date);
    if (i < 0) { out.push({ type: 'Live', ...d }); added++; continue; }
    const before = JSON.stringify(out[i]);
    out[i] = { ...out[i], ...d };
    if (JSON.stringify(out[i]) === before) same++; else updated++;
  }
  out.sort((a, b) => (a.date < b.date ? -1 : 1));
  return { days: out, added, updated, same };
}

/** Match a name from the sheet to a crew member: exact full name, then first name, then email. */
export function matchCrew(name, people) {
  const n = String(name || '').trim().toLowerCase(); if (!n) return null;
  return people.find((p) => (p.name || '').toLowerCase() === n)
    || people.find((p) => (p.email || '').toLowerCase() === n)
    || people.find((p) => (p.name || '').toLowerCase().split(/\s+/)[0] === n.split(/\s+/)[0])
    || null;
}
