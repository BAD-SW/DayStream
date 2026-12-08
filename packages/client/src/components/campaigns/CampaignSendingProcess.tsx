import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Switch } from '../../design-system/components/forms/Switch';
import { showMessage } from '../../design-system/components/feedback/dialogs';
import { errorText } from '../events/eventHelpers';
import { useModules } from '../../context/ModulesContext';
import { apiClient } from '../../api/client';

/**
 * Settings > Processes > Campaigns (Phase 43 part 5): each campaign sends at its own time (set on the campaign), so
 * there is no schedule here; only a switch for campaign sending in general. Off: nothing is sent; recurring
 * campaigns skip their runs, and a fixed one whose time comes is held until the owner sends or reschedules it.
 */
export function CampaignSendingProcess({ businessId }: { businessId: string }) {
  const { t } = useTranslation('settings');
  const { isOn } = useModules();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const inUse = isOn('module.campaigns');

  useEffect(() => {
    if (!businessId || !inUse) return;
    apiClient.get('/v1/campaigns/sending', { params: { business_id: businessId } })
      .then((r) => setEnabled(r.data.data.enabled)).catch(() => setEnabled(null));
  }, [businessId, inUse]);

  if (!inUse || enabled === null) return null;
  const change = async (on: boolean) => {
    setSaving(true);
    try { const r = await apiClient.put('/v1/campaigns/sending', { enabled: on }, { params: { business_id: businessId } }); setEnabled(r.data.data.enabled); }
    catch (err: unknown) { void showMessage({ message: errorText(err, t('business.processes.campaignsFailed')), tone: 'error' }); }
    finally { setSaving(false); }
  };
  return (
    <div style={s.row}>
      <div style={s.text}>
        <span style={s.name}>{t('business.processes.campaignsTitle')}</span>
        <span style={s.muted}>{t('business.processes.campaignsDescription')}</span>
        {!enabled && <span style={s.warn}>{t('business.processes.campaignsOff')}</span>}
      </div>
      <Switch label={t('business.processes.campaignsSwitch')} name="campaigns-sending" checked={enabled} disabled={saving} onChange={(on) => { void change(on); }} />
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  row: { border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md, 8px)', padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-md)', flexWrap: 'wrap' },
  text: { display: 'grid', gap: '2px' },
  name: { fontWeight: 600, color: 'var(--color-text)' },
  muted: { fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' },
  warn: { fontSize: 'var(--font-size-sm)', color: 'var(--color-warning-dark, var(--color-text))' },
};
