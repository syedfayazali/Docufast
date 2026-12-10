// Pay links for print orders placed on WhatsApp. The link carries the order code plus a short
// signature, so nobody can open the payment page of an order just by guessing its 6-letter code.
import crypto from 'crypto';
import { settings } from '@/lib/settings';

const secret = () => settings.fileLinkSecret() || settings.legacyAgentKey() || '';
const sig = (code) => crypto.createHmac('sha256', secret()).update('wa-pay.' + code).digest('base64url').slice(0, 22);

export function payPath(code) {
  return `/wa-pay.html?c=${encodeURIComponent(code)}&t=${sig(code)}`;
}
export function checkPaySig(code, t) {
  if (!secret() || typeof t !== 'string') return false;
  const a = Buffer.from(t), b = Buffer.from(sig(code));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
