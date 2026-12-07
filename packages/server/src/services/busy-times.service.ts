import { adminPool } from '../db/pool';
import { localSlotMinutes } from '../utils/business-time';

/**
 * Time taken by events (spec 51, gap 6, design 6.4): an event takes the time of the staff assigned to it
 * and of the resources it uses (criteria 4, 5 and 14). Appointments read these blocks so no appointment
 * time is offered or saved over them; events read them, with appointments, to warn staff of a clash.
 * A cancelled or deleted event takes no time.
 */

export interface EventBlock {
  event_id: string;
  title: string;
  start_time: Date;
  end_time: Date;
  user_ids: string[];
  resource_ids: string[];
}

/** Statuses of an event that takes time (a draft is being planned with its staff and room). */
const TAKES_TIME = `e.status IN ('draft', 'published', 'completed') AND e.deleted_at IS NULL`;

/**
 * The events between `from` and `to` that take the time of any of these staff (user ids) or resources.
 * Without staff or resources nothing is asked for and nothing is returned.
 */
export async function eventBlocks(opts: {
  from: Date | string; to: Date | string; staffIds?: string[]; resourceIds?: string[]; excludeEventId?: string | null;
  /** Leave out this schedule's own sessions (when checking the schedule itself). */
  excludeScheduleId?: string | null;
}): Promise<EventBlock[]> {
  const staffIds = (opts.staffIds ?? []).filter(Boolean);
  const resourceIds = (opts.resourceIds ?? []).filter(Boolean);
  if (staffIds.length === 0 && resourceIds.length === 0) return [];
  const { rows } = await adminPool.query<EventBlock>(
    `SELECT e.id AS event_id, e.title, e.start_time, e.end_time,
            COALESCE((SELECT array_agg(s.user_id::text) FROM evt_event_staff s WHERE s.event_id = e.id), '{}') AS user_ids,
            COALESCE((SELECT array_agg(r.resource_id::text) FROM evt_event_resources r WHERE r.event_id = e.id), '{}') AS resource_ids
       FROM evt_events e
      WHERE ${TAKES_TIME}
        AND e.start_time < $2::timestamptz AND e.end_time > $1::timestamptz
        AND ($5::uuid IS NULL OR e.id <> $5)
        AND ($6::uuid IS NULL OR e.schedule_id IS DISTINCT FROM $6)
        AND (EXISTS (SELECT 1 FROM evt_event_staff s WHERE s.event_id = e.id AND s.user_id::text = ANY($3::text[]))
          OR EXISTS (SELECT 1 FROM evt_event_resources r WHERE r.event_id = e.id AND r.resource_id::text = ANY($4::text[])))`,
    [new Date(opts.from).toISOString(), new Date(opts.to).toISOString(), staffIds, resourceIds, opts.excludeEventId ?? null, opts.excludeScheduleId ?? null],
  );
  return rows.map((r) => ({ ...r, start_time: new Date(r.start_time), end_time: new Date(r.end_time) }));
}

/** The event (if any) that takes this staff member's time between `from` and `to`. */
export async function staffEventClash(userId: string, from: Date, to: Date): Promise<EventBlock | null> {
  return (await eventBlocks({ from, to, staffIds: [userId] }))[0] ?? null;
}

/** The event (if any) that uses this resource between `from` and `to`; an event takes the whole resource. */
export async function resourceEventClash(resourceId: string, from: Date, to: Date): Promise<EventBlock | null> {
  return (await eventBlocks({ from, to, resourceIds: [resourceId] }))[0] ?? null;
}

export interface Clash {
  /** What the event clashes with. */
  kind: 'appointment' | 'event' | 'closed';
  /** The staff member or resource whose time is taken twice (none for 'closed'). */
  who: { type: 'staff' | 'resource'; id: string; name: string } | null;
  /** The appointment's service or the other event's title. */
  what: string | null;
  start_time: string | null;
  end_time: string | null;
  booking_id?: string;
  event_id?: string;
}

/**
 * What an event at this time would clash with (criterion 14): appointments and other events of its staff
 * and resources, and the location's opening hours. A warning only: staff can save the event anyway.
 */
export async function eventClashes(input: {
  businessId: string; start: Date | string; end: Date | string; staffIds: string[]; resourceIds: string[];
  locationId?: string | null; excludeEventId?: string | null; excludeScheduleId?: string | null;
}): Promise<Clash[]> {
  const start = new Date(input.start); const end = new Date(input.end);
  const out: Clash[] = [];
  const staffIds = [...new Set(input.staffIds.filter(Boolean))];
  const resourceIds = [...new Set(input.resourceIds.filter(Boolean))];

  const { rows: names } = await adminPool.query<{ id: string; name: string; type: 'staff' | 'resource' }>(
    `SELECT id::text, NULLIF(TRIM(CONCAT(first_name, ' ', last_name)), '') AS name, 'staff' AS type FROM usr_users WHERE id::text = ANY($1::text[])
     UNION ALL SELECT id::text, name, 'resource' FROM res_resources WHERE id::text = ANY($2::text[])`,
    [staffIds, resourceIds]);
  const nameOf = (type: 'staff' | 'resource', id: string) => names.find((n) => n.type === type && n.id === id)?.name || '';

  if (staffIds.length || resourceIds.length) {
    const { rows: appointments } = await adminPool.query(
      `SELECT b.id, b.staff_id::text AS staff_id, b.resource_id::text AS resource_id, b.start_time, b.end_time, s.name AS service
         FROM apt_bookings b JOIN svc_services s ON s.id = b.service_id
        WHERE b.business_id = $1 AND b.status IN ('pending', 'confirmed', 'checked_in', 'in_progress')
          AND b.start_time < $3 AND b.end_time > $2
          AND (b.staff_id::text = ANY($4::text[]) OR b.resource_id::text = ANY($5::text[]))
        ORDER BY b.start_time`,
      [input.businessId, start.toISOString(), end.toISOString(), staffIds, resourceIds]);
    for (const a of appointments) {
      const base = { kind: 'appointment' as const, what: a.service, start_time: new Date(a.start_time).toISOString(), end_time: new Date(a.end_time).toISOString(), booking_id: a.id };
      if (a.staff_id && staffIds.includes(a.staff_id)) out.push({ ...base, who: { type: 'staff', id: a.staff_id, name: nameOf('staff', a.staff_id) } });
      if (a.resource_id && resourceIds.includes(a.resource_id)) out.push({ ...base, who: { type: 'resource', id: a.resource_id, name: nameOf('resource', a.resource_id) } });
    }
    for (const e of await eventBlocks({ from: start, to: end, staffIds, resourceIds, excludeEventId: input.excludeEventId, excludeScheduleId: input.excludeScheduleId })) {
      const base = { kind: 'event' as const, what: e.title, start_time: e.start_time.toISOString(), end_time: e.end_time.toISOString(), event_id: e.event_id };
      for (const id of e.user_ids.filter((u) => staffIds.includes(u))) out.push({ ...base, who: { type: 'staff', id, name: nameOf('staff', id) } });
      for (const id of e.resource_ids.filter((r) => resourceIds.includes(r))) out.push({ ...base, who: { type: 'resource', id, name: nameOf('resource', id) } });
    }
  }

  // The location's opening hours that day (a holiday or special-hours entry first); none set limits nothing.
  if (input.locationId) {
    const { rows: tz } = await adminPool.query('SELECT timezone FROM sys_businesses WHERE id = $1', [input.businessId]);
    const local = localSlotMinutes(start, end, tz[0]?.timezone || 'UTC');
    const { withinLocationHours } = await import('./availability.service');
    const { rows: hours } = await adminPool.query('SELECT * FROM sys_location_hours WHERE location_id = $1', [input.locationId]);
    const { rows: overrides } = await adminPool.query(
      'SELECT * FROM sys_location_hour_overrides WHERE location_id = $1 AND override_date = $2::date', [input.locationId, local.date]);
    // An event of a day or less is checked against that day's hours; a longer one (a retreat) is not.
    const withinADay = end.getTime() - start.getTime() <= 24 * 60 * 60 * 1000;
    if (withinADay && !withinLocationHours(local, local.dayOfWeek, local.date, hours, overrides)) {
      out.push({ kind: 'closed', who: null, what: null, start_time: null, end_time: null });
    }
  }
  return out;
}
