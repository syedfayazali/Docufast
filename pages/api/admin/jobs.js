import { isOwner, isLegacyAgentKey } from '@/lib/auth';
import { listRecentJobs, listTodayJobs, listJobsBetween, publicView } from '@/lib/orders/jobs';
import { getShopToday } from '@/lib/shops/stats';
import { authStaff } from '@/lib/staff';
import { shopStatus } from '@/lib/shops/timing';
import { browserPush, shopChannel, ownerChannel } from '@/lib/wake';
import { deliveryFlags } from '@/lib/delivery/deliveries';
import { api } from '@/lib/api';
import { listPaperWaiting, listTurnWaiting } from '@/lib/printing/queue';
import { normalizePrices } from '@/lib/pricing';

async function handler(req, res) {

  // Shop dashboard: authenticate with shop's own API key
  const shopKey = req.headers['x-shop-key'];

  let shopId = null, shopRow = null;
  let shopName = null;
  let shopSlug = null;
  let shopApiKey = null;

  const hasStaffCreds = (req.headers['x-staff-slug'] && req.headers['x-staff-pin']) || shopKey || /^Bearer /.test(req.headers.authorization || '');   // PIN, shop key, or the desktop app's signed-in session
  if (hasStaffCreds) {
    // Shop-scoped view — only show this shop's jobs
    const auth = await authStaff(req);
    if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
    shopId = auth.shop.id; shopRow = auth.shop;
    shopName = auth.shop.name;
    shopSlug = auth.shop.slug;
    shopApiKey = auth.shop.api_key;
  } else if (!isOwner(req)) {
    // Neither staff login nor owner key — unauthorized
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // ?today=1: the list behind the home totals (Orders today, Pages printed, Collected today).
  // ?from=YYYY-MM-DD&to=YYYY-MM-DD: the same for any days (India time), up to 62 days.
  const okDay = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
  if (req.query.today === '1' || (okDay(req.query.from) && okDay(req.query.to))) {
    if (!shopId) return res.status(200).json({ orders: [] });
    let rows;
    if (req.query.today === '1') rows = await listTodayJobs(shopId);
    else {
      const { from, to } = req.query;
      if (from > to || (Date.parse(to) - Date.parse(from)) / 864e5 > 62) return res.status(400).json({ error: 'Pick up to two months.' });
      rows = await listJobsBetween(shopId, from, to);
    }
    const orders = rows.map(publicView);
    try { await markWaiting(shopId, orders); } catch { /* optional */ }
    return res.status(200).json({ orders });
  }

  const jobs = (await listRecentJobs({ shopId, limit: 100 })).map(publicView);
  // Orders going out with a DocuFast delivery executive (the board shows a badge so staff keep them aside).
  try { const f = await deliveryFlags(jobs.map(j => j.code)); jobs.forEach(j => { if (f[j.code]) j.delivery = f[j.code]; }); } catch { /* board works without it */ }
  // Orders held until the shop loads glossy, bond, Legal or A3 paper, and back sides waiting for the
  // printed fronts to be turned (the board shows a button for each).
  try { await markWaiting(shopId, jobs); } catch { /* optional */ }
  const revenue = jobs.filter(j => j.status === 'printed').reduce((s, j) => s + j.amount, 0);

  const today = shopId ? await getShopToday(shopId).catch(() => null) : null;
  const push = browserPush(shopApiKey ? shopChannel(shopApiKey) : ownerChannel());
  // Open / paused / closed: the board shows a banner with Resume when new orders are paused.
  let shopState = null;
  if (shopRow) { const t = shopStatus(shopRow); shopState = { state: t.state, label: t.label, pausedUntil: t.pausedUntil, known: t.known }; }
  // The shop binds or laminates: the board always shows its To finish column (empty or not).
  let finishing = false;
  if (shopRow) { const p = normalizePrices(shopRow.prices); finishing = !!(p.spiral > 0 || p.laminate > 0 || p.staple > 0 || p.fileCover > 0 || p.hardBind > 0); }
  return res.status(200).json({ jobs, revenueToday: revenue, shopName, shopSlug, today, push, shopState, finishing });
}

async function markWaiting(shopId, list) {
  if (!shopId) return;
  const paper = new Map((await listPaperWaiting(shopId)).map(j => [j.code, j.paper]));
  const turn = new Map((await listTurnWaiting(shopId)).map(j => [j.code, j]));
  list.forEach(j => {
    if (paper.has(j.code)) { j.waitingForPaper = true; j.waitingPaper = paper.get(j.code); }
    if (turn.has(j.code)) { j.waitingForTurn = true; j.frontPrinted = !!turn.get(j.code).front_printed; }
  });
}

export default api({ GET: handler });
