// Private file storage + short-lived download links.
//
// Customers upload ID proofs and certificates, so files must not sit behind
// permanent public URLs. When PRIVATE_BLOB_READ_WRITE_TOKEN is set (a private
// Vercel Blob store), new uploads go there; nothing is readable without our
// token. The print agent never gets a blob URL: it gets a link to
// /api/files/<code> that is signed and expires in 10 minutes.
//
// With the token unset, everything keeps working exactly as before (public
// store), and files already uploaded to the old public store stay readable.
//
// The v2 SDK is installed under the alias "blob2" so the original public-store
// code path (@vercel/blob 0.27) is left untouched.
import crypto from 'crypto';
import { get as getPrivate, del as delPrivate, list as listPrivate, put as putPrivateBlob } from 'blob2';
import { settings } from '@/lib/settings';
import { r2Enabled, isR2Url, r2KeyOf, r2Get, r2Put, r2Delete, r2ListOld } from '@/lib/r2';

const token = () => settings.privateBlobToken() || '';
// Automated tests only (never in production): files under DF_TEST_FILES act as the private store,
// so tests download print files through the same signed /api/files route as real shop PCs.
const TEST_HOST = 'https://test.blob.vercel-storage.com/';
const testFile = (u) => !!settings.testFilesDir() && String(u || '').startsWith(TEST_HOST);
async function readTestFile(u) {
  const { readFile } = await import('fs/promises');
  return readFile(settings.testFilesDir() + '/' + String(u).split('/').pop().replace(/[^A-Za-z0-9._-]/g, ''));
}
// R2 (when its settings are present) takes all NEW files; the Vercel store stays readable for older ones.
export const privateEnabled = () => r2Enabled() || !!token() || !!settings.testFilesDir();
export const storageKind = () => (r2Enabled() ? 'r2' : 'vercel');
export const privateToken = token;

const BLOB_HOST_SUFFIX = '.blob.vercel-storage.com';
export function isBlobUrl(u) {
  try { const x = new URL(u); return x.protocol === 'https:' && x.hostname.endsWith(BLOB_HOST_SUFFIX); }
  catch { return false; }
}
/** A file in one of OUR stores (R2 bucket or Vercel Blob). */
export const isStoredUrl = (u) => isR2Url(u) || isBlobUrl(u);
/** The file's path inside its store, without a leading slash: "wa/…", "u/…". */
export function storedPath(u) {
  if (isR2Url(u)) return r2KeyOf(u);
  try { return new URL(u).pathname.replace(/^\//, ''); } catch { return ''; }
}

// ---- signed, expiring download links for the print agent ----
function secret() {
  return settings.fileLinkSecret() || settings.legacyAgentKey() || '';
}
function mac(code, exp) {
  return crypto.createHmac('sha256', secret()).update(`${code}.${exp}`).digest('hex');
}
export function signFileLink(baseUrl, code, ttlSeconds = 600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${baseUrl.replace(/\/$/, '')}/api/files/${encodeURIComponent(code)}?e=${exp}&s=${mac(code, exp)}`;
}
export function verifyFileLink(code, exp, sig) {
  if (!secret()) return false;
  const e = parseInt(exp, 10);
  if (!e || e < Math.floor(Date.now() / 1000)) return false;
  const a = Buffer.from(String(sig || ''));
  const b = Buffer.from(mac(code, e));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- reading ----
// Streams a file from the PRIVATE store. Returns null when the URL is not in
// the private store (e.g. an older public upload) or the file is gone.
export async function readPrivate(urlOrPathname) {
  if (testFile(urlOrPathname)) {
    try { const b = await readTestFile(urlOrPathname); return { stream: new Response(b).body, size: b.length, contentType: 'application/pdf' }; } catch { return null; }
  }
  if (isR2Url(urlOrPathname)) { try { return await r2Get(urlOrPathname); } catch { return null; } }
  if (!token()) return null;
  try {
    const r = await getPrivate(urlOrPathname, { access: 'private', token: token() });
    if (!r || r.statusCode !== 200 || !r.stream) return null;
    return { stream: r.stream, size: r.blob?.size ?? null, contentType: r.blob?.contentType || 'application/octet-stream' };
  } catch {
    return null;
  }
}

// Whole file as a Buffer, from whichever store holds it.
export async function readBytes(blobUrl) {
  if (testFile(blobUrl)) return readTestFile(blobUrl);
  const priv = await readPrivate(blobUrl);
  if (priv) return Buffer.from(await new Response(priv.stream).arrayBuffer());
  // Public store (older uploads / private storage not enabled). Only ever
  // fetch our own Blob hosts, never an arbitrary URL a client sends.
  if (!isBlobUrl(blobUrl)) throw new Error('File location is not allowed');
  const r = await fetch(blobUrl);
  if (!r.ok) throw new Error(`File could not be read (HTTP ${r.status})`);
  return Buffer.from(await r.arrayBuffer());
}

// ---- writing (server side) ----
// Puts a file the server made itself (e.g. only the chosen pages of a PDF) into the private store.
// Returns its URL, or null when private storage is not set up.
export async function putPrivate(pathname, buffer, contentType = 'application/pdf') {
  if (settings.testFilesDir() && !token()) {
    const { writeFile } = await import('fs/promises');
    const name = String(pathname).split('/').pop().replace(/[^A-Za-z0-9._-]/g, '');
    await writeFile(settings.testFilesDir() + '/' + name, buffer);
    return TEST_HOST + name;
  }
  if (r2Enabled()) return r2Put(String(pathname).replace(/^\//, ''), buffer, contentType);
  if (!token()) return null;
  const r = await putPrivateBlob(pathname, buffer, { access: 'private', token: token(), contentType, addRandomSuffix: false, allowOverwrite: false });
  return r?.url || null;
}

// ---- deleting ----
// Tries the private store first (when enabled); the caller then also tries the
// public path, so one call cleans up either kind.
export async function deletePrivate(url) {
  if (testFile(url)) return true;
  if (isR2Url(url)) { try { return await r2Delete(url); } catch { return false; } }
  if (!token() || !url) return false;
  try { await delPrivate(url, { token: token() }); return true; } catch { return false; }
}

// Files in the private store older than `olderThanHours` (up to `max`), for the orphan sweep.
export async function listOldPrivateBlobs(olderThanHours = 3, max = 1000) {
  const fromR2 = r2Enabled() ? await r2ListOld(olderThanHours, max).catch(() => []) : [];
  if (!token()) return fromR2;
  return [...fromR2, ...(await listOldVercelBlobs(olderThanHours, max - fromR2.length))].slice(0, max);
}
async function listOldVercelBlobs(olderThanHours, max) {
  if (max <= 0) return [];
  const cutoff = Date.now() - olderThanHours * 3600 * 1000;
  const out = []; let cursor;
  do {
    const page = await listPrivate({ token: token(), limit: 500, cursor });
    for (const b of page.blobs) if (new Date(b.uploadedAt).getTime() < cutoff) out.push(b.url);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor && out.length < max);
  return out.slice(0, max);
}
