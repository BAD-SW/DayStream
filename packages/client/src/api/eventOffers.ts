import axios from 'axios';
import type { PaymentRule } from './services';

/**
 * Accepting a waiting-list offer from its personal link (spec 51, gap 6, part 5b-2). The page has no
 * login, so it uses a plain request (no staff token); the long code in the link is the key.
 */
const API = `${import.meta.env.VITE_API_URL || ''}/api/v1`;

export interface EventOffer {
  /** offered: held for them now; taken: they have the place; ended: ran out, given back or closed. */
  status: 'offered' | 'taken' | 'ended';
  first_name: string | null;
  event: { title: string; start_time: string; end_time: string; location_name: string | null; business_name: string; timezone: string; currency: string };
  group_size: number;
  held_until: string | null;
  payment_rule: PaymentRule;
  /** The fee per person (cents), the people paid for, and the total with tax; 0 when there is nothing to pay. */
  fee_cents: number; charged_people: number; subtotal: number; tax: number; total: number;
  member_admitted: boolean;
  can_pay_online: boolean;
  /** The rule takes a card: their saved cards (brand and last four only), the one chosen for them first. */
  saved_cards: { id: string; brand: string | null; last4: string | null; preferred: boolean }[];
}

export interface OfferPayment { provider_reference: string; client_secret: string | null; publishable_key?: string; amount: number; currency: string }

const url = (code: string, path = '') => `${API}/public/event-offers/${encodeURIComponent(code)}${path}`;

export async function getOffer(code: string): Promise<EventOffer> {
  return (await axios.get(url(code))).data.data;
}
/** A card capture for the place (the rule takes a card, not charged now). */
export async function offerCardSession(code: string): Promise<{ provider: string; clientSecret?: string; publishableKey?: string }> {
  return (await axios.post(url(code, '/card-session'))).data.data;
}
/** Accept with one of their saved cards (`paymentMethodId`) or a card just captured, when the rule takes a card. */
export async function acceptOffer(code: string, card?: { paymentMethodId?: string; capture?: Record<string, unknown> }): Promise<{ registration: { id: string; status: string; reference_number: string }; payment: OfferPayment | null }> {
  const body = card?.paymentMethodId ? { payment_method_id: card.paymentMethodId } : card?.capture ? { card_capture: card.capture } : {};
  return (await axios.post(url(code, '/accept'), body)).data.data;
}
export async function payOffer(code: string, providerReference: string): Promise<{ status: string; reference_number: string }> {
  return (await axios.post(url(code, '/pay'), { provider_reference: providerReference })).data.data;
}
export async function declineOffer(code: string): Promise<void> {
  await axios.post(url(code, '/decline'));
}
