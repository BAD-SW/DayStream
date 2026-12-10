import { Router, Request, Response } from 'express';
import multer from 'multer';
import { authenticate, AuthenticatedRequest } from '../auth/middleware';
import { tenantContext } from '../auth/tenant-context';
import { requirePermission } from '../auth/permissions';
import { success, error } from '../utils/response';
import * as templates from '../services/campaign-templates.service';
import { CampaignTemplateError } from '../services/campaign-templates.service';
import * as whatsappTemplates from '../services/campaign-whatsapp-templates.service';
import { CampaignSendError } from '../services/campaign-send.service';
import { msg } from '../i18n';

/**
 * Campaign templates (Phase 43 part 3; design 4 and 8): Campaigns > Templates. Every request names its business.
 */
export const campaignTemplatesRouter = Router();
campaignTemplatesRouter.use(authenticate);
campaignTemplatesRouter.use(tenantContext);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LANGUAGE = /^[a-z]{2}(-[A-Z]{2})?$/;
// One file at a time; the service checks each kind's own limit (5 MB).
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

function businessOf(req: Request, res: Response): string | null {
  const id = typeof req.query.business_id === 'string' ? req.query.business_id : (req.body?.business_id as string | undefined);
  if (!id || !UUID.test(id)) { error(res, msg('errors:campaignTemplates.businessIdRequired'), 'VALIDATION_ERROR', 400); return null; }
  return id;
}
function templateOf(req: Request, res: Response): string | null {
  if (!UUID.test(req.params.id)) { error(res, msg('errors:campaignTemplates.notFound'), 'NOT_FOUND', 404); return null; }
  return req.params.id;
}
function languageOf(req: Request, res: Response): string | null {
  if (!LANGUAGE.test(req.params.language)) { error(res, msg('errors:campaignTemplates.languageInvalid'), 'VALIDATION_ERROR', 400); return null; }
  return req.params.language;
}
function fail(res: Response, err: unknown, fallback: string) {
  if (err instanceof CampaignTemplateError || err instanceof CampaignSendError) { error(res, err.message, err.code, err.status); return; }
  console.error(fallback, (err as Error)?.message || err);
  error(res, msg('errors:campaignTemplates.failed'), 'INTERNAL_ERROR', 500);
}
const actor = (req: Request) => (req as AuthenticatedRequest).user.sub;

campaignTemplatesRouter.get('/', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const status = req.query.status === 'archived' ? 'archived' : 'active';
  try { success(res, await templates.listTemplates(businessId, status)); } catch (err) { fail(res, err, 'List campaign templates'); }
});

campaignTemplatesRouter.post('/', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, await templates.createTemplate(businessId, req.body ?? {}, actor(req)), undefined, 201); } catch (err) { fail(res, err, 'Create campaign template'); }
});

/** The preview of what is on screen (saved or not), filled with sample values. */
campaignTemplatesRouter.post('/preview', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try {
    success(res, await templates.preview(businessId, {
      channel: req.body?.channel, language: String(req.body?.language ?? ''), subject: req.body?.subject, body: req.body?.body,
      branding: req.body?.branding ?? undefined, samples: req.body?.samples,
    }));
  } catch (err) { fail(res, err, 'Preview campaign template'); }
});

campaignTemplatesRouter.get('/:id', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  try { success(res, await templates.getTemplate(businessId, id)); } catch (err) { fail(res, err, 'Get campaign template'); }
});

campaignTemplatesRouter.put('/:id', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  try { success(res, await templates.updateTemplate(businessId, id, req.body ?? {}, actor(req))); } catch (err) { fail(res, err, 'Update campaign template'); }
});

campaignTemplatesRouter.post('/:id/copy', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  try { success(res, await templates.copyTemplate(businessId, id, actor(req)), undefined, 201); } catch (err) { fail(res, err, 'Copy campaign template'); }
});

campaignTemplatesRouter.post('/:id/archive', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  try { success(res, await templates.setTemplateStatus(businessId, id, 'archived', actor(req))); } catch (err) { fail(res, err, 'Archive campaign template'); }
});

campaignTemplatesRouter.post('/:id/restore', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  try { success(res, await templates.setTemplateStatus(businessId, id, 'active', actor(req))); } catch (err) { fail(res, err, 'Restore campaign template'); }
});

campaignTemplatesRouter.put('/:id/versions/:channel/:language', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  const language = languageOf(req, res); if (!language) return;
  try {
    success(res, await templates.saveVersion(businessId, id, req.params.channel, language,
      { subject: req.body?.subject, body: req.body?.body, attachments: req.body?.attachments }, actor(req)));
  } catch (err) { fail(res, err, 'Save campaign template version'); }
});

campaignTemplatesRouter.delete('/:id/versions/:channel/:language', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  const language = languageOf(req, res); if (!language) return;
  try { await templates.removeVersion(businessId, id, req.params.channel, language); success(res, { removed: true }); }
  catch (err) { fail(res, err, 'Remove campaign template version'); }
});

/** Send the saved email version, filled with the sample values, to the address given. */
campaignTemplatesRouter.post('/:id/versions/email/:language/test', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  const language = languageOf(req, res); if (!language) return;
  const to = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
  if (!EMAIL.test(to)) { error(res, msg('errors:messaging.testAddressRequired'), 'VALIDATION_ERROR', 400); return; }
  try {
    const out = await templates.testSendEmail(businessId, id, language, to, req.body?.samples);
    if (!out.sent) { error(res, msg('errors:messaging.testFailed', { error: out.error ?? '' }), 'SEND_FAILED', 502); return; }
    success(res, { sent: true });
  } catch (err) { fail(res, err, 'Test campaign template'); }
});

/** Submit the saved WhatsApp version to Meta for approval, through the business's Twilio account (part 7b). */
campaignTemplatesRouter.post('/:id/versions/whatsapp/:language/submit', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  const language = languageOf(req, res); if (!language) return;
  try { success(res, await whatsappTemplates.submitVersion(businessId, id, language, req.body?.samples, actor(req))); }
  catch (err) { fail(res, err, 'Submit WhatsApp template'); }
});
/** Check now: read the WhatsApp version's approval from Twilio. */
campaignTemplatesRouter.post('/:id/versions/whatsapp/:language/check', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  const language = languageOf(req, res); if (!language) return;
  try { success(res, await whatsappTemplates.checkVersion(businessId, id, language)); }
  catch (err) { fail(res, err, 'Check WhatsApp template'); }
});
function uploaded(req: Request, res: Response): templates.UploadedFile | null {
  const f = (req as Request & { file?: Express.Multer.File }).file;
  if (!f) { error(res, msg('errors:campaignTemplates.fileRequired'), 'VALIDATION_ERROR', 400); return null; }
  return { originalname: f.originalname, mimetype: f.mimetype, size: f.size, buffer: f.buffer };
}
/** Multer's own refusal (a file over 5 MB) as a clear message. */
function single(field: string) {
  const handler = upload.single(field);
  return (req: Request, res: Response, next: (err?: unknown) => void) => handler(req, res, (err: unknown) => {
    if (err) { error(res, msg('errors:campaignTemplates.fileTooLarge'), 'VALIDATION_ERROR', 400); return; }
    next();
  });
}

campaignTemplatesRouter.post('/:id/images', requirePermission('campaigns:*'), single('file'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  const file = uploaded(req, res); if (!file) return;
  try { success(res, await templates.uploadImage(businessId, id, file), undefined, 201); } catch (err) { fail(res, err, 'Upload campaign image'); }
});

campaignTemplatesRouter.post('/:id/attachments', requirePermission('campaigns:*'), single('file'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = templateOf(req, res); if (!id) return;
  const file = uploaded(req, res); if (!file) return;
  try { success(res, await templates.uploadAttachment(businessId, id, file), undefined, 201); } catch (err) { fail(res, err, 'Upload campaign attachment'); }
});
