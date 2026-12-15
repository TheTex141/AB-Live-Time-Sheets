/* Google Sheets export — builds a spreadsheet laid out and styled like the Dreamhack tracker
   (Main Time Sheet · Final Result Pre OT · OT Calc · FINAL MATH) with live formulas, and an
   invoice tab in the layout of the EFG invoice. Pure request builders + a small API client. */
import { totals, DAY_TYPES, NO_OT_TYPES, CURRENCIES, parseTime, serialDate, defaultRules, isHourly, hourRateFor } from './calc.js';

// ── palette taken from the example sheets
const C = { frame: '#434343', cyan: '#4dd0e1', band: '#e0f7fa', travel: '#ff9900', purple: '#8989eb', lilac: '#e8e7fc',
  yes: '#b7e1cd', no: '#f4cccc', white: '#ffffff', grey: '#666666', text: '#000000' };
const ch = (v) => Math.round((v / 255) * 1000) / 1000;
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); const o = {}; const r = ch((n >> 16) & 255), g = ch((n >> 8) & 255), b = ch(n & 255); if (r) o.red = r; if (g) o.green = g; if (b) o.blue = b; return o; };
export const colL = (c) => { let s = ''; c += 1; while (c) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };
const A1 = (r, c) => `${colL(c)}${r + 1}`; // 0-based → A1
const q = (title) => `'${title.replace(/'/g, "''")}'`;
const TIME = { type: 'TIME', pattern: 'h:mm' };
const DUR = { type: 'TIME', pattern: '[h]:mm:ss' };
const DATE = { type: 'DATE', pattern: 'dddd", "dd"/ "mm"/"yy' };
const curFmt = (cur) => ({ type: 'CURRENCY', pattern: (CURRENCIES[cur] || CURRENCIES.EUR).pattern });

class Grid {
  constructor(sheetId, font) { this.sheetId = sheetId; this.font = font; this.cells = new Map(); this.merges = []; this.borders = []; this.maxR = 0; this.maxC = 0; this.widths = []; this.cond = []; this.checks = []; }
  set(r, c, cell) {
    const k = r + ',' + c;
    this.cells.set(k, { ...(this.cells.get(k) || {}), ...cell });
    this.maxR = Math.max(this.maxR, r); this.maxC = Math.max(this.maxC, c);
    return this;
  }
  fill(r0, c0, r1, c1, cell) { for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) this.set(r, c, cell); }
  merge(r0, c0, r1, c1) { this.merges.push({ sheetId: this.sheetId, startRowIndex: r0, endRowIndex: r1 + 1, startColumnIndex: c0, endColumnIndex: c1 + 1 }); }
  range(r0, c0, r1, c1) { return { sheetId: this.sheetId, startRowIndex: r0, endRowIndex: r1 + 1, startColumnIndex: c0, endColumnIndex: c1 + 1 }; }
  cellData(cell) {
    const out = {};
    if (cell) {
      if (cell.f !== undefined) out.userEnteredValue = { formulaValue: cell.f };
      else if (typeof cell.v === 'number') out.userEnteredValue = { numberValue: cell.v };
      else if (typeof cell.v === 'boolean') out.userEnteredValue = { boolValue: cell.v };
      else if (cell.v !== undefined && cell.v !== null && cell.v !== '') out.userEnteredValue = { stringValue: String(cell.v) };
    }
    if (!cell) return out;
    const tf = {};
    if (cell.font) tf.fontFamily = cell.font;
    if (cell.bold) tf.bold = true;
    if (cell.size) tf.fontSize = cell.size;
    if (cell.fg) tf.foregroundColor = rgb(cell.fg);
    const f = {};
    if (Object.keys(tf).length) f.textFormat = tf;
    if (cell.va) f.verticalAlignment = cell.va;
    if (cell?.bg) f.backgroundColor = rgb(cell.bg);
    if (cell?.nf) f.numberFormat = cell.nf;
    if (cell?.h) f.horizontalAlignment = cell.h;
    if (cell?.wrap) f.wrapStrategy = 'WRAP';
    if (cell?.rotate) f.textRotation = { angle: cell.rotate };
    if (Object.keys(f).length) out.userEnteredFormat = f;
    return out;
  }
  requests(rowCount) {
    const rows = [];
    for (let r = 0; r <= this.maxR; r++) {
      const values = [];
      for (let c = 0; c <= this.maxC; c++) values.push(this.cellData(this.cells.get(r + ',' + c)));
      rows.push({ values });
    }
    const reqs = [
      { updateSheetProperties: { properties: { sheetId: this.sheetId, gridProperties: { hideGridlines: true, rowCount: Math.max(rowCount || 0, this.maxR + 1), columnCount: this.maxC + 1 } }, fields: 'gridProperties.hideGridlines,gridProperties.rowCount,gridProperties.columnCount' } },
      { updateCells: { rows, fields: 'userEnteredValue,userEnteredFormat', start: { sheetId: this.sheetId, rowIndex: 0, columnIndex: 0 } } },
      { repeatCell: { range: this.range(0, 0, this.maxR, this.maxC), cell: { userEnteredFormat: { textFormat: { fontFamily: this.font } } }, fields: 'userEnteredFormat.textFormat.fontFamily' } },
      ...this.widths.map((px, i) => (px ? { updateDimensionProperties: { range: { sheetId: this.sheetId, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } } : null)).filter(Boolean),
      ...this.merges.map((range) => ({ mergeCells: { range, mergeType: 'MERGE_ALL' } })),
      ...this.borders.map((b) => ({ updateBorders: b })),
      ...this.checks.map((range) => ({ setDataValidation: { range, rule: { condition: { type: 'BOOLEAN' }, strict: true } } })),
      ...this.cond.map((rule, index) => ({ addConditionalFormatRule: { rule, index } })),
    ];
    return reqs;
  }
}

/** Frame like the example: dark top row, dark left column, dark separator columns, dark bottom row. */
function frame(g, bottom, sepCols) {
  const fr = { bg: C.frame, fg: C.white, v: '' };
  for (let c = 0; c <= g.maxC; c++) { g.set(0, c, fr); g.set(bottom, c, fr); }
  for (let r = 0; r <= bottom; r++) for (const c of [0, ...sepCols]) if (!g.cells.get(r + ',' + c)?.keep) g.set(r, c, { ...fr, ...(g.cells.get(r + ',' + c)?.v ? { v: g.cells.get(r + ',' + c).v } : {}) });
}

const T = { main: 'Main Time Sheet', fin: 'Final Result Pre OT', ot: 'OT Calc', math: 'FINAL MATH' };

/**
 * Build the four-tab timesheet export.
 * @returns {{title:string, sheets:Array, requests:Array}}
 */
export function buildTimesheetExport({ a, job, user, ids = [101, 102, 103, 104], fxPair }) {
  const cur = job.currency || 'EUR';
  const home = a.homeCurrency || user?.billing?.homeCurrency || 'GBP';
  const sym = (CURRENCIES[cur] || { symbol: cur }).symbol.trim();
  const hsym = (CURRENCIES[home] || { symbol: home }).symbol.trim();
  const money = curFmt(cur), hmoney = curFmt(home);
  const t = totals(a);
  const days = t.rows.map((r) => r.day);
  const N = Math.max(days.length, 1);
  const R0 = 2, RL = R0 + N - 1; // first & last data row (0-based)
  const rules = { ...defaultRules(), ...(a.rules || {}) };
  const hourly = isHourly(a), otOn = rules.otEnabled !== false;
  const sameCur = cur === home;
  const fxF = sameCur ? '1' : a.fxLive === false ? String(Number(a.fxRate) || 1) : `IFERROR(GOOGLEFINANCE("CURRENCY:${cur}${home}"),${Number(a.fxRate) || 1})`;
  const F = 'Oswald';
  const band = (i, type) => (type === 'Travel' || type === 'Dark' ? C.travel : i % 2 === 1 ? C.band : undefined);
  const hdr = (v, size = 12) => ({ v, bg: C.cyan, bold: true, size });

  // ───────────── Main Time Sheet
  const m = new Grid(ids[0], F);
  m.widths = [100, 139, 100, 100, 100, 100, 22, 100, 100, 22];
  ['Date', 'Start', 'Finish', 'Type of day', 'Hours'].forEach((v, i) => m.set(1, 1 + i, hdr(v)));
  m.set(1, 7, { v: 'Week', bg: C.purple, bold: true, size: 11 });
  m.set(1, 8, { v: 'Total Hours', bg: C.purple, bold: true, size: 11 });
  days.forEach((d, i) => {
    const r = R0 + i, bg = band(i, d.type), s = parseTime(d.start), f = parseTime(d.finish);
    m.set(r, 1, { v: serialDate(d.date), nf: DATE, bg });
    m.set(r, 2, { v: s === null ? '' : s / 1440, nf: TIME, bg, h: 'RIGHT' });
    m.set(r, 3, { v: f === null ? '' : f / 1440, nf: TIME, bg, h: 'RIGHT' });
    m.set(r, 4, { v: d.type || '', bg });
    m.set(r, 5, { f: `=IF(OR(C${r + 1}="",D${r + 1}=""),"",IF(D${r + 1}<C${r + 1},D${r + 1}+1-C${r + 1},D${r + 1}-C${r + 1}))`, nf: DUR, bg });
  });
  // weeks (7-day blocks from the first day)
  const weekRows = [];
  if (days.length) {
    const t0 = Date.parse(days[0].date + 'T00:00:00Z');
    days.forEach((d, i) => { const w = Math.floor((Date.parse(d.date + 'T00:00:00Z') - t0) / 6048e5); (weekRows[w] = weekRows[w] || []).push(R0 + i); });
  }
  weekRows.forEach((rs, w) => {
    const r = R0 + w, bg = w % 2 === 1 ? C.lilac : undefined;
    m.set(r, 7, { v: w + 1, bg, h: 'CENTER' });
    m.set(r, 8, { f: `=SUM(F${rs[0] + 1}:F${rs[rs.length - 1] + 1})`, nf: DUR, bg });
  });
  const mTotalRow = R0 + weekRows.length + 1;
  m.set(mTotalRow, 7, { v: 'Total', bg: C.purple, bold: true, h: 'CENTER' });
  m.set(mTotalRow, 8, { f: `=SUM(F${R0 + 1}:F${RL + 1})`, nf: DUR, bg: C.lilac, bold: true });
  const mBottom = Math.max(RL, mTotalRow) + 1;
  m.maxC = 9;
  frame(m, mBottom, [6, 9]);
  m.set(R0, 0, { v: `${job.name || ''}${user?.name ? ' · ' + user.name : ''}`, bg: C.frame, fg: C.white, bold: true, size: 18, rotate: 90, h: 'CENTER' });
  m.merge(R0, 0, mBottom - 1, 0);

  // ───────────── Final Result Pre OT
  const fz = new Grid(ids[1], F);
  fz.widths = [22, 139, 100, 100, 100, 103, 95, 22, 150, 100, 22, 150, 100, 22];
  ['Date', 'Start', 'Finish', 'Type of day', 'Hours', 'Pay Per Day'].forEach((v, i) => fz.set(1, 1 + i, hdr(v, 11)));
  const rateR0 = 1, rateRL = rateR0 + DAY_TYPES.length - 1;
  DAY_TYPES.forEach((ty, i) => {
    fz.set(rateR0 + i, 8, { v: ty });
    fz.set(rateR0 + i, 8, { v: hourly ? `${ty} (per hour)` : ty });
    fz.set(rateR0 + i, 9, { v: hourly ? hourRateFor(a, ty) : Number(a.rates?.[ty] ?? (ty === 'Travel' || ty === 'Dark' ? a.dayRate / 2 : a.dayRate)) || 0, nf: money });
  });
  const rateKey = (r) => (hourly ? `E${r}&" (per hour)"` : `E${r}`);
  const roundH = (x) => ({ quarter: `CEILING(${x},0.25)`, half: `CEILING(${x},0.5)`, up: `CEILING(${x},1)`, nearest: `ROUND(${x},0)`, nearest15: `MROUND(${x},0.25)` }[rules.hourRounding] || `ROUND(${x},2)`);
  const rateRange = `$I$${rateR0 + 1}:$J$${rateRL + 1}`;
  days.forEach((d, i) => {
    const r = R0 + i, bg = band(i, d.type), mr = `${q(T.main)}!`;
    fz.set(r, 1, { f: `=${mr}B${r + 1}`, nf: DATE, bg });
    fz.set(r, 2, { f: `=IF(${mr}C${r + 1}="","",${mr}C${r + 1})`, nf: TIME, bg, h: 'RIGHT' });
    fz.set(r, 3, { f: `=IF(${mr}D${r + 1}="","",${mr}D${r + 1})`, nf: TIME, bg, h: 'RIGHT' });
    fz.set(r, 4, { f: `=${mr}E${r + 1}`, bg });
    fz.set(r, 5, { f: `=${mr}F${r + 1}`, nf: DUR, bg });
    const payOv = d.payOverride !== undefined && d.payOverride !== null && d.payOverride !== '';
    if (payOv) fz.set(r, 6, { v: Number(d.payOverride) || 0, nf: money, bg });
    else if (hourly) {
      const hrs = `ROUND(F${r + 1}*24,4)`;
      const paid = otOn && !NO_OT_TYPES.includes(d.type) ? `MIN(${hrs},${Number(rules.otThreshold)})` : hrs;
      fz.set(r, 6, { f: `=IF(F${r + 1}="",0,ROUND(${roundH(paid)}*IFERROR(VLOOKUP(${rateKey(r + 1)},${rateRange},2,FALSE),0),2))`, nf: money, bg });
    } else fz.set(r, 6, { f: `=IFERROR(VLOOKUP(${rateKey(r + 1)},${rateRange},2,FALSE),0)`, nf: money, bg });
  });
  const fBase = RL + 1, fGrand = RL + 2;
  fz.set(fBase, 5, { v: 'Total Base Rate:', size: 11 });
  fz.set(fBase, 6, { f: `=SUM(G${R0 + 1}:G${RL + 1})`, nf: money, size: 11 });
  fz.set(fGrand, 5, { v: 'Grand Total:', bold: true, size: 11, bg: C.band });
  fz.set(fGrand, 6, { f: `=G${fBase + 1}`, nf: money, bold: true, size: 11, bg: C.band });
  // FX
  fz.set(1, 11, { v: sameCur ? 'CURRENCY RATE' : `${cur} TO ${home} RATE${a.fxLive === false ? ' (FIXED)' : ''}`, bold: true, size: 11 }); fz.merge(1, 11, 1, 12);
  fz.set(2, 11, { f: `=${fxF}`, h: 'CENTER' }); fz.merge(2, 11, 2, 12);
  fz.set(3, 11, { f: '=IFERROR(1/L3,"")', fg: C.frame, h: 'CENTER' }); fz.merge(3, 11, 3, 12);
  const FXC = `${q(T.fin)}!$L$3`;
  // ledgers on the right, mirrored in home currency
  let rr = rateRL + 2;
  const ledger = (title, items, totalRowOut) => {
    fz.set(rr, 8, { v: `${title} (${sym})`, bold: true, size: 11 }); fz.merge(rr, 8, rr, 9);
    fz.set(rr, 11, { v: `${title} (${hsym})`, bold: true, size: 11 }); fz.merge(rr, 11, rr, 12);
    rr++;
    [8, 11].forEach((c) => { fz.set(rr, c, { v: 'Date', bold: true }); fz.set(rr, c + 1, { v: 'Amount', bold: true }); });
    rr++;
    const first = rr, n = Math.max(items.length, 3);
    for (let i = 0; i < n; i++) {
      const it = items[i];
      fz.set(rr, 8, it ? { v: it.date ? serialDate(it.date) : '', nf: { type: 'DATE', pattern: 'dd/mm/yy' }, h: 'LEFT' } : {});
      fz.set(rr, 9, it ? { v: Number(it.amount) || 0, nf: money } : { nf: money });
      fz.set(rr, 11, { f: `=IF(I${rr + 1}="","",I${rr + 1})`, nf: { type: 'DATE', pattern: 'dd/mm/yy' }, h: 'LEFT' });
      fz.set(rr, 12, { f: `=IF(J${rr + 1}="","",J${rr + 1}*$L$3)`, nf: hmoney });
      rr++;
    }
    fz.set(rr, 8, { v: 'Total', bold: true, size: 11 }); fz.set(rr, 9, { f: `=SUM(J${first + 1}:J${rr})`, nf: money });
    fz.set(rr, 11, { v: 'Total', bold: true, size: 11 }); fz.set(rr, 12, { f: `=SUM(M${first + 1}:M${rr})`, nf: hmoney });
    totalRowOut.row = rr; totalRowOut.first = first; totalRowOut.last = rr - 1;
    rr += 2;
  };
  const balRow = rr;
  fz.set(balRow, 8, { v: `Total Balance Calc (${sym})`, bold: true, size: 11 }); fz.merge(balRow, 8, balRow, 9);
  fz.set(balRow, 11, { v: `Total Balance Calc (${hsym})`, bold: true, size: 11 }); fz.merge(balRow, 11, balRow, 12);
  rr = balRow + 4;
  const invT = {}, paidT = {};
  ledger('Currently Invoiced', a.invoices || [], invT);
  ledger('Currently Paid', a.payments || [], paidT);
  fz.set(balRow + 1, 8, { v: 'Grand Total:', bold: true, size: 11 });
  fz.set(balRow + 1, 9, { f: `=G${fGrand + 1}`, nf: money, bold: true });
  fz.set(balRow + 1, 11, { v: 'Grand Total:', bold: true, size: 11 });
  fz.set(balRow + 1, 12, { f: `=J${balRow + 2}*$L$3`, nf: hmoney, bold: true });
  fz.set(balRow + 2, 8, { v: 'Remaining' });
  fz.set(balRow + 2, 9, { f: `=J${balRow + 2}-J${paidT.row + 1}`, nf: money });
  fz.set(balRow + 2, 11, { v: 'Remaining' });
  fz.set(balRow + 2, 12, { f: `=M${balRow + 2}-M${paidT.row + 1}`, nf: hmoney });
  fz.maxC = 13;
  const fBottom = Math.max(fGrand, rr - 1) + 1;
  frame(fz, fBottom, [7, 10, 13]);

  // ───────────── OT Calc
  const o = new Grid(ids[2], F);
  o.widths = [27, 139, 100, 100, 100, 65, 120, 110, 150, 150, 27, 170, 100, 27];
  const t1h = Number(rules.tier1Hours);
  ['Date', 'Start', 'Finish', 'Total Time', 'OT', `OT First ${t1h}hrs ${sym}`, `After ${t1h} Hrs`, `Invoiced First ${t1h}hrs?`, `Invoiced After ${t1h}hrs?`]
    .forEach((v, i) => o.set(1, 1 + i, hdr(v, i < 3 ? 11 : 12)));
  o.set(1, 11, { v: 'REFERENCING', bold: true, size: 12 });
  // referencing block (column L labels, M values)
  const ref = {};
  const refRows = [
    ['t1rate', `OT First ${t1h}hrs`, null, money],
    ['t2rate', `OT After ${t1h}hrs`, null, money],
    ['worked', 'Days Worked', `=COUNTA(${q(T.main)}!E${R0 + 1}:E${RL + 1})`],
    ['travel', 'Travel Days', `=COUNTIF(${q(T.main)}!E${R0 + 1}:E${RL + 1},"Travel")`],
    ['dark', 'Dark Days', `=COUNTIF(${q(T.main)}!E${R0 + 1}:E${RL + 1},"Dark")`],
    hourly ? ['rate', 'Hourly Rate', Number(a.hourlyRate) || 0, money] : ['rate', 'Day Rate', Number(a.dayRate) || 0, money],
    ['th', 'OT starts after (hrs)', Number(rules.otThreshold)],
    hourly ? ['base', 'Hourly rate ÷', 1] : ['base', 'OT hourly base (hrs)', Number(rules.otBaseHours)],
    ['t1h', 'First tier (hrs)', t1h],
    ['m1', 'First tier multiplier', Number(rules.tier1Mult)],
    ['m2', 'After tier multiplier', Number(rules.tier2Mult)],
  ];
  refRows.forEach(([k], i) => { ref[k] = `$M$${2 + i + 1}`; });
  refRows.forEach(([k, label, val, nf], i) => {
    const r = 2 + i;
    o.set(r, 11, { v: label });
    if (k === 't1rate') o.set(r, 12, { f: `=(${ref.rate}/${ref.base})*${ref.m1}`, nf });
    else if (k === 't2rate') o.set(r, 12, { f: `=(${ref.rate}/${ref.base})*${ref.m2}`, nf });
    else if (typeof val === 'string') o.set(r, 12, { f: val });
    else o.set(r, 12, { v: val, nf });
  });
  const roundExpr = (x) => ({
    exact: `ROUND(${x},2)`, nearest: `ROUND(${x},0)`, quarter: `CEILING(${x},0.25)`, half: `CEILING(${x},0.5)`, down: `ROUNDDOWN(${x},0)`,
  }[rules.otRounding] || `ROUNDUP(${x},0)`);
  const flags = a.otInvoiced || {};
  days.forEach((d, i) => {
    const r = R0 + i, bg = band(i, d.type), mr = `${q(T.main)}!`, n = r + 1;
    o.set(r, 1, { f: `=${mr}B${n}`, nf: DATE, bg });
    o.set(r, 2, { f: `=IF(${mr}C${n}="","",${mr}C${n})`, nf: TIME, bg, h: 'RIGHT' });
    o.set(r, 3, { f: `=IF(${mr}D${n}="","",${mr}D${n})`, nf: TIME, bg, h: 'RIGHT' });
    o.set(r, 4, { f: `=${mr}F${n}`, nf: { type: 'TIME', pattern: '[h]:mm' }, bg });
    const ov = d.otOverride !== undefined && d.otOverride !== null && d.otOverride !== '';
    if (!otOn || NO_OT_TYPES.includes(d.type)) o.set(r, 5, { v: 0, bg, h: 'CENTER' });
    else if (ov) o.set(r, 5, { v: Number(d.otOverride) || 0, bg, h: 'CENTER' });
    else o.set(r, 5, { f: `=IF(E${n}="",0,IF(ROUND(E${n}*24,4)<=${ref.th},0,${roundExpr(`ROUND(E${n}*24,4)-${ref.th}`)}))`, bg, h: 'CENTER' });
    o.set(r, 6, { f: `=MIN(F${n},${ref.t1h})*${ref.t1rate}`, nf: money, bg });
    o.set(r, 7, { f: `=MAX(0,F${n}-${ref.t1h})*${ref.t2rate}`, nf: money, bg });
    o.set(r, 8, { v: !!flags[d.date]?.t1, h: 'CENTER' });
    o.set(r, 9, { v: !!flags[d.date]?.t2, h: 'CENTER' });
  });
  o.checks.push(o.range(R0, 8, RL, 9));
  o.cond.push({ ranges: [o.range(R0, 8, RL, 9)], booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=I${R0 + 1}=TRUE` }] }, format: { backgroundColor: rgb(C.yes) } } });
  o.cond.push({ ranges: [o.range(R0, 8, RL, 9)], booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=I${R0 + 1}=FALSE` }] }, format: { backgroundColor: rgb(C.no) } } });
  let orow = 2 + refRows.length + 1;
  o.set(orow, 11, { v: 'TOTALS', bold: true, size: 12 }); orow++;
  const oT1 = orow, oT2 = orow + 1, oTot = orow + 2;
  o.set(oT1, 11, { v: `OT First ${t1h}hrs` }); o.set(oT1, 12, { f: `=SUM(G${R0 + 1}:G${RL + 1})`, nf: money });
  o.set(oT2, 11, { v: `OT After ${t1h}hrs` }); o.set(oT2, 12, { f: `=SUM(H${R0 + 1}:H${RL + 1})`, nf: money });
  o.set(oTot, 11, { v: 'Total OT', bold: true }); o.set(oTot, 12, { f: `=M${oT1 + 1}+M${oT2 + 1}`, nf: money, bold: true });
  orow = oTot + 2;
  o.set(orow, 11, { v: 'FINAL RATE CALC', bold: true, size: 12 }); orow++;
  const oDays = orow, oOT = orow + 1, oExp = orow + 2, oDisc = orow + 3, oFinal = orow + 4;
  o.set(oDays, 11, { v: 'Day Rates' }); o.set(oDays, 12, { f: `=${q(T.fin)}!G${fBase + 1}`, nf: money });
  o.set(oOT, 11, { v: 'Overtime' }); o.set(oOT, 12, { f: `=M${oTot + 1}`, nf: money });
  o.set(oExp, 11, { v: 'Expenses' }); o.set(oExp, 12, { v: t.expenses, nf: money });
  o.set(oDisc, 11, { v: 'Discount' }); o.set(oDisc, 12, { v: t.discount, nf: money });
  o.set(oFinal, 11, { v: 'Final Total', bold: true }); o.set(oFinal, 12, { f: `=M${oDays + 1}+M${oOT + 1}+M${oExp + 1}-M${oDisc + 1}`, nf: money, bold: true });
  orow = oFinal + 2;
  o.set(orow, 11, { v: 'Invoiced Total', bold: true, size: 12 }); orow++;
  o.set(orow, 11, { v: 'Invoice', bold: true }); o.set(orow, 12, { v: 'Amount', bold: true }); orow++;
  const oInv0 = orow;
  (a.invoices?.length ? a.invoices : [null]).forEach((inv) => {
    o.set(orow, 11, { v: inv ? `#${inv.no || ''}${inv.date ? ' · ' + inv.date.split('-').reverse().join('/') : ''}` : '' });
    o.set(orow, 12, { v: inv ? Number(inv.amount) || 0 : '', nf: money }); orow++;
  });
  o.set(orow, 11, { v: 'Total', bold: true }); o.set(orow, 12, { f: `=SUM(M${oInv0 + 1}:M${orow})`, nf: money, bold: true });
  o.maxC = 13;
  frame(o, Math.max(RL, orow) + 1, [10, 13]);

  // ───────────── FINAL MATH
  const fm = new Grid(ids[3], F);
  fm.widths = [27, 160, 120, 27, 160, 120, 27];
  const fr = `${q(T.fin)}!`;
  fm.set(1, 1, { v: 'FINAL MATH', bold: true, size: 12 }); fm.merge(1, 1, 1, 2);
  const L = [
    ['Total Hours', `=${q(T.main)}!I${mTotalRow + 1}`, DUR],
    ['Total Pay Days', `=${fr}G${fBase + 1}`, money],
    ['Total Pay OT', `=${q(T.ot)}!M${oTot + 1}`, money],
    ['Expenses', `=${q(T.ot)}!M${oExp + 1}`, money],
    ['Discount', `=${q(T.ot)}!M${oDisc + 1}`, money],
  ];
  L.forEach(([lab, f, nf], i) => { fm.set(2 + i, 1, { v: lab }); fm.set(2 + i, 2, { f, nf }); });
  const fmFinal = 2 + L.length;
  fm.set(fmFinal, 1, { v: 'Final Total', bold: true }); fm.set(fmFinal, 2, { f: `=C4+C5+C6-C7`, nf: money, bold: true });
  let b = fmFinal + 2;
  fm.set(b, 1, { v: `Total Balance Calc (${sym})`, bold: true, size: 11 }); fm.merge(b, 1, b, 2);
  fm.set(b + 1, 1, { v: 'Grand Total:', bold: true, size: 11 }); fm.set(b + 1, 2, { f: `=C${fmFinal + 1}`, nf: money, bold: true });
  const fmRemE = b + 2;
  fm.set(fmRemE, 1, { v: 'Remaining' });
  b += 4;
  fm.set(b, 1, { v: `Total Balance Calc (${hsym})`, bold: true, size: 11 }); fm.merge(b, 1, b, 2);
  fm.set(b + 1, 1, { v: 'Grand Total:', bold: true, size: 11 }); fm.set(b + 1, 2, { f: `=C${fmFinal + 1}*${FXC}`, nf: hmoney, bold: true });
  const fmRemH = b + 2;
  fm.set(fmRemH, 1, { v: 'Remaining' });
  b += 4;
  fm.set(b, 1, { v: 'TOTAL OT', bold: true, size: 12 }); fm.merge(b, 1, b, 2);
  fm.set(b + 1, 1, { v: `OT First ${t1h}hrs` }); fm.set(b + 1, 2, { f: `=${q(T.ot)}!M${oT1 + 1}`, nf: money });
  fm.set(b + 2, 1, { v: `OT After ${t1h}hrs` }); fm.set(b + 2, 2, { f: `=${q(T.ot)}!M${oT2 + 1}`, nf: money });
  fm.set(b + 3, 1, { v: 'Total OT', bold: true }); fm.set(b + 3, 2, { f: `=${q(T.ot)}!M${oTot + 1}`, nf: money, bold: true });
  const leftBottom = b + 3;
  // right column: ledgers pulled from Final Result Pre OT
  let e = 1;
  const fmLedger = (title, src, symb, valCol, fmt) => {
    fm.set(e, 4, { v: `${title} (${symb})`, bold: true, size: 11 }); fm.merge(e, 4, e, 5); e++;
    fm.set(e, 4, { v: 'Date', bold: true }); fm.set(e, 5, { v: 'Amount', bold: true }); e++;
    const first = e;
    for (let r = src.first; r <= src.last; r++) {
      fm.set(e, 4, { f: `=IF(${fr}I${r + 1}="","",${fr}I${r + 1})`, nf: { type: 'DATE', pattern: 'dd/mm/yy' }, h: 'LEFT' });
      fm.set(e, 5, { f: `=IF(${fr}${valCol}${r + 1}="","",${fr}${valCol}${r + 1})`, nf: fmt }); e++;
    }
    fm.set(e, 4, { v: 'Total', bold: true, size: 11 }); fm.set(e, 5, { f: `=SUM(F${first + 1}:F${e})`, nf: fmt });
    const tot = e; e += 2; return tot;
  };
  fmLedger('Currently Invoiced', invT, sym, 'J', money);
  const paidE = fmLedger('Currently Paid', paidT, sym, 'J', money);
  fmLedger('Currently Invoiced', invT, hsym, 'M', hmoney);
  const paidH = fmLedger('Currently Paid', paidT, hsym, 'M', hmoney);
  fm.set(fmRemE, 2, { f: `=C${fmRemE}-F${paidE + 1}`, nf: money });
  fm.set(fmRemH, 2, { f: `=C${fmRemH}-F${paidH + 1}`, nf: hmoney });
  fm.maxC = 6;
  frame(fm, Math.max(leftBottom, e - 1) + 1, [3, 6]);

  const grids = [[m, T.main], [fz, T.fin], [o, T.ot], [fm, T.math]];
  const title = `${job.name || 'Timesheet'}${user?.name ? ' — ' + user.name : ''}`;
  return {
    title,
    sheets: grids.map(([g, name], index) => ({ properties: { sheetId: g.sheetId, title: name, index, gridProperties: { rowCount: g.maxR + 1, columnCount: g.maxC + 1, hideGridlines: true } } })),
    requests: grids.flatMap(([g]) => g.requests()),
  };
}

/** Invoice tab in the layout of the EFG invoice (Arial, grey labels, dotted rules, boxed info). */
export function buildInvoiceExport(inv, sheetId = 201) {
  const g = new Grid(sheetId, 'Arial');
  g.widths = [129, 100, 100, 100, 100, 100, 100, 100, 100];
  const money = curFmt(inv.currency || 'EUR');
  const grey = (v, size) => ({ v, fg: C.grey, ...(size ? { size } : {}) });
  const longDate = { type: 'DATE', pattern: 'mmmm" "d", "yyyy' };
  if (inv.logoUrl && /^https?:\/\//.test(inv.logoUrl)) g.set(2, 0, { f: `=IMAGE("${inv.logoUrl.replace(/"/g, '')}")`, h: 'CENTER' });
  g.merge(2, 0, 9, 2);
  g.set(4, 5, { v: `Invoice #${inv.no}`, size: 21, h: 'RIGHT' }); g.merge(4, 5, 4, 6);
  g.set(5, 5, grey('Invoice Date')); g.set(5, 6, inv.date ? { v: serialDate(inv.date), nf: longDate, h: 'LEFT' } : {}); g.merge(5, 6, 5, 7);
  g.set(6, 5, grey('Due Date')); g.set(6, 6, inv.due ? { v: serialDate(inv.due), nf: longDate, h: 'LEFT' } : {}); g.merge(6, 6, 6, 7);
  g.set(7, 5, grey('PO Number')); g.set(7, 6, { v: inv.po || '#' });
  g.set(10, 0, grey('BILL TO', 12)); g.merge(10, 0, 10, 1);
  g.set(10, 5, grey('FROM', 12)); g.merge(10, 5, 10, 6);
  const billLines = [inv.billTo?.name, ...String(inv.billTo?.lines || '').split('\n')].map((s) => (s || '').trim()).filter(Boolean);
  const fromLines = [inv.from?.legalName, ...String(inv.from?.lines || '').split('\n'), inv.from?.phone, inv.from?.email].map((s) => (s || '').trim()).filter(Boolean);
  billLines.forEach((s, i) => { g.set(11 + i, 0, { v: s }); g.merge(11 + i, 0, 11 + i, 1); });
  fromLines.forEach((s, i) => { g.set(11 + i, 5, { v: s }); g.merge(11 + i, 5, 11 + i, 6); });
  const pcRow = Math.max(11 + billLines.length + 1, 11 + fromLines.length - 1);
  g.set(pcRow, 0, grey('Project Code', 12)); g.merge(pcRow, 0, pcRow, 1);
  if (inv.projectCode) g.set(pcRow, 2, { v: inv.projectCode });
  const sep1 = Math.max(pcRow, 11 + fromLines.length - 1) + 1;
  g.borders.push({ range: g.range(sep1, 0, sep1, 6), bottom: { style: 'DOTTED', width: 1, color: rgb('#000000') } });
  const ih = sep1 + 2;
  g.set(ih, 0, grey('INVOICE ITEMS', 12)); g.set(ih, 6, grey('AMOUNT', 12));
  const items = inv.items?.length ? inv.items : [{ desc: '', amount: 0 }];
  items.forEach((it, i) => {
    const r = ih + 1 + i;
    g.set(r, 0, { v: it.desc || '' }); g.merge(r, 0, r, 4);
    g.set(r, 6, { v: Number(it.amount) || 0, nf: money });
  });
  const tot = ih + items.length + 2;
  g.set(tot, 5, grey('TOTAL')); g.set(tot, 6, { f: `=SUM(G${ih + 2}:G${ih + 1 + items.length})`, nf: money });
  g.borders.push({ range: g.range(tot, 5, tot, 6), top: { style: 'SOLID', width: 1, color: rgb('#000000') } });
  const sep2 = tot + 2;
  g.borders.push({ range: g.range(sep2, 0, sep2, 6), bottom: { style: 'DOTTED', width: 1, color: rgb('#000000') } });
  const box = sep2 + 3;
  const lines = String(inv.notes || '').split('\n').length;
  const boxEnd = box + Math.max(14, lines + 1);
  g.set(box, 0, { v: inv.notes || '', wrap: true, va: 'TOP' }); g.merge(box, 0, boxEnd, 6);
  g.borders.push({ range: g.range(box, 0, boxEnd, 6), top: { style: 'SOLID', width: 1 }, bottom: { style: 'SOLID', width: 1 }, left: { style: 'SOLID', width: 1 }, right: { style: 'SOLID', width: 1 } });
  g.maxC = 8;
  const title = `Invoice #${inv.no}${inv.jobName ? ' - ' + inv.jobName : ''}`.slice(0, 95);
  return {
    title,
    sheets: [{ properties: { sheetId, title, index: 0, gridProperties: { rowCount: boxEnd + 3, columnCount: 9, hideGridlines: true } } }],
    requests: g.requests(boxEnd + 3),
  };
}

// ───────────── Google API client (Google Identity Services token flow, scope drive.file)
let token = null, tokenExp = 0, gisLoaded = null;
function loadGis() {
  if (gisLoaded) return gisLoaded;
  gisLoaded = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = res; s.onerror = () => { gisLoaded = null; rej(new Error('Could not load Google sign-in')); };
    document.head.appendChild(s);
  });
  return gisLoaded;
}
async function getToken(clientId) {
  if (token && Date.now() < tokenExp - 60e3) return token;
  if (!clientId) throw new Error('Google Sheets export is not set up yet — add googleClientId in js/config.js (see README).');
  await loadGis();
  return new Promise((res, rej) => {
    const tc = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/drive.file',
      callback: (r) => { if (r.error) return rej(new Error(r.error_description || r.error)); token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000; res(token); },
      error_callback: (e) => rej(new Error(e?.message || 'Google sign-in was closed')),
    });
    tc.requestAccessToken();
  });
}
async function gapi(tok, url, body) {
  const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `Google API error ${r.status}`);
  return j;
}
/** Creates an empty "AB LIVE · Jobs" spreadsheet in the signed-in Google account and shares it (Editor) with the
    admin helper's service account, so the helper can keep it up to date. Returns { id, url }. */
export async function createLiveJobsSheet(clientId, shareWith) {
  const tok = await getToken(clientId);
  const ss = await gapi(tok, 'https://sheets.googleapis.com/v4/spreadsheets', { properties: { title: 'AB LIVE · Jobs (live)', locale: 'en_GB' }, sheets: [{ properties: { title: 'Jobs', gridProperties: { frozenRowCount: 1 } } }] });
  await gapi(tok, `https://www.googleapis.com/drive/v3/files/${ss.spreadsheetId}/permissions?sendNotificationEmail=false`, { type: 'user', role: 'writer', emailAddress: shareWith });
  return { id: ss.spreadsheetId, url: ss.spreadsheetUrl };
}
/** Creates the spreadsheet in the signed-in Google account and returns its URL. */
export async function createGoogleSheet(clientId, build) {
  const tok = await getToken(clientId);
  const ss = await gapi(tok, 'https://sheets.googleapis.com/v4/spreadsheets', { properties: { title: build.title, locale: 'en_GB' }, sheets: build.sheets });
  await gapi(tok, `https://sheets.googleapis.com/v4/spreadsheets/${ss.spreadsheetId}:batchUpdate`, { requests: build.requests });
  return ss.spreadsheetUrl;
}
