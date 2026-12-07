import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

/** Read-mostly access to the local dev database, for cross-checks and test set-up (as the API runners do). */
function env(): Record<string, string> {
  const out: Record<string, string> = {};
  const file = path.resolve(__dirname, '../../../.env');
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

let pool: Pool | null = null;
export async function db<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  if (!pool) {
    const e = env();
    if (!/^(localhost|127\.0\.0\.1)$/.test(e.DB_HOST || 'localhost')) throw new Error('db helper is for the local database only');
    pool = new Pool({ host: e.DB_HOST, port: Number(e.DB_PORT), user: e.DB_USER, password: e.DB_PASSWORD, database: e.DB_NAME, max: 2 });
  }
  return (await pool.query(sql, params)).rows as T[];
}
export async function closeDb() { if (pool) { await pool.end(); pool = null; } }
