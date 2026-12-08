-- Phase 43 part 5: the business's switch for campaign sending in general (Settings > Processes > Campaigns).
-- Each campaign sends at its own time; with this off, nothing is sent for the business.
INSERT INTO sys_configuration_definitions (key, category, data_type, default_value, description) VALUES
  ('campaigns.sending', 'features', 'boolean', 'true', 'Campaigns: send campaigns at their times (off holds all campaign sending for the business)')
ON CONFLICT (key) DO NOTHING;
