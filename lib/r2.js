// Private file storage on Cloudflare R2 (S3-compatible). Turned on by the R2_* settings; until then
// lib/privateBlob.js keeps using the private Vercel Blob store, and files already there stay readable.
//
// Files are never public: the browser gets a 15-minute signed link to PUT one file, and everything
// else (reading, writing, deleting) is done by this server with its key. A stored file is kept as
// https://<account>.r2.cloudflarestorage.com/<bucket>/<key>, which only this server can open.
import { AwsClient } from 'aws4fetch';

const cfg = () => ({
  account: process.env.R2_ACCOUNT_ID || '', bucket: process.env.R2_BUCKET || '',
  id: process.env.R2_ACCESS_KEY_ID || '', secret: process.env.R2_SECRET_ACCESS_KEY || '',
});
export const r2Enabled = () => { const c = cfg(); return !!(c.account && c.bucket && c.id && c.secret); };

const host = () => `${cfg().account}.r2.cloudflarestorage.com`;
const base = () => `https://${host()}/${cfg().bucket}/`;
const encKey = (k) => String(k).split('/').map(encodeURIComponent).join('/');

let client, clientFor;
function aws() {
  const c = cfg();
  if (!client || clientFor !== c.id + c.secret) {
    client = new AwsClient({ accessKeyId: c.id, secretAccessKey: c.secret, service: 's3', region: 'auto' });
    clientFor = c.id + c.secret;
  }
  return client;
}

export const r2UrlFor = (key) => base() + encKey(key);
/** True only for a file in OUR bucket (never an arbitrary address a client sends). */
export function isR2Url(u) {
  if (!r2Enabled()) return false;
  try { const x = new URL(u); return x.protocol === 'https:' && x.host === host() && x.pathname.startsWith(`/${cfg().bucket}/`) && x.pathname.length > cfg().bucket.length + 2; }
  catch { return false; }
}
/** The key inside the bucket, e.g. "wa/1234-file.pdf". */
export const r2KeyOf = (u) => decodeURIComponent(new URL(u).pathname.slice(cfg().bucket.length + 2));

/** A link the browser can PUT one file to for `seconds`. With `size`, R2 refuses any other length. */
export async function presignPut(key, { contentType, size, seconds = 900 } = {}) {
  const url = new URL(r2UrlFor(key));
  url.searchParams.set('X-Amz-Expires', String(seconds));
  const headers = {};
  if (contentType) headers['content-type'] = contentType;
  if (size) headers['content-length'] = String(size);
  const signed = await aws().sign(url.toString(), { method: 'PUT', headers, aws: { signQuery: true, allHeaders: true } });
  return { putUrl: signed.url, headers: contentType ? { 'Content-Type': contentType } : {}, url: r2UrlFor(key) };
}

export async function r2Put(key, body, contentType = 'application/octet-stream') {
  const r = await aws().fetch(r2UrlFor(key), { method: 'PUT', body, headers: { 'content-type': contentType } });
  if (!r.ok) throw new Error('R2 put ' + r.status);
  return r2UrlFor(key);
}
/** { stream, size, contentType } or null when missing. */
export async function r2Get(u) {
  const r = await aws().fetch(r2UrlFor(r2KeyOf(u)));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('R2 get ' + r.status);
  const size = Number(r.headers.get('content-length')) || null;
  return { stream: r.body, size, contentType: r.headers.get('content-type') || 'application/octet-stream' };
}
export async function r2Delete(u) {
  const r = await aws().fetch(r2UrlFor(r2KeyOf(u)), { method: 'DELETE' });
  return r.ok || r.status === 404;
}
/** URLs of files older than `olderThanHours` (up to `max`), for the orphan sweep. */
export async function r2ListOld(olderThanHours = 3, max = 1000) {
  const cutoff = Date.now() - olderThanHours * 3600_000;
  const out = []; let token = '';
  do {
    const q = new URL(`https://${host()}/${cfg().bucket}`);
    q.searchParams.set('list-type', '2'); q.searchParams.set('max-keys', '1000');
    if (token) q.searchParams.set('continuation-token', token);
    const r = await aws().fetch(q.toString());
    if (!r.ok) throw new Error('R2 list ' + r.status);
    const xml = await r.text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = (/<Key>([\s\S]*?)<\/Key>/.exec(m[1]) || [])[1];
      const at = Date.parse((/<LastModified>([\s\S]*?)<\/LastModified>/.exec(m[1]) || [])[1] || '');
      if (key && at && at < cutoff) out.push(r2UrlFor(key.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")));
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? ((/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml) || [])[1] || '') : '';
  } while (token && out.length < max);
  return out.slice(0, max);
}
