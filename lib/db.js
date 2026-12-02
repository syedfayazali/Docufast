import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHash } from 'crypto';
import { Pool } from 'pg';
import { sendWake, sendBroadcast, shopChannel, jobChannel, ownerChannel } from '@/lib/wake';
import { safeEqual } from '@/lib/auth';
import { TRIAL_DAYS } from '@/lib/plans';

let pool;
// Which database to use. Normally DATABASE_URL. During the move to Supabase,
// SUPABASE_DB_URL holds the new connection string and USE_SUPABASE=1 switches
// the whole app over; removing USE_SUPABASE switches straight back (rollback).
function connectionString() {
  if (process.env.USE_SUPABASE === '1' && process.env.SUPABASE_DB_URL) return process.env.SUPABASE_DB_URL;
  return process.env.DATABASE_URL || process.env.POSTGRES_URL;
}
function getPool() {
  if (!pool) {
    const cs = connectionString();
    if (!cs) throw new Error('DATABASE_URL not set. Connect a Postgres database in Vercel Storage tab.');
    // Serverless: every function instance opens its own pool, so keep it small
    // (Supabase's pooler on port 6543 multiplexes these).
    pool = new Pool({ connectionString: cs, ssl: { rejectUnauthorized: false }, max: 3 });
  }
  return pool;
}
async function query(text, params) { return getPool().query(text, params); }
// For small read-only reports outside this file (e.g. the alert job).
export async function dbQuery(text, params) { await ensureSchema(); return query(text, params); }

// Shared (database-backed) rate limit, so it holds across all serverless
// instances. Counts a hit for `key` and returns false once `max` is exceeded
// inside the window. Never blocks real users if the database call itself fails.
// True when this key has already used up `max` hits in its current window (does not add a hit).
export async function rateLimitBlocked(key, max) {
  try {
    await ensureSchema();
    const { rows } = await query(`SELECT hits FROM rate_limits WHERE key=$1 AND reset_at > now()`, [String(key).slice(0, 200)]);
    return !!rows[0] && rows[0].hits > max;
  } catch { return false; }
}
export async function rateLimit(key, max, windowSeconds) {
  try {
    await ensureSchema();
    const { rows } = await query(
      `INSERT INTO rate_limits (key, hits, reset_at) VALUES ($1, 1, now() + ($2 || ' seconds')::interval)
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN rate_limits.reset_at < now() THEN 1 ELSE rate_limits.hits + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at < now() THEN now() + ($2 || ' seconds')::interval ELSE rate_limits.reset_at END
       RETURNING hits`, [String(key).slice(0, 200), String(windowSeconds)]);
    if (Math.random() < 0.02) query(`DELETE FROM rate_limits WHERE reset_at < now() - interval '1 day'`).catch(() => {});
    return rows[0].hits <= max;
  } catch { return true; }
}
// Peek at a counter without adding a hit.
async function rateCount(key) {
  const { rows } = await query(`SELECT hits FROM rate_limits WHERE key=$1 AND reset_at > now()`, [String(key).slice(0, 200)]);
  return rows[0] ? rows[0].hits : 0;
}
export function clientIp(req) {
  return String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
}

let schemaReady = false;
export async function ensureSchema() {
  if (schemaReady) return;
  await query(`
    CREATE TABLE IF NOT EXISTS shops (
      id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
      name        TEXT NOT NULL,
      slug        TEXT NOT NULL UNIQUE,
      city        TEXT,
      address     TEXT,
      api_key     TEXT NOT NULL UNIQUE,
      active      BOOLEAN NOT NULL DEFAULT TRUE,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS printers (
      id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
      shop_id     TEXT NOT NULL REFERENCES shops(id),
      name        TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'offline',
      last_seen   TIMESTAMPTZ,
      jobs_today  INTEGER NOT NULL DEFAULT 0,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS jobs (
      code                TEXT PRIMARY KEY,
      shop_id             TEXT REFERENCES shops(id),
      printer_id          TEXT REFERENCES printers(id),
      filename            TEXT NOT NULL,
      blob_url            TEXT,
      pages               INTEGER NOT NULL,
      copies              INTEGER NOT NULL,
      color_mode          TEXT NOT NULL,
      duplex              BOOLEAN NOT NULL DEFAULT FALSE,
      amount              INTEGER NOT NULL,
      status              TEXT NOT NULL DEFAULT 'pending_payment',
      payment_provider    TEXT NOT NULL,
      razorpay_order_id   TEXT,
      razorpay_payment_id TEXT,
      print_error         TEXT,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
      printed_at          TIMESTAMPTZ
    )
  `);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_id TEXT REFERENCES shops(id)`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS printer_id TEXT REFERENCES printers(id)`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT`);
  // One shop key should only ever be "live" on one physical computer — this
  // pair tracks which machine currently holds the shop's key so a second
  // computer using the same key gets rejected instead of silently racing
  // the first one for the same print jobs.
  // Auto-retry bookkeeping: how many times the agent has failed this job and
  // when, so a transient failure (printer offline, spooler hiccup) retries by
  // itself instead of leaving a paid order stuck until someone presses Retry.
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS print_attempts INTEGER NOT NULL DEFAULT 0`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS failed_at TIMESTAMPTZ`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS bound_machine_id TEXT`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS bound_machine_name TEXT`);
  await query(`CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, slots JSONB NOT NULL DEFAULT '[]'::jsonb,
    fee INTEGER NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT FALSE, sort INTEGER NOT NULL DEFAULT 100)`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS service_id TEXT`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS service_name TEXT`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS service_fee INTEGER`);
  await query(`INSERT INTO services (id,name,slots,fee,active,sort) VALUES ($1,$2,$3::jsonb,0,FALSE,$4) ON CONFLICT (id) DO NOTHING`, ["aadhaar-update", "Aadhaar update", "[{\"label\": \"Existing Aadhaar card\", \"required\": true}, {\"label\": \"Proof document for the update\", \"required\": true}, {\"label\": \"Passport-size photo\", \"required\": false}]", 10]);
  await query(`INSERT INTO services (id,name,slots,fee,active,sort) VALUES ($1,$2,$3::jsonb,0,FALSE,$4) ON CONFLICT (id) DO NOTHING`, ["pan-new", "New PAN card", "[{\"label\": \"Aadhaar card – front\", \"required\": true}, {\"label\": \"Aadhaar card – back\", \"required\": true}, {\"label\": \"Passport-size photo\", \"required\": true}, {\"label\": \"Signature on white paper\", \"required\": true}]", 20]);
  await query(`INSERT INTO services (id,name,slots,fee,active,sort) VALUES ($1,$2,$3::jsonb,0,FALSE,$4) ON CONFLICT (id) DO NOTHING`, ["passport", "Passport application", "[{\"label\": \"Aadhaar card\", \"required\": true}, {\"label\": \"Date-of-birth proof (SSC memo / birth certificate)\", \"required\": true}, {\"label\": \"Address proof\", \"required\": true}, {\"label\": \"Passport-size photo\", \"required\": true}, {\"label\": \"Old passport (if renewing)\", \"required\": false}]", 30]);
  await query(`INSERT INTO services (id,name,slots,fee,active,sort) VALUES ($1,$2,$3::jsonb,0,FALSE,$4) ON CONFLICT (id) DO NOTHING`, ["driving-licence", "Driving licence", "[{\"label\": \"Aadhaar card\", \"required\": true}, {\"label\": \"Age proof\", \"required\": true}, {\"label\": \"Address proof\", \"required\": true}, {\"label\": \"Passport-size photo\", \"required\": true}, {\"label\": \"Signature on white paper\", \"required\": true}, {\"label\": \"Medical certificate (if required)\", \"required\": false}]", 40]);
  await query(`INSERT INTO services (id,name,slots,fee,active,sort) VALUES ($1,$2,$3::jsonb,0,FALSE,$4) ON CONFLICT (id) DO NOTHING`, ["voter-id", "Voter ID", "[{\"label\": \"Aadhaar card\", \"required\": true}, {\"label\": \"Age proof\", \"required\": true}, {\"label\": \"Address proof\", \"required\": true}, {\"label\": \"Passport-size photo\", \"required\": true}]", 50]);
  // Built-in print tools (not checklists): the owner sets a fee and can switch each on/off.
  for (const [tid, tname, tsort] of [['tool-passport-photo', 'Passport photo sheet', 110], ['tool-idcard', 'ID card copy', 120], ['tool-passport-copy', 'Passport copy', 130], ['tool-photo-collage', 'Photo collage sheet', 140]]) {
    await query(`INSERT INTO services (id,name,slots,fee,active,sort) VALUES ($1,$2,'[]'::jsonb,0,TRUE,$3) ON CONFLICT (id) DO NOTHING`, [tid, tname, tsort]);
  }
  await query(`CREATE TABLE IF NOT EXISTS coupons (
    code TEXT PRIMARY KEY, kind TEXT NOT NULL, value INTEGER NOT NULL, min_order INTEGER NOT NULL DEFAULT 0,
    max_uses INTEGER, used_count INTEGER NOT NULL DEFAULT 0, valid_until TIMESTAMPTZ,
    active BOOLEAN NOT NULL DEFAULT TRUE, note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS shop_leads (
    id BIGSERIAL PRIMARY KEY, shop_name TEXT NOT NULL, owner_name TEXT NOT NULL, phone TEXT NOT NULL,
    email TEXT, city TEXT, printers INTEGER NOT NULL DEFAULT 1, plan TEXT NOT NULL, note TEXT,
    status TEXT NOT NULL DEFAULT 'new', created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await query(`CREATE INDEX IF NOT EXISTS shop_leads_phone_idx ON shop_leads (phone, created_at)`);
  await query(`ALTER TABLE shop_leads ENABLE ROW LEVEL SECURITY`); // never readable through the public API key
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS coupon_code TEXT`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS discount INTEGER`);
  await query(`ALTER TABLE printers ADD COLUMN IF NOT EXISTS printer_state TEXT`);
  await query(`ALTER TABLE printers ADD COLUMN IF NOT EXISTS printer_state_since TIMESTAMPTZ`);
  await query(`ALTER TABLE printers ADD COLUMN IF NOT EXISTS push_state TEXT`);
  await query(`ALTER TABLE printers ADD COLUMN IF NOT EXISTS push_reason TEXT`);
  await query(`ALTER TABLE printers ADD COLUMN IF NOT EXISTS push_changed_at TIMESTAMPTZ`);
  await query(`ALTER TABLE printers ADD COLUMN IF NOT EXISTS agent_version TEXT`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS refund_id TEXT`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS refund_amount INTEGER`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS prices JSONB`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS retention_minutes INTEGER`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS staff_pin_hash TEXT`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS pin_fail_count INTEGER NOT NULL DEFAULT 0`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ`);
  // Single row holding the owner's own password (hashed) and the login lockout.
  await query(`
    CREATE TABLE IF NOT EXISTS owner_auth (
      id            INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      password_hash TEXT,
      fail_count    INTEGER NOT NULL DEFAULT 0,
      locked_until  TIMESTAMPTZ,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  // ---- Audit + privacy (DPDP) ----
  // Every status change of a job: who/what did it and when. Feeds the
  // customer status page history and the owner audit view.
  await query(`
    CREATE TABLE IF NOT EXISTS job_status_history (
      id          BIGSERIAL PRIMARY KEY,
      job_code    TEXT NOT NULL,
      status      TEXT NOT NULL,
      actor       TEXT NOT NULL DEFAULT 'system',
      note        TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  await query(`CREATE INDEX IF NOT EXISTS job_status_history_code_idx ON job_status_history (job_code, created_at)`);
  // Who opened which customer file, and when (agent downloads).
  await query(`
    CREATE TABLE IF NOT EXISTS file_access_log (
      id          BIGSERIAL PRIMARY KEY,
      job_code    TEXT NOT NULL,
      shop_id     TEXT,
      actor       TEXT NOT NULL DEFAULT 'agent',
      outcome     TEXT NOT NULL,
      ip          TEXT,
      user_agent  TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  await query(`CREATE INDEX IF NOT EXISTS file_access_log_code_idx ON file_access_log (job_code, created_at)`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS delete_token_hash TEXT`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`);
  // Row-level security ON for every table, with no policies. On Supabase the
  // public schema is reachable through the REST API with the (public) anon
  // key; RLS with no policy makes these tables deny-all there. The app itself
  // connects as the table owner / postgres role, which bypasses RLS, so
  // nothing changes for it. Idempotent. (owner_auth holds the owner password
  // hash and was found exposed before this was added.)
  // Session 9: business accounts (monthly billing) and partner-shop payouts.
  await query(`CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, contact TEXT, code_hash TEXT NOT NULL UNIQUE,
    credit_limit INTEGER NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS account_payments (
    id SERIAL PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), amount INTEGER NOT NULL,
    note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS account_id TEXT REFERENCES accounts(id)`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS plan TEXT`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS plan_until TIMESTAMPTZ`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS plan_trial BOOLEAN NOT NULL DEFAULT FALSE`);
  await query(`CREATE TABLE IF NOT EXISTS shop_payments (
    id SERIAL PRIMARY KEY, shop_id TEXT NOT NULL, plan TEXT NOT NULL, months INTEGER NOT NULL,
    amount INTEGER NOT NULL, note TEXT, paid_until TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await query(`ALTER TABLE shop_payments ENABLE ROW LEVEL SECURITY`);
  await query(`CREATE TABLE IF NOT EXISTS plan_orders (
    order_id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, plan TEXT NOT NULL, months INTEGER NOT NULL, amount INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'created', payment_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await query(`ALTER TABLE plan_orders ENABLE ROW LEVEL SECURITY`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS rzp_sub_id TEXT`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS sub_status TEXT`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS sub_term TEXT`);
  await query(`ALTER TABLE shop_payments ADD COLUMN IF NOT EXISTS payment_id TEXT`);
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS shop_payments_payment_id_uq ON shop_payments (payment_id) WHERE payment_id IS NOT NULL`);
  await query(`ALTER TABLE plan_orders ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'order'`);
  await query(`CREATE TABLE IF NOT EXISTS rzp_plans (key TEXT PRIMARY KEY, plan_id TEXT NOT NULL)`);
  await query(`CREATE TABLE IF NOT EXISTS plan_signups (
    order_id TEXT PRIMARY KEY, shop_name TEXT NOT NULL, owner_name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT, city TEXT,
    plan TEXT NOT NULL, months INTEGER NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'created',
    payment_id TEXT, shop_id TEXT, shop_code TEXT, agent_key TEXT, pin_once TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await query(`ALTER TABLE plan_signups ADD COLUMN IF NOT EXISTS trial BOOLEAN NOT NULL DEFAULT FALSE`);
  await query(`ALTER TABLE plan_signups ENABLE ROW LEVEL SECURITY`);
  await query(`CREATE TABLE IF NOT EXISTS shop_machines (shop_id TEXT NOT NULL, machine_id TEXT NOT NULL, name TEXT, last_seen TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (shop_id, machine_id))`);
  await query(`ALTER TABLE shop_machines ENABLE ROW LEVEL SECURITY`);
  await query(`CREATE TABLE IF NOT EXISTS app_users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, shop_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS app_otps (email TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)`);
  await query(`CREATE TABLE IF NOT EXISTS app_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, machine_id TEXT NOT NULL, machine_name TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now(), revoked BOOLEAN NOT NULL DEFAULT FALSE)`);
  await query(`ALTER TABLE plan_signups ADD COLUMN IF NOT EXISTS user_id TEXT`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS acct_type TEXT`);
  for (const t of ['app_users', 'app_otps', 'app_sessions']) await query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
  await query(`CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, hits INTEGER NOT NULL, reset_at TIMESTAMPTZ NOT NULL)`);
  await query(`ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY`);
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS exact_size BOOLEAN NOT NULL DEFAULT FALSE`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS partner_name TEXT`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS partner_share_pct NUMERIC(5,2)`);
  await query(`CREATE TABLE IF NOT EXISTS payouts (
    id SERIAL PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shops(id), amount INTEGER NOT NULL,
    note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  // Weekly manual payouts: DocuFast collects online payments and pays each shop by UPI.
  // Rates are per shop so founding partners can get a lower commission.
  for (const col of ['payouts_on BOOLEAN', 'payouts_from TIMESTAMPTZ', 'payout_upi TEXT', 'payout_name TEXT', 'payout_upi_changed_at TIMESTAMPTZ',
    'payout_comm_pct NUMERIC(5,2) NOT NULL DEFAULT 5', 'payout_comm_cap INTEGER NOT NULL DEFAULT 1000', 'payout_fee_pct NUMERIC(5,2) NOT NULL DEFAULT 2']) {
    await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS ${col}`);
  }
  // Shops that were already partner shops keep receiving payouts, counted from the start.
  await query(`UPDATE shops SET payouts_on = (partner_share_pct IS NOT NULL), payouts_from = CASE WHEN partner_share_pct IS NOT NULL THEN created_at END WHERE payouts_on IS NULL`);
  // Shop branding: the shop's own logo (small square image) and a version for cache busting.
  await query(`CREATE TABLE IF NOT EXISTS shop_logos (shop_id TEXT PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE, data BYTEA NOT NULL, mime TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await query(`ALTER TABLE shop_logos ENABLE ROW LEVEL SECURITY`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS logo_ver INTEGER`);
  await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS name_changed_at TIMESTAMPTZ`);
  // Pay at counter: the order waits on hold and prints only when the customer reaches the shop.
  for (const col of ['counter_on BOOLEAN NOT NULL DEFAULT TRUE', 'counter_max INTEGER NOT NULL DEFAULT 20000', 'counter_auto INTEGER NOT NULL DEFAULT 0',
    'payout_counter_pct NUMERIC(5,2) NOT NULL DEFAULT 5']) {
    await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS ${col}`);
  }
  await query(`ALTER TABLE payouts ADD COLUMN IF NOT EXISTS utr TEXT`);
  await query(`ALTER TABLE payouts ADD COLUMN IF NOT EXISTS upi TEXT`);
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS payouts_utr_uq ON payouts (utr) WHERE utr IS NOT NULL`);
  // Set when the shop hands a printed order to the customer (they enter the order code).
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS collected_at TIMESTAMPTZ`);
  // Orders placed from the DocuFast India app carry the user's private app reference (see lib/local.js)
  await query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS app_ref TEXT`);
  await query(`CREATE INDEX IF NOT EXISTS jobs_app_ref ON jobs (app_ref, created_at DESC) WHERE app_ref IS NOT NULL`);
  // "Print near you" listing (see lib/local.js)
  for (const col of ['lat DOUBLE PRECISION', 'lng DOUBLE PRECISION', 'area TEXT', 'open_time TEXT', 'close_time TEXT', 'phone TEXT', 'listed BOOLEAN NOT NULL DEFAULT FALSE']) {
    await query(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS ${col}`);
  }
  for (const t of ['shops', 'printers', 'jobs', 'services', 'owner_auth', 'job_status_history', 'file_access_log', 'coupons', 'accounts', 'account_payments', 'payouts', 'shop_payments', 'plan_orders', 'plan_signups', 'shop_machines', 'app_users', 'app_otps', 'app_sessions', 'rate_limits', 'rzp_plans']) {
    await query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
  }
  schemaReady = true;
}

// ---- Status history + file access log helpers (never throw: auditing must
// not be able to break a payment or a print) ----
export async function logStatus(code, status, actor = 'system', note = null) {
  try {
    await ensureSchema();
    await query(
      `INSERT INTO job_status_history (job_code, status, actor, note) VALUES ($1,$2,$3,$4)`,
      [code, status, String(actor).slice(0, 60), note ? String(note).slice(0, 300) : null]
    );
  } catch (err) { console.warn('logStatus failed:', err.message); }
  // Push: open shop boards, the owner dashboard and the customer's status page
  // refresh right away instead of polling. (Creation itself is not news.)
  if (status !== 'pending_payment') await notifyJob(code);
}

// Fire the three "something changed" pings in parallel. Never throws.
export async function notifyJob(code) {
  try {
    const { rows } = await query(`SELECT s.api_key FROM jobs j LEFT JOIN shops s ON s.id = j.shop_id WHERE j.code = $1`, [code]);
    const pings = [sendBroadcast(jobChannel(code), 'update'), sendBroadcast(ownerChannel(), 'update')];
    if (rows[0]?.api_key) pings.push(sendBroadcast(shopChannel(rows[0].api_key), 'update'));
    await Promise.all(pings);
  } catch (err) { console.warn('notifyJob failed:', err.message); }
}
export async function getJobHistory(code) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT status, actor, note, created_at FROM job_status_history WHERE job_code=$1 ORDER BY created_at ASC, id ASC`,
    [code]
  );
  return rows;
}
export async function logFileAccess({ code, shopId = null, actor = 'agent', outcome, ip = null, userAgent = null }) {
  try {
    await ensureSchema();
    await query(
      `INSERT INTO file_access_log (job_code, shop_id, actor, outcome, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6)`,
      [code, shopId, actor, outcome, ip ? String(ip).slice(0, 100) : null, userAgent ? String(userAgent).slice(0, 200) : null]
    );
  } catch (err) { console.warn('logFileAccess failed:', err.message); }
}
export async function getFileAccessLog(code) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT actor, shop_id, outcome, ip, created_at FROM file_access_log WHERE job_code=$1 ORDER BY created_at ASC, id ASC`,
    [code]
  );
  return rows;
}

export function publicView(job) {
  return {
    code: job.code,
    shopId: job.shop_id,
    printerId: job.printer_id,
    filename: job.filename,
    pages: job.pages,
    copies: job.copies,
    colorMode: job.color_mode,
    duplex: job.duplex,
    amount: job.amount,
    status: job.status,
    printError: job.print_error || null,
    printAttempts: job.print_attempts || 0,
    serviceName: job.service_name || null,
    createdAt: job.created_at,
    printedAt: job.printed_at,
    collectedAt: job.collected_at || null,
    payAtCounter: job.payment_provider === 'counter',
    isTest: job.payment_provider === 'test',
  };
}

// ---- Jobs ----
export async function createJob(job) {
  await ensureSchema();
  await query(
    `INSERT INTO jobs (code,shop_id,filename,blob_url,pages,copies,color_mode,duplex,amount,status,payment_provider,razorpay_order_id,service_id,service_name,service_fee,coupon_code,discount,consent_at,delete_token_hash,account_id,exact_size)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [job.code, job.shopId || null, job.filename, job.blobUrl, job.pages, job.copies,
     job.colorMode, job.duplex, job.amount, job.status, job.paymentProvider, job.razorpayOrderId || null,
     job.serviceId || null, job.serviceName || null, job.serviceFee || null,
     job.couponCode || null, job.discount || null,
     job.consent ? new Date() : null, job.deleteTokenHash || null, job.accountId || null, !!job.exactSize]
  );
  if (job.appRef) await query(`UPDATE jobs SET app_ref=$2 WHERE code=$1`, [job.code, job.appRef]);
  await logStatus(job.code, job.status, 'customer', job.consent ? 'consent given' : null);
}
// Business-account order: the credit check and the insert happen under a lock
// per account, so simultaneous orders can never push it past its limit.
// -> { ok:true } | { over:true }
export async function createAccountJob(job, accountId) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['acct:' + accountId]);
    const { rows } = await client.query(`SELECT a.credit_limit, (${ACC_BALANCE}) AS balance FROM accounts a WHERE a.id=$1 AND a.active`, [accountId]);
    if (!rows[0] || job.amount > Math.max(0, rows[0].credit_limit - parseInt(rows[0].balance))) {
      await client.query('ROLLBACK');
      return { over: true };
    }
    await client.query(
      `INSERT INTO jobs (code,shop_id,filename,blob_url,pages,copies,color_mode,duplex,amount,status,payment_provider,razorpay_payment_id,service_id,service_name,service_fee,coupon_code,discount,consent_at,delete_token_hash,account_id,exact_size)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'paid','account',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [job.code, job.shopId || null, job.filename, job.blobUrl, job.pages, job.copies, job.colorMode, job.duplex, job.amount,
       'account:' + accountId, job.serviceId || null, job.serviceName || null, job.serviceFee || null, job.couponCode || null, job.discount || null,
       job.consent ? new Date() : null, job.deleteTokenHash || null, accountId, !!job.exactSize]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { client.release(); }
  if (job.appRef) await query(`UPDATE jobs SET app_ref=$2 WHERE code=$1`, [job.code, job.appRef]);
  await logStatus(job.code, 'paid', 'account', job.consent ? 'consent given' : null);
  await query(`UPDATE coupons SET used_count = used_count + 1 WHERE code = $1`, [job.couponCode]).catch(() => {});
  await wakeShopForJob(job.code);
  return { ok: true };
}
export async function getJob(code) {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM jobs WHERE code=$1', [code]);
  return rows[0] || null;
}
export async function getJobByRazorpayOrder(razorpayOrderId) {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM jobs WHERE razorpay_order_id=$1', [razorpayOrderId]);
  return rows[0] || null;
}
// Every job paid by one Razorpay order (a multi-file order has several).
export async function listJobsByRazorpayOrder(razorpayOrderId) {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM jobs WHERE razorpay_order_id=$1 ORDER BY created_at, code', [razorpayOrderId]);
  return rows;
}
export async function markPaid(code, razorpayPaymentId) {
  await ensureSchema();
  const r = await query(
    `UPDATE jobs SET status='paid',razorpay_payment_id=$1,
       payment_provider = CASE WHEN status='on_hold' THEN 'razorpay' ELSE payment_provider END
     WHERE code=$2 AND status IN ('pending_payment','on_hold')`,
    [razorpayPaymentId, code]
  );
  if (r.rowCount > 0) {
    await logStatus(code, 'paid', 'payment');
    // A coupon counts as used once the order is actually paid.
    await query(`UPDATE coupons SET used_count = used_count + 1 WHERE code = (SELECT coupon_code FROM jobs WHERE code=$1)`, [code]).catch(() => {});
    await wakeShopForJob(code);
  }
}

// Tell the job's shop agent to check for work right now (push). Never throws.
export async function wakeShopForJob(code) {
  try {
    const { rows } = await query(
      `SELECT s.api_key FROM jobs j JOIN shops s ON s.id = j.shop_id WHERE j.code = $1`,
      [code]
    );
    if (rows[0]?.api_key) await sendWake(rows[0].api_key);
  } catch (err) {
    console.warn('wakeShopForJob failed:', err.message);
  }
}
// ---- Pay at counter ----
// The customer chose to pay at the shop. Their order was created like any other (with a
// Razorpay order, so they can still pay online later); here it moves to 'on_hold', which the
// shop PC never prints. Proof of ownership: the secret token given when the order was made.
// codes: one order, or every file of one multi-file order.
export async function holdForCounter(codes, tokens) {
  await ensureSchema();
  const list = [...new Set((codes || []).map(c => String(c || '').trim().toUpperCase()))].filter(Boolean).slice(0, 20);
  if (!list.length) return { ok: false, error: 'Missing order code' };
  const { rows: jobs } = await query(`SELECT j.*, s.counter_on, s.counter_max, s.counter_auto FROM jobs j LEFT JOIN shops s ON s.id = j.shop_id WHERE j.code = ANY($1)`, [list]);
  if (jobs.length !== list.length) return { ok: false, error: 'Order not found' };
  for (const j of jobs) {
    if (!canDeleteJob(j, { token: (tokens || {})[j.code] })) return { ok: false, error: 'This order was made on another device' };
    if (j.status !== 'pending_payment') return { ok: false, error: `Order ${j.code} is already ${j.status}` };
    if (!j.shop_id || !j.counter_on) return { ok: false, error: 'This shop takes online payment only' };
    if (j.account_id) return { ok: false, error: 'Business account orders are billed to the account' };
  }
  if (new Set(jobs.map(j => j.shop_id)).size !== 1) return { ok: false, error: 'All files must be for one shop' };
  const total = jobs.reduce((a, j) => a + j.amount, 0), max = jobs[0].counter_max;
  if (total > max) return { ok: false, error: `Pay at counter is for orders up to ₹${max / 100}. Please pay online for this one.` };
  const ref = jobs[0].razorpay_order_id || jobs[0].code;
  const dl = await query(`SELECT 1 FROM deliveries WHERE order_ref=$1 AND status <> 'cancelled' LIMIT 1`, [ref]).catch(() => ({ rows: [] }));
  if (dl.rows[0]) return { ok: false, error: 'Home delivery needs online payment' };
  // Small orders the shop is happy to print straight away (its own setting; 0 = never).
  const auto = jobs[0].counter_auto > 0 && total <= jobs[0].counter_auto;
  const upd = await query(
    `UPDATE jobs SET status = $2, payment_provider = 'counter', razorpay_payment_id = CASE WHEN $2 = 'paid' THEN 'counter' ELSE NULL END
     WHERE code = ANY($1) AND status = 'pending_payment' RETURNING code`, [list, auto ? 'paid' : 'on_hold']);
  for (const r of upd.rows) await logStatus(r.code, auto ? 'paid' : 'on_hold', 'customer', auto ? 'pay at counter (prints now)' : 'pay at counter');
  if (auto) await wakeShopForJob(list[0]);
  return { ok: true, autoPrint: auto, jobs: (await query(`SELECT * FROM jobs WHERE code = ANY($1) ORDER BY created_at, code`, [list])).rows };
}

// The customer is at the counter: print their on-hold order (all files of it) now.
export async function releaseCounterJob(shopId, rawCode) {
  await ensureSchema();
  const code = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  const { rows } = await query(`SELECT code, razorpay_order_id, status FROM jobs WHERE code=$1 AND shop_id=$2`, [code, shopId]);
  const j = rows[0];
  if (!j || j.status !== 'on_hold') return { ok: false };
  const upd = await query(
    `UPDATE jobs SET status='paid', razorpay_payment_id='counter' WHERE shop_id=$1 AND status='on_hold'
       AND (code=$2 OR ($3::text IS NOT NULL AND razorpay_order_id=$3)) RETURNING code, filename, amount`,
    [shopId, code, j.razorpay_order_id || null]);
  for (const r of upd.rows) await logStatus(r.code, 'paid', 'shop', 'customer at counter');
  await wakeShopForJob(code);
  return { ok: true, released: true, files: upd.rows, amount: upd.rows.reduce((a, r) => a + r.amount, 0) };
}

export async function markPrinted(code) {
  await ensureSchema();
  const job = await getJob(code);
  await query(
    `UPDATE jobs SET status='printed',print_error=NULL,printed_at=now() WHERE code=$1`,
    [code]
  );
  if (job?.printer_id) {
    await query(
      `UPDATE printers SET jobs_today = jobs_today + 1 WHERE id = $1`,
      [job.printer_id]
    );
  }
  await logStatus(code, 'printed', job?.printer_id ? 'agent' : 'system');
  return job;
}
export async function markPrintFailed(code, errorMsg) {
  await ensureSchema();
  await query('UPDATE jobs SET print_error=$1, print_attempts=print_attempts+1, failed_at=now() WHERE code=$2', [errorMsg, code]);
  await logStatus(code, 'print_failed', 'agent', errorMsg);
}
export async function retryPrint(code) {
  await ensureSchema();
  await query(`UPDATE jobs SET print_error=NULL, print_attempts=0, failed_at=NULL WHERE code=$1 AND status='paid'`, [code]);
  await logStatus(code, 'retry', 'shop');
  await wakeShopForJob(code);
}

// Two real cleanup cases the app previously never handled:
//   1. A customer uploads a file, then abandons checkout — the file sits
//      in Blob storage forever (uploaded before payment even happens),
//      accumulating storage cost and holding onto a document (possibly an
//      ID proof, certificate, etc.) nobody ever paid for or printed.
//   2. A job's print permanently fails and is never retried successfully —
//      the file used to only get deleted on the SUCCESS path in
//      /api/agent/[code]/result, never on failure.
// Both return the rows so the cron job can delete the actual Blob files
// (deletion is an external API call, so it belongs in the route, not here).
export async function findAbandonedJobs(olderThanHours = 2) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT code, blob_url FROM jobs
     WHERE blob_url IS NOT NULL AND (
       (status='pending_payment' AND created_at < now() - ($1 || ' hours')::interval)
       OR (status='on_hold' AND created_at < now() - interval '24 hours'))`,
    [olderThanHours]
  );
  return rows;
}
export async function findStaleFailedJobs(olderThanHours = 48) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT code, blob_url FROM jobs
     WHERE status='paid' AND print_error IS NOT NULL AND blob_url IS NOT NULL
       AND created_at < now() - ($1 || ' hours')::interval`,
    [olderThanHours]
  );
  return rows;
}
export async function markJobExpired(code) {
  await ensureSchema();
  await query(`UPDATE jobs SET status='expired', blob_url=NULL WHERE code=$1`, [code]);
  await logStatus(code, 'expired', 'cleanup');
}
export async function clearJobBlob(code) {
  await ensureSchema();
  await query(`UPDATE jobs SET blob_url=NULL WHERE code=$1`, [code]);
}

// Jobs paid but sitting unprinted far longer than a normal print takes —
// almost always means the shop's agent is offline or crashed, and
// previously nothing surfaced this anywhere until a customer complained.
export async function countStuckJobsByShop(olderThanMinutes = 15) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT shop_id, COUNT(*) as count FROM jobs
     WHERE status='paid' AND print_error IS NULL
       AND created_at < now() - ($1 || ' minutes')::interval
     GROUP BY shop_id`,
    [olderThanMinutes]
  );
  const map = {};
  for (const r of rows) map[r.shop_id] = parseInt(r.count, 10);
  return map;
}
export async function assignPrinter(code, printerId) {
  await ensureSchema();
  await query(`UPDATE jobs SET printer_id=$1 WHERE code=$2`, [printerId, code]);
}
// Only jobs with NO print_error are handed to an agent. Previously a failed
// job (print_error set) stayed 'paid' with a blob and was returned on every
// poll, so a printer that mis-printed would re-print the same file every
// 10 seconds until someone noticed. A failed job now waits until the shop
// presses Retry (retryPrint clears print_error).
export const MAX_PRINT_ATTEMPTS = 3;
export const RETRY_AFTER_SECONDS = 45;
export const REPRINT_WINDOW_MINUTES = 30;

// A paid job is offered to the agent when it has never failed, OR it failed
// fewer than MAX_PRINT_ATTEMPTS times and the last failure was long enough
// ago. After that it waits for a human (Retry / Reprint) and shows as failed.
export async function listPendingPrintJobs(shopId) {
  await ensureSchema();
  const retryable = `(print_error IS NULL OR (print_attempts < ${MAX_PRINT_ATTEMPTS} AND failed_at < now() - interval '${RETRY_AFTER_SECONDS} seconds'))`;
  const { rows } = shopId
    ? await query(
        `SELECT * FROM jobs WHERE status='paid' AND payment_provider <> 'test' AND blob_url IS NOT NULL AND ${retryable} AND shop_id=$1 ORDER BY created_at ASC LIMIT 20`,
        [shopId]
      )
    : await query(
        `SELECT * FROM jobs WHERE status='paid' AND payment_provider <> 'test' AND blob_url IS NOT NULL AND ${retryable} ORDER BY created_at ASC LIMIT 20`
      );
  return rows;
}

// Put an already-printed job back in the queue (bad print, paper jam, wrong
// printer). Only possible while the file is still kept (REPRINT_WINDOW).
export async function reprintJob(code) {
  await ensureSchema();
  const { rowCount } = await query(
    `UPDATE jobs SET status='paid', print_error=NULL, print_attempts=0, failed_at=NULL, printed_at=NULL
     WHERE code=$1 AND status='printed' AND blob_url IS NOT NULL
       AND printed_at > now() - (COALESCE((SELECT retention_minutes FROM shops WHERE id=jobs.shop_id), $2::INT) || ' minutes')::interval`,
    [code, REPRINT_WINDOW_MINUTES]
  );
  if (rowCount > 0) { await logStatus(code, 'reprint', 'shop'); await wakeShopForJob(code); }
  return rowCount > 0;
}

// Printed files are kept only for the reprint window, then removed.
export async function findExpiredPrintedBlobs(shopId = null) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT code, blob_url FROM jobs
     WHERE status='printed' AND blob_url IS NOT NULL
       AND printed_at < now() - (COALESCE((SELECT retention_minutes FROM shops WHERE id=jobs.shop_id), $1::INT) || ' minutes')::interval
       AND ($2::TEXT IS NULL OR shop_id=$2)
     LIMIT 20`,
    [REPRINT_WINDOW_MINUTES, shopId]
  );
  return rows;
}

// Which shop does a link-less ("no ?shop=") job belong to? Only answerable
// when it's unambiguous: exactly one active shop, OR several shops exist but
// exactly one of them has a live agent (printer seen in the last 6 minutes).
// The second case matters once test/extra shops have been added: without it
// every job from a link without ?shop= sat at shop_id NULL, showing the
// customer "paid - printing soon" forever while no agent ever saw it.
export async function getOnlyActiveShop() {
  await ensureSchema();
  const { rows } = await query(`SELECT * FROM shops WHERE active=true LIMIT 2`);
  if (rows.length === 1) return rows[0];
  const online = await query(
    `SELECT s.* FROM shops s
     WHERE s.active=true AND EXISTS (
       SELECT 1 FROM printers p WHERE p.shop_id=s.id AND p.last_seen > now() - interval '6 minutes')
     LIMIT 2`
  );
  return online.rows.length === 1 ? online.rows[0] : null;
}
export async function claimUnassignedJobs(shopId) {
  await ensureSchema();
  const only = await getOnlyActiveShop();
  if (!only || only.id !== shopId) return 0;
  const { rowCount } = await query(
    `UPDATE jobs SET shop_id=$1 WHERE shop_id IS NULL AND status IN ('paid','pending_payment')`,
    [shopId]
  );
  return rowCount;
}
// Razorpay orders created for this shop in the last hour that are still
// unpaid in our DB — candidates for the payment reconcile in pending.js
// (covers a customer who paid then closed the tab AND a missed webhook).
export async function listRecentUnpaidRazorpayJobs(shopId, minutes = 60) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT code, razorpay_order_id FROM jobs
     WHERE status='pending_payment' AND razorpay_order_id IS NOT NULL
       AND (shop_id=$1 OR shop_id IS NULL)
       AND created_at > now() - ($2 || ' minutes')::interval
     ORDER BY created_at ASC LIMIT 10`,
    [shopId, minutes]
  );
  return rows;
}
// Cron version of the reconcile list: every shop, last 24 hours.
export async function listUnpaidRazorpayJobsAll(hours = 24) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT code, razorpay_order_id FROM jobs
     WHERE status='pending_payment' AND razorpay_order_id IS NOT NULL
       AND created_at > now() - ($1 || ' hours')::interval
     ORDER BY created_at ASC LIMIT 200`,
    [hours]
  );
  return rows;
}
export async function listRecentJobs({ shopId, limit = 100 } = {}) {
  await ensureSchema();
  const { rows } = shopId
    ? await query(`SELECT * FROM jobs WHERE shop_id=$1 ORDER BY created_at DESC LIMIT $2`, [shopId, limit])
    : await query(`SELECT * FROM jobs ORDER BY created_at DESC LIMIT $1`, [limit]);
  return rows;
}

// ---- Shops ----
export async function createShop({ name, slug, city, address }) {
  await ensureSchema();
  const apiKey = Array.from(crypto.getRandomValues(new Uint8Array(24)))
    .map(b => b.toString(16).padStart(2, '0')).join('');
  const { rows } = await query(
    `INSERT INTO shops (name,slug,city,address,api_key) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [name, slug, city || null, address || null, apiKey]
  );
  return rows[0];
}
export async function getShopByApiKey(apiKey) {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM shops WHERE api_key=$1 AND active=true', [apiKey]);
  return rows[0] || null;
}
export async function getShopBySlug(slug) {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM shops WHERE slug=$1', [slug]);
  return rows[0] || null;
}
export async function listShops() {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM shops ORDER BY created_at ASC');
  return rows;
}
export async function toggleShop(id, active) {
  await ensureSchema();
  await query('UPDATE shops SET active=$1 WHERE id=$2', [active, id]);
}

// "Verified" means the DocuFast team has checked this shop in person. It is set by
// hand from the owner dashboard, never automatically.
export async function setShopVerified(id, verified) {
  await ensureSchema();
  const { rows } = await query(`UPDATE shops SET verified_at = CASE WHEN $1 THEN COALESCE(verified_at, now()) ELSE NULL END WHERE id=$2 RETURNING id, verified_at`, [!!verified, id]);
  return rows[0] || null;
}

// What a customer may see about a shop: the badge, and whether its printer cannot print right now.
export async function getShopPublicStatus(shop) {
  if (!shop) return { verified: false, printerProblem: null };
  let printerProblem = null;
  try { printerProblem = await shopPrinterProblem(shop.id); } catch { /* never block the page on this */ }
  return { verified: !!shop.verified_at, printerProblem };
}

// ---- Shop analytics (one shop only) ----
// Orders = paid or printed jobs, counted on the day and hour they were created, in India time.
// Revenue counts only printed jobs (money the shop actually earned); refunded jobs are left out.
export async function getShopAnalytics(shopId, days = 30) {
  await ensureSchema();
  days = Math.min(180, Math.max(7, parseInt(days, 10) || 30));
  const span = String(days);
  const [daily, hours, weekdays, mix, prev] = await Promise.all([
    query(`SELECT (created_at ${IST})::date AS d, COUNT(*) AS orders,
                  COALESCE(SUM(amount) FILTER (WHERE status='printed'),0) AS revenue,
                  COALESCE(SUM(pages*copies) FILTER (WHERE status='printed'),0) AS pages
           FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed') AND created_at >= now() - ($2 || ' days')::interval
           GROUP BY 1 ORDER BY 1`, [shopId, span]),
    query(`SELECT EXTRACT(hour FROM created_at ${IST})::int AS h, COUNT(*) AS c
           FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed') AND created_at >= now() - ($2 || ' days')::interval GROUP BY 1`, [shopId, span]),
    query(`SELECT EXTRACT(dow FROM created_at ${IST})::int AS w, COUNT(*) AS c
           FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed') AND created_at >= now() - ($2 || ' days')::interval GROUP BY 1`, [shopId, span]),
    query(`SELECT COUNT(*) FILTER (WHERE color_mode='color') AS color, COUNT(*) FILTER (WHERE color_mode<>'color' OR color_mode IS NULL) AS bw,
                  COUNT(*) FILTER (WHERE duplex) AS duplex, COUNT(*) AS orders,
                  COALESCE(SUM(amount) FILTER (WHERE status='printed'),0) AS revenue,
                  COUNT(*) FILTER (WHERE status='printed') AS printed,
                  COALESCE(SUM(pages*copies) FILTER (WHERE status='printed'),0) AS pages
           FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed') AND created_at >= now() - ($2 || ' days')::interval`, [shopId, span]),
    query(`SELECT COUNT(*) AS orders, COALESCE(SUM(amount) FILTER (WHERE status='printed'),0) AS revenue
           FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed')
             AND created_at >= now() - ($2 || ' days')::interval * 2 AND created_at < now() - ($2 || ' days')::interval`, [shopId, span]),
  ]);
  const hourly = Array(24).fill(0); hours.rows.forEach(r => { hourly[r.h] = parseInt(r.c); });
  const weekday = Array(7).fill(0); weekdays.rows.forEach(r => { weekday[r.w] = parseInt(r.c); });
  const m = mix.rows[0] || {};
  const orders = parseInt(m.orders) || 0, printed = parseInt(m.printed) || 0, revenue = parseInt(m.revenue) || 0;
  const peakHour = orders ? hourly.indexOf(Math.max(...hourly)) : null;
  const peakDay = orders ? weekday.indexOf(Math.max(...weekday)) : null;
  return {
    days, orders, printed, revenue, pages: parseInt(m.pages) || 0,
    avgOrder: printed ? Math.round(revenue / printed) : 0,
    colorOrders: parseInt(m.color) || 0, bwOrders: parseInt(m.bw) || 0, duplexOrders: parseInt(m.duplex) || 0,
    hourly, weekday, peakHour, peakDay,
    previous: { orders: parseInt(prev.rows[0]?.orders) || 0, revenue: parseInt(prev.rows[0]?.revenue) || 0 },
    daily: daily.rows.map(r => ({ d: typeof r.d === 'string' ? r.d : new Date(r.d).toISOString().slice(0, 10), orders: parseInt(r.orders), revenue: parseInt(r.revenue), pages: parseInt(r.pages) })),
  };
}

// Atomically claims a shop's key for a specific machine, OR confirms it's
// still the same machine that already holds it. The WHERE clause is what
// makes this safe against two computers racing to register at nearly the
// same instant: only one UPDATE can win when bound_machine_id is still NULL,
// because the row that loses the race sees bound_machine_id already set to
// the OTHER machine's id and its own WHERE condition no longer matches — so
// it updates zero rows instead of overwriting the winner.
export async function checkAndBindMachine(shopId, machineId, machineName, maxMachines = 1) {
  await ensureSchema();
  if (!machineId) return { ok: true }; // older agent build that doesn't send one yet — don't block it
  if (maxMachines > 1) {
    // Plans with several computers: the first one is the primary (bound_machine_id); others are
    // tracked in shop_machines. A computer not seen for 14 days frees its seat.
    const prim = await query(`UPDATE shops SET bound_machine_id=$2, bound_machine_name=COALESCE($3,bound_machine_name)
      WHERE id=$1 AND (bound_machine_id IS NULL OR bound_machine_id=$2) RETURNING 1`, [shopId, machineId, machineName || null]);
    if (prim.rows[0]) return { ok: true };
    const known = await query(`UPDATE shop_machines SET last_seen=now(), name=COALESCE($3,name) WHERE shop_id=$1 AND machine_id=$2 RETURNING 1`, [shopId, machineId, machineName || null]);
    if (known.rows[0]) return { ok: true };
    // Atomic seat check: insert only while fewer than (max-1) other computers are active.
    const ins = await query(`INSERT INTO shop_machines (shop_id, machine_id, name)
      SELECT $1,$2,$3 WHERE (SELECT count(*) FROM shop_machines WHERE shop_id=$1 AND last_seen > now() - interval '14 days') < $4
      ON CONFLICT DO NOTHING RETURNING 1`, [shopId, machineId, machineName || null, maxMachines - 1]);
    return { ok: !!ins.rows[0] };
  }
  const { rows } = await query(
    `UPDATE shops
     SET bound_machine_id = $2, bound_machine_name = COALESCE($3, bound_machine_name)
     WHERE id = $1 AND (bound_machine_id IS NULL OR bound_machine_id = $2)
     RETURNING bound_machine_id`,
    [shopId, machineId, machineName || null]
  );
  return { ok: rows.length > 0 };
}

// Clears a shop's machine binding — use this when a shop owner genuinely
// gets a new/replacement PC, so their next heartbeat can claim the key again.
export async function resetShopMachine(id) {
  await ensureSchema();
  await query('UPDATE shops SET bound_machine_id=NULL, bound_machine_name=NULL WHERE id=$1', [id]);
  await query('DELETE FROM shop_machines WHERE shop_id=$1', [id]);
}

// Issues a brand-new key for a shop and frees its machine binding. The old key
// stops working immediately; the shop's agent must be given the new one.
export async function rotateShopKey(id) {
  await ensureSchema();
  const apiKey = Array.from(crypto.getRandomValues(new Uint8Array(24)))
    .map(b => b.toString(16).padStart(2, '0')).join('');
  await query('DELETE FROM shop_machines WHERE shop_id=$1', [id]);
  const { rows } = await query(
    `UPDATE shops SET api_key=$2, bound_machine_id=NULL, bound_machine_name=NULL
     WHERE id=$1 RETURNING id, name, api_key`, [id, apiKey]);
  return rows[0] || null;
}

// Extra, customer-safe context for the status page: which shop, whether its
// print computer is online right now, and how many paid jobs are ahead.
export async function getJobStatusExtras(job) {
  await ensureSchema();
  const out = { shopName: null, shopCity: null, shopAddress: null, shopOnline: null, ahead: 0 };
  if (!job.shop_id) return out;
  const shop = await query(
    `SELECT s.name, s.city, s.address, s.slug, s.logo_ver,
       EXISTS (SELECT 1 FROM printers p WHERE p.shop_id=s.id AND p.last_seen > now() - interval '6 minutes') AS online
     FROM shops s WHERE s.id=$1`, [job.shop_id]);
  if (shop.rows[0]) {
    out.shopLogo = shopLogoUrl(shop.rows[0]);
    out.shopName = shop.rows[0].name; out.shopCity = shop.rows[0].city;
    out.shopAddress = shop.rows[0].address; out.shopOnline = !!shop.rows[0].online;
  }
  if (job.status === 'paid') {
    const a = await query(
      `SELECT COUNT(*) AS c FROM jobs WHERE shop_id=$1 AND status='paid' AND print_error IS NULL AND created_at < $2`,
      [job.shop_id, job.created_at]);
    out.ahead = parseInt(a.rows[0].c) || 0;
  }
  return out;
}

// Marks a job refunded (only from paid/printed) and drops its file reference.
export async function markRefunded(code, refundId, amount) {
  await ensureSchema();
  const { rows } = await query(
    `UPDATE jobs SET status='refunded', refund_id=$2, refund_amount=$3, refunded_at=now(), blob_url=NULL
     WHERE code=$1 AND status IN ('paid','printed') RETURNING *`, [code, refundId, amount]);
  if (rows[0]) await logStatus(code, 'refunded', 'owner', `refund ${refundId}`);
  return rows[0] || null;
}

// ---- Customer-requested deletion (DPDP) ----
export function newDeleteToken() {
  const token = randomBytes(24).toString('base64url');
  return { token, hash: hashDeleteToken(token) };
}
function hashDeleteToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}
// Proof the caller is the customer: the secret token given at order time, or
// the full Razorpay payment id (which only the payer receives).
export function canDeleteJob(job, { token, paymentId }) {
  if (token && job.delete_token_hash && safeEqual(hashDeleteToken(token), job.delete_token_hash)) return true;
  if (paymentId && job.razorpay_payment_id && safeEqual(String(paymentId).trim(), job.razorpay_payment_id)) return true;
  return false;
}
// Statuses where deleting the file cannot strand a paid, unprinted order.
export const CUSTOMER_DELETABLE = ['pending_payment', 'on_hold', 'printed', 'refunded', 'expired'];
export async function markJobDeleted(code) {
  await ensureSchema();
  await query(
    `UPDATE jobs SET blob_url=NULL, deleted_at=now(),
       status = CASE WHEN status IN ('pending_payment','on_hold') THEN 'expired' ELSE status END
     WHERE code=$1`, [code]);
  await logStatus(code, 'file_deleted', 'customer', 'deleted at customer request');
}

// Today's numbers for a shop's dashboard (India time), plus printer presence.
export async function getShopToday(shopId) {
  await ensureSchema();
  const day = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
  const [t, p] = await Promise.all([
    query(`SELECT COUNT(*) FILTER (WHERE status IN ('paid','printed')) AS jobs,
                  COALESCE(SUM(pages*copies) FILTER (WHERE status='printed'),0) AS pages,
                  COALESCE(SUM(amount) FILTER (WHERE status='printed'),0) AS money
           FROM jobs WHERE shop_id=$1 AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = ${day}`, [shopId]),
    query(`SELECT COUNT(*) FILTER (WHERE last_seen > now() - interval '6 minutes') AS online, COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE last_seen > now() - interval '6 minutes' AND printer_state IN ('offline','error')) AS troubled FROM printers WHERE shop_id=$1`, [shopId]),
  ]);
  return {
    jobs: parseInt(t.rows[0].jobs) || 0,
    pages: parseInt(t.rows[0].pages) || 0,
    money: parseInt(t.rows[0].money) || 0,
    printersOnline: parseInt(p.rows[0].online) || 0,
    printersTotal: parseInt(p.rows[0].total) || 0,
    printersTroubled: parseInt(p.rows[0].troubled) || 0,
  };
}

// True when this shop's print computer is reporting that its printer cannot print (switched off,
// unplugged, out of paper...) and has said so for 2+ minutes. 'unknown' or an old app that does not
// report a state never blocks. Several printers: blocked only when every live one is in trouble.
export async function shopPrinterProblem(shopId) {
  if (!shopId) return null;
  await ensureSchema();
  const { rows } = await query(
    `SELECT printer_state, printer_state_since FROM printers
     WHERE shop_id=$1 AND last_seen > now() - interval '6 minutes'`, [shopId]);
  if (!rows.length) return null;
  const bad = rows.filter(r => (r.printer_state === 'offline' || r.printer_state === 'error') && r.printer_state_since && Date.now() - new Date(r.printer_state_since).getTime() > 2 * 60000);
  return bad.length === rows.length ? bad[0].printer_state : null;
}

// ---- Owner reports ----
const IST = `AT TIME ZONE 'Asia/Kolkata'`;
export async function getOwnerReport(days = 14) {
  await ensureSchema();
  days = Math.min(90, Math.max(1, parseInt(days, 10) || 14));
  const [daily, hours, perShop, ready] = await Promise.all([
    query(`SELECT (printed_at ${IST})::date AS d, COALESCE(SUM(amount),0) AS revenue, COUNT(*) AS jobs, COALESCE(SUM(pages*copies),0) AS pages
           FROM jobs WHERE status='printed' AND printed_at >= now() - ($1 || ' days')::interval
           GROUP BY 1 ORDER BY 1`, [String(days)]),
    query(`SELECT EXTRACT(hour FROM created_at ${IST})::int AS h, COUNT(*) AS c
           FROM jobs WHERE status IN ('paid','printed') AND created_at >= now() - interval '30 days' GROUP BY 1`),
    query(`SELECT s.name, COUNT(j.code) AS jobs, COALESCE(SUM(j.amount),0) AS revenue
           FROM shops s LEFT JOIN jobs j ON j.shop_id=s.id AND j.status='printed' AND j.printed_at >= now() - ($1 || ' days')::interval
           GROUP BY s.id, s.name ORDER BY revenue DESC`, [String(days)]),
    query(`SELECT s.id, s.name, s.slug, s.active,
             (s.prices IS NOT NULL) AS has_prices,
             (s.staff_pin_hash IS NOT NULL) AS has_pin,
             (s.bound_machine_id IS NOT NULL) AS agent_linked,
             (SELECT MAX(last_seen) FROM printers p WHERE p.shop_id=s.id) AS last_seen,
             (SELECT COUNT(*) FROM jobs j WHERE j.shop_id=s.id AND j.status='printed') AS printed_total,
             (SELECT COUNT(*) FROM jobs j WHERE j.shop_id=s.id AND j.status='paid' AND j.print_error IS NOT NULL) AS failed_now,
             (SELECT COUNT(*) FROM jobs j WHERE j.shop_id=s.id AND j.status='paid' AND j.print_error IS NULL AND j.created_at < now() - interval '15 minutes') AS stuck
           FROM shops s ORDER BY s.created_at ASC`),
  ]);

  // Fill days with no jobs so the chart has no gaps (India dates).
  const byDay = new Map(daily.rows.map(r => [new Date(r.d).toISOString().slice(0, 10), r]));
  const out = [];
  const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(nowIst.getTime() - i * 86400000).toISOString().slice(0, 10);
    const r = byDay.get(d);
    out.push({ date: d, revenue: r ? parseInt(r.revenue) : 0, jobs: r ? parseInt(r.jobs) : 0, pages: r ? parseInt(r.pages) : 0 });
  }
  const hrs = Array.from({ length: 24 }, (_, h) => ({ hour: h, jobs: 0 }));
  hours.rows.forEach(r => { hrs[r.h].jobs = parseInt(r.c); });

  const now = Date.now();
  const readiness = ready.rows.map(r => {
    const online = r.last_seen && now - new Date(r.last_seen).getTime() < 6 * 60000;
    const gates = [
      { key: 'prices', label: 'Price list set', ok: !!r.has_prices },
      { key: 'pin', label: 'Staff PIN issued', ok: !!r.has_pin },
      { key: 'agent', label: 'Print agent linked and online now', ok: !!(r.agent_linked && online) },
      { key: 'printed', label: 'At least 5 orders printed', ok: parseInt(r.printed_total) >= 5 },
      { key: 'clean', label: 'No failed or stuck orders right now', ok: parseInt(r.failed_now) + parseInt(r.stuck) === 0 },
    ];
    return { shopId: r.id, name: r.name, slug: r.slug, active: r.active, gates, ready: gates.every(g => g.ok), lastSeen: r.last_seen };
  });

  return {
    daily: out,
    hours: hrs,
    perShop: perShop.rows.map(r => ({ name: r.name, jobs: parseInt(r.jobs), revenue: parseInt(r.revenue) })),
    readiness,
  };
}

// Rows for the CSV export (printed + refunded orders in a date range, India dates).
export async function listJobsForExport(from, to, shopId = null) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT j.code, (j.created_at ${IST}) AS created, (j.printed_at ${IST}) AS printed, s.name AS shop,
            j.filename, j.pages, j.copies, j.color_mode, j.duplex, j.amount, j.status, j.refund_amount
     FROM jobs j LEFT JOIN shops s ON s.id=j.shop_id
     WHERE j.status IN ('printed','refunded') AND (j.created_at ${IST})::date BETWEEN $1::date AND $2::date
       AND ($3::text IS NULL OR j.shop_id = $3)
     ORDER BY j.created_at ASC LIMIT 20000`, [from, to, shopId]);
  return rows;
}

// ---- Services (document checklists) ----
function cleanSlots(slots) {
  const arr = Array.isArray(slots) ? slots : [];
  return arr.slice(0, 12).map(x => ({ label: String(x?.label || '').trim().slice(0, 80), required: x?.required !== false }))
            .filter(x => x.label);
}
export async function listServices({ onlyActive } = {}) {
  await ensureSchema();
  const { rows } = await query(`SELECT id,name,slots,fee,active,sort FROM services ${onlyActive ? 'WHERE active' : ''} ORDER BY sort, name`);
  return rows;
}
export async function getActiveService(id) {
  await ensureSchema();
  const { rows } = await query(`SELECT id,name,slots,fee FROM services WHERE id=$1 AND active`, [String(id || '')]);
  return rows[0] || null;
}
export async function updateService(id, { name, fee, active, slots }) {
  await ensureSchema();
  const f = Math.round(Number(fee));
  const { rows } = await query(
    `UPDATE services SET name=COALESCE($2,name), fee=COALESCE($3,fee), active=COALESCE($4,active), slots=COALESCE($5::jsonb,slots)
     WHERE id=$1 RETURNING id,name,slots,fee,active,sort`,
    [id, name ? String(name).trim().slice(0, 80) : null,
     Number.isFinite(f) && f >= 0 && f <= 1000000 ? f : null,
     typeof active === 'boolean' ? active : null,
     slots ? JSON.stringify(cleanSlots(slots)) : null]);
  return rows[0] || null;
}

// ---- Coupons ----
const COUPON_MIN_PAYABLE = 100; // paise — Razorpay cannot take less than ₹1
export function normCode(c) { return String(c || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20); }

// Pure: how much a coupon takes off a subtotal (paise), never leaving < ₹1 to pay.
export function couponDiscount(coupon, subtotal) {
  const raw = coupon.kind === 'percent' ? Math.floor(subtotal * coupon.value / 100) : coupon.value;
  return Math.max(0, Math.min(raw, subtotal - COUPON_MIN_PAYABLE));
}
// -> { ok:true, coupon, discount } | { ok:false, message }
export async function checkCoupon(codeIn, subtotal) {
  await ensureSchema();
  const code = normCode(codeIn);
  if (!code) return { ok: false, message: 'Enter a coupon code.' };
  const { rows } = await query('SELECT * FROM coupons WHERE code=$1', [code]);
  const c = rows[0];
  if (!c || !c.active) return { ok: false, message: 'That code is not valid.' };
  if (c.valid_until && new Date(c.valid_until) < new Date()) return { ok: false, message: 'That code has expired.' };
  if (c.max_uses !== null) {
    // Orders still waiting for payment hold a use for 30 minutes, so a limited code cannot be oversold.
    const held = (await query(`SELECT COUNT(*)::int AS n FROM jobs WHERE coupon_code=$1 AND status='pending_payment' AND created_at > now() - interval '30 minutes'`, [c.code])).rows[0].n;
    if (c.used_count + held >= c.max_uses) return { ok: false, message: 'That code has been fully used.' };
  }
  if (subtotal < c.min_order) return { ok: false, message: `This code needs an order of at least ₹${(c.min_order / 100).toFixed(0)}.` };
  const discount = couponDiscount(c, subtotal);
  if (discount <= 0) return { ok: false, message: 'This code does not reduce this order.' };
  return { ok: true, coupon: c, discount };
}
export async function listCoupons() {
  await ensureSchema();
  return (await query('SELECT * FROM coupons ORDER BY created_at DESC LIMIT 200')).rows;
}
export async function createCoupon({ code, kind, value, minOrder, maxUses, validUntil, note }) {
  await ensureSchema();
  const c = normCode(code);
  if (c.length < 3) throw new Error('Code must be at least 3 letters or numbers');
  if (!['percent', 'flat'].includes(kind)) throw new Error('Type must be percent or flat');
  const v = Math.round(Number(value));
  if (!Number.isFinite(v) || v < 1) throw new Error('Enter a discount amount');
  if (kind === 'percent' && v > 90) throw new Error('Percent discount can be at most 90');
  if (kind === 'flat' && v > 100000) throw new Error('Flat discount is too large');
  const { rows } = await query(
    `INSERT INTO coupons (code,kind,value,min_order,max_uses,valid_until,note) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [c, kind, v, Math.max(0, Math.round(Number(minOrder)) || 0),
     maxUses ? Math.max(1, Math.round(Number(maxUses))) : null,
     validUntil ? new Date(validUntil) : null, note ? String(note).slice(0, 100) : null]);
  return rows[0];
}
export async function setCouponActive(code, active) {
  await ensureSchema();
  const { rows } = await query('UPDATE coupons SET active=$2 WHERE code=$1 RETURNING *', [normCode(code), !!active]);
  return rows[0] || null;
}

// How long printed files are kept for reprint before deletion. null = default.
export async function setShopRetention(id, minutes) {
  await ensureSchema();
  const { rows } = await query('UPDATE shops SET retention_minutes=$2 WHERE id=$1 RETURNING id, retention_minutes', [id, minutes]);
  return rows[0] || null;
}
export async function setShopPrices(id, prices) {
  await ensureSchema();
  const { rows } = await query('UPDATE shops SET prices=$2::jsonb WHERE id=$1 RETURNING id, prices', [id, JSON.stringify(prices)]);
  return rows[0] || null;
}
// The shop a customer's order belongs to: the slug's shop if active, else the
// only active shop, else none. Same rule the job API has always used.
export async function resolveShop(slug) {
  if (slug) {
    const shop = await getShopBySlug(slug);
    if (shop && shop.active) return shop;
  }
  return await getOnlyActiveShop();
}

// ---- Staff PIN login (so staff never handle the agent key) ----
const PIN_MAX_FAILS = 30;          // shop-wide safety net (spread-out guessing)
const PIN_IP_MAX_FAILS = 5;        // wrong tries per person (IP) per shop before they wait
const PIN_LOCK_MINUTES = 10;
function hashPin(pin, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(String(pin), salt, 32).toString('hex')}`;
}
function checkPin(pin, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, 'hex');
  const b = scryptSync(String(pin), salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
}
// Owner sets a shop's staff PIN: a 6-digit code of their choosing. It stays the
// same until the owner changes it (no one-time codes). Without `chosen`, one is
// generated. Returns the PIN so the owner can hand it over.
export async function setStaffPin(id, chosen) {  // chosen: already validated with validatePin()
  await ensureSchema();
  const pin = chosen || String(randomInt(0, 1000000)).padStart(6, '0');
  const { rows } = await query(
    `UPDATE shops SET staff_pin_hash=$2, pin_fail_count=0, pin_locked_until=NULL
     WHERE id=$1 RETURNING id, name, slug`, [id, hashPin(pin)]);
  return rows[0] ? { ...rows[0], pin } : null;
}
// -> { shop } on success, or { error, status } (locked after repeated misses)
export async function verifyStaffPin(slug, pin, ip = 'unknown') {
  await ensureSchema();
  // A stranger's wrong guesses lock only THEIR address, so they cannot keep
  // the shop's real staff out. Successful logins never count.
  const ipKey = `pin:${slug}:${ip}`;
  if ((await rateCount(ipKey)) >= PIN_IP_MAX_FAILS) {
    return { error: 'Too many wrong attempts. Try again in a few minutes.', status: 429 };
  }
  const { rows } = await query('SELECT * FROM shops WHERE slug=$1 AND active=true', [String(slug || '')]);
  const shop = rows[0];
  if (!shop || !shop.staff_pin_hash) return { error: 'Wrong shop code or PIN', status: 401 };
  if (shop.pin_locked_until && new Date(shop.pin_locked_until) > new Date()) {
    return { error: 'Too many wrong attempts. Try again in a few minutes.', status: 429 };
  }
  if (checkPin(pin, shop.staff_pin_hash)) {
    if (shop.pin_fail_count) await query('UPDATE shops SET pin_fail_count=0, pin_locked_until=NULL WHERE id=$1', [shop.id]);
    return { shop };
  }
  await rateLimit(ipKey, PIN_IP_MAX_FAILS, PIN_LOCK_MINUTES * 60);
  await query(
    `UPDATE shops SET pin_fail_count = pin_fail_count + 1,
       pin_locked_until = CASE WHEN pin_fail_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE pin_locked_until END
     WHERE id=$1`, [shop.id, PIN_MAX_FAILS, String(PIN_LOCK_MINUTES)]);
  return { error: 'Wrong shop code or PIN', status: 401 };
}

// ---- Owner login ----
// The owner's password lives hashed in owner_auth. Until the owner sets one,
// the OWNER_KEY environment variable works as the password. OWNER_KEY keeps
// working afterwards as an emergency way in (delete it in Vercel to switch
// that off; add it back to recover a forgotten password).
const OWNER_MAX_FAILS = 5;
const OWNER_LOCK_MINUTES = 10;

export async function ownerPasswordIsSet() {
  await ensureSchema();
  const { rows } = await query('SELECT password_hash FROM owner_auth WHERE id=1');
  return !!(rows[0] && rows[0].password_hash);
}

// -> { ok: true } | { error, status }
export async function verifyOwnerPassword(password) {
  await ensureSchema();
  await query('INSERT INTO owner_auth (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  const { rows } = await query('SELECT * FROM owner_auth WHERE id=1');
  const row = rows[0];
  if (row.locked_until && new Date(row.locked_until) > new Date()) {
    return { error: 'Too many wrong attempts. Try again in a few minutes.', status: 429 };
  }
  const pw = String(password || '');
  const good = !!pw && ((row.password_hash && checkPin(pw, row.password_hash)) || safeEqual(pw, process.env.OWNER_KEY));
  if (good) {
    if (row.fail_count) await query('UPDATE owner_auth SET fail_count=0, locked_until=NULL WHERE id=1');
    return { ok: true };
  }
  await query(
    `UPDATE owner_auth SET fail_count = fail_count + 1,
       locked_until = CASE WHEN fail_count + 1 >= $1 THEN now() + ($2 || ' minutes')::interval ELSE locked_until END
     WHERE id=1`, [OWNER_MAX_FAILS, String(OWNER_LOCK_MINUTES)]);
  return { error: 'Wrong password', status: 401 };
}

export async function setOwnerPassword(newPassword) {
  await ensureSchema();
  await query(
    `INSERT INTO owner_auth (id, password_hash) VALUES (1, $1)
     ON CONFLICT (id) DO UPDATE SET password_hash=$1, fail_count=0, locked_until=NULL, updated_at=now()`,
    [hashPin(newPassword)]);
}

// ---- Printers ----
export async function registerPrinter({ shopId, printerId, name }) {
  await ensureSchema();
  if (printerId) {
    const { rows } = await query(
      `INSERT INTO printers (id,shop_id,name,status,last_seen)
       VALUES ($1,$2,$3,'online',now())
       ON CONFLICT (id) DO UPDATE SET name=$3,status='online',last_seen=now() RETURNING *`,
      [printerId, shopId, name]
    );
    return rows[0];
  }
  // No printerId from the agent (it forgets it on every restart/reinstall):
  // reuse this shop's printer with the same name instead of creating a new
  // row each time, which is how one printer turned into dozens of rows.
  const existing = await query(
    `UPDATE printers SET status='online', last_seen=now()
     WHERE id = (SELECT id FROM printers WHERE shop_id=$1 AND name=$2 ORDER BY created_at ASC LIMIT 1)
     RETURNING *`,
    [shopId, name]
  );
  if (existing.rows[0]) return existing.rows[0];
  const { rows } = await query(
    `INSERT INTO printers (shop_id,name,status,last_seen) VALUES ($1,$2,'online',now()) RETURNING *`,
    [shopId, name]
  );
  return rows[0];
}
// What the agent says about itself: live-push connection state and app version.
// Only the three known push states are stored; anything else is ignored.
export async function recordAgentInfo(printerId, { push, version, reason, printerState }) {
  if (!printerId) return;
  await ensureSchema();
  const state = ['connected', 'connecting', 'down', 'off'].includes(push) ? push : null;
  const ver = version ? String(version).slice(0, 20) : null;
  await query(
    `UPDATE printers SET
       push_changed_at = CASE WHEN $2::text IS NOT NULL AND push_state IS DISTINCT FROM $2::text THEN now() ELSE push_changed_at END,
       printer_state_since = CASE WHEN $5::text IS NOT NULL AND printer_state IS DISTINCT FROM $5::text THEN now() ELSE printer_state_since END,
       printer_state = COALESCE($5::text, printer_state),
       push_state = COALESCE($2::text, push_state),
       agent_version = COALESCE($3::text, agent_version),
       push_reason = CASE WHEN $2::text = 'connected' THEN NULL WHEN $4::text <> '' THEN $4::text ELSE push_reason END
     WHERE id=$1`, [printerId, state, ver, reason ? String(reason).replace(/[^\x20-\x7E]/g, '').slice(0, 200) : '', ['ready', 'offline', 'error', 'unknown'].includes(printerState) ? printerState : null]);
}

// Paid orders this shop's computer has not printed yet (the heartbeat reports this so a
// desktop app that missed a wake-up, or whose check got stuck, fetches them right away).
export async function countWaitingJobs(shopId) {
  await ensureSchema();
  const { rows } = await query(
    `SELECT count(*)::int AS n FROM jobs WHERE shop_id=$1 AND status='paid' AND payment_provider <> 'test' AND blob_url IS NOT NULL AND print_error IS NULL`,
    [shopId]);
  return rows[0]?.n || 0;
}

export async function heartbeatPrinter(printerId) {
  await ensureSchema();
  await query(
    `UPDATE printers SET status='online',last_seen=now() WHERE id=$1`,
    [printerId]
  );
}
export async function listPrinters(shopId) {
  await ensureSchema();
  const { rows } = shopId
    ? await query(`SELECT * FROM printers WHERE shop_id=$1 ORDER BY created_at ASC`, [shopId])
    : await query(`SELECT p.*,s.name as shop_name,s.slug FROM printers p JOIN shops s ON p.shop_id=s.id ORDER BY s.name,p.name`);
  return rows;
}
// ---- Analytics for owner dashboard ----
export async function getOwnerStats() {
  await ensureSchema();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);

  const [todayRev, monthRev, todayJobs, printerStats, shopStats, stuckByShop] = await Promise.all([
    query(`SELECT COALESCE(SUM(amount),0) as total FROM jobs WHERE status='printed' AND printed_at>=$1`, [today]),
    query(`SELECT COALESCE(SUM(amount),0) as total FROM jobs WHERE status='printed' AND printed_at>=$1`, [firstOfMonth]),
    query(`SELECT COUNT(*) as count FROM jobs WHERE created_at>=$1`, [today]),
    query(`SELECT COUNT(*) FILTER (WHERE status='online') as online, COUNT(*) as total FROM printers`),
    query(`
      SELECT s.id,s.name,s.slug,s.city,s.active,s.prices,s.verified_at,s.listed,s.area,s.lat,s.lng,s.open_time,s.close_time,s.phone,
        COALESCE(SUM(j.amount) FILTER (WHERE j.status='printed' AND j.printed_at>=$1),0) as today_revenue,
        COALESCE(SUM(j.amount) FILTER (WHERE j.status='printed' AND j.printed_at>=$2),0) as month_revenue,
        COUNT(j.code) FILTER (WHERE j.created_at>=$1) as today_jobs,
        COUNT(j.code) FILTER (WHERE j.status='printed') as total_jobs
      FROM shops s
      LEFT JOIN jobs j ON j.shop_id=s.id
      GROUP BY s.id ORDER BY month_revenue DESC
    `, [today, firstOfMonth]),
    countStuckJobsByShop(15), // paid but unprinted for 15+ min — almost always means the shop's agent is offline
  ]);

  return {
    todayRevenue: parseInt(todayRev.rows[0].total),
    monthRevenue: parseInt(monthRev.rows[0].total),
    todayJobs: parseInt(todayJobs.rows[0].count),
    printersOnline: parseInt(printerStats.rows[0].online),
    printersTotal: parseInt(printerStats.rows[0].total),
    shops: shopStats.rows.map(s => ({ ...s, stuckJobs: stuckByShop[s.id] || 0 })),
  };
}


// ---- Business accounts (monthly billing) ----
const hashAccountCode = c => createHash('sha256').update(String(c).trim().toUpperCase()).digest('hex');
const ACC_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newAccountCode() {
  let c = ''; for (let i = 0; i < 12; i++) c += ACC_ALPHABET[randomInt(ACC_ALPHABET.length)];
  return 'BIZ-' + c.slice(0, 4) + '-' + c.slice(4, 8) + '-' + c.slice(8);
}
const ACC_BALANCE = `COALESCE((SELECT SUM(amount) FROM jobs j WHERE j.account_id=a.id AND j.status IN ('paid','printed')),0)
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

// ---- Shop payouts (weekly, paid by hand over UPI) ----
// Money for online orders lands in DocuFast's Razorpay account. Each printed,
// online-paid order earns the shop: amount - gateway fee - DocuFast commission
// (commission is a % capped per order). Due = everything earned - everything paid.
// It is a running ledger, so an order refunded after a payout simply lowers the
// next one, and nothing is ever double counted.
const PAYOUT_JOB = `j.shop_id = s.id AND j.status = 'printed' AND j.payment_provider = 'razorpay' AND j.account_id IS NULL
  AND s.payouts_from IS NOT NULL AND j.created_at >= s.payouts_from`;
const COUNTER_JOB = `j.shop_id = s.id AND j.status = 'printed' AND j.payment_provider = 'counter'
  AND s.payouts_from IS NOT NULL AND j.created_at >= s.payouts_from`;
const CCOMM = `LEAST(ROUND(j.amount * s.payout_counter_pct / 100), s.payout_comm_cap)`;
const FEE = `ROUND(j.amount * s.payout_fee_pct / 100)`;
const COMM = `LEAST(ROUND(j.amount * s.payout_comm_pct / 100), s.payout_comm_cap)`;
export const UPI_RE = /^[a-z0-9._-]{2,64}@[a-z][a-z0-9]{1,63}$/i;

async function payoutSums(shopFilter, params) {
  const { rows } = await query(`SELECT s.id, s.name, s.slug, s.partner_name, s.payouts_on, s.payouts_from, s.payout_upi, s.payout_name,
      s.payout_upi_changed_at, s.payout_comm_pct, s.payout_comm_cap, s.payout_fee_pct,
      lp.created_at AS last_paid_at, lp.amount AS last_paid_amount,
      COALESCE((SELECT SUM(amount) FROM payouts p WHERE p.shop_id = s.id), 0) AS paid_out,
      t.orders, t.gross, t.fees, t.comm, n.orders AS new_orders, n.gross AS new_gross, n.fees AS new_fees, n.comm AS new_comm,
      s.payout_counter_pct, c.orders AS c_orders, c.gross AS c_gross, c.comm AS c_comm, cn.orders AS cn_orders, cn.gross AS cn_gross, cn.comm AS cn_comm
    FROM shops s
    LEFT JOIN LATERAL (SELECT created_at, amount FROM payouts p WHERE p.shop_id = s.id ORDER BY created_at DESC LIMIT 1) lp ON TRUE
    LEFT JOIN LATERAL (SELECT COUNT(*) AS orders, COALESCE(SUM(j.amount),0) AS gross, COALESCE(SUM(${FEE}),0) AS fees, COALESCE(SUM(${COMM}),0) AS comm
      FROM jobs j WHERE ${PAYOUT_JOB}) t ON TRUE
    LEFT JOIN LATERAL (SELECT COUNT(*) AS orders, COALESCE(SUM(j.amount),0) AS gross, COALESCE(SUM(${FEE}),0) AS fees, COALESCE(SUM(${COMM}),0) AS comm
      FROM jobs j WHERE ${PAYOUT_JOB} AND (lp.created_at IS NULL OR j.printed_at > lp.created_at)) n ON TRUE
    LEFT JOIN LATERAL (SELECT COUNT(*) AS orders, COALESCE(SUM(j.amount),0) AS gross, COALESCE(SUM(${CCOMM}),0) AS comm
      FROM jobs j WHERE ${COUNTER_JOB}) c ON TRUE
    LEFT JOIN LATERAL (SELECT COUNT(*) AS orders, COALESCE(SUM(j.amount),0) AS gross, COALESCE(SUM(${CCOMM}),0) AS comm
      FROM jobs j WHERE ${COUNTER_JOB} AND (lp.created_at IS NULL OR j.printed_at > lp.created_at)) cn ON TRUE
    ${shopFilter} ORDER BY s.payouts_on DESC NULLS LAST, s.created_at ASC`, params);
  return rows.map(r => {
    const n = v => parseInt(v || 0);
    const earned = n(r.gross) - n(r.fees) - n(r.comm) - n(r.c_comm), paid = n(r.paid_out);
    const online = n(r.new_gross) - n(r.new_fees) - n(r.new_comm);
    return {
      id: r.id, name: r.name, slug: r.slug, partnerName: r.partner_name, payoutsOn: !!r.payouts_on, payoutsFrom: r.payouts_from,
      upi: r.payout_upi, upiName: r.payout_name, upiChangedAt: r.payout_upi_changed_at,
      commPct: Number(r.payout_comm_pct), commCap: n(r.payout_comm_cap), feePct: Number(r.payout_fee_pct),
      earned, paidOut: paid, due: earned - paid, lastPaidAt: r.last_paid_at, lastPaidAmount: r.last_paid_amount === null ? null : n(r.last_paid_amount),
      counterPct: Number(r.payout_counter_pct),
      sinceLast: { orders: n(r.new_orders), gross: n(r.new_gross), fees: n(r.new_fees), comm: n(r.new_comm),
        counterOrders: n(r.cn_orders), counterGross: n(r.cn_gross), counterComm: n(r.cn_comm), net: online - n(r.cn_comm) },
      total: { orders: n(r.orders), gross: n(r.gross), fees: n(r.fees), comm: n(r.comm) + n(r.c_comm),
        counterOrders: n(r.c_orders), counterGross: n(r.c_gross), counterComm: n(r.c_comm) },
    };
  });
}

export async function getPartnerReport() {
  await ensureSchema();
  const shops = await payoutSums('', []);
  const pays = (await query(`SELECT p.id, p.shop_id, s.name AS shop_name, p.amount, p.utr, p.upi, p.note, p.created_at
    FROM payouts p JOIN shops s ON s.id = p.shop_id ORDER BY p.created_at DESC LIMIT 200`)).rows;
  return { shops, payouts: pays };
}

// Owner: switch payouts on/off for a shop and set its rates.
export async function setPartner(shopId, b = {}) {
  await ensureSchema();
  const sets = [], vals = [shopId];
  const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if (b.partnerName !== undefined) add('partner_name', String(b.partnerName || '').trim().slice(0, 80) || null);
  if (b.payoutsOn !== undefined) {
    const on = b.payoutsOn === true || b.payoutsOn === 'true';
    add('payouts_on', on);
    if (on) sets.push('payouts_from = COALESCE(payouts_from, now())');
  }
  const pct = (v, label) => { const x = Number(v); if (!(x >= 0 && x <= 50)) throw new Error(label + ' must be between 0 and 50%'); return x; };
  if (b.commPct !== undefined && b.commPct !== '') add('payout_comm_pct', pct(b.commPct, 'Commission'));
  if (b.feePct !== undefined && b.feePct !== '') add('payout_fee_pct', pct(b.feePct, 'Gateway fee'));
  if (b.counterPct !== undefined && b.counterPct !== '') add('payout_counter_pct', pct(b.counterPct, 'Counter commission'));
  if (b.commCap !== undefined && b.commCap !== '') {
    const c = Math.round(Number(b.commCap) * 100); if (!(c >= 0 && c <= 100000)) throw new Error('Commission cap must be between ₹0 and ₹1,000');
    add('payout_comm_cap', c);
  }
  if (!sets.length) throw new Error('Nothing to change');
  await query(`UPDATE shops SET ${sets.join(', ')} WHERE id = $1`, vals);
}

// Owner: record a UPI payment already sent to the shop.
export async function recordPayout(shopId, amountRupees, note, utr) {
  await ensureSchema();
  const amt = Math.round(Number(amountRupees) * 100);
  if (!(amt > 0)) throw new Error('Enter an amount greater than zero');
  const ref = String(utr || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8,22}$/.test(ref)) throw new Error('Enter the UTR / UPI reference number from your payment app (12 digits for UPI)');
  const { rows: sh } = await query(`SELECT payout_upi FROM shops WHERE id = $1`, [shopId]);
  if (!sh[0]) throw new Error('Shop not found');
  try {
    await query(`INSERT INTO payouts (shop_id, amount, note, utr, upi) VALUES ($1,$2,$3,$4,$5)`,
      [shopId, amt, String(note || '').slice(0, 120) || null, ref, sh[0].payout_upi || null]);
  } catch (e) {
    if (e.code === '23505') throw new Error('This UTR is already recorded. Check the payout history.');
    throw e;
  }
}

// Shop: its own statement — amount due, what made it up, and every payout with its UTR.
export async function getShopPayoutStatement(shopId) {
  await ensureSchema();
  const [s] = await payoutSums('WHERE s.id = $1', [shopId]);
  if (!s) return null;
  const pays = (await query(`SELECT amount, utr, upi, created_at FROM payouts WHERE shop_id = $1 ORDER BY created_at DESC LIMIT 52`, [shopId])).rows;
  return { ...s, payouts: pays.map(p => ({ amount: parseInt(p.amount), utr: p.utr, upi: p.upi, at: p.created_at })) };
}

// Shop: where it wants to be paid. A change is timestamped so the owner sees it before paying.
export async function setShopPayoutUpi(shopId, upi, name) {
  await ensureSchema();
  const u = String(upi || '').trim().toLowerCase();
  if (!UPI_RE.test(u)) throw new Error('Enter a valid UPI ID, like 9876543210@ybl or shopname@okaxis');
  const nm = String(name || '').trim().slice(0, 80) || null;
  await query(`UPDATE shops SET payout_upi = $2, payout_name = $3,
      payout_upi_changed_at = CASE WHEN payout_upi IS DISTINCT FROM $2 THEN now() ELSE payout_upi_changed_at END WHERE id = $1`, [shopId, u, nm]);
}

// ---- software signups from the landing page ----
export const LEAD_STATUSES = ['new', 'contacted', 'trial', 'paid', 'lost'];
export async function createShopLead({ shopName, ownerName, phone, email, city, printers, plan, note }) {
  await ensureSchema();
  // Same phone number can't flood the list: 3 requests per day, repeats within an hour are ignored.
  const { rows: recent } = await query(`SELECT count(*)::int AS n, max(created_at) AS last FROM shop_leads WHERE phone=$1 AND created_at > now() - interval '24 hours'`, [phone]);
  if (recent[0].n >= 3) return { limited: true };
  if (recent[0].last && Date.now() - new Date(recent[0].last).getTime() < 3600000) return { duplicate: true };
  const { rows } = await query(
    `INSERT INTO shop_leads (shop_name, owner_name, phone, email, city, printers, plan, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [shopName, ownerName, phone, email || null, city || null, printers, plan, note || null]);
  return { id: rows[0].id };
}
export async function listShopLeads() {
  await ensureSchema();
  return (await query('SELECT * FROM shop_leads ORDER BY created_at DESC LIMIT 200')).rows;
}
export async function setLeadStatus(id, status) {
  await ensureSchema();
  if (!LEAD_STATUSES.includes(status)) throw new Error('Unknown status');
  const { rows } = await query('UPDATE shop_leads SET status=$2 WHERE id=$1 RETURNING *', [id, status]);
  return rows[0] || null;
}


// ---- Shop subscriptions (plans the shop owners pay the platform) ----
export async function setShopTrial(shopId, plan, days) {
  await ensureSchema();
  const d = Math.min(90, Math.max(1, Math.round(Number(days) || 14)));
  const { rows } = await query(
    `UPDATE shops SET plan=$2, plan_trial=TRUE, plan_until = now() + ($3 || ' days')::interval WHERE id=$1 RETURNING id`,
    [shopId, plan, String(d)]);
  if (!rows[0]) throw new Error('Shop not found');
}
// Payment received (UPI / cash): extend from the end date if still running, otherwise from today.
export async function recordShopPayment(shopId, plan, months, amountPaise, note, paymentId = null) {
  await ensureSchema();
  const m = Math.min(24, Math.max(1, Math.round(Number(months) || 1)));
  const amt = Math.round(Number(amountPaise));
  if (!Number.isFinite(amt) || amt < 0) throw new Error('Enter a valid amount');
  // A Razorpay payment id counts once, however many times it is reported (browser, webhook, retries).
  let rowId = null;
  if (paymentId) {
    const ins = await query(`INSERT INTO shop_payments (shop_id, plan, months, amount, note, paid_until, payment_id) VALUES ($1,$2,$3,$4,$5,now(),$6) ON CONFLICT DO NOTHING RETURNING id`,
      [shopId, plan, m, amt, String(note || '').slice(0, 200) || null, paymentId]);
    if (!ins.rows[0]) return false;
    rowId = ins.rows[0].id;
  }
  const { rows } = await query(
    `UPDATE shops SET plan=$2, plan_trial=FALSE,
       plan_until = GREATEST(COALESCE(plan_until, now()), now()) + ($3 || ' months')::interval
     WHERE id=$1 RETURNING plan_until`, [shopId, plan, String(m)]);
  if (!rows[0]) throw new Error('Shop not found');
  if (rowId) await query(`UPDATE shop_payments SET paid_until=$2 WHERE id=$1`, [rowId, rows[0].plan_until]);
  else await query(`INSERT INTO shop_payments (shop_id, plan, months, amount, note, paid_until) VALUES ($1,$2,$3,$4,$5,$6)`,
    [shopId, plan, m, amt, String(note || '').slice(0, 200) || null, rows[0].plan_until]);
  return true;
}
export async function clearShopPlan(shopId) {
  await ensureSchema();
  await query(`UPDATE shops SET plan=NULL, plan_until=NULL, plan_trial=FALSE WHERE id=$1`, [shopId]);
}
export async function listSubscriptions() {
  await ensureSchema();
  const shops = (await query(`SELECT id,name,slug,active,plan,plan_until,plan_trial FROM shops ORDER BY created_at`)).rows;
  const pays = (await query(`SELECT shop_id, plan, months, amount, note, created_at FROM shop_payments ORDER BY created_at DESC LIMIT 300`)).rows;
  return { shops, payments: pays };
}
// New printer allowed for this shop's plan? Printers not seen for 14 days do not count.
export async function printerSlotFree(shopId, printerId, name, max) {
  await ensureSchema();
  const { rows: ex } = await query(`SELECT 1 FROM printers WHERE shop_id=$1 AND (id::text=$2 OR name=$3) LIMIT 1`, [shopId, String(printerId || ''), name]);
  if (ex[0]) return true;
  const { rows } = await query(`SELECT COUNT(*)::int AS n FROM printers WHERE shop_id=$1 AND last_seen > now() - interval '14 days'`, [shopId]);
  return rows[0].n < max;
}

// ---- Shops paying for their plan through Razorpay ----
export async function createPlanOrder({ orderId, shopId, plan, months, amountPaise, kind = 'order' }) {
  await ensureSchema();
  await query(`INSERT INTO plan_orders (order_id, shop_id, plan, months, amount, kind) VALUES ($1,$2,$3,$4,$5,$6)`, [orderId, shopId, plan, months, amountPaise, kind]);
}
// Called by both the browser confirmation and Razorpay's webhook. Only the first call
// moves the shop's end date; the other finds the order already paid and does nothing.
export async function finalizePlanOrder(orderId, paymentId, onlyShopId) {
  await ensureSchema();
  const { rows } = await query(
    `UPDATE plan_orders SET status='paid', payment_id=$2 WHERE order_id=$1 AND status='created' AND ($3::text IS NULL OR shop_id=$3) RETURNING *`,
    [orderId, paymentId, onlyShopId || null]);
  if (!rows[0]) {
    const { rows: ex } = await query(`SELECT shop_id, status FROM plan_orders WHERE order_id=$1`, [orderId]);
    return { found: !!ex[0] && (!onlyShopId || ex[0].shop_id === onlyShopId), already: !!ex[0] && ex[0].status === 'paid' };
  }
  const o = rows[0];
  await recordShopPayment(o.shop_id, o.plan, o.months, o.amount, 'Razorpay ' + paymentId, paymentId);
  if (o.kind === 'sub') await linkShopSubscription(o.shop_id, orderId, o.months === 12 ? 'yearly' : 'monthly');
  return { found: true, done: true };
}
export async function getShopPlanRow(shopId) {
  await ensureSchema();
  return (await query(`SELECT id,name,plan,plan_until,plan_trial,rzp_sub_id,sub_status,sub_term FROM shops WHERE id=$1`, [shopId])).rows[0] || null;
}
export async function getShopSettings(shopId) {
  await ensureSchema();
  return (await query(`SELECT prices, retention_minutes, counter_on, counter_max, counter_auto FROM shops WHERE id=$1`, [shopId])).rows[0] || {};
}

// ---- Buying a plan from the landing page: pay first, the shop is created on payment ----
export async function createPlanSignup(o) {
  await ensureSchema();
  await query(`INSERT INTO plan_signups (order_id, shop_name, owner_name, phone, email, city, plan, months, amount, trial, user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [o.orderId, o.shopName, o.ownerName, o.phone, o.email || null, o.city || null, o.plan, o.months, o.amountPaise, !!o.trial, o.userId || null]);
}
const slugBase = n => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'shop';
// Idempotent: the browser confirmation and Razorpay's webhook may both call this. Only the
// first call creates the shop; the rest return what is stored.
// One free trial per phone number.
export async function hasUsedTrial(phone, email = null) {
  await ensureSchema();
  const { rows } = await query(`SELECT 1 FROM plan_signups WHERE trial=TRUE AND status='paid' AND (phone=$1 OR ($2::text IS NOT NULL AND lower(email)=lower($2))) LIMIT 1`, [phone, email]);
  return !!rows[0];
}
export async function completeSignup(orderId, paymentId, opts = {}) {
  await ensureSchema();
  const { rows } = await query(`UPDATE plan_signups SET status='paid', payment_id=$2 WHERE order_id=$1 AND status='created' ${opts.onlyTrial ? 'AND trial=TRUE' : ''} RETURNING *`, [orderId, paymentId]);
  if (rows[0]) {
    const o = rows[0];
    let shop = null;
    for (let i = 0; i < 6 && !shop; i++) {
      try { shop = await createShop({ name: o.shop_name, slug: slugBase(o.shop_name) + '-' + randomBytes(2).toString('hex'), city: o.city, address: null }); }
      catch (e) { if (!/unique|duplicate/i.test(e.message)) throw e; }
    }
    if (!shop) throw new Error('Could not create the shop');
    if (String(orderId).startsWith('sub_')) await linkShopSubscription(shop.id, orderId, o.months === 12 ? 'yearly' : 'monthly');
    if (o.trial) await setShopTrial(shop.id, o.plan, TRIAL_DAYS);   // no money yet: the first AutoPay charge comes when the trial ends
    else await recordShopPayment(shop.id, o.plan, o.months, o.amount, 'Razorpay signup ' + paymentId, paymentId);
    if (o.user_id) await query(`UPDATE app_users SET shop_id=$2 WHERE id=$1 AND shop_id IS NULL`, [o.user_id, shop.id]);
    else if (o.email) await linkEmailToShop(normEmail(o.email), shop.id).catch(() => {});   // web buyers sign in to the app with this email
    const { pin } = await setStaffPin(shop.id);
    await query(`UPDATE plan_signups SET shop_id=$2, shop_code=$3, agent_key=$4, pin_once=$5 WHERE order_id=$1`, [orderId, shop.id, shop.slug, shop.api_key, pin]);
    await query(`INSERT INTO shop_leads (shop_name, owner_name, phone, email, city, printers, plan, note, status) VALUES ($1,$2,$3,$4,$5,1,$6,$7,'paid')`,
      [o.shop_name, o.owner_name, o.phone, o.email, o.city, o.plan, `${o.trial ? TRIAL_DAYS + '-day free trial started' : 'Paid online'} (${o.months === 12 ? 'yearly' : 'monthly'}). Shop ${shop.slug} created automatically.`]).catch(() => {});
    return { found: true, created: true };
  }
  const { rows: ex } = await query(`SELECT status, shop_id FROM plan_signups WHERE order_id=$1`, [orderId]);
  return { found: !!ex[0], created: false, ready: !!(ex[0] && ex[0].shop_id) };
}
// Shown to the buyer ONCE (the PIN is wiped after this).
export async function takeSignupCredentials(orderId) {
  await ensureSchema();
  const { rows } = await query(
    `WITH o AS (SELECT order_id, pin_once, shop_code, agent_key, shop_name, plan, months, trial FROM plan_signups
                WHERE order_id=$1 AND status='paid' AND pin_once IS NOT NULL FOR UPDATE),
          u AS (UPDATE plan_signups SET pin_once=NULL WHERE order_id IN (SELECT order_id FROM o) RETURNING 1)
     SELECT * FROM o`, [orderId]);
  return rows[0] || null;
}

// ---- Recurring subscriptions ----
export async function getOrCreateRzpPlanId(key, create) {
  await ensureSchema();
  const ex = (await query(`SELECT plan_id FROM rzp_plans WHERE key=$1`, [key])).rows[0];
  if (ex) return ex.plan_id;
  const id = await create();
  await query(`INSERT INTO rzp_plans (key, plan_id) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING`, [key, id]);
  return (await query(`SELECT plan_id FROM rzp_plans WHERE key=$1`, [key])).rows[0].plan_id;
}
export async function linkShopSubscription(shopId, subId, term) {
  await ensureSchema();
  await query(`UPDATE shops SET rzp_sub_id=$2, sub_term=$3, sub_status='active' WHERE id=$1`, [shopId, subId, term]);
}
export async function setSubscriptionStatus(subId, status) {
  await ensureSchema();
  await query(`UPDATE shops SET sub_status=$2 WHERE rzp_sub_id=$1`, [subId, status]);
}
export async function getShopBySubscription(subId) {
  await ensureSchema();
  return (await query(`SELECT id, plan, sub_term FROM shops WHERE rzp_sub_id=$1`, [subId])).rows[0] || null;
}
// A recurring charge went through: extend the plan by one period (counted once per payment id).
export async function applySubscriptionCharge(subId, paymentId, amountPaise) {
  const shop = await getShopBySubscription(subId);
  if (!shop) return { found: false };
  const applied = await recordShopPayment(shop.id, shop.plan, shop.sub_term === 'yearly' ? 12 : 1, amountPaise, 'Auto-renew ' + paymentId, paymentId);
  await query(`UPDATE shops SET sub_status='active' WHERE id=$1`, [shop.id]);
  return { found: true, applied };
}


// ---- Desktop app accounts: sign in by emailed code ----
const sha = v => createHash('sha256').update(String(v)).digest('hex');
const otpHash = (email, code) => sha(`${email}|${code}|${process.env.SESSION_SECRET || process.env.OWNER_KEY || 'df'}`);
export const normEmail = e => String(e || '').trim().toLowerCase();

// Returns the 6-digit code to e-mail, or { limited: true }.
export async function createEmailCode(email) {
  await ensureSchema();
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  await query(`INSERT INTO app_otps (email, code_hash, expires_at, attempts) VALUES ($1,$2, now() + interval '10 minutes', 0)
    ON CONFLICT (email) DO UPDATE SET code_hash=$2, expires_at=now() + interval '10 minutes', attempts=0`, [email, otpHash(email, code)]);
  return { code };
}
// -> user row or null. Five wrong tries burn the code.
export async function checkEmailCode(email, code) {
  await ensureSchema();
  const { rows } = await query(`UPDATE app_otps SET attempts = attempts + 1 WHERE email=$1 AND expires_at > now() AND attempts < 5 RETURNING code_hash`, [email]);
  if (!rows[0] || !safeEqual(rows[0].code_hash, otpHash(email, String(code || '').trim()))) return null;
  await query(`DELETE FROM app_otps WHERE email=$1`, [email]);
  const id = randomBytes(12).toString('hex');
  const u = await query(`INSERT INTO app_users (id, email) VALUES ($1,$2) ON CONFLICT (email) DO UPDATE SET email=EXCLUDED.email RETURNING *`, [id, email]);
  return u.rows[0];
}
// A session belongs to one computer: the token is useless on any other machine.
export async function createAppSession(userId, machineId, machineName) {
  await ensureSchema();
  const token = randomBytes(32).toString('hex');
  await query(`UPDATE app_sessions SET revoked=TRUE WHERE user_id=$1 AND machine_id=$2`, [userId, machineId]);
  await query(`INSERT INTO app_sessions (token_hash, user_id, machine_id, machine_name) VALUES ($1,$2,$3,$4)`, [sha(token), userId, machineId, machineName || null]);
  return token;
}
export async function getAppSession(token, machineId) {
  await ensureSchema();
  if (!token || !machineId) return null;
  const { rows } = await query(
    `SELECT u.id, u.email, u.name, u.shop_id, s.token_hash FROM app_sessions s JOIN app_users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.machine_id=$2 AND NOT s.revoked AND s.created_at > now() - interval '90 days'`, [sha(token), String(machineId)]);
  if (!rows[0]) return null;
  query(`UPDATE app_sessions SET last_seen=now() WHERE token_hash=$1 AND last_seen < now() - interval '10 minutes'`, [rows[0].token_hash]).catch(() => {});
  return rows[0];
}
export async function revokeAppSession(token) {
  await ensureSchema();
  await query(`UPDATE app_sessions SET revoked=TRUE WHERE token_hash=$1`, [sha(token)]);
}
export async function getShopById(id) {
  await ensureSchema();
  return (await query(`SELECT * FROM shops WHERE id=$1`, [id])).rows[0] || null;
}
export async function setAppUserName(userId, name) {
  await ensureSchema();
  await query(`UPDATE app_users SET name=$2 WHERE id=$1`, [userId, name]);
}
// Owner tool: attach an existing shop to the e-mail that will sign in to the app.
export async function linkEmailToShop(email, shopId) {
  await ensureSchema();
  const id = randomBytes(12).toString('hex');
  await query(`INSERT INTO app_users (id, email, shop_id) VALUES ($1,$2,$3) ON CONFLICT (email) DO UPDATE SET shop_id=$3`, [id, email, shopId]);
}

// Owner-made accounts that need no subscription: 'owner' (Pro, never expires) and 'test' (Pro for N days).
export async function createFreeAccount({ email, shopName, type, days }) {
  await ensureSchema();
  const e = normEmail(email);
  const ex = (await query(`SELECT shop_id FROM app_users WHERE email=$1`, [e])).rows[0];
  if (ex && ex.shop_id) throw new Error('That email already has a shop. Use a different email.');
  let shop = null;
  for (let i = 0; i < 6 && !shop; i++) {
    try { shop = await createShop({ name: shopName, slug: slugBase(shopName) + '-' + randomBytes(2).toString('hex'), city: null, address: null }); }
    catch (err) { if (!/unique|duplicate/i.test(err.message)) throw err; }
  }
  if (!shop) throw new Error('Could not create the shop');
  const d = Math.min(365, Math.max(1, Math.round(Number(days) || 30)));
  if (type === 'owner') await query(`UPDATE shops SET plan='pro', plan_trial=FALSE, plan_until='2099-12-31', acct_type='owner' WHERE id=$1`, [shop.id]);
  else await query(`UPDATE shops SET plan='pro', plan_trial=TRUE, plan_until=now() + ($2 || ' days')::interval, acct_type='test' WHERE id=$1`, [shop.id, String(d)]);
  await linkEmailToShop(e, shop.id);
  return { id: shop.id, slug: shop.slug, name: shop.name, email: e, type };
}
export async function listFreeAccounts() {
  await ensureSchema();
  return (await query(`SELECT s.id, s.name, s.slug, s.acct_type, s.plan_until, s.active, (SELECT email FROM app_users u WHERE u.shop_id=s.id LIMIT 1) AS email FROM shops s WHERE s.acct_type IS NOT NULL ORDER BY s.created_at DESC`)).rows;
}

// Owner tool: permanently removes a shop and everything that belongs to it (orders, printers,
// payments, computers, app sign-ins). Runs in one transaction: all or nothing.
export async function deleteShop(id) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const shop = (await client.query('SELECT id, name, slug FROM shops WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!shop) { await client.query('ROLLBACK'); return null; }
    const codes = `(SELECT code FROM jobs WHERE shop_id=$1)`;
    await client.query(`DELETE FROM job_status_history WHERE job_code IN ${codes}`, [id]);
    await client.query(`DELETE FROM file_access_log WHERE shop_id=$1 OR job_code IN ${codes}`, [id]);
    await client.query('DELETE FROM jobs WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM printers WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM payouts WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM shop_payments WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM plan_orders WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM plan_signups WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM shop_machines WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM app_sessions WHERE user_id IN (SELECT id FROM app_users WHERE shop_id=$1)', [id]);
    await client.query('DELETE FROM app_users WHERE shop_id=$1', [id]);
    await client.query('DELETE FROM shops WHERE id=$1', [id]);
    await client.query('COMMIT');
    return shop;
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
}

// Of these file URLs, the ones some order still points at (used by the orphan-file sweep).
export async function referencedBlobUrls(urls) {
  if (!urls.length) return new Set();
  await ensureSchema();
  const { rows } = await query('SELECT blob_url FROM jobs WHERE blob_url = ANY($1::text[])', [urls]);
  return new Set(rows.map(r => r.blob_url));
}

// Shop owner: Pay at counter on/off, the biggest order allowed, and an optional
// "print straight away under ₹X" for small jobs. Amounts in rupees.
export async function setShopCounter(shopId, { on, max, auto } = {}) {
  await ensureSchema();
  const m = Math.round(Number(max) * 100), a = Math.round(Number(auto || 0) * 100);
  if (!(m >= 1000 && m <= 500000)) throw new Error('Keep the limit between ₹10 and ₹5,000');
  if (!(a >= 0 && a <= m)) throw new Error('"Print straight away" must be ₹0 (off) or up to the limit');
  await query(`UPDATE shops SET counter_on=$2, counter_max=$3, counter_auto=$4 WHERE id=$1`, [shopId, on === true || on === 'true', m, a]);
}

// ---- Shop branding: name and logo, set by the shop itself ----
export const shopLogoUrl = s => (s && s.logo_ver ? `/api/shop-logo/${encodeURIComponent(s.slug)}?v=${s.logo_ver}` : null);
export async function getShopProfile(shopId) {
  await ensureSchema();
  const { rows } = await query(`SELECT id, name, slug, logo_ver FROM shops WHERE id=$1`, [shopId]);
  return rows[0] ? { name: rows[0].name, slug: rows[0].slug, logoUrl: shopLogoUrl(rows[0]) } : null;
}
export function shopNameProblem(name, current) {
  const n = String(name || '').replace(/\s+/g, ' ').trim();
  if (n.length < 3 || n.length > 50) return 'Use 3 to 50 letters for the shop name';
  if (/[<>{}\\]|https?:|www\./i.test(n)) return 'The shop name cannot have links or symbols like < >';
  if (/docu\s*fast/i.test(n) && !/docu\s*fast/i.test(String(current || ''))) return 'The shop name cannot use "DocuFast". Use your own shop name.';
  return null;
}
export async function setShopName(shopId, name) {
  await ensureSchema();
  const { rows } = await query(`SELECT name FROM shops WHERE id=$1`, [shopId]);
  if (!rows[0]) throw new Error('Shop not found');
  const bad = shopNameProblem(name, rows[0].name); if (bad) throw new Error(bad);
  const n = String(name).replace(/\s+/g, ' ').trim();
  await query(`UPDATE shops SET name=$2, name_changed_at=now() WHERE id=$1`, [shopId, n]);
  return n;
}
// Logo: a square PNG or JPEG made in the browser (max 512 px). Checked by its first bytes.
export async function setShopLogo(shopId, dataUrl) {
  await ensureSchema();
  const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Send the logo as a PNG or JPEG image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 300 * 1024) throw new Error('That logo is too large. Try a smaller image.');
  const png = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const jpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (!(png && m[1] === 'image/png') && !(jpg && m[1] === 'image/jpeg')) throw new Error('That file is not an image');
  await query(`INSERT INTO shop_logos (shop_id, data, mime, updated_at) VALUES ($1,$2,$3,now())
    ON CONFLICT (shop_id) DO UPDATE SET data=EXCLUDED.data, mime=EXCLUDED.mime, updated_at=now()`, [shopId, buf, m[1]]);
  await query(`UPDATE shops SET logo_ver = COALESCE(logo_ver, 0) + 1 WHERE id=$1`, [shopId]);
}
export async function removeShopLogo(shopId) {
  await ensureSchema();
  await query(`DELETE FROM shop_logos WHERE shop_id=$1`, [shopId]);
  await query(`UPDATE shops SET logo_ver = NULL WHERE id=$1`, [shopId]);
}
export async function getShopLogoBySlug(slug) {
  await ensureSchema();
  const { rows } = await query(`SELECT l.data, l.mime FROM shop_logos l JOIN shops s ON s.id=l.shop_id WHERE s.slug=$1 AND s.active`, [String(slug || '')]);
  return rows[0] || null;
}

// ---- Portal sign-in: emails linked to a shop (email code or Google) ----
export async function upsertAppUser(email, name) {
  await ensureSchema();
  const { rows } = await query(`INSERT INTO app_users (id, email, name) VALUES ($1,$2,$3) ON CONFLICT (email) DO UPDATE SET name = COALESCE(app_users.name, EXCLUDED.name) RETURNING *`,
    [randomBytes(12).toString('hex'), email, name || null]);
  return rows[0];
}
export async function listShopEmails(shopId) {
  await ensureSchema();
  return (await query(`SELECT email, created_at FROM app_users WHERE shop_id=$1 ORDER BY created_at`, [shopId])).rows;
}
// Proves the email with a code first, so a typo never gives a stranger access.
export async function linkShopEmailWithCode(shopId, email, code) {
  const user = await checkEmailCode(email, code);
  if (!user) return { ok: false, error: 'That code is wrong or has expired.' };
  if (user.shop_id && user.shop_id !== shopId) return { ok: false, error: 'This email already opens another shop. Use a different email.' };
  await query(`UPDATE app_users SET shop_id=$2 WHERE id=$1`, [user.id, shopId]);
  return { ok: true };
}
export async function unlinkShopEmail(shopId, email) {
  await ensureSchema();
  const { rows } = await query(`UPDATE app_users SET shop_id=NULL WHERE shop_id=$1 AND email=$2 RETURNING id`, [shopId, email]);
  if (rows[0]) await query(`UPDATE app_sessions SET revoked=TRUE WHERE user_id=$1`, [rows[0].id]);
  return !!rows[0];
}
