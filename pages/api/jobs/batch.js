// Several files, one payment. Each file still becomes its own print job with its own code (so it
// prints, tracks and refunds on its own), but they share one Razorpay order and one total.
import { passOk } from '@/lib/core/human';
import { DEMO_ORDER_ERROR } from '@/lib/demo';
import { lookupAccount } from '@/lib/accounts/accounts';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { createJob, createAccountJob, newDeleteToken, getJob, publicView, markPaid } from '@/lib/orders/jobs';
import { markPrinted } from '@/lib/printing/queue';
import { isOwner } from '@/lib/auth';
import { generateCode } from '@/lib/pricing';
import { quoteBatch, MAX_BATCH_FILES } from '@/lib/quote';
import { createOrder, isConfigured } from '@/lib/razorpay';
import { checkCheckoutDelivery, insertCheckoutDelivery, markDeliveryPaidForJob } from '@/lib/delivery/deliveries';
import { readBytes } from '@/lib/privateBlob';
import { getPlan } from '@/lib/plans';
import { countPdfPages, countDocxPages, fileProblem } from '@/lib/pagecount';
import { prepareOrderPdf } from '@/lib/pdfUnlock';
import { prepareFile } from '@/lib/orders/printPrep';
import { cleanFinishing, cleanPaper, normalizePrices } from '@/lib/pricing';
import { resolveShop } from '@/lib/shops/shops';
import { shopAbilities } from '@/lib/shops/abilities';
import { finishExtraOf } from '@/pages/api/jobs/index';
import { maskAadhaar } from '@/lib/mask';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';
export const config = { api: { bodyParser: { sizeLimit: '1mb' } } };

const IMAGES = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'tif'];
// Authoritative page count from the file itself; the browser's number is never billed.
async function pagesOf(name, buffer) {
  const ext = name.toLowerCase().split('.').pop();
  const problem = fileProblem(ext, buffer);
  if (problem) return { error: problem };
  if (ext === 'pdf') { const prep = await prepareOrderPdf(buffer); if (prep.error) return { error: prep.error, code: 'pdf_password' }; buffer = prep.buffer; }
  if (ext === 'pdf') { const n = await countPdfPages(buffer); return n ? { pages: n, buffer } : { error: 'We could not read the page count of this PDF. Please save it again as a normal PDF.' }; }
  if (IMAGES.includes(ext)) return { pages: 1 };
  if (ext === 'docx') { const n = countDocxPages(buffer); return n ? { pages: n } : { error: 'We could not read the page count of this Word file. Please save it as a PDF instead.' }; }
  return { error: 'This file type is not supported. Please upload a PDF, a Word (.docx) file or a photo.' };
}

async function handler(req, res) {
  if (!passOk(req.headers['x-human'])) return res.status(403).json({ error: 'Please complete the quick security check and try again.', botCheck: true });
  if (!(await rateLimit('jobs:' + clientIp(req), 20, 600))) return res.status(429).json({ error: 'Too many orders from this connection. Please wait a few minutes.' });
  const b = req.body || {};
  return createBatchAndRespond({
    res, items: b.items, shopSlug: b.shopSlug, couponCode: b.couponCode, consent: b.consent, accountCode: b.accountCode,
    appRef: b.appRef, delivery: b.delivery || null, testMode: b.testMode === true && isOwner(req),
  });
}

// The order itself. Also used by the WhatsApp bot's multi-file print orders (pages/api/app/whatsapp-print.js),
// which answers through a stand-in "res", so both make orders exactly the same way.
export async function createBatchAndRespond({ res, items, shopSlug, couponCode, consent, accountCode, appRef: rawRef, delivery, testMode }) {
  try {
    const appRef = /^[A-Za-z0-9_-]{24,80}$/.test(String(rawRef || '')) ? String(rawRef) : null;
    if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Add at least one file.' });
    if (items.length > MAX_BATCH_FILES) return res.status(400).json({ error: `You can send up to ${MAX_BATCH_FILES} files in one order.` });

    // Both sides by hand: a shop whose printer prints one side, where staff turn the sheets for the backs.
    const shop0 = await resolveShop(shopSlug).catch(() => null);
    const ab0 = shop0 ? await shopAbilities(shop0.id).catch(() => null) : null;
    const handShop = !!ab0?.hand;
    const pr0 = normalizePrices(shop0?.prices);
    // Verify every file and read its real page count before any money is asked for.
    const prepared = [];
    for (const it of items) {
      const filename = maskAadhaar(it && it.filename);
      if (!filename || !it.blobUrl) return res.status(400).json({ error: 'A file is missing its name or upload.' });
      let buffer;
      try { buffer = await readBytes(it.blobUrl); } catch { return res.status(400).json({ error: `${filename} could not be verified. Please upload it again.` }); }
      const p = await pagesOf(filename, buffer);
      if (p.error) return res.status(400).json({ error: `${filename}: ${p.error}` });
      const fins = cleanFinishing(it.finishing);
      const paper = cleanPaper(it.paper);
      const base = { filename, copies: it.copies, paper };
      const hand = handShop && !!it.duplex && paper !== 'glossy' ? { order: pr0.handOrder, turn: pr0.handTurn, copies: it.copies } : null;
      // Print additions (layout, colour on chosen pages, Legal/A3 paper, both sides by hand): may turn one
      // file into a B&W part and a colour part, or a front-sides part and a back-sides part.
      if ((it.layout && typeof it.layout === 'object') || it.colorMode === 'mixed' || hand || paper === 'legal' || paper === 'a3') {
        const prep = await prepareFile({ filename, blobUrl: it.blobUrl, buffer: p.buffer || buffer, pages: p.pages, colorMode: it.colorMode, duplex: !!it.duplex, layout: it.layout || {}, colorPages: it.colorPages, paper, hand });
        if (prep.error) return res.status(400).json({ error: `${filename}: ${prep.error}`, code: prep.code, total: prep.total });
        // Finishing (staple, binding, cover) goes on the last part, so the shop finishes the order once it is all printed.
        const first = prepared.length;
        prep.parts.forEach((pt, k) => prepared.push({ ...base, blobUrl: pt.blobUrl, pages: pt.pages, colorMode: pt.colorMode, duplex: pt.duplex, exactSize: pt.exactSize, layout: pt.layout, booklet: !!pt.layout?.booklet, finishing: k === prep.parts.length - 1 ? fins : null, fins: k === prep.parts.length - 1 ? fins : null,
          ...(pt.handRole ? { copies: 1, billPages: pt.billPages, billDuplex: true, finPages: pt.finPages, finCopies: pt.finCopies, handRole: pt.handRole, handFront: pt.handRole === 'back' ? first : undefined } : {}) }));
        if (prepared.length > MAX_BATCH_FILES * 2) return res.status(400).json({ error: 'Too many files in one order.' });
        continue;
      }
      prepared.push({ ...base, blobUrl: it.blobUrl, pages: p.pages, colorMode: it.colorMode, duplex: !!it.duplex, finishing: fins, fins });
    }
    if (prepared.length > MAX_BATCH_FILES * 2) return res.status(400).json({ error: 'Too many files in one order.' });

    const q = await quoteBatch({ shopSlug, items: prepared, couponCode });
    if (q.error) return res.status(400).json({ error: q.error });
    if (q.shop?.demo) return res.status(403).json({ error: DEMO_ORDER_ERROR });
    const shopId = q.shop ? q.shop.id : null;
    const dl = checkCheckoutDelivery(q.shop, delivery || null);
    if (!dl.ok) return res.status(400).json({ error: dl.error });
    if (dl.quote && accountCode) return res.status(400).json({ error: 'Home delivery needs online payment. Remove the business account code or choose shop pickup.' });
    const deliveryFee = dl.quote ? dl.quote.feePaise : 0;
    const tokens = {};
    const jobs = prepared.map((p, i) => {
      const l = q.lines[i];
      const dt = newDeleteToken();
      const code = generateCode();
      tokens[code] = dt.token;
      return {
        code, shopId, holdUntil: q.holdUntil, filename: p.filename, blobUrl: p.blobUrl, pages: l.pages, copies: l.copies,
        colorMode: l.mode, duplex: l.duplex, paper: l.paper, amount: l.total, status: 'pending_payment',
        // The coupon is recorded once, on the first file, so it is counted as used once.
        couponCode: i === 0 && q.coupon ? q.coupon.code : null, discount: l.discount || null,
        consent: consent === true, deleteTokenHash: dt.hash, appRef,
        finishBooks: l.fin.books, finishSheets: l.fin.sheets, finishAmount: l.fin.amount,
        exactSize: !!p.exactSize, layout: p.layout || null, finishExtra: finishExtraOf(l.fin, p.fins),
        handFront: p.handFront,
      };
    });
    // Both sides by hand: the back-sides job knows its front-sides job, and waits for it.
    for (const j of jobs) { if (j.handFront !== undefined) j.handOf = jobs[j.handFront].code; delete j.handFront; }
    const summary = () => jobs.map(j => ({ code: j.code, filename: j.filename, pages: j.pages, copies: j.copies, colorMode: j.colorMode, duplex: j.duplex, amount: j.amount, spiralBooks: j.finishBooks || 0, laminateSheets: j.finishSheets || 0, layout: j.layout || undefined }));

    if (accountCode) {
      const pl = getPlan(q.shop?.plan);
      if (pl && !pl.accounts) return res.status(400).json({ error: 'Business accounts are not available at this shop.' });
      const acc = await lookupAccount(accountCode);
      if (!acc) return res.status(400).json({ error: 'That business account code is not valid.' });
      if (q.total > acc.available) return res.status(402).json({ error: 'This order is over the account credit limit. Please pay online or contact the shop.' });
      for (const j of jobs) {
        const made = await createAccountJob(j, acc.id);
        if (made.over) return res.status(402).json({ error: 'This order is over the account credit limit. Please pay online or contact the shop.' });
      }
      return res.status(201).json({ readyNote: q.readyNote || undefined, holdUntil: q.holdUntil || undefined, batch: true, accountBilled: true, accountName: acc.name, amount: q.total, tokens, jobs: summary() });
    }

    // Owner's test orders: paid at no cost, then the real flow (shop PC, rider, tracking).
    if (testMode === true) {
      for (const j of jobs) { await createJob({ ...j, paymentProvider: 'test' }); }
      if (dl.quote) await insertCheckoutDelivery({ orderRef: jobs[0].code, jobCode: jobs[0].code, shopId, d: dl.d, quote: dl.quote, razorpayOrderId: null });
      for (const j of jobs) { await markPaid(j.code, 'test_free'); await markPrinted(j.code); }   // never sent to the shop PC
      await markDeliveryPaidForJob(await getJob(jobs[0].code), 'test_free');
      return res.status(201).json({ readyNote: q.readyNote || undefined, holdUntil: q.holdUntil || undefined, batch: true, testPaid: true, amount: q.total + deliveryFee, tokens, jobs: summary().map(x => ({ ...x, status: 'printed' })) });
    }

    if (isConfigured()) {
      try {
        if (q.total < 100) return res.status(400).json({ error: 'The minimum order is ₹1.' });
        const { orderId } = await createOrder({ amountPaise: q.total + deliveryFee, receipt: jobs[0].code });
        for (const j of jobs) await createJob({ ...j, paymentProvider: 'razorpay', razorpayOrderId: orderId });
        if (dl.quote) await insertCheckoutDelivery({ orderRef: orderId, jobCode: jobs[0].code, shopId, d: dl.d, quote: dl.quote, razorpayOrderId: orderId });
        return res.status(201).json({ readyNote: q.readyNote || undefined, holdUntil: q.holdUntil || undefined, batch: true, amount: q.total + deliveryFee, printAmount: q.total, deliveryFee, tokens, jobs: summary(), razorpayEnabled: true, razorpayOrderId: orderId, razorpayKeyId: settings.razorpayKeyId() });
      } catch (err) {
        console.error('Razorpay/DB error (batch):', err.message);
        return res.status(502).json({ error: 'Payment setup failed. Please try again.' });
      }
    }
    if (!settings.mockPaymentsAllowed()) {
      return res.status(503).json({ error: 'Online payment is not available right now. Please ask the shop.' });
    }
    for (const j of jobs) await createJob({ ...j, paymentProvider: 'mock' });
    if (dl.quote) await insertCheckoutDelivery({ orderRef: jobs[0].code, jobCode: jobs[0].code, shopId, d: dl.d, quote: dl.quote, razorpayOrderId: null });
    return res.status(201).json({ readyNote: q.readyNote || undefined, holdUntil: q.holdUntil || undefined, batch: true, amount: q.total + deliveryFee, printAmount: q.total, deliveryFee, tokens, jobs: summary(), razorpayEnabled: false });
  } catch (err) {
    console.error('Unhandled error in /api/jobs/batch:', err.message, err.stack);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

export default api({ POST: handler });
