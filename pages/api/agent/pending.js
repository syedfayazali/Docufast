import { isLegacyAgentKey } from '@/lib/auth';
import { listRecentUnpaidRazorpayJobs, markPaid, findExpiredPrintedBlobs, clearJobBlob, NEEDS_FINISH_SQL, jobFinishWords } from '@/lib/orders/jobs';
import { checkAndBindMachine } from '@/lib/printing/printers';
import { listPendingPrintJobs, assignPrinter, claimUnassignedJobs, listGlossyWaiting, listPaperWaiting, listTurnWaiting } from '@/lib/printing/queue';
import { getShopByApiKey } from '@/lib/shops/shops';
import { getPlan, canRoutePrinters } from '@/lib/plans';
import { printKind } from '@/lib/printing/kind';
import { findCapturedPayment, isConfigured } from '@/lib/razorpay';
import { deleteFile } from '@/lib/blob';
import { privateEnabled, signFileLink } from '@/lib/privateBlob';
import { requestOrigin } from '@/lib/baseUrl';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';
import { dispatchDue } from '@/lib/notify/campaigns';
import { waitUntil } from '@vercel/functions';
import { takePcRequest } from '@/lib/scans/scans';
import { shopStatus } from '@/lib/shops/timing';
import { query } from '@/lib/core/db';

// Per-shop throttle for the Razorpay reconcile below (best effort — resets
// on cold start, which only means one extra check).
const lastReconcile = new Map();
const RECONCILE_EVERY_MS = 45 * 1000;

// Asks Razorpay about unfinished payments in parallel and gives up after 4s, so it can never
// hold up a shop PC that is waiting for its orders. Returns how many it marked paid.
async function reconcilePayments(shopId) {
  if (!isConfigured()) return 0;
  const now = Date.now();
  if (now - (lastReconcile.get(shopId) || 0) < RECONCILE_EVERY_MS) return 0;
  lastReconcile.set(shopId, now);
  try {
    const unpaid = await listRecentUnpaidRazorpayJobs(shopId, 60);
    let marked = 0;
    const work = Promise.all(unpaid.map(async j => {
      const paymentId = await findCapturedPayment(j.razorpay_order_id).catch(() => null);
      if (paymentId) { await markPaid(j.code, paymentId); marked++; }
    }));
    await Promise.race([work, new Promise(r => setTimeout(r, 4000))]);
    return marked;
  } catch (err) {
    console.error('reconcilePayments failed:', err.message);
    return 0;
  }
}

const lastPurge = new Map();
async function purgePrinted(shopId) {
  const now = Date.now();
  if (now - (lastPurge.get(shopId) || 0) < 5 * 60 * 1000) return;
  lastPurge.set(shopId, now);
  try {
    for (const j of await findExpiredPrintedBlobs(shopId)) {
      await deleteFile(j.blob_url).catch(() => {});
      await clearJobBlob(j.code);
    }
  } catch (err) { console.error('purgePrinted failed:', err.message); }
}

async function handler(req, res) {
  // scheduled offer notifications go out while any shop is online (finished after the reply is sent)
  try { waitUntil(dispatchDue().catch(() => 0)); } catch { /* not on Vercel */ }

  const agentKey = req.headers['x-agent-key'];
  const printerId = req.headers['x-printer-id'] || null;
  const machineId = req.headers['x-machine-id'] || null;

  let shopId = null, shopPrintMode = 'pc', printerRouting = true, shopRow = null;
  if (!isLegacyAgentKey(agentKey)) {
    const shop = await getShopByApiKey(agentKey);
    if (!shop) return res.status(401).json({ error: 'Invalid agent key' });
    shopId = shop.id; shopRow = shop;
    shopPrintMode = shop.print_mode || 'pc';
    printerRouting = canRoutePrinters(shop);

    // One-shop-key-one-computer enforcement (same as heartbeat.js).
    const bind = await checkAndBindMachine(shopId, machineId, null, getPlan(shop.plan) ? getPlan(shop.plan).maxPrinters : 1);
    if (!bind.ok) {
      return res.status(409).json({
        error: 'duplicate_key',
        message: 'This shop key is already active on another computer. If you\'ve moved to a new PC, ask the platform owner to reset it for this shop.',
      });
    }

    // Rescue jobs that were paid but never reached this shop (see db.js).
    await claimUnassignedJobs(shopId).catch(() => {});
    // LEAN_POLL=1 makes this route cheap: payment reconcile and the printed-file
    // purge then run only from the cron job (/api/cron/cleanup). Leave it unset
    // until the cron runs often enough (see README note in .env.example), because
    // the daily cron alone leaves printed files up to a day.
  }

  // Shop prints from its phone (DF Shop app): this PC shows orders but never prints them.
  // A DF Shop phone asked this PC to scan a customer's papers (works in any print mode).
  const scanRequest = shopId ? await takePcRequest(shopId).catch(() => null) : null;
  // The shop's open / paused / closed status, for the PC app's banner (Resume works from there too).
  let shopState = null;
  if (shopRow) { try { const t = shopStatus(shopRow); shopState = { state: t.state, label: t.label, pausedUntil: t.pausedUntil }; } catch { /* not shown */ } }
  if (shopId && shopPrintMode === 'phone') return res.status(200).json({ serverTime: Date.now(), jobs: [], printMode: 'phone', scanRequest, shopState });

  // Orders first: a shop PC woken up for a new order gets it straight away.
  let jobs = await listPendingPrintJobs(shopId);
  if (shopId && !settings.leanPoll()) {
    // Only when there is nothing to print: rescue payments Razorpay captured that we never
    // heard about (they print on this same call), and remove expired printed files.
    if (!jobs.length && (await reconcilePayments(shopId)) > 0) jobs = await listPendingPrintJobs(shopId);
    purgePrinted(shopId);
  }

  if (printerId) {
    await Promise.all(jobs.map(j => assignPrinter(j.code, printerId)));
  }

  return res.status(200).json({
    serverTime: Date.now(),
    scanRequest,
    shopState,
    // PC Pro (several printers): the PC app may send B&W, colour and photo orders to different printers.
    printerRouting,
    // Paid glossy-paper orders waiting until the shop loads glossy paper (the PC shows them with a Print button).
    glossyWaiting: shopId ? (await listGlossyWaiting(shopId).catch(() => [])).map(j => ({ code: j.code, filename: j.filename, pages: j.pages, copies: j.copies })) : [],
    // Print additions build 2 (PC app 2.4+): orders waiting for bond / Legal / A3 paper (Paper loaded), and
    // back sides waiting for staff to turn the printed fronts (Print back sides).
    ...(shopId ? await waitingLists(shopId) : {}),
    // Printed orders waiting for binding / lamination (PC app 2.3.5+ shows them on Home with Ready).
    toFinish: shopId ? await toFinishList(shopId) : [],
    jobs: jobs.map(j => ({
      code: j.code,
      filename: j.filename,
      // With private storage on, the agent gets a 10-minute signed link to
      // our download route instead of a permanent file address.
      blobUrl: privateEnabled() ? signFileLink(requestOrigin(req), j.code) : j.blob_url,
      copies: j.copies,
      pages: j.pages,
      amount: j.amount,
      colorMode: j.color_mode,
      duplex: j.duplex,
      exactSize: !!j.exact_size,
      // Paper for this order (print additions): 'legal' | 'a3' set the paper size (PC app 2.4+);
      // 'bond' is A4 thick paper the shop has loaded. null = normal A4.
      paper: ['legal', 'a3', 'bond', 'glossy'].includes(j.paper) ? j.paper : null,
      kind: printKind(j),   // 'bw' | 'color' | 'photo': which of the shop's printers it goes to
      attempt: (j.print_attempts || 0) + 1,
    })),
  });
}

export default api({ GET: handler });

async function waitingLists(shopId) {
  try {
    const paper = (await listPaperWaiting(shopId)).filter((j) => j.paper !== 'glossy');
    const turn = await listTurnWaiting(shopId);
    const codes = [...paper.map((j) => j.code), ...turn.map((j) => j.code)];
    const names = codes.length ? Object.fromEntries((await query(`SELECT code, filename, pages FROM jobs WHERE code = ANY($1)`, [codes])).rows.map((r) => [r.code, r])) : {};
    return {
      paperWaiting: paper.map((j) => ({ code: j.code, filename: names[j.code]?.filename || '', pages: names[j.code]?.pages || 0, paper: j.paper })),
      turnWaiting: turn.map((j) => ({ code: j.code, filename: names[j.code]?.filename || '', frontCode: j.hand_of, frontPrinted: !!j.front_printed })),
    };
  } catch { return {}; }
}

async function toFinishList(shopId) {
  try {
    const { rows } = await query(
      `SELECT * FROM jobs WHERE shop_id=$1 AND status='printed' AND finished_at IS NULL
         AND ${NEEDS_FINISH_SQL()}
         AND printed_at > now() - interval '3 days'
       ORDER BY printed_at LIMIT 20`, [shopId]);
    // The PC app shows the file name and spiral / laminate counts. Staple, file cover, hard binding and booklet
    // are added to the file name's text so PC apps already in shops show them without an update.
    return rows.map((j) => {
      const extra = j.finish_extra ? jobFinishWords({ ...j, finish_spiral_books: 0, finish_laminate_sheets: 0 }) : '';
      return { code: j.code, filename: extra ? `${j.filename} · ${extra}` : j.filename, pages: j.pages, copies: j.copies, spiral: j.finish_spiral_books || 0, laminate: j.finish_laminate_sheets || 0 };
    });
  } catch { return []; }
}
