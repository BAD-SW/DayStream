import { Router, Request, Response } from 'express';
import { authenticate, AuthenticatedRequest } from '../auth/middleware';
import { tenantContext } from '../auth/tenant-context';
import { requirePermission, isSystemRole } from '../auth/permissions';
import { publicFormLimiter } from '../middleware/rate-limit';
import { success, error } from '../utils/response';
import * as connections from '../services/messaging-connections.service';
import { MessagingConnectionError } from '../services/messaging-connections.service';
import { sendCampaignEmail, CampaignSendError } from '../services/campaign-send.service';
import * as preferences from '../services/campaign-preferences.service';
import { msg } from '../i18n';

/**
 * The business's messaging connections (Settings > Integrations; Phase 43 part 2) and the customer's public
 * preference page reached from a campaign message's unsubscribe link.
 */
export const messagingRouter = Router();
messagingRouter.use(authenticate);
messagingRouter.use(tenantContext);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function businessOf(req: Request, res: Response): string | null {
  const id = typeof req.query.business_id === 'string' ? req.query.business_id : (req.body?.business_id as string | undefined);
  if (!id || !UUID.test(id)) { error(res, msg('errors:messaging.businessIdRequired'), 'VALIDATION_ERROR', 400); return null; }
  return id;
}
function fail(res: Response, err: unknown, fallback: string) {
  if (err instanceof MessagingConnectionError || err instanceof CampaignSendError) { error(res, err.message, err.code, err.status); return; }
  console.error(fallback, (err as Error)?.message || err);
  error(res, fallback, 'INTERNAL_ERROR', 500);
}
const byPlatform = (req: Request) => isSystemRole((req as AuthenticatedRequest).user.role);

messagingRouter.get('/email', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, { connection: await connections.getEmailConnection(businessId), can_provide_daystream: byPlatform(req) }); }
  catch (err) { fail(res, err, 'Failed to load the email connection'); }
});

messagingRouter.put('/email', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const provider = req.body?.provider;
  if (provider !== 'smtp' && provider !== 'daystream') { error(res, msg('errors:messaging.providerRequired'), 'VALIDATION_ERROR', 400); return; }
  try {
    success(res, await connections.saveEmailConnection(businessId, { ...req.body, provider }, (req as AuthenticatedRequest).user.sub, byPlatform(req)));
  } catch (err) { fail(res, err, 'Failed to save the email connection'); }
});

messagingRouter.delete('/email', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { await connections.removeConnection(businessId, 'email', (req as AuthenticatedRequest).user.sub, byPlatform(req)); success(res, { removed: true }); }
  catch (err) { fail(res, err, 'Failed to remove the email connection'); }
});

/** Send a test campaign email (with the footer, as a campaign would) to an address the business gives. */
messagingRouter.post('/email/test', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const to = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
  if (!EMAIL.test(to)) { error(res, msg('errors:messaging.testAddressRequired'), 'VALIDATION_ERROR', 400); return; }
  try {
    const out = await sendCampaignEmail({
      businessId, to, isTest: true,
      subject: msg('email:campaign.testSubject'),
      html: `<p>${msg('email:campaign.testBody')}</p>`,
      text: msg('email:campaign.testBody'),
    });
    await connections.recordTest(businessId, 'email', out.status === 'sent', out.error);
    if (out.status !== 'sent') { error(res, msg('errors:messaging.testFailed', { error: out.error ?? '' }), 'SEND_FAILED', 502); return; }
    success(res, { sent: true });
  } catch (err) { fail(res, err, 'Failed to send the test'); }
});

// ── The public preference page (no sign-in; the link's token is the key) ────

export const publicCampaignPreferencesRouter = Router();
publicCampaignPreferencesRouter.use(publicFormLimiter);

publicCampaignPreferencesRouter.get('/:token', async (req: Request, res: Response) => {
  try {
    const page = await preferences.getPreferencePage(req.params.token);
    if (!page) { error(res, msg('errors:messaging.linkInvalid'), 'INVALID_LINK', 404); return; }
    success(res, page);
  } catch (err) { console.error('Preference page', (err as Error)?.message); error(res, msg('errors:messaging.pageFailed'), 'INTERNAL_ERROR', 500); }
});

publicCampaignPreferencesRouter.put('/:token', async (req: Request, res: Response) => {
  try {
    const changes: Record<string, boolean> = {};
    for (const ch of ['email', 'sms', 'whatsapp']) if (typeof req.body?.[ch] === 'boolean') changes[ch] = req.body[ch];
    const page = await preferences.setPreferences(req.params.token, changes, req.ip || null);
    if (!page) { error(res, msg('errors:messaging.linkInvalid'), 'INVALID_LINK', 404); return; }
    success(res, page);
  } catch (err) { console.error('Preference page', (err as Error)?.message); error(res, msg('errors:messaging.pageFailed'), 'INTERNAL_ERROR', 500); }
});

/** One-click unsubscribe from the mail program (List-Unsubscribe-Post): stops marketing on the channel at once. */
publicCampaignPreferencesRouter.post('/:token/unsubscribe', async (req: Request, res: Response) => {
  try {
    const channel = req.query.channel === 'sms' || req.query.channel === 'whatsapp' ? req.query.channel : 'email';
    const page = await preferences.setPreferences(req.params.token, { [channel]: false }, req.ip || null);
    if (!page) { error(res, msg('errors:messaging.linkInvalid'), 'INVALID_LINK', 404); return; }
    success(res, { unsubscribed: channel });
  } catch (err) { console.error('One-click unsubscribe', (err as Error)?.message); error(res, msg('errors:messaging.pageFailed'), 'INTERNAL_ERROR', 500); }
});
