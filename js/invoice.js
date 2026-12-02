/* Invoices — draft from a timesheet, and a printable page in the layout of the EFG invoice. */
import { totals, money, fmtDate, isHourly } from './calc.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const iso = (d) => d.toISOString().slice(0, 10);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Default invoice for whatever is still un-invoiced on this assignment. */
export function draftInvoice(a, job, user) {
  const t = totals(a);
  const b = user?.billing || {};
  const prev = a.invoices || [];
  const sumKind = (k) => prev.reduce((s, i) => s + (Number(i.breakdown?.[k]) || 0), 0);
  const baseOpen = r2(t.base - sumKind('base'));
  const otOpen = r2(t.otT1Open + t.otT2Open);
  const billedExp = new Set(prev.flatMap((i) => i.expenseIds || []));
  const openExp = (a.expenses || []).filter((e) => !billedExp.has(e.id));
  const head = [job.name, a.role || job.role].filter(Boolean).join(' - ');
  const items = [];
  const hrsNote = isHourly(a) && !sumKind('base') && t.paidHours ? ` (${t.paidHours} HRS @ ${money(a.hourlyRate, job.currency || 'EUR')}/HR)` : '';
  items.push({ desc: [head, job.projectCode].filter(Boolean).join(' - ') + hrsNote, amount: baseOpen, kind: 'base' });
  items.push({ desc: `${head} - OVERTIME`, amount: otOpen, kind: 'ot' });
  openExp.forEach((e) => items.push({ desc: `${head} - ${String(e.desc || 'EXPENSE').toUpperCase()}`, amount: r2(e.amount), kind: 'exp', expenseId: e.id }));
  if (Number(a.discount) && !prev.some((i) => i.breakdown?.discount)) items.push({ desc: `${head} - DISCOUNT`, amount: -r2(a.discount), kind: 'discount' });
  const today = new Date();
  const due = new Date(today.getTime() + (Number(b.paymentTermsDays) || 30) * 864e5);
  return {
    no: `${b.invoicePrefix || ''}${b.nextInvoiceNo || 1}`,
    date: iso(today), due: iso(due), po: job.po || '',
    currency: job.currency || 'EUR', jobName: job.name, projectCode: job.projectCode || '',
    billTo: { ...(job.billTo || {}) },
    from: { legalName: b.legalName || user?.name || '', lines: b.lines || '', phone: b.phone || '', email: b.email || '' },
    logoUrl: b.logoUrl || '',
    notes: b.notes || '',
    items,
    markOt: otOpen > 0,
  };
}

/** Turn a finished draft into the record stored on the assignment. */
export function invoiceRecord(inv) {
  const bd = { base: 0, ot: 0, exp: 0, discount: 0, other: 0 };
  for (const it of inv.items) bd[it.kind || 'other'] = r2((bd[it.kind || 'other'] || 0) + (Number(it.amount) || 0));
  if (bd.discount) bd.discount = -bd.discount;
  return {
    id: 'inv-' + Date.now().toString(36),
    no: inv.no, date: inv.date, due: inv.due, po: inv.po,
    amount: r2(inv.items.reduce((s, i) => s + (Number(i.amount) || 0), 0)),
    breakdown: bd,
    expenseIds: inv.items.filter((i) => i.expenseId).map((i) => i.expenseId),
    snapshot: inv, createdAt: Date.now(),
  };
}

/** Full standalone HTML page — white, Arial, grey labels, dotted rules — matching the example invoice. */
export function invoiceHtml(inv) {
  const cur = inv.currency || 'EUR';
  const bill = [inv.billTo?.name, ...String(inv.billTo?.lines || '').split('\n')].map((s) => (s || '').trim()).filter(Boolean);
  const from = [inv.from?.legalName, ...String(inv.from?.lines || '').split('\n'), inv.from?.phone, inv.from?.email].map((s) => (s || '').trim()).filter(Boolean);
  const total = inv.items.reduce((s, i) => s + (Number(i.amount) || 0), 0);
  const longDate = (d) => (d ? fmtDate(d, 'long') : '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Invoice #${esc(inv.no)}${inv.jobName ? ' - ' + esc(inv.jobName) : ''}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #e9eaec; font: 13px/1.45 Arial, Helvetica, sans-serif; color: #000; }
  .page { width: 210mm; min-height: 297mm; margin: 18px auto; background: #fff; padding: 16mm 14mm; box-shadow: 0 4px 30px rgba(0,0,0,.15); }
  .top { display: grid; grid-template-columns: 1fr 1fr; align-items: start; min-height: 150px; }
  .logo img { max-width: 230px; max-height: 150px; object-fit: contain; }
  .meta { justify-self: end; width: 330px; }
  .meta h1 { font: 400 28px/1.2 Arial, sans-serif; text-align: right; margin: 18px 0 8px; }
  .meta table { width: 100%; border-collapse: collapse; }
  .meta td { padding: 2px 0; } .meta td:first-child { color: #666; width: 45%; text-align: right; padding-right: 22px; }
  .lab { color: #666; font-size: 15px; letter-spacing: .02em; }
  .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 26px; }
  .parties .col div { padding: 1px 0; }
  .parties .r { padding-left: 25%; }
  .pc { margin-top: 18px; display: flex; gap: 40px; align-items: baseline; }
  .rule { border-bottom: 1px dotted #000; margin: 14px 0 24px; }
  table.items { width: 100%; border-collapse: collapse; }
  table.items th { text-align: left; font-weight: 400; color: #666; font-size: 15px; padding: 0 0 8px; }
  table.items th:last-child, table.items td:last-child { text-align: right; width: 140px; }
  table.items td { padding: 3px 0; }
  .total { display: flex; justify-content: flex-end; margin-top: 18px; }
  .total div { width: 260px; display: flex; justify-content: space-between; border-top: 1px solid #000; padding-top: 6px; }
  .total span:first-child { color: #666; }
  .box { border: 1px solid #000; padding: 12px 14px; margin-top: 46px; min-height: 260px; white-space: pre-wrap; }
  .bar { position: sticky; top: 0; display: flex; gap: 8px; justify-content: center; padding: 10px; background: #0E1117; }
  .bar button { font: 700 13px Arial; letter-spacing: .06em; text-transform: uppercase; padding: 8px 14px; border-radius: 6px; border: 1px solid #2A2E37; background: #1A1F29; color: #fff; cursor: pointer; }
  .bar button.p { background: #E3141F; border-color: #E3141F; }
  @media print { body { background: #fff; } .page { margin: 0; box-shadow: none; width: auto; min-height: 0; padding: 0; } .bar { display: none; } }
</style></head><body>
<div class="bar"><button class="p" onclick="print()">Print / Save as PDF</button><button onclick="close()">Close</button></div>
<div class="page">
  <div class="top">
    <div class="logo">${inv.logoUrl ? `<img src="${esc(inv.logoUrl)}" alt="">` : ''}</div>
    <div class="meta">
      <h1>Invoice #${esc(inv.no)}</h1>
      <table>
        <tr><td>Invoice Date</td><td>${esc(longDate(inv.date))}</td></tr>
        <tr><td>Due Date</td><td>${esc(longDate(inv.due))}</td></tr>
        <tr><td>PO Number</td><td>${esc(inv.po || '#')}</td></tr>
      </table>
    </div>
  </div>
  <div class="parties">
    <div class="col"><div class="lab">BILL TO</div>${bill.map((s) => `<div>${esc(s)}</div>`).join('')}</div>
    <div class="col r"><div class="lab">FROM</div>${from.map((s) => `<div>${esc(s)}</div>`).join('')}</div>
  </div>
  <div class="pc"><span class="lab">Project Code</span><span>${esc(inv.projectCode || '')}</span></div>
  <div class="rule"></div>
  <table class="items"><thead><tr><th>INVOICE ITEMS</th><th>AMOUNT</th></tr></thead><tbody>
    ${inv.items.map((i) => `<tr><td>${esc(i.desc)}</td><td>${esc(money(i.amount, cur))}</td></tr>`).join('')}
  </tbody></table>
  <div class="total"><div><span>TOTAL</span><span>${esc(money(total, cur))}</span></div></div>
  <div class="rule"></div>
  <div class="box">${esc(inv.notes || '')}</div>
</div></body></html>`;
}

export function openInvoiceWindow(inv, win) {
  const w = win || window.open('', '_blank');
  if (!w) throw new Error('Your browser blocked the pop-up — allow pop-ups for this site to open invoices.');
  w.document.open(); w.document.write(invoiceHtml(inv)); w.document.close();
  return w;
}
