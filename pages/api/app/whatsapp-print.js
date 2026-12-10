// POST /api/app/whatsapp-print — print orders placed through the DocuFast WhatsApp assistant.
// Only the DocuFast customer app's server may call this (Vercel OIDC, see lib/identity/callerApp.js).
//   { action:'upload', filename }  -> { token, pathname }   one-time permission to put ONE file
//                                      straight into the private file store (max 20 MB, 15 minutes)
//   { action:'create', blobUrl, filename, copies, colorMode, duplex, shopSlug, appRef }
//                                   -> { code, amount, pages, shop, payUrl }
//   { action:'list', refs:[...] }  -> { orders: [...] }   for the DocuFast admin's "WhatsApp prints" page
// Pages, price and payment are worked out exactly like a website order (createJobAndRespond):
// the bot only names the choices, it never sets any money.
import crypto from 'crypto';
import { generateClientTokenFromReadWriteToken } from 'blob2/client';
import { api, fail } from '@/lib/api';
import { requireCustomerApp } from '@/lib/identity/callerApp';
import { privateEnabled, privateToken, readBytes, isBlobUrl } from '@/lib/privateBlob';
import { createJobAndRespond } from '@/pages/api/jobs/index';
import { payPath } from '@/lib/whatsapp/payLink';
import { getBaseUrl } from '@/lib/baseUrl';
import { maskAadhaar } from '@/lib/mask';
import { getJob } from '@/lib/orders/jobs';
import { query } from '@/lib/core/db';

export const MAX_WA_BYTES = 20 * 1024 * 1024;
const TYPES = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/jpeg', 'image/png', 'image/webp'];
const cleanName = (s) => String(s || 'document.pdf').replace(/[\u0000-\u001f/\\]/g, ' ').trim().slice(-80) || 'document.pdf';

async function handler(req, res) {
  await requireCustomerApp(req);
  const b = req.body || {};

  if (b.action === 'upload') {
    if (!privateEnabled()) throw fail(503, 'Secure storage is not configured');
    const name = cleanName(b.filename).replace(/[^\w.\-]+/g, '_');
    const pathname = `wa/${crypto.randomUUID()}-${name}`;
    const token = await generateClientTokenFromReadWriteToken({
      token: privateToken(), pathname, maximumSizeInBytes: MAX_WA_BYTES, allowedContentTypes: TYPES,
      validUntil: Date.now() + 15 * 60_000, addRandomSuffix: false, allowOverwrite: false,
    });
    return { token, pathname };
  }

  if (b.action === 'create') {
    const appRef = String(b.appRef || '');
    if (!/^[a-f0-9]{48}$/.test(appRef)) throw fail(400, 'Invalid reference');
    if (!isBlobUrl(b.blobUrl) || !new URL(b.blobUrl).pathname.startsWith('/wa/')) throw fail(400, 'Invalid file');
    let buffer;
    try { buffer = await readBytes(b.blobUrl); } catch { throw fail(400, 'Uploaded file could not be verified'); }
    if (!buffer || buffer.length > MAX_WA_BYTES) throw fail(400, 'File too large');

    // Answer through a stand-in "res" so the website's own order code runs unchanged.
    let status = 200, out = null;
    const cap = { status(c) { status = c; return cap; }, json(o) { out = o; return cap; } };
    await createJobAndRespond({
      res: cap, testMode: false, appRef, delivery: null, signature: null,
      filename: maskAadhaar(cleanName(b.filename)), blobUrl: b.blobUrl, buffer, pages: 1,
      copies: b.copies, colorMode: b.colorMode, duplex: !!b.duplex, shopSlug: String(b.shopSlug || ''),
      serviceId: null, couponCode: null, accountCode: null, exactSize: false, consent: true,
      paper: b.paper === 'glossy' ? 'glossy' : null,
    });
    if (status >= 400 || !out) throw fail(status >= 400 ? status : 502, out?.error || 'Could not place the order');
    await query(`UPDATE jobs SET source='whatsapp' WHERE code=$1`, [out.code]);   // shown to the shop as a WhatsApp order
    if (!out.razorpayEnabled) throw fail(503, 'Online payment is not available right now.');
    const job = await getJob(out.code);
    return { code: out.code, amount: out.amount, pages: job?.pages || null, copies: job?.copies || null, payUrl: getBaseUrl(req) + payPath(out.code) };
  }

  if (b.action === 'list') {
    const refs = (Array.isArray(b.refs) ? b.refs : []).map(String).filter((r) => /^[a-f0-9]{48}$/.test(r)).slice(0, 2000);
    if (!refs.length) return { orders: [] };
    const { rows } = await query(
      `SELECT j.code, j.app_ref, j.status, j.filename, j.pages, j.copies, j.color_mode, j.duplex, j.amount,
              j.payment_provider, j.created_at, j.printed_at, j.collected_at, j.paper, s.name AS shop
       FROM jobs j LEFT JOIN shops s ON s.id = j.shop_id
       WHERE j.app_ref = ANY($1) ORDER BY j.created_at DESC LIMIT 300`, [refs]);
    return { orders: rows.map((r) => ({
      code: r.code, ref: r.app_ref, status: r.status, filename: r.filename, pages: r.pages, copies: r.copies,
      colorMode: r.color_mode, duplex: r.duplex, amount: r.amount, isTest: r.payment_provider === 'test',
      createdAt: r.created_at, printedAt: r.printed_at, collectedAt: r.collected_at, shop: r.shop, paper: r.paper === 'glossy' ? 'glossy' : 'plain',
    })) };
  }

  throw fail(400, 'Unknown action');
}

export default api({ POST: handler });
