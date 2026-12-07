import { languageLocale } from '@daystream/shared';
import { adminPool } from '../db/pool';
import { logger } from '../middleware/logger';
import { msg, msgIn } from '../i18n';
import { CustomerEventError } from './customer-events.service';
import type { EventPaymentRule } from './customer-events.service';
import { admissionEnrollment, chargedPeople, registerForEvent } from './event-registration.service';

/**
 * The waiting list's emails and accepting an offer from a personal link (spec 51, gap 6, part 5b-2;
 * criteria 18 and 18a; design 6.10).
 *
 * - Joining the waiting list tells the person they are waiting and not registered. It never charges
 *   them or takes a card (owner): the event's Reservation Payment Rule applies when they accept an offer.
 * - An offer on a paid event comes with a personal link (long, random, valid while the offer is held).
 *   Its public page shows the event, the people, the fee and until when the place is held, and takes the
 *   step the rule asks for: accept (pay at reception), accept with a card (taken, not charged), pay and
 *   accept, or accept with nothing to pay. "No thanks" gives the place to the next person.
 * - When an event starts its waiting list is closed and those still on it are told, once.
 */

export type WaitlistEmailKind = 'joined' | 'offer' | 'closed';

const TYPE_OF: Record<WaitlistEmailKind, string> = {
  joined: 'event.waitlist_joined', offer: 'event.waitlist_offer', closed: 'event.waitlist_closed',
};

interface EntryRow {
  id: string; event_id: string; customer_id: string; group_size: number; position: number; status: string;
  expires_at: string | null; payment_method_id: string | null; tenant_id: string; business_id: string; title: string; start_time: string; end_time: string;
  location_name: string | null; is_free: boolean; fee_cents: number | null; payment_rule: EventPaymentRule;
  created_by: string; timezone: string | null; currency: string | null; business_name: string;
  email: string | null; first_name: string | null; last_name: string | null;
}

async function entryRow(where: string, params: unknown[]): Promise<EntryRow | null> {
  const { rows } = await adminPool.query(
    `SELECT w.id, w.event_id, w.customer_id, w.group_size, w.position, w.status, w.expires_at, w.payment_method_id,
            e.tenant_id, e.business_id, e.title, e.start_time, e.end_time, e.is_free, e.fee_cents, e.payment_rule, e.created_by,
            COALESCE((SELECT name FROM sys_locations WHERE id = e.location_id), e.place_name) AS location_name,
            b.timezone, b.currency, b.name AS business_name, c.email, c.first_name, c.last_name
       FROM evt_waitlist w
       JOIN evt_events e ON e.id = w.event_id
       JOIN sys_businesses b ON b.id = e.business_id
       JOIN cus_customers c ON c.id = w.customer_id
      WHERE ${where}`,
    params,
  );
  return (rows[0] as EntryRow | undefined) ?? null;
}

/** The registration fee and the people it is paid for, written out ("€20.00 × 2"); null when there is nothing to pay. */
async function feeFor(e: EntryRow, locale: string): Promise<{ text: string | null; people: number; feeCents: number }> {
  const feeCents = !e.is_free && e.fee_cents ? Number(e.fee_cents) : 0;
  if (!feeCents) return { text: null, people: 0, feeCents: 0 };
  const admitted = await admissionEnrollment(adminPool, e.customer_id, e.business_id);
  const people = chargedPeople(e.group_size, admitted);
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: e.currency || 'EUR' }).format(feeCents / 100);
  return { text: people > 0 ? `${money}${people > 1 ? ` × ${people}` : ''}` : null, people, feeCents };
}

/**
 * Queue one of the waiting-list emails to the person. In their language, times in the business's time
 * zone; the business's template, else the platform's, else the plain email. Never fails its caller.
 */
export async function queueWaitlistEmail(entryId: string, kind: WaitlistEmailKind): Promise<void> {
  try {
    const e = await entryRow('w.id = $1', [entryId]);
    if (!e || !e.email) return;
    if (kind === 'offer' && (e.status !== 'notified' || !e.expires_at)) return;
    const tz = e.timezone || 'UTC';
    const { customerLanguage } = await import('./recipient-language.service');
    const language = await customerLanguage(e.customer_id);
    const locale = languageLocale(language);
    const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: tz, ...o }).format(d);
    const time = (d: Date) => fmt(d, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const start = new Date(e.start_time);
    const data: Record<string, unknown> = {
      language,
      customer_name: [e.first_name, e.last_name].filter(Boolean).join(' ').trim() || null,
      event_title: e.title,
      when_text: `${fmt(start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, ${time(start)}–${time(new Date(e.end_time))}`,
      location: e.location_name || null,
    };
    if (kind === 'joined') {
      data.waitlist_position = String(await placeInLine(e.event_id, e.position));
      data.message_text = msgIn(language, 'email:event.waitlistJoined', { position: data.waitlist_position as string });
    } else if (kind === 'offer') {
      const until = new Date(e.expires_at as string);
      const { getWaitlistOfferLinkCode, offerLinkUrl } = await import('./checkin-qr.service');
      const link = offerLinkUrl(await getWaitlistOfferLinkCode(e.tenant_id, e.id, until.toISOString()));
      data.until_text = `${fmt(until, { weekday: 'long', day: 'numeric', month: 'long' })}, ${time(until)}`;
      data.fee_text = (await feeFor(e, locale)).text;
      data.offer_link = link;
      data.offer_text = msgIn(language, 'email:event.offerHeld', { count: e.group_size, until: data.until_text as string });
    } else {
      data.message_text = msgIn(language, 'email:event.waitlistClosed');
    }
    const { queueNotification } = await import('./booking-notifications.service');
    await queueNotification({
      businessId: e.business_id, type: TYPE_OF[kind], recipientId: e.customer_id, recipientEmail: e.email, data,
    });
  } catch (err: unknown) {
    logger.warn(`Waiting-list email ${kind} for entry ${entryId} not queued: ${(err as Error)?.message || err}`);
  }
}

/** Their place in line now: 1 + the people still waiting ahead of them. */
async function placeInLine(eventId: string, position: number): Promise<number> {
  const { rows } = await adminPool.query(
    `SELECT COUNT(*)::int AS n FROM evt_waitlist WHERE event_id = $1 AND status = 'waiting' AND position < $2`, [eventId, position]);
  return (rows[0]?.n ?? 0) + 1;
}

// ─── The offer's personal link ─────────────────────────────────────────────────────────────

/** The offer a link code is for (also after it ended, so the page can say so); null for an unknown code. */
async function offerOfCode(code: string): Promise<EntryRow | null> {
  const { isLinkCode } = await import('./checkin-qr.service');
  if (!isLinkCode(code)) return null;
  const { rows } = await adminPool.query(
    `SELECT waitlist_id, expires_at FROM apt_check_in_qr_codes WHERE code = $1 AND code_type = 'waitlist_offer' AND is_active = true`, [code]);
  if (!rows[0]?.waitlist_id) return null;
  const e = await entryRow('w.id = $1', [rows[0].waitlist_id]);
  // The link is for one offer: a later offer to the same person has its own link.
  if (e && e.expires_at && new Date(e.expires_at).getTime() !== new Date(rows[0].expires_at).getTime()) return { ...e, status: 'expired' };
  return e;
}

const isLive = (e: EntryRow) => e.status === 'notified' && !!e.expires_at && new Date(e.expires_at) > new Date();

export interface OfferView {
  status: 'offered' | 'taken' | 'ended';
  first_name: string | null;
  event: { title: string; start_time: string; end_time: string; location_name: string | null; business_name: string; timezone: string; currency: string };
  group_size: number;
  held_until: string | null;
  payment_rule: EventPaymentRule;
  /** The fee per person, the people paid for, and the total with tax; 0 when there is nothing to pay. */
  fee_cents: number; charged_people: number; subtotal: number; tax: number; total: number;
  member_admitted: boolean;
  can_pay_online: boolean;
  /** The rule takes a card: their saved cards (brand and last four only), the one chosen for them first. */
  saved_cards: SavedCard[];
}

export interface SavedCard { id: string; brand: string | null; last4: string | null; preferred: boolean }

/** The person's active saved cards at the business; the card kept with their entry (or their default) is preferred. */
async function savedCards(e: EntryRow): Promise<SavedCard[]> {
  const { rows } = await adminPool.query(
    `SELECT id, display_brand, display_last4, is_default FROM pay_payment_methods
      WHERE owner_level = 'customer' AND business_id = $1 AND customer_id = $2 AND status = 'active' AND method_type = 'card'
      ORDER BY (id = $3) DESC NULLS LAST, is_default DESC, created_at DESC`,
    [e.business_id, e.customer_id, e.payment_method_id],
  );
  return rows.map((r: { id: string; display_brand: string | null; display_last4: string | null }, i: number) => ({ id: r.id, brand: r.display_brand, last4: r.display_last4, preferred: i === 0 }));
}

/** What the public page of an offer shows. Null for a link that does not exist. */
export async function offerView(code: string): Promise<OfferView | null> {
  const e = await offerOfCode(code);
  if (!e) return null;
  const { hostTaxRate, canPayOnline } = await import('./customer-events.service');
  const fee = await feeFor(e, 'en');
  const admitted = !!fee.feeCents && !!(await admissionEnrollment(adminPool, e.customer_id, e.business_id));
  const subtotal = fee.feeCents * fee.people;
  const tax = subtotal ? Math.round(subtotal * (await hostTaxRate(e.event_id, e.business_id)) / 10000) : 0;
  return {
    status: isLive(e) ? 'offered' : e.status === 'confirmed' ? 'taken' : 'ended',
    first_name: e.first_name,
    event: {
      title: e.title, start_time: e.start_time, end_time: e.end_time, location_name: e.location_name,
      business_name: e.business_name, timezone: e.timezone || 'UTC', currency: e.currency || 'EUR',
    },
    group_size: e.group_size,
    held_until: isLive(e) ? e.expires_at : null,
    payment_rule: e.payment_rule,
    fee_cents: fee.feeCents, charged_people: fee.people, subtotal, tax, total: subtotal + tax,
    member_admitted: admitted,
    can_pay_online: await canPayOnline(e.business_id),
    saved_cards: e.payment_rule === 'card_required' && subtotal > 0 && isLive(e) ? await savedCards(e) : [],
  };
}

async function liveOffer(code: string): Promise<EntryRow> {
  const e = await offerOfCode(code);
  if (!e) throw new CustomerEventError(msg('errors:eventOffers.linkNotValid'), 404, 'NOT_FOUND');
  if (!isLive(e)) throw new CustomerEventError(msg('errors:eventOffers.offerEnded'), 410, 'OFFER_ENDED');
  return e;
}

const ownerOf = (e: EntryRow) => ({ ownerLevel: 'customer' as const, tenantId: e.tenant_id, businessId: e.business_id, customerId: e.customer_id });

/** A card capture for the person at the event's business (card_required), from the offer's link. */
export async function offerCardSession(code: string) {
  const e = await liveOffer(code);
  const { beginCaptureSession } = await import('./payment-methods.service');
  return beginCaptureSession(ownerOf(e), 'card');
}

export interface AcceptResult {
  registration: { id: string; status: string; reference_number: string };
  /** charge_at_booking: the card payment to confirm in the browser, then finish with payOffer. */
  payment: { provider_reference: string; client_secret: string | null; publishable_key?: string; amount: number; currency: string } | null;
}

/**
 * Accept the offer, taking the step the event's Reservation Payment Rule asks for:
 *   nothing to pay (a free place, or a member admitted alone)  confirmed
 *   no_card            registered, the fee to pay at reception
 *   card_required      a card is saved (not charged), the fee to pay at reception
 *   charge_at_booking  the card payment starts; the place is held while it is confirmed
 */
export async function acceptOffer(code: string, input: { capturePayload?: Record<string, unknown> | null; paymentMethodId?: string | null }): Promise<AcceptResult> {
  const e = await liveOffer(code);
  const { registrationTerms, canPayOnline, createRegistrationOrder, queueEventEmail } = await import('./customer-events.service');
  const terms = await registrationTerms(e.event_id);
  const admitted = terms.paid ? await admissionEnrollment(adminPool, e.customer_id, e.business_id) : null;
  const toPay = terms.paid && chargedPeople(e.group_size, admitted) > 0;
  const rule: EventPaymentRule = toPay ? terms.paymentRule : 'no_card';
  if (rule === 'charge_at_booking' && !(await canPayOnline(e.business_id))) {
    throw new CustomerEventError(msg('errors:events.payingOnlineIsNotAvailableFor'), 409, 'PAYMENT_UNAVAILABLE');
  }
  let paymentMethodId: string | null = null;
  if (rule === 'card_required') {
    // One of their saved cards (the one chosen when they joined is offered first), or a card just added.
    if (input.paymentMethodId) {
      const { assertCustomerCard } = await import('./reservation-card.service');
      await assertCustomerCard(input.paymentMethodId, e.business_id, e.customer_id);
      paymentMethodId = input.paymentMethodId;
    } else if (input.capturePayload) {
      const { storePaymentMethod } = await import('./payment-methods.service');
      paymentMethodId = (await storePaymentMethod(ownerOf(e), 'card', input.capturePayload)).id;
    } else {
      throw new CustomerEventError(msg('errors:eventOffers.addACard'), 400, 'CARD_REQUIRED');
    }
  }
  const reg = await registerForEvent(e.event_id, {
    customerId: e.customer_id, groupSize: e.group_size, waitlistEntryId: e.id,
    payAt: rule === 'charge_at_booking' ? 'online' : 'reception', paymentMethodId,
  });
  let payment: AcceptResult['payment'] = null;
  if (rule === 'charge_at_booking' && reg.status === 'pending') {
    const { orderId } = await createRegistrationOrder(reg.id, e.created_by);
    const { beginOneTimeOrderCharge } = await import('./walkin-payment.service');
    const s = await beginOneTimeOrderCharge(e.business_id, orderId);
    payment = { provider_reference: s.providerReference, client_secret: s.clientSecret ?? null, publishable_key: s.publishableKey, amount: s.amountCents, currency: s.currency };
  } else {
    await queueEventEmail(reg.id, reg.status === 'confirmed' ? 'confirmed' : 'reserved');
  }
  return { registration: { id: reg.id, status: reg.status, reference_number: reg.reference_number }, payment };
}

/** Finish the card payment of an accepted offer (charge_at_booking). */
export async function payOffer(code: string, providerReference: string) {
  const e = await offerOfCode(code);
  if (!e) throw new CustomerEventError(msg('errors:eventOffers.linkNotValid'), 404, 'NOT_FOUND');
  const { rows } = await adminPool.query(
    `SELECT id FROM evt_registrations WHERE event_id = $1 AND customer_id = $2 AND order_id IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`,
    [e.event_id, e.customer_id],
  );
  if (!rows[0]) throw new CustomerEventError(msg('errors:events.registrationNotFound'), 404, 'NOT_FOUND');
  const { finishRegistrationPayment } = await import('./customer-events.service');
  return finishRegistrationPayment(rows[0].id, providerReference, e.created_by, e.tenant_id);
}

/** "No thanks": the offer is given back and the place goes to the next person. */
export async function declineOffer(code: string): Promise<void> {
  const e = await liveOffer(code);
  await adminPool.query(`UPDATE evt_waitlist SET status = 'cancelled' WHERE id = $1 AND status = 'notified'`, [e.id]);
  const { promoteFromWaitlist } = await import('./event-waitlist.service');
  await promoteFromWaitlist(e.event_id).catch(() => undefined);
}

/**
 * When an event starts, its waiting list is closed: those still waiting or offered a place are told no
 * place came free, once. Run by the waiting-list job.
 */
export async function closeStartedWaitlists(): Promise<number> {
  const { rows } = await adminPool.query(
    `UPDATE evt_waitlist w SET status = 'expired', closed_at = NOW()
       FROM evt_events e
      WHERE e.id = w.event_id AND w.status IN ('waiting', 'notified') AND w.closed_at IS NULL AND e.start_time <= NOW()
      RETURNING w.id`,
  );
  for (const r of rows) await queueWaitlistEmail(r.id as string, 'closed');
  return rows.length;
}
