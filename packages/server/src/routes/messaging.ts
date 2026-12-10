import express, { Router, Request, Response } from 'express';
import { authenticate, AuthenticatedRequest } from '../auth/middleware';
import { tenantContext } from '../auth/tenant-context';
import { requirePermission, isSystemRole } from '../auth/permissions';
import { publicFormLimiter } from '../middleware/rate-limit';
import { success, error } from '../utils/response';
import * as connections from '../services/messaging-connections.service';
import { MessagingConnectionError } from '../services/messaging-connections.service';
import { sendCampaignEmail, sendCampaignSms, sendCampaignWhatsApp, CampaignSendError } from '../services/campaign-send.service';
import { validSignature } from '../services/twilio-gateway';
import * as twilioWebhooks from '../services/twilio-webhooks.service';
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
      bodyHtml: `<p>${msg('email:campaign.testBody')}</p>`,
    });
    await connections.recordTest(businessId, 'email', out.status === 'sent', out.error);
    if (out.status !== 'sent') { error(res, msg('errors:messaging.testFailed', { error: out.error ?? '' }), 'SEND_FAILED', 502); return; }
    success(res, { sent: true });
  } catch (err) { fail(res, err, 'Failed to send the test'); }
});

// ── SMS through Twilio (part 7a; design 5.2a) ───────────────────────────────

messagingRouter.get('/sms', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, { connection: await connections.getSmsConnection(businessId) }); }
  catch (err) { fail(res, err, 'Failed to load the SMS connection'); }
});

messagingRouter.put('/sms', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const body = req.body ?? {};
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  try {
    success(res, await connections.saveSmsConnection(businessId,
      { account_sid: text(body.account_sid), auth_token: text(body.auth_token), sender: text(body.sender) }, (req as AuthenticatedRequest).user.sub));
  } catch (err) { fail(res, err, 'Failed to save the SMS connection'); }
});

messagingRouter.delete('/sms', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { await connections.removeConnection(businessId, 'sms', (req as AuthenticatedRequest).user.sub, byPlatform(req)); success(res, { removed: true }); }
  catch (err) { fail(res, err, 'Failed to remove the SMS connection'); }
});

/** Text a number the business gives. A trial account may send only Twilio's own example texts, so one of those is used. */
messagingRouter.post('/sms/test', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const to = typeof req.body?.to === 'string' ? req.body.to.replace(/[\s()-]/g, '') : '';
  if (!connections.E164.test(to)) { error(res, msg('errors:messaging.testNumberRequired'), 'VALIDATION_ERROR', 400); return; }
  try {
    const conn = await connections.getSmsConnection(businessId);
    if (!conn) { error(res, msg('errors:messaging.noSmsConnection'), 'NO_CONNECTION', 409); return; }
    const trial = conn.account_type === 'Trial';
    const out = await sendCampaignSms({
      businessId, to, isTest: true,
      body: trial ? 'sms_marketing_promotions' : `${msg('email:campaign.smsTestBody')}\n${msg('email:campaign.smsStop')}`,
    });
    await connections.recordTest(businessId, 'sms', out.status === 'sent', out.error);
    if (out.status !== 'sent') { error(res, msg('errors:messaging.testFailed', { error: out.error ?? '' }), 'SEND_FAILED', 502); return; }
    success(res, { sent: true, trial });
  } catch (err) { fail(res, err, 'Failed to send the test'); }
});

// ── WhatsApp through Twilio (part 7b; design 5.2b): the SMS connection's account, a WhatsApp sender ──

messagingRouter.get('/whatsapp', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, { connection: await connections.getWhatsAppConnection(businessId), has_account: !!(await connections.twilioAccount(businessId)) }); }
  catch (err) { fail(res, err, 'Failed to load the WhatsApp connection'); }
});

messagingRouter.put('/whatsapp', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const body = req.body ?? {};
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  try {
    success(res, await connections.saveWhatsAppConnection(businessId,
      { sender: text(body.sender), test_content_sid: text(body.test_content_sid) }, (req as AuthenticatedRequest).user.sub));
  } catch (err) { fail(res, err, 'Failed to save the WhatsApp connection'); }
});

messagingRouter.delete('/whatsapp', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { await connections.removeConnection(businessId, 'whatsapp', (req as AuthenticatedRequest).user.sub, byPlatform(req)); success(res, { removed: true }); }
  catch (err) { fail(res, err, 'Failed to remove the WhatsApp connection'); }
});

/** Send the test template (on a trial, one of Twilio's examples) to a number the business gives. */
messagingRouter.post('/whatsapp/test', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const to = typeof req.body?.to === 'string' ? req.body.to.replace(/^whatsapp:/i, '').replace(/[\s()-]/g, '') : '';
  if (!connections.E164.test(to)) { error(res, msg('errors:messaging.testNumberRequired'), 'VALIDATION_ERROR', 400); return; }
  try {
    const conn = await connections.getWhatsAppConnection(businessId);
    if (!conn) { error(res, msg('errors:messaging.noWhatsAppConnection'), 'NO_CONNECTION', 409); return; }
    if (!conn.test_content_sid) { error(res, msg('errors:messaging.contentSidRequired'), 'VALIDATION_ERROR', 400); return; }
    const out = await sendCampaignWhatsApp({ businessId, to, isTest: true, contentSid: conn.test_content_sid, variables: {} });
    await connections.recordTest(businessId, 'whatsapp', out.status === 'sent', out.error);
    if (out.status !== 'sent') { error(res, msg('errors:messaging.testFailed', { error: out.error ?? '' }), 'SEND_FAILED', 502); return; }
    success(res, { sent: true });
  } catch (err) { fail(res, err, 'Failed to send the test'); }
});

/**
 * Twilio's calls (public; no sign-in): each must carry Twilio's signature over the exact address it called, made with
 * the connection's Auth Token; anything else is refused.
 */
export const publicTwilioRouter = Router();
publicTwilioRouter.use(express.urlencoded({ extended: false, limit: '100kb' }));

function calledUrl(req: Request): string {
  const base = connections.publicApiBase();
  if (base) return `${base}${req.originalUrl}`;
  const proto = (req.get('x-forwarded-proto') || req.protocol).split(',')[0].trim();
  return `${proto}://${req.get('x-forwarded-host') || req.get('host')}${req.originalUrl}`;
}

async function signed(req: Request, res: Response): Promise<twilioWebhooks.WebhookConnection | null> {
  const id = req.params.connectionId;
  const conn = UUID.test(id) ? await connections.webhookConnection(id) : null;
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries((req.body ?? {}) as Record<string, unknown>)) if (typeof v === 'string') params[k] = v;
  if (!conn || !validSignature(conn.auth_token, req.get('x-twilio-signature') || '', calledUrl(req), params)) {
    res.status(403).type('text/plain').send('Forbidden');
    return null;
  }
  req.body = params;
  return conn;
}

publicTwilioRouter.post('/:connectionId/status', async (req: Request, res: Response) => {
  try {
    const conn = await signed(req, res); if (!conn) return;
    await twilioWebhooks.handleStatus(conn, req.body as Record<string, string>);
    res.status(204).end();
  } catch (err) { console.error('Twilio status callback', (err as Error)?.message); res.status(500).end(); }
});

publicTwilioRouter.post('/:connectionId/inbound', async (req: Request, res: Response) => {
  try {
    const conn = await signed(req, res); if (!conn) return;
    await twilioWebhooks.handleInbound(conn, req.body as Record<string, string>);
    // An empty answer: DayStream never texts back (Twilio sends the STOP, START and HELP confirmations itself).
    res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  } catch (err) { console.error('Twilio inbound message', (err as Error)?.message); res.status(500).end(); }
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
    for (const ch of ['email', 'sms', 'whatsapp', 'post']) if (typeof req.body?.[ch] === 'boolean') changes[ch] = req.body[ch];
    // Service messages (Non-marketing campaigns; design 5.1a), per channel.
    const service: Record<string, boolean> = {};
    const given = req.body?.service && typeof req.body.service === 'object' ? req.body.service as Record<string, unknown> : {};
    for (const ch of ['email', 'sms', 'whatsapp', 'post']) if (typeof given[ch] === 'boolean') service[ch] = given[ch] as boolean;
    const page = await preferences.setPreferences(req.params.token, changes, req.ip || null, service);
    if (!page) { error(res, msg('errors:messaging.linkInvalid'), 'INVALID_LINK', 404); return; }
    success(res, page);
  } catch (err) { console.error('Preference page', (err as Error)?.message); error(res, msg('errors:messaging.pageFailed'), 'INTERNAL_ERROR', 500); }
});

/** One-click unsubscribe from the mail program (List-Unsubscribe-Post): stops marketing on the channel at once. */
publicCampaignPreferencesRouter.post('/:token/unsubscribe', async (req: Request, res: Response) => {
  try {
    const channel = req.query.channel === 'sms' || req.query.channel === 'whatsapp' ? req.query.channel : 'email';
    // A Non-marketing message's one-click stop switches off service messages on the channel (design 5.1a).
    const service = req.query.category === 'service';
    const page = service
      ? await preferences.setPreferences(req.params.token, {}, req.ip || null, { [channel]: false })
      : await preferences.setPreferences(req.params.token, { [channel]: false }, req.ip || null);
    if (!page) { error(res, msg('errors:messaging.linkInvalid'), 'INVALID_LINK', 404); return; }
    success(res, { unsubscribed: channel, category: service ? 'service' : 'marketing' });
  } catch (err) { console.error('One-click unsubscribe', (err as Error)?.message); error(res, msg('errors:messaging.pageFailed'), 'INTERNAL_ERROR', 500); }
});
