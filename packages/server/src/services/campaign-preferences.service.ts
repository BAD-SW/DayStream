import crypto from 'crypto';
import { adminPool } from '../db/pool';
import { setConsent } from './consent.service';
import type { ConsentChannel } from './consent.service';
import { msg } from '../i18n';

/**
 * The customer's own preference page, reached from the unsubscribe link of a campaign message (Phase 43,
 * requirement 6.1-6.2; design 6). The link carries a personal token that cannot be guessed: the customer and the
 * business it is for, signed with the server's key. No sign-in.
 */

/** Post (part 7c): letters can be switched off too. */
const CHANNELS: ConsentChannel[] = ['email', 'sms', 'whatsapp', 'post'];

function key(): Buffer {
  const k = process.env.ENCRYPTION_KEY;
  if (!k) throw new Error(msg('errors:messaging.keyMissing'));
  return crypto.createHash('sha256').update(`campaign-preferences:${k}`).digest();
}
const b64 = (b: Buffer) => b.toString('base64url');

/** A personal token for a customer's preference page. */
export function preferenceToken(customerId: string): string {
  const body = b64(Buffer.from(customerId.replace(/-/g, ''), 'hex'));
  const mac = b64(crypto.createHmac('sha256', key()).update(body).digest()).slice(0, 22);
  return `${body}.${mac}`;
}

/** The customer of a token, or null when it was not made here. */
export function customerOfToken(token: string): string | null {
  const [body, mac] = String(token || '').split('.');
  if (!body || !mac) return null;
  const expected = b64(crypto.createHmac('sha256', key()).update(body).digest()).slice(0, 22);
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  const hex = Buffer.from(body, 'base64url').toString('hex');
  if (hex.length !== 32) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The address of a customer's preference page. */
export function preferenceUrl(customerId: string): string {
  const base = (process.env.CLIENT_URL || 'http://localhost:4000').replace(/\/$/, '');
  return `${base}/preferences/${preferenceToken(customerId)}`;
}

/** Where the one-click unsubscribe of an email goes (RFC 8058, the List-Unsubscribe-Post header). */
export function oneClickUrl(customerId: string, channel: ConsentChannel = 'email', category: 'marketing' | 'service' = 'marketing'): string {
  // The API's public address; where the client serves /api too (as in development), the client's.
  const base = (process.env.API_PUBLIC_URL || process.env.CLIENT_URL || 'http://localhost:4000').replace(/\/$/, '');
  return `${base}/api/v1/public/campaign-preferences/${preferenceToken(customerId)}/unsubscribe?channel=${channel}${category === 'service' ? '&category=service' : ''}`;
}

export interface PreferencePage {
  business_name: string;
  first_name: string | null;
  language: string | null;
  /** subscribed: offers and news (marketing); service: service messages (Non-marketing campaigns; design 5.1a), on unless stopped. */
  channels: Array<{ channel: ConsentChannel; subscribed: boolean; service: boolean }>;
}

async function customerOf(token: string) {
  const id = customerOfToken(token);
  if (!id) return null;
  const { rows } = await adminPool.query(
    `SELECT c.id, c.first_name, c.preferred_language, c.status, b.name AS business_name, b.default_language
       FROM cus_customers c JOIN sys_businesses b ON b.id = c.business_id WHERE c.id = $1`, [id]);
  const c = rows[0];
  if (!c || c.status === 'anonymized' || c.status === 'merged') return null;
  return c;
}

/** What the page shows: the business, the customer's first name, and marketing on each channel. */
export async function getPreferencePage(token: string): Promise<PreferencePage | null> {
  const c = await customerOf(token);
  if (!c) return null;
  const { rows } = await adminPool.query(
    `SELECT channel, category, opted_in FROM mkt_communication_preferences WHERE customer_id = $1 AND category IN ('marketing', 'service')`, [c.id]);
  return {
    business_name: c.business_name,
    first_name: c.first_name || null,
    language: c.preferred_language || c.default_language || null,
    channels: CHANNELS.map((channel) => ({
      channel,
      // Letters need no prior agreement (part 7c): on until switched off, as service messages are.
      subscribed: channel === 'post'
        ? rows.find((r) => r.channel === channel && r.category === 'marketing')?.opted_in !== false
        : rows.find((r) => r.channel === channel && r.category === 'marketing')?.opted_in === true,
      service: rows.find((r) => r.channel === channel && r.category === 'service')?.opted_in !== false,
    })),
  };
}

/** Change marketing on the channels given (a channel left out is unchanged). Returns the page as it now is. */
export async function setPreferences(token: string, changes: Partial<Record<ConsentChannel, boolean>>, ip: string | null,
  serviceChanges: Partial<Record<ConsentChannel, boolean>> = {}): Promise<PreferencePage | null> {
  const c = await customerOf(token);
  if (!c) return null;
  for (const channel of CHANNELS) {
    const given = changes[channel];
    if (typeof given !== 'boolean') continue;
    // Stopping from the link is an unsubscribe; agreeing again is the customer's own choice on their page.
    await setConsent({ customerId: c.id, channel, category: 'marketing', given, method: given ? 'portal' : 'unsubscribe_link', ipAddress: ip });
    // An unsubscribe counts for the campaign it came from: the latest one sent on that channel (part 6).
    if (!given) {
      await adminPool.query(
        `UPDATE cmp_deliveries SET unsubscribed_at = NOW() WHERE id = (
           SELECT id FROM cmp_deliveries WHERE customer_id = $1 AND channel = $2 AND is_test = false AND status IN ('sent', 'delivered')
              AND unsubscribed_at IS NULL AND sent_at > NOW() - INTERVAL '60 days' ORDER BY sent_at DESC LIMIT 1)`, [c.id, channel]);
    }
  }
  // Service messages (design 5.1a): stopping counts for the latest message sent on that channel, as above.
  for (const channel of CHANNELS) {
    const given = serviceChanges[channel];
    if (typeof given !== 'boolean') continue;
    await setConsent({ customerId: c.id, channel, category: 'service', given, method: given ? 'portal' : 'unsubscribe_link', ipAddress: ip });
    if (!given) {
      await adminPool.query(
        `UPDATE cmp_deliveries SET unsubscribed_at = NOW() WHERE id = (
           SELECT id FROM cmp_deliveries WHERE customer_id = $1 AND channel = $2 AND is_test = false AND status IN ('sent', 'delivered')
              AND unsubscribed_at IS NULL AND sent_at > NOW() - INTERVAL '60 days' ORDER BY sent_at DESC LIMIT 1)`, [c.id, channel]);
    }
  }
  return getPreferencePage(token);
}
