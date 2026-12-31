// Imports the Base44 "DocuFast Business Suite" backup (docufast-backup-v1 JSON) into the customer-app
// database tables made by the app's migration 033 (biz_customers, biz_products, biz_invoices, ...).
//
// Run on the Oracle server, where APP_DATABASE_URL is set in /etc/docufast/print.env:
//   (set -a; . /etc/docufast/print.env; set +a; node scripts/import-business-backup.mjs ~/backup.json --dry-run)
//   (set -a; . /etc/docufast/print.env; set +a; node scripts/import-business-backup.mjs ~/backup.json)
//
// Safe to run again: every row keeps its Base44 id in legacy_id, so a second run updates instead of
// duplicating. Everything goes in ONE transaction: if anything fails, nothing is saved.
// At the end it checks the counts and the invoice total against the backup and prints only numbers,
// never customer names, phones or employee bank details.
import fs from 'fs';
import pg from 'pg';

const file = process.argv[2];
const dry = process.argv.includes('--dry-run');
const url = (process.env.IMPORT_DATABASE_URL || process.env.APP_DATABASE_URL || '').trim();
if (!file) { console.error('usage: node scripts/import-business-backup.mjs <backup.json> [--dry-run]'); process.exit(2); }
if (!/^postgres(ql)?:\/\//.test(url)) { console.error('import: APP_DATABASE_URL (or IMPORT_DATABASE_URL) must be a postgresql:// address'); process.exit(2); }

const B = JSON.parse(fs.readFileSync(file, 'utf8'));
if (B.format !== 'docufast-backup-v1') { console.error('import: not a docufast-backup-v1 file'); process.exit(2); }
const E = B.entities || {};
const arr = (k) => (Array.isArray(E[k]) ? E[k].filter((r) => !r.is_sample) : []);
const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? 0 : Number(v));
const txt = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());
const day = (v) => (txt(v) ? String(v).slice(0, 10) : null);
const ts = (v) => (txt(v) ? new Date(v).toISOString() : new Date().toISOString());
const phone10 = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : null; };
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];

const client = new pg.Client({ connectionString: url, ssl: /localhost|127\.0\.0\.1|\/var\/run/.test(url) ? false : { rejectUnauthorized: false } });
await client.connect();

async function upsert(table, cols, rows) {
  let n = 0;
  for (const r of rows) {
    const vals = cols.map((c) => r[c]);
    const ph = cols.map((_, i) => `$${i + 1}`);
    const upd = cols.filter((c) => c !== 'legacy_id').map((c) => `${c} = excluded.${c}`);
    await client.query(`insert into public.${table} (${cols.join(',')}) values (${ph.join(',')}) on conflict (legacy_id) do update set ${upd.join(', ')}`, vals);
    n++;
  }
  return n;
}

const out = {};
try {
  await client.query('begin');

  // Customers
  const customers = arr('Customer').map((c) => ({
    legacy_id: c.id, name: txt(c.name) || 'Customer', phone: phone10(c.phone) || txt(c.phone), email: txt(c.email), company: txt(c.company),
    address: txt(c.address), city: txt(c.city), state: txt(c.state), gst_number: txt(c.gst_number), status: txt(c.status) || 'active',
    notes: txt(c.notes), created_date: ts(c.created_date),
  }));
  // The old CRM has duplicates. Same phone AND same name = one person: keep the oldest, point the others' bills at it.
  // Same phone, different name (family members often share a phone): keep both, mark for review.
  const key = (c) => (c.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const custAlias = new Map(); const keepCust = []; out.customers_merged = 0; out.customers_flagged = 0;
  const byPhone = new Map();
  for (const c of [...customers].sort((a, b) => a.created_date.localeCompare(b.created_date))) {
    const same = c.phone && (byPhone.get(c.phone) || []).find((k) => key(k) === key(c));
    if (same) { custAlias.set(c.legacy_id, same.legacy_id); same.notes = [same.notes, c.notes].filter(Boolean).join(' · ') || null; out.customers_merged++; continue; }
    const others = c.phone ? byPhone.get(c.phone) || [] : [];
    if (others.length) { c.review_note = `Same phone as ${others.map((o) => o.name).join(', ')}`; for (const o of others) o.review_note = o.review_note || `Same phone as ${c.name}`; out.customers_flagged += 1 + others.length; }
    if (c.phone) byPhone.set(c.phone, [...others, c]);
    keepCust.push(c);
  }
  for (const c of keepCust) c.review_note = c.review_note || null;
  out.customers = await upsert('biz_customers', Object.keys(keepCust[0] || { legacy_id: 0 }).concat(keepCust[0] && !('review_note' in keepCust[0]) ? ['review_note'] : []), keepCust);

  // Match to app customers by phone (profiles.phone if that column exists)
  const hasPhone = (await client.query(`select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='phone'`)).rowCount > 0;
  if (hasPhone) {
    const m = await client.query(`update public.biz_customers b set profile_id = p.id from public.profiles p
      where b.profile_id is null and b.phone is not null and right(regexp_replace(coalesce(p.phone,''), '\\D', '', 'g'), 10) = b.phone`);
    out.matched_to_app_customers = m.rowCount;
  }

  // Products / services
  const products = arr('Product').map((p) => {
    let fees = Array.isArray(p.application_fees) ? p.application_fees.filter((f) => f && num(f.amount) > 0).map((f) => ({ name: txt(f.name) || 'Government fee', amount: num(f.amount) })) : [];
    if (!fees.length && num(p.application_fee) > 0) fees = [{ name: 'Government fee', amount: num(p.application_fee) }];
    return { legacy_id: p.id, name: txt(p.name) || 'Service', category: txt(p.category) || 'other', description: txt(p.description), price: num(p.price),
      unit: txt(p.unit) || 'service', is_service: p.is_service !== false, stock_quantity: p.stock_quantity === undefined || p.stock_quantity === null ? null : num(p.stock_quantity),
      hsn_code: txt(p.hsn_code), gst_rate: num(p.gst_rate), application_fees: JSON.stringify(fees), status: txt(p.status) || 'active', created_date: ts(p.created_date) };
  });
  // Same service entered twice (e.g. "CASTE CERTIFICATE" at two prices, "Aadhaar/ADHAAR card print"): keep both, mark for review.
  const pkey = (n) => n.toLowerCase().replace(/a+dh+a+r/g, 'aadhar').replace(/[^a-z0-9]/g, '');
  const groups = new Map(); for (const p of products) groups.set(pkey(p.name), [...(groups.get(pkey(p.name)) || []), p]);
  out.services_flagged = 0;
  for (const p of products) { const g = groups.get(pkey(p.name)); p.review_note = g.length > 1 ? `Entered ${g.length} times: ${g.map((x) => `${x.name} ₹${x.price}`).join(', ')}` : null; if (g.length > 1) out.services_flagged++; }
  out.services = await upsert('biz_products', Object.keys(products[0] || { legacy_id: 0 }), products);

  // Map ids for invoices
  const custMap = new Map((await client.query('select id, legacy_id from public.biz_customers where legacy_id is not null')).rows.map((r) => [r.legacy_id, r.id]));
  const prodMap = new Map((await client.query('select id, legacy_id from public.biz_products where legacy_id is not null')).rows.map((r) => [r.legacy_id, r.id]));

  const invoices = arr('Invoice').map((i) => ({
    legacy_id: i.id, document_type: i.document_type === 'quotation' ? 'quotation' : 'invoice', invoice_number: txt(i.invoice_number) || `DF-LEGACY-${i.id}`,
    customer_id: custMap.get(custAlias.get(i.customer_id) || i.customer_id) || null, customer_name: txt(i.customer_name), customer_phone: phone10(i.customer_phone) || txt(i.customer_phone),
    customer_email: txt(i.customer_email), customer_gst: txt(i.customer_gst), customer_address: txt(i.customer_address),
    date: day(i.date) || day(i.created_date), due_date: day(i.due_date),
    items: JSON.stringify((i.items || []).map((it) => ({ product_id: prodMap.get(it.product_id) || null, product_name: txt(it.product_name), size_type: txt(it.size_type),
      quantity: num(it.quantity), unit_price: num(it.unit_price), gst_rate: num(it.gst_rate), gst_amount: num(it.gst_amount), total: num(it.total) }))),
    subtotal: num(i.subtotal), total_gst: num(i.total_gst), govt_fees: num(i.govt_agent_fees), printing_charges: num(i.printing_charges), postal_charges: num(i.postal_charges),
    discount: num(i.discount), total_amount: num(i.total_amount), advance_payment: num(i.advance_payment), delivery_through: txt(i.delivery_through),
    quotation_validity: i.quotation_validity ? num(i.quotation_validity) : null,
    status: ['draft','sent','paid','overdue','cancelled'].includes(i.status) ? i.status : 'paid', payment_method: txt(i.payment_method), notes: txt(i.notes), created_date: ts(i.created_date),
  }));
  // Bills whose customer was deleted in the old CRM: find them by phone, or add them back from the bill's details.
  out.customers_restored = 0;
  for (const i of invoices) {
    if (i.customer_id || !i.customer_name) continue;
    const found = i.customer_phone ? (await client.query('select id from public.biz_customers where phone = $1 order by created_date limit 1', [i.customer_phone])).rows[0] : null;
    if (found) { i.customer_id = found.id; continue; }
    const r = await client.query(`insert into public.biz_customers (legacy_id, name, phone, email, address, notes, created_date) values ($1,$2,$3,$4,$5,$6,$7)
      on conflict (legacy_id) do update set name = excluded.name returning id`,
      ['restored-' + i.legacy_id, i.customer_name, i.customer_phone, i.customer_email, i.customer_address, 'Added back from bill ' + i.invoice_number + ' (deleted in the old CRM).', i.created_date]);
    i.customer_id = r.rows[0].id; out.customers_restored++;
  }
  // The old system let two bills share a number (e.g. DF-0104 twice). Keep both: the later one gets "-B".
  const seen = new Map(); out.renumbered = [];
  for (const i of [...invoices].sort((a, b) => a.created_date.localeCompare(b.created_date))) {
    const n = seen.get(i.invoice_number) || 0; seen.set(i.invoice_number, n + 1);
    if (n > 0) { const was = i.invoice_number; i.invoice_number = `${was}-${String.fromCharCode(65 + n)}`; i.notes = [i.notes, `Number ${was} was used twice in the old system.`].filter(Boolean).join(' '); out.renumbered.push(`${was} -> ${i.invoice_number}`); }
  }
  out.invoices = await upsert('biz_invoices', Object.keys(invoices[0] || { legacy_id: 0 }), invoices);

  // Continue the numbering after the highest DF- / QT- number
  const maxOf = (prefix, type) => Math.max(0, ...invoices.filter((i) => i.document_type === type).map((i) => Number((i.invoice_number.match(new RegExp('^' + prefix + '-(\\d+)')) || [])[1] || 0)));
  const nextInv = maxOf('DF', 'invoice'), nextQt = maxOf('QT', 'quotation');
  await client.query(`insert into public.biz_counters (key, value) values ('invoice', $1) on conflict (key) do update set value = greatest(public.biz_counters.value, excluded.value)`, [nextInv]);
  await client.query(`insert into public.biz_counters (key, value) values ('quotation', $1) on conflict (key) do update set value = greatest(public.biz_counters.value, excluded.value)`, [nextQt]);
  const used = new Set(invoices.filter((i) => i.document_type === 'invoice').map((i) => Number((i.invoice_number.match(/^DF-(\d+)/) || [])[1] || 0)));
  out.missing_numbers = [...Array(nextInv).keys()].map((n) => n + 1).filter((n) => !used.has(n)).map((n) => 'DF-' + String(n).padStart(4, '0'));
  out.next_bill_number = 'DF-' + String(nextInv + 1).padStart(4, '0');

  const shipments = arr('Shipment').map((s) => ({ legacy_id: s.id, dfi_barcode: txt(s.dfi_barcode), tracking_number: txt(s.tracking_number), courier: txt(s.courier),
    customer_name: txt(s.customer_name), customer_phone: phone10(s.customer_phone) || txt(s.customer_phone), invoice_number: txt(s.invoice_number), status: txt(s.status) || 'booked',
    booked_date: day(s.booked_date), delivered_date: day(s.delivered_date), notes: txt(s.notes), created_date: ts(s.created_date) }));
  out.shipments = await upsert('biz_shipments', Object.keys(shipments[0] || { legacy_id: 0 }), shipments);

  const expenses = arr('Expense').map((x) => ({ legacy_id: x.id, title: txt(x.title) || 'Expense', category: txt(x.category) || 'other', amount: num(x.amount),
    date: day(x.date) || day(x.created_date), payment_method: txt(x.payment_method), notes: txt(x.notes), receipt_url: txt(x.receipt_url), created_date: ts(x.created_date) }));
  out.expenses = await upsert('biz_expenses', Object.keys(expenses[0] || { legacy_id: 0 }), expenses);

  const leads = arr('Lead').map((l) => ({ legacy_id: l.id, name: txt(l.name) || 'Lead', phone: phone10(l.phone) || txt(l.phone), email: txt(l.email), company: txt(l.company),
    status: ['new','contacted','qualified','proposal','won','lost'].includes(l.status) ? l.status : 'new', value: l.value ? num(l.value) : null, source: txt(l.source),
    notes: txt(l.notes), expected_close_date: day(l.expected_close_date), created_date: ts(l.created_date) }));
  out.leads = leads.length ? await upsert('biz_leads', Object.keys(leads[0]), leads) : 0;

  const emps = arr('Employee');
  const employees = emps.map((e) => ({ legacy_id: e.id, employee_code: txt(e.employee_id), name: txt(e.name) || 'Employee', designation: txt(e.designation), department: txt(e.department),
    joining_date: day(e.joining_date), phone: txt(e.phone), email: txt(e.email), status: txt(e.status) || 'active', basic_salary: num(e.basic_salary), hra: num(e.hra),
    conveyance_allowance: num(e.conveyance_allowance), medical_allowance: num(e.medical_allowance), special_allowance: num(e.special_allowance),
    pf_on: num(e.pf_deduction) > 0, esi_on: num(e.esi_deduction) > 0, tds: num(e.tds), bank_name: txt(e.bank_name), created_date: ts(e.created_date) }));
  out.employees = employees.length ? await upsert('biz_employees', Object.keys(employees[0]), employees) : 0;
  const empMap = new Map((await client.query('select id, legacy_id from public.biz_employees where legacy_id is not null')).rows.map((r) => [r.legacy_id, r.id]));
  for (const e of emps) {   // private numbers: owner-only table
    if (!txt(e.pan_number) && !txt(e.bank_account_number) && !txt(e.ifsc_code)) continue;
    await client.query(`insert into public.biz_employee_private (employee_id, pan_number, bank_account_number, ifsc_code) values ($1,$2,$3,$4)
      on conflict (employee_id) do update set pan_number = excluded.pan_number, bank_account_number = excluded.bank_account_number, ifsc_code = excluded.ifsc_code`,
      [empMap.get(e.id), txt(e.pan_number), txt(e.bank_account_number), txt(e.ifsc_code)]);
  }

  const payslips = arr('Payslip').map((p) => ({ legacy_id: p.id, employee_id: empMap.get(p.employee_ref_id) || null, employee_name: txt(p.employee_name), employee_code: txt(p.employee_code),
    period_month: Math.max(1, MONTHS.indexOf(String(p.pay_period_month || '').toLowerCase()) + 1 || Number(p.pay_period_month) || 1), period_year: num(p.pay_period_year) || new Date().getFullYear(),
    basic: num(p.basic), hra: num(p.hra), conveyance_allowance: num(p.conveyance_allowance), medical_allowance: num(p.medical_allowance), special_allowance: num(p.special_allowance),
    overtime: num(p.overtime), pf: num(p.pf), esi: num(p.esi), professional_tax: num(p.professional_tax), tds: num(p.tds), loan_deduction: num(p.loan_deduction),
    gross_earnings: num(p.gross_earnings), total_deductions: num(p.total_deductions), net_pay: num(p.net_pay), status: p.status === 'paid' ? 'paid' : 'draft',
    pay_date: day(p.pay_date), notes: txt(p.notes), created_date: ts(p.created_date) }));
  out.payslips = payslips.length ? await upsert('biz_payslips', Object.keys(payslips[0]), payslips) : 0;

  // ---- checks against the backup ----
  const count = async (t) => Number((await client.query(`select count(*) from public.${t} where legacy_id is not null`)).rows[0].count);
  const total = Number((await client.query(`select coalesce(sum(total_amount),0) s from public.biz_invoices where legacy_id is not null`)).rows[0].s);
  const restoredNow = Number((await client.query(`select count(*) from public.biz_customers where legacy_id like 'restored-%'`)).rows[0].count);
  const want = { biz_customers: keepCust.length + restoredNow, biz_products: products.length, biz_invoices: invoices.length, biz_shipments: shipments.length, biz_expenses: expenses.length, biz_employees: employees.length, biz_payslips: payslips.length };
  const checks = [];
  for (const [t, n] of Object.entries(want)) { const got = await count(t); checks.push([t, got, n, got === n]); }
  const wantTotal = Math.round(invoices.reduce((s, i) => s + i.total_amount, 0) * 100) / 100;
  checks.push(['invoice total ₹', Math.round(total * 100) / 100, wantTotal, Math.abs(total - wantTotal) < 0.01]);
  for (const [t, got, n, ok] of checks) console.log(`${ok ? 'ok ' : 'BAD'} ${t}: ${got} / ${n}`);
  console.log('summary', JSON.stringify(out));
  const allOk = checks.every((c) => c[3]);
  if (dry || !allOk) {
    await client.query('rollback');
    console.log(dry ? 'DRY RUN: nothing was saved.' : 'A check failed: nothing was saved.');
    process.exit(allOk ? 0 : 1);
  }
  await client.query('commit');
  console.log('IMPORT OK: saved.');
} catch (e) {
  await client.query('rollback').catch(() => {});
  console.error('import FAILED, nothing saved:', String(e.message || e).replace(/postgres(ql)?:\/\/\S+/g, '[url]'));
  process.exit(1);
} finally {
  await client.end();
}
