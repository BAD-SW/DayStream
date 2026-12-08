import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../../design-system/components/feedback/Modal';
import { errorText } from '../events/eventHelpers';
import * as api from '../../api/campaignTemplates';
import type { CampaignPreview } from '../../api/campaignTemplates';
import type { CampaignChannel } from '@daystream/shared';
import './CampaignTemplates.css';

export interface PreviewRequest {
  channel: CampaignChannel; language: string; languageLabel: string; subject: string | null; body: string;
  branding: api.CampaignTemplateBranding; samples: Record<string, string>; attachments: api.CampaignAttachment[];
}

/**
 * The preview of a version (design 4.1b), made by the server with the renderer used for sending: the email as it
 * arrives, the SMS with its length and parts, the WhatsApp bubble, the printed page. Shown in a sandboxed frame.
 */
export function CampaignPreviewModal({ businessId, request, onClose }: { businessId: string; request: PreviewRequest; onClose: () => void }) {
  const { t } = useTranslation('campaigns');
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.previewVersion(businessId, {
      channel: request.channel, language: request.language, subject: request.subject, body: request.body,
      branding: request.branding, samples: request.samples,
    }).then((p) => { if (live) setPreview(p); })
      .catch((err: unknown) => { if (live) setProblem(errorText(err, t('preview.failed'))); });
    return () => { live = false; };
  }, [businessId, request, t]);

  const files = request.attachments;
  return (
    <Modal open onClose={onClose} size="lg" title={t('preview.title', { channel: t(`channel.${request.channel}`), language: request.languageLabel })}>
      <div className="ctp">
        <p className="cte-muted">{t('preview.note')}</p>
        {problem && <p className="cte-error" role="alert">{problem}</p>}
        {!preview && !problem && <p className="cte-muted">{t('preview.loading')}</p>}
        {preview?.channel === 'email' && (
          <>
            <div className="ctp-subject"><strong>{t('preview.subject')}:</strong> {preview.email.subject}</div>
            {/* No scripts, no same-origin: the frame only draws the message. */}
            <iframe className="ctp-frame" title={t('preview.emailFrame')} sandbox="" srcDoc={preview.email.html} />
            {files.map((f) => <span key={f.id} className="cte-muted">{t('preview.attachment', { name: f.filename })}</span>)}
          </>
        )}
        {preview?.channel === 'sms' && (
          <div className="ctp-phone">
            <div className="ctp-bubble">{preview.sms.text}</div>
            <span className="cte-muted">{t('preview.smsCount', { characters: preview.sms.measure.characters, parts: preview.sms.measure.parts })}</span>
          </div>
        )}
        {preview?.channel === 'whatsapp' && (
          <div className="ctp-phone">
            {files.map((f) => <span key={f.id} className="ctp-bubble ctp-bubble-wa">{t('preview.attachment', { name: f.filename })}</span>)}
            <div className="ctp-bubble ctp-bubble-wa">{preview.whatsapp.text}</div>
          </div>
        )}
        {preview?.channel === 'post' && (
          <iframe className="ctp-frame ctp-sheet" title={t('preview.postFrame')} sandbox="" srcDoc={preview.post.html} />
        )}
      </div>
    </Modal>
  );
}
