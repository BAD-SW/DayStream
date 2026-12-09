-- Phase 43 part 7a (owner, 9 Dec 2026; design 5.2a): campaign SMS through the business's Twilio account.
-- Replies to a campaign SMS are kept here, against the delivery they answer, until Phase 51 gap 4 brings them
-- into the Inbox. Twilio's message ids are looked up when its status callbacks arrive.
BEGIN;

CREATE TABLE IF NOT EXISTS cmp_replies (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id          UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  delivery_id          UUID REFERENCES cmp_deliveries(id) ON DELETE SET NULL,
  campaign_id          UUID REFERENCES cmp_campaigns(id) ON DELETE SET NULL,
  customer_id          UUID REFERENCES cus_customers(id) ON DELETE SET NULL,
  channel              VARCHAR(20) NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email')),
  from_address         VARCHAR(255) NOT NULL,
  body                 TEXT NOT NULL DEFAULT '',
  provider_message_id  VARCHAR(100),
  received_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, provider_message_id)
);
CREATE INDEX IF NOT EXISTS idx_cmp_replies_delivery ON cmp_replies (delivery_id);
CREATE INDEX IF NOT EXISTS idx_cmp_replies_campaign ON cmp_replies (campaign_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_cmp_deliveries_provider_message ON cmp_deliveries (provider_message_id) WHERE provider_message_id IS NOT NULL;

ALTER TABLE cmp_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE cmp_replies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_cmp_replies ON cmp_replies;
CREATE POLICY tenant_isolation_cmp_replies ON cmp_replies FOR ALL TO daystream_app
  USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);
DROP POLICY IF EXISTS admin_full_access_cmp_replies ON cmp_replies;
CREATE POLICY admin_full_access_cmp_replies ON cmp_replies FOR ALL TO CURRENT_USER USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON cmp_replies TO daystream_app;

COMMIT;
