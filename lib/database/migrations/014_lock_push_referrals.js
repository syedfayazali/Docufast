// Migration 014: turn on row level security for the two tables that were made without it.
// The server reaches the database as the table owner, so it keeps working exactly as before;
// the public Supabase API (anon key) can no longer read or change these tables.
export default {
  id: '014_lock_push_referrals',
  statements: [
    [`ALTER TABLE IF EXISTS push_tokens ENABLE ROW LEVEL SECURITY`],
    [`ALTER TABLE IF EXISTS referrals ENABLE ROW LEVEL SECURITY`],
  ],
};
