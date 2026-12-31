// Practice restore (run as root on the Oracle server, see deploy/oracle/test-restore.sh):
// downloads the newest backup of each database from R2, decrypts and unpacks it, loads it into a
// throw-away local PostgreSQL database, and checks every table in "public" came back with the same
// number of rows the backup file holds. Prints only table names and counts, never any data.
// Needs the same settings as scripts/backup-db.mjs (BACKUP_PASSPHRASE, BACKUP_R2_*, R2_ACCOUNT_ID).
import fs from 'fs';
import crypto from 'crypto';
import { gunzipSync } from 'zlib';
import { execFileSync } from 'child_process';
import { AwsClient } from 'aws4fetch';

const env = k => (process.env[k] || '').trim();
const BUCKET = env('BACKUP_R2_BUCKET') || 'docufast-backups';
for (const k of ['BACKUP_PASSPHRASE', 'BACKUP_R2_ACCESS_KEY_ID', 'BACKUP_R2_SECRET_ACCESS_KEY', 'R2_ACCOUNT_ID'])
  if (!env(k)) { console.error('restore-test: missing setting', k); process.exit(2); }
const aws = new AwsClient({ accessKeyId: env('BACKUP_R2_ACCESS_KEY_ID'), secretAccessKey: env('BACKUP_R2_SECRET_ACCESS_KEY'), service: 's3', region: 'auto' });
const base = `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com/${BUCKET}`;
const psql = (db, args, input) => execFileSync('sudo', ['-u', 'postgres', 'psql', '-X', '-q', '-d', db, ...args], { input, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'] });

function decrypt(b) {
  if (b.subarray(0, 5).toString() !== 'DFBK1') throw new Error('not a DocuFast backup file');
  const salt = b.subarray(5, 21), iv = b.subarray(21, 33), tag = b.subarray(b.length - 16), body = b.subarray(33, b.length - 16);
  const key = crypto.scryptSync(env('BACKUP_PASSPHRASE'), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]);
}
// Rows per public table, as written in the dump's COPY blocks.
function countsInDump(sql) {
  const out = {}; let cur = null, n = 0;
  for (const line of sql.split('\n')) {
    if (cur === null) { const m = /^COPY "public"\."([^"]+)"/.exec(line); if (m) { cur = m[1]; n = 0; } }
    else if (line === '\\.') { out[cur] = n; cur = null; }
    else n++;
  }
  return out;
}

let bad = 0;
for (const kind of ['print', 'app']) {
  const list = await (await aws.fetch(`${base}?list-type=2&prefix=${kind}/`)).text();
  const keys = [...list.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m => m[1]).sort();
  if (!keys.length) { console.log(`${kind}: no backup found`); bad++; continue; }
  const key = keys[keys.length - 1];
  const r = await aws.fetch(`${base}/${key}`);
  if (!r.ok) { console.log(`${kind}: download failed ${r.status}`); bad++; continue; }
  let sql;
  try { sql = gunzipSync(decrypt(Buffer.from(await r.arrayBuffer()))).toString('utf8'); }
  catch (e) { console.log(`${kind}: could not decrypt/unpack (${e.message})`); bad++; continue; }
  const want = countsInDump(sql);
  const db = 'restore_test_' + kind;
  psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${db}`]); psql('postgres', ['-c', `CREATE DATABASE ${db}`]);
  // Supabase's own roles, so its policies and grants load instead of failing.
  for (const role of ['anon', 'authenticated', 'service_role', 'authenticator', 'supabase_admin', 'supabase_auth_admin', 'supabase_storage_admin', 'dashboard_user', 'pgbouncer'])
    psql('postgres', ['-c', `DO $$BEGIN CREATE ROLE ${role}; EXCEPTION WHEN duplicate_object THEN NULL; END$$`]);
  // The dump goes in through stdin: no copy of the data is ever written to disk.
  let errors = 0, loadErr = '';
  try { psql(db, ['-v', 'ON_ERROR_STOP=0', '-f', '-'], sql); }
  catch (e) { loadErr = String(e.stderr || e.message || ''); }
  sql = null;
  errors = (loadErr.match(/ERROR:/g) || []).length;
  if (!errors && loadErr.trim()) console.log(`${kind}: psql said: ${loadErr.trim().split('\n').slice(-2).join(' ').slice(0, 200)}`);
  const got = {};
  for (const line of psql(db, ['-At', '-F', '\t', '-c',
    `SELECT relname, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', relname), false, true, '')))[1]::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')`]).split('\n').filter(Boolean)) {
    const [t, c] = line.split('\t'); got[t] = Number(c);
  }
  const tables = Object.keys(want).sort();
  const missing = tables.filter(t => got[t] !== want[t]);
  const rows = tables.reduce((a, t) => a + want[t], 0);
  console.log(`\n${kind}: ${key} (${tables.length} tables, ${rows} rows), load errors: ${errors}`);
  for (const t of tables) if (want[t] > 0 || got[t] !== want[t]) console.log(`  ${got[t] === want[t] ? 'ok ' : 'BAD'} ${t}: ${got[t] ?? 'missing'} / ${want[t]}`);
  if (missing.length) { bad++; console.log(`  ${missing.length} table(s) did not come back right: ${missing.join(', ')}`); }
  else console.log(`  RESTORE OK: every table came back with all its rows`);
  psql('postgres', ['-c', `DROP DATABASE ${db}`]);
}
process.exit(bad ? 1 : 0);
