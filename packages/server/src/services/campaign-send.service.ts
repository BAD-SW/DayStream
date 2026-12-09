import { adminPool } from '../db/pool';
import { campaignMailer } from './messaging-connections.service';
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
    headers['List-Unsubscribe'] = `<${oneClickUrl(d.customerId, 'email')}>`;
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
