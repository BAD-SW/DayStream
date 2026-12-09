import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '../../design-system/components/actions/Button';
import { ListRow, ListEmpty } from '../../design-system/components/data/ListRow';
import { Badge } from '../../design-system/components/data/Badge';
import { askText, showMessage } from '../../design-system/components/feedback/dialogs';
import { errorText } from '../events/eventHelpers';
import { formatDateTime } from '../../utils/format';
import * as api from '../../api/campaigns';
import type { CampaignSummary } from '../../api/campaigns';
import './CampaignTemplates.css';

/** Campaigns > Campaigns (Phase 43, design 8): the business's campaigns. */
export function CampaignsList({ businessId }: { businessId: string }) {
  const { t } = useTranslation('campaigns');
  const navigate = useNavigate();
  const [archived, setArchived] = useState(false);
  const [rows, setRows] = useState<CampaignSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    api.listCampaigns(businessId, archived).then(setRows).catch(() => { setRows([]); setFailed(true); });
  }, [businessId, archived]);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    const name = await askText({ title: t('campaign.newTitle'), message: t('campaign.newName'), confirmLabel: t('campaign.new') });
    if (!name || !name.trim()) return;
    try { const c = await api.createCampaign(businessId, name.trim()); navigate(`/campaigns/${c.id}`); }
    catch (err: unknown) { void showMessage({ message: errorText(err, t('templates.actionFailed')), tone: 'error' }); }
  };

  return (
    <div className="ctl">
      <div className="ctl-head">
        <p className="ctl-muted">{t('campaign.intro')}</p>
        <div className="ctl-actions">
          <label className="ctl-check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> {t('templates.showArchived')}</label>
          {!archived && <Button onClick={() => { void create(); }}>{t('campaign.new')}</Button>}
        </div>
      </div>
      {failed && <p className="ctl-error" role="alert">{t('campaign.listFailed')}</p>}
      {rows === null ? <p className="ctl-muted">{t('common:loading')}</p>
        : rows.length === 0 ? <ListEmpty>{archived ? t('campaign.noArchived') : t('page.noCampaigns')}</ListEmpty>
        : (
          <div className="ctl-list">
            {rows.map((row) => (
              <ListRow key={row.id} onClick={() => navigate(`/campaigns/${row.id}`)}
                actions={<Button size="sm" variant="secondary" onClick={() => navigate(`/campaigns/${row.id}`)}>{t('templates.open')}</Button>}>
                <div className="ctl-row">
                  <span className="ctl-name">{row.name}</span>
                  <span className="ctl-versions">
                    <Badge variant={row.status === 'active' ? 'success' : 'neutral'}>{t(`campaign.status.${row.status}`)}</Badge>
                    {row.channels.map((c) => <Badge key={c} variant="neutral">{t(`channel.${c}`)}</Badge>)}
                  </span>
                  <span className="ctl-muted">{t('campaign.summary', { count: row.criteria_count, when: formatDateTime(row.updated_at) })}</span>
                </div>
              </ListRow>
            ))}
          </div>
        )}
    </div>
  );
}
