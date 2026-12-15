/* AB LIVE Timesheets — pure calculation engine (no DOM, usable in Node tests).
   Rules mirror the Dreamhack tracker:
   - Hours = Finish − Start (wraps past midnight).
   - Pay per day comes from the rate for the day's type (Travel/Dark default to half the day rate).
   - Overtime starts after `otThreshold` hours (10). Hourly base = day rate ÷ `otBaseHours` (10).
     First `tier1Hours` (2) OT hours at ×1.5, every hour after at ×2.
   - OT hours are rounded per `otRounding` ('up' to the started hour by default), or a per-day override.
   Hourly pay (a.payBasis === 'hour'): each day pays hours × the hourly rate for its type
   (a.hourRates, defaults to a.hourlyRate; Travel/Dark half). With overtime on, hours up to the threshold
   are paid at that rate and the rest as OT (OT hourly base = a.hourlyRate). Base hours can be rounded
   per `hourRounding` ('exact' by default). `otEnabled: false` turns overtime off in either mode.
*/

export const DAY_TYPES = ['Travel', 'Dark', 'Setup', 'Rehearsal', 'Live', 'Derig'];
export const NO_OT_TYPES = ['Travel', 'Dark'];

export const CURRENCIES = {
  EUR: { symbol: '€', pattern: '"€"#,##0.00' },
  GBP: { symbol: '£', pattern: '"£"#,##0.00' },
  USD: { symbol: '$', pattern: '"$"#,##0.00' },
  SEK: { symbol: 'kr ', pattern: '"kr "#,##0.00' },
  DKK: { symbol: 'kr ', pattern: '"kr "#,##0.00' },
  NOK: { symbol: 'kr ', pattern: '"kr "#,##0.00' },
  PLN: { symbol: 'zł ', pattern: '"zł "#,##0.00' },
  CHF: { symbol: 'CHF ', pattern: '"CHF "#,##0.00' },
};

export function defaultRates(dayRate) {
  const r = Number(dayRate) || 0;
  return { Travel: r / 2, Dark: r / 2, Setup: r, Rehearsal: r, Live: r, Derig: r };
}

export function defaultRules() {
  return { otThreshold: 10, otBaseHours: 10, tier1Hours: 2, tier1Mult: 1.5, tier2Mult: 2, otRounding: 'up', otEnabled: true, hourRounding: 'exact' };
}

/** true when this timesheet is paid by the hour rather than by the day */
export const isHourly = (a) => a?.payBasis === 'hour';

export function defaultHourRates(hourlyRate) {
  const r = Number(hourlyRate) || 0;
  return { Travel: r / 2, Dark: r / 2, Setup: r, Rehearsal: r, Live: r, Derig: r };
}

/** the hourly rate for a day type (hourly timesheets) */
export function hourRateFor(a, type) {
  const rates = { ...defaultHourRates(a.hourlyRate), ...(a.hourRates || {}) };
  const v = rates[type];
  return v === undefined || v === null || v === '' ? Number(a.hourlyRate) || 0 : Number(v) || 0;
}

/** round paid hours: exact (2dp), quarter / half (up to the next ¼ or ½ hour), up (started hour), nearest */
export function roundHours(hours, mode) {
  if (!(hours > 0)) return 0;
  const eps = 1e-9;
  switch (mode) {
    case 'quarter': return Math.ceil(hours * 4 - eps) / 4;
    case 'half': return Math.ceil(hours * 2 - eps) / 2;
    case 'up': return Math.ceil(hours - eps);
    case 'nearest': return Math.round(hours);
    case 'nearest15': return Math.round(hours * 4) / 4;
    default: return Math.round(hours * 100) / 100;
  }
}

/** "£450/day" or "£30/hr" */
export function rateLabel(a, cur) {
  return isHourly(a) ? `${money(a.hourlyRate, cur)}/hr` : `${money(a.dayRate, cur)}/day`;
}

/** "9:00" / "09:00" / "0900" → minutes since midnight, or null */
export function parseTime(s) {
  if (s === null || s === undefined) return null;
  const t = String(s).trim();
  if (!t) return null;
  let m = /^(\d{1,2})[:.h]?(\d{2})$/.exec(t);
  if (!m) m = /^(\d{1,2})$/.exec(t) && [null, t, '00'];
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (h > 24 || mi > 59) return null;
  return (h % 24) * 60 + mi;
}

export function fmtTime(min) {
  if (min === null || min === undefined || isNaN(min)) return '';
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}

/** worked minutes for a day, or null if not complete */
export function dayMinutes(day) {
  const s = parseTime(day.start), f = parseTime(day.finish);
  if (s === null || f === null) return null;
  return f < s ? f + 1440 - s : f - s;
}

export function roundOt(hours, mode) {
  if (hours <= 0) return 0;
  const eps = 1e-9;
  switch (mode) {
    case 'exact': return Math.round(hours * 100) / 100;
    case 'nearest': return Math.round(hours);
    case 'quarter': return Math.ceil(hours * 4 - eps) / 4;
    case 'half': return Math.ceil(hours * 2 - eps) / 2;
    case 'down': return Math.floor(hours + eps);
    default: return Math.ceil(hours - eps); // 'up' — every started hour counts
  }
}

export function rateFor(a, type) {
  const rates = { ...defaultRates(a.dayRate), ...(a.rates || {}) };
  const v = rates[type];
  return v === undefined || v === null || v === '' ? Number(a.dayRate) || 0 : Number(v) || 0;
}

export function otRates(a) {
  const r = { ...defaultRules(), ...(a.rules || {}) };
  const hourly = isHourly(a) ? Number(a.hourlyRate) || 0 : (Number(a.dayRate) || 0) / (Number(r.otBaseHours) || 10);
  return { hourly, t1: hourly * Number(r.tier1Mult), t2: hourly * Number(r.tier2Mult), rules: r };
}

export function dayCalc(a, day) {
  const { t1, t2, rules } = otRates(a);
  const minutes = dayMinutes(day);
  const hours = minutes === null ? null : minutes / 60;
  const otOn = rules.otEnabled !== false;
  const eligible = otOn && !NO_OT_TYPES.includes(day.type);
  let ot = 0;
  const hasOverride = day.otOverride !== undefined && day.otOverride !== null && day.otOverride !== '';
  if (eligible) {
    if (hasOverride) ot = Math.max(0, Number(day.otOverride) || 0);
    else if (hours !== null) ot = roundOt(hours - Number(rules.otThreshold), rules.otRounding);
  }
  const t1Hours = Math.min(ot, Number(rules.tier1Hours));
  const t2Hours = Math.max(0, ot - Number(rules.tier1Hours));
  let pay = 0, paidHours = null, rate = 0;
  if (isHourly(a)) {
    rate = day.type ? hourRateFor(a, day.type) : 0;
    if (hours !== null) {
      // with overtime on, hours past the threshold are paid as OT instead
      const capped = eligible ? Math.min(hours, Number(rules.otThreshold)) : hours;
      paidHours = roundHours(capped, rules.hourRounding);
      pay = Math.round(paidHours * rate * 100) / 100;
    }
  } else {
    rate = day.type ? rateFor(a, day.type) : 0;
    pay = rate;
  }
  // a pay amount set by hand for this day replaces the calculated day/hourly pay (overtime is unaffected)
  const calcPay = pay;
  const payOverridden = day.payOverride !== undefined && day.payOverride !== null && day.payOverride !== '';
  if (payOverridden) pay = Math.max(0, Number(day.payOverride) || 0);
  return { minutes, hours, ot, otOverridden: hasOverride && eligible, t1Hours, t2Hours, t1Amt: t1Hours * t1, t2Amt: t2Hours * t2, pay, calcPay, payOverridden, rate, paidHours, eligible };
}

const sum = (xs) => xs.reduce((s, x) => s + (Number(x) || 0), 0);
const r2 = (n) => Math.round(n * 100) / 100;

export function totals(a) {
  const days = (a.days || []).slice().sort((x, y) => (x.date < y.date ? -1 : 1));
  const rows = days.map((d) => ({ day: d, ...dayCalc(a, d) }));
  const base = sum(rows.map((r) => r.pay));
  const otT1 = sum(rows.map((r) => r.t1Amt));
  const otT2 = sum(rows.map((r) => r.t2Amt));
  const expenses = sum((a.expenses || []).map((e) => e.amount));
  const discount = Number(a.discount) || 0;
  const grand = base + otT1 + otT2 + expenses - discount;
  const invoiced = sum((a.invoices || []).map((i) => i.amount));
  const paid = sum((a.payments || []).map((p) => p.amount));
  const minutes = sum(rows.map((r) => r.minutes || 0));
  const paidHours = sum(rows.map((r) => r.paidHours || 0));
  const count = (t) => rows.filter((r) => r.day.type === t).length;
  // OT still to invoice (per tier), using the per-day invoiced flags
  const flags = a.otInvoiced || {};
  const otT1Open = sum(rows.filter((r) => !flags[r.day.date]?.t1).map((r) => r.t1Amt));
  const otT2Open = sum(rows.filter((r) => !flags[r.day.date]?.t2).map((r) => r.t2Amt));
  // 7-day blocks from the first day, like the "Week" column
  const weeks = [];
  if (rows.length) {
    const t0 = Date.parse(rows[0].day.date + 'T00:00:00Z');
    for (const r of rows) {
      const w = Math.floor((Date.parse(r.day.date + 'T00:00:00Z') - t0) / (7 * 864e5));
      weeks[w] = (weeks[w] || 0) + (r.minutes || 0);
    }
  }
  const fx = Number(a.fxRate) || 0;
  return {
    rows, base: r2(base), otT1: r2(otT1), otT2: r2(otT2), ot: r2(otT1 + otT2), expenses: r2(expenses), discount: r2(discount),
    grand: r2(grand), invoiced: r2(invoiced), paid: r2(paid), remaining: r2(grand - paid), toInvoice: r2(grand - invoiced),
    otT1Open: r2(otT1Open), otT2Open: r2(otT2Open), minutes, paidHours: r2(paidHours), hourly: isHourly(a),
    daysWorked: rows.length, travelDays: count('Travel'), darkDays: count('Dark'),
    weeks: weeks.map((m, i) => ({ week: i + 1, minutes: m || 0 })), fx,
  };
}

export function money(n, cur = 'EUR') {
  const sym = (CURRENCIES[cur] || { symbol: cur + ' ' }).symbol;
  const v = Number(n) || 0;
  const s = Math.abs(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? '−' : '') + sym + s;
}

export function fmtHours(min) {
  if (min === null || min === undefined) return '';
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}

/** list of ISO dates from start to end inclusive */
export function dateRange(start, end) {
  const out = [];
  if (!start || !end) return out;
  let t = Date.parse(start + 'T00:00:00Z');
  const e = Date.parse(end + 'T00:00:00Z');
  while (t <= e && out.length < 400) { out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; }
  return out;
}

export function fmtDate(iso, style = 'sheet') {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00Z');
  const wd = d.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  const dd = String(d.getUTCDate()).padStart(2, '0'), mm = String(d.getUTCMonth() + 1).padStart(2, '0'), yy = String(d.getUTCFullYear()).slice(2);
  if (style === 'short') return `${wd.slice(0, 3)} ${dd}/${mm}`;
  if (style === 'long') return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return `${wd}, ${dd}/ ${mm}/${yy}`;
}

/** Google Sheets / Excel serial date */
export function serialDate(iso) { return (Date.parse(iso + 'T00:00:00Z') - Date.parse('1899-12-30T00:00:00Z')) / 864e5; }
