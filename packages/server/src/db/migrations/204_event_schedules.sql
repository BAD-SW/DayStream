-- Spec 51, gap 6, stage 2 (criterion 10; design 6.7): repeating events.
-- A schedule repeats an event on chosen weekdays every N weeks, from a start date, never ending,
-- until a date or after a number of sessions. Each session is an ordinary evt_events row made ahead
-- of time (up to 12 weeks) with the schedule's settings, staff, resources and ticket prices.
BEGIN;

CREATE TABLE IF NOT EXISTS evt_schedules (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL,
  business_id       UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  -- The event settings each session gets: title, description, category, place, capacity,
  -- registration, check-in, free or paid, tax category, image, tags, cancellation policy.
  settings          JSONB NOT NULL,
  -- [{ user_id, role }]
  staff             JSONB NOT NULL DEFAULT '[]',
  resource_ids      UUID[] NOT NULL DEFAULT '{}',
  -- [{ name, description, price (cents), quantity_available, eligibility_type }]
  tiers             JSONB NOT NULL DEFAULT '[]',
  -- 0 Sunday … 6 Saturday
  weekdays          SMALLINT[] NOT NULL,
  every_weeks       INTEGER NOT NULL DEFAULT 1,
  -- Local wall-clock start and length, in the business's time zone.
  start_time        TIME NOT NULL,
  duration_minutes  INTEGER NOT NULL,
  starts_on         DATE NOT NULL,
  ends              VARCHAR(10) NOT NULL DEFAULT 'never',
  ends_on           DATE,
  ends_after        INTEGER,
  -- Sessions are made up to this date.
  made_until        DATE,
  -- Sessions are made published (true) or as drafts.
  publish           BOOLEAN NOT NULL DEFAULT false,
  status            VARCHAR(10) NOT NULL DEFAULT 'active',
  created_by        UUID REFERENCES usr_users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT evt_schedules_weekdays_check CHECK (cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ ARRAY[0,1,2,3,4,5,6]::SMALLINT[]),
  CONSTRAINT evt_schedules_every_check CHECK (every_weeks BETWEEN 1 AND 52),
  CONSTRAINT evt_schedules_duration_check CHECK (duration_minutes > 0),
  CONSTRAINT evt_schedules_ends_check CHECK (
    (ends = 'never' AND ends_on IS NULL AND ends_after IS NULL)
    OR (ends = 'on' AND ends_on IS NOT NULL AND ends_on >= starts_on AND ends_after IS NULL)
    OR (ends = 'after' AND ends_after BETWEEN 1 AND 500 AND ends_on IS NULL)),
  CONSTRAINT evt_schedules_status_check CHECK (status IN ('active', 'ended', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_evt_schedules_business ON evt_schedules (business_id, status);

ALTER TABLE evt_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE evt_schedules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_evt_schedules ON evt_schedules;
CREATE POLICY tenant_isolation_evt_schedules ON evt_schedules FOR ALL TO daystream_app
  USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);
DROP POLICY IF EXISTS admin_full_access_evt_schedules ON evt_schedules;
CREATE POLICY admin_full_access_evt_schedules ON evt_schedules FOR ALL TO CURRENT_USER USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON evt_schedules TO daystream_app;

-- A session: its schedule, the schedule's date it is for, and whether it was changed on its own
-- (later schedule changes leave it, and a session deleted on its own is not made again).
ALTER TABLE evt_events
  ADD COLUMN IF NOT EXISTS schedule_id UUID REFERENCES evt_schedules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS occurs_on DATE,
  ADD COLUMN IF NOT EXISTS changed_from_schedule BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS uq_evt_events_schedule_date ON evt_events (schedule_id, occurs_on)
  WHERE schedule_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_evt_events_schedule ON evt_events (schedule_id, occurs_on);

-- Sessions are made ahead every day, for every business: one platform sweep.
INSERT INTO sys_scheduled_jobs (scope_level, business_id, tenant_id, job_type, schedule_time, schedule_timezone, frequency, enabled, next_run_at)
VALUES ('platform', NULL, NULL, 'event_schedules', '02:00', 'UTC', 'daily', true, NOW())
ON CONFLICT (job_type) WHERE scope_level = 'platform' DO NOTHING;

COMMIT;
