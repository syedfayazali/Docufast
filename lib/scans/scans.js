// Scan at the shop.
//
//  customer phone                          shop (DF Shop / PC app)
//  POST /api/scans  -> code + secret       sees the code on the board, or types it
//  shows the code at the counter    --->   join  -> status 'scanning'
//  GET  (polls) sees pages arrive   <---   add page (scanner or camera), delete page
//  delete a bad page                       Finish
//  All pages done -> checkout (format, name, e-mail, WhatsApp)
//  pay online  (Razorpay)  or  pay at the counter  -> shop taps "Got cash"
//  -> paid: PDF made, e-mailed if asked, written to jobs as a finished order (earnings/payouts)
//
// Privacy: only the phone holding the secret (and the shop it was started at) can see the pages.
// Pages and the PDF are deleted within a day (cleanup on every new scan + the daily cron).
import crypto from 'crypto';
import { query } from '@/lib/core/db';
import { putPrivate, readBytes, deletePrivate } from '@/lib/privateBlob';
import { generateCode, normalizePrices } from '@/lib/pricing';
import { settings } from '@/lib/settings';
import { fail } from '@/lib/api';
import { sendWake } from '@/lib/wake';
import { pushToShop, CH } from '@/lib/notify/push';
import { shopStatus } from '@/lib/shops/timing';
import { waitUntil } from '@vercel/functions';

// Work that may finish after the answer has gone (customer updates): kept alive on Vercel.
function later(p) { try { waitUntil(p); } catch { /* not on Vercel: it simply runs on */ } }

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_PAGES = 60;
const WA_BOT = '918374026022';   // the DocuFast WhatsApp bot: it answers "SCAN <code> <key>" with the file
export const KEEP_HOURS = 24;
const OPEN = ['waiting', 'scanning', 'done', 'counter'];
const BUSY_SECONDS = 120;   // a scanner can take a minute; after this the "scanning now" sign goes away by itself

export const cleanCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
export const isScanCode = (c) => /^S[A-Z0-9]{5}$/.test(cleanCode(c));
const hash = (t) => crypto.createHash('sha256').update(String(t || '')).digest('hex');
function newCode() { let c = 'S'; for (let i = 0; i < 5; i++) c += CHARS[crypto.randomInt(CHARS.length)]; return c; }

// ---- signed, expiring links for page images and the finished file ----
function secret() { return settings.fileLinkSecret() || settings.legacyAgentKey() || ''; }
function mac(s) { return crypto.createHmac('sha256', secret()).update('scan:' + s).digest('hex').slice(0, 32); }
export function signed(path, what, ttl = 3600) {
  const e = Math.floor(Date.now() / 1000) + ttl;
  return `${path}${path.includes('?') ? '&' : '?'}e=${e}&s=${mac(what + '.' + e)}`;
}
export function checkSigned(what, e, s) {
  if (!secret()) return false;
  const exp = parseInt(e, 10);
  if (!exp || exp < Math.floor(Date.now() / 1000)) return false;
  const a = Buffer.from(String(s || '')), b = Buffer.from(mac(what + '.' + exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// The WhatsApp bot gets the file with this key (sent by the customer in their own message).
export const waKey = (code) => mac('wa.' + code).slice(0, 10).toUpperCase();
export function checkWaKey(code, key) {
  const a = Buffer.from(String(key || '').toUpperCase()), b = Buffer.from(waKey(code));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- reading ----
export async function getScan(code) {
  const { rows } = await query(`SELECT * FROM scans WHERE code=$1`, [cleanCode(code)]);
  return rows[0] || null;
}
export async function listPages(code) {
  const { rows } = await query(`SELECT id, n, width, height, bytes, created_at FROM scan_pages WHERE scan_code=$1 ORDER BY n, id`, [code]);
  return rows;
}
// Customer: the secret from the phone that started it, or the private reference of the DocuFast app
// (or WhatsApp) customer it was started for, so they can open it again from My prints on any device.
const sameRef = (a, b) => !!a && !!b && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
export async function scanForCustomer(code, token, ref) {
  const s = await getScan(code);
  if (!s || s.purged_at || !(s.token_hash === hash(token) || sameRef(s.app_ref, String(ref || '')))) throw fail(404, 'This scan was not found. It may have expired.');
  return s;
}
// Shop: only scans started at this shop.
export async function scanForShop(code, shopId) {
  // The scan's own code, or the order code it got when paid (shown in Orders / earnings).
  let s = await getScan(code);
  if (!s) { const { rows } = await query(`SELECT code FROM scans WHERE job_code=$1 AND shop_id=$2`, [String(code).toUpperCase(), shopId]); if (rows[0]) s = await getScan(rows[0].code); }
  if (!s || s.purged_at || s.shop_id !== shopId) throw fail(404, 'No scan with this code at your shop.');
  return s;
}

const imgPath = (code, id) => signed(`/api/scans/${code}/img/${id}`, `${code}.${id}`);
export async function view(s, { forShop = false } = {}) {
  const pages = await listPages(s.code);
  const amount = s.amount ?? pages.length * s.price;
  const paid = ['paid', 'sent'].includes(s.status);
  const out = {
    code: s.code, status: s.status, price: s.price, pages: pages.map((p, i) => ({ id: String(p.id), n: i + 1, src: imgPath(s.code, p.id), w: p.width, h: p.height })),
    count: pages.length, amount, format: s.format, fileName: s.file_name, payMode: s.payment_provider,
    paid, createdAt: s.created_at, doneBy: s.done_by || null,
    // The shop is scanning a page right now (it says so when it starts one; a page arriving ends it).
    busy: !!s.busy_at && Date.now() - new Date(s.busy_at).getTime() < BUSY_SECONDS * 1000 && ['waiting', 'scanning'].includes(s.status),
  };
  if (forShop) {
    out.pcScanner = await pcScanner(s.shop_id).catch(() => null);
    out.remote = s.remote_state ? { state: s.remote_state, error: s.remote_error, source: s.remote_req && s.remote_req.source } : null;
  }
  if (paid && !forShop) {
    out.files = {
      pdf: signed(`/api/scans/${s.code}/file?f=pdf`, `${s.code}.file`, 86400),
      jpg: pages.map((p, i) => signed(`/api/scans/${s.code}/file?f=jpg&n=${i + 1}`, `${s.code}.file`, 86400)),
    };
    out.emailedTo = s.emailed_at ? s.email : null;
    out.emailTo = s.email || null;
    out.emailError = !s.emailed_at && (s.email_error || stuck(s)) ? friendlyMailError(s.email_error || 'not sent') : null;
    if (s.want_whatsapp) out.whatsapp = `https://wa.me/${WA_BOT}?text=${encodeURIComponent(`SCAN ${s.code} ${waKey(s.code)}`)}`;
  }
  if (paid && forShop && s.email) {
    out.email = { to: maskEmail(s.email), sent: !!s.emailed_at, error: !s.emailed_at && (s.email_error || stuck(s)) ? friendlyMailError(s.email_error || 'not sent') : null };
  }
  return out;
}
// Paid more than 2 minutes ago and still neither sent nor refused: the sending was cut off.
const stuck = (s) => !!(s.paid_at && Date.now() - new Date(s.paid_at).getTime() > 2 * 60000);
// "fa•••@gmail.com": enough for the shop to check the address with the customer.
function maskEmail(e) {
  const [u, d] = String(e).split('@');
  return (u || '').slice(0, 2) + '•••@' + (d || '');
}

// ---- customer ----
// A scan request at a shop that scans (has a scan price). Also clears out old scans.
// appRef: the DocuFast app customer's private reference (from the app's print page), so the scan
// can be linked to their account. Kept only in that shape; anything else is dropped.
export async function startScan(shop, { consent, appRef }) {
  if (!consent) throw fail(400, 'Please agree to the privacy note first.');
  const p = normalizePrices(shop.prices);
  if (!p.scan) throw fail(400, 'This shop does not scan for customers yet.');
  if (!shop.active) throw fail(400, 'This shop is not taking orders right now.');
  // Scanning needs someone at the counter: not while the shop is closed or on a break.
  const st = shopStatus(shop);
  if (['closed', 'holiday', 'break'].includes(st.state)) throw fail(409, `${st.label}. Please come back when the shop is open.`);
  purgeOld().catch((e) => console.warn('scan purge:', e.message));
  const token = crypto.randomBytes(18).toString('base64url');
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    const r = await query(
      `INSERT INTO scans (code, shop_id, token_hash, price, consent_at, app_ref) VALUES ($1,$2,$3,$4,now(),$5) ON CONFLICT (code) DO NOTHING RETURNING code`,
      [code, shop.id, hash(token), p.scan, /^[A-Za-z0-9_-]{24,80}$/.test(String(appRef || '')) ? String(appRef) : null]);
    if (r.rowCount) {
    await sendWake(shop.api_key).catch(() => {});
    // Phones with DF Shop closed ring too (the counter knock), so the customer at the counter isn't kept waiting.
    await pushToShop(shop.id, { channel: CH.counter, tag: 'scan-' + code, title: 'Customer wants a scan', body: `Scan ${code}: open DF Shop and scan their papers.`, url: '/admin' }).catch(() => {});
    return { code, token, price: p.scan };
  }   // the shop's open screens show it now
  }
  throw new Error('could not make a scan code');
}

export async function customerDeletePage(s, id) {
  if (!['waiting', 'scanning', 'done'].includes(s.status)) throw fail(409, 'Pages cannot be changed after checkout.');
  return deletePage(s.code, id);
}

// "All pages done": no more pages from the shop.
export async function markDone(s) {
  if (!['scanning', 'done'].includes(s.status)) throw fail(409, s.status === 'waiting' ? 'The shop has not started scanning yet.' : 'This scan is already finished.');
  const n = (await listPages(s.code)).length;
  if (!n) throw fail(409, 'No pages yet. Ask the shop to scan your papers.');
  await query(`UPDATE scans SET status='done', done_at=COALESCE(done_at, now()), done_by=COALESCE(done_by, 'customer') WHERE code=$1`, [s.code]);
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;
// Checkout: what they want and how they pay. Returns the amount (and the Razorpay order for online).
export async function checkout(s, { format, fileName, email, whatsapp, mode }, createRzpOrder) {
  if (!['scanning', 'done', 'counter'].includes(s.status)) throw fail(409, s.status === 'waiting' ? 'The shop has not scanned anything yet.' : 'This scan is already paid.');
  const n = (await listPages(s.code)).length;
  if (!n) throw fail(409, 'No pages yet.');
  const f = format === 'jpg' ? 'jpg' : 'pdf';
  const name = String(fileName || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Scan ' + s.code;
  const mail = String(email || '').trim().slice(0, 254);
  if (mail && !EMAIL_RE.test(mail)) throw fail(400, 'Please check the e-mail address.');
  const amount = n * s.price;
  const base = [s.code, amount, f, name, mail || null, !!whatsapp];
  if (mode === 'counter') {
    await query(`UPDATE scans SET status='counter', done_at=COALESCE(done_at, now()), amount=$2, format=$3, file_name=$4, email=$5, want_whatsapp=$6, payment_provider='counter' WHERE code=$1`, base);
    wakeShop(s.shop_id);
    return { amount, mode: 'counter' };
  }
  const order = await createRzpOrder({ amountPaise: amount, receipt: 'scan_' + s.code });
  await query(`UPDATE scans SET status='done', done_at=COALESCE(done_at, now()), amount=$2, format=$3, file_name=$4, email=$5, want_whatsapp=$6, payment_provider='razorpay', razorpay_order_id=$7 WHERE code=$1`, [...base, order.orderId]);
  return { amount, mode: 'online', order };
}

// Wakes the shop's open screens (DF Shop, PC app) so a scan request or a counter payment shows at once.
async function wakeShop(shopId) {
  try { const { rows } = await query(`SELECT api_key FROM shops WHERE id=$1`, [shopId]); if (rows[0]) await sendWake(rows[0].api_key); } catch { /* best effort */ }
}

// ---- the shop PC's scanner, used from DF Shop on a phone ----
// The scanner a shop PC reported in the last few minutes (PC app 2.3.1+): {name, feeder} or null.
export async function pcScanner(shopId) {
  const { rows } = await query(
    `SELECT caps->'scanner' AS sc FROM printers WHERE shop_id=$1 AND caps ? 'scanner' AND last_seen > now() - interval '6 minutes'
     ORDER BY last_seen DESC LIMIT 1`, [shopId]);
  return rows[0] && rows[0].sc ? { name: String(rows[0].sc.name || 'Scanner'), feeder: rows[0].sc.feeder === true } : null;
}
// The phone asks the PC to scan (glass: one page, feeder: every page in the tray).
export async function askPc(s, shop, { source, color, dpi }) {
  if (!['waiting', 'scanning'].includes(s.status)) throw fail(409, 'This scan is closed.');
  const sc = await pcScanner(s.shop_id);
  if (!sc) throw fail(409, 'The shop PC has no scanner ready. Open the DocuFast PC app (2.3.1 or newer) with the scanner connected.');
  if (s.remote_state === 'asked' || (s.remote_state === 'scanning' && s.remote_at > new Date(Date.now() - 3 * 60000))) throw fail(409, 'The PC is already scanning for this customer.');
  const req = { id: crypto.randomBytes(6).toString('hex'), source: source === 'feeder' && sc.feeder ? 'feeder' : 'glass', color: color !== false, dpi: [150, 200, 300].includes(Number(dpi)) ? Number(dpi) : 300 };
  await query(`UPDATE scans SET remote_req=$2, remote_state='asked', remote_error=NULL, remote_at=now() WHERE code=$1`, [s.code, JSON.stringify(req)]);
  if (s.status === 'waiting') await join(s);
  await wakeShop(s.shop_id);
  return req;
}
// The PC's next check takes the oldest request (only one PC gets it).
export async function takePcRequest(shopId) {
  await query(`UPDATE scans SET remote_state='failed', remote_error='The PC did not answer. Try again.' WHERE shop_id=$1 AND remote_state IN ('asked','scanning') AND remote_at < now() - interval '4 minutes'`, [shopId]).catch(() => {});
  const { rows } = await query(
    `UPDATE scans SET remote_state='scanning', remote_at=now()
     WHERE code = (SELECT code FROM scans WHERE shop_id=$1 AND remote_state='asked' AND status IN ('waiting','scanning') ORDER BY remote_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING code, remote_req`, [shopId]);
  return rows[0] ? { code: rows[0].code, ...rows[0].remote_req } : null;
}
// The PC reports back after sending the pages.
export async function pcDone(s, { id, ok, error }) {
  if (!s.remote_req || s.remote_req.id !== id) throw fail(409, 'Not the current scan request.');
  await query(`UPDATE scans SET remote_state=$2, remote_error=$3, remote_at=now() WHERE code=$1`,
    [s.code, ok ? 'done' : 'failed', ok ? null : String(error || 'The scan did not work.').slice(0, 200)]);
}

// ---- shop ----
export async function listOpenForShop(shopId) {
  const { rows } = await query(
    `SELECT s.code, s.status, s.price, s.amount, s.payment_provider, s.created_at, (SELECT count(*)::int FROM scan_pages p WHERE p.scan_code=s.code) AS pages
     FROM scans s WHERE s.shop_id=$1 AND s.status = ANY($2::text[]) AND s.purged_at IS NULL AND s.created_at > now() - interval '12 hours'
       AND (s.status <> 'waiting' OR s.created_at > now() - interval '45 minutes')
     ORDER BY s.created_at DESC LIMIT 20`, [shopId, OPEN]);
  return rows;
}
// The shop taps Finish: no more pages; the customer's phone moves on to "how do you want it" and pay.
export async function shopFinish(s) {
  if (['done', 'counter', 'paid', 'sent'].includes(s.status)) return;   // already finished (tapped twice, or the customer did)
  if (!['waiting', 'scanning'].includes(s.status)) throw fail(409, 'This scan is closed.');
  const n = (await listPages(s.code)).length;
  if (!n) throw fail(409, 'No pages scanned yet. Scan at least one page, or let the customer cancel.');
  const r = await query(`UPDATE scans SET status='done', done_at=COALESCE(done_at, now()), done_by='shop', busy_at=NULL WHERE code=$1 AND status IN ('waiting','scanning')`, [s.code]);
  if (r.rowCount) later(notifyScan(s.code, 'ready'));
}
// The shop says it is scanning a page now (on) or stopped without one (off), so the customer sees it.
export async function setBusy(s, on) {
  if (!['waiting', 'scanning'].includes(s.status)) return;
  if (s.status === 'waiting') await join(s);
  await query(`UPDATE scans SET busy_at=${on ? 'now()' : 'NULL'} WHERE code=$1`, [s.code]);
}
export async function join(s) {
  if (s.status !== 'waiting') return;
  const r = await query(`UPDATE scans SET status='scanning', joined_at=now() WHERE code=$1 AND status='waiting'`, [s.code]);
  if (r.rowCount) { s.status = 'scanning'; later(notifyScan(s.code, 'started')); }
}
export async function addPage(s, buf, { width, height } = {}) {
  if (!['waiting', 'scanning'].includes(s.status)) throw fail(409, s.status === 'done' ? 'The customer has finished. Ask them to start a new scan for more pages.' : 'This scan is closed.');
  if (!buf || buf.length < 200) throw fail(400, 'The page image is empty.');
  if (buf.length > 4 * 1024 * 1024) throw fail(413, 'The page image is too large.');
  if (!(buf[0] === 0xff && buf[1] === 0xd8)) throw fail(415, 'Send the page as a JPEG image.');
  const n0 = (await query(`SELECT count(*)::int AS c, COALESCE(max(n),0) AS m FROM scan_pages WHERE scan_code=$1`, [s.code])).rows[0];
  if (n0.c >= MAX_PAGES) throw fail(409, `Up to ${MAX_PAGES} pages in one scan.`);
  const url = await putPrivate(`scans/${s.code}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.jpg`, buf, 'image/jpeg');
  if (!url) throw fail(503, 'Secure storage is not set up.');
  const dims = jpegSize(buf) || { width, height };
  const { rows } = await query(
    `INSERT INTO scan_pages (scan_code, n, blob_url, width, height, bytes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [s.code, n0.m + 1, url, dims.width || null, dims.height || null, buf.length]);
  await query(`UPDATE scans SET busy_at=NULL WHERE code=$1`, [s.code]);
  if (s.status === 'waiting') await join(s);
  return rows[0].id;
}
export async function deletePage(code, id) {
  const { rows } = await query(`DELETE FROM scan_pages WHERE scan_code=$1 AND id=$2 RETURNING blob_url`, [code, parseInt(id, 10) || 0]);
  if (!rows.length) throw fail(404, 'That page is already gone.');
  await deletePrivate(rows[0].blob_url).catch(() => {});
}
export async function pageImage(code, id) {
  const { rows } = await query(`SELECT blob_url FROM scan_pages WHERE scan_code=$1 AND id=$2`, [code, parseInt(id, 10) || 0]);
  if (!rows[0]) return null;
  return readBytes(rows[0].blob_url);
}
export async function pageImageByNumber(code, n) {
  const { rows } = await query(`SELECT blob_url FROM scan_pages WHERE scan_code=$1 ORDER BY n, id OFFSET $2 LIMIT 1`, [code, Math.max(0, (parseInt(n, 10) || 1) - 1)]);
  return rows[0] ? readBytes(rows[0].blob_url) : null;
}

// ---- paid ----
// Marks the scan paid (once), writes it into jobs as a finished order for earnings/payouts,
// makes the PDF and e-mails the customer if they asked. Safe to call twice.
export async function markScanPaid(code, { provider, paymentId = null }) {
  const jobCode = generateCode();
  const { rows } = await query(
    `UPDATE scans SET status='paid', paid_at=now(), payment_provider=$2, razorpay_payment_id=COALESCE($3, razorpay_payment_id), job_code=$4
     WHERE code=$1 AND status IN ('done','counter','scanning') AND amount IS NOT NULL RETURNING *`, [code, provider, paymentId, jobCode]);
  const s = rows[0];
  if (!s) return getScan(code);
  const n = (await listPages(code)).length;
  // The ledger row: a finished order without a file (the print queue only takes orders with a file).
  await query(
    `INSERT INTO jobs (code, shop_id, filename, blob_url, pages, copies, color_mode, duplex, amount, status, payment_provider, razorpay_order_id, razorpay_payment_id, service_id, service_name, consent_at, printed_at, collected_at)
     VALUES ($1,$2,$3,NULL,$4,1,'color',false,$5,'printed',$6,$7,$8,'scan','Scan at the shop',$9,now(),now())`,
    [jobCode, s.shop_id, (s.file_name || 'Scan') + (s.format === 'jpg' ? ' (JPG)' : '.pdf'), Math.max(1, n), s.amount, provider, s.razorpay_order_id, paymentId, s.consent_at]);
  const { logStatus } = await import('@/lib/orders/jobs');
  await logStatus(jobCode, 'printed', provider === 'counter' ? 'shop' : 'payment', 'scan ' + code).catch(() => {});
  await finishFiles(s).catch(async (e) => {
    console.error('scan files', code, e.message);
    if (s.email) await query(`UPDATE scans SET email_error=$2 WHERE code=$1 AND emailed_at IS NULL`, [code, ('error: ' + e.message).slice(0, 400)]).catch(() => {});
  });
  await notifyScan(code, 'sent');
  return getScan(code);
}

// Keeping the PDF and e-mailing it are separate: if keeping the PDF fails (storage busy), the
// customer still gets the e-mail and can still download (the PDF is rebuilt from the pages).
async function finishFiles(s) {
  let pdf = null;
  try {
    pdf = await buildPdf(s.code);
    const url = await putPrivate(`scans/${s.code}/${Date.now()}-scan.pdf`, pdf, 'application/pdf');
    await query(`UPDATE scans SET pdf_url=$2, status='sent' WHERE code=$1`, [s.code, url]);
  } catch (e) {
    console.error('scan pdf', s.code, e.message);
    await query(`UPDATE scans SET status='sent' WHERE code=$1 AND status='paid'`, [s.code]).catch(() => {});
  }
  if (s.email) await emailScan(s, pdf);
}
// E-mails the finished scan (PDF, or one JPG per page). Records either when it went or the mail
// service's answer, so the customer's phone and DF Shop never show "Sending…" for ever.
async function emailScan(s, pdf) {
  try {
    const { sendScanEmail } = await import('@/lib/mail');
    let files = s.format === 'jpg'
      ? await jpgFiles(s)
      : [{ name: (s.file_name || 'Scan') + '.pdf', content: pdf || await finishedPdf(s) }];
    // Mail services take about 10 MB: a bigger scan gets a 24-hour download link instead.
    let link = null;
    if (files.reduce((a, f) => a + f.content.length, 0) > 9 * 1024 * 1024) {
      link = (settings.baseUrl() || 'https://print.docufastindia.com') + signed(`/api/scans/${s.code}/file?f=pdf`, `${s.code}.file`, 86400);
      files = [];
    }
    const shop = (await query(`SELECT name FROM shops WHERE id=$1`, [s.shop_id]).catch(() => ({ rows: [] }))).rows[0]?.name || 'DocuFast India';
    const r = await sendScanEmail(s.email, { name: s.file_name || 'Scan', files, format: s.format, link, shop });
    if (r.ok) await query(`UPDATE scans SET emailed_at=now(), email_error=NULL WHERE code=$1`, [s.code]);
    else {
      console.warn('scan e-mail', s.code, r.error);
      await query(`UPDATE scans SET email_error=$2 WHERE code=$1`, [s.code, String(r.error || 'not sent').slice(0, 400)]);
    }
    return r;
  } catch (e) {
    console.warn('scan e-mail', s.code, e.message);
    await query(`UPDATE scans SET email_error=$2 WHERE code=$1`, [s.code, ('error: ' + e.message).slice(0, 400)]).catch(() => {});
    return { ok: false, error: e.message };
  }
}
// The shop taps "Send e-mail again" (after a failure, or the customer says it never came).
export async function resendScanEmail(s) {
  if (!['paid', 'sent'].includes(s.status)) throw fail(409, 'The customer has not paid yet.');
  if (!s.email) throw fail(409, 'The customer did not ask for an e-mail.');
  const r = await emailScan(s, null);
  if (!r.ok) throw fail(502, "The e-mail didn't go: " + friendlyMailError(r.error));
  return r;
}
// The mail service's reply in plain words for the shop and the customer.
export function friendlyMailError(e) {
  const t = String(e || '');
  if (/not set up/i.test(t)) return 'e-mail is not set up yet.';
  if (t === 'not sent') return 'it did not go out. Tap Send e-mail again.';
  if (/^error:/.test(t)) return 'it stopped before sending. Tap Send e-mail again.';
  if (/sender|not (been )?(verified|validated)|unauthori[sz]ed sender/i.test(t)) return 'our sending address is not verified with the mail service.';
  if (/invalid.*(email|to)|email.*invalid|not a valid/i.test(t)) return 'the e-mail address looks wrong.';
  if (/attachment|extension|file/i.test(t)) return 'the mail service refused the attachment.';
  if (/ 401| 403|key|unauthori[sz]ed|permission|blocked|suspend/i.test(t)) return 'the mail service refused our account.';
  if (/ 429|limit|quota|credit/i.test(t)) return 'the daily e-mail limit is used up.';
  return 'the mail service did not accept it.';
}
async function jpgFiles(s) {
  const { rows } = await query(`SELECT blob_url FROM scan_pages WHERE scan_code=$1 ORDER BY n, id`, [s.code]);
  const out = [];
  for (let i = 0; i < rows.length; i++) out.push({ name: `${s.file_name || 'Scan'} - page ${i + 1}.jpg`, content: await readBytes(rows[i].blob_url) });
  return out;
}
export async function buildPdf(code) {
  const { PDFDocument } = await import('@cantoo/pdf-lib');
  const doc = await PDFDocument.create();
  const { rows } = await query(`SELECT blob_url FROM scan_pages WHERE scan_code=$1 ORDER BY n, id`, [code]);
  for (const r of rows) {
    const img = await doc.embedJpg(await readBytes(r.blob_url));
    // A4 portrait (or landscape for wide pages); the scan fills the page keeping its shape.
    const wide = img.width > img.height;
    const W = wide ? 841.89 : 595.28, H = wide ? 595.28 : 841.89;
    const k = Math.min(W / img.width, H / img.height);
    const page = doc.addPage([W, H]);
    page.drawImage(img, { x: (W - img.width * k) / 2, y: (H - img.height * k) / 2, width: img.width * k, height: img.height * k });
  }
  doc.setTitle('DocuFast scan'); doc.setProducer('DocuFast India');
  return Buffer.from(await doc.save());
}
export async function finishedPdf(s) {
  if (s.pdf_url) { try { return await readBytes(s.pdf_url); } catch { /* rebuild */ } }
  return buildPdf(s.code);
}

// The payment webhook: a scan paid by this Razorpay order (idempotent). -> true when it was a scan.
export async function scanPaidByOrder(orderId, paymentId) {
  const { rows } = await query(`SELECT code FROM scans WHERE razorpay_order_id=$1`, [orderId]);
  if (!rows[0]) return false;
  await markScanPaid(rows[0].code, { provider: 'razorpay', paymentId });
  return true;
}

// ---- cleanup: everything older than a day ----
export async function purgeOld(limit = 30) {
  const { rows } = await query(
    `SELECT code, pdf_url FROM scans WHERE purged_at IS NULL AND created_at < now() - ($1 || ' hours')::interval ORDER BY created_at LIMIT $2`, [String(KEEP_HOURS), limit]);
  let n = 0;
  for (const s of rows) {
    const pages = await query(`DELETE FROM scan_pages WHERE scan_code=$1 RETURNING blob_url`, [s.code]);
    for (const p of pages.rows) await deletePrivate(p.blob_url).catch(() => {});
    if (s.pdf_url) await deletePrivate(s.pdf_url).catch(() => {});
    await query(`UPDATE scans SET purged_at=now(), pdf_url=NULL, status=CASE WHEN status IN ('paid','sent') THEN status ELSE 'cancelled' END WHERE code=$1`, [s.code]);
    n++;
  }
  return n;
}
// Files still in use by a scan (so the orphan sweep leaves them alone).
export async function scanBlobUrls(urls) {
  if (!urls.length) return new Set();
  const a = await query(`SELECT blob_url AS u FROM scan_pages WHERE blob_url = ANY($1::text[])`, [urls]);
  const b = await query(`SELECT pdf_url AS u FROM scans WHERE pdf_url = ANY($1::text[])`, [urls]);
  return new Set([...a.rows, ...b.rows].map((r) => r.u));
}

// Width/height from a JPEG header (SOF marker), no image library needed.
export function jpegSize(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

// ---- updates to the customer (DocuFast app notification, or WhatsApp for chat customers) ----
// Only scans linked to a customer (app_ref). Never throws, never holds up the shop.
export async function notifyScan(code, kind) {
  try {
    const { rows } = await query(
      `SELECT s.code, s.app_ref, s.status, s.amount, s.price, s.file_name, s.format, sh.name AS shop, sh.slug,
              (SELECT count(*)::int FROM scan_pages p WHERE p.scan_code=s.code) AS pages
       FROM scans s LEFT JOIN shops sh ON sh.id = s.shop_id WHERE s.code=$1`, [code]);
    const s = rows[0];
    if (!s?.app_ref) return;
    const { customerScanUpdate } = await import('@/lib/notify/customer');
    const url = `/print/${encodeURIComponent(s.slug || '')}/order?scan=${s.code}`;
    const shop = s.shop || 'the shop';
    const pg = `${s.pages} page${s.pages === 1 ? '' : 's'}`;
    const rs = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
    let msg;
    if (kind === 'started') msg = { title: `Scan started at ${shop}`, body: 'The shop is scanning your papers. Open to see each page live.', waBody: `🖨️ *Scan started* at ${shop} (code *${s.code}*).\nYour pages arrive live on the scan page.` };
    else if (kind === 'ready') msg = { title: `Your ${pg} are scanned`, body: `Choose PDF or photos and pay ${rs(s.pages * s.price)} to get the file.`, waBody: `📄 *${pg} scanned* (${s.code}).\nChoose PDF or photos and pay ${rs(s.pages * s.price)} on the scan page, or pay at the counter.` };
    else if (kind === 'sent') {
      const name = (s.file_name || 'Scan') + (s.format === 'jpg' ? '' : '.pdf');
      msg = { title: `Scan sent: ${name}`, body: `${pg}, ${rs(s.amount || 0)} paid. Download it any time today.`, waBody: `✅ *Scan sent*: ${name} (${pg}, ${rs(s.amount || 0)} paid). Here is your file.`,
        scanFile: { code: s.code, key: waKey(s.code) } };
    } else return;
    await customerScanUpdate(s.app_ref, { ...msg, url, tag: 'scan-' + s.code + '-' + kind });
  } catch (e) { console.warn('scan update', code, kind, e.message); }
}

// ---- the customer's scans in the DocuFast app (My prints, live card) ----
const SCAN_STATUS = { waiting: 'scan_waiting', scanning: 'scan_scanning', done: 'scan_choose', counter: 'scan_counter', paid: 'scan_sent', sent: 'scan_sent' };
export async function scansForRef(ref, { live = false } = {}) {
  const { rows } = await query(
    `SELECT s.code, s.status, s.price, s.amount, s.file_name, s.format, s.created_at, s.paid_at, s.purged_at, s.busy_at,
            sh.name AS shop, sh.slug AS shop_slug, sh.area AS shop_area,
            COALESCE(j.pages, (SELECT count(*)::int FROM scan_pages p WHERE p.scan_code=s.code)) AS pages
     FROM scans s LEFT JOIN shops sh ON sh.id=s.shop_id LEFT JOIN jobs j ON j.code=s.job_code
     WHERE s.app_ref=$1 AND s.status <> 'cancelled'
       AND s.created_at > now() - ($2 || ' days')::interval
       AND (s.status <> 'waiting' OR s.created_at > now() - interval '45 minutes')
     ORDER BY s.created_at DESC LIMIT 60`, [ref, live ? '1' : '180']);
  return rows
    .filter((r) => !live || (['waiting', 'scanning', 'done', 'counter'].includes(r.status) && !r.purged_at))
    .map((r) => {
      const status = SCAN_STATUS[r.status] || 'scan_sent';
      const amount = r.amount ?? r.pages * r.price;
      const name = (r.file_name || 'Scan') + (r.format === 'jpg' ? ' (JPG)' : '.pdf');
      return {
        kind: 'scan', code: r.code, status, shop: r.shop, shopSlug: r.shop_slug, area: r.shop_area, createdAt: r.created_at,
        amount, pages: r.pages, price: r.price, fileName: ['scan_sent'].includes(status) ? name : null,
        // the file stays downloadable for a day after the scan started (then it is deleted)
        filesUntil: status === 'scan_sent' && !r.purged_at ? new Date(new Date(r.created_at).getTime() + KEEP_HOURS * 3600e3) : null,
        busy: !!r.busy_at && Date.now() - new Date(r.busy_at).getTime() < BUSY_SECONDS * 1000,
        // the same shape as a print order's files, so lists and search treat it alike
        files: [{ code: r.code, name: 'Scan', pages: r.pages, copies: 1, color: true, duplex: false, status }],
      };
    });
}
