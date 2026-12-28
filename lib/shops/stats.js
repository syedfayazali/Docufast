// Numbers for the shop portal: today and insights.
import { IST, query } from '@/lib/core/db';

// ---- Shop analytics (one shop only) ----
// Orders = paid or printed jobs, counted on the day and hour they were created, in India time.
// Revenue counts only printed jobs (money the shop actually earned); refunded jobs are left out.
export async function getShopAnalytics(shopId, days = 30) {
  days = Math.min(180, Math.max(7, parseInt(days, 10) || 30));
  const span = String(days);
  const [daily, hours, weekdays, mix, prev, src] = await Promise.all([
    query(`SELECT (created_at ${IST})::date AS d, COUNT(*) AS orders,
                  COALESCE(SUM(amount) FILTER (WHERE status='printed'),0) AS revenue,
                  COALESCE(SUM(pages*copies) FILTER (WHERE status='printed' AND service_id IS DISTINCT FROM 'scan'),0) AS pages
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
                  COALESCE(SUM(pages*copies) FILTER (WHERE status='printed' AND service_id IS DISTINCT FROM 'scan'),0) AS pages
           FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed') AND created_at >= now() - ($2 || ' days')::interval`, [shopId, span]),
    query(`SELECT COUNT(*) AS orders, COALESCE(SUM(amount) FILTER (WHERE status='printed'),0) AS revenue
           FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed')
             AND created_at >= now() - ($2 || ' days')::interval * 2 AND created_at < now() - ($2 || ' days')::interval`, [shopId, span]),
    // Where orders came from: the DocuFast WhatsApp bot, the DocuFast app, or the shop's own page / QR.
    query(`SELECT COUNT(*) FILTER (WHERE source='whatsapp') AS whatsapp,
                  COUNT(*) FILTER (WHERE source IS DISTINCT FROM 'whatsapp' AND app_ref IS NOT NULL) AS app,
                  COUNT(*) FILTER (WHERE source IS DISTINCT FROM 'whatsapp' AND app_ref IS NULL) AS web,
                  COALESCE(SUM(amount) FILTER (WHERE source='whatsapp' AND status='printed'),0) AS whatsapp_revenue
           FROM jobs WHERE shop_id=$1 AND status IN ('paid','printed') AND created_at >= now() - ($2 || ' days')::interval`, [shopId, span]),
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
    sources: { whatsapp: parseInt(src.rows[0]?.whatsapp) || 0, app: parseInt(src.rows[0]?.app) || 0, web: parseInt(src.rows[0]?.web) || 0, whatsappRevenue: parseInt(src.rows[0]?.whatsapp_revenue) || 0 },
    previous: { orders: parseInt(prev.rows[0]?.orders) || 0, revenue: parseInt(prev.rows[0]?.revenue) || 0 },
    daily: daily.rows.map(r => ({ d: typeof r.d === 'string' ? r.d : new Date(r.d).toISOString().slice(0, 10), orders: parseInt(r.orders), revenue: parseInt(r.revenue), pages: parseInt(r.pages) })),
  };
}

// Today's numbers for a shop's dashboard (India time), plus printer presence.
export async function getShopToday(shopId) {
  const day = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
  const [t, p] = await Promise.all([
    query(`SELECT COUNT(*) FILTER (WHERE status IN ('paid','printed')) AS jobs,
                  COALESCE(SUM(pages*copies) FILTER (WHERE status='printed' AND service_id IS DISTINCT FROM 'scan'),0) AS pages,
                  COALESCE(SUM(amount) FILTER (WHERE status='printed'),0) AS money
           FROM jobs WHERE shop_id=$1 AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = ${day}`, [shopId]),
    query(`SELECT COUNT(*) FILTER (WHERE last_seen > now() - interval '6 minutes') AS online, COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE last_seen > now() - interval '6 minutes' AND printer_state IN ('offline','error')) AS troubled
           FROM printers WHERE shop_id=$1 AND kind = (SELECT print_mode FROM shops WHERE id=$1)`, [shopId]),   // only the device it prints from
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
