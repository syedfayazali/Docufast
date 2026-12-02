// Database access used by every module: query helpers that wait for migrations.
import { ready } from '@/lib/database';
import { rawQuery } from '@/lib/database/client';

export async function query(text, params) { return rawQuery(text, params); }

// For small read-only reports outside this file (e.g. the alert job).
export async function dbQuery(text, params) { await ensureSchema(); return query(text, params); }

// The schema now lives in lib/database/migrations. Kept under this name so the
// existing callers keep working; it waits for pending migrations (once per instance).
export async function ensureSchema() { return ready(); }

// Converts a timestamp to India time inside SQL.
export const IST = `AT TIME ZONE 'Asia/Kolkata'`;

export async function ensureLocalSchema() { return ensureSchema(); }

export const run = async (sql, params) => { await ensureLocalSchema(); return dbQuery(sql, params); };
