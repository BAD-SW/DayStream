import type { PoolClient } from 'pg';
import { adminPool } from '../../src/db/pool';

/**
 * Removes what a test created in the development database (spec 51, gap 21; owner, 3 Dec 2026: the
 * tests clean up after themselves, no separate test database). Rows are deleted with everything that
 * points at them, worked out from the database's own foreign keys, so a new table needs no change here.
 *
 * Only pass what the test itself created: never the seed tenant, business or users, and never an id
 * another test file shares.
 */

interface ForeignKey { child: string; column: string; parentColumn: string; onDelete: string }

const FIXED_ID_PREFIX = '00000000-0000-0000-0000-';
/** The seed tenant and business: never removed, whatever a caller passes. */
const SEED_IDS = new Set([`${FIXED_ID_PREFIX}000000000001`, `${FIXED_ID_PREFIX}000000000002`]);

const keysCache = new Map<string, ForeignKey[]>();

/** The single-column foreign keys that point at a table. */
async function keysPointingAt(client: PoolClient, table: string): Promise<ForeignKey[]> {
  const cached = keysCache.get(table);
  if (cached) return cached;
  const { rows } = await client.query<ForeignKey>(
    `SELECT c.conrelid::regclass::text AS child, a.attname AS column, pa.attname AS "parentColumn", c.confdeltype AS "onDelete"
       FROM pg_constraint c
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
      WHERE c.contype = 'f' AND c.confrelid = $1::regclass AND array_length(c.conkey, 1) = 1`,
    [table],
  );
  keysCache.set(table, rows);
  return rows;
}

const quote = (name: string) => name.split('.').map((p) => `"${p.replace(/"/g, '""')}"`).join('.');

/**
 * Remove what stops the rows of `table` whose `column` is one of `values` from being deleted. Rows
 * linked ON DELETE CASCADE are left for the database to remove with their parent (some tables, such as
 * an appointment's history, only allow that), but whatever points at them is cleared first; rows linked
 * without a cascade are deleted here.
 */
async function clearDependents(client: PoolClient, table: string, column: string, values: string[], depth: number): Promise<void> {
  if (values.length === 0) return;
  if (depth > 40) throw new Error(`Clean-up went too deep at ${table}.${column}`);
  const where = `${quote(column)}::text = ANY($1::text[])`;
  for (const key of await keysPointingAt(client, table)) {
    // SET NULL / SET DEFAULT: the database lets go of the link itself.
    if (key.onDelete === 'n' || key.onDelete === 'd') continue;
    const { rows } = await client.query<{ v: string }>(
      `SELECT DISTINCT ${quote(key.parentColumn)}::text AS v FROM ${quote(table)} WHERE ${where} AND ${quote(key.parentColumn)} IS NOT NULL`,
      [values],
    );
    const parents = rows.map((r) => r.v);
    // A table pointing at itself (a parent row) recurses too, down to rows with no children.
    if (key.onDelete === 'c') await clearDependents(client, key.child, key.column, parents, depth + 1);
    else await purge(client, key.child, key.column, parents, depth + 1);
  }
}

/** Delete the rows of `table` whose `column` is one of `values`, after the rows that point at them. */
async function purge(client: PoolClient, table: string, column: string, values: string[], depth = 0): Promise<number> {
  if (values.length === 0) return 0;
  await clearDependents(client, table, column, values, depth);
  const res = await client.query(`DELETE FROM ${quote(table)} WHERE ${quote(column)}::text = ANY($1::text[])`, [values]);
  return res.rowCount ?? 0;
}

export interface TestData {
  businessIds?: Array<string | null | undefined>;
  tenantIds?: Array<string | null | undefined>;
  userIds?: Array<string | null | undefined>;
  userEmails?: string[];
  /** Customers a test made in a business it does not own (for example the seed business). */
  customerIds?: Array<string | null | undefined>;
}

/**
 * Remove test businesses, tenants and users with everything that belongs to them (their staff logins
 * too). One transaction: on any error nothing is removed and the error is thrown.
 */
export async function removeTestData(data: TestData): Promise<void> {
  const clean = (ids?: Array<string | null | undefined>) => [...new Set((ids ?? []).filter((x): x is string => !!x && !SEED_IDS.has(x)))];
  const businessIds = clean(data.businessIds);
  const tenantIds = clean(data.tenantIds);
  const client = await adminPool.connect();
  try {
    await client.query('BEGIN');
    const userIds = clean(data.userIds);
    if (data.userEmails?.length) {
      const { rows } = await client.query<{ id: string }>(`SELECT id FROM usr_users WHERE email = ANY($1::text[])`, [data.userEmails]);
      userIds.push(...rows.map((r) => r.id));
    }
    // The logins of the businesses go with them (that link is SET NULL, so they would stay).
    if (businessIds.length) {
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM usr_users WHERE business_id::text = ANY($1::text[])`, [businessIds]);
      userIds.push(...rows.map((r) => r.id));
    }
    // Fixed ids (00000000-0000-0000-0000-…) are the seed accounts or fixtures several test files share:
    // never removed here, so one file finishing cannot pull them from under another.
    await purge(client, 'usr_users', 'id', clean(userIds).filter((id) => !id.startsWith(FIXED_ID_PREFIX)));
    await purge(client, 'cus_customers', 'id', clean(data.customerIds));
    await purge(client, 'sys_businesses', 'id', businessIds);
    if (tenantIds.length) {
      const { rows } = await client.query<{ id: string }>(`SELECT id FROM sys_businesses WHERE tenant_id::text = ANY($1::text[])`, [tenantIds]);
      await purge(client, 'sys_businesses', 'id', rows.map((r) => r.id));
      await purge(client, 'sys_tenants', 'id', tenantIds);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
