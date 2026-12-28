import { browserPush, jobChannel } from '@/lib/wake';
import { rateLimit, rateLimitBlocked, clientIp } from '@/lib/core/rateLimit';
import { getJob, publicView, getJobStatusExtras, getJobHistory, wakeShopForJob } from '@/lib/orders/jobs';
import { api } from '@/lib/api';

// While a customer watches a paid order that hasn't printed, re-send the shop's "new order"
// ping every ~15s, in case the first one was missed. (Per server instance; harmless if repeated.)
const lastNudge = new Map();
const NUDGE_AFTER_MS = 12 * 1000, NUDGE_EVERY_MS = 15 * 1000;

// Customer-facing status. `stage` is the one word the UI keys off:
//   unpaid | counter (pay at the shop, prints on arrival) | waiting (paid, shop's computer offline) | queued | printed | problem | expired
async function handler(req, res) {
  const code = String(req.query.code || '').trim().toUpperCase();
  // Guessing order codes is limited: only WRONG codes count, so real customers are never affected.
  const guessKey = 'guess:' + clientIp(req);
  if (await rateLimitBlocked(guessKey, 30)) return res.status(429).json({ error: 'Too many wrong codes. Please wait a few minutes.' });
  const job = await getJob(code);
  if (!job) { await rateLimit(guessKey, 30, 600); return res.status(404).json({ error: 'No job found' }); }
  const view = publicView(job);
  let extras = {};
  try { extras = await getJobStatusExtras(job); } catch { /* status still works without the extras */ }

  let stage;
  if (job.status === 'pending_payment') stage = 'unpaid';
  else if (job.status === 'on_hold') stage = 'counter';
  else if (job.status === 'printed') stage = job.collected_at ? 'collected' : (job.finish_spiral_books || job.finish_laminate_sheets) && !job.finished_at ? 'finishing' : 'printed';
  else if (job.status === 'expired') stage = 'expired';
  else if (job.status === 'refunded') stage = 'refunded';
  else if (job.status === 'paid' && job.print_error && (job.print_attempts || 0) >= 3) stage = 'problem';
  else if (job.status === 'paid' && (extras.shopOnline === false || view.holdUntil)) stage = 'waiting';   // PC off, or ordered while the shop was closed (job.holdUntil)
  else stage = 'queued';

  if (stage === 'queued' && !job.print_error) {
    const paidFor = Date.now() - new Date(job.created_at).getTime(), now = Date.now();
    if (paidFor > NUDGE_AFTER_MS && now - (lastNudge.get(code) || 0) > NUDGE_EVERY_MS) {
      lastNudge.set(code, now);
      if (lastNudge.size > 500) lastNudge.delete(lastNudge.keys().next().value);
      await wakeShopForJob(code);
    }
  }

  // Customer-safe history: status + time only (no actor names or notes).
  let history = [];
  try { history = (await getJobHistory(code)).map(h => ({ status: h.status, at: h.created_at })); } catch { /* optional */ }

  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ job: view, stage, history, fileDeleted: !!job.deleted_at, push: browserPush(jobChannel(code)), ...extras });
}

export default api({ GET: handler });
