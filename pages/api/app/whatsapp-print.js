// POST /api/app/whatsapp-print — print orders placed through the DocuFast WhatsApp assistant.
// Only the DocuFast customer app's server may call this (Vercel OIDC, see lib/identity/callerApp.js).
//   { action:'upload', filename }  -> { token, pathname }   one-time permission to put ONE file
//                                      straight into the private file store (max 20 MB, 15 minutes)
//   { action:'create', blobUrl, filename, copies, colorMode, duplex, shopSlug, appRef, paper?, finishing?, payMode?, delivery? }
//   finishing: { spiral?: true, laminate?: true } (spiral binding / lamination, when the shop offers it)
//                                   -> { code, amount, pages, shop, payUrl, deliveryFee, counter?, autoPrint?, counterError? }
//        payMode 'counter': the order waits on hold and is paid at the shop (same rules as the website's
//          "Pay at counter"); if the shop says no (limit, online only) the order stays payable online and
//          counterError says why.
//        delivery { name, phone, address, lat, lng }: doorstep delivery, priced and checked exactly like the website's.
//        files [{ blobUrl, filename, copies?, colorMode?, duplex?, paper? }, …] (2–10) instead of blobUrl/filename: several files sent together on WhatsApp,
//          each file's own settings, when given, win over the order's;
//          one order with one payment (the website's multi-file order); the answer adds codes:[…] and files.
//   { action:'list', refs:[...] }  -> { orders: [...] }   for the DocuFast admin's "WhatsApp prints" page
//   { action:'scan', shopSlug, appRef } -> { code, price, shop, watchUrl }   "Scan at the shop" from the chat: the
//          customer agreed to the privacy note in the chat; watchUrl opens the live scan page (their reference in the #hash).
//          list also answers scans:[…] (the chat customer's scans, same shape as the app's).
//   { action:'rate', code, appRef, rating } -> { ok } | 400 { error }   the customer's 1-5 star rating of a delivered/printed
//          order, from WhatsApp (same private order rating as the app's); only for an order placed with that appRef
//   create (one file) also takes pageRange ('2-5', '1, 3, 7'): only those pages of a PDF are printed and billed.
//          A page the file doesn't have -> 400 { error, code:'bad_pages', total }. The answer adds selected:'2-5', ofPages.
//   create also takes tool ('passport'|'collage'|'idcard'|'ppcopy') and exactSize for sheets the bot made itself.
//   create (one PDF) also takes layout { nup, range, fit, booklet } (print additions, WhatsApp form v4) in place of
//          pageRange, and colorMode 'mixed' + colorPages ('1, 5'): colour on those pages, the rest B&W (two jobs,
//          one payment; the answer then has codes like a several-file order). finishing may also have
//          staple / cover / hard (+ hardColour, hardWords). The answer adds layoutWords ('4 pages on one side · pages 2-5').
// Pages, price and payment are worked out exactly like a website order (createJobAndRespond):
// the bot only names the choices, it never sets any money.
import crypto from 'crypto';
import { generateClientTokenFromReadWriteToken } from 'blob2/client';
import { api, fail } from '@/lib/api';
import { requireCustomerApp } from '@/lib/identity/callerApp';
import { privateEnabled, privateToken, readBytes, isStoredUrl, storedPath, putPrivate } from '@/lib/privateBlob';
import { r2Enabled, presignPut } from '@/lib/r2';
import { parsePageRange, pagesLabel, pickPdfPages } from '@/lib/pageRange';
import { prepareOrderPdf } from '@/lib/pdfUnlock';
import { countPdfPages } from '@/lib/pagecount';
import { createJobAndRespond } from '@/pages/api/jobs/index';
import { payPath } from '@/lib/whatsapp/payLink';
import { getBaseUrl } from '@/lib/baseUrl';
import { maskAadhaar } from '@/lib/mask';
import { getJob } from '@/lib/orders/jobs';
import { query } from '@/lib/core/db';
import { holdForCounter } from '@/lib/orders/counter';
import { createBatchAndRespond } from '@/pages/api/jobs/batch';
import { getActiveService } from '@/lib/catalog/services';
import { addOrderRating } from '@/lib/reviews/reviews';
import { startScan, scansForRef } from '@/lib/scans/scans';
import { getShopBySlug } from '@/lib/shops/shops';
import { cleanFinishing, cleanPaper } from '@/lib/pricing';
import { resolveShop } from '@/lib/shops/shops';
import { shopAbilities } from '@/lib/shops/abilities';
import { jobLayoutWords } from '@/lib/orders/jobs';

// Sheets the bot makes itself (passport photos, collage, ID card / passport copy): the same tool fee as the
// website's tools when the owner has switched that fee on, and "print at true size" for the sized sheets.
const TOOL_FEES = { passport: 'tool-passport-photo', collage: 'tool-photo-collage', idcard: 'tool-idcard', ppcopy: 'tool-passport-copy' };
async function toolService(tool) {
  const id = TOOL_FEES[tool];
  if (!id) return null;
  return (await getActiveService(id).catch(() => null)) ? id : null;
}

export const MAX_WA_BYTES = 20 * 1024 * 1024;
const TYPES = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/jpeg', 'image/png', 'image/webp'];
const cleanName = (s) => String(s || 'document.pdf').replace(/[\u0000-\u001f/\\]/g, ' ').trim().slice(-80) || 'document.pdf';

// Several files sent together on WhatsApp: one order, one payment (each file still prints and tracks on its own).
async function createMany(req, b) {
  const appRef = String(b.appRef || '');
  if (!/^[a-f0-9]{48}$/.test(appRef)) throw fail(400, 'Invalid reference');
  const files = b.files.slice(0, 11);
  if (files.length < 1 || files.length > 10) throw fail(400, 'Send 1 to 10 files in one order.');
  for (const f of files) {
    if (!f || !isStoredUrl(f.blobUrl) || !storedPath(f.blobUrl).startsWith('wa/')) throw fail(400, 'Invalid file');
  }
  const dl = b.delivery && typeof b.delivery === 'object' && b.payMode !== 'counter'
    ? { name: String(b.delivery.name || ''), phone: String(b.delivery.phone || ''), address: String(b.delivery.address || ''), lat: Number(b.delivery.lat), lng: Number(b.delivery.lng) }
    : null;
  let status = 200, out = null;
  const cap = { status(c) { status = c; return cap; }, json(o) { out = o; return cap; } };
  await createBatchAndRespond({
    res: cap, appRef, delivery: dl, testMode: false, consent: true, couponCode: null, accountCode: null, shopSlug: String(b.shopSlug || ''),
    // Each file may carry its own settings (the WhatsApp form sets documents and photos apart); otherwise the order's.
    items: files.map((f) => ({
      blobUrl: f.blobUrl, filename: maskAadhaar(cleanName(f.filename)),
      copies: f.copies != null ? f.copies : b.copies,
      colorMode: f.colorMode === 'color' || f.colorMode === 'bw' ? f.colorMode : b.colorMode,
      duplex: typeof f.duplex === 'boolean' ? f.duplex : !!b.duplex,
      paper: cleanPaper(f.paper !== undefined ? f.paper : b.paper),
      finishing: finishingOf(f.finishing !== undefined ? f.finishing : b.finishing),
      ...(f.colorMode === 'mixed' ? { colorMode: 'mixed', colorPages: f.colorPages } : {}),
      ...(f.layout && typeof f.layout === 'object' ? { layout: f.layout } : {}),
    })),
  });
  if (status >= 400 || !out) throw fail(status >= 400 ? status : 502, out?.error || 'Could not place the order', out?.code ? { code: out.code, total: out.total } : undefined);
  if (!out.razorpayEnabled) throw fail(503, 'Online payment is not available right now.');
  const codes = out.jobs.map((j) => j.code);
  await query(`UPDATE jobs SET source='whatsapp' WHERE code = ANY($1)`, [codes]);
  const base = {
    code: codes[0], codes, amount: out.amount, deliveryFee: out.deliveryFee || 0, payUrl: getBaseUrl(req) + payPath(codes[0]),
    pages: out.jobs.reduce((t, j) => t + (j.pages || 0), 0), copies: b.copies, files: out.jobs.length,
    readyNote: out.readyNote || undefined,   // ordered while the shop is closed or busy: when it prints
  };
  if (b.payMode === 'counter') {
    const held = await holdForCounter(codes, out.tokens).catch((e) => ({ ok: false, error: e?.message }));
    if (held.ok) base.counter = true, base.autoPrint = !!held.autoPrint;
    else base.counterError = held.error || 'This shop takes online payment only.';
  }
  return base;
}

async function handler(req, res) {
  await requireCustomerApp(req);
  const b = req.body || {};

  if (b.action === 'upload') {
    if (!privateEnabled()) throw fail(503, 'Secure storage is not configured');
    const name = cleanName(b.filename).replace(/[^\w.\-]+/g, '_');
    const pathname = `wa/${crypto.randomUUID()}-${name}`;
    // R2: a signed upload link (the customer app PUTs the file there). Vercel Blob: a client token.
    if (r2Enabled()) return { pathname, ...(await presignPut(pathname, {})) };
    const token = await generateClientTokenFromReadWriteToken({
      token: privateToken(), pathname, maximumSizeInBytes: MAX_WA_BYTES, allowedContentTypes: TYPES,
      validUntil: Date.now() + 15 * 60_000, addRandomSuffix: false, allowOverwrite: false,
    });
    return { token, pathname };
  }

  if (b.action === 'create' && Array.isArray(b.files)) return createMany(req, b);
  // Colour on chosen pages: one file becomes a B&W part and a colour part, placed like a several-file order.
  if (b.action === 'create' && b.colorMode === 'mixed' && !b.tool) {
    const r = await createMany(req, { ...b, files: [{ blobUrl: b.blobUrl, filename: b.filename, colorMode: 'mixed', colorPages: String(b.colorPages || '').slice(0, 100), layout: b.layout, duplex: false }] });
    const lw = (await Promise.all(r.codes.map((c) => getJob(c)))).map((j) => j && jobLayoutWords(j)).find((w) => /colour pages/.test(w || '')) || '';
    return { ...r, files: 1, mixed: true, layoutWords: lw.replace(/^.*?(colour pages [^·]+).*$/, '$1').trim() || undefined };
  }
  if (b.action === 'create') {
    const appRef = String(b.appRef || '');
    if (!/^[a-f0-9]{48}$/.test(appRef)) throw fail(400, 'Invalid reference');
    if (!isStoredUrl(b.blobUrl) || !storedPath(b.blobUrl).startsWith('wa/')) throw fail(400, 'Invalid file');
    let buffer;
    try { buffer = await readBytes(b.blobUrl); } catch { throw fail(400, 'Uploaded file could not be verified'); }
    if (!buffer || buffer.length > MAX_WA_BYTES) throw fail(400, 'File too large');

    // Only some pages of a PDF: a new private file with just those pages is printed and billed.
    let blobUrl = b.blobUrl, picked = null;
    const rangeText = typeof b.pageRange === 'string' ? b.pageRange.slice(0, 200) : '';
    const layout = b.layout && typeof b.layout === 'object' && !b.tool ? b.layout : null;   // form v4: the print site does the pages
    if (!layout && rangeText.trim() && /\.pdf$/i.test(String(b.filename || '')) && !b.tool) {
      const prep = await prepareOrderPdf(buffer);
      if (prep.error) throw fail(400, prep.error, { code: 'pdf_password' });
      const total = await countPdfPages(prep.buffer);
      if (!total) throw fail(400, 'We could not read the page count of this PDF. Please save it again as a normal PDF and send it.');
      const r = parsePageRange(rangeText, total);
      if (r.error) throw fail(400, r.error, { code: 'bad_pages', total });
      if (r.pages) {
        let part;
        try { part = await pickPdfPages(prep.buffer, r.pages); } catch { throw fail(400, 'We could not take those pages out of this PDF. Please send it again, or print all pages.', { code: 'bad_pages', total }); }
        const name = cleanName(b.filename).replace(/[^\w.\-]+/g, '_');
        const url = await putPrivate(`wa/${crypto.randomUUID()}-p-${name}`, part, 'application/pdf');
        if (!url) throw fail(503, 'Secure storage is not configured');
        blobUrl = url; buffer = part; picked = { selected: pagesLabel(r.pages), ofPages: total };
      }
    }

    // Both sides at a shop that turns the sheets by hand: the fronts and the backs are two print jobs,
    // placed like a several-file order (the bot doesn't need to know how the shop prints both sides).
    if (b.duplex && /\.pdf$/i.test(String(b.filename || '')) && !b.tool) {
      const shop = await resolveShop(String(b.shopSlug || '')).catch(() => null);
      if (shop && (await shopAbilities(shop.id).catch(() => ({}))).hand) {
        const r = await createMany(req, { ...b, files: [{ blobUrl, filename: b.filename, colorMode: b.colorMode === 'color' ? 'color' : 'bw', duplex: true, layout: layout || undefined, paper: b.paper }] });
        const jobs = (await Promise.all(r.codes.map((c) => getJob(c)))).filter(Boolean);
        return { ...r, files: 1, hand: true, pages: jobs.reduce((t, j) => t + (j.layout?.handPart === 'front' ? (j.layout.handSides || 0) : 0), 0) || null, ...(picked || {}),
          layoutWords: [jobs[0]?.layout?.nup > 1 ? `${jobs[0].layout.nup} pages on one side` : '', 'both sides, the shop turns the sheets'].filter(Boolean).join(' · ') };
      }
    }
    // Answer through a stand-in "res" so the website's own order code runs unchanged.
    let status = 200, out = null;
    const cap = { status(c) { status = c; return cap; }, json(o) { out = o; return cap; } };
    const dl = b.delivery && typeof b.delivery === 'object' && b.payMode !== 'counter'
      ? { name: String(b.delivery.name || ''), phone: String(b.delivery.phone || ''), address: String(b.delivery.address || ''), lat: Number(b.delivery.lat), lng: Number(b.delivery.lng) }
      : null;
    await createJobAndRespond({
      res: cap, testMode: false, appRef, delivery: dl, signature: null,
      filename: maskAadhaar(cleanName(b.filename)), blobUrl, buffer, pages: 1,
      copies: b.copies, colorMode: b.colorMode, duplex: !!b.duplex, shopSlug: String(b.shopSlug || ''),
      serviceId: await toolService(b.tool), couponCode: null, accountCode: null, exactSize: b.exactSize === true, consent: true,
      paper: cleanPaper(b.paper),
      finishing: finishingOf(b.finishing), layout,
    });
    if (status >= 400 || !out) throw fail(status >= 400 ? status : 502, out?.error || 'Could not place the order', out?.code ? { code: out.code, total: out.total } : undefined);
    await query(`UPDATE jobs SET source='whatsapp' WHERE code=$1`, [out.code]);   // shown to the shop as a WhatsApp order
    if (!out.razorpayEnabled) throw fail(503, 'Online payment is not available right now.');
    const base = { code: out.code, amount: out.amount, deliveryFee: out.deliveryFee || 0, payUrl: getBaseUrl(req) + payPath(out.code), readyNote: out.readyNote || undefined };
    if (b.payMode === 'counter') {
      // Same as the website's "Pay at counter" button: proof of ownership is the order's own secret token.
      const held = await holdForCounter([out.code], { [out.code]: out.deleteToken }).catch((e) => ({ ok: false, error: e?.message }));
      if (held.ok) base.counter = true, base.autoPrint = !!held.autoPrint;
      else base.counterError = held.error || 'This shop takes online payment only.';
    }
    const job = await getJob(out.code);
    const lay = job?.layout || null;
    if (lay?.selected && !picked) picked = { selected: lay.selected, ofPages: lay.ofPages };
    return { ...base, pages: job?.pages || null, copies: job?.copies || null, ...(picked || {}), ...(lay ? { layoutWords: jobLayoutWords(job) } : {}) };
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
      // Unpaid: the signed pay link again, so the bot's "My orders" can offer a Pay button.
      ...(r.status === 'pending_payment' && r.payment_provider !== 'test' ? { payUrl: getBaseUrl(req) + payPath(r.code) } : {}),
    })), scans: (await Promise.all(refs.slice(0, 20).map((ref) => scansForRef(ref).then((xs) => xs.map((x) => ({ ...x, ref }))).catch(() => [])))).flat() };
  }

  if (b.action === 'scan') {
    const appRef = String(b.appRef || '');
    if (!/^[a-f0-9]{48}$/.test(appRef)) throw fail(400, 'Invalid reference');
    const shop = await getShopBySlug(String(b.shopSlug || '').slice(0, 80));
    if (!shop) throw fail(404, 'Shop not found.');
    const open = await query(`SELECT count(*)::int AS n FROM scans WHERE app_ref=$1 AND status IN ('waiting','scanning') AND created_at > now() - interval '2 hours'`, [appRef]);
    if (open.rows[0].n >= 3) throw fail(429, 'You already have scans waiting. Finish or cancel one first.');
    const r = await startScan(shop, { consent: true, appRef });
    return { code: r.code, price: r.price, shop: shop.name, watchUrl: `${getBaseUrl(req)}/?shop=${encodeURIComponent(shop.slug)}&scan=${r.code}#ref=${appRef}` };
  }

  if (b.action === 'rate') {
    const appRef = String(b.appRef || '');
    if (!/^[a-f0-9]{48}$/.test(appRef)) throw fail(400, 'Invalid reference');
    const job = await getJob(String(b.code || '').trim().toUpperCase());
    // Same answer for "no such order" and "not yours", so a code can't be probed.
    if (!job || !job.app_ref || job.app_ref.length !== appRef.length
      || !crypto.timingSafeEqual(Buffer.from(job.app_ref), Buffer.from(appRef))) throw fail(404, 'No order found');
    const r = await addOrderRating(job, { rating: b.rating, body: null });
    if (r.error) throw fail(400, r.error);
    return { ok: true };
  }

  throw fail(400, 'Unknown action');
}

export default api({ POST: handler });

function finishingOf(f) {
  return cleanFinishing(f);   // spiral, laminate, staple, cover, hard (+ cover colour and words); null when none
}
