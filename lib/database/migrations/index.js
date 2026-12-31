// Every migration, in order. To change the database: add 00N_short_name.js
// (export default { id: '00N_short_name', statements: [[sql, params?], ...] })
// and append it here. Never edit or reorder a migration that has gone live.
import m001 from './001_baseline';
import m002 from './002_print_mode';
import m003 from './003_push_tokens';
import m004 from './004_pricing';
import m005 from './005_referrals';
import m006 from './006_rider_google';
import m007 from './007_file_signature';
import m008 from './008_customer_push';
import m009 from './009_job_source';
import m010 from './010_printer_abilities';
import m011 from './011_glossy_paper';
import m012 from './012_receipts_sent';
import m013 from './013_rider_profile';
import m014 from './014_lock_push_referrals';
import m015 from './015_admin_audit';
import m016 from './016_demo_accounts';
import m017 from './017_app_feedback';
import m018 from './018_finishing';
import m019 from './019_scans';
import m020 from './020_scan_finish';
import m021 from './021_scan_busy';
import m022 from './022_scan_email';
import m023 from './023_remote_scan';
import m024 from './024_shop_timing';
import m025 from './025_scan_collected';
import m026 from './026_print_options';
import m027 from './027_hand_duplex';
import m028 from './028_shop_closed';
import m029 from './029_owner_totp';

export const MIGRATIONS = [m001, m002, m003, m004, m005, m006, m007, m008, m009, m010, m011, m012, m013, m014, m015, m016, m017, m018, m019, m020, m021, m022, m023, m024, m025, m026, m027, m028, m029];
