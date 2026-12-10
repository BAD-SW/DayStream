import { adminPool } from '../db/pool';
import { logger } from '../middleware/logger';
import { setConsent } from './consent.service';

/**
 * What Twilio tells DayStream about a business's texts (Phase 43 part 7a; design 5.2a): the status of each campaign
 * SMS, and the messages customers send back. The route checks Twilio's signature first; these only act.
 */

/** The connection Twilio called: SMS, or WhatsApp (part 7b; the same account). */
export interface WebhookConnection { id: string; tenant_id: string; business_id: string; channel: 'sms' | 'whatsapp' }

/** WhatsApp addresses come as whatsapp:+…; DayStream keeps the number. */
const numberOf = (v: string | undefined) => (v || '').trim().replace(/^whatsapp:/i, '');

/** Twilio's standard opt-out and opt-in keywords (Advanced Opt-Out); the whole message, any case. */
const STOP_WORDS = new Set(['STOP', 'STOPALL', 'STOP ALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT', 'OPT OUT']);
// YES is not taken as agreement: it is a common answer to a campaign's question (owner, 9 Dec 2026: START and UNSTOP).
const START_WORDS = new Set(['START', 'UNSTOP']);
const HELP_WORDS = new Set(['HELP', 'INFO']);

/** Twilio: unknown destination, or a landline (cannot take texts). */
const BAD_NUMBER_CODES = new Set(['30005', '30006']);

export function keywordOf(body: string): 'stop' | 'start' | 'help' | null {
  const word = body.trim().replace(/[.!?\s]+$/g, '').replace(/\s+/g, ' ').toUpperCase();
  if (STOP_WORDS.has(word)) return 'stop';
  if (START_WORDS.has(word)) return 'start';
  if (HELP_WORDS.has(word)) return 'help';
  return null;
}

/** A message's status from Twilio: delivered, or failed with Twilio's error code. Earlier steps are ignored. */
export async function handleStatus(conn: WebhookConnection, p: Record<string, string>): Promise<void> {
  const sid = p.MessageSid || p.SmsSid;
  const status = (p.MessageStatus || p.SmsStatus || '').toLowerCase();
  if (!sid) return;
  // A message sent from the Inbox (part 7d) shows its status too.
  const { updateProviderStatus } = await import('./inbox.service');
  if (status === 'delivered' || status === 'read') await updateProviderStatus(sid, 'delivered', null);
  if (status === 'undelivered' || status === 'failed') await updateProviderStatus(sid, 'failed', p.ErrorCode ? `Twilio ${p.ErrorCode}: ${status}` : `Twilio: ${status}`);
  // WhatsApp's read receipt counts as delivered (owner, 10 Dec 2026).
  if (status === 'delivered' || status === 'read') {
    await adminPool.query(
      `UPDATE cmp_deliveries SET status = 'delivered', delivered_at = NOW()
        WHERE business_id = $1 AND provider_message_id = $2 AND status IN ('sent', 'pending')`, [conn.business_id, sid]);
    return;
  }
  if (status !== 'undelivered' && status !== 'failed') return;
  const code = p.ErrorCode || '';
  const { rows } = await adminPool.query<{ customer_id: string | null; is_test: boolean }>(
    `UPDATE cmp_deliveries SET status = 'failed', error = $3
      WHERE business_id = $1 AND provider_message_id = $2 AND status IN ('sent', 'pending', 'delivered')
      RETURNING customer_id, is_test`, [conn.business_id, sid, code ? `Twilio ${code}: ${status}` : `Twilio: ${status}`]);
  const d = rows[0];
  if (conn.channel === 'sms' && d?.customer_id && !d.is_test && BAD_NUMBER_CODES.has(code)) {
    await adminPool.query(`UPDATE cus_customers SET phone_deliverability = 'invalid', updated_at = NOW() WHERE id = $1 AND business_id = $2`, [d.customer_id, conn.business_id]);
  }
}

export type InboundOutcome = 'stopped' | 'started' | 'help' | 'reply';

/**
 * A text or WhatsApp message from a customer: STOP and the like withdraw marketing on that channel, START and UNSTOP give it again (the customer
 * asked; owner, 9 Dec 2026), HELP is answered by Twilio, and anything else is kept as a reply to the latest SMS sent
 * to them. Everyone at the business with that number is treated alike (Twilio blocks or unblocks the number).
 */
export async function handleInbound(conn: WebhookConnection, p: Record<string, string>): Promise<InboundOutcome> {
  const from = numberOf(p.From);
  const channel = conn.channel;
  const body = p.Body ?? '';
  const { rows: people } = await adminPool.query<{ id: string }>(
    `SELECT id FROM cus_customers WHERE business_id = $1 AND phone_e164 = $2 AND status NOT IN ('anonymized', 'merged')`, [conn.business_id, from]);
  const ids = people.map((r) => r.id);
  const keyword = keywordOf(body);
  if (keyword === 'help') return 'help';
  if (keyword === 'stop' || keyword === 'start') {
    for (const id of ids) {
      // STOP stops everything on the channel, service messages included; START gives both back (design 5.1a).
      for (const category of ['marketing', 'service']) await setConsent({ customerId: id, channel, category, given: keyword === 'start', method: 'keyword_reply' });
    }
    if (keyword === 'stop' && ids.length) {
      // Counted for the campaign it came from: the latest SMS sent to them in the last 60 days (as for email, part 6).
      await adminPool.query(
        `UPDATE cmp_deliveries SET unsubscribed_at = NOW() WHERE id = (
           SELECT id FROM cmp_deliveries WHERE business_id = $1 AND customer_id = ANY($2::uuid[]) AND channel = $3 AND is_test = false
              AND status IN ('sent', 'delivered') AND unsubscribed_at IS NULL AND sent_at > NOW() - INTERVAL '60 days'
            ORDER BY sent_at DESC LIMIT 1)`, [conn.business_id, ids, channel]);
    }
    return keyword === 'stop' ? 'stopped' : 'started';
  }
  // Anything else goes into the Inbox (part 7d): the customer's conversation, or a new lead for a number nobody has.
  let customerId = ids[0] ?? null;
  let newLead = false;
  if (!customerId) {
    try {
      const { findOrCreatePerson } = await import('./person-identity.service');
      const made = await findOrCreatePerson({ businessId: conn.business_id, tenantId: conn.tenant_id, phone: from, source: 'inbound_message', sourceDetail: channel });
      customerId = made.person?.id ?? null;
      newLead = made.created;
      if (made.created && customerId) {
        await adminPool.query(`UPDATE cus_customers SET lead_source = $2, updated_at = NOW() WHERE id = $1`, [customerId, channel === 'sms' ? 'incoming_sms' : 'whatsapp']);
      }
    } catch (err) { logger.warn('Inbound message: no person made', { error: (err as Error)?.message }); } // i18n-ignore
  }
  if (customerId && body.trim()) {
    try {
      const { receiveMessage } = await import('./inbox.service');
      await receiveMessage({ businessId: conn.business_id, customerId, channel, body, newLead, providerMessageId: p.MessageSid || null });
    } catch (err) { logger.warn('Inbound message not added to the Inbox', { error: (err as Error)?.message }); } // i18n-ignore
  }
  if (!ids.length && customerId) ids.push(customerId);
  // A reply: against the latest campaign SMS to that number in the last 30 days, or kept on its own.
  const { rows: last } = await adminPool.query<{ id: string; campaign_id: string | null; customer_id: string | null }>(
    `SELECT id, campaign_id, customer_id FROM cmp_deliveries
      WHERE business_id = $1 AND channel = $4 AND is_test = false AND status IN ('sent', 'delivered')
        AND (address = $2 OR customer_id = ANY($3::uuid[])) AND sent_at > NOW() - INTERVAL '30 days'
      ORDER BY sent_at DESC LIMIT 1`, [conn.business_id, from, ids, channel]);
  const d = last[0];
  await adminPool.query(
    `INSERT INTO cmp_replies (tenant_id, business_id, delivery_id, campaign_id, customer_id, channel, from_address, body, provider_message_id)
     VALUES ($1, $2, $3, $4, $5, $9, $6, $7, $8)
     ON CONFLICT (business_id, provider_message_id) DO NOTHING`,
    [conn.tenant_id, conn.business_id, d?.id ?? null, d?.campaign_id ?? null, d?.customer_id ?? ids[0] ?? null, from.slice(0, 255), body.slice(0, 4000), p.MessageSid || null, channel]);
  return 'reply';
}
