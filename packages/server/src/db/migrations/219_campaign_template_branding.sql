-- Phase 43 part 3 (design 4.1): branding on a campaign template, as on document templates.
-- Each value is NULL while the template follows the business (Business Setup > Appearance), so replacing the
-- business's logo or colours changes every template that follows it.
ALTER TABLE cmp_templates
  ADD COLUMN IF NOT EXISTS logo_url        TEXT,
  ADD COLUMN IF NOT EXISTS color_primary   VARCHAR(9),
  ADD COLUMN IF NOT EXISTS color_secondary VARCHAR(9),
  ADD COLUMN IF NOT EXISTS updated_by      UUID;

ALTER TABLE cmp_template_versions
  ADD COLUMN IF NOT EXISTS updated_by UUID;

CREATE INDEX IF NOT EXISTS idx_cmp_templates_business ON cmp_templates (business_id, status);
