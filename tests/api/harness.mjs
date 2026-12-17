// Black-box API test harness. Starts the real app (next dev) against a brand-new
// Postgres database, so tests check behaviour through the same HTTP API the
// website, apps and shop PCs use, whatever the code inside looks like.
//
//   TEST_PG=postgresql://postgres@localhost:5433   (a Postgres server you can create databases on)
//   npm run test:api
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const ROOT = new URL('../..', import.meta.url).pathname;
const PORT = 5310 + Math.floor(Math.random() * 80);
export const BASE = `http://localhost:${PORT}`;
export const OWNER_KEY = 'test-owner-' + randomBytes(6).toString('hex');
const FILES = '/tmp/df-test-files';

let server, dbName, admin, dbUrl, log = '';
// Everything the app printed so far (e.g. the dev-mode sign-in codes that stand in for email).
export const serverLog = () => log;

// A real 1-page and 3-page PDF (page counting reads them).
function pdf(pages) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const kids = Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(' ');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  for (let i = 0; i < pages; i++) objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>');
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}
export const PUSH_FILE = '/tmp/df-test-files/push.log';   // test pushes land here instead of Google
export const fileUrl = name => `https://test.blob.vercel-storage.com/${name}`;

export async function start() {
  const base = process.env.TEST_PG || 'postgresql://postgres@localhost:5433';
  dbName = 'dftest_' + randomBytes(4).toString('hex');
  admin = new pg.Client({ connectionString: base + '/postgres' }); await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  dbUrl = `${base}/${dbName}`;
  mkdirSync(FILES, { recursive: true });
  writeFileSync(FILES + '/one.pdf', pdf(1)); writeFileSync(PUSH_FILE, ''); writeFileSync(FILES + '/three.pdf', pdf(3));
  // Real locked PDFs (tests/fixtures): a restricted admit-card style one and one that needs a password.
  for (const n of ['restricted-aes256.pdf', 'password-RAVI1998.pdf']) copyFileSync(new URL(`../fixtures/${n}`, import.meta.url), FILES + '/' + n);

  const env = { ...process.env, NODE_ENV: 'development', DATABASE_URL: dbUrl, DATABASE_SSL: '0', OWNER_KEY, SESSION_SECRET: 'test-session-' + randomBytes(8).toString('hex'),
    DF_TEST_FILES: FILES, DF_TEST_PUSH_FILE: PUSH_FILE, DF_TEST_GOOGLE: '1', GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', FILE_LINK_SECRET: 'test-file-links-' + randomBytes(6).toString('hex'), RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', BREVO_API_KEY: '', RESEND_API_KEY: '', SUPABASE_URL: '', USE_SUPABASE: '', PRIVATE_BLOB_READ_WRITE_TOKEN: '', NEXT_TELEMETRY_DISABLED: '1' };
  server = spawn('npx', ['next', 'dev', '-p', String(PORT)], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(BASE + '/api/services'); if (r.status < 500) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error('App did not start:\n' + log.slice(-3000));
}

export async function stop() {
  if (server) { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } }
  await new Promise(r => setTimeout(r, 800));
  if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`); } catch { /* ignore */ } await admin.end(); }
}

// Direct database access, only for checks the API does not expose (never for setup shortcuts).
export async function sql(text, params) {
  const c = new pg.Client({ connectionString: dbUrl }); await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
}

// One "person" with their own cookies and IP (so rate limits don't mix between tests).
let ipN = 10;
export function actor(extraHeaders = {}) {
  const jar = new Map(); const ip = `10.0.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;
  async function call(method, path, body, headers = {}) {
    const h = { 'x-real-ip': ip, ...extraHeaders, ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (v) jar.set(k, v); else jar.delete(k); }
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json, text };
  }
  return { get: (p, h) => call('GET', p, undefined, h), post: (p, b, h) => call('POST', p, b ?? {}, h), patch: (p, b, h) => call('PATCH', p, b ?? {}, h), del: (p, b, h) => call('DELETE', p, b ?? {}, h), jar, ip };
}
