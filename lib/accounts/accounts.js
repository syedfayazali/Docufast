// Business accounts: print now, pay later, with a credit limit.
import { createHash, randomBytes, randomInt } from 'crypto';
import { ensureSchema, query } from '@/lib/core/db';

// ---- Business accounts (monthly billing) ----
const hashAccountCode = c => createHash('sha256').update(String(c).trim().toUpperCase()).digest('hex');

const ACC_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newAccountCode() {
  let c = ''; for (let i = 0; i < 12; i++) c += ACC_ALPHABET[randomInt(ACC_ALPHABET.length)];
  return 'BIZ-' + c.slice(0, 4) + '-' + c.slice(4, 8) + '-' + c.slice(8);
}

export const ACC_BALANCE = `COALESCE((SELECT SUM(amount) FROM jobs j WHERE j.account_id=a.id AND j.status IN ('paid','printed')),0)
  - COALESCE((SELECT SUM(amount) FROM account_payments p WHERE p.account_id=a.id),0)`;

export async function createAccount({ name, contact, creditLimit }) {
  await ensureSchema();
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw new Error('Business name is required');
  const limit = Math.round(Number(creditLimit) * 100);
  if (!(limit >= 0)) throw new Error('Credit limit must be a number');
  const code = newAccountCode();
  const id = 'acc_' + randomBytes(5).toString('hex');
  await query(`INSERT INTO accounts (id,name,contact,code_hash,credit_limit) VALUES ($1,$2,$3,$4,$5)`,
    [id, name, String(contact || '').slice(0, 120) || null, hashAccountCode(code), limit]);
  return { id, name, code };   // the code is shown once; only its hash is stored
}

export async function rotateAccountCode(id) {
  await ensureSchema();
  const code = newAccountCode();
  const r = await query(`UPDATE accounts SET code_hash=$2 WHERE id=$1`, [id, hashAccountCode(code)]);
  return r.rowCount ? code : null;
}

export async function listAccounts() {
  await ensureSchema();
  const { rows } = await query(`SELECT a.id,a.name,a.contact,a.credit_limit,a.active,a.created_at,(${ACC_BALANCE}) AS balance,
    (SELECT COUNT(*) FROM jobs j WHERE j.account_id=a.id AND j.status IN ('paid','printed')) AS jobs
    FROM accounts a ORDER BY a.created_at DESC`);
  return rows.map(r => ({ ...r, balance: parseInt(r.balance), jobs: parseInt(r.jobs) }));
}

export async function updateAccount(id, { active, creditLimit }) {
  await ensureSchema();
  if (typeof active === 'boolean') await query(`UPDATE accounts SET active=$2 WHERE id=$1`, [id, active]);
  if (creditLimit !== undefined) {
    const l = Math.round(Number(creditLimit) * 100);
    if (!(l >= 0)) throw new Error('Credit limit must be a number');
    await query(`UPDATE accounts SET credit_limit=$2 WHERE id=$1`, [id, l]);
  }
}

export async function recordAccountPayment(id, amountRupees, note) {
  await ensureSchema();
  const amt = Math.round(Number(amountRupees) * 100);
  if (!(amt > 0)) throw new Error('Enter an amount greater than zero');
  await query(`INSERT INTO account_payments (account_id,amount,note) VALUES ($1,$2,$3)`, [id, amt, String(note || '').slice(0, 120) || null]);
}

export async function getAccountStatement(id) {
  await ensureSchema();
  const a = (await query(`SELECT a.id,a.name,a.contact,a.credit_limit,a.active,(${ACC_BALANCE}) AS balance FROM accounts a WHERE a.id=$1`, [id])).rows[0];
  if (!a) return null;
  const jobs = (await query(`SELECT code,filename,pages,copies,amount,status,created_at FROM jobs WHERE account_id=$1 AND status IN ('paid','printed') ORDER BY created_at DESC LIMIT 500`, [id])).rows;
  const payments = (await query(`SELECT id,amount,note,created_at FROM account_payments WHERE account_id=$1 ORDER BY created_at DESC LIMIT 200`, [id])).rows;
  return { account: { ...a, balance: parseInt(a.balance) }, jobs, payments };
}

// Customer side: look up by secret code. Returns null for unknown/inactive codes.
export async function lookupAccount(code) {
  await ensureSchema();
  if (!code || String(code).length < 8) return null;
  const a = (await query(`SELECT a.id,a.name,a.credit_limit,a.active,(${ACC_BALANCE}) AS balance FROM accounts a WHERE a.code_hash=$1`, [hashAccountCode(code)])).rows[0];
  if (!a || !a.active) return null;
  const balance = parseInt(a.balance);
  return { id: a.id, name: a.name, creditLimit: a.credit_limit, balance, available: Math.max(0, a.credit_limit - balance) };
}
