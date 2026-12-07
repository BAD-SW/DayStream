/**
 * What a service's Booking Type and settings mean for booking it (spec 51, gap 6, stage 3; design 6.8).
 * Availability, the booking checks and the calendar all read a service through this, so they agree.
 *
 * - Individual: one customer at a time with a staff member.
 * - Shared: several customers, each with their own booking, at the same time, up to Max Capacity.
 * - Group: one booking for a party of several people, up to Max Capacity.
 * - Resource: a room or piece of equipment booked on its own; its Max Capacity limits it beside the room.
 * - Requires Dedicated Staff: ticked, a staff member is needed and is busy for the whole appointment;
 *   unticked, no staff member is needed, whatever the type (owner, Dec 2026).
 */
export interface ServiceSettings {
  booking_type: string;
  requires_dedicated_staff?: boolean | null;
  max_capacity?: number | null;
}

export interface ServiceRules {
  /** A staff member is needed (and is busy for the whole appointment). */
  needsStaff: boolean;
  /** The service's own bookings are limited to `capacity` people at the same time. */
  limitsPeople: boolean;
  /** Max Capacity (1 when not set). */
  capacity: number;
  /** People at the same moment count (Shared, Resource); otherwise those at the same start time (Group). */
  overlaps: boolean;
  /** People in the same Shared or Group session do not make its staff member busy for the next person. */
  sharedStaff: boolean;
  /** A free staff member is chosen when none is given (Individual and Resource services that need one). */
  assignsStaff: boolean;
}

export function serviceRules(s: ServiceSettings): ServiceRules {
  const type = s.booking_type;
  const needsStaff = s.requires_dedicated_staff !== false;
  return {
    needsStaff,
    // An Individual service without staff still takes one customer at a time.
    limitsPeople: type === 'shared' || type === 'group' || type === 'resource' || (type === 'individual' && !needsStaff),
    capacity: s.max_capacity || 1,
    overlaps: type !== 'group',
    sharedStaff: type === 'shared' || type === 'group',
    assignsStaff: needsStaff && (type === 'individual' || type === 'resource'),
  };
}
