import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../design-system/components/actions/Button';
import { askConfirm, showMessage } from '../../design-system/components/feedback/dialogs';
import { useDraft, fieldMark, UnsavedTag } from '../unsaved/DraftSections';
import * as messagingApi from '../../api/messaging';
import type { WhatsAppConnection } from '../../api/messaging';
import { errorText } from '../events/eventHelpers';
import { formatDateTime } from '../../utils/format';
import './EmailConnectionSettings.css';

/**
 * The WhatsApp sender campaign messages are sent from (Phase 43 part 7b; Settings > Integrations, below SMS). It uses
 * the Twilio account of the SMS connection; only the sender (and a template id for the test) is entered here.
 */
interface Form { sender: string; test_content_sid: string }
const EMPTY: Form = { sender: '', test_content_sid: '' };
const PHONE = /^\+[1-9]\d{6,14}$/;
const CONTENT = /^HX[0-9a-f]{32}$/i;
const clean = (v: string) => v.replace(/^whatsapp:/i, '').replace(/[\s()-]/g, '');
const toForm = (c: WhatsAppConnection | null): Form => c ? { sender: c.sender ?? '', test_content_sid: c.test_content_sid ?? '' } : EMPTY;

export function WhatsAppConnectionSettings({ businessId }: { businessId: string }) {
  const { t } = useTranslation('settings');
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState<WhatsAppConnection | null>(null);
  const [hasAccount, setHasAccount] = useState(false);
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);

  const draft = useDraft<Form>('whatsapp-connection', t('business.whatsapp.title'), EMPTY, async (f) => {
    if (!saved && !f.sender && !f.test_content_sid) return f;
    const out = await messagingApi.saveWhatsAppConnection(businessId, { sender: clean(f.sender), test_content_sid: f.test_content_sid.trim() || undefined });
    setSaved(out);
    return toForm(out);
  });
  const f = draft.value;
  const set = (patch: Partial<Form>) => draft.setValue({ ...f, ...patch });

  useEffect(() => {
    setLoading(true);
    messagingApi.getWhatsAppConnection(businessId)
      .then((r) => { setSaved(r.connection); setHasAccount(r.has_account); draft.load(toForm(r.connection)); })
      .catch(() => { setSaved(null); draft.load(EMPTY); })
      .finally(() => setLoading(false));
  }, [businessId, draft.load]);

  const remove = async () => {
    if (!(await askConfirm({ message: t('business.whatsapp.removeConfirm'), confirmLabel: t('business.sms.remove'), destructive: true }))) return;
    try { await messagingApi.removeWhatsAppConnection(businessId); setSaved(null); draft.load(EMPTY); }
    catch (err: unknown) { void showMessage({ message: errorText(err, t('business.sms.removeFailed')), tone: 'error' }); }
  };
  const test = async () => {
    setTesting(true);
    try {
      await messagingApi.testWhatsAppConnection(businessId, clean(testTo));
      void showMessage({ message: t('business.whatsapp.testSent', { to: clean(testTo) }), tone: 'success' });
      const r = await messagingApi.getWhatsAppConnection(businessId); setSaved(r.connection);
    } catch (err: unknown) { void showMessage({ message: errorText(err, t('business.whatsapp.testFailed')), tone: 'error' }); }
    finally { setTesting(false); }
  };
  const copy = (text: string) => {
    navigator.clipboard.writeText(text)
      .then(() => { void showMessage({ message: t('business.sms.copied'), tone: 'success' }); })
      .catch(() => { void showMessage({ message: text, tone: 'info' }); });
  };

  if (loading) return <p className="ecs-muted">{t('common:loading')}</p>;
  const senderBad = f.sender.trim() !== '' && !PHONE.test(clean(f.sender));
  const contentBad = f.test_content_sid.trim() !== '' && !CONTENT.test(f.test_content_sid.trim());
  const testBad = testTo.trim() !== '' && !PHONE.test(clean(testTo));

  return (
    <div className="ecs">
      <h3 className="ecs-title">{t('business.whatsapp.title')}<UnsavedTag dirty={draft.dirty} /></h3>
      <p className="ecs-muted">{t('business.whatsapp.help')}</p>
      {!hasAccount ? <p className="ecs-note">{t('business.whatsapp.needsSms')}</p> : (
        <>
          <div className="ecs-grid">
            <label><span className="ecs-label">{t('business.whatsapp.sender')}<span className="ecs-req" aria-hidden="true">*</span></span>
              <input value={f.sender} autoComplete="off" spellCheck={false} placeholder={t('business.whatsapp.senderPlaceholder')} onChange={(e) => set({ sender: e.target.value })}
                aria-invalid={senderBad} style={fieldMark(draft.changed((v) => v.sender))} />
              {senderBad && <span className="ecs-error" role="alert">{t('business.whatsapp.senderInvalid')}</span>}</label>
            <label><span className="ecs-label">{t('business.whatsapp.testTemplate')}</span>
              <input className="ecs-mono" value={f.test_content_sid} autoComplete="off" spellCheck={false} placeholder={t('business.whatsapp.testTemplatePlaceholder')}
                onChange={(e) => set({ test_content_sid: e.target.value })} aria-invalid={contentBad} style={fieldMark(draft.changed((v) => v.test_content_sid))} />
              {contentBad && <span className="ecs-error" role="alert">{t('business.whatsapp.testTemplateInvalid')}</span>}</label>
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
                    <span className="ecs-muted">{t('business.whatsapp.inboundHelp')}</span>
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
                  <Button size="sm" variant="secondary" onClick={() => { void test(); }} loading={testing} disabled={draft.dirty || !testTo.trim() || testBad || !saved.test_content_sid}>{t('business.sms.sendTest')}</Button>
                  <Button size="sm" variant="ghost" onClick={() => { void remove(); }}>{t('business.sms.remove')}</Button>
                </div>
                {testBad && <span className="ecs-error" role="alert">{t('business.sms.testNumberInvalid')}</span>}
                {!saved.test_content_sid && <span className="ecs-muted">{t('business.whatsapp.testNeedsTemplate')}</span>}
                {draft.dirty && <p className="ecs-muted">{t('business.sms.saveFirst')}</p>}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
