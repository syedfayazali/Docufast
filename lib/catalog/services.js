// Document services (Aadhaar, PAN, ...) and print tools offered on the order page.
import { ensureSchema, query } from '@/lib/core/db';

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
