// Decrypts a backup made by scripts/backup-db.mjs. Usage, on a computer with the passphrase:
//   BACKUP_PASSPHRASE='…' node scripts/restore-db.mjs 2027-01-04-print.sql.gz.enc > print.sql.gz
//   gunzip print.sql.gz && psql "<NEW database url>" -f print.sql
// Restore into a NEW, empty database first and check it, never straight over the live one.
import fs from 'fs';
import crypto from 'crypto';
const file = process.argv[2];
const pass = process.env.BACKUP_PASSPHRASE || '';
if (!file || !pass) { console.error('usage: BACKUP_PASSPHRASE=… node scripts/restore-db.mjs <file.enc> > out.sql.gz'); process.exit(2); }
const b = fs.readFileSync(file);
if (b.subarray(0, 5).toString() !== 'DFBK1') { console.error('not a DocuFast backup file'); process.exit(2); }
const salt = b.subarray(5, 21), iv = b.subarray(21, 33), tag = b.subarray(b.length - 16), body = b.subarray(33, b.length - 16);
const key = crypto.scryptSync(pass, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAuthTag(tag);
try { process.stdout.write(Buffer.concat([d.update(body), d.final()])); }
catch { console.error('wrong passphrase, or the file is damaged'); process.exit(1); }
