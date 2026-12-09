import { useTranslation } from 'react-i18next';
import { PageHeader } from '../design-system/components/layout/PageHeader';
import { StickyPageTop } from '../design-system/components/layout/StickyPageTop';
import { DraftSectionsProvider, useDraftSections } from '../components/unsaved/DraftSections';
import { LeaveGuard, useGuardedNavigate } from '../components/unsaved/LeaveGuard';
import { SaveChanges } from '../components/unsaved/SaveChanges';
import { Leads } from './Leads';
import './PeopleLeads.css';

/**
 * People > Leads (Phase 43: moved here from Marketing, which became Campaigns). The same Leads screen; its row
 * changes wait for Save changes, and leaving with unsaved changes asks first.
 */
export function PeopleLeads() {
  return (
    <DraftSectionsProvider>
      <PeopleLeadsPage />
    </DraftSectionsProvider>
  );
}

function PeopleLeadsPage() {
  const { t } = useTranslation('customers');
  const navigate = useGuardedNavigate();
  const { dirtySections } = useDraftSections();
  return (
    <div className="pl-page">
      <LeaveGuard when={dirtySections.length > 0} />
      <StickyPageTop>
        <button type="button" className="pl-back" onClick={() => navigate('/customers')}>{t('leads.back')}</button>
        <PageHeader title={t('leads.title')} actions={<SaveChanges />} />
      </StickyPageTop>
      <Leads />
    </div>
  );
}
