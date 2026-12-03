import { adminPool } from '../db/pool';
import { msg } from '../i18n';
import * as reservationCard from './reservation-card.service';
import type { PaymentRule } from './reservation-card.service';
import * as benefits from './benefits.service';
import type { BenefitRef } from './benefits.service';
import { snapshotBooking, recordChanges } from './booking-history.service';

/**
 * Update payment on a saved appointment (spec 51, gap 22; owner, 26 Nov 2026): how it will be paid
 * changes between a card on file, a bank account (SEPA / ACH) and a membership or package, in any
 * direction. Not once it is paid (Charged at reservation: cancel, refund and book again), while its
 * Checkout is open (changed there, on the line), after it ends, or for a walk-in.
 */

const FINISHED = ['completed', 'cancelled', 'no_show'];

export class AppointmentPaymentError extends Error {
  constructor(message: string, public code: 'NOT_FOUND' | 'NOT_CHANGEABLE' | 'INVALID' | 'NOT_COVERED') { super(message); }
}

export interface AppointmentPaymentView {
  /** What pays now: a card or bank account held, a membership or package held, or nothing. */
  kind: 'card' | 'bank' | 'membership' | 'package' | 'none';
  payment_method_id: string | null;
  brand: string | null;
  last4: string | null;
  benefit: BenefitRef | null;
  /** The membership plan's or package's name. */
  benefit_name: string | null;
  rule: PaymentRule;
  can_change: boolean;
  /** Why it cannot be changed. */
  reason: string | null;
}

interface BookingRow {
  id: string; status: string; customer_id: string | null; service_id: string; payment_method_id: string | null;
  method_type: string | null; display_brand: string | null; display_last4: string | null; pm_status: string | null;
}

async function loadBooking(bookingId: string, businessId: string): Promise<BookingRow | null> {
  const { rows } = await adminPool.query<BookingRow>(
    `SELECT b.id, b.status, b.customer_id, b.service_id, b.payment_method_id,
            pm.method_type, pm.display_brand, pm.display_last4, pm.status AS pm_status
       FROM apt_bookings b LEFT JOIN pay_payment_methods pm ON pm.id = b.payment_method_id
      WHERE b.id = $1 AND b.business_id = $2`,
    [bookingId, businessId],
  );
  return rows[0] ?? null;
}

/** Why the payment of this appointment cannot be changed now, or null when it can. */
async function refusal(b: BookingRow, businessId: string): Promise<string | null> {
  if (!b.customer_id) return msg('errors:appointmentPayment.walkIn');
  if (FINISHED.includes(b.status)) return msg('errors:appointmentPayment.finished');
  const { rows } = await adminPool.query<{ status: string }>(
    `SELECT status FROM fin_orders
      WHERE booking_id = $1 AND business_id = $2 AND status IN ('open', 'completed', 'partially_refunded')`,
    [b.id, businessId],
  );
  const used = (await benefits.usesFor({ bookingId: b.id })).some((u) => u.status === 'used');
  if (used || rows.some((r) => r.status !== 'open')) return msg('errors:appointmentPayment.alreadyPaid');
  if (rows.length > 0) return msg('errors:appointmentPayment.checkoutOpen');
  return null;
}

const refOf = (u: benefits.BenefitUse): BenefitRef => (u.kind === 'membership'
  ? { kind: 'membership', source_id: u.enrollment_id as string, item_id: u.plan_item_id as string }
  : { kind: 'package', source_id: u.purchase_id as string, item_id: u.package_item_id as string });

export async function getAppointmentPayment(bookingId: string, businessId: string): Promise<AppointmentPaymentView> {
  const b = await loadBooking(bookingId, businessId);
  if (!b) throw new AppointmentPaymentError(msg('errors:bookings.bookingNotFound'), 'NOT_FOUND');
  const use = await benefits.bookingBenefit(bookingId);
  const reason = await refusal(b, businessId);
  const rule = await reservationCard.paymentRuleOf(b.service_id, businessId);
  const base = { rule, can_change: reason === null, reason };
  if (use) {
    return { ...base, kind: use.kind, payment_method_id: null, brand: null, last4: null, benefit: refOf(use), benefit_name: use.name };
  }
  if (b.payment_method_id && b.pm_status === 'active') {
    return {
      ...base, kind: b.method_type === 'bank_draw' ? 'bank' : 'card', payment_method_id: b.payment_method_id,
      brand: b.display_brand, last4: b.display_last4, benefit: null, benefit_name: null,
    };
  }
  return { ...base, kind: 'none', payment_method_id: null, brand: null, last4: null, benefit: null, benefit_name: null };
}

/** Pay with this card or bank account, or with this membership or package, from now on. */
export async function changeAppointmentPayment(
  bookingId: string, businessId: string,
  choice: { payment_method_id: string } | { benefit: BenefitRef },
  userId: string,
): Promise<AppointmentPaymentView> {
  const b = await loadBooking(bookingId, businessId);
  if (!b) throw new AppointmentPaymentError(msg('errors:bookings.bookingNotFound'), 'NOT_FOUND');
  const refused = await refusal(b, businessId);
  if (refused) throw new AppointmentPaymentError(refused, 'NOT_CHANGEABLE');
  const customerId = b.customer_id as string;
  const before = await snapshotBooking(bookingId);

  if ('benefit' in choice) {
    // Held first: if it does not cover the appointment, nothing changes.
    try { await benefits.setBookingBenefit(bookingId, choice.benefit, userId); }
    catch (e) { if (e instanceof benefits.BenefitError) throw new AppointmentPaymentError(e.message, 'NOT_COVERED'); throw e; }
    await adminPool.query(
      `UPDATE apt_bookings SET payment_method_id = NULL, card_saved_at = NULL, card_saved_by = NULL, updated_at = NOW()
        WHERE id = $1 AND business_id = $2`,
      [bookingId, businessId],
    );
  } else {
    try { await reservationCard.assertCustomerCard(choice.payment_method_id, businessId, customerId); }
    catch (e) { if (e instanceof reservationCard.ReservationCardError) throw new AppointmentPaymentError(e.message, 'INVALID'); throw e; }
    await adminPool.query(
      `UPDATE apt_bookings SET payment_method_id = $1, card_saved_at = NOW(), card_saved_by = $2, updated_at = NOW()
        WHERE id = $3 AND business_id = $4`,
      [choice.payment_method_id, userId, bookingId, businessId],
    );
    // The membership or package it was held against is given back.
    await benefits.setBookingBenefit(bookingId, null, userId);
  }

  await recordChanges(bookingId, before, { userId });
  return getAppointmentPayment(bookingId, businessId);
}
