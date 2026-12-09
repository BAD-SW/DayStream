import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../design-system/components/actions/Button';
import { askConfirm, showMessage } from '../../design-system/components/feedback/dialogs';
import { useDraft, fieldMark, UnsavedTag } from '../unsaved/DraftSections';
import * as messagingApi from '../../api/messaging';
import type { SmsConnection } from '../../api/messaging';
import { errorText } from '../events/eventHelpers';
import { formatDateTime } from '../../utils/format';
import './EmailConnectionSettings.css';

/**
 * The Twilio account campaign texts are sent through (Phase 43 part 7a; Settings > Integrations, below the email
 * connection). The business's own account: Account SID, Auth Token and the sending number (or a Messaging Service).
 * Saved with the page's Save changes, after Twilio accepts the details; the test texts a number the business gives.
 */
interface Form { account_sid: string; auth_token: string; sender: string }
const EMPTY: Form = { account_sid: '', auth_token: '', sender: '' };
const SID = /^AC[0-9a-f]{32}$/i;
const SENDER = /^(\+[1-9]\d{6,14}|MG[0-9a-f]{32})$/i;
const clean = (v: string) => v.replace(/[\s()-]/g, '');

const toForm = (c: SmsConnection | null): Form => c ? { account_sid: c.account_sid ?? '', auth_token: '', sender: c.sender ?? '' } : EMPTY;

export function SmsConnectionSettings({ businessId }: { businessId: string }) {
  const { t } = useTranslation('settings');
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState<SmsConnection | null>(null);
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);

  const draft = useDraft<Form>('sms-connection', t('business.sms.title'), EMPTY, async (f) => {
    // Nothing set up and nothing typed: nothing to save.
    if (!saved && !f.account_sid && !f.auth_token && !f.sender) return f;
    const out = await messagingApi.saveSmsConnection(businessId, {
      account_sid: f.account_sid.trim(), auth_token: f.auth_token.trim() || undefined, sender: clean(f.sender),
    });
    setSaved(out);
    return toForm(out);
  });
  const f = draft.value;
  const set = (patch: Partial<Form>) => draft.setValue({ ...f, ...patch });

  useEffect(() => {
    setLoading(true);
    messagingApi.getSmsConnection(businessId)
      .then((r) => { setSaved(r.connection); draft.load(toForm(r.connection)); })
      .catch(() => { setSaved(null); draft.load(EMPTY); })
      .finally(() => setLoading(false));
  }, [businessId, draft.load]);

  const remove = async () => {
    if (!(await askConfirm({ message: t('business.sms.removeConfirm'), confirmLabel: t('business.sms.remove'), destructive: true }))) return;
    try { await messagingApi.removeSmsConnection(businessId); setSaved(null); draft.load(EMPTY); }
    catch (err: unknown) { void showMessage({ message: errorText(err, t('business.sms.removeFailed')), tone: 'error' }); }
  };
  const test = async () => {
    setTesting(true);
    try {
      const out = await messagingApi.testSmsConnection(businessId, clean(testTo));
      void showMessage({ message: t(out.trial ? 'business.sms.testSentTrial' : 'business.sms.testSent', { to: clean(testTo) }), tone: 'success' });
      const r = await messagingApi.getSmsConnection(businessId); setSaved(r.connection);
    } catch (err: unknown) { void showMessage({ message: errorText(err, t('business.sms.testFailed')), tone: 'error' }); }
    finally { setTesting(false); }
  };
  const copy = (text: string) => {
    navigator.clipboard.writeText(text)
      .then(() => { void showMessage({ message: t('business.sms.copied'), tone: 'success' }); })
      .catch(() => { void showMessage({ message: text, tone: 'info' }); });
  };

  if (loading) return <p className="ecs-muted">{t('common:loading')}</p>;
  // Shown under the field as soon as it holds something of the wrong shape (the server checks again).
  const sidBad = f.account_sid.trim() !== '' && !SID.test(f.account_sid.trim());
  const senderBad = f.sender.trim() !== '' && !SENDER.test(clean(f.sender));
  const testBad = testTo.trim() !== '' && !/^\+[1-9]\d{6,14}$/.test(clean(testTo));

  return (
    <div className="ecs">
      <h3 className="ecs-title">{t('business.sms.title')}<UnsavedTag dirty={draft.dirty} /></h3>
      <p className="ecs-muted">{t('business.sms.help')}</p>

      <div className="ecs-grid ecs-grid-sms">
        <label><span className="ecs-label">{t('business.sms.accountSid')}<span className="ecs-req" aria-hidden="true">*</span></span>
          <input className="ecs-mono" value={f.account_sid} autoComplete="off" spellCheck={false} placeholder={t('business.sms.sidPlaceholder')} onChange={(e) => set({ account_sid: e.target.value })}
            aria-invalid={sidBad} style={fieldMark(draft.changed((v) => v.account_sid))} />
          {sidBad && <span className="ecs-error" role="alert">{t('business.sms.sidInvalid')}</span>}</label>
        <label><span className="ecs-label">{t('business.sms.authToken')}<span className="ecs-req" aria-hidden="true">*</span></span>
          <input type="password" value={f.auth_token} autoComplete="new-password" placeholder={saved?.has_auth_token ? t('business.sms.tokenKept') : ''}
            onChange={(e) => set({ auth_token: e.target.value })} style={fieldMark(draft.changed((v) => v.auth_token))} /></label>
        <label><span className="ecs-label">{t('business.sms.sender')}<span className="ecs-req" aria-hidden="true">*</span></span>
          <input value={f.sender} autoComplete="off" spellCheck={false} placeholder="+15551234567" onChange={(e) => set({ sender: e.target.value })}
            aria-invalid={senderBad} style={fieldMark(draft.changed((v) => v.sender))} />
          {senderBad && <span className="ecs-error" role="alert">{t('business.sms.senderInvalid')}</span>}</label>
      </div>

      {saved && (
        <>
          <div className="ecs-block">
            <h4 className="ecs-subtitle">{t('business.sms.inbound')}</h4>
            {saved.inbound_url ? (
              <>
                <div className="ecs-row">
                  <code className="ecs-mono">{saved.inbound_url}</code>
                  <Button size="sm" variant="ghost" onClick={() => copy(saved.inbound_url!)}>{t('business.sms.copy')}</Button>
                </div>
                <span className="ecs-muted">{t('business.sms.inboundHelp')}</span>
              </>
            ) : <span className="ecs-muted">{t('business.sms.noPublicAddress')}</span>}
          </div>
          <div className="ecs-block">
            <h4 className="ecs-subtitle">{t('business.sms.testTitle')}</h4>
            <span className="ecs-muted">
              {saved.last_tested_at
                ? (saved.last_test_ok ? t('business.sms.lastTestOk', { when: formatDateTime(saved.last_tested_at) }) : t('business.sms.lastTestFailed', { when: formatDateTime(saved.last_tested_at), error: saved.last_test_error ?? '' }))
                : t('business.sms.notTested')}
            </span>
            <div className="ecs-row">
              <input type="tel" aria-label={t('business.sms.testTo')} placeholder={t('business.sms.testTo')} value={testTo} aria-invalid={testBad} onChange={(e) => setTestTo(e.target.value)} />
              <Button size="sm" variant="secondary" onClick={() => { void test(); }} loading={testing} disabled={draft.dirty || !testTo.trim() || testBad}>{t('business.sms.sendTest')}</Button>
              <Button size="sm" variant="ghost" onClick={() => { void remove(); }}>{t('business.sms.remove')}</Button>
            </div>
            {testBad && <span className="ecs-error" role="alert">{t('business.sms.testNumberInvalid')}</span>}
            {draft.dirty && <p className="ecs-muted">{t('business.sms.saveFirst')}</p>}
          </div>
        </>
      )}
    </div>
  );
}
