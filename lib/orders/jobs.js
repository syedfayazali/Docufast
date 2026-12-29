// Print orders ("jobs"): create, read, pay, refund, delete, history and clean-up.
import { createHash, randomBytes } from 'crypto';
import { ACC_BALANCE } from '@/lib/accounts/accounts';
import { safeEqual } from '@/lib/auth';
import { IST, query } from '@/lib/core/db';
import { getPool } from '@/lib/database/client';
import { ready } from '@/lib/database';
import { REPRINT_WINDOW_MINUTES } from '@/lib/printing/queue';
import { shopLogoUrl } from '@/lib/shops/profile';
import { jobChannel, ownerChannel, sendBroadcast, sendWake, shopChannel } from '@/lib/wake';
import { alertNewOrder } from '@/lib/notify/events';
import { customerPaid } from '@/lib/notify/customer';
import { finishWords, cleanPaper, PAPER_NAMES } from '@/lib/pricing';
import { layoutLabel } from '@/lib/printing/layout';

// SQL: a printed order still has hand finishing to do (spiral, lamination, staple, cover, hard binding, booklet).
export const NEEDS_FINISH_SQL = (a = '') => `(COALESCE(${a}finish_spiral_books,0) + COALESCE(${a}finish_laminate_sheets,0) > 0 OR ${a}finish_extra IS NOT NULL)`;
export const needsFinish = (job) => !!(job.finish_spiral_books || job.finish_laminate_sheets || job.finish_extra);
// Everything the shop does by hand for this order, in words ("Spiral × 1 · Staple × 2").
export function jobFinishWords(job) {
  const x = job.finish_extra || {};
  return finishWords({ books: job.finish_spiral_books || 0, sheets: job.finish_laminate_sheets || 0, staples: x.staples || 0, covers: x.covers || 0, hard: x.hard || 0, hardColour: x.hardColour, hardWords: x.hardWords, booklet: x.booklet || 0 });
}
// The print layout of this order in words ("4 pages on one side · pages 2-5"), or ''.
export function jobLayoutWords(job) {
  const l = job.layout || {};
  if (!job.layout && !(job.paper && job.paper !== 'glossy')) return '';
  const part = l.colourPart === 'color' ? `colour pages ${l.colourPages}` : l.colourPart === 'bw' ? `B&W part of a mixed order (colour pages ${l.colourPages} print separately)` : '';
  const hand = l.handPart === 'front' ? `Both sides by hand: FRONT sides${l.handCopies > 1 ? ` of ${l.handCopies} copies` : ''}, then turn the stack`
    : l.handPart === 'back' ? `Both sides by hand: BACK sides${l.handCopies > 1 ? ` of ${l.handCopies} copies` : ''}, print after turning the stack` : '';
  const paper = job.paper && job.paper !== 'glossy' && PAPER_NAMES[job.paper] ? PAPER_NAMES[job.paper] : '';
  return [layoutLabel(l), part, hand, paper].filter(Boolean).join(' · ');
}

// ---- Status history + file access log helpers (never throw: auditing must
// not be able to break a payment or a print) ----
export async function logStatus(code, status, actor = 'system', note = null) {
  try {
    await query(
      `INSERT INTO job_status_history (job_code, status, actor, note) VALUES ($1,$2,$3,$4)`,
      [code, status, String(actor).slice(0, 60), note ? String(note).slice(0, 300) : null]
    );
  } catch (err) { console.warn('logStatus failed:', err.message); }
  // Push: open shop boards, the owner dashboard and the customer's status page
  // refresh right away instead of polling. (Creation itself is not news.)
  if (status !== 'pending_payment') await notifyJob(code);
}

// Fire the three "something changed" pings in parallel. Never throws.
export async function notifyJob(code) {
  try {
    const { rows } = await query(`SELECT s.api_key FROM jobs j LEFT JOIN shops s ON s.id = j.shop_id WHERE j.code = $1`, [code]);
    const pings = [sendBroadcast(jobChannel(code), 'update'), sendBroadcast(ownerChannel(), 'update')];
    if (rows[0]?.api_key) pings.push(sendBroadcast(shopChannel(rows[0].api_key), 'update'));
    await Promise.all(pings);
  } catch (err) { console.warn('notifyJob failed:', err.message); }
}

export async function getJobHistory(code) {
  const { rows } = await query(
    `SELECT status, actor, note, created_at FROM job_status_history WHERE job_code=$1 ORDER BY created_at ASC, id ASC`,
    [code]
  );
  return rows;
}

export async function logFileAccess({ code, shopId = null, actor = 'agent', outcome, ip = null, userAgent = null }) {
  try {
    await query(
      `INSERT INTO file_access_log (job_code, shop_id, actor, outcome, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6)`,
      [code, shopId, actor, outcome, ip ? String(ip).slice(0, 100) : null, userAgent ? String(userAgent).slice(0, 200) : null]
    );
  } catch (err) { console.warn('logFileAccess failed:', err.message); }
}

export async function getFileAccessLog(code) {
  const { rows } = await query(
    `SELECT actor, shop_id, outcome, ip, created_at FROM file_access_log WHERE job_code=$1 ORDER BY created_at ASC, id ASC`,
    [code]
  );
  return rows;
}

export function publicView(job) {
  return {
    code: job.code,
    shopId: job.shop_id,
    printerId: job.printer_id,
    filename: job.filename,
    pages: job.pages,
    copies: job.copies,
    colorMode: job.color_mode,
    duplex: job.duplex,
    amount: job.amount,
    status: job.status,
    printError: job.print_error || null,
    printAttempts: job.print_attempts || 0,
    serviceName: job.service_name || null,
    createdAt: job.created_at,
    printedAt: job.printed_at,
    collectedAt: job.collected_at || null,
    payAtCounter: job.payment_provider === 'counter',
    isTest: job.payment_provider === 'test',
    sigStatus: job.sig_status || null,
    sigSigner: job.sig_signer || null,
    source: job.source === 'whatsapp' ? 'whatsapp' : job.app_ref ? 'app' : 'web',
    paper: cleanPaper(job.paper) || 'plain',
    paperReady: !!job.paper_ready_at,
    // Both sides by hand: this job is the back sides of handOf (front sides); turned = staff turned the stack.
    handOf: job.hand_of || null,
    handPart: job.layout?.handPart || null,
    turned: !!job.turned_at,
    // Prints when the shop opens (ordered while it was closed); the shop can press Print now.
    holdUntil: job.hold_until && new Date(job.hold_until) > new Date() ? job.hold_until : null,
    spiralBooks: job.finish_spiral_books || 0,
    laminateSheets: job.finish_laminate_sheets || 0,
    finishAmount: job.finish_amount || 0,
    finishedAt: job.finished_at || null,
    // Staple, file cover, hard binding and booklet (print additions), and the words for all hand finishing.
    staples: job.finish_extra?.staples || 0,
    covers: job.finish_extra?.covers || 0,
    hardBooks: job.finish_extra?.hard || 0,
    hardColour: job.finish_extra?.hardColour || null,
    hardWords: job.finish_extra?.hardWords || null,
    booklets: job.finish_extra?.booklet || 0,
    finishWords: jobFinishWords(job) || null,
    // What the server did to the PDF (pages on one side, pages to print, turned/fitted, booklet, colour part).
    layoutWords: jobLayoutWords(job) || null,
    // Printed, but the shop still has to bind, staple, laminate or fold it before it is ready.
    toFinish: job.status === 'printed' && needsFinish(job) && !job.finished_at,
  };
}

// The customer's phone checked the file's digital signature (Protected PDF tool). Only known results are kept.
export const SIG_STATUSES = ['valid', 'untrusted', 'added', 'changed', 'unchecked'];
export function cleanSignature(sig) {
  if (!sig || typeof sig !== 'object' || !SIG_STATUSES.includes(sig.status)) return null;
  const signer = typeof sig.signer === 'string' ? sig.signer.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) : null;
  return { status: sig.status, signer: signer || null };
}
async function saveSignature(job) {
  if (!job.signature) return;
  await query(`UPDATE jobs SET sig_status=$2, sig_signer=$3 WHERE code=$1`, [job.code, job.signature.status, job.signature.signer]).catch(() => {});
}

// Print additions: the layout the server made and any hand finishing beyond spiral/lamination.
async function saveOptions(job) {
  if (job.handOf) await query(`UPDATE jobs SET hand_of=$2 WHERE code=$1`, [job.code, job.handOf]);
  if (!job.layout && !job.finishExtra) return;
  await query(`UPDATE jobs SET layout=$2, finish_extra=$3, finish_amount=COALESCE($4, finish_amount) WHERE code=$1`,
    [job.code, job.layout ? JSON.stringify(job.layout) : null, job.finishExtra ? JSON.stringify(job.finishExtra) : null, job.finishAmount || null]);
}

// ---- Jobs ----
export async function createJob(job) {
  await query(
    `INSERT INTO jobs (code,shop_id,filename,blob_url,pages,copies,color_mode,duplex,amount,status,payment_provider,razorpay_order_id,service_id,service_name,service_fee,coupon_code,discount,consent_at,delete_token_hash,account_id,exact_size)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [job.code, job.shopId || null, job.filename, job.blobUrl, job.pages, job.copies,
     job.colorMode, job.duplex, job.amount, job.status, job.paymentProvider, job.razorpayOrderId || null,
     job.serviceId || null, job.serviceName || null, job.serviceFee || null,
     job.couponCode || null, job.discount || null,
     job.consent ? new Date() : null, job.deleteTokenHash || null, job.accountId || null, !!job.exactSize]
  );
  if (job.appRef) await query(`UPDATE jobs SET app_ref=$2 WHERE code=$1`, [job.code, job.appRef]);
  // Ordered while the shop is closed, on a break or paused: it waits until the shop opens (see lib/shops/timing).
  if (job.holdUntil) await query(`UPDATE jobs SET hold_until=$2 WHERE code=$1`, [job.code, job.holdUntil]);
  if (cleanPaper(job.paper)) await query(`UPDATE jobs SET paper=$2 WHERE code=$1`, [job.code, cleanPaper(job.paper)]);
  if (job.finishBooks || job.finishSheets) await query(`UPDATE jobs SET finish_spiral_books=$2, finish_laminate_sheets=$3, finish_amount=$4 WHERE code=$1`, [job.code, job.finishBooks || null, job.finishSheets || null, job.finishAmount || null]);
  await saveOptions(job);
  await saveSignature(job);
  await logStatus(job.code, job.status, 'customer', job.consent ? 'consent given' : null);
}

// Business-account order: the credit check and the insert happen under a lock
// per account, so simultaneous orders can never push it past its limit.
// -> { ok:true } | { over:true }
export async function createAccountJob(job, accountId) {
  await ready();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['acct:' + accountId]);
    const { rows } = await client.query(`SELECT a.credit_limit, (${ACC_BALANCE}) AS balance FROM accounts a WHERE a.id=$1 AND a.active`, [accountId]);
    if (!rows[0] || job.amount > Math.max(0, rows[0].credit_limit - parseInt(rows[0].balance))) {
      await client.query('ROLLBACK');
      return { over: true };
    }
    await client.query(
      `INSERT INTO jobs (code,shop_id,filename,blob_url,pages,copies,color_mode,duplex,amount,status,payment_provider,razorpay_payment_id,service_id,service_name,service_fee,coupon_code,discount,consent_at,delete_token_hash,account_id,exact_size)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'paid','account',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [job.code, job.shopId || null, job.filename, job.blobUrl, job.pages, job.copies, job.colorMode, job.duplex, job.amount,
       'account:' + accountId, job.serviceId || null, job.serviceName || null, job.serviceFee || null, job.couponCode || null, job.discount || null,
       job.consent ? new Date() : null, job.deleteTokenHash || null, accountId, !!job.exactSize]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { client.release(); }
  if (job.appRef) await query(`UPDATE jobs SET app_ref=$2 WHERE code=$1`, [job.code, job.appRef]);
  if (job.holdUntil) await query(`UPDATE jobs SET hold_until=$2 WHERE code=$1`, [job.code, job.holdUntil]);
  if (cleanPaper(job.paper)) await query(`UPDATE jobs SET paper=$2 WHERE code=$1`, [job.code, cleanPaper(job.paper)]);
  if (job.finishBooks || job.finishSheets) await query(`UPDATE jobs SET finish_spiral_books=$2, finish_laminate_sheets=$3, finish_amount=$4 WHERE code=$1`, [job.code, job.finishBooks || null, job.finishSheets || null, job.finishAmount || null]);
  await saveOptions(job);
  await saveSignature(job);
  await logStatus(job.code, 'paid', 'account', job.consent ? 'consent given' : null);
  await query(`UPDATE coupons SET used_count = used_count + 1 WHERE code = $1`, [job.couponCode]).catch(() => {});
  await wakeShopForJob(job.code);
  await alertNewOrder(job.code);
  return { ok: true };
}

export async function getJob(code) {
  const { rows } = await query('SELECT * FROM jobs WHERE code=$1', [code]);
  return rows[0] || null;
}

// Every job paid by one Razorpay order (a multi-file order has several).
export async function listJobsByRazorpayOrder(razorpayOrderId) {
  const { rows } = await query('SELECT * FROM jobs WHERE razorpay_order_id=$1 ORDER BY created_at, code', [razorpayOrderId]);
  return rows;
}

export async function markPaid(code, razorpayPaymentId) {
  const r = await query(
    `UPDATE jobs SET status='paid',razorpay_payment_id=$1,
       payment_provider = CASE WHEN status='on_hold' THEN 'razorpay' ELSE payment_provider END
     WHERE code=$2 AND status IN ('pending_payment','on_hold')`,
    [razorpayPaymentId, code]
  );
  if (r.rowCount > 0) {
    await logStatus(code, 'paid', 'payment');
    // A coupon counts as used once the order is actually paid.
    await query(`UPDATE coupons SET used_count = used_count + 1 WHERE code = (SELECT coupon_code FROM jobs WHERE code=$1)`, [code]).catch(() => {});
    await wakeShopForJob(code);
    await alertNewOrder(code);
    await customerPaid(code);
  }
}

// Tell the job's shop agent to check for work right now (push). Never throws.
export async function wakeShopForJob(code) {
  try {
    const { rows } = await query(
      `SELECT s.api_key FROM jobs j JOIN shops s ON s.id = j.shop_id WHERE j.code = $1`,
      [code]
    );
    if (rows[0]?.api_key) await sendWake(rows[0].api_key);
  } catch (err) {
    console.warn('wakeShopForJob failed:', err.message);
  }
}

// Two real cleanup cases the app previously never handled:
//   1. A customer uploads a file, then abandons checkout — the file sits
//      in Blob storage forever (uploaded before payment even happens),
//      accumulating storage cost and holding onto a document (possibly an
//      ID proof, certificate, etc.) nobody ever paid for or printed.
//   2. A job's print permanently fails and is never retried successfully —
//      the file used to only get deleted on the SUCCESS path in
//      /api/agent/[code]/result, never on failure.
// Both return the rows so the cron job can delete the actual Blob files
// (deletion is an external API call, so it belongs in the route, not here).
export async function findAbandonedJobs(olderThanHours = 2) {
  const { rows } = await query(
    `SELECT code, blob_url FROM jobs
     WHERE blob_url IS NOT NULL AND (
       (status='pending_payment' AND created_at < now() - ($1 || ' hours')::interval)
       OR (status='on_hold' AND created_at < now() - interval '24 hours'))`,
    [olderThanHours]
  );
  return rows;
}

export async function markJobExpired(code) {
  await query(`UPDATE jobs SET status='expired', blob_url=NULL WHERE code=$1`, [code]);
  await logStatus(code, 'expired', 'cleanup');
}

export async function clearJobBlob(code) {
  await query(`UPDATE jobs SET blob_url=NULL WHERE code=$1`, [code]);
}

// Printed files are kept only for the reprint window, then removed.
export async function findExpiredPrintedBlobs(shopId = null) {
  const { rows } = await query(
    `SELECT code, blob_url FROM jobs
     WHERE status='printed' AND blob_url IS NOT NULL
       AND printed_at < now() - (COALESCE((SELECT retention_minutes FROM shops WHERE id=jobs.shop_id), $1::INT) || ' minutes')::interval
       AND ($2::TEXT IS NULL OR shop_id=$2)
     LIMIT 20`,
    [REPRINT_WINDOW_MINUTES, shopId]
  );
  return rows;
}

// Razorpay orders created for this shop in the last hour that are still
// unpaid in our DB — candidates for the payment reconcile in pending.js
// (covers a customer who paid then closed the tab AND a missed webhook).
export async function listRecentUnpaidRazorpayJobs(shopId, minutes = 60) {
  const { rows } = await query(
    `SELECT code, razorpay_order_id FROM jobs
     WHERE status='pending_payment' AND razorpay_order_id IS NOT NULL
       AND (shop_id=$1 OR shop_id IS NULL)
       AND created_at > now() - ($2 || ' minutes')::interval
     ORDER BY created_at ASC LIMIT 10`,
    [shopId, minutes]
  );
  return rows;
}

// Cron version of the reconcile list: every shop, last 24 hours.
export async function listUnpaidRazorpayJobsAll(hours = 24) {
  const { rows } = await query(
    `SELECT code, razorpay_order_id FROM jobs
     WHERE status='pending_payment' AND razorpay_order_id IS NOT NULL
       AND created_at > now() - ($1 || ' hours')::interval
     ORDER BY created_at ASC LIMIT 200`,
    [hours]
  );
  return rows;
}

export async function listRecentJobs({ shopId, limit = 100 } = {}) {
  const { rows } = shopId
    ? await query(`SELECT * FROM jobs WHERE shop_id=$1 ORDER BY created_at DESC LIMIT $2`, [shopId, limit])
    : await query(`SELECT * FROM jobs ORDER BY created_at DESC LIMIT $1`, [limit]);
  return rows;
}

// One shop's orders from today (India time) that count on its dashboard: paid or printed, newest first.
export async function listTodayJobs(shopId) {
  const { rows } = await query(
    `SELECT * FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed')
       AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date
     ORDER BY created_at DESC LIMIT 1000`, [shopId]);
  return rows;
}

// One shop's paid or printed orders created between two days (India time, both included), newest first.
export async function listJobsBetween(shopId, from, to) {
  const { rows } = await query(
    `SELECT * FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed')
       AND (created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2::date AND $3::date
     ORDER BY created_at DESC LIMIT 5000`, [shopId, from, to]);
  return rows;
}

// Extra, customer-safe context for the status page: which shop, whether its
// print computer is online right now, and how many paid jobs are ahead.
export async function getJobStatusExtras(job) {
  const out = { shopName: null, shopCity: null, shopAddress: null, shopOnline: null, ahead: 0 };
  if (!job.shop_id) return out;
  const shop = await query(
    `SELECT s.name, s.city, s.address, s.slug, s.logo_ver,
       EXISTS (SELECT 1 FROM printers p WHERE p.shop_id=s.id AND p.kind = s.print_mode AND p.last_seen > now() - interval '6 minutes') AS online
     FROM shops s WHERE s.id=$1`, [job.shop_id]);
  if (shop.rows[0]) {
    out.shopLogo = shopLogoUrl(shop.rows[0]);
    out.shopName = shop.rows[0].name; out.shopCity = shop.rows[0].city;
    out.shopAddress = shop.rows[0].address; out.shopOnline = !!shop.rows[0].online;
  }
  if (job.status === 'paid') {
    const a = await query(
      `SELECT COUNT(*) AS c FROM jobs WHERE shop_id=$1 AND status='paid' AND print_error IS NULL AND created_at < $2`,
      [job.shop_id, job.created_at]);
    out.ahead = parseInt(a.rows[0].c) || 0;
  }
  return out;
}

// Marks a job refunded (only from paid/printed) and drops its file reference.
export async function markRefunded(code, refundId, amount) {
  const { rows } = await query(
    `UPDATE jobs SET status='refunded', refund_id=$2, refund_amount=$3, refunded_at=now(), blob_url=NULL
     WHERE code=$1 AND status IN ('paid','printed') RETURNING *`, [code, refundId, amount]);
  if (rows[0]) await logStatus(code, 'refunded', 'owner', `refund ${refundId}`);
  return rows[0] || null;
}

// ---- Customer-requested deletion (DPDP) ----
export function newDeleteToken() {
  const token = randomBytes(24).toString('base64url');
  return { token, hash: hashDeleteToken(token) };
}

function hashDeleteToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

// Proof the caller is the customer: the secret token given at order time, or
// the full Razorpay payment id (which only the payer receives).
export function canDeleteJob(job, { token, paymentId }) {
  if (token && job.delete_token_hash && safeEqual(hashDeleteToken(token), job.delete_token_hash)) return true;
  if (paymentId && job.razorpay_payment_id && safeEqual(String(paymentId).trim(), job.razorpay_payment_id)) return true;
  return false;
}

// Statuses where deleting the file cannot strand a paid, unprinted order.
export const CUSTOMER_DELETABLE = ['pending_payment', 'on_hold', 'printed', 'refunded', 'expired'];

export async function markJobDeleted(code) {
  await query(
    `UPDATE jobs SET blob_url=NULL, deleted_at=now(),
       status = CASE WHEN status IN ('pending_payment','on_hold') THEN 'expired' ELSE status END
     WHERE code=$1`, [code]);
  await logStatus(code, 'file_deleted', 'customer', 'deleted at customer request');
}

// Rows for the CSV export (printed + refunded orders in a date range, India dates).
export async function listJobsForExport(from, to, shopId = null) {
  const { rows } = await query(
    `SELECT j.code, (j.created_at ${IST}) AS created, (j.printed_at ${IST}) AS printed, s.name AS shop,
            j.filename, j.pages, j.copies, j.color_mode, j.duplex, j.amount, j.status, j.refund_amount,
            j.created_at, CASE WHEN j.source='whatsapp' THEN 'whatsapp' WHEN j.app_ref IS NOT NULL THEN 'app' ELSE 'web' END AS source,
            (j.payment_provider = 'counter') AS counter, j.paper, j.service_name, (j.collected_at IS NOT NULL) AS collected
     FROM jobs j LEFT JOIN shops s ON s.id=j.shop_id
     WHERE j.status IN ('printed','refunded') AND (j.created_at ${IST})::date BETWEEN $1::date AND $2::date
       AND ($3::text IS NULL OR j.shop_id = $3)
     ORDER BY j.created_at ASC LIMIT 20000`, [from, to, shopId]);
  return rows;
}

// Of these file URLs, the ones some order still points at (used by the orphan-file sweep).
export async function referencedBlobUrls(urls) {
  if (!urls.length) return new Set();
  const { rows } = await query('SELECT blob_url FROM jobs WHERE blob_url = ANY($1::text[])', [urls]);
  return new Set(rows.map(r => r.blob_url));
}
