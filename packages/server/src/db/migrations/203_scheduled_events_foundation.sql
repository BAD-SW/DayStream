-- Spec 51, gap 6, stage 1 (design 6.2; owner, 3 Dec 2026): classes and events are one feature,
-- something the business schedules and invites customers to. Every event belongs to one business;
-- its category (in place of an event type), staff, resources, place, capacity (or no limit), and
-- whether it needs registration, check-in and payment are set event by event.
--
-- Everything in the event tables is test data (owner), so it is cleared and the tables are changed in
-- place; nothing is converted. Recurring templates and series go: a schedule replaces them (stage 2),
-- and a fixed course is a schedule that ends after N sessions.
BEGIN;

-- 1. The test data (no event order lines or tasks point at it).
DELETE FROM evt_communications;
DELETE FROM evt_waitlist;
DELETE FROM evt_registrations;
DELETE FROM evt_ticket_tiers;
DELETE FROM evt_facilitators;
DELETE FROM evt_events;
DELETE FROM evt_recurring_templates;
DELETE FROM evt_series;
DELETE FROM evt_types;

-- 2. Categories: a business's own, for reporting, filtering and the calendar colour (criterion 11).
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS events_event_type_id_fkey;
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS evt_events_event_type_id_fkey;
ALTER TABLE evt_types RENAME TO evt_categories;
ALTER TABLE evt_categories
  DROP COLUMN IF EXISTS slug,
  DROP COLUMN IF EXISTS is_system,
  ADD COLUMN business_id   UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  ADD COLUMN colour        VARCHAR(7) CHECK (colour IS NULL OR colour ~ '^#[0-9a-fA-F]{6}$'),
  ADD COLUMN display_order INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN status        VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  ADD COLUMN updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS idx_evt_categories_name ON evt_categories (business_id, LOWER(name)) WHERE status = 'active';

-- 3. The event: one business, its place, capacity and settings.
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS events_recurrence_id_fkey;
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS evt_events_recurrence_id_fkey;
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS events_series_id_fkey;
ALTER TABLE evt_events DROP CONSTRAINT IF EXISTS evt_events_series_id_fkey;
ALTER TABLE evt_events
  DROP COLUMN IF EXISTS event_type_id,
  DROP COLUMN IF EXISTS location_name,
  DROP COLUMN IF EXISTS recurrence_id,
  DROP COLUMN IF EXISTS series_id,
  DROP COLUMN IF EXISTS series_order,
  DROP COLUMN IF EXISTS min_attendees,
  DROP COLUMN IF EXISTS custom_fields,
  ADD COLUMN business_id           UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  ADD COLUMN category_id           UUID REFERENCES evt_categories(id) ON DELETE SET NULL,
  -- 'location': one of the business's locations (location_id), optionally with resources;
  -- 'outside': a place that is only named (place_name, place_address), such as a park.
  ADD COLUMN place_kind            VARCHAR(10) NOT NULL DEFAULT 'location' CHECK (place_kind IN ('location', 'outside')),
  ADD COLUMN place_name            VARCHAR(200),
  ADD COLUMN place_address         TEXT,
  ADD COLUMN registration_required BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN check_in_required     BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN is_free               BOOLEAN NOT NULL DEFAULT true,
  -- People counted at an event without registration.
  ADD COLUMN headcount             INTEGER CHECK (headcount IS NULL OR headcount >= 0);
-- No limit on the number of people (criterion 6).
ALTER TABLE evt_events ALTER COLUMN capacity DROP NOT NULL;
ALTER TABLE evt_events ADD CONSTRAINT evt_events_capacity_check CHECK (capacity IS NULL OR capacity > 0);
ALTER TABLE evt_events ADD CONSTRAINT evt_events_place_check CHECK (
  (place_kind = 'location' AND location_id IS NOT NULL) OR (place_kind = 'outside' AND place_name IS NOT NULL AND place_name <> ''));
CREATE INDEX IF NOT EXISTS idx_evt_events_business_time ON evt_events (business_id, start_time) WHERE deleted_at IS NULL;

-- 4. Staff: users, as an appointment's staff_id, so one query finds a staff member's appointments and events.
DROP TABLE IF EXISTS evt_facilitators;
CREATE TABLE evt_event_staff (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL,
  business_id UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  event_id    UUID NOT NULL REFERENCES evt_events(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES usr_users(id) ON DELETE CASCADE,
  role        VARCHAR(20) NOT NULL DEFAULT 'lead' CHECK (role IN ('lead', 'assistant')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, user_id)
);
CREATE INDEX idx_evt_event_staff_user ON evt_event_staff (user_id);

-- 5. Resources from Business Setup (a room, equipment) whose time the event takes (criterion 5).
CREATE TABLE evt_event_resources (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL,
  business_id UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  event_id    UUID NOT NULL REFERENCES evt_events(id) ON DELETE CASCADE,
  resource_id UUID NOT NULL REFERENCES res_resources(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, resource_id)
);
CREATE INDEX idx_evt_event_resources_resource ON evt_event_resources (resource_id);

-- 6. Registrations: a free event has no ticket; a person recorded at the door of an event without registration.
ALTER TABLE evt_registrations ALTER COLUMN ticket_tier_id DROP NOT NULL;
ALTER TABLE evt_registrations
  ADD COLUMN source VARCHAR(10) NOT NULL DEFAULT 'registered' CHECK (source IN ('registered', 'door'));

-- 7. What a schedule replaces (stage 2).
DROP TABLE IF EXISTS evt_recurring_templates;
DROP TABLE IF EXISTS evt_series;

-- 8. Row-level security on the new tables, as on every table.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['evt_event_staff', 'evt_event_resources'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation_%s ON %I FOR ALL TO daystream_app USING (tenant_id = current_setting(''app.current_tenant_id'', true)::uuid)', t, t);
    EXECUTE format('CREATE POLICY admin_full_access_%s ON %I FOR ALL TO CURRENT_USER USING (true)', t, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO daystream_app', t);
  END LOOP;
END $$;

COMMIT;
