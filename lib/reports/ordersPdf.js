// The shop's orders report as a PDF (replaces the CSV download in Settings > Orders & files).
// Built with pdf-lib's standard Helvetica, so text is kept to characters that font can draw (Rs, not the rupee sign).
import { PDFDocument, StandardFonts, rgb } from '@cantoo/pdf-lib';
import { LOGO_PNG_BASE64 } from './logo.js';

const NAVY = rgb(0.043, 0.145, 0.349), INK = rgb(0.043, 0.106, 0.247), MUTED = rgb(0.40, 0.44, 0.52), LINE = rgb(0.90, 0.92, 0.94);
const TINT = rgb(0.933, 0.949, 0.98), GOLD = rgb(1, 0.659, 0), WHITE = rgb(1, 1, 1);
const SRC = { whatsapp: 'WhatsApp', app: 'DocuFast app', web: 'QR scan' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Only characters Helvetica (WinAnsi) can draw; anything else becomes '?', so a customer's file name can't break the PDF.
const safe = s => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[^\u0020-\u007e\u00a0-\u00ff]/g, '?');
const rs = paise => 'Rs ' + (Math.round(paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const istParts = d => { const x = new Date(new Date(d).getTime() + 5.5 * 3600e3); return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), h: x.getUTCHours(), mi: x.getUTCMinutes() }; };
const dayLabel = d => { const p = istParts(d); return `${p.d} ${MONTHS[p.m]} ${p.y}`; };
const timeLabel = d => { const p = istParts(d); return `${p.h % 12 || 12}:${String(p.mi).padStart(2, '0')} ${p.h < 12 ? 'AM' : 'PM'}`; };
const ymdLabel = s => { const [y, m, d] = String(s).split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// rows: { code, created_at (real time; else created), printed, source ('whatsapp'|'app'|'web'), counter, color_mode, duplex, paper, pages, copies, amount, status, refund_amount, service_name, collected }
export async function ordersReportPdf({ shopName, from, to, rows, madeAt = new Date() }) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${safe(shopName)} orders ${from} to ${to}`); pdf.setAuthor('DocuFast India'); pdf.setCreator('DocuFast shop portal');
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 36;
  const fit = (t, f, size, max) => { t = safe(t); if (f.widthOfTextAtSize(t, size) <= max) return t; while (t.length > 1 && f.widthOfTextAtSize(t + '...', size) > max) t = t.slice(0, -1); return t + '...'; };
  const text = (pg, t, x, y, o = {}) => { const f = o.bold ? bold : font, size = o.size || 9; t = o.max ? fit(t, f, size, o.max) : safe(t); const dx = o.right ? -f.widthOfTextAtSize(t, size) : 0; pg.drawText(t, { x: x + dx, y, size, font: f, color: o.color || INK }); };

  // ---- totals ----
  const sum = (l, f) => l.reduce((a, r) => a + f(r), 0);
  const pagesOf = r => (r.pages || 0) * (r.copies || 1);
  const sheetsOf = r => (r.duplex ? Math.ceil((r.pages || 0) / 2) : (r.pages || 0)) * (r.copies || 1);
  const printed = rows.filter(r => r.status === 'printed'), refunded = rows.filter(r => r.status === 'refunded');
  const collected = sum(printed, r => r.amount);
  const plain = printed.filter(r => r.paper !== 'glossy'), glossy = printed.filter(r => r.paper === 'glossy');
  const tot = {
    orders: rows.length, pages: sum(printed, pagesOf), collected, refunded: sum(refunded, r => r.refund_amount || r.amount),
    src: ['whatsapp', 'app', 'web'].map(s => { const l = printed.filter(r => (r.source || 'web') === s); return [SRC[s], l.length, sum(l, r => r.amount)]; }),
    paid: [['Online', printed.filter(r => !r.counter)], ['At your counter', printed.filter(r => r.counter)]].map(([k, l]) => [k, l.length, sum(l, r => r.amount)]),
    paper: [['Normal, black and white', sum(plain.filter(r => r.color_mode !== 'color'), pagesOf)], ['Normal, colour', sum(plain.filter(r => r.color_mode === 'color'), pagesOf)], ['Glossy photo paper', sum(glossy, pagesOf)]],
    sheets: sum(plain, sheetsOf), glossySheets: sum(glossy, sheetsOf),
  };

  // ---- page 1: header + summary ----
  const pages = [];
  const newPage = () => { const p = pdf.addPage([W, H]); pages.push(p); return p; };
  let pg = newPage();
  // Header: the DocuFast India logo on white, report name and dates on the right, brand lines under it.
  const logo = await pdf.embedPng(Buffer.from(LOGO_PNG_BASE64, 'base64'));
  const lh = 44, lw = lh * logo.width / logo.height;
  pg.drawImage(logo, { x: M - 4, y: H - 26 - lh, width: lw, height: lh });
  text(pg, 'Orders report', W - M, H - 40, { bold: true, size: 17, color: NAVY, right: true });
  text(pg, shopName || 'Your shop', W - M, H - 56, { size: 10.5, right: true, max: 300 });
  text(pg, `${ymdLabel(from)} to ${ymdLabel(to)}`, W - M, H - 70, { size: 9.5, color: MUTED, right: true });
  text(pg, `Made on ${dayLabel(madeAt)}, ${timeLabel(madeAt)} (India time)`, W - M, H - 82, { size: 8, color: MUTED, right: true });
  pg.drawRectangle({ x: 0, y: H - 94, width: W, height: 3, color: NAVY });
  pg.drawRectangle({ x: 0, y: H - 97, width: W, height: 3, color: GOLD });

  let y = H - 120;
  const boxes = [['Orders', String(tot.orders)], ['Pages printed', String(tot.pages)], ['Collected', rs(tot.collected)], ['Refunded', rs(tot.refunded)]];
  const bw = (W - 2 * M - 3 * 10) / 4;
  boxes.forEach(([k, v], i) => {
    const x = M + i * (bw + 10);
    pg.drawRectangle({ x, y: y - 52, width: bw, height: 52, color: TINT });
    text(pg, k, x + 10, y - 18, { size: 8.5, color: MUTED, bold: true });
    text(pg, v, x + 10, y - 40, { size: 15, bold: true, max: bw - 20 });
  });
  y -= 76;

  // three small tables side by side
  const colW = (W - 2 * M - 2 * 14) / 3;
  const mini = (x, title, lines) => {
    text(pg, title, x, y, { bold: true, size: 10 });
    let yy = y - 16;
    lines.forEach(([a, b], i) => {
      pg.drawLine({ start: { x, y: yy + 11 }, end: { x: x + colW, y: yy + 11 }, thickness: 0.5, color: LINE });
      text(pg, a, x, yy, { size: 8.5, color: MUTED, max: colW * 0.58 });
      text(pg, b, x + colW, yy, { size: 8.5, bold: i === lines.length - 1 && lines.total, right: true });
      yy -= 15;
    });
    return yy;
  };
  const yA = mini(M, 'Where orders came from', tot.src.map(([k, n, v]) => [k, `${n} · ${rs(v)}`]));
  const yB = mini(M + colW + 14, 'How customers paid', tot.paid.map(([k, n, v]) => [k, `${n} · ${rs(v)}`]));
  const yC = mini(M + 2 * (colW + 14), 'Paper used', [...tot.paper.map(([k, v]) => [k, plural(v, 'page')]), ['Sheets: normal / glossy', `${tot.sheets} / ${tot.glossySheets}`]]);
  y = Math.min(yA, yB, yC) - 14;

  // ---- orders table ----
  const cols = [['Date', 44], ['Time', 46], ['Code', 36], ['From', 62], ['What', 140], ['Pages', 36, 1], ['Paid', 46], ['Amount', 52, 1], ['Status', 50]];
  const used = cols.reduce((a, c) => a + c[1], 0); cols[cols.length - 1][1] += (W - 2 * M) - used;
  const head = () => {
    pg.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 20, color: NAVY });
    let x = M + 5; cols.forEach(([k, w, r]) => { text(pg, k, r ? x + w - 8 : x, y, { bold: true, size: 8, color: WHITE, right: !!r }); x += w; });
    y -= 20;
  };
  text(pg, `All orders (${rows.length})`, M, y, { bold: true, size: 10 }); y -= 18;
  head();
  rows.forEach((r, i) => {
    if (y < 56) { pg = newPage(); y = H - 50; head(); }
    if (i % 2) pg.drawRectangle({ x: M, y: y - 5, width: W - 2 * M, height: 16, color: rgb(0.973, 0.976, 0.984) });
    const kind = r.service_name || (r.color_mode === 'color' ? 'Colour' : 'B&W');
    const what = `${kind} · ${r.pages} x ${r.copies}${r.pages > 1 ? (r.duplex ? ' · both sides' : ' · one side') : ''}${r.paper === 'glossy' ? ' · glossy' : ''}`;
    const st = r.status === 'refunded' ? 'Refunded' : r.collected ? 'Collected' : 'Printed';
    const at = r.created_at || r.created;
    const vals = [dayLabel(at).replace(/ \d{4}$/, ''), timeLabel(at), r.code, SRC[r.source] || 'QR scan', what, String(pagesOf(r)), r.counter ? 'Counter' : 'Online', rs(r.amount).replace('Rs ', ''), st];
    let x = M + 5;
    cols.forEach(([, w, right], c) => { text(pg, vals[c], right ? x + w - 8 : x, y, { size: 8, max: w - 8, right: !!right, color: c === 8 && st === 'Refunded' ? rgb(0.7, 0.14, 0.09) : INK }); x += w; });
    y -= 16;
  });
  if (!rows.length) { text(pg, 'No orders in these dates.', M, y - 4, { size: 9, color: MUTED }); }

  // ---- footer on every page ----
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: 34 }, end: { x: W - M, y: 34 }, thickness: 0.5, color: LINE });
    text(p, 'Amounts in rupees. A summary of your orders, not a tax invoice.', M, 22, { size: 7.5, color: MUTED });
    text(p, `Page ${i + 1} of ${pages.length}`, W - M, 22, { size: 7.5, color: MUTED, right: true });
  });
  return Buffer.from(await pdf.save());
}
