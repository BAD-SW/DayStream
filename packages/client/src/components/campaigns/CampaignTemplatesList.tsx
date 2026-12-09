import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CAMPAIGN_CHANNELS } from '@daystream/shared';
import { Button } from '../../design-system/components/actions/Button';
import { ListRow, ListEmpty } from '../../design-system/components/data/ListRow';
import { Badge } from '../../design-system/components/data/Badge';
import { askConfirm, askText, showMessage } from '../../design-system/components/feedback/dialogs';
import { errorText } from '../events/eventHelpers';
import * as api from '../../api/campaignTemplates';
import type { CampaignTemplateSummary } from '../../api/campaignTemplates';
import './CampaignTemplates.css';

/** Campaigns > Templates (Phase 43, design 4.1): the business's campaign templates. */
export function CampaignTemplatesList({ businessId }: { businessId: string }) {
  const { t } = useTranslation('campaigns');
  const navigate = useNavigate();
  const [archived, setArchived] = useState(false);
  const [rows, setRows] = useState<CampaignTemplateSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    api.listTemplates(businessId, archived ? 'archived' : 'active')
      .then(setRows)
      .catch(() => { setRows([]); setFailed(true); });
  }, [businessId, archived]);
  useEffect(() => { load(); }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    try { await work(); load(); }
    catch (err: unknown) { void showMessage({ message: errorText(err, t('templates.actionFailed')), tone: 'error' }); }
  };
  const create = async () => {
    const name = await askText({ title: t('templates.newTitle'), message: t('templates.newName'), confirmLabel: t('templates.new') });
    if (!name || !name.trim()) return;
    try { const created = await api.createTemplate(businessId, { name: name.trim() }); navigate(`/campaigns/templates/${created.id}`); }
    catch (err: unknown) { void showMessage({ message: errorText(err, t('templates.actionFailed')), tone: 'error' }); }
  };
  const archive = async (row: CampaignTemplateSummary) => {
    if (!(await askConfirm({ message: t('templates.archiveConfirm'), confirmLabel: t('templates.archive') }))) return;
    await act(() => api.setTemplateArchived(businessId, row.id, true));
  };

  return (
    <div className="ctl">
      <div className="ctl-head">
        <p className="ctl-muted">{t('templates.intro')}</p>
        <div className="ctl-actions">
          <label className="ctl-check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> {t('templates.showArchived')}</label>
          {!archived && <Button onClick={() => { void create(); }}>{t('templates.new')}</Button>}
        </div>
      </div>
      {failed && <p className="ctl-error" role="alert">{t('templates.loadFailed')}</p>}
      {rows === null ? <p className="ctl-muted">{t('common:loading')}</p>
        : rows.length === 0 ? <ListEmpty>{archived ? t('templates.noArchived') : t('page.noTemplates')}</ListEmpty>
        : (
          <div className="ctl-list">
            {rows.map((row) => (
              <ListRow key={row.id} onClick={() => navigate(`/campaigns/templates/${row.id}`)}
                actions={
                  <>
                    <Button size="sm" variant="secondary" onClick={() => navigate(`/campaigns/templates/${row.id}`)}>{t('templates.open')}</Button>
                    {!archived && <Button size="sm" variant="ghost" onClick={() => { void act(() => api.copyTemplate(businessId, row.id)); }}>{t('templates.copy')}</Button>}
                    {archived
                      ? <Button size="sm" variant="ghost" onClick={() => { void act(() => api.setTemplateArchived(businessId, row.id, false)); }}>{t('templates.restore')}</Button>
                      : <Button size="sm" variant="ghost" onClick={() => { void archive(row); }}>{t('templates.archive')}</Button>}
                  </>
                }>
                <div className="ctl-row">
                  <span className="ctl-name">{row.name}</span>
                  {row.description && <span className="ctl-muted">{row.description}</span>}
                  <span className="ctl-versions">
                    {row.versions.length === 0 ? <span className="ctl-muted">{t('templates.noVersions')}</span>
                      : CAMPAIGN_CHANNELS.filter((c) => row.versions.some((v) => v.channel === c)).map((c) => (
                        <Badge key={c} variant="neutral">
                          {`${t(`channel.${c}`)} ${row.versions.filter((v) => v.channel === c).map((v) => v.language.toUpperCase()).join(' ')}`}
                        </Badge>
                      ))}
                  </span>
                </div>
              </ListRow>
            ))}
          </div>
        )}
    </div>
  );
}
