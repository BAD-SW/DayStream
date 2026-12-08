-- Phase 43 (campaigns), part 2 (sending and providers): Marketing renamed Campaigns, the campaign tables,
-- the business's messaging connections and the customer's preferred channel.
BEGIN;

-- 1. Marketing is renamed Campaigns: the module of spec 51 gap 20 and the permission.
UPDATE sys_feature_flags SET key = 'module.campaigns', label = 'Campaigns',
       description = 'Campaigns: reaching customers by email, SMS, WhatsApp and post', updated_at = NOW()
 WHERE key = 'module.marketing' AND NOT EXISTS (SELECT 1 FROM sys_feature_flags WHERE key = 'module.campaigns');
UPDATE usr_roles r
   SET permissions = (
     SELECT COALESCE(jsonb_agg(DISTINCT CASE WHEN p = 'marketing:*' THEN 'campaigns:*'
                                             WHEN p = 'marketing:read' THEN 'campaigns:read' ELSE p END), '[]'::jsonb)
       FROM jsonb_array_elements_text(r.permissions) AS p)
 WHERE r.permissions ?| ARRAY['marketing:*', 'marketing:read'];

-- 2. The customer's preferred channel (empty: none).
ALTER TABLE cus_customers ADD COLUMN IF NOT EXISTS preferred_channel VARCHAR(20);
ALTER TABLE cus_customers DROP CONSTRAINT IF EXISTS cus_customers_preferred_channel_check;
ALTER TABLE cus_customers ADD CONSTRAINT cus_customers_preferred_channel_check
  CHECK (preferred_channel IS NULL OR preferred_channel IN ('email', 'sms', 'whatsapp', 'post'));

-- 3. A business's messaging connections (Settings > Integrations): its own account, or one DayStream provides.
CREATE TABLE IF NOT EXISTS msg_provider_connections (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id       UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  channel           VARCHAR(20) NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  -- email: 'smtp' (the business's own account) or 'daystream' (DayStream's server, provided to the business);
  -- sms / whatsapp: 'twilio'.
  provider          VARCHAR(30) NOT NULL,
  config_json       JSONB NOT NULL DEFAULT '{}',
  secrets_encrypted TEXT,
  status            VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  last_tested_at    TIMESTAMPTZ,
  last_test_ok      BOOLEAN,
  last_test_error   TEXT,
  updated_by        UUID,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, channel)
);

-- 4. Campaign templates and their versions (a channel and a language each).
CREATE TABLE IF NOT EXISTS cmp_templates (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  name        VARCHAR(200) NOT NULL,
  description TEXT,
  status      VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by  UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS cmp_template_versions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id          UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  template_id          UUID NOT NULL REFERENCES cmp_templates(id) ON DELETE CASCADE,
  channel              VARCHAR(20) NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp', 'post')),
  language             VARCHAR(10) NOT NULL DEFAULT 'en',
  subject              VARCHAR(300),
  body                 TEXT NOT NULL DEFAULT '',
  attachments          JSONB NOT NULL DEFAULT '[]',
  provider_template_id VARCHAR(200),
  approval_status      VARCHAR(20) CHECK (approval_status IS NULL OR approval_status IN ('pending', 'approved', 'rejected')),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (template_id, channel, language)
);

-- 5. Campaigns, their hand-picked members, runs and deliveries.
CREATE TABLE IF NOT EXISTS cmp_campaigns (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id        UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  name               VARCHAR(200) NOT NULL,
  status             VARCHAR(20) NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'scheduled', 'active', 'paused', 'completed', 'archived')),
  paused_reason      VARCHAR(30),
  audience_prompt    TEXT,
  audience_exchange  JSONB NOT NULL DEFAULT '[]',
  audience_criteria  JSONB,
  audience_query     JSONB,
  schedule_kind      VARCHAR(10) NOT NULL DEFAULT 'fixed' CHECK (schedule_kind IN ('fixed', 'recurring')),
  send_at            TIMESTAMPTZ,
  starts_at          TIMESTAMPTZ,
  every_value        INTEGER CHECK (every_value IS NULL OR every_value > 0),
  every_unit         VARCHAR(10) CHECK (every_unit IS NULL OR every_unit IN ('minutes', 'hours', 'days', 'weeks', 'months')),
  ends_at            TIMESTAMPTZ,
  resend_to_previous BOOLEAN NOT NULL DEFAULT false,
  next_run_at        TIMESTAMPTZ,
  template_id        UUID REFERENCES cmp_templates(id) ON DELETE SET NULL,
  channels           VARCHAR(20)[] NOT NULL DEFAULT '{email}',
  default_channel    VARCHAR(20) NOT NULL DEFAULT 'email' CHECK (default_channel IN ('email', 'sms', 'whatsapp', 'post')),
  about              TEXT,
  created_by         UUID,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cmp_campaigns_due ON cmp_campaigns (next_run_at) WHERE status IN ('scheduled', 'active');
CREATE TABLE IF NOT EXISTS cmp_campaign_members (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  campaign_id UUID NOT NULL REFERENCES cmp_campaigns(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES cus_customers(id) ON DELETE CASCADE,
  kind        VARCHAR(10) NOT NULL CHECK (kind IN ('included', 'excluded')),
  added_by    UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, customer_id)
);
CREATE TABLE IF NOT EXISTS cmp_runs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id  UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  campaign_id  UUID NOT NULL REFERENCES cmp_campaigns(id) ON DELETE CASCADE,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at  TIMESTAMPTZ,
  status       VARCHAR(20) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'finished', 'failed')),
  matched      INTEGER NOT NULL DEFAULT 0,
  sent         INTEGER NOT NULL DEFAULT 0,
  delivered    INTEGER NOT NULL DEFAULT 0,
  failed       INTEGER NOT NULL DEFAULT 0,
  opened       INTEGER NOT NULL DEFAULT 0,
  clicked      INTEGER NOT NULL DEFAULT 0,
  unsubscribed INTEGER NOT NULL DEFAULT 0,
  bounced      INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS cmp_deliveries (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id         UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  run_id              UUID REFERENCES cmp_runs(id) ON DELETE CASCADE,
  campaign_id         UUID REFERENCES cmp_campaigns(id) ON DELETE CASCADE,
  customer_id         UUID REFERENCES cus_customers(id) ON DELETE SET NULL,
  channel             VARCHAR(20) NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp', 'post')),
  language            VARCHAR(10),
  address             VARCHAR(320),
  is_test             BOOLEAN NOT NULL DEFAULT false,
  status              VARCHAR(20) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'sent', 'delivered', 'failed', 'bounced', 'produced')),
  provider_message_id VARCHAR(300),
  sent_at             TIMESTAMPTZ,
  delivered_at        TIMESTAMPTZ,
  opened_at           TIMESTAMPTZ,
  clicked_at          TIMESTAMPTZ,
  unsubscribed_at     TIMESTAMPTZ,
  error               TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cmp_deliveries_campaign ON cmp_deliveries (campaign_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_cmp_deliveries_run ON cmp_deliveries (run_id);

-- 6. Row-level security on every new table, by tenant.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['msg_provider_connections', 'cmp_templates', 'cmp_template_versions', 'cmp_campaigns',
                           'cmp_campaign_members', 'cmp_runs', 'cmp_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%s ON %I', t, t);
    EXECUTE format('CREATE POLICY tenant_isolation_%s ON %I FOR ALL TO daystream_app USING (tenant_id = current_setting(''app.current_tenant_id'', true)::uuid)', t, t);
    EXECUTE format('DROP POLICY IF EXISTS admin_full_access_%s ON %I', t, t);
    EXECUTE format('CREATE POLICY admin_full_access_%s ON %I FOR ALL TO CURRENT_USER USING (true)', t, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO daystream_app', t);
  END LOOP;
END $$;

COMMIT;
