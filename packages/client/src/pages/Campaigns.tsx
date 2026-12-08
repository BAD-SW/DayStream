import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '../design-system/components/layout/PageHeader';
import { TabBar } from '../design-system/components/navigation/TabBar';
import { ListEmpty } from '../design-system/components/data/ListRow';

/**
 * Campaigns (Phase 43): the one main page of the campaign tool, so access is given with one permission. Its tabs:
 * Campaigns (the list and each campaign's Who, When, What and How) and Templates. They are filled in by the later
 * parts of the build; the email connection is on Settings > Integrations.
 */
type Tab = 'campaigns' | 'templates';

export function Campaigns() {
  const { t } = useTranslation('campaigns');
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'templates' ? 'templates' : 'campaigns';
  return (
    <div style={{ padding: 'var(--space-lg)' }}>
      <PageHeader title={t('page.title')} />
      <TabBar aria-label={t('page.title')} active={tab} onChange={(k) => setParams(k === 'campaigns' ? {} : { tab: k })}
        tabs={[{ key: 'campaigns', label: t('page.tab.campaigns') }, { key: 'templates', label: t('page.tab.templates') }]} />
      {tab === 'campaigns' && <ListEmpty>{t('page.noCampaigns')}</ListEmpty>}
      {tab === 'templates' && <ListEmpty>{t('page.noTemplates')}</ListEmpty>}
    </div>
  );
}
