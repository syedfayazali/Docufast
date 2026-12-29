import { calcAmount, calcFinishing, normalizePrices } from '@/lib/pricing';
import { billingState, getPlan } from '@/lib/plans';
import { checkCoupon } from '@/lib/catalog/coupons';
import { getActiveService } from '@/lib/catalog/services';
import { shopPrinterProblem } from '@/lib/printing/printers';
import { resolveShop } from '@/lib/shops/shops';
import { shopAbilities, abilityProblem } from '@/lib/shops/abilities';
import { shopStatus } from '@/lib/shops/timing';

// Open, closed, on a break or paused: refuse the order, or take it and hold it until the shop opens.
// -> { error } | { holdUntil, readyNote, checkPrinter }
export function timingCheck(shop, now = new Date()) {
  const st = shopStatus(shop, now);
  if (st.printsNow) return { holdUntil: null, readyNote: null, checkPrinter: true };
  if (!st.takesOrders) return { error: `This shop is not taking orders right now (${st.label}). Please pick another shop.` };
  return { holdUntil: st.holdUntil, readyNote: `${st.label}. Your order prints ${st.state === 'busy' ? 'as soon as the shop is back' : 'when the shop opens'}.`, checkPrinter: false, status: st };
}

// Glossy photo paper: only where the shop has set a glossy price, and always one-sided.
function glossyProblem(shop, paper, duplex) {
  if (paper !== 'glossy') return null;
  if (!normalizePrices(shop?.prices).glossy) return 'This shop does not offer glossy photo paper. Please choose normal paper.';
  if (duplex) return 'Glossy photo paper prints on one side only. Please choose single-sided.';
  return null;
}

// One place that turns an order's choices into money, used by both the live
// coupon check and the real order creation so they can never disagree.
// Returns { shop, service, subtotal, discount, coupon, total } or { error }.
export async function quoteOrder({ shopSlug, serviceId, colorMode, duplex, pages, copies, couponCode, paper, finishing, booklet }) {
  const shop = await resolveShop(shopSlug);
  // Shops whose plan has run out stop taking new online orders (paid jobs still print).
  const bill = billingState(shop);
  if (bill.state === 'expired') return { error: 'This shop is not taking online orders right now. Please ask at the counter.' };
  const tc = timingCheck(shop);
  if (tc.error) return { error: tc.error };
  const pp = tc.checkPrinter ? await shopPrinterProblem(shop && shop.id) : null;   // closed shops' PCs are often off: it prints at opening
  if (pp) return { error: `This shop's printer is not ready right now (${pp === 'offline' ? 'switched off or not connected' : 'it needs attention, for example paper'}). Please try again in a few minutes or ask at the counter.` };
  const pageCount = Math.min(100000, Math.max(1, parseInt(pages, 10) || 1));
  const copyCount = Math.min(500, Math.max(1, parseInt(copies, 10) || 1));
  const mode = colorMode === 'color' ? 'color' : 'bw';
  const cant = abilityProblem(await shopAbilities(shop && shop.id), { colorMode: mode, duplex: !!duplex });
  if (cant) return { error: cant };
  const gl = glossyProblem(shop, paper, duplex);
  if (gl) return { error: gl };
  let subtotal = calcAmount(shop?.prices, { mode, duplex: !!duplex, pages: pageCount, copies: copyCount, paper: paper === 'glossy' ? 'glossy' : null });
  const fin = calcFinishing(shop?.prices, { duplex: !!duplex, pages: pageCount, copies: copyCount, paper: paper === 'glossy' ? 'glossy' : null, finishing, booklet: !!booklet });
  if (fin.error) return { error: fin.error };
  subtotal += fin.amount;
  let service = null;
  if (serviceId) {
    service = await getActiveService(serviceId);
    if (!service) return { error: 'That service is not available right now.' };
    subtotal += service.fee;
  }
  let discount = 0, coupon = null;
  if (couponCode) {
    const pl = getPlan(shop?.plan);
    if (pl && !pl.coupons) return { error: 'Coupon codes are not available at this shop.', couponError: true };
    const c = await checkCoupon(couponCode, subtotal);
    if (!c.ok) return { error: c.message, couponError: true };
    discount = c.discount; coupon = c.coupon;
  }
  return { shop, service, subtotal, discount, coupon, total: subtotal - discount, finishing: fin, holdUntil: tc.holdUntil, readyNote: tc.readyNote };
}

// Several files in one order. Each file is priced by the shop's own rates; the coupon is checked
// once against the whole subtotal and its discount is shared out across the files so every file's
// own amount still adds up to exactly what the customer pays.
export const MAX_BATCH_FILES = 10;
export async function quoteBatch({ shopSlug, items, couponCode }) {
  if (!Array.isArray(items) || !items.length) return { error: 'Add at least one file.' };
  // A file printed with colour on chosen pages becomes two parts, so up to twice as many lines.
  if (items.length > MAX_BATCH_FILES * 2) return { error: `You can send up to ${MAX_BATCH_FILES} files in one order.` };
  const shop = await resolveShop(shopSlug);
  const bill = billingState(shop);
  if (bill.state === 'expired') return { error: 'This shop is not taking online orders right now. Please ask at the counter.' };
  const tc = timingCheck(shop);
  if (tc.error) return { error: tc.error };
  const pp = tc.checkPrinter ? await shopPrinterProblem(shop && shop.id) : null;
  if (pp) return { error: `This shop's printer is not ready right now (${pp === 'offline' ? 'switched off or not connected' : 'it needs attention, for example paper'}). Please try again in a few minutes or ask at the counter.` };
  const lines = items.map(it => {
    const pages = Math.min(100000, Math.max(1, parseInt(it.pages, 10) || 1));
    const copies = Math.min(500, Math.max(1, parseInt(it.copies, 10) || 1));
    const mode = it.colorMode === 'color' ? 'color' : 'bw';
    const duplex = !!it.duplex;
    const paper = it.paper === 'glossy' ? 'glossy' : null;
    const fin = calcFinishing(shop?.prices, { duplex, pages, copies, paper, finishing: it.finishing, booklet: !!it.booklet });
    return { pages, copies, mode, duplex, paper, fin, subtotal: calcAmount(shop?.prices, { mode, duplex, pages, copies, paper }) + fin.amount };
  });
  for (const l of lines) if (l.fin.error) return { error: l.fin.error };
  for (const l of lines) { const gl = glossyProblem(shop, l.paper, l.duplex); if (gl) return { error: gl }; }
  const ab = await shopAbilities(shop && shop.id);
  for (const l of lines) { const cant = abilityProblem(ab, { colorMode: l.mode, duplex: l.duplex }); if (cant) return { error: cant }; }
  const subtotal = lines.reduce((a, l) => a + l.subtotal, 0);
  let discount = 0, coupon = null;
  if (couponCode) {
    const pl = getPlan(shop?.plan);
    if (pl && !pl.coupons) return { error: 'Coupon codes are not available at this shop.', couponError: true };
    const c = await checkCoupon(couponCode, subtotal);
    if (!c.ok) return { error: c.message, couponError: true };
    discount = c.discount; coupon = c.coupon;
  }
  let left = discount;
  lines.forEach((l, i) => {
    const share = i === lines.length - 1 ? left : Math.min(left, Math.floor(discount * l.subtotal / (subtotal || 1)));
    l.discount = share; left -= share; l.total = l.subtotal - share;
  });
  return { shop, lines, subtotal, discount, coupon, total: subtotal - discount, holdUntil: tc.holdUntil, readyNote: tc.readyNote };
}
