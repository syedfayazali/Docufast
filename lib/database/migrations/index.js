// Every migration, in order. To change the database: add 00N_short_name.js
// (export default { id: '00N_short_name', statements: [[sql, params?], ...] })
// and append it here. Never edit or reorder a migration that has gone live.
import m001 from './001_baseline';
import m002 from './002_print_mode';
import m003 from './003_push_tokens';

export const MIGRATIONS = [m001, m002, m003];
