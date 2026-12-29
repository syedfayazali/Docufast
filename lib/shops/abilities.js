// What a shop can print: colour, double-sided. Customers are only offered options the shop can do,
// and the server refuses an order that asks for anything else.
//   Detected: the DocuFast PC app reports each printer's abilities (printers.caps) from Windows.
//   Owner:    shops.cap_color / cap_duplex = 'auto' (use what was detected) | 'yes' | 'no'.
// When nothing is known (phone printing, older PC app, Windows could not tell) the option is offered.
import { query } from '@/lib/core/db';

import { CAP_CHOICES, DUPLEX_CHOICES, abilitiesOf } from '@/lib/shops/abilityRules';
export { CAP_CHOICES, DUPLEX_CHOICES, abilitiesOf, cleanCaps, abilityProblem } from '@/lib/shops/abilityRules';

// SQL columns for a shop row aliased "s": what its printers reported in the last 30 days.
export const DETECTED_FIELDS = `
  (SELECT bool_or((p.caps->>'color')::boolean) FROM printers p WHERE p.shop_id=s.id AND p.kind = s.print_mode
     AND p.last_seen > now() - interval '30 days' AND p.caps->>'color' IN ('true','false')) AS det_color,
  (SELECT bool_or((p.caps->>'duplex')::boolean) FROM printers p WHERE p.shop_id=s.id AND p.kind = s.print_mode
     AND p.last_seen > now() - interval '30 days' AND p.caps->>'duplex' IN ('true','false')) AS det_duplex,
  (SELECT COALESCE(jsonb_agg(DISTINCT x), '[]'::jsonb) FROM printers p, jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.caps->'papers') = 'array' THEN p.caps->'papers' ELSE '[]'::jsonb END) x
     WHERE p.shop_id=s.id AND p.kind = s.print_mode AND p.last_seen > now() - interval '30 days') AS det_papers`;


export async function shopAbilities(shopId) {
  if (!shopId) return { color: true, duplex: true, hand: false, papers: [], detected: { color: null, duplex: null }, choice: { color: 'auto', duplex: 'auto' } };
  const { rows } = await query(`SELECT s.cap_color, s.cap_duplex, ${DETECTED_FIELDS} FROM shops s WHERE s.id=$1`, [shopId]);
  const r = rows[0] || {};
  return {
    ...abilitiesOf(r),
    papers: Array.isArray(r.det_papers) ? r.det_papers.filter((x) => x === 'legal' || x === 'a3') : [],
    detected: { color: r.det_color ?? null, duplex: r.det_duplex ?? null },
    choice: { color: r.cap_color || 'auto', duplex: r.cap_duplex || 'auto' },
  };
}

export async function setShopAbilities(shopId, { color, duplex }) {
  if (color !== undefined && !CAP_CHOICES.includes(color)) throw new Error('Choose Auto, Yes or No for colour.');
  if (duplex !== undefined && !DUPLEX_CHOICES.includes(duplex)) throw new Error('Choose Auto, Yes, No or By hand for double-sided.');
  await query(`UPDATE shops SET cap_color = COALESCE($2, cap_color), cap_duplex = COALESCE($3, cap_duplex) WHERE id=$1`,
    [shopId, color ?? null, duplex ?? null]);
  return shopAbilities(shopId);
}

