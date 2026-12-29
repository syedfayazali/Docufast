import { shopStatus } from '@/lib/shops/timing';
// The print queue the shop PC works through: pending, printed, failed, retries, reprints.
import { query } from '@/lib/core/db';
import { getJob, logStatus, wakeShopForJob } from '@/lib/orders/jobs';
import { alertPrintFailed, alertTurnSheets } from '@/lib/notify/events';
import { customerPrinted } from '@/lib/notify/customer';

export async function markPrinted(code) {
  const job = await getJob(code);
  await query(
    `UPDATE jobs SET status='printed',print_error=NULL,printed_at=now() WHERE code=$1`,
    [code]
  );
  if (job?.printer_id) {
    await query(
      `UPDATE printers SET jobs_today = jobs_today + 1 WHERE id = $1`,
      [job.printer_id]
    );
  }
  await logStatus(code, 'printed', job?.printer_id ? 'agent' : 'system');
  await customerPrinted(code);
  return job;
}

export async function markPrintFailed(code, errorMsg) {
  const { rows } = await query('UPDATE jobs SET print_error=$1, print_attempts=print_attempts+1, failed_at=now() WHERE code=$2 RETURNING print_attempts', [errorMsg, code]);
  await logStatus(code, 'print_failed', 'agent', errorMsg);
  // ring the shop once per problem (automatic retries don't ring again; pressing Retry starts over)
  if (rows[0]?.print_attempts === 1) await alertPrintFailed(code, errorMsg);
}

export async function retryPrint(code) {
  await query(`UPDATE jobs SET print_error=NULL, print_attempts=0, failed_at=NULL WHERE code=$1 AND status='paid'`, [code]);
  await logStatus(code, 'retry', 'shop');
  await wakeShopForJob(code);
}

export async function findStaleFailedJobs(olderThanHours = 48) {
  const { rows } = await query(
    `SELECT code, blob_url FROM jobs
     WHERE status='paid' AND print_error IS NOT NULL AND blob_url IS NOT NULL
       AND created_at < now() - ($1 || ' hours')::interval`,
    [olderThanHours]
  );
  return rows;
}

// Jobs paid but sitting unprinted far longer than a normal print takes —
// almost always means the shop's agent is offline or crashed, and
// previously nothing surfaced this anywhere until a customer complained.
export async function countStuckJobsByShop(olderThanMinutes = 15) {
  const { rows } = await query(
    `SELECT shop_id, COUNT(*) as count FROM jobs
     WHERE status='paid' AND print_error IS NULL
       AND created_at < now() - ($1 || ' minutes')::interval
     GROUP BY shop_id`,
    [olderThanMinutes]
  );
  const map = {};
  for (const r of rows) map[r.shop_id] = parseInt(r.count, 10);
  return map;
}

export async function assignPrinter(code, printerId) {
  await query(`UPDATE jobs SET printer_id=$1 WHERE code=$2`, [printerId, code]);
}

// Only jobs with NO print_error are handed to an agent. Previously a failed
// job (print_error set) stayed 'paid' with a blob and was returned on every
// poll, so a printer that mis-printed would re-print the same file every
// 10 seconds until someone noticed. A failed job now waits until the shop
// presses Retry (retryPrint clears print_error).
export const MAX_PRINT_ATTEMPTS = 3;

export const RETRY_AFTER_SECONDS = 45;

export const REPRINT_WINDOW_MINUTES = 30;

// A paid job is offered to the agent when it has never failed, OR it failed
// fewer than MAX_PRINT_ATTEMPTS times and the last failure was long enough
// ago. After that it waits for a human (Retry / Reprint) and shows as failed.
// Glossy paper orders print only when they can come out on glossy paper: straight away if one of the
// shop's PCs has a glossy photo printer set up (PC Pro, reported in printers.caps.glossy), otherwise
// once the shop has pressed "Glossy paper loaded" (paper_ready_at). Never on plain paper by itself.
const GLOSSY_PRINTER = `EXISTS (SELECT 1 FROM printers p JOIN shops s ON s.id = p.shop_id
    WHERE p.shop_id = jobs.shop_id AND p.kind = s.print_mode AND p.last_seen > now() - interval '6 minutes' AND p.caps->>'glossy' = 'true')`;
// COALESCE: normal-paper orders have paper = NULL, and NOT (NULL ...) would hide them from every printer.
export const GLOSSY_WAITING = `(COALESCE(jobs.paper, '') = 'glossy' AND jobs.paper_ready_at IS NULL AND NOT ${GLOSSY_PRINTER})`;
// Bond, Legal and A3 paper (print additions): always wait until staff press "Paper loaded".
export const SPECIAL_WAITING = `(COALESCE(jobs.paper, '') IN ('bond','legal','a3') AND jobs.paper_ready_at IS NULL)`;
export const PAPER_WAITING = `(${GLOSSY_WAITING} OR ${SPECIAL_WAITING})`;
// Both sides by hand: the back sides wait until the fronts have printed and staff have turned the stack
// and pressed "Print back sides" (turned_at).
export const TURN_WAITING = `(jobs.hand_of IS NOT NULL AND jobs.turned_at IS NULL)`;

// Ordered while the shop was closed: waits until it opens, unless the shop pressed Print now.
export const HELD = `(jobs.hold_until IS NOT NULL AND jobs.hold_until > now())`;

export async function listPendingPrintJobs(shopId) {
  const retryable = `(print_error IS NULL OR (print_attempts < ${MAX_PRINT_ATTEMPTS} AND failed_at < now() - interval '${RETRY_AFTER_SECONDS} seconds'))`;
  const { rows } = shopId
    ? await query(
        `SELECT * FROM jobs WHERE status='paid' AND payment_provider <> 'test' AND blob_url IS NOT NULL AND ${retryable} AND shop_id=$1 AND NOT ${PAPER_WAITING} AND NOT ${TURN_WAITING} AND NOT ${HELD} ORDER BY created_at ASC LIMIT 20`,
        [shopId]
      )
    : await query(
        `SELECT * FROM jobs WHERE status='paid' AND payment_provider <> 'test' AND blob_url IS NOT NULL AND ${retryable} AND NOT ${PAPER_WAITING} AND NOT ${TURN_WAITING} AND NOT ${HELD} ORDER BY created_at ASC LIMIT 20`
      );
  // An order made while the shop was closed or paused waits past its time if the shop has since
  // extended the pause, closed early or gone on a break: it prints once the shop is really open.
  if (shopId && rows.some((r) => r.hold_until)) {
    const sh = (await query(`SELECT timing, paused_until, open_time, close_time FROM shops WHERE id=$1`, [shopId])).rows[0];
    if (sh && !shopStatus(sh).printsNow) return rows.filter((r) => !r.hold_until);
  }
  return rows;
}

// Paid glossy orders waiting for the shop to load glossy paper (shown with a "Print now" button).
export async function listGlossyWaiting(shopId) {
  if (!shopId) return [];
  const { rows } = await query(
    `SELECT code, filename, pages, copies FROM jobs WHERE shop_id=$1 AND status='paid' AND payment_provider <> 'test' AND blob_url IS NOT NULL AND ${GLOSSY_WAITING} ORDER BY created_at ASC LIMIT 20`, [shopId]);
  return rows;
}

// Paid orders waiting for paper the shop has to load (glossy, bond, Legal, A3): the board shows
// "Load ... paper" with a Print button.
export async function listPaperWaiting(shopId) {
  if (!shopId) return [];
  const { rows } = await query(
    `SELECT code, paper FROM jobs WHERE shop_id=$1 AND status='paid' AND payment_provider <> 'test' AND blob_url IS NOT NULL AND ${PAPER_WAITING} ORDER BY created_at ASC LIMIT 40`, [shopId]);
  return rows;
}

// Both sides by hand: back-sides jobs not yet released. frontPrinted: the fronts are out, so staff can
// turn the stack and press Print back sides.
export async function listTurnWaiting(shopId) {
  if (!shopId) return [];
  const { rows } = await query(
    `SELECT b.code, b.hand_of, (f.status = 'printed') AS front_printed FROM jobs b LEFT JOIN jobs f ON f.code = b.hand_of
     WHERE b.shop_id=$1 AND b.status='paid' AND b.payment_provider <> 'test' AND b.blob_url IS NOT NULL AND b.hand_of IS NOT NULL AND b.turned_at IS NULL
     ORDER BY b.created_at ASC LIMIT 40`, [shopId]);
  return rows;
}

// The shop pressed Print now on an order that was waiting for the shop to open.
export async function releaseHeld(shopId, code) {
  const { rowCount } = await query(
    `UPDATE jobs SET hold_until = NULL WHERE code=$1 AND shop_id=$2 AND status='paid' AND hold_until IS NOT NULL`, [code, shopId]);
  if (rowCount > 0) { await logStatus(code, 'released', 'shop', 'print now (ordered while closed)'); await wakeShopForJob(code); }
  return rowCount > 0;
}

// The shop loaded the order's paper (glossy, bond, Legal or A3): let this order print now.
export async function markPaperReady(shopId, code) {
  const { rows } = await query(
    `UPDATE jobs SET paper_ready_at = now() WHERE code=$1 AND shop_id=$2 AND paper IN ('glossy','bond','legal','a3') AND status='paid' AND paper_ready_at IS NULL RETURNING paper`, [code, shopId]);
  if (rows[0]) {
    await logStatus(code, 'paper_ready', 'shop', `${rows[0].paper} paper loaded`);
    // Both sides by hand on special paper: the back sides use the same sheets, so they need no second press.
    await query(`UPDATE jobs SET paper_ready_at = now() WHERE hand_of=$1 AND shop_id=$2 AND paper_ready_at IS NULL`, [code, shopId]).catch(() => {});
    await wakeShopForJob(code);
  }
  return !!rows[0];
}

// Both sides by hand: the fronts have printed and staff turned the stack. -> { ok } | { error }
export async function markTurned(shopId, code) {
  const { rows } = await query(
    `SELECT b.code, b.status, b.turned_at, f.status AS front_status FROM jobs b LEFT JOIN jobs f ON f.code = b.hand_of
     WHERE b.code=$1 AND b.shop_id=$2 AND b.hand_of IS NOT NULL`, [code, shopId]);
  const r = rows[0];
  if (!r) return { error: 'This order is not waiting for the sheets to be turned.' };
  if (r.turned_at) return { error: 'The back sides are already printing.' };
  if (r.status !== 'paid') return { error: 'This order is not waiting to print.' };
  if (r.front_status !== 'printed') return { error: 'The front sides have not printed yet. Press this after they come out.' };
  const { rowCount } = await query(`UPDATE jobs SET turned_at = now() WHERE code=$1 AND turned_at IS NULL`, [code]);
  if (rowCount > 0) { await logStatus(code, 'turned', 'shop', 'sheets turned, back sides printing'); await wakeShopForJob(code); }
  return { ok: rowCount > 0 };
}

// Put an already-printed job back in the queue (bad print, paper jam, wrong
// printer). Only possible while the file is still kept (REPRINT_WINDOW).
export async function reprintJob(code) {
  const { rowCount } = await query(
    `UPDATE jobs SET status='paid', print_error=NULL, print_attempts=0, failed_at=NULL, printed_at=NULL
     WHERE code=$1 AND status='printed' AND blob_url IS NOT NULL
       AND printed_at > now() - (COALESCE((SELECT retention_minutes FROM shops WHERE id=jobs.shop_id), $2::INT) || ' minutes')::interval`,
    [code, REPRINT_WINDOW_MINUTES]
  );
  if (rowCount > 0) { await logStatus(code, 'reprint', 'shop'); await wakeShopForJob(code); }
  return rowCount > 0;
}

// Which shop does a link-less ("no ?shop=") job belong to? Only answerable
// when it's unambiguous: exactly one active shop, OR several shops exist but
// exactly one of them has a live agent (printer seen in the last 6 minutes).
// The second case matters once test/extra shops have been added: without it
// every job from a link without ?shop= sat at shop_id NULL, showing the
// customer "paid - printing soon" forever while no agent ever saw it.
export async function getOnlyActiveShop() {
  const { rows } = await query(`SELECT * FROM shops WHERE active=true LIMIT 2`);
  if (rows.length === 1) return rows[0];
  const online = await query(
    `SELECT s.* FROM shops s
     WHERE s.active=true AND EXISTS (
       SELECT 1 FROM printers p WHERE p.shop_id=s.id AND p.kind = s.print_mode AND p.last_seen > now() - interval '6 minutes')
     LIMIT 2`
  );
  return online.rows.length === 1 ? online.rows[0] : null;
}

export async function claimUnassignedJobs(shopId) {
  const only = await getOnlyActiveShop();
  if (!only || only.id !== shopId) return 0;
  const { rowCount } = await query(
    `UPDATE jobs SET shop_id=$1 WHERE shop_id IS NULL AND status IN ('paid','pending_payment')`,
    [shopId]
  );
  return rowCount;
}

// Paid orders this shop's computer has not printed yet (the heartbeat reports this so a
// desktop app that missed a wake-up, or whose check got stuck, fetches them right away).
export async function countWaitingJobs(shopId) {
  const { rows } = await query(
    `SELECT count(*)::int AS n FROM jobs WHERE shop_id=$1 AND status='paid' AND payment_provider <> 'test' AND blob_url IS NOT NULL AND print_error IS NULL`,
    [shopId]);
  return rows[0]?.n || 0;
}

// The shop PC or the shop phone reports how printing an order went. Same rules for both:
// a repeated "printed" report is harmless; a failure is recorded for auto-retry.
export async function reportPrintResult(job, { success, error }) {
  if (job.status === 'printed') return { ok: true, already: true };
  if (success) {
    await markPrinted(job.code);
    // Both sides by hand: the fronts are out, so ring the shop to turn the sheets for the backs.
    if (job.layout?.handPart === 'front') await alertTurnSheets(job.code);
  } else await markPrintFailed(job.code, String(error || 'Unknown print error').slice(0, 500));
  return { ok: true };
}
