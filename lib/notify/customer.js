// Alerts to CUSTOMERS about their print orders: first as the DocuFast Android app's own notification
// (Firebase, push_tokens kind 'customer'); otherwise through the customer website
// (app.docufastindia.com), which knows their browser notifications. Only orders placed from the app carry the
// customer's private reference (jobs.app_ref); other orders are skipped. The app trusts us
// because of the sign-in token Vercel gives this project (no shared secret). Never throws.
import fs from 'fs';
import { query } from '@/lib/core/db';
import { settings } from '@/lib/settings';
import { hasPrintKey, signPrintToken } from '@/lib/identity/printKey';
import { pushToCustomer, CH } from '@/lib/notify/push';
import { receiptText } from '@/lib/notify/receipt';
import { receiptPng } from '@/lib/notify/receiptImage';

async function tell(ref, msg, { waOnly = false } = {}) {
  if (!ref) return;
  // The DocuFast app (2.0+) on the customer's phone: its own notification. Only if no phone of theirs
  // has the app do we fall back to the website's browser notification, so nobody gets both.
  // waOnly: a message only WhatsApp customers need (the app already shows it); the customer app
  // drops it for app users.
  // photo: the rider's selfie for the WhatsApp message only (too big for a phone notification).
  if (!waOnly) { try { const { photo, ...note } = msg; if (await pushToCustomer(ref, { ...note, channel: CH.custUpdates }) > 0) return; } catch { /* fall back */ } }
  try {
    const test = settings.testPushFile();
    if (test) { fs.appendFileSync(test, JSON.stringify({ customer: ref, ...msg }) + '\n'); return; }
    // Prove who we are: Vercel's own sign-in token there, our server's signed token elsewhere.
    let token;
    if (process.env.VERCEL) {
      const { getVercelOidcToken } = await import('@vercel/functions/oidc');
      token = await getVercelOidcToken();
    } else if (hasPrintKey()) {
      token = signPrintToken(settings.customerAppUrl());
    } else return;   // a test copy with no key cannot prove who it is

    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), msg.image || msg.photo ? 9000 : 4000);   // a picture is uploaded to WhatsApp first
    const r = await fetch(settings.customerAppUrl() + '/api/print-push', {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref, ...msg, ...(waOnly ? { waOnly: true } : {}) }),
    }).finally(() => clearTimeout(t));
    if (!r.ok) console.warn('customer push:', r.status);
  } catch (e) { console.warn('customer push failed:', e.message); }
}

// The rider's selfie as base64 JPEG for WhatsApp, or null (none, or too large to send).
async function riderSelfie(riderId) {
  try {
    const { rows } = await query(`SELECT data FROM rider_files WHERE executive_id=$1 AND kind='selfie'`, [riderId]);
    const b = rows[0]?.data;
    return b && b.length > 200 && b.length < 450000 ? Buffer.from(b).toString('base64') : null;
  } catch { return null; }
}

// A scan at the shop changed (started, pages ready to pay, file sent). msg: title, body, url, tag,
// waBody (the chat text) and scanFile {code, key} (WhatsApp sends the file itself with the "sent" message).
export async function customerScanUpdate(ref, msg) {
  await tell(ref, msg);
}

// One order = all files of one payment.
async function orderOf(code) {
  const { rows } = await query(
    `SELECT j.app_ref, COALESCE(j.razorpay_order_id, j.code) AS ref, j.razorpay_payment_id AS pay_id, s.name AS shop,
            (SELECT bool_and(x.status='printed' AND (x.finished_at IS NOT NULL OR (COALESCE(x.finish_spiral_books,0)+COALESCE(x.finish_laminate_sheets,0)=0 AND x.finish_extra IS NULL))) FROM jobs x WHERE COALESCE(x.razorpay_order_id, x.code) = COALESCE(j.razorpay_order_id, j.code)) AS all_printed,
            d.status AS delivery, d.otp, e.name AS rider, e.id AS rider_id, e.vehicle AS rider_vehicle, e.vehicle_model AS rider_model
     FROM jobs j LEFT JOIN shops s ON s.id = j.shop_id
     LEFT JOIN deliveries d ON d.order_ref = COALESCE(j.razorpay_order_id, j.code) AND d.status <> 'pending_payment'
     LEFT JOIN delivery_executives e ON e.id = d.executive_id
     WHERE j.code=$1`, [code]);
  return rows[0] || null;
}
// One receipt per order, whichever path reports the payment first (webhook, payment page, counter).
async function firstReceipt(ref, kind) {
  try {
    const { rows } = await query(`INSERT INTO receipts_sent (order_ref, kind) VALUES ($1, $2) ON CONFLICT (order_ref) DO NOTHING RETURNING order_ref`, [ref, kind]);
    return rows.length > 0;
  } catch (e) { console.warn('receipt log:', e.message); return false; }   // can't tell: don't risk a double
}
// The receipt picture, base64, for the WhatsApp message. null when it can't be made (the text receipt goes alone).
async function receiptPicture(data) {
  try {
    const png = await receiptPng(data, settings.baseUrl() || 'https://print.docufastindia.com');
    return png.length > 20 && png.length < 900000 ? png.toString('base64') : null;
  } catch (e) { console.warn('receipt picture:', e.message); return null; }
}
const track = (code) => `/print/track/${encodeURIComponent(code)}`;

// Payment received. App customers already see this on screen; WhatsApp customers get a message.
export async function customerPaid(code) {
  try {
    const o = await orderOf(code);
    if (!o?.app_ref) return;
    const { rows } = await query(`SELECT source FROM jobs WHERE code=$1`, [code]);
    if (rows[0]?.source !== 'whatsapp') return;   // only WhatsApp customers need this; the app shows it on screen
    // One message for the whole order: only when its last file is paid (a multi-file order is paid file by file).
    const { rows: jobs } = await query(
      `SELECT code, filename, pages, copies, color_mode, duplex, paper, amount, status, razorpay_payment_id
       FROM jobs WHERE COALESCE(razorpay_order_id, code) = $1 ORDER BY created_at, code`, [o.ref]);
    if (!jobs.length || jobs.some((j) => j.status === 'pending_payment' || j.status === 'on_hold')) return;
    const { rows: dl } = await query(`SELECT fee FROM deliveries WHERE order_ref=$1 AND status <> 'cancelled'`, [o.ref]).catch(() => ({ rows: [] }));
    const fee = Number(dl[0]?.fee) || 0;
    if (!(await firstReceipt(o.ref, 'online'))) return;
    const body = `Order ${jobs[0].code} is paid and sent to ${o.shop || 'the shop'} for printing. We will message you when it is ready.`;
    const data = { jobs, shop: o.shop, fee, paidAt: new Date() };
    const total = jobs.reduce((t, j) => t + (Number(j.amount) || 0), 0) + fee;
    await tell(o.app_ref, { title: 'Payment received – your receipt', body, waBody: receiptText(data), url: track(jobs[0].code), tag: 'paid-' + o.ref,
      image: await receiptPicture(data), caption: `✅ *Payment received* for print order *${jobs[0].code}*: ₹${(total / 100).toFixed(2).replace(/\.00$/, '')} paid online. Your receipt is above.` }, { waOnly: true });
  } catch (e) { console.warn('customerPaid:', e.message); }
}

// Paid at the shop's counter: the receipt, once per order. A held order is paid when the shop releases it
// ('release'); an order the shop printed straight away is paid when it is handed over ('collected').
export async function customerCounterPaid(code, when = 'release') {
  try {
    const o = await orderOf(code);
    if (!o?.app_ref) return;
    const { rows: jobs } = await query(
      `SELECT code, filename, pages, copies, color_mode, duplex, paper, amount, status, payment_provider, source
       FROM jobs WHERE COALESCE(razorpay_order_id, code) = $1 ORDER BY created_at, code`, [o.ref]);
    if (!jobs.length || jobs[0].source !== 'whatsapp' || jobs.some((j) => j.payment_provider !== 'counter')) return;
    if (when === 'collected') {
      // Released at the counter earlier: the receipt went then.
      const { rows } = await query(`SELECT 1 FROM job_status_history WHERE job_code = ANY($1) AND note = 'customer at counter' LIMIT 1`, [jobs.map((j) => j.code)]);
      if (rows[0]) return;
    }
    if (!(await firstReceipt(o.ref, 'counter'))) return;
    const body = `Order ${jobs[0].code} is paid at ${o.shop || 'the shop'}.`;
    const data = { jobs, shop: o.shop, counter: when, paidAt: new Date() };
    const total = jobs.reduce((t, j) => t + (Number(j.amount) || 0), 0);
    await tell(o.app_ref, { title: 'Payment received – your receipt', body, waBody: receiptText(data), url: track(jobs[0].code), tag: 'cpaid-' + o.ref,
      image: await receiptPicture(data), caption: `✅ *Payment received* for print order *${jobs[0].code}*: ₹${(total / 100).toFixed(2).replace(/\.00$/, '')} paid at the counter. Your receipt is above.` }, { waOnly: true });
  } catch (e) { console.warn('customerCounterPaid:', e.message); }
}

// The shop printed an order: tell the customer once, when its last file is done
// (and bound / laminated, when the order has finishing: then the shop's "Ready" calls this).
export async function customerPrinted(code) {
  try {
    const o = await orderOf(code);
    if (!o?.app_ref || !o.all_printed) return;
    const deliver = o.delivery && o.delivery !== 'cancelled';
    await tell(o.app_ref, deliver
      ? { title: 'Your prints are ready', body: `${o.shop || 'The shop'} has printed your order. A DocuFast rider will bring it to you.`, url: track(code), tag: 'print-' + o.ref }
      : { title: 'Your prints are ready to collect', body: `Collect them at ${o.shop || 'the shop'}. Show order ${code} at the counter.`, url: track(code), tag: 'print-' + o.ref });
  } catch (e) { console.warn('customerPrinted:', e.message); }
}

// Home delivery steps: assigned, picked_up, delivered, cancelled.
// The 4-digit delivery code goes in the message itself: WhatsApp customers have no app to look it up.
export async function customerDeliveryAlert(code) {
  try {
    const o = await orderOf(code);
    if (!o?.app_ref || !o.delivery) return;
    const who = o.rider ? o.rider.split(' ')[0] : 'Your rider';
    // The rider's bike so the customer knows who is at the door, and their selfie (WhatsApp) when assigned.
    const bike = [o.rider_model, o.rider_vehicle].filter(Boolean).join(', ');
    const whoBike = bike ? `${who} (${bike})` : who;
    const photo = o.delivery === 'assigned' && o.rider_id ? await riderSelfie(o.rider_id) : null;
    const codeLine = o.otp ? `\n\nYour delivery code: *${o.otp}*\nTell it to ${who} only after you get your prints.` : '';
    const msg = {
      assigned: { title: 'Rider assigned', body: `${whoBike} will collect your prints from ${o.shop || 'the shop'} and bring them to you.${codeLine}` },
      picked_up: { title: 'Out for delivery', body: `${whoBike} has your prints and is on the way.${codeLine}` },
      // waBody: the words WhatsApp customers get instead (nothing to tap or open there); rate / help add the
      // matching WhatsApp button.
      delivered: { title: 'Delivered', body: 'Your prints were delivered. Tap to rate your order.', waBody: 'Your prints were delivered. How was it? Tap *Rate order* to give 1 to 5 stars.', rate: code },
      cancelled: { title: 'Delivery cancelled', body: `Home delivery of order ${code} was cancelled. Open the app for details.`, waBody: `Home delivery of order ${code} was cancelled. Tap *Talk to us* and our team will help.`, help: true },
    }[o.delivery];
    if (msg) await tell(o.app_ref, { ...msg, url: track(code), tag: 'delivery-' + o.ref, ...(photo ? { photo } : {}) });
  } catch (e) { console.warn('customerDeliveryAlert:', e.message); }
}
