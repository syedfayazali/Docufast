// Database access for every module. query() waits for pending migrations the first
// time it runs in a server instance (lib/database), then goes straight to the pool.
import { ready } from '@/lib/database';
import { rawQuery } from '@/lib/database/client';

export async function query(text, params) { await ready(); return rawQuery(text, params); }

// Older names for the same thing, kept so every module reads the same.
export const dbQuery = query;
export const run = query;

// Converts a timestamp to India time inside SQL.
export const IST = `AT TIME ZONE 'Asia/Kolkata'`;
