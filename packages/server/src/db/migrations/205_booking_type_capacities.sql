-- Spec 51, gap 6, stage 3 (design 6.8): Booking Types kept; a Resource service's Max Capacity now
-- limits its people at the same time beside its room's capacity, and a booking counts against a room
-- only when it records the room.
BEGIN;

-- 1. A Resource service whose Max Capacity is above what its rooms hold: lower it to the most its
--    rooms hold. Nothing more could be booked before (the room was full first), so nothing changes.
UPDATE svc_services s
   SET max_capacity = r.cap, updated_at = NOW()
  FROM (SELECT ar.service_id, MAX(res.capacity) AS cap
          FROM svc_availability_rules ar
          CROSS JOIN LATERAL unnest(ar.resource_ids) AS rid
          JOIN res_resources res ON res.id = rid
         WHERE ar.rule_type = 'recurring'
         GROUP BY ar.service_id) r
 WHERE s.id = r.service_id AND s.booking_type = 'resource' AND s.max_capacity > r.cap;

-- 2. Open appointments that recorded no room, of a service whose availability rules name one room:
--    they get that room, so the room's capacity counts them (booked before the room was set).
UPDATE apt_bookings b
   SET resource_id = one.rid, updated_at = NOW()
  FROM (SELECT ar.service_id, MIN(rid::text)::uuid AS rid
          FROM svc_availability_rules ar
          CROSS JOIN LATERAL unnest(ar.resource_ids) AS rid
         WHERE ar.rule_type = 'recurring'
         GROUP BY ar.service_id
        HAVING COUNT(DISTINCT rid) = 1) one
 WHERE b.service_id = one.service_id
   AND b.resource_id IS NULL
   AND b.status IN ('pending', 'confirmed', 'checked_in', 'in_progress');

COMMIT;
