import { adminPool } from '../db/pool';
import { campaignMailer, campaignTexter, campaignWhatsApper, E164 } from './messaging-connections.service';
import { TwilioError } from './twilio-gateway';
import { setConsent } from './consent.service';
import { preferenceUrl, oneClickUrl } from './campaign-preferences.service';
import { msg } from '../i18n';
import { resolveBranding, campaignFooter, emailDocument } from './campaign-render.service';
import type { Branding } from './campaign-render.service';

/**
 * Sending one campaign delivery (Phase 43, part 2; design 5 and 6). Every campaign email carries an unsubscribe
 * footer and the List-Unsubscribe headers (one click), and is recorded as a delivery. A test goes to the business's
 * own address, marked as a test.
 */

export class CampaignSendError extends Error {
  constructor(message: string, public status = 400, public code = 'SEND_FAILED') { super(message); this.name = 'CampaignSendError'; }
}

export interface EmailDelivery {
  businessId: string;
  to: string;
  subject: string;
  /** The message's body (filled and cleaned); the branded header and the unsubscribe footer are added here. */
  bodyHtml: string;
  /** The template's branding; the business's when not given. */
  branding?: Branding;
  /** The customer it is for: their preference link goes in the footer. A test may have none. */
  customerId?: string | null;
  language?: string | null;
  campaignId?: string | null;
  runId?: string | null;
  isTest?: boolean;
  /** A delivery prepared by a run: updated, not added. */
  deliveryId?: string;
  attachments?: { filename: string; content: Buffer; contentType?: string }[];
  /** A Non-marketing campaign's one-click stop switches off service messages (design 5.1a). */
  purpose?: 'marketing' | 'service';
}

export interface SmsDelivery {
  businessId: string;
  to: string;
  /** The full text, the stop line included (renderSms). */
  body: string;
  customerId?: string | null;
  language?: string | null;
  campaignId?: string | null;
  runId?: string | null;
  isTest?: boolean;
  deliveryId?: string;
}

/**
 * A campaign message sent to a customer, shown in their Inbox conversation, collapsed (part 7d; design 5.2c), so staff
 * see what a reply answers. Never for tests; a failure here never stops the send.
 */
async function intoThread(businessId: string, customerId: string | null | undefined, isTest: boolean | undefined, channel: 'email' | 'sms' | 'whatsapp', subject: string | null, body: string): Promise<void> {
  if (!customerId || isTest) return;
  const { recordAutomatic } = await import('./inbox.service');
  await recordAutomatic({ businessId, customerId, channel, subject: subject ?? undefined, body });
}

/** Twilio: the number replied STOP to this sender (https://www.twilio.com/docs/api/errors/21610). */
const TWILIO_OPTED_OUT = 21610;
/** Twilio: not a valid phone number, or not one that can take texts. */
const TWILIO_BAD_NUMBER = new Set([21211, 21614]);

/** Send one campaign SMS through the business's Twilio account and record it (part 7a; design 5.2a). */
export async function sendCampaignSms(d: SmsDelivery): Promise<{ id: string; status: 'sent' | 'failed'; error: string | null }> {
  const { rows: biz } = await adminPool.query('SELECT tenant_id, default_language FROM sys_businesses WHERE id = $1', [d.businessId]);
  if (!biz[0]) throw new CampaignSendError(msg('errors:messaging.businessNotFound'), 404, 'NOT_FOUND');
  const texter = await campaignTexter(d.businessId);
  if (!texter) throw new CampaignSendError(msg('errors:messaging.noSmsConnection'), 409, 'NO_CONNECTION');
  const language = d.language || biz[0].default_language || null;
  let id = d.deliveryId ?? '';
  if (id) {
    await adminPool.query(`UPDATE cmp_deliveries SET language = $2, address = $3 WHERE id = $1`, [id, language, d.to]);
  } else {
    const { rows } = await adminPool.query<{ id: string }>(
      `INSERT INTO cmp_deliveries (tenant_id, business_id, run_id, campaign_id, customer_id, channel, language, address, is_test, status)
       VALUES ($1, $2, $3, $4, $5, 'sms', $6, $7, $8, 'pending') RETURNING id`,
      [biz[0].tenant_id, d.businessId, d.runId ?? null, d.campaignId ?? null, d.customerId ?? null, language, d.to, d.isTest === true]);
    id = rows[0].id;
  }
  const failed = async (error: string) => {
    await adminPool.query(`UPDATE cmp_deliveries SET status = 'failed', error = $2 WHERE id = $1`, [id, error.slice(0, 1000)]);
    return { id, status: 'failed' as const, error };
  };
  if (!E164.test(d.to)) return failed('invalid_phone');
  // A trial account can only send Twilio's own example texts (design 5.2a): a campaign text would be refused.
  if (texter.trial && !d.isTest) return failed('twilio_trial');
  try {
    const out = await texter.send(d.to, d.body);
    await adminPool.query(`UPDATE cmp_deliveries SET status = 'sent', sent_at = NOW(), provider_message_id = $2 WHERE id = $1`, [id, out.sid]);
    await intoThread(d.businessId, d.customerId, d.isTest, 'sms', null, d.body);
    return { id, status: 'sent', error: null };
  } catch (err) {
    const code = err instanceof TwilioError ? err.code : null;
    if (d.customerId && !d.isTest && code === TWILIO_OPTED_OUT) {
      // Twilio blocks texts to a number that replied STOP: the customer has opted out, even if DayStream was not told.
      for (const category of ['marketing', 'service']) await setConsent({ customerId: d.customerId, channel: 'sms', category, given: false, method: 'keyword_reply' });
      return failed('opted_out');
    }
    if (d.customerId && !d.isTest && code !== null && TWILIO_BAD_NUMBER.has(code)) {
      await adminPool.query(`UPDATE cus_customers SET phone_deliverability = 'invalid', updated_at = NOW() WHERE id = $1 AND business_id = $2`, [d.customerId, d.businessId]);
    }
    const text = (err as Error)?.message || String(err);
    return failed(code !== null ? `Twilio ${code}: ${text}` : text);
  }
}

export interface WhatsAppDelivery {
  businessId: string;
  to: string;
  /** The approved template (HX…) and its numbered variables filled for this customer. */
  contentSid: string;
  variables: Record<string, string>;
  /** The message as the customer reads it, for their Inbox thread. */
  text?: string;
  customerId?: string | null;
  language?: string | null;
  campaignId?: string | null;
  runId?: string | null;
  isTest?: boolean;
  deliveryId?: string;
}

/** Twilio: the number is not an active WhatsApp user (https://www.twilio.com/docs/api/errors/63003, 63024). */
const WA_NOT_ON_WHATSAPP = new Set([63003, 63024]);
/** Twilio: Meta chose not to deliver a marketing message (63049; e.g. a template Meta reclassified as marketing, sent to a +1 number). */
const WA_META_NOT_DELIVERED = 63049;

/** Send one campaign WhatsApp message (an approved template) through the business's Twilio account (part 7b; design 5.2b). */
export async function sendCampaignWhatsApp(d: WhatsAppDelivery): Promise<{ id: string; status: 'sent' | 'failed'; error: string | null }> {
  const { rows: biz } = await adminPool.query('SELECT tenant_id, default_language FROM sys_businesses WHERE id = $1', [d.businessId]);
  if (!biz[0]) throw new CampaignSendError(msg('errors:messaging.businessNotFound'), 404, 'NOT_FOUND');
  const sender = await campaignWhatsApper(d.businessId);
  if (!sender) throw new CampaignSendError(msg('errors:messaging.noWhatsAppConnection'), 409, 'NO_CONNECTION');
  const language = d.language || biz[0].default_language || null;
  let id = d.deliveryId ?? '';
  if (id) {
    await adminPool.query(`UPDATE cmp_deliveries SET language = $2, address = $3 WHERE id = $1`, [id, language, d.to]);
  } else {
    const { rows } = await adminPool.query<{ id: string }>(
      `INSERT INTO cmp_deliveries (tenant_id, business_id, run_id, campaign_id, customer_id, channel, language, address, is_test, status)
       VALUES ($1, $2, $3, $4, $5, 'whatsapp', $6, $7, $8, 'pending') RETURNING id`,
      [biz[0].tenant_id, d.businessId, d.runId ?? null, d.campaignId ?? null, d.customerId ?? null, language, d.to, d.isTest === true]);
    id = rows[0].id;
  }
  const failed = async (error: string) => {
    await adminPool.query(`UPDATE cmp_deliveries SET status = 'failed', error = $2 WHERE id = $1`, [id, error.slice(0, 1000)]);
    return { id, status: 'failed' as const, error };
  };
  if (!E164.test(d.to)) return failed('invalid_phone');
  // A trial account can only send Twilio's own example templates (design 5.2b): a campaign message would be refused.
  if (sender.trial && !d.isTest) return failed('twilio_trial');
  try {
    const out = await sender.send(d.to, d.contentSid, d.variables);
    await adminPool.query(`UPDATE cmp_deliveries SET status = 'sent', sent_at = NOW(), provider_message_id = $2 WHERE id = $1`, [id, out.sid]);
    await intoThread(d.businessId, d.customerId, d.isTest, 'whatsapp', null, d.text ?? '');
    return { id, status: 'sent', error: null };
  } catch (err) {
    const code = err instanceof TwilioError ? err.code : null;
    if (code !== null && WA_NOT_ON_WHATSAPP.has(code)) return failed('not_on_whatsapp');
    if (code === WA_META_NOT_DELIVERED) return failed('meta_not_delivered');
    const text = (err as Error)?.message || String(err);
    return failed(code !== null ? `Twilio ${code}: ${text}` : text);
  }
}

/** A refusal meaning the address does not exist (not a full mailbox or a passing problem). */
const PERMANENT = /\b55[0-3]\b|5\.1\.[0-3]|5\.1\.10|user unknown|unknown user|no such user|does not exist|mailbox unavailable|recipient (address )?rejected|invalid recipient/i;

/** Send one campaign email and record it. Returns the delivery. */
export async function sendCampaignEmail(d: EmailDelivery): Promise<{ id: string; status: 'sent' | 'failed'; error: string | null }> {
  const { rows: biz } = await adminPool.query('SELECT tenant_id, name, default_language FROM sys_businesses WHERE id = $1', [d.businessId]);
  if (!biz[0]) throw new CampaignSendError(msg('errors:messaging.businessNotFound'), 404, 'NOT_FOUND');
  const mailer = await campaignMailer(d.businessId);
  if (!mailer) throw new CampaignSendError(msg('errors:messaging.noEmailConnection'), 409, 'NO_CONNECTION');
  const language = d.language || biz[0].default_language || null;
  const link = d.customerId ? preferenceUrl(d.customerId) : null;
  const branding = d.branding ?? await resolveBranding(d.businessId, null);
  const doc = emailDocument(branding, d.bodyHtml, campaignFooter(biz[0].name, language, link));
  const headers: Record<string, string> = {};
  if (d.customerId) {
    headers['List-Unsubscribe'] = `<${oneClickUrl(d.customerId, 'email', d.purpose ?? 'marketing')}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  let id = d.deliveryId ?? '';
  if (id) {
    await adminPool.query(`UPDATE cmp_deliveries SET language = $2, address = $3 WHERE id = $1`, [id, language, d.to]);
  } else {
    const { rows } = await adminPool.query<{ id: string }>(
      `INSERT INTO cmp_deliveries (tenant_id, business_id, run_id, campaign_id, customer_id, channel, language, address, is_test, status)
       VALUES ($1, $2, $3, $4, $5, 'email', $6, $7, $8, 'pending') RETURNING id`,
      [biz[0].tenant_id, d.businessId, d.runId ?? null, d.campaignId ?? null, d.customerId ?? null, language, d.to, d.isTest === true]);
    id = rows[0].id;
  }
  try {
    const out = await mailer.send({ to: d.to, subject: d.subject, html: doc.html, text: doc.text, headers, attachments: d.attachments });
    await adminPool.query(`UPDATE cmp_deliveries SET status = 'sent', sent_at = NOW(), provider_message_id = $2 WHERE id = $1`, [id, out.messageId || null]);
    await intoThread(d.businessId, d.customerId, d.isTest, 'email', d.subject, doc.text);
    return { id, status: 'sent', error: null };
  } catch (err) {
    // Plain SMTP: a refusal at sending is the only bounce known (owner, 7 Dec 2026).
    const error = (err as Error)?.message || String(err);
    const refused = /\b5\d\d\b/.test(error);
    await adminPool.query(`UPDATE cmp_deliveries SET status = $2, error = $3 WHERE id = $1`, [id, refused ? 'bounced' : 'failed', error.slice(0, 1000)]);
    // An address the server says does not exist is marked as not working: later campaigns leave it out (part 6).
    if (refused && d.customerId && !d.isTest && PERMANENT.test(error)) {
      await adminPool.query(`UPDATE cus_customers SET email_deliverability = 'invalid', updated_at = NOW() WHERE id = $1 AND business_id = $2 AND email = $3`, [d.customerId, d.businessId, d.to]);
    }
    return { id, status: 'failed', error };
  }
}
