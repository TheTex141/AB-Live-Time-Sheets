/* Hours report — a clean, printable record of hours worked, to send as proof alongside an invoice.
   AB Live look (condensed display type, red LIVE tag, cyan rules, mono figures) on a white page so it prints well. */
import { totals, money, fmtHours, fmtDate } from './calc.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wd = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
const dmy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y.slice(2)}`; };

/**
 * @param {object} o  { a, job, user, company, opts: { money, notes, signature, from, to } }
 */
export function hoursReportHtml({ a, job, user, company = 'AB LIVE', opts = {} }) {
  const cur = job.currency || 'EUR';
  // optional date range
  const inRange = (d) => (!opts.from || d.date >= opts.from) && (!opts.to || d.date <= opts.to);
  const filtered = { ...a, days: (a.days || []).filter(inRange) };
  const t = totals(filtered);
  const rows = t.rows;
  const showMoney = !!opts.money, showNotes = opts.notes !== false && rows.some((r) => (r.day.notes || '').trim());
  const otTotal = rows.reduce((s, r) => s + r.ot, 0);
  const worked = rows.filter((r) => r.minutes).length;
  const first = rows[0]?.day.date, last = rows[rows.length - 1]?.day.date;
  const period = first ? (first === last ? fmtDate(first, 'long') : `${fmtDate(first, 'long')} – ${fmtDate(last, 'long')}`) : '—';
  const m = /^(.*?)\s*(LIVE)$/i.exec(company.trim());
  const brand = user?.billing?.logoUrl
    ? `<div class="plate"><img class="logo" src="${esc(user.billing.logoUrl)}" alt=""></div>`
    : `<div class="wm"><span>${esc(m ? m[1] : company)}</span>${m ? '<span class="live">LIVE</span>' : ''}</div>`;
  const reportNo = `HR-${(job.projectCode || job.id || 'JOB').toString().replace(/\s+/g, '').slice(0, 14).toUpperCase()}-${(user?.name || 'CREW').split(/\s+/).map((w) => w[0]).join('').toUpperCase()}`;

  // group by 7-day block from the first day, with a subtotal row after each week
  const t0 = first ? Date.parse(first + 'T00:00:00Z') : 0;
  const weekOf = (iso) => Math.floor((Date.parse(iso + 'T00:00:00Z') - t0) / 6048e5);
  const nWeeks = rows.length ? weekOf(last) + 1 : 0;
  let body = '';
  for (let w = 0; w < nWeeks; w++) {
    const wr = rows.filter((r) => weekOf(r.day.date) === w);
    if (!wr.length) continue;
    for (const r of wr) {
      const d = r.day, travel = d.type === 'Travel' || d.type === 'Dark';
      body += `<tr class="${travel ? 'travel' : ''}">
        <td class="date"><span class="wd">${wd(d.date)}</span> ${dmy(d.date)}</td>
        <td><span class="type ${esc((d.type || '').toLowerCase())}">${esc(d.type || '')}</span></td>
        <td class="num">${esc(d.start || '—')}</td><td class="num">${esc(d.finish || '—')}</td>
        <td class="num strong">${r.minutes === null ? '—' : fmtHours(r.minutes)}</td>
        <td class="num">${r.ot ? r.ot : ''}</td>
        ${showMoney ? `<td class="num">${money(r.pay, cur)}</td><td class="num">${r.t1Amt + r.t2Amt ? money(r.t1Amt + r.t2Amt, cur) : ''}</td>` : ''}
        ${showNotes ? `<td class="notes">${esc(d.notes || '')}</td>` : ''}
      </tr>`;
    }
    if (nWeeks > 1) {
      const mins = wr.reduce((s, r) => s + (r.minutes || 0), 0), ot = wr.reduce((s, r) => s + r.ot, 0);
      body += `<tr class="sub"><td colspan="4">Week ${w + 1}</td><td class="num">${fmtHours(mins)}</td><td class="num">${ot || ''}</td>${showMoney ? `<td class="num">${money(wr.reduce((s, r) => s + r.pay, 0), cur)}</td><td class="num">${money(wr.reduce((s, r) => s + r.t1Amt + r.t2Amt, 0), cur)}</td>` : ''}${showNotes ? '<td></td>' : ''}</tr>`;
    }
  }
  const rules = { otThreshold: 10, tier1Hours: 2, tier1Mult: 1.5, tier2Mult: 2, ...(a.rules || {}) };
  const tiles = [
    ['Total hours', fmtHours(t.minutes)],
    ['Days', `${t.daysWorked}`, `${worked} worked · ${t.travelDays} travel${t.darkDays ? ` · ${t.darkDays} dark` : ''}`],
    ['Overtime', `${otTotal} hrs`, `after ${rules.otThreshold} hrs/day`],
    ...(showMoney ? [['Total', money(t.base + t.ot, cur), `${money(t.base, cur)} days + ${money(t.ot, cur)} OT`]] : []),
  ];
  const generated = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const sig = opts.signature !== false;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Hours report · ${esc(job.name)} · ${esc(user?.name || '')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600;700&family=Barlow+Condensed:wght@600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap">
<style>
  @page { size: A4; margin: 12mm 12mm 14mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; background: #E9EAEC; font: 12.5px/1.45 'Barlow', Arial, sans-serif; color: #14171C; }
  .page { width: 210mm; min-height: 297mm; margin: 18px auto; background: #fff; box-shadow: 0 4px 30px rgba(0,0,0,.15); }
  .band { display: flex; align-items: center; gap: 18px; padding: 18px 26px; color: #F2F2F2;
    background: radial-gradient(500px 220px at 85% -40%, rgba(46,98,180,.55), transparent 70%), #06080C; }
  .wm { display: flex; align-items: center; gap: 5px; font: 800 26px/1 'Barlow Condensed', 'Arial Narrow', sans-serif; letter-spacing: .02em; }
  .wm .live { background: #E3141F; color: #fff; font-style: italic; font-size: 19px; padding: 3px 6px 2px; border-radius: 3px; }
  .plate { background: #fff; border-radius: 6px; padding: 6px 10px; display: flex; align-items: center; }
  .logo { display: block; max-height: 42px; max-width: 190px; object-fit: contain; }
  .band .title { margin-left: auto; text-align: right; }
  .band .title h1 { margin: 0; font: 800 24px/1 'Barlow Condensed', 'Arial Narrow', sans-serif; letter-spacing: .06em; text-transform: uppercase; }
  .band .title div { font: 500 10.5px 'JetBrains Mono', monospace; color: #A9ACB2; margin-top: 5px; letter-spacing: .08em; }
  .bar { height: 3px; background: linear-gradient(90deg, #E3141F 0 18%, #4DD0E1 18% 100%); }
  .wrap { padding: 20px 26px 26px; }
  .meta { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px 18px; padding-bottom: 16px; border-bottom: 1px solid #E3E5E8; }
  .meta .k, .tile .k { font: 600 9px 'JetBrains Mono', monospace; letter-spacing: .16em; text-transform: uppercase; color: #8A8D93; }
  .meta .v { font-weight: 600; margin-top: 2px; }
  .tiles { display: grid; grid-template-columns: repeat(${tiles.length}, 1fr); gap: 10px; margin: 16px 0 18px; }
  .tile { border: 1px solid #E3E5E8; border-radius: 8px; padding: 10px 12px; }
  .tile:first-child { border-color: #E3141F; box-shadow: inset 3px 0 0 #E3141F; }
  .tile .v { font: 700 24px/1.1 'Barlow Condensed', 'Arial Narrow', sans-serif; margin-top: 5px; }
  .tile .s { font: 500 10px 'JetBrains Mono', monospace; color: #6B6F76; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font: 600 9px 'JetBrains Mono', monospace; letter-spacing: .14em; text-transform: uppercase; color: #0B7C8A;
    padding: 7px 8px; border-bottom: 2px solid #4DD0E1; white-space: nowrap; }
  th.num { text-align: right; }
  td { padding: 6px 8px; border-bottom: 1px solid #EEF0F2; vertical-align: top; }
  tbody tr:nth-child(even):not(.sub):not(.travel) td { background: #F6FCFD; }
  td.num { text-align: right; font: 500 11.5px 'JetBrains Mono', monospace; white-space: nowrap; }
  td.strong { font-weight: 700; }
  td.date { white-space: nowrap; font: 500 11.5px 'JetBrains Mono', monospace; }
  td.date .wd { display: inline-block; width: 30px; color: #8A8D93; }
  td.notes { color: #4A4E55; font-size: 11.5px; }
  .type { display: inline-block; font: 600 9px/16px 'JetBrains Mono', monospace; letter-spacing: .1em; text-transform: uppercase; padding: 0 6px; border-radius: 3px; background: #EEF0F2; color: #3A3E45; }
  .type.live { background: #FDE7E8; color: #B3101A; }
  .type.travel, .type.dark { background: #FFF1DE; color: #9A5B00; }
  tr.travel td { background: #FFFAF2; }
  tr.travel td:first-child { box-shadow: inset 3px 0 0 #FF9900; }
  tr.sub td { background: #F3F3FD; font-weight: 700; font-family: 'Barlow Condensed', 'Arial Narrow', sans-serif; font-size: 13px; letter-spacing: .04em; text-transform: uppercase; border-bottom: 1px solid #DADAF5; }
  tr.sub td.num { font: 600 11.5px 'JetBrains Mono', monospace; }
  tfoot td { border-top: 2px solid #14171C; border-bottom: 0; font-weight: 700; padding-top: 8px; }
  tfoot td.label { font: 800 14px 'Barlow Condensed', 'Arial Narrow', sans-serif; letter-spacing: .06em; text-transform: uppercase; }
  .foot { display: grid; grid-template-columns: ${sig ? '1fr 1fr' : '1fr'}; gap: 26px; margin-top: 22px; }
  .rulesbox { font-size: 11px; color: #5A5E65; }
  .sig { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
  .sig div { border-bottom: 1px solid #14171C; height: 38px; }
  .sig span { display: block; font: 600 9px 'JetBrains Mono', monospace; letter-spacing: .14em; text-transform: uppercase; color: #8A8D93; margin-top: 5px; }
  .gen { margin-top: 20px; padding-top: 10px; border-top: 1px solid #E3E5E8; font: 500 9.5px 'JetBrains Mono', monospace; color: #8A8D93; display: flex; justify-content: space-between; }
  .ctl { position: sticky; top: 0; z-index: 5; display: flex; gap: 8px; justify-content: center; padding: 10px; background: #0E1117; }
  .ctl button { font: 700 13px 'Barlow Condensed', Arial; letter-spacing: .08em; text-transform: uppercase; padding: 8px 14px; border-radius: 6px; border: 1px solid #2A2E37; background: #1A1F29; color: #fff; cursor: pointer; }
  .ctl button.p { background: #E3141F; border-color: #E3141F; }
  thead { display: table-header-group; } tr { break-inside: avoid; }
  @media print { body { background: #fff; } .page { margin: 0; box-shadow: none; width: auto; min-height: 0; } .ctl { display: none; } }
</style></head><body>
<div class="ctl"><button class="p" onclick="print()">Print / Save as PDF</button><button onclick="close()">Close</button></div>
<div class="page">
  <div class="band">${brand}<div class="title"><h1>Hours report</h1><div>${esc(reportNo)}</div></div></div>
  <div class="bar"></div>
  <div class="wrap">
    <div class="meta">
      <div><div class="k">Crew</div><div class="v">${esc(user?.billing?.legalName || user?.name || '')}</div></div>
      <div><div class="k">Role</div><div class="v">${esc(a.role || job.role || '—')}</div></div>
      <div><div class="k">Job</div><div class="v">${esc(job.name)}</div></div>
      <div><div class="k">Client</div><div class="v">${esc(job.billTo?.name || '—')}</div></div>
      <div><div class="k">Period</div><div class="v">${esc(period)}</div></div>
      <div><div class="k">Location</div><div class="v">${esc(job.location || '—')}</div></div>
      <div><div class="k">Project code</div><div class="v">${esc(job.projectCode || '—')}</div></div>
      <div><div class="k">PO number</div><div class="v">${esc(job.po || '—')}</div></div>
    </div>
    <div class="tiles">${tiles.map(([k, v, s]) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div>${s ? `<div class="s">${esc(s)}</div>` : ''}</div>`).join('')}</div>
    <table>
      <thead><tr><th>Date</th><th>Type</th><th class="num">Start</th><th class="num">Finish</th><th class="num">Hours</th><th class="num">OT hrs</th>
        ${showMoney ? `<th class="num">Day rate</th><th class="num">Overtime</th>` : ''}${showNotes ? '<th>Notes</th>' : ''}</tr></thead>
      <tbody>${body || `<tr><td colspan="9" style="text-align:center;color:#8A8D93;padding:24px">No days in this period.</td></tr>`}</tbody>
      <tfoot><tr><td class="label" colspan="4">Total</td><td class="num">${fmtHours(t.minutes)}</td><td class="num">${otTotal || ''}</td>
        ${showMoney ? `<td class="num">${money(t.base, cur)}</td><td class="num">${money(t.ot, cur)}</td>` : ''}${showNotes ? '<td></td>' : ''}</tr></tfoot>
    </table>
    <div class="foot">
      <div class="rulesbox">Hours are finish minus start; a finish after midnight counts into the next day. Overtime is counted after ${esc(rules.otThreshold)} hours per working day${rules.otRounding === 'exact' ? '' : ', per started hour'}; travel and dark days carry no overtime.${showMoney ? ` Overtime is paid at ×${esc(rules.tier1Mult)} for the first ${esc(rules.tier1Hours)} hours and ×${esc(rules.tier2Mult)} after, based on the day rate ÷ ${esc(rules.otBaseHours || 10)}.` : ''}</div>
      ${sig ? `<div class="sig"><div></div><div></div><span>Crew signature &amp; date</span><span>Approved by &amp; date</span></div>` : ''}
    </div>
    <div class="gen"><span>${esc(company)} · Timesheets</span><span>Generated ${esc(generated)}</span></div>
  </div>
</div></body></html>`;
}

export function openHoursReport(args, win) {
  const w = win || window.open('', '_blank');
  if (!w) throw new Error('Your browser blocked the pop-up — allow pop-ups for this site to open the report.');
  w.document.open(); w.document.write(hoursReportHtml(args)); w.document.close();
  return w;
}
