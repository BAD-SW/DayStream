import { adminPool } from '../db/pool';
import { logAudit } from './audit.service';
import { msg } from '../i18n';

/**
 * A business's event categories (spec 51, gap 6, criterion 11): its own names for its events, used for
 * reporting, filtering and the calendar colour, in place of event types. There is no difference between
 * a class and a workshop; a business names its categories as it likes (Yoga, Running club, Workshops).
 */

export class EventCategoryError extends Error {
  constructor(message: string, public status = 400, public code = 'VALIDATION_ERROR') { super(message); }
}

export interface EventCategory {
  id: string; business_id: string; name: string; description: string | null; colour: string | null;
  display_order: number; status: 'active' | 'archived'; events: number;
}

const COLOUR = /^#[0-9a-fA-F]{6}$/;

export async function listCategories(businessId: string, opts: { includeArchived?: boolean } = {}): Promise<EventCategory[]> {
  const { rows } = await adminPool.query<EventCategory>(
    `SELECT c.id, c.business_id, c.name, c.description, c.colour, c.display_order, c.status,
            (SELECT COUNT(*)::int FROM evt_events e WHERE e.category_id = c.id AND e.deleted_at IS NULL) AS events
       FROM evt_categories c
      WHERE c.business_id = $1 ${opts.includeArchived ? '' : `AND c.status = 'active'`}
      ORDER BY c.display_order, LOWER(c.name)`,
    [businessId],
  );
  return rows;
}

function checkInput(input: { name?: string; colour?: string | null }): void {
  if (input.name !== undefined && !input.name.trim()) throw new EventCategoryError(msg('errors:eventCategories.nameRequired'));
  if (input.colour && !COLOUR.test(input.colour)) throw new EventCategoryError(msg('errors:eventCategories.colourInvalid'));
}

async function nameTaken(businessId: string, name: string, exceptId?: string): Promise<boolean> {
  const { rows } = await adminPool.query(
    `SELECT 1 FROM evt_categories WHERE business_id = $1 AND LOWER(name) = LOWER($2) AND status = 'active' AND ($3::uuid IS NULL OR id <> $3)`,
    [businessId, name.trim(), exceptId ?? null],
  );
  return rows.length > 0;
}

export async function createCategory(
  tenantId: string, businessId: string,
  input: { name: string; description?: string | null; colour?: string | null }, userId: string,
): Promise<EventCategory> {
  checkInput(input);
  if (!input.name) throw new EventCategoryError(msg('errors:eventCategories.nameRequired'));
  if (await nameTaken(businessId, input.name)) throw new EventCategoryError(msg('errors:eventCategories.nameTaken', { name: input.name.trim() }), 409, 'DUPLICATE');
  const { rows } = await adminPool.query(
    `INSERT INTO evt_categories (tenant_id, business_id, name, description, colour, display_order)
     VALUES ($1, $2, $3, $4, $5, COALESCE((SELECT MAX(display_order) + 1 FROM evt_categories WHERE business_id = $2), 0))
     RETURNING id`,
    [tenantId, businessId, input.name.trim(), input.description || null, input.colour || null],
  );
  await logAudit({ tenantId, userId, action: 'event_category.created', resourceType: 'event_category', resourceId: rows[0].id, details: { name: input.name.trim() } });
  return (await listCategories(businessId, { includeArchived: true })).find((c) => c.id === rows[0].id)!;
}

export async function updateCategory(
  id: string, tenantId: string, businessId: string,
  input: { name?: string; description?: string | null; colour?: string | null; display_order?: number; status?: 'active' | 'archived' },
  userId: string,
): Promise<EventCategory | null> {
  checkInput(input);
  if (input.name !== undefined && await nameTaken(businessId, input.name, id)) {
    throw new EventCategoryError(msg('errors:eventCategories.nameTaken', { name: input.name.trim() }), 409, 'DUPLICATE');
  }
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
  if (input.name !== undefined) set('name', input.name.trim());
  if (input.description !== undefined) set('description', input.description || null);
  if (input.colour !== undefined) set('colour', input.colour || null);
  if (input.display_order !== undefined) set('display_order', input.display_order);
  if (input.status !== undefined) set('status', input.status);
  if (sets.length === 0) return (await listCategories(businessId, { includeArchived: true })).find((c) => c.id === id) ?? null;
  values.push(id, businessId);
  const { rowCount } = await adminPool.query(
    `UPDATE evt_categories SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${values.length - 1} AND business_id = $${values.length}`,
    values,
  );
  if (!rowCount) return null;
  await logAudit({ tenantId, userId, action: 'event_category.updated', resourceType: 'event_category', resourceId: id, details: input });
  return (await listCategories(businessId, { includeArchived: true })).find((c) => c.id === id) ?? null;
}

/** The category must be one of this business's active categories (or none). */
export async function assertCategory(categoryId: string | null | undefined, businessId: string): Promise<void> {
  if (!categoryId) return;
  const { rows } = await adminPool.query(
    `SELECT 1 FROM evt_categories WHERE id::text = $1 AND business_id = $2 AND status = 'active'`, [categoryId, businessId]);
  if (!rows.length) throw new EventCategoryError(msg('errors:eventCategories.notFound'), 404, 'NOT_FOUND');
}
