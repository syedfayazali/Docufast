// The payment receipt as a picture (PNG): black on white like a shop receipt, the DocuFast logo on top,
// the order code big in a box, the print details small. Sent on WhatsApp with the receipt text kept as
// the fallback, so a picture that can't be made never stops the receipt.
// Drawn with next/og (built into Next.js, no extra package). Fonts and logo: public/receipt/.
import React from 'react';
import { promises as fs } from 'fs';
import path from 'path';

const h = React.createElement;
const W = 600;

let assets = null;
async function loadAssets(base) {
  if (assets) return assets;
  const names = ['GeistMono-Regular.ttf', 'GeistMono-Bold.ttf', 'logo-black.png'];
  const read = async (n) => {
    try { return await fs.readFile(path.join(process.cwd(), 'public', 'receipt', n)); } catch { /* not on disk: from the site */ }
    const r = await fetch(`${String(base || 'https://print.docufastindia.com').replace(/\/$/, '')}/receipt/${n}`);
    if (!r.ok) throw new Error(`receipt asset ${n}: ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  const [reg, bold, logo] = await Promise.all(names.map(read));
  assets = { reg, bold, logo: `data:image/png;base64,${logo.toString('base64')}` };
  return assets;
}

async function imageResponse() {
  try { return (await import('next/og')).ImageResponse; } catch { return (await import('next/og.js')).ImageResponse; }
}

const rupees = (paise) => `₹${(Math.round(Number(paise) || 0) / 100).toFixed(2).replace(/\.00$/, '')}`;
const when = (d) => new Date(d || Date.now()).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\bam\b/, 'AM').replace(/\bpm\b/, 'PM');
const PAPERS = { bond: 'bond paper', legal: 'Legal', a3: 'A3' };
const look = (j) => `${j.color_mode === 'color' ? 'Colour' : 'B&W'} · ${j.paper === 'glossy' ? 'glossy paper' : (j.duplex || j.layout?.handPart ? 'both sides' : 'one side') + (PAPERS[j.paper] ? ' · ' + PAPERS[j.paper] : '')}${j.layout?.handPart ? (j.layout.handPart === 'front' ? ' · fronts' : ' · backs') : ''}`;
const pc = (j) => { const p = Number(j.pages) || 1, c = Number(j.copies) || 1; return `${p} page${p > 1 ? 's' : ''} x ${c} cop${c > 1 ? 'ies' : 'y'}`; };

const row = (a, b, style = {}) => h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 20, ...style } },
  h('span', { style: { display: 'flex' } }, a), h('span', { style: { display: 'flex', textAlign: 'right', maxWidth: 360 } }, b));
const dash = () => h('div', { style: { display: 'flex', borderTop: '2px dashed #000', margin: '6px 0' } });

/** The receipt as a React tree (same facts as receiptText). */
export function receiptTree({ jobs, shop, fee = 0, paidAt = null, counter = null, logo }) {
  jobs = jobs || [];
  const code = jobs[0]?.code || '-';
  const total = jobs.reduce((t, j) => t + (Number(j.amount) || 0), 0) + (fee > 0 && !counter ? fee : 0);
  const pay = jobs.map((j) => j.razorpay_payment_id).find((x) => x && /^pay_/.test(x));
  const shown = jobs.slice(0, 6);
  const files = shown.map((j) => h('div', { key: j.code, style: { display: 'flex', flexDirection: 'column', fontSize: 19, marginBottom: 4 } },
    h('div', { style: { display: 'flex' } }, String(j.filename || 'file').slice(0, 34)),
    h('div', { style: { display: 'flex', justifyContent: 'space-between' } }, h('span', {}, `${pc(j)} · ${look(j)}`), h('span', {}, rupees(j.amount)))));
  if (jobs.length > shown.length) files.push(h('div', { key: 'more', style: { display: 'flex', fontSize: 19 } }, `and ${jobs.length - shown.length} more file${jobs.length - shown.length > 1 ? 's' : ''}`));
  return h('div', { style: { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: '#FFFFFF', color: '#000000', fontFamily: 'Mono', padding: '36px 40px' } },
    h('img', { src: logo, width: 300, height: 74, style: { alignSelf: 'center' } }),
    h('div', { style: { display: 'flex', justifyContent: 'center', fontSize: 20, fontWeight: 700, letterSpacing: 6, marginTop: 14 } }, 'PAYMENT RECEIPT'),
    dash(),
    h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', border: '5px solid #000', borderRadius: 10, padding: '10px 8px 14px', margin: '6px 0 10px' } },
      h('div', { style: { display: 'flex', fontSize: 18, letterSpacing: 4 } }, 'ORDER CODE'),
      h('div', { style: { display: 'flex', fontSize: 76, fontWeight: 700, letterSpacing: 10, lineHeight: 1.1 } }, code),
      h('div', { style: { display: 'flex', fontSize: 18 } }, counter === 'collected' ? 'Collected. Thank you!' : 'Show this code at the counter')),
    row('Date', when(paidAt)),
    row(fee > 0 && !counter ? 'Printed at' : 'Shop', String(shop || 'the shop').slice(0, 40)),
    dash(),
    ...files,
    dash(),
    ...(fee > 0 && !counter ? [row('Home delivery', rupees(fee))] : []),
    row('TOTAL PAID', rupees(total), { fontSize: 30, fontWeight: 700 }),
    row('Paid', counter ? 'At the counter' : 'Online'),
    ...(pay && !counter ? [row('Payment ID', pay)] : []),
    dash(),
    h('div', { style: { display: 'flex', justifyContent: 'center', fontSize: 16, marginTop: 4 } }, 'This is a payment receipt, not a tax invoice.'),
    h('div', { style: { display: 'flex', justifyContent: 'center', fontSize: 16 } }, 'docufastindia.com'));
}

/** Height that fits the receipt's lines. */
export function receiptHeight({ jobs, shop = '', fee = 0, counter = null }) {
  const n = Math.min((jobs || []).length, 6) + ((jobs || []).length > 6 ? 0.5 : 0);
  const pay = (jobs || []).some((j) => /^pay_/.test(String(j.razorpay_payment_id || ''))) && !counter;
  const longShop = String(shop || '').length > 22 ? 26 : 0;   // the shop name wraps to a second line
  return Math.round(620 + n * 56 + (fee > 0 && !counter ? 28 : 0) + (pay ? 28 : 0) + longShop);
}

/** The receipt picture (PNG Buffer). base: this site's address, to fetch the fonts if they aren't on disk. */
export async function receiptPng(data, base) {
  const a = await loadAssets(base);
  const ImageResponse = await imageResponse();
  const r = new ImageResponse(receiptTree({ ...data, logo: a.logo }), {
    width: W, height: receiptHeight(data),
    fonts: [{ name: 'Mono', data: a.reg, weight: 400, style: 'normal' }, { name: 'Mono', data: a.bold, weight: 700, style: 'normal' }],
  });
  return Buffer.from(await r.arrayBuffer());
}
