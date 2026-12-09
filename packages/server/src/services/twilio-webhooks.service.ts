import { adminPool } from '../db/pool';
import { setConsent } from './consent.service';

/**
 * What Twilio tells DayStream about a business's texts (Phase 43 part 7a; design 5.2a): the status of each campaign
 * SMS, and the messages customers send back. The route checks Twilio's signature first; these only act.
 */

export interface WebhookConnection { id: string; tenant_id: string; business_id: string }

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
  if (status === 'delivered') {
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
  if (d?.customer_id && !d.is_test && BAD_NUMBER_CODES.has(code)) {
    await adminPool.query(`UPDATE cus_customers SET phone_deliverability = 'invalid', updated_at = NOW() WHERE id = $1 AND business_id = $2`, [d.customer_id, conn.business_id]);
  }
}

export type InboundOutcome = 'stopped' | 'started' | 'help' | 'reply';

/**
 * A text from a customer: STOP and the like withdraw SMS marketing, START and UNSTOP give it again (the customer
 * asked; owner, 9 Dec 2026), HELP is answered by Twilio, and anything else is kept as a reply to the latest SMS sent
 * to them. Everyone at the business with that number is treated alike (Twilio blocks or unblocks the number).
 */
export async function handleInbound(conn: WebhookConnection, p: Record<string, string>): Promise<InboundOutcome> {
  const from = (p.From || '').trim();
  const body = p.Body ?? '';
  const { rows: people } = await adminPool.query<{ id: string }>(
    `SELECT id FROM cus_customers WHERE business_id = $1 AND phone_e164 = $2 AND status NOT IN ('anonymized', 'merged')`, [conn.business_id, from]);
  const ids = people.map((r) => r.id);
  const keyword = keywordOf(body);
  if (keyword === 'help') return 'help';
  if (keyword === 'stop' || keyword === 'start') {
    for (const id of ids) {
      await setConsent({ customerId: id, channel: 'sms', category: 'marketing', given: keyword === 'start', method: 'keyword_reply' });
    }
    if (keyword === 'stop' && ids.length) {
      // Counted for the campaign it came from: the latest SMS sent to them in the last 60 days (as for email, part 6).
      await adminPool.query(
        `UPDATE cmp_deliveries SET unsubscribed_at = NOW() WHERE id = (
           SELECT id FROM cmp_deliveries WHERE business_id = $1 AND customer_id = ANY($2::uuid[]) AND channel = 'sms' AND is_test = false
              AND status IN ('sent', 'delivered') AND unsubscribed_at IS NULL AND sent_at > NOW() - INTERVAL '60 days'
            ORDER BY sent_at DESC LIMIT 1)`, [conn.business_id, ids]);
    }
    return keyword === 'stop' ? 'stopped' : 'started';
  }
  // A reply: against the latest campaign SMS to that number in the last 30 days, or kept on its own.
  const { rows: last } = await adminPool.query<{ id: string; campaign_id: string | null; customer_id: string | null }>(
    `SELECT id, campaign_id, customer_id FROM cmp_deliveries
      WHERE business_id = $1 AND channel = 'sms' AND is_test = false AND status IN ('sent', 'delivered')
        AND (address = $2 OR customer_id = ANY($3::uuid[])) AND sent_at > NOW() - INTERVAL '30 days'
      ORDER BY sent_at DESC LIMIT 1`, [conn.business_id, from, ids]);
  const d = last[0];
  await adminPool.query(
    `INSERT INTO cmp_replies (tenant_id, business_id, delivery_id, campaign_id, customer_id, channel, from_address, body, provider_message_id)
     VALUES ($1, $2, $3, $4, $5, 'sms', $6, $7, $8)
     ON CONFLICT (business_id, provider_message_id) DO NOTHING`,
    [conn.tenant_id, conn.business_id, d?.id ?? null, d?.campaign_id ?? null, d?.customer_id ?? ids[0] ?? null, from.slice(0, 255), body.slice(0, 4000), p.MessageSid || null]);
  return 'reply';
}
