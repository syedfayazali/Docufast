// Admin audit log: who changed what from the owner page or the shop dashboard.
// Never stores secrets: PINs, passwords, keys, tokens and bank details are kept only as "[hidden]".
// Writing the log never stops or slows the change itself from being answered with an error.
import { query } from '@/lib/core/db';
import { clientIp } from '@/lib/core/rateLimit';

const SECRET = /pin|pass|secret|token|key|otp|card|account|ifsc|upi/i;

export function redact(v, depth = 0) {
  if (v == null) return v;
  if (typeof v === 'string') return v.length > 200 ? v.slice(0, 200) + '…' : v;
  if (typeof v !== 'object') return v;
  if (depth > 3) return '…';
  if (Array.isArray(v)) return v.slice(0, 20).map(x => redact(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v).slice(0, 60)) out[k] = SECRET.test(k) ? '[hidden]' : redact(x, depth + 1);
  return out;
}

export function actorOf(who) {
  if (!who) return 'unknown';
  if (who.owner) return who.appAdmin ? 'owner:app:' + who.appAdmin : 'owner';
  if (who.shop) return 'shop:' + (who.staff?.name || who.shop.slug || who.shop.id);
  return 'unknown';
}

export async function writeAudit(req, { actor, shopId = null, status = null, detail = {} }) {
  try {
    await query(
      `INSERT INTO admin_audit (actor, shop_id, method, path, status, ip, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [String(actor).slice(0, 120), shopId, req.method, String(req.url || '').split('?')[0].slice(0, 200), status,
       clientIp(req), JSON.stringify(redact(detail))]);
  } catch (e) {
    console.error('[audit] could not write', e.message);
  }
}
