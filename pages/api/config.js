import { privateEnabled, storageKind } from '@/lib/privateBlob';
import { isOwner } from '@/lib/auth';
import { shopLogoUrl } from '@/lib/shops/profile';
import { resolveShop, getShopPublicStatus } from '@/lib/shops/shops';
import { normalizePrices } from '@/lib/pricing';
import { DELIVERY, shopCity } from '@/lib/nearby';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';
import { shopAbilities } from '@/lib/shops/abilities';
import { shopStatus } from '@/lib/shops/timing';

// Public settings for the customer page. With ?shop=<slug> it also returns
// that shop's price list so the page shows the same numbers the server bills.
async function handler(req, res) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const out = { baseUrl: settings.baseUrl() || (/vercel\.app$/.test(host || '') ? 'https://print.docufastindia.com' : `${proto}://${host}`), privateUploads: privateEnabled(), storage: storageKind() };
  try {
    const shop = await resolveShop(typeof req.query.shop === 'string' ? req.query.shop : null);
    out.prices = normalizePrices(shop?.prices);
    out.shopName = shop?.name || null;
    out.shopLogo = shopLogoUrl(shop);
    const st = await getShopPublicStatus(shop);
    out.verified = st.verified;
    // Doorstep delivery is offered when the shop has set its location.
    const dc = shop && shop.lat != null && shop.lng != null ? shopCity(shop) : null;   // delivery is per city (lib/nearby CITIES)
    out.delivery = dc && dc.deliveryKm ? { available: true, ...DELIVERY, town: dc.name } : { available: false };
    out.printerProblem = st.printerProblem;
    // Open, on a break, busy (paused), closed or holiday: the page says so, and whether orders still go through.
    if (shop) { const t = shopStatus(shop); out.status = { state: t.state, label: t.label, takesOrders: t.takesOrders, printsNow: t.printsNow, holdUntil: t.holdUntil }; }
    // What this shop can print: the page greys out the rest (colour, double-sided, photo tools).
    const ab = await shopAbilities(shop?.id); out.can = { color: ab.color, duplex: ab.duplex, hand: !!ab.hand, papers: ab.papers || [] };
    out.counter = shop && shop.counter_on ? { available: true, max: shop.counter_max } : { available: false };
  } catch {
    out.prices = normalizePrices(null);
  }
  // Signed in to the owner dashboard on this browser: orders here are free test orders.
  out.testMode = isOwner(req);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json(out);
}

export default api({ ANY: handler });
