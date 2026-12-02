import { settings } from '@/lib/settings';
export function getBaseUrl(req) {
  if (settings.baseUrl()) return settings.baseUrl();
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (/vercel\.app$/.test(host || '')) return 'https://print.docufastindia.com';
  return `${proto}://${host}`;
}

// The exact address this request came in on. The shop PC's file links use it, so the PC downloads
// from the host it is already talking to: no second address lookup, which on a shop's slow or
// flaky DNS took 30s to 2 minutes per order (ENOTFOUND print.docufastindia.com in shop logs).
export function requestOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : getBaseUrl(req);
}
