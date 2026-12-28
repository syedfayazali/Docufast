// Scheduled cleanup — deletes uploaded documents that are just sitting in
// Blob storage for no good reason, which is both a privacy problem
// (customer documents can be ID proofs, certificates, etc.) and a storage
// cost that grows forever unless something deletes them.
//
// Two cases handled:
//   1. Uploaded but checkout was abandoned (never paid) — safe to delete
//      quickly, nothing was promised to anyone.
//   2. Paid, but printing permanently failed and was never retried
//      successfully — given a generous grace window for the shop to
//      retry or the customer to follow up, then cleaned up. The job
//      record itself is kept (for the shop's history/accounting), only
//      the underlying file is removed.
//
// Runs on Vercel Cron (see vercel.json) — set CRON_SECRET in your env vars
// and Vercel automatically sends it as a Bearer token on every cron
// invocation, which is what the check below verifies.
import { findAbandonedJobs, markJobExpired, clearJobBlob, findExpiredPrintedBlobs, listUnpaidRazorpayJobsAll, markPaid, referencedBlobUrls } from '@/lib/orders/jobs';
import { findStaleFailedJobs } from '@/lib/printing/queue';
import { listOldPrivateBlobs, deletePrivate } from '@/lib/privateBlob';
import { deleteFile } from '@/lib/blob';
import { findCapturedPayment, isConfigured } from '@/lib/razorpay';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';
import { processReferralRewards } from '@/lib/referrals';
import { scanBlobUrls, purgeOld as purgeOldScans } from '@/lib/scans/scans';

async function handler(req, res) {
  // Fail closed: without CRON_SECRET nobody can trigger a cleanup run.
  const auth = req.headers['authorization'];
  if (!settings.cronSecret() || auth !== `Bearer ${settings.cronSecret()}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const results = { reconciled: 0, abandoned: 0, staleFailed: 0, printedPurged: 0, orphans: 0, errors: [] };

  try {
    // 0. Payment reconcile (moved here from the agent poll): rescue orders
    // Razorpay captured but we never heard about. Runs BEFORE the abandoned
    // sweep so a paid-but-unconfirmed job is marked paid, not expired.
    if (isConfigured()) {
      for (const j of await listUnpaidRazorpayJobsAll(24)) {
        try {
          const paymentId = await findCapturedPayment(j.razorpay_order_id).catch(() => null);
          if (paymentId) { await markPaid(j.code, paymentId); results.reconciled++; }
        } catch (err) {
          results.errors.push(`reconcile ${j.code}: ${err.message}`);
        }
      }
    }

    const abandoned = await findAbandonedJobs(2); // 2 hours
    for (const job of abandoned) {
      try {
        await deleteFile(job.blob_url);
        await markJobExpired(job.code);
        results.abandoned++;
      } catch (err) {
        results.errors.push(`${job.code}: ${err.message}`);
      }
    }

    const staleFailed = await findStaleFailedJobs(48); // 48 hours
    for (const job of staleFailed) {
      try {
        await deleteFile(job.blob_url);
        await clearJobBlob(job.code);
        results.staleFailed++;
      } catch (err) {
        results.errors.push(`${job.code}: ${err.message}`);
      }
    }
    for (const job of await findExpiredPrintedBlobs()) {
      try {
        await deleteFile(job.blob_url);
        await clearJobBlob(job.code);
        results.printedPurged++;
      } catch (err) {
        results.errors.push(`${job.code}: ${err.message}`);
      }
    }
    // Scans older than a day: pages and PDF deleted.
    try { results.scansPurged = await purgeOldScans(500); } catch (err) { results.errors.push(`scans: ${err.message}`); }
    // Files uploaded but never attached to any order (closed tab, abuse): older than 3 hours, safe to remove.
    try {
      const old = await listOldPrivateBlobs(3, 1000);
      const used = await referencedBlobUrls(old);
      for (const u of await scanBlobUrls(old)) used.add(u);   // pages of a scan still in progress
      for (const url of old) {
        if (used.has(url)) continue;
        if (await deletePrivate(url)) results.orphans++;
      }
    } catch (err) {
      results.errors.push(`orphans: ${err.message}`);
    }
  } catch (err) {
    console.error('Cleanup cron error:', err.message);
    return res.status(500).json({ error: err.message, ...results });
  }

  console.log('Cleanup cron ran:', results);
  results.referralRewards = await processReferralRewards().catch(e => { console.error('referral rewards:', e.message); return 0; });
  return res.status(200).json({ ok: true, ...results });
}

export default api({ ANY: handler });
