-- Spec 51, gap 20 (Requirement 20; design 20): modules per business, set level by level.
-- A module is used by a business only when four levels have it on: the platform (sys_feature_flags.enabled),
-- the tenant (sys_feature_flag_overrides, given by the system administrator), the business (sys_business_modules.granted,
-- given by the tenant) and the business's own choice (sys_business_modules.in_use).
BEGIN;

-- 1. Modules join the feature list.
ALTER TABLE sys_feature_flags ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'flag';
ALTER TABLE sys_feature_flags DROP CONSTRAINT IF EXISTS sys_feature_flags_kind_check;
ALTER TABLE sys_feature_flags ADD CONSTRAINT sys_feature_flags_kind_check CHECK (kind IN ('module', 'flag'));
ALTER TABLE sys_feature_flags ADD COLUMN IF NOT EXISTS label VARCHAR(100);
ALTER TABLE sys_feature_flags ADD COLUMN IF NOT EXISTS parent_key VARCHAR(100);
ALTER TABLE sys_feature_flags ADD COLUMN IF NOT EXISTS display_order INTEGER NOT NULL DEFAULT 0;

INSERT INTO sys_feature_flags (key, label, description, scope, enabled, kind, parent_key, display_order) VALUES
  ('module.inbox',       'Inbox',       'Conversations with customers; the customer''s Messages',            'tenant', true,  'module', NULL,        10),
  ('module.schedule',    'Schedule',    'Staff schedules',                                                   'tenant', true,  'module', NULL,        20),
  ('module.accounting',  'Accounting',  'The books, invoices, accounts payable and payroll pages',           'tenant', true,  'module', NULL,        30),
  ('module.marketing',   'Marketing',   'Campaigns, segments and automations',                               'tenant', true,  'module', NULL,        40),
  ('module.website',     'Website',     'The business''s website pages (CMS)',                              'tenant', true,  'module', NULL,        50),
  ('module.time_clock',  'Time clock',  'Time Clock, Timesheets and My Hours',                               'tenant', true,  'module', NULL,        60),
  ('module.community',   'Community',   'Feed, challenges, leaderboard, content and reviews',                'tenant', false, 'module', NULL,        70),
  ('module.services',    'Services',    'Offerings > Services, and booking appointments for them',           'tenant', true,  'module', 'offerings', 110),
  ('module.products',    'Products',    'Offerings > Products, selling them, stock and purchase orders',     'tenant', true,  'module', 'offerings', 120),
  ('module.memberships', 'Memberships', 'Offerings > Memberships, and selling them',                         'tenant', true,  'module', 'offerings', 130),
  ('module.packages',    'Packages',    'Offerings > Packages, and selling them',                            'tenant', true,  'module', 'offerings', 140),
  ('module.promotions',  'Promotions',  'Offerings > Promotions, and entering promotion codes',              'tenant', true,  'module', 'offerings', 150)
ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description, kind = 'module',
  parent_key = EXCLUDED.parent_key, display_order = EXCLUDED.display_order;

-- The flags replaced by modules.
DELETE FROM sys_feature_flags WHERE key IN ('feature.memberships', 'feature.packages', 'feature.community');

-- 2. The tenant level: who gave it and when.
ALTER TABLE sys_feature_flag_overrides ADD COLUMN IF NOT EXISTS updated_by UUID;
ALTER TABLE sys_feature_flag_overrides ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 3. The business level: given by the tenant, and the business's own choice.
CREATE TABLE IF NOT EXISTS sys_business_modules (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  flag_id     UUID NOT NULL REFERENCES sys_feature_flags(id) ON DELETE CASCADE,
  granted     BOOLEAN NOT NULL DEFAULT true,
  in_use      BOOLEAN NOT NULL DEFAULT true,
  updated_by  UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, flag_id)
);
CREATE INDEX IF NOT EXISTS idx_sys_business_modules_tenant ON sys_business_modules (tenant_id);

ALTER TABLE sys_business_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE sys_business_modules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_sys_business_modules ON sys_business_modules;
CREATE POLICY tenant_isolation_sys_business_modules ON sys_business_modules FOR ALL TO daystream_app
  USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);
DROP POLICY IF EXISTS admin_full_access_sys_business_modules ON sys_business_modules;
CREATE POLICY admin_full_access_sys_business_modules ON sys_business_modules FOR ALL TO CURRENT_USER USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON sys_business_modules TO daystream_app;

-- 4. Today's tenants and businesses keep everything as it is: every module but Community is given and in use.
INSERT INTO sys_feature_flag_overrides (flag_id, tenant_id, enabled)
SELECT f.id, t.id, true
  FROM sys_feature_flags f CROSS JOIN sys_tenants t
 WHERE f.kind = 'module' AND f.key <> 'module.community'
ON CONFLICT (flag_id, tenant_id) DO NOTHING;

INSERT INTO sys_business_modules (tenant_id, business_id, flag_id, granted, in_use)
SELECT b.tenant_id, b.id, f.id, true, true
  FROM sys_feature_flags f CROSS JOIN sys_businesses b
 WHERE f.kind = 'module' AND f.key <> 'module.community'
ON CONFLICT (business_id, flag_id) DO NOTHING;

COMMIT;
