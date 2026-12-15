// Shop PCs and printers: registration, heartbeats, one-key-one-computer binding.
import { query } from '@/lib/core/db';
import { alertPrinterTrouble, alertStuckOrders } from '@/lib/notify/events';

// Atomically claims a shop's key for a specific machine, OR confirms it's
// still the same machine that already holds it. The WHERE clause is what
// makes this safe against two computers racing to register at nearly the
// same instant: only one UPDATE can win when bound_machine_id is still NULL,
// because the row that loses the race sees bound_machine_id already set to
// the OTHER machine's id and its own WHERE condition no longer matches — so
// it updates zero rows instead of overwriting the winner.
export async function checkAndBindMachine(shopId, machineId, machineName, maxMachines = 1) {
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
  await query('UPDATE shops SET bound_machine_id=NULL, bound_machine_name=NULL WHERE id=$1', [id]);
  await query('DELETE FROM shop_machines WHERE shop_id=$1', [id]);
}

// True when this shop's print computer is reporting that its printer cannot print (switched off,
// unplugged, out of paper...) and has said so for 2+ minutes. 'unknown' or an old app that does not
// report a state never blocks. Several printers: blocked only when every live one is in trouble.
export async function shopPrinterProblem(shopId) {
  if (!shopId) return null;
  const { rows } = await query(
    `SELECT printer_state, printer_state_since FROM printers
     WHERE shop_id=$1 AND kind = (SELECT print_mode FROM shops WHERE id=$1) AND last_seen > now() - interval '6 minutes'`, [shopId]);
  if (!rows.length) return null;
  const bad = rows.filter(r => (r.printer_state === 'offline' || r.printer_state === 'error') && r.printer_state_since && Date.now() - new Date(r.printer_state_since).getTime() > 2 * 60000);
  return bad.length === rows.length ? bad[0].printer_state : null;
}

// ---- Printers ----
export async function registerPrinter({ shopId, printerId, name }) {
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
  const state = ['connected', 'connecting', 'down', 'off'].includes(push) ? push : null;
  const ver = version ? String(version).slice(0, 20) : null;
  const { rows } = await query(
    `UPDATE printers SET
       push_changed_at = CASE WHEN $2::text IS NOT NULL AND push_state IS DISTINCT FROM $2::text THEN now() ELSE push_changed_at END,
       printer_state_since = CASE WHEN $5::text IS NOT NULL AND printer_state IS DISTINCT FROM $5::text THEN now() ELSE printer_state_since END,
       printer_state = COALESCE($5::text, printer_state),
       push_state = COALESCE($2::text, push_state),
       agent_version = COALESCE($3::text, agent_version),
       push_reason = CASE WHEN $2::text = 'connected' THEN NULL WHEN $4::text <> '' THEN $4::text ELSE push_reason END
     WHERE id=$1
     RETURNING id, shop_id, name, printer_state, printer_state_since,
       kind = (SELECT print_mode FROM shops WHERE shops.id = printers.shop_id) AS in_use`, [printerId, state, ver, reason ? String(reason).replace(/[^\x20-\x7E]/g, '').slice(0, 200) : '', ['ready', 'offline', 'error', 'unknown'].includes(printerState) ? printerState : null]);
  // Needs attention: the printer the shop prints with has been stopped for 3+ minutes, or paid
  // orders are not printing. Each alert is rate-limited, so heartbeats can call this every time.
  const p = rows[0];
  if (!p?.shop_id || !p.in_use) return;
  if (['offline', 'error'].includes(p.printer_state) && p.printer_state_since && new Date(p.printer_state_since) < Date.now() - 3 * 60_000) await alertPrinterTrouble(p);
  await alertStuckOrders(p.shop_id);
}

export async function heartbeatPrinter(printerId) {
  await query(
    `UPDATE printers SET status='online',last_seen=now() WHERE id=$1`,
    [printerId]
  );
}

// What the owner page shows for each printer, worked out now rather than read from stored fields:
//  status     'online' only when the PC app was heard from in the last 6 minutes (the same rule the shop list
//             and checkout use). The stored status column is set to online on every check-in and never
//             cleared, so a PC switched off days ago still read "Online".
//  jobs_today orders this printer printed since midnight India time. The stored jobs_today counter was
//             only ever added to and never reset, so it showed every order since the printer was added.
//  push_state only while online; an offline PC has no live connection, whatever it last reported.
// (These come after p.*; the database driver keeps the last column of a name, so they replace the stored ones.)
const PRINTER_VIEW = `p.*,
  CASE WHEN p.last_seen > now() - interval '6 minutes' THEN 'online' ELSE 'offline' END AS status,
  (SELECT count(*)::int FROM jobs j WHERE j.printer_id = p.id AND j.status = 'printed'
     AND (j.printed_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date) AS jobs_today,
  CASE WHEN p.last_seen > now() - interval '6 minutes' THEN p.push_state ELSE NULL END AS push_state`;

export async function listPrinters(shopId) {
  const { rows } = shopId
    ? await query(`SELECT ${PRINTER_VIEW} FROM printers p WHERE p.shop_id=$1 ORDER BY p.created_at ASC`, [shopId])
    : await query(`SELECT ${PRINTER_VIEW},s.name as shop_name,s.slug FROM printers p JOIN shops s ON p.shop_id=s.id ORDER BY s.name,p.name`);
  return rows;
}

// New printer allowed for this shop's plan? Printers not seen for 14 days do not count.
export async function printerSlotFree(shopId, printerId, name, max) {
  const { rows: ex } = await query(`SELECT 1 FROM printers WHERE shop_id=$1 AND (id::text=$2 OR name=$3) LIMIT 1`, [shopId, String(printerId || ''), name]);
  if (ex[0]) return true;
  const { rows } = await query(`SELECT COUNT(*)::int AS n FROM printers WHERE shop_id=$1 AND last_seen > now() - interval '14 days'`, [shopId]);
  return rows[0].n < max;
}
