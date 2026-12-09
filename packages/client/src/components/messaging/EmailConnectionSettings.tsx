import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../design-system/components/actions/Button';
import { askConfirm, showMessage } from '../../design-system/components/feedback/dialogs';
import { useDraft, fieldMark, UnsavedTag } from '../unsaved/DraftSections';
import * as messagingApi from '../../api/messaging';
import type { EmailConnection } from '../../api/messaging';
import { errorText } from '../events/eventHelpers';
import { formatDateTime } from '../../utils/format';
import './EmailConnectionSettings.css';

/**
 * The email connection campaigns are sent through (Phase 43; Settings > Integrations, beside the card processor).
 * Plain SMTP: the business's own account, or DayStream's email server when DayStream provides it (only a system
 * administrator can choose that). Saved with the page's Save changes; the test sends a campaign-style email.
 */
interface Form {
  provider: 'smtp' | 'daystream';
  host: string; port: string; secure: boolean; username: string; password: string;
  from_email: string; from_name: string; reply_to: string;
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMPTY: Form = { provider: 'smtp', host: '', port: '587', secure: false, username: '', password: '', from_email: '', from_name: '', reply_to: '' };

const toForm = (c: EmailConnection | null): Form => c ? {
  provider: c.provider, host: c.host ?? '', port: c.port ? String(c.port) : '587', secure: c.secure, username: c.username ?? '', password: '',
  from_email: c.from_email ?? '', from_name: c.from_name ?? '', reply_to: c.reply_to ?? '',
} : EMPTY;

export function EmailConnectionSettings({ businessId }: { businessId: string }) {
  const { t } = useTranslation('settings');
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState<EmailConnection | null>(null);
  const [canProvide, setCanProvide] = useState(false);
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);

  const draft = useDraft<Form>('email-connection', t('business.email.title'), EMPTY, async (f) => {
    // Nothing set up and nothing typed: nothing to save.
    if (!saved && f.provider === 'smtp' && !f.host && !f.from_email) return f;
    const out = await messagingApi.saveEmailConnection(businessId, {
      provider: f.provider, host: f.host, port: Number(f.port), secure: f.secure, username: f.username,
      password: f.password || undefined, from_email: f.from_email, from_name: f.from_name, reply_to: f.reply_to,
    });
    setSaved(out);
    return toForm(out);
  });
  const f = draft.value;
  const set = (patch: Partial<Form>) => draft.setValue({ ...f, ...patch });

  useEffect(() => {
    setLoading(true);
    messagingApi.getEmailConnection(businessId)
      .then((r) => { setSaved(r.connection); setCanProvide(r.can_provide_daystream); draft.load(toForm(r.connection)); })
      .catch(() => { setSaved(null); draft.load(EMPTY); })
      .finally(() => setLoading(false));
  }, [businessId, draft.load]);

  const remove = async () => {
    if (!(await askConfirm({ message: t('business.email.removeConfirm'), confirmLabel: t('business.email.remove'), destructive: true }))) return;
    try { await messagingApi.removeEmailConnection(businessId); setSaved(null); draft.load(EMPTY); }
    catch (err: unknown) { void showMessage({ message: errorText(err, t('business.email.removeFailed')), tone: 'error' }); }
  };
  const test = async () => {
    setTesting(true);
    try {
      await messagingApi.testEmailConnection(businessId, testTo.trim());
      void showMessage({ message: t('business.email.testSent', { to: testTo.trim() }), tone: 'success' });
      const r = await messagingApi.getEmailConnection(businessId); setSaved(r.connection);
    } catch (err: unknown) { void showMessage({ message: errorText(err, t('business.email.testFailed')), tone: 'error' }); }
    finally { setTesting(false); }
  };

  if (loading) return <p className="ecs-muted">{t('common:loading')}</p>;
  // A business given DayStream's server sees that it is provided; it can replace it with its own account.
  const providedByDayStream = f.provider === 'daystream';
  const lockedProvided = providedByDayStream && !canProvide;
  // Shown under the field as soon as it holds something that is not an email address (the server checks again).
  const fromBad = f.from_email.trim() !== '' && !EMAIL.test(f.from_email.trim());
  const replyBad = f.reply_to.trim() !== '' && !EMAIL.test(f.reply_to.trim());

  return (
    <div className="ecs">
      <h3 className="ecs-title">{t('business.email.title')}<UnsavedTag dirty={draft.dirty} /></h3>
      <p className="ecs-muted">{t('business.email.help')}</p>

      {(canProvide || providedByDayStream) && (
        <fieldset className="ecs-choice">
          <legend>{t('business.email.howSent')}</legend>
          <label><input type="radio" name="ecs-provider" checked={!providedByDayStream} onChange={() => set({ provider: 'smtp' })} /> {t('business.email.ownAccount')}</label>
          <label><input type="radio" name="ecs-provider" checked={providedByDayStream} disabled={!canProvide} onChange={() => set({ provider: 'daystream' })} /> {t('business.email.daystream')}</label>
        </fieldset>
      )}
      {lockedProvided && <p className="ecs-note">{t('business.email.providedNote')}</p>}

      {!providedByDayStream && (
        <div className="ecs-grid">
          <label><span className="ecs-label">{t('business.email.host')}<span className="ecs-req" aria-hidden="true">*</span></span>
            <input value={f.host} onChange={(e) => set({ host: e.target.value })} placeholder="smtp.example.com" style={fieldMark(draft.changed((v) => v.host))} /></label>
          <label><span className="ecs-label">{t('business.email.port')}<span className="ecs-req" aria-hidden="true">*</span></span>
            <input inputMode="numeric" value={f.port} onChange={(e) => set({ port: e.target.value.replace(/\D/g, '') })} style={fieldMark(draft.changed((v) => v.port))} /></label>
          <label className="ecs-check"><input type="checkbox" checked={f.secure} onChange={(e) => set({ secure: e.target.checked })} /> {t('business.email.secure')}</label>
          <label>{t('business.email.username')}
            <input value={f.username} autoComplete="off" onChange={(e) => set({ username: e.target.value })} style={fieldMark(draft.changed((v) => v.username))} /></label>
          <label>{t('business.email.password')}
            <input type="password" value={f.password} autoComplete="new-password" placeholder={saved?.has_password ? t('business.email.passwordKept') : ''}
              onChange={(e) => set({ password: e.target.value })} style={fieldMark(draft.changed((v) => v.password))} /></label>
          <label><span className="ecs-label">{t('business.email.fromEmail')}<span className="ecs-req" aria-hidden="true">*</span></span>
            <input type="email" value={f.from_email} onChange={(e) => set({ from_email: e.target.value })} placeholder={t('business.email.fromPlaceholder')} aria-invalid={fromBad} style={fieldMark(draft.changed((v) => v.from_email))} />
            {fromBad && <span className="ecs-error" role="alert">{t('business.email.fromNotEmail')}</span>}</label>
        </div>
      )}
      <div className="ecs-grid">
        <label>{t('business.email.fromName')}
          <input value={f.from_name} disabled={lockedProvided} onChange={(e) => set({ from_name: e.target.value })} style={fieldMark(draft.changed((v) => v.from_name))} /></label>
        <label>{t('business.email.replyTo')}
          <input type="email" value={f.reply_to} disabled={lockedProvided} onChange={(e) => set({ reply_to: e.target.value })} aria-invalid={replyBad} style={fieldMark(draft.changed((v) => v.reply_to))} />
          {replyBad && <span className="ecs-error" role="alert">{t('business.email.replyToNotEmail')}</span>}</label>
      </div>

      {saved && (
        <div className="ecs-test">
          <span className="ecs-muted">
            {saved.last_tested_at
              ? (saved.last_test_ok ? t('business.email.lastTestOk', { when: formatDateTime(saved.last_tested_at) }) : t('business.email.lastTestFailed', { when: formatDateTime(saved.last_tested_at), error: saved.last_test_error ?? '' }))
              : t('business.email.notTested')}
          </span>
          <div className="ecs-row">
            <input type="email" aria-label={t('business.email.testTo')} placeholder={t('business.email.testTo')} value={testTo} onChange={(e) => setTestTo(e.target.value)} />
            <Button size="sm" variant="secondary" onClick={() => { void test(); }} loading={testing} disabled={draft.dirty || !testTo.trim()}>{t('business.email.sendTest')}</Button>
            {(!lockedProvided) && <Button size="sm" variant="ghost" onClick={() => { void remove(); }}>{t('business.email.remove')}</Button>}
          </div>
          {draft.dirty && <p className="ecs-muted">{t('business.email.saveFirst')}</p>}
        </div>
      )}
    </div>
  );
}
