import { adminPool } from '../db/pool';
import { logAudit } from './audit.service';
import { msg } from '../i18n';

/**
 * Late-cancel and no-show fees of an event (spec 51, gap 6, part 5c; criterion 19; design 6.10). Fixed
 * amounts set on each event, both optional, like a service variant's no-show fee.
 *
 * - **Late cancellation** (from the event's late_cancel_hours before the start): a paid registration is
 *   refunded less the late-cancel fee (never more than was paid); one with nothing paid is charged the fee
 *   (to the card held for the place or the customer's default card, else an open order to collect). A
 *   customer cancelling late has it applied; staff decide (apply it, or waive it for a full refund).
 * - **No-show** (owner: exactly as for an appointment): staff press No-show for a person who did not check in;
 *   the button turns red when they are late. Nobody is marked automatically. The no-show fee is offered only for a paid event
 *   whose rule holds a card without charging it, to someone who paid nothing up front; staff choose then to
 *   charge it or not. Someone who paid up front is only marked: not charged again, nothing refunded.
 * - A member admitted by their membership is never charged either fee (owner).
 */

export class EventFeeError extends Error {
  constructor(message: string, public status = 400, public code = 'VALIDATION_ERROR') { super(message); }
}

export type FeeKind = 'late_cancel' | 'no_show';

/**
 * Charge a fee of a registration: an order with one fee line (no tax), paid with the card held for the
 * place or the customer's default card; without a card, or declined, the order stays open to collect.
 */
export async function chargeEventFee(registrationId: string, kind: FeeKind, amountCents: number, userId: string): Promise<{ status: 'charged' | 'unpaid'; order_id: string; order_number: string | null }> {
  const { rows } = await adminPool.query(
    `SELECT r.id, r.customer_id, r.payment_method_id, e.business_id, e.title
       FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id WHERE r.id = $1`,
    [registrationId],
  );
  const r = rows[0];
  if (!r) throw new EventFeeError(msg('errors:events.registrationNotFound'), 404, 'NOT_FOUND');
  const checkout = await import('./checkout.service');
  const label = kind === 'no_show' ? msg('email:event.noShowFee') : msg('email:event.lateCancelFee');
  const order = await checkout.createOrder({ businessId: r.business_id, customerId: r.customer_id, checkedOutBy: userId, notes: `${label}: ${r.title}` });
  await checkout.addItem(order.id, { itemType: 'no_show_fee', itemName: label, variantName: r.title, quantity: 1, unitPrice: amountCents, taxAmount: 0 });
  const { rows: cards } = await adminPool.query(
    `SELECT id, method_type FROM pay_payment_methods
      WHERE owner_level = 'customer' AND customer_id = $1 AND business_id = $2 AND status = 'active'
        AND (method_type = 'card' OR id = $3)
      ORDER BY (id = $3) DESC NULLS LAST, is_default DESC, created_at DESC LIMIT 1`,
    [r.customer_id, r.business_id, r.payment_method_id],
  );
  let status: 'charged' | 'unpaid' = 'unpaid';
  if (cards[0]) {
    try {
      await checkout.completeOrder(order.id, r.business_id, { paymentMethod: cards[0].method_type === 'bank_draw' ? 'bank_draw' : 'card', paymentMethodId: cards[0].id, checkedOutBy: userId });
      status = 'charged';
    } catch { status = 'unpaid'; }
  }
  await adminPool.query('UPDATE evt_registrations SET fee_order_id = $2 WHERE id = $1', [registrationId, order.id]);
  const done = await checkout.getOrder(order.id);
  return { status, order_id: order.id, order_number: (done?.order_number as string | undefined) ?? null };
}

export interface LateCancelTerms {
  /** Within the event's late-cancel window (or the event has started). */
  late: boolean;
  /** The late-cancel fee that applies (0: none, or a member admitted by their membership). */
  feeCents: number;
  /** What was paid and can be refunded; what is kept; what would be refunded; what would be charged. */
  paidCents: number; keepCents: number; refundCents: number; chargeCents: number;
}

/** What cancelling the registration now would keep, refund or charge under the event's late-cancel fee. */
export async function lateCancelTerms(registrationId: string, now = new Date()): Promise<LateCancelTerms> {
  const { rows } = await adminPool.query(
    `SELECT r.member_enrollment_id, r.order_id, e.start_time, e.late_cancel_fee_cents, e.late_cancel_hours, o.status AS order_status,
            (SELECT COALESCE(SUM(oi.total_price - oi.refunded_amount_cents), 0)::int FROM fin_order_items oi
              WHERE oi.order_id = r.order_id AND oi.item_type = 'event' AND oi.quantity > oi.refunded_quantity) AS refundable
       FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id LEFT JOIN fin_orders o ON o.id = r.order_id
      WHERE r.id = $1`,
    [registrationId],
  );
  const r = rows[0];
  if (!r) throw new EventFeeError(msg('errors:events.registrationNotFound'), 404, 'NOT_FOUND');
  const fee = Number(r.late_cancel_fee_cents) || 0;
  const late = !!fee && !!r.late_cancel_hours && now.getTime() >= new Date(r.start_time).getTime() - Number(r.late_cancel_hours) * 3600000;
  const feeCents = late && !r.member_enrollment_id ? fee : 0;
  const paid = r.order_status === 'completed' || r.order_status === 'partially_refunded';
  const paidCents = paid ? Number(r.refundable) || 0 : 0;
  const keepCents = paid ? Math.min(feeCents, paidCents) : 0;
  return { late, feeCents, paidCents, keepCents, refundCents: paidCents - keepCents, chargeCents: paid ? 0 : feeCents };
}

/** What marking the person a no-show would charge, and to which card (the shape of an appointment's preview). */
export interface NoShowPreview { fee: number; has_customer: boolean; card: { id: string; label: string } | null; benefit: null; can_mark: boolean }

async function noShowRow(registrationId: string, tenantId: string) {
  const { rows } = await adminPool.query(
    `SELECT r.id, r.status, r.checked_in_at, r.member_enrollment_id, r.order_id, r.payment_method_id, r.customer_id,
            e.end_time, e.is_free, e.payment_rule, e.no_show_fee_cents, e.business_id, e.tenant_id,
            EXISTS (SELECT 1 FROM fin_orders o WHERE o.id = r.order_id AND o.status IN ('completed', 'partially_refunded')) AS paid
       FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id WHERE r.id = $1 AND e.tenant_id = $2`,
    [registrationId, tenantId],
  );
  return rows[0] ?? null;
}

/** The no-show fee that applies: a paid event holding a card, nothing paid up front, not a member admitted. */
function feeOf(r: { is_free: boolean; payment_rule: string; no_show_fee_cents: number | null; paid: boolean; member_enrollment_id: string | null }): number {
  return !r.is_free && r.payment_rule === 'card_required' && r.no_show_fee_cents && !r.paid && !r.member_enrollment_id ? Number(r.no_show_fee_cents) : 0;
}

/** May be marked, as an appointment: the person holds a place they did not check in to (staff's call, any time). */
const markable = (r: { status: string; checked_in_at: string | null }) =>
  ['confirmed', 'pending'].includes(r.status) && !r.checked_in_at;

export async function noShowPreview(registrationId: string, tenantId: string): Promise<NoShowPreview> {
  const r = await noShowRow(registrationId, tenantId);
  if (!r) throw new EventFeeError(msg('errors:events.registrationNotFound'), 404, 'NOT_FOUND');
  const fee = feeOf(r);
  let card: NoShowPreview['card'] = null;
  if (fee) {
    const { rows } = await adminPool.query(
      `SELECT id, display_brand, display_last4, method_type FROM pay_payment_methods
        WHERE owner_level = 'customer' AND customer_id = $1 AND business_id = $2 AND status = 'active' AND (method_type = 'card' OR id = $3)
        ORDER BY (id = $3) DESC NULLS LAST, is_default DESC, created_at DESC LIMIT 1`,
      [r.customer_id, r.business_id, r.payment_method_id],
    );
    if (rows[0]) card = { id: rows[0].id, label: [rows[0].display_brand || 'Card', rows[0].display_last4 ? `ending ${rows[0].display_last4}` : ''].filter(Boolean).join(' ') };
  }
  return { fee, has_customer: true, card, benefit: null, can_mark: markable(r) };
}

export interface NoShowOutcome {
  status: 'none' | 'waived' | 'charged' | 'unpaid';
  amount: number;
  reason?: 'no_card' | 'declined';
  card_label?: string;
  order_id?: string;
  order_number?: string | null;
}

/**
 * Staff mark a person a no-show (once the event has ended, for a place not checked in), and choose whether to
 * charge the no-show fee when one applies. An unpaid order of the place is voided.
 */
export async function markNoShow(registrationId: string, charge: boolean, userId: string, tenantId: string): Promise<{ registration_id: string; fee: NoShowOutcome }> {
  const r = await noShowRow(registrationId, tenantId);
  if (!r) throw new EventFeeError(msg('errors:events.registrationNotFound'), 404, 'NOT_FOUND');
  if (!markable(r)) throw new EventFeeError(msg('errors:eventFees.cannotMarkNoShow'), 409, 'CONFLICT');
  const preview = await noShowPreview(registrationId, tenantId);
  const { rowCount } = await adminPool.query(
    `UPDATE evt_registrations SET status = 'no_show' WHERE id = $1 AND status IN ('confirmed', 'pending') AND checked_in_at IS NULL`, [registrationId]);
  if (!rowCount) throw new EventFeeError(msg('errors:eventFees.cannotMarkNoShow'), 409, 'CONFLICT');
  if (r.order_id) await adminPool.query(`UPDATE fin_orders SET status = 'voided', updated_at = NOW() WHERE id = $1 AND status = 'open'`, [r.order_id]);
  let fee: NoShowOutcome = { status: 'none', amount: 0 };
  if (preview.fee > 0 && !charge) fee = { status: 'waived', amount: preview.fee };
  if (preview.fee > 0 && charge) {
    const out = await chargeEventFee(registrationId, 'no_show', preview.fee, userId);
    fee = { status: out.status, amount: preview.fee, order_id: out.order_id, order_number: out.order_number, card_label: preview.card?.label,
      ...(out.status === 'unpaid' ? { reason: preview.card ? 'declined' as const : 'no_card' as const } : {}) };
  }
  await adminPool.query('UPDATE evt_registrations SET no_show_fee_status = $2 WHERE id = $1',
    [registrationId, fee.status === 'none' ? null : fee.status]);
  await logAudit({ tenantId, userId, action: 'event_registration.no_show', resourceType: 'event_registration', resourceId: registrationId, details: { fee: fee.status, amount: fee.amount } });
  return { registration_id: registrationId, fee };
}
