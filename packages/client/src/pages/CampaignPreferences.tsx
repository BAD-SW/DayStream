import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '../design-system/components/actions/Button';
import { Switch } from '../design-system/components/forms/Switch';
import { PublicLanguageBar } from '../components/PublicLanguageBar';
import * as messagingApi from '../api/messaging';
import type { PreferencePage } from '../api/messaging';
import './CampaignPreferences.css';

/**
 * The customer's preference page, from the unsubscribe link of a campaign message (Phase 43, requirement 6.2). No
 * sign-in: the personal token in the link is the key. The customer stops (or agrees to again) messages from the
 * business on each channel, or stops them all. Offers and news (Marketing campaigns) and service messages (Non-marketing
 * campaigns; design 5.1a) are switched separately.
 */
type Channel = 'email' | 'sms' | 'whatsapp' | 'post';

export function CampaignPreferences() {
  const { t } = useTranslation('campaigns');
  const { token = '' } = useParams();
  const [page, setPage] = useState<PreferencePage | null>(null);
  const [state, setState] = useState<Partial<Record<Channel, boolean>>>({});
  const [service, setService] = useState<Partial<Record<Channel, boolean>>>({});
  const take = (p: PreferencePage) => {
    setPage(p);
    setState(Object.fromEntries(p.channels.map((c) => [c.channel, c.subscribed])));
    setService(Object.fromEntries(p.channels.map((c) => [c.channel, c.service])));
  };
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    messagingApi.getPreferencePage(token)
      .then(take)
      .catch(() => setFailed(true));
  }, [token]);

  const save = async (changes: Partial<Record<Channel, boolean>>, serviceChanges: Partial<Record<Channel, boolean>>) => {
    setSaving(true); setSaved(false);
    try {
      take(await messagingApi.savePreferencePage(token, { ...changes, service: serviceChanges })); setSaved(true);
    } catch { setFailed(true); }
    finally { setSaving(false); }
  };

  return (
    <div className="cpf-shell">
      <PublicLanguageBar />
      <main className="cpf-card">
        {failed ? <p role="alert">{t('preferences.invalid')}</p> : !page ? <p>{t('common:loading')}</p> : (
          <>
            <h1 className="cpf-title">{page.business_name}</h1>
            <p className="cpf-text">{page.first_name ? t('preferences.introName', { name: page.first_name, business: page.business_name }) : t('preferences.intro', { business: page.business_name })}</p>
            <h2 className="cpf-group">{t('preferences.offers')}</h2>
            <div className="cpf-list">
              {page.channels.map((c) => (
                <Switch key={c.channel} name={`cpf-${c.channel}`} label={t(`preferences.channel.${c.channel}`)}
                  checked={!!state[c.channel]} onChange={(v) => setState((s) => ({ ...s, [c.channel]: v }))} />
              ))}
            </div>
            <h2 className="cpf-group">{t('preferences.service')}</h2>
            <p className="cpf-text">{t('preferences.serviceHint')}</p>
            <div className="cpf-list">
              {page.channels.map((c) => (
                <Switch key={c.channel} name={`cpf-service-${c.channel}`} label={t(`preferences.channel.${c.channel}`)}
                  checked={!!service[c.channel]} onChange={(v) => setService((s) => ({ ...s, [c.channel]: v }))} />
              ))}
            </div>
            <div className="cpf-actions">
              <Button onClick={() => { void save(state, service); }} loading={saving}>{t('preferences.save')}</Button>
              <Button variant="secondary" onClick={() => { const off = { email: false, sms: false, whatsapp: false, post: false }; void save(off, off); }} disabled={saving}>{t('preferences.stopAll')}</Button>
            </div>
            {saved && <p role="status" className="cpf-done">{t('preferences.saved')}</p>}
          </>
        )}
      </main>
    </div>
  );
}
