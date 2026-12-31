// Weekly encrypted database backup (security audit H3). Runs on the Oracle server from
// docufast-backup.timer. For each database URL set, it runs pg_dump, gzips and encrypts the dump
// (AES-256-GCM, key from BACKUP_PASSPHRASE), and uploads it to the private R2 bucket
// docufast-backups, which deletes files after 90 days by itself.
// Settings (in /etc/docufast/print.env): the print database address the server already uses, APP_DATABASE_URL (customer app,
// optional), BACKUP_PASSPHRASE, BACKUP_R2_ACCESS_KEY_ID, BACKUP_R2_SECRET_ACCESS_KEY, R2_ACCOUNT_ID.
// Restore: node scripts/restore-db.mjs <downloaded file> > dump.sql.gz  (see that file).
import { spawn } from 'child_process';
import { createGzip } from 'zlib';
import crypto from 'crypto';
import { AwsClient } from 'aws4fetch';

const env = k => (process.env[k] || '').trim();
const BUCKET = env('BACKUP_R2_BUCKET') || 'docufast-backups';
const need = ['BACKUP_PASSPHRASE', 'BACKUP_R2_ACCESS_KEY_ID', 'BACKUP_R2_SECRET_ACCESS_KEY', 'R2_ACCOUNT_ID'];
const missing = need.filter(k => !env(k));
if (missing.length) { console.error('backup: missing settings:', missing.join(', ')); process.exit(2); }
if (env('BACKUP_PASSPHRASE').length < 16) { console.error('backup: BACKUP_PASSPHRASE must be at least 16 characters'); process.exit(2); }

function dump(url) {
  return new Promise((resolve, reject) => {
    const p = spawn('pg_dump', ['--no-owner', '--no-privileges', '--quote-all-identifiers', url], { stdio: ['ignore', 'pipe', 'pipe'] });
    const gz = createGzip({ level: 9 }); const parts = []; let err = '';
    p.stdout.pipe(gz); gz.on('data', d => parts.push(d));
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => {
      if (code !== 0) return reject(new Error('pg_dump failed: ' + err.split('\n').filter(Boolean).slice(-2).join(' ').replace(/postgres(ql)?:\/\/\S+/g, '[url]')));
      gz.on('end', () => resolve(Buffer.concat(parts))); gz.end();
    });
  });
}
function encrypt(plain) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(env('BACKUP_PASSPHRASE'), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from('DFBK1'), salt, iv, body, c.getAuthTag()]);
}

const aws = new AwsClient({ accessKeyId: env('BACKUP_R2_ACCESS_KEY_ID'), secretAccessKey: env('BACKUP_R2_SECRET_ACCESS_KEY'), service: 's3', region: 'auto' });
const stamp = new Date().toISOString().slice(0, 10);
// The print database: the same address the server itself uses (lib/settings.js databaseUrl), unless
// BACKUP_PRINT_DATABASE_URL gives another one (pg_dump needs a session connection, port 5432).
const printUrl = env('BACKUP_PRINT_DATABASE_URL') || ((env('USE_SUPABASE') === '1' && env('SUPABASE_DB_URL')) ? env('SUPABASE_DB_URL') : (env('DATABASE_URL') || env('POSTGRES_URL')));
const looksLikeUrl = u => /^postgres(ql)?:\/\//.test(u);
const dbs = [['print', printUrl], ['app', env('APP_DATABASE_URL')]].filter(([, u]) => u);
for (const [name, u] of dbs) if (!looksLikeUrl(u)) { console.error(`backup: ${name} database address must start with postgresql:// (check the settings file)`); process.exit(2); }
let failed = 0;
for (const [name, url] of dbs) {
  try {
    const gz = await dump(url);
    const enc = encrypt(gz);
    const key = `${name}/${stamp}-${name}.sql.gz.enc`;
    const r = await aws.fetch(`https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com/${BUCKET}/${key}`, { method: 'PUT', body: enc, headers: { 'content-type': 'application/octet-stream' } });
    if (!r.ok) throw new Error('upload ' + r.status);
    console.log(`backup: ${name} ok, ${(gz.length / 1024).toFixed(0)} KB compressed -> ${BUCKET}/${key}`);
  } catch (e) { failed++; console.error(`backup: ${name} FAILED: ${e.message}`); }
}
if (!dbs.length) { console.error('backup: no database URL set'); process.exit(2); }
process.exit(failed ? 1 : 0);
