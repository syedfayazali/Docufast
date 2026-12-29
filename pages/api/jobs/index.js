import { DEMO_ORDER_ERROR } from '@/lib/demo';
import { lookupAccount } from '@/lib/accounts/accounts';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { createJob, createAccountJob, newDeleteToken, getJob, publicView, markPaid, cleanSignature } from '@/lib/orders/jobs';
import { markPrinted } from '@/lib/printing/queue';
import { isOwner } from '@/lib/auth';
import { generateCode } from '@/lib/pricing';
import { quoteOrder } from '@/lib/quote';
import { createOrder, isConfigured } from '@/lib/razorpay';
import { readBytes } from '@/lib/privateBlob';
import { getPlan } from '@/lib/plans';
import { countPdfPages, countDocxPages, fileProblem } from '@/lib/pagecount';
import { prepareOrderPdf } from '@/lib/pdfUnlock';
import { prepareFile } from '@/lib/orders/printPrep';
import { cleanFinishing, cleanPaper } from '@/lib/pricing';
export const config = { api: { bodyParser: { sizeLimit: '1mb' } } };
import { maskAadhaar } from '@/lib/mask';
import { checkCheckoutDelivery, insertCheckoutDelivery, markDeliveryPaidForJob } from '@/lib/delivery/deliveries';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';
import { passOk } from '@/lib/core/human';

async function handler(req, res) {

  if (!passOk(req.headers['x-human'])) return res.status(403).json({ error: 'Please complete the quick security check and try again.', botCheck: true });
  try {
    // Each order reads the uploaded file and opens a payment order, so cap how fast one address can create them.
    if (!(await rateLimit('jobs:' + clientIp(req), 20, 600))) {
      return res.status(429).json({ error: 'Too many orders from this connection. Please wait a few minutes.' });
    }
    const { filename: rawFilename, blobUrl, pages, copies, colorMode, duplex, shopSlug, serviceId, couponCode, consent, accountCode, exactSize, paper } = req.body || {};
    const filename = maskAadhaar(rawFilename);
    if (!filename || !blobUrl || !pages || !copies) {
      return res.status(400).json({ error: 'Missing filename, blobUrl, pages, or copies' });
    }

    // The browser uploads straight to Blob storage (see /api/blob-upload-token)
    // and sends us the URL. We re-read the file here for the authoritative page
    // count, so the client-reported count is never trusted for billing.
    let buffer;
    try {
      buffer = await readBytes(blobUrl);
    } catch (err) {
      return res.status(400).json({ error: 'Uploaded file could not be verified' });
    }

    const appRef = /^[A-Za-z0-9_-]{24,80}$/.test(String((req.body || {}).appRef || '')) ? String(req.body.appRef) : null;
    const testMode = (req.body || {}).testMode === true && isOwner(req);   // owner's test orders: no money
    return createJobAndRespond({ res, testMode, appRef, delivery: (req.body || {}).delivery || null, signature: cleanSignature((req.body || {}).signature), filename, blobUrl, buffer, pages, copies, colorMode, duplex, shopSlug, serviceId, couponCode, accountCode, exactSize: exactSize === true, consent: consent === true, paper, finishing: (req.body || {}).finishing, layout: (req.body || {}).layout });

  } catch (err) {
    console.error('Unhandled error in /api/jobs:', err.message, err.stack);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

// layout (print additions): { nup, range, fit, booklet } for a PDF, see lib/printing/layout.js. Colour on chosen
// pages makes two print jobs, so it goes through the multi-file order (pages/api/jobs/batch.js) instead.
export async function createJobAndRespond({ res, testMode, appRef, delivery, signature, filename, blobUrl, buffer, pages, copies, colorMode, duplex, shopSlug, serviceId, couponCode, accountCode, exactSize, consent, paper, finishing, layout }) {
  paper = cleanPaper(paper);
  // Auto-detect page count from file bytes server-side — this is the
  // authoritative count used for billing, regardless of what the client sent.
  const claimed = Math.min(100000, Math.max(1, parseInt(pages, 10) || 1));
  const ext = filename.toLowerCase().split('.').pop();
  const problem = fileProblem(ext, buffer);
  if (problem) return res.status(400).json({ error: problem });
  if (ext === 'pdf') {
    // Restricted PDFs (admit cards, hall tickets) open without a password: unlock and carry on.
    // Only PDFs that truly need a password are refused.
    const prep = await prepareOrderPdf(buffer);
    if (prep.error) return res.status(400).json({ error: prep.error, code: 'pdf_password' });
    buffer = prep.buffer;
  }

  let pageCount = claimed;
  if (ext === 'pdf') {
    // Never fall back to the customer's number for a PDF: that would let a
    // 100-page file be billed as 1 page.
    const n = await countPdfPages(buffer);
    if (!n) return res.status(400).json({ error: 'We could not read the page count of this PDF. Please save it again as a normal PDF and upload.' });
    pageCount = n;
  } else if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'tif'].includes(ext)) {
    pageCount = 1;
  } else if (ext === 'docx') {
    // Word records its own page count inside the file. Without it we cannot bill correctly.
    const n = countDocxPages(buffer);
    if (!n) return res.status(400).json({ error: 'We could not read the page count of this Word file. Please save it as a PDF and upload that instead.' });
    pageCount = n;
  } else {
    return res.status(400).json({ error: 'This file type is not supported. Please upload a PDF, a Word (.docx) file or a photo.' });
  }

  const copyCount = Math.min(500, Math.max(1, parseInt(copies, 10) || 1));
  if (colorMode === 'mixed') return res.status(400).json({ error: 'Colour on chosen pages needs the latest print page. Please reload the page and try again.' });
  const mode = colorMode === 'color' ? 'color' : 'bw';

  // Print additions: pages to print, pages on one side, turn and fit, booklet. The shop prints the new A4 file.
  let layoutInfo = null;
  if ((layout && typeof layout === 'object') || paper === 'legal' || paper === 'a3') {
    const prep = await prepareFile({ filename, blobUrl, buffer, pages: pageCount, colorMode: mode, duplex, layout: layout || {}, paper });
    if (prep.error) return res.status(400).json({ error: prep.error, code: prep.code, total: prep.total });
    const part = prep.parts[0];
    blobUrl = part.blobUrl; buffer = part.buffer; pageCount = part.pages; duplex = part.duplex;
    if (part.exactSize) exactSize = true;
    layoutInfo = part.layout;
  }
  const fins = cleanFinishing(finishing);

  const code = generateCode();
  // Shop, prices, service fee and coupon are all resolved on the server by one
  // shared function — the client only names them, it never sets any money.
  const q = await quoteOrder({ shopSlug, serviceId, colorMode: mode, duplex, pages: pageCount, copies: copyCount, couponCode, paper, finishing: fins, booklet: !!layoutInfo?.booklet });
  if (q.error) return res.status(400).json({ error: q.error });
  if (q.shop?.demo) return res.status(403).json({ error: DEMO_ORDER_ERROR });
  const shopId = q.shop ? q.shop.id : null;
  const service = q.service;
  const amount = q.total;
  // Doorstep delivery chosen at checkout: priced here from the shop's and the customer's location.
  const dl = checkCheckoutDelivery(q.shop, delivery);
  if (!dl.ok) return res.status(400).json({ error: dl.error });
  if (dl.quote && accountCode) return res.status(400).json({ error: 'Home delivery needs online payment. Remove the business account code or choose shop pickup.' });
  const deliveryFee = dl.quote ? dl.quote.feePaise : 0;

  // Secret the customer's browser keeps so only they can delete this upload early.
  const deleteToken = newDeleteToken();

  const baseJob = {
    code, shopId, filename, blobUrl, holdUntil: q.holdUntil,
    pages: pageCount, copies: copyCount,
    colorMode: mode, duplex: !!duplex,
    amount, status: 'pending_payment',
    serviceId: service?.id, serviceName: service?.name, serviceFee: service ? service.fee : null,
    couponCode: q.coupon ? q.coupon.code : null, discount: q.discount || null,
    consent: !!consent, deleteTokenHash: deleteToken.hash, exactSize: !!exactSize, appRef, signature, paper,
    finishBooks: q.finishing?.books || 0, finishSheets: q.finishing?.sheets || 0, finishAmount: q.finishing?.amount || 0,
    layout: layoutInfo, finishExtra: finishExtraOf(q.finishing, fins),
  };

  // Business account: bill to the account instead of taking payment now.
  if (accountCode) {
    const pl = getPlan(q.shop?.plan);
    if (pl && !pl.accounts) return res.status(400).json({ error: 'Business accounts are not available at this shop.' });
    const acc = await lookupAccount(accountCode);
    if (!acc) return res.status(400).json({ error: 'That business account code is not valid.' });
    if (amount > acc.available) return res.status(402).json({ error: 'This order is over the account credit limit. Please pay online or contact the shop.' });
    const made = await createAccountJob(baseJob, acc.id);
    if (made.over) return res.status(402).json({ error: 'This order is over the account credit limit. Please pay online or contact the shop.' });
    const job = await getJob(code);
    return res.status(201).json({ readyNote: q.readyNote || undefined, holdUntil: q.holdUntil || undefined, code, amount, deleteToken: deleteToken.token, accountBilled: true, accountName: acc.name, job: publicView(job) });
  }

  // Test mode (signed in to the owner dashboard on this browser): the order is paid at no cost
  // and goes through the real flow — shop PC, rider, tracking — so it can be tried end to end.
  if (testMode) {
    await createJob({ ...baseJob, paymentProvider: 'test' });
    if (dl.quote) await insertCheckoutDelivery({ orderRef: code, jobCode: code, shopId, d: dl.d, quote: dl.quote, razorpayOrderId: null });
    await markPaid(code, 'test_free');
    await markPrinted(code);   // never sent to the shop PC: no paper used
    const job = await getJob(code);
    await markDeliveryPaidForJob(job, 'test_free');
    return res.status(201).json({ readyNote: q.readyNote || undefined, holdUntil: q.holdUntil || undefined, code, amount: amount + deliveryFee, printAmount: amount, deliveryFee, deleteToken: deleteToken.token, testPaid: true, job: publicView(job) });
  }

  if (isConfigured()) {
    try {
      const { orderId } = await createOrder({ amountPaise: amount + deliveryFee, receipt: code });
      await createJob({ ...baseJob, paymentProvider: 'razorpay', razorpayOrderId: orderId });
      if (dl.quote) await insertCheckoutDelivery({ orderRef: orderId, jobCode: code, shopId, d: dl.d, quote: dl.quote, razorpayOrderId: orderId });
      return res.status(201).json({ readyNote: q.readyNote || undefined, holdUntil: q.holdUntil || undefined,
        code, amount: amount + deliveryFee, printAmount: amount, deliveryFee, deleteToken: deleteToken.token,
        razorpayEnabled: true,
        razorpayOrderId: orderId,
        razorpayKeyId: settings.razorpayKeyId(),
      });
    } catch (err) {
      console.error('Razorpay/DB error:', err.message, err.stack);
      return res.status(502).json({ error: 'Payment setup failed. Please try again.' });
    }
  }

  // No Razorpay keys: the test (mock) payment is for development only. In
  // production it would let anyone print for free, so refuse instead.
  if (!settings.mockPaymentsAllowed()) {
    return res.status(503).json({ error: 'Online payment is not available right now. Please ask the shop.' });
  }
  await createJob({ ...baseJob, paymentProvider: 'mock' });
  if (dl.quote) await insertCheckoutDelivery({ orderRef: code, jobCode: code, shopId, d: dl.d, quote: dl.quote, razorpayOrderId: null });
  return res.status(201).json({ readyNote: q.readyNote || undefined, holdUntil: q.holdUntil || undefined, code, amount: amount + deliveryFee, printAmount: amount, deliveryFee, deleteToken: deleteToken.token, razorpayEnabled: false });
}

// Staple, file cover, hard binding and booklet for jobs.finish_extra (null when none).
export function finishExtraOf(fin, want) {
  if (!fin || !(fin.staples || fin.covers || fin.hard || fin.booklet)) return null;
  return { staples: fin.staples || undefined, covers: fin.covers || undefined, hard: fin.hard || undefined, hardColour: fin.hard ? want?.hardColour : undefined, hardWords: fin.hard ? want?.hardWords || undefined : undefined, booklet: fin.booklet || undefined };
}

export default api({ POST: handler });
