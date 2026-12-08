-- Phase 43 part 4b (design 2.1a): how many language-model requests each business made each day, so a business
-- stays within its daily limit (100 by default, Configuration > Language model) and the free plans are protected.
CREATE TABLE IF NOT EXISTS sys_llm_usage (
  tenant_id   UUID NOT NULL REFERENCES sys_tenants(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES sys_businesses(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  requests    INTEGER NOT NULL DEFAULT 0,
  failures    INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (business_id, day)
);

ALTER TABLE sys_llm_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE sys_llm_usage FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_sys_llm_usage ON sys_llm_usage;
CREATE POLICY tenant_isolation_sys_llm_usage ON sys_llm_usage FOR ALL TO daystream_app
  USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);
DROP POLICY IF EXISTS admin_full_access_sys_llm_usage ON sys_llm_usage;
CREATE POLICY admin_full_access_sys_llm_usage ON sys_llm_usage FOR ALL TO CURRENT_USER USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON sys_llm_usage TO daystream_app;
