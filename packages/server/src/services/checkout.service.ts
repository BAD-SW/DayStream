import { adminPool } from '../db/pool';
import { ColumnFilters, FilterableColumn, addColumnFilterConditions, columnValuesSql } from '../utils/column-filters';
import { generateJournalEntries } from './order-journal.service';
import { touchActivity } from './person-identity.service';
import { validateCode, redeemCode } from './discount-codes.service';
import { withBookingLock } from './booking.service';
import { msg } from '../i18n';

interface CreateOrderInput {
  businessId: string;
  customerId?: string;
  bookingId?: string;
  checkedOutBy: string;
  creditedTo?: string;
  notes?: string;
}

interface AddItemInput {
  itemType: 'service' | 'product' | 'membership' | 'package' | 'no_show_fee' | 'gift_card' | 'event' | 'add_on';
  /** An add-on's line (spec 51, gap 15): the appointment's add-on it charges. */
  bookingAddonId?: string;
  /** An ad hoc add-on: the service whose tax category it takes. */
  taxServiceId?: string;
  itemId?: string;
  itemName: string;
  variantId?: string;
  variantName?: string;
  quantity: number;
  unitPrice: number;
  discountAmount?: number;
  taxAmount?: number;
  creditedTo?: string;
  bookingId?: string;
  notes?: string;
  /** Gift-card line only: who the card is for (used to populate the card on completion). */
  giftRecipientName?: string | null;
  giftRecipientEmail?: string | null;
  /**
   * Gift-card line only: the expiry date (YYYY-MM-DD) to set on the created card.
   * Omitted → the business's default (sale date + gift_card.expiry_days) is applied
   * at add time; null → explicitly no expiry. Read at completion.
   */
  giftExpiry?: string | null;
}

type OrderPaymentMethod =
  | 'cash' | 'card' | 'bank_draw' | 'bank_transfer' | 'transfer' | 'check' | 'gift_card' | 'google_pay' | 'apple_pay' | 'other';

interface CompleteOrderInput {
  paymentMethod: OrderPaymentMethod;
  paymentReference?: string;
  paymentMethodId?: string | null;
  giftCardCode?: string | null;
  checkNumber?: string | null;
  checkedOutBy: string;
  /**
   * Walk-in (no customer) card payment: the client has already confirmed a
   * one-time PaymentIntent; this is its id. The server finalizes it (verifies at
   * the provider) and records a customerless charge against the order.
   */
  oneTimeChargeRef?: string | null;
  /** Optional free-text name a walk-in gave ("Jane"); stored on the order, not as a customer. */
  walkInName?: string | null;
}

/**
 * Run fn while holding a Postgres advisory lock named by key, so two requests for the same thing
 * (two orders numbered at once, two checkouts of one booking) run one after the other.
 */
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const client = await adminPool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [key]);
    return await fn();
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => undefined);
    client.release();
  }
}

/**
 * Create a new order (open cart).
 */
export async function createOrder(input: CreateOrderInput) {
  // The next number is MAX + 1, so numbering and inserting are done one order at a time per business;
  // otherwise two orders created at the same moment get the same number.
  return withLock(`fin_order_number:${input.businessId}`, () => insertOrder(input));
}

async function insertOrder(input: CreateOrderInput) {
  const { rows: numRows } = await adminPool.query(
    'SELECT generate_order_number($1) AS num', [input.businessId],
  );
  const orderNumber = numRows[0].num;

  // Where the sale happens, so tracked products come out of the right stock (spec 51, gap 7):
  // the booking's location, else the business's primary location. Staff can change it while open.
  const { rows: locRows } = await adminPool.query(
    `SELECT COALESCE(
       (SELECT location_id FROM apt_bookings WHERE id = $2),
       (SELECT id FROM sys_locations WHERE business_id = $1 AND status = 'active' ORDER BY is_primary DESC, created_at LIMIT 1)
     ) AS location_id`,
    [input.businessId, input.bookingId || null],
  );

  const { rows } = await adminPool.query(
    `INSERT INTO fin_orders (business_id, customer_id, booking_id, order_number, status, checked_out_by, credited_to, notes, location_id)
     VALUES ($1, $2, $3, $4, 'open', $5, $6, $7, $8) RETURNING *`,
    [input.businessId, input.customerId || null, input.bookingId || null, orderNumber, input.checkedOutBy, input.creditedTo || null, input.notes || null,
      locRows[0]?.location_id ?? null],
  );
  return rows[0];
}

/**
 * Create an order pre-populated from a booking (service line item auto-added).
 */
export async function createOrderFromBooking(bookingId: string, businessId: string, checkedOutBy: string) {
  // One checkout of a booking at a time: a second request waits and then finds the open order.
  return withLock(`fin_booking_checkout:${bookingId}`, () => openBookingOrder(bookingId, businessId, checkedOutBy));
}

async function openBookingOrder(bookingId: string, businessId: string, checkedOutBy: string) {
  // The service is paid once. When it was already paid (at reservation, spec 51 gap 5), checking
  // out after the service opens an order for anything else sold at the visit, without the service
  // line; with nothing added, completing it just finishes the appointment (payAndCompleteOrder).
  const { rows: paid } = await adminPool.query(
    `SELECT b.status AS booking_status, o.order_number FROM fin_orders o JOIN apt_bookings b ON b.id = o.booking_id
      WHERE o.booking_id = $1 AND o.business_id = $2 AND o.status IN ('completed', 'partially_refunded', 'refunded') ORDER BY o.completed_at LIMIT 1`,
    [bookingId, businessId],
  );
  if (paid.length > 0) {
    if (paid[0].booking_status === 'completed') {
      throw Object.assign(new Error(msg('errors:checkout.thisBookingHasAlreadyBeenChecked', { order_number: paid[0].order_number })), { code: 'ALREADY_CHECKED_OUT' });
    }
    const { rows: extras } = await adminPool.query(
      `SELECT id FROM fin_orders WHERE booking_id = $1 AND business_id = $2 AND status = 'open' ORDER BY created_at LIMIT 1`, [bookingId, businessId],
    );
    // Add-ons chosen after the reservation was paid go on the visit's order (spec 51, gap 15).
    if (extras.length > 0) { await syncAddonLines(extras[0].id, bookingId); return getOrder(extras[0].id); }
    const { rows: bk } = await adminPool.query('SELECT customer_id, staff_id FROM apt_bookings WHERE id = $1 AND business_id = $2', [bookingId, businessId]);
    const extra = await createOrder({
      businessId, customerId: bk[0]?.customer_id || undefined, bookingId, checkedOutBy,
      creditedTo: bk[0]?.staff_id || undefined,
      notes: `Service paid at reservation (${paid[0].order_number})`,
    });
    const { recordPayment } = await import('./booking-history.service');
    await recordPayment(bookingId, { kind: 'order', order_id: extra.id, order_number: extra.order_number }, { userId: checkedOutBy || null });
    await syncAddonLines(extra.id, bookingId);
    return getOrder(extra.id);
  }
  const { rows: bookings } = await adminPool.query(
    `SELECT b.*, s.name AS service_name, s.tax_category_id,
            sv.name AS variant_name, sv.price AS variant_price,
            c.id AS cust_id
     FROM apt_bookings b
     JOIN svc_services s ON s.id = b.service_id
     LEFT JOIN svc_variants sv ON sv.id = b.variant_id
     LEFT JOIN cus_customers c ON c.id = b.customer_id
     WHERE b.id = $1 AND b.business_id = $2`,
    [bookingId, businessId],
  );

  if (bookings.length === 0) throw new Error(msg('errors:checkout.bookingNotFound'));
  const booking = bookings[0];

  // Check if an open order already exists for this booking
  const { rows: existing } = await adminPool.query(
    `SELECT id FROM fin_orders WHERE booking_id = $1 AND status = 'open'`, [bookingId],
  );
  if (existing.length > 0) { await syncAddonLines(existing[0].id, bookingId); return getOrder(existing[0].id); }

  const order = await createOrder({
    businessId,
    customerId: booking.cust_id || undefined,
    bookingId,
    checkedOutBy,
    creditedTo: booking.staff_id || undefined,
  });
  // The appointment's history: its Checkout was opened (spec 51, gap 18, criterion 5).
  {
    const { recordPayment } = await import('./booking-history.service');
    await recordPayment(bookingId, { kind: 'order', order_id: order.id, order_number: order.order_number }, { userId: checkedOutBy || null });
  }

  const price = booking.variant_price || booking.price || 0;
  await addItem(order.id, {
    itemType: 'service',
    itemId: booking.service_id,
    itemName: booking.service_name,
    variantId: booking.variant_id || undefined,
    variantName: booking.variant_name || undefined,
    quantity: 1,
    unitPrice: price,
    creditedTo: booking.staff_id || undefined,
    bookingId,
  });

  // Its add-ons, each as its own line after the service (spec 51, gap 15).
  await syncAddonLines(order.id, bookingId);

  // The membership or package the booking is held against pays its service line (spec 51, gap 19).
  const { attachBookingBenefit } = await import('./benefits.service');
  await attachBookingBenefit(order.id, bookingId);
  return getOrder(order.id);
}

/** An add-on as it goes on an order (an appointment's, or one being priced before booking). */
export interface AddonLine {
  addon_id: string; name: string; price: number;
  /** apt_booking_addons.id, when it is an appointment's */
  booking_addon_id?: string;
}

/**
 * Put one add-on on an open order (spec 51, gap 15; design 15.3): an 'add_on' line taxed like the
 * service, credited to the service's staff member.
 */
export async function addAddonLine(orderId: string, a: AddonLine, ctx: { serviceId: string; staffId?: string | null; bookingId?: string | null }): Promise<void> {
  await addItem(orderId, {
    itemType: 'add_on', itemId: a.addon_id, itemName: a.name, quantity: 1, unitPrice: a.price, taxServiceId: ctx.serviceId,
    creditedTo: ctx.staffId || undefined, bookingId: ctx.bookingId || undefined, bookingAddonId: a.booking_addon_id,
  });
}

/**
 * An appointment's open order follows its add-ons: each add-on not yet on an order (open or paid)
 * gets its line here, and a line whose add-on was taken off is removed.
 */
export async function syncAddonLines(orderId: string, bookingId: string): Promise<void> {
  const { rows: order } = await adminPool.query('SELECT status FROM fin_orders WHERE id = $1', [orderId]);
  if (order[0]?.status !== 'open') return;
  const { rows: bk } = await adminPool.query('SELECT service_id, staff_id FROM apt_bookings WHERE id = $1', [bookingId]);
  if (!bk[0]) return;
  // lines of add-ons taken off the appointment
  const { rows: stale } = await adminPool.query(
    `SELECT oi.id FROM fin_order_items oi JOIN apt_booking_addons ba ON ba.id = oi.booking_addon_id
      WHERE oi.order_id = $1 AND ba.status = 'removed'`, [orderId]);
  for (const s of stale) await removeItem(s.id, orderId);
  // add-ons with no line on any order of the appointment that is open or paid
  const { rows: missing } = await adminPool.query(
    `SELECT ba.id AS booking_addon_id, ba.addon_id, ba.name, ba.price
       FROM apt_booking_addons ba
      WHERE ba.booking_id = $1 AND ba.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM fin_order_items oi JOIN fin_orders o ON o.id = oi.order_id
                         WHERE oi.booking_addon_id = ba.id AND o.status IN ('open', 'completed', 'refunded', 'partially_refunded'))
      ORDER BY ba.created_at, ba.name`, [bookingId]);
  for (const m of missing) {
    await addAddonLine(orderId, m, { serviceId: bk[0].service_id, staffId: bk[0].staff_id, bookingId });
  }
  // Charged on top of a membership or package, unless the appointment's package includes them.
  if (missing.length > 0) {
    const { payAddonsFromBookingPackage } = await import('./benefits.service');
    await payAddonsFromBookingPackage(orderId, bookingId);
  }
}

/** After an appointment's add-ons changed: its open order, if any, follows. */
export async function syncBookingOrder(bookingId: string): Promise<void> {
  const { rows } = await adminPool.query(`SELECT id FROM fin_orders WHERE booking_id = $1 AND status = 'open' ORDER BY created_at LIMIT 1`, [bookingId]);
  if (rows[0]) await syncAddonLines(rows[0].id, bookingId);
}

/**
 * Add a line item to an open order.
 */
export async function addItem(orderId: string, input: AddItemInput) {
  const { rows: orderRows } = await adminPool.query(
    `SELECT id, status FROM fin_orders WHERE id = $1`, [orderId],
  );
  if (orderRows.length === 0) throw new Error(msg('errors:checkout.orderNotFound'));
  if (orderRows[0].status !== 'open') throw new Error(msg('errors:checkout.orderIsNotOpen'));

  // Prorate membership if not the 1st of the month
  let unitPrice = input.unitPrice;
  let itemNotes = input.notes || null;
  if (input.itemType === 'membership') {
    const today = new Date();
    const dayOfMonth = today.getDate();
    if (dayOfMonth > 1) {
      const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
      const remainingDays = daysInMonth - dayOfMonth + 1; // include today
      const proratedPrice = Math.round(input.unitPrice * remainingDays / daysInMonth);
      unitPrice = proratedPrice;
      itemNotes = `Prorated: ${remainingDays}/${daysInMonth} days`;
    }
  }

  // A tracked product: never more on the order than is on hand at the order's location (spec 51,
  // gap 7, owner 15 Nov 2026). A larger quantity is limited to what is there; none left: refused.
  let stockLimited: { requested: number; added: number; onHand: number } | null = null;
  if (input.itemType === 'product' && input.itemId) {
    const { availableForOrder, StockError } = await import('./inventory.service');
    const avail = await availableForOrder(orderId, input.itemId, input.variantId || null);
    if (avail) {
      if (avail.available <= 0) {
        throw new StockError(avail.onHand > 0 ? `All ${avail.onHand} in stock are already on this order.` : 'Out of stock.', 'OUT_OF_STOCK');
      }
      if (input.quantity > avail.available) {
        stockLimited = { requested: input.quantity, added: avail.available, onHand: avail.onHand };
        input = { ...input, quantity: avail.available };
      }
    }
  }

  // Calculate tax on the net amount (unit_price * quantity - discount)
  const grossAmount = unitPrice * input.quantity;
  const discount = input.discountAmount || 0;
  const netAmount = grossAmount - discount;

  let taxAmount = 0;
  let taxCategoryId: string | null = null;
  let taxRate: number | null = null;
  // The gift-card line's expiry: a staff-provided value wins; otherwise the
  // business default (sale date + gift_card.expiry_days) is computed here. null =
  // no expiry. Only set for gift_card lines.
  let giftExpiry: string | null = null;
  // A gift card is the SALE of stored value. Whether that sale is taxed depends on
  // jurisdiction, so it's a per-business setting (default off). When off, no tax.
  // When on, tax at the business's DEFAULT tax category rate (a gift card has no
  // item/category of its own). The as-charged category + rate are persisted.
  if (input.itemType === 'gift_card') {
    const { isGiftCardTaxEnabled, computeGiftCardExpiry } = await import('./gift-card.service');
    const { rows: bizRows } = await adminPool.query('SELECT business_id FROM fin_orders WHERE id = $1', [orderId]);
    const giftBusinessId = bizRows[0]?.business_id;
    if (giftBusinessId && await isGiftCardTaxEnabled(giftBusinessId)) {
      const applied = await applyDefaultTaxCategory(giftBusinessId, netAmount);
      taxAmount = applied.amount;
      taxCategoryId = applied.taxCategoryId;
      taxRate = applied.rate;
    } else {
      taxAmount = 0;
    }
    // Resolve the expiry: honor an explicit value from the caller (including an
    // explicit null = no expiry), else fall back to the business default.
    giftExpiry = input.giftExpiry !== undefined
      ? (input.giftExpiry || null)
      : (giftBusinessId ? await computeGiftCardExpiry(giftBusinessId) : null);
  } else if (input.taxAmount !== undefined) {
    taxAmount = input.taxAmount;
  } else if (input.itemType === 'add_on') {
    // An ad hoc add-on is taxed like its service; the category is kept on the line (spec 51, gap 15).
    const { rows: svcRows } = input.taxServiceId
      ? await adminPool.query('SELECT tax_category_id FROM svc_services WHERE id = $1', [input.taxServiceId])
      : { rows: [] as Array<{ tax_category_id: string | null }> };
    taxCategoryId = svcRows[0]?.tax_category_id ?? null;
    if (taxCategoryId) {
      const applied = await calculateTaxOnCategory(taxCategoryId, netAmount);
      taxAmount = applied.amount;
      taxRate = applied.rate;
    }
  } else if (input.itemType === 'event' && input.itemId) {
    // An event registration fee is taxed at the event's tax category, or at the selling business's
    // default tax when the event has none (THE-20).
    const { rows: evtRows } = await adminPool.query('SELECT tax_category_id FROM evt_events WHERE id = $1', [input.itemId]);
    const { rows: bizRows } = await adminPool.query('SELECT business_id FROM fin_orders WHERE id = $1', [orderId]);
    const applied = evtRows[0]?.tax_category_id
      ? await calculateTaxOnCategory(evtRows[0].tax_category_id, netAmount)
      : await applyDefaultTaxCategory(bizRows[0].business_id, netAmount);
    taxAmount = applied.amount;
    taxCategoryId = applied.taxCategoryId;
    taxRate = applied.rate;
  } else if (input.itemId) {
    const applied = await calculateTaxOnAmount(input.itemType, input.itemId, netAmount);
    taxAmount = applied.amount;
    taxCategoryId = applied.taxCategoryId;
    taxRate = applied.rate;
  }

  const totalPrice = netAmount + taxAmount;

  const { rows } = await adminPool.query(
    `INSERT INTO fin_order_items (order_id, item_type, item_id, item_name, variant_id, variant_name, quantity, unit_price, discount_amount, tax_amount, tax_category_id, tax_rate, total_price, credited_to, booking_id, notes, gift_recipient_name, gift_recipient_email, gift_expiry, booking_addon_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING *`,
    [orderId, input.itemType, input.itemId || null, input.itemName, input.variantId || null, input.variantName || null,
     input.quantity, unitPrice, discount, taxAmount, taxCategoryId, taxRate, totalPrice,
     input.creditedTo || null, input.bookingId || null, itemNotes,
     input.itemType === 'gift_card' ? (input.giftRecipientName || null) : null,
     input.itemType === 'gift_card' ? (input.giftRecipientEmail || null) : null,
     input.itemType === 'gift_card' ? giftExpiry : null,
     input.bookingAddonId || null],
  );

  await recalculateOrderTotals(orderId, { staffChanged: true });
  return stockLimited ? { ...rows[0], stock_limited: stockLimited } : rows[0];
}

/**
 * Update a line item.
 */
export async function updateItem(itemId: string, orderId: string, updates: Partial<AddItemInput>) {
  const { rows: existing } = await adminPool.query(
    'SELECT * FROM fin_order_items WHERE id = $1 AND order_id = $2', [itemId, orderId],
  );
  if (existing.length === 0) throw new Error(msg('errors:checkout.itemNotFound'));

  const { rows: orderRows } = await adminPool.query('SELECT status FROM fin_orders WHERE id = $1', [orderId]);
  if (orderRows[0]?.status !== 'open') throw new Error(msg('errors:checkout.orderIsNotOpen'));

  const item = existing[0];
  let quantity = updates.quantity ?? item.quantity;
  // A tracked product: raising the quantity is limited to what is on hand (spec 51, gap 7).
  let stockLimited: { requested: number; added: number; onHand: number } | null = null;
  if (item.item_type === 'product' && item.item_id && quantity > item.quantity) {
    const { availableForOrder } = await import('./inventory.service');
    const avail = await availableForOrder(orderId, item.item_id, item.variant_id || null, item.id);
    if (avail && quantity > avail.available) {
      stockLimited = { requested: quantity, added: Math.max(avail.available, item.quantity), onHand: avail.onHand };
      quantity = Math.max(avail.available, item.quantity);
    }
  }
  const unitPrice = updates.unitPrice ?? item.unit_price;
  const discount = updates.discountAmount ?? item.discount_amount;
  const netAmount = (unitPrice * quantity) - discount;

  // Recalculate tax on the new net amount
  let tax = item.tax_amount;
  let taxCategoryId = item.tax_category_id;
  let taxRate = item.tax_rate;
  if (updates.quantity !== undefined || updates.unitPrice !== undefined || updates.discountAmount !== undefined) {
    const applied = await calculateTaxOnAmount(item.item_type, item.item_id, netAmount, item.id);
    // (quantity above may have been limited to what is on hand)
    tax = applied.amount;
    taxCategoryId = applied.taxCategoryId;
    taxRate = applied.rate;
  } else if (updates.taxAmount !== undefined) {
    tax = updates.taxAmount;
  }

  const totalPrice = netAmount + tax;

  const { rows } = await adminPool.query(
    `UPDATE fin_order_items SET
       quantity = $1, unit_price = $2, discount_amount = $3, tax_amount = $4, total_price = $5,
       credited_to = $6, notes = $7, tax_category_id = $8, tax_rate = $9
     WHERE id = $10 RETURNING *`,
    [quantity, unitPrice, discount, tax, totalPrice,
     updates.creditedTo !== undefined ? updates.creditedTo || null : item.credited_to,
     updates.notes !== undefined ? updates.notes : item.notes, taxCategoryId, taxRate, itemId],
  );

  await recalculateOrderTotals(orderId, { staffChanged: updates.creditedTo !== undefined && (updates.creditedTo ?? null) !== (item.credited_to ?? null) });
  return stockLimited ? { ...rows[0], stock_limited: stockLimited } : rows[0];
}

/**
 * Remove a line item from an open order.
 */
export async function removeItem(itemId: string, orderId: string) {
  const { rows: orderRows } = await adminPool.query('SELECT status, booking_id FROM fin_orders WHERE id = $1', [orderId]);
  if (orderRows[0]?.status !== 'open') throw new Error(msg('errors:checkout.orderIsNotOpen'));
  // The service of the appointment being checked out stays on its order: it is what is being paid
  // for (owner, 23 Nov 2026). Its price or credit can be changed; the appointment can be cancelled.
  if (orderRows[0].booking_id) {
    const { rows: own } = await adminPool.query(
      `SELECT 1 FROM fin_order_items WHERE id = $1 AND order_id = $2 AND item_type = 'service' AND booking_id = $3`,
      [itemId, orderId, orderRows[0].booking_id]);
    if (own.length > 0) {
      throw Object.assign(new Error(msg('errors:checkout.theAppointmentSServiceCanT')), { code: 'BOOKING_SERVICE' });
    }
  }

  // What the line held of a membership or package is given back (a booking's hold, to the booking).
  const { releaseForOrderItem } = await import('./benefits.service');
  await releaseForOrderItem(itemId);
  const { rows: addonRows } = await adminPool.query(
    'SELECT booking_addon_id FROM fin_order_items WHERE id = $1 AND order_id = $2', [itemId, orderId]);
  const { rowCount } = await adminPool.query(
    'DELETE FROM fin_order_items WHERE id = $1 AND order_id = $2', [itemId, orderId],
  );
  if ((rowCount ?? 0) === 0) throw new Error(msg('errors:checkout.itemNotFound'));
  // An add-on's line removed at Checkout: the appointment no longer has the add-on (spec 51, gap 15).
  const bookingAddonId: string | null = addonRows[0]?.booking_addon_id ?? null;
  if (bookingAddonId && orderRows[0].booking_id) {
    const history = await import('./booking-history.service');
    const before = await history.snapshotBooking(orderRows[0].booking_id);
    const { rowCount: removed } = await adminPool.query(
      `UPDATE apt_booking_addons SET status = 'removed', removed_at = NOW() WHERE id = $1 AND status = 'active'`, [bookingAddonId]);
    if (removed) await history.recordChanges(orderRows[0].booking_id, before, { reason: 'Removed at Checkout' });
  }

  await recalculateOrderTotals(orderId, { staffChanged: true });
  return true;
}

/**
 * Complete an order (process payment).
 */
/** A payment for an order that was refused (declined card, not enough on the gift card...). */
export class OrderPaymentError extends Error {
  constructor(message: string, public code: string) { super(message); }
}

const MANUAL_METHODS = ['cash', 'bank_transfer', 'check', 'other'];

/**
 * Complete an order: take or record its payment, then close it. One request at a time per
 * order, so a double click cannot pay twice.
 */
export async function completeOrder(orderId: string, businessId: string, input: CompleteOrderInput) {
  return withBookingLock(`order:${orderId}`, () => payAndCompleteOrder(orderId, businessId, input));
}

/**
 * Idempotency key for an order payment.
 *
 * Keyed on the order AND the specific instrument being charged (stored method id
 * or gift-card code), not the order alone. A plain `order:<id>` key locks the key
 * to the first attempt's parameters, so when a first charge fails and the customer
 * retries with a DIFFERENT card the provider rejects the retry ("keys for
 * idempotent requests can only be used with the same parameters"). Including the
 * instrument gives a failed-then-switched retry a fresh key, while a genuine
 * double-submit on the SAME instrument is still deduped to one charge.
 */
function orderIdempotencyKey(orderId: string, method: string, input: CompleteOrderInput): string {
  const instrument = input.paymentMethodId || input.giftCardCode || method;
  return `order:${orderId}:${instrument}`;
}

/** Checkout finishes the appointment (checked in or in progress), and says so in its history. */
async function completeBookingAtCheckout(bookingId: string, userId: string | null | undefined, reason: string): Promise<void> {
  const { rows } = await adminPool.query(
    `UPDATE apt_bookings b SET status = 'completed'
       FROM (SELECT id, status AS old FROM apt_bookings WHERE id = $1 FOR UPDATE) o
      WHERE b.id = o.id AND b.status IN ('checked_in', 'in_progress') RETURNING o.old`,
    [bookingId],
  );
  if (rows[0]) {
    const { recordStatus } = await import('./booking-history.service');
    await recordStatus(bookingId, rows[0].old, 'completed', { userId: userId || null, reason });
  }
}

async function payAndCompleteOrder(orderId: string, businessId: string, input: CompleteOrderInput) {
  const { rows: orderRows } = await adminPool.query(
    'SELECT * FROM fin_orders WHERE id = $1 AND business_id = $2', [orderId, businessId],
  );
  if (orderRows.length === 0) throw new Error(msg('errors:checkout.orderNotFound'));
  if (orderRows[0].status !== 'open') throw new Error(msg('errors:checkout.orderIsNotOpen'));

  const { rows: items } = await adminPool.query(
    'SELECT id FROM fin_order_items WHERE order_id = $1', [orderId],
  );
  // An appointment paid at reservation: the visit's order holds only what else is sold at the
  // visit, and the tip. With neither, finish the appointment, drop the empty order, and answer
  // with the order that paid it; with a tip only, the tip is paid on this order (spec 51, gap 14).
  const { findPrepaidOrderId } = await import('./prepaid-order.service');
  if (items.length === 0 && !(Number(orderRows[0].tip_amount) > 0 && (await findPrepaidOrderId(orderId, orderRows[0].booking_id)))) {
    const prepaidId = await findPrepaidOrderId(orderId, orderRows[0].booking_id);
    if (!prepaidId) throw new Error(msg('errors:checkout.cannotCompleteAnEmptyOrder'));
    await adminPool.query(`UPDATE fin_orders SET status = 'voided', updated_at = NOW() WHERE id = $1 AND status = 'open'`, [orderId]);
    await completeBookingAtCheckout(orderRows[0].booking_id, input.checkedOutBy, 'Finished at Checkout (paid at reservation)');
    return getOrder(prepaidId);
  }

  // The payment belongs to the order. It used to be the screen's job to take a card or gift
  // card payment first and then close the order, and cash, transfer and check sales recorded
  // no payment at all.
  const openOrder = orderRows[0];
  const method = input.paymentMethod === 'transfer' ? 'bank_transfer' : input.paymentMethod;
  const manual = MANUAL_METHODS.includes(method);
  // What the customer pays: the sale and its tip (spec 51, gap 14). The tip is not part of the sale.
  const tip = Number(openOrder.tip_amount) || 0;
  const payable = openOrder.total_amount + tip;
  if (tip > 0 && manual) {
    const { getTipSettings } = await import('./tips.service');
    if (!(await getTipSettings(businessId)).onManual) {
      throw new OrderPaymentError(msg('errors:checkout.thisBusinessTakesTipsOnCard'), 'TIP_CARD_ONLY');
    }
  }

  // Tracked products leave stock before the payment (locked, so two tills cannot sell the last
  // one twice); if the payment does not go through, they are put back (spec 51, gap 7).
  const inventory = await import('./inventory.service');
  await inventory.takeForSale(orderId, input.checkedOutBy);
  try {
    await takePayment();
  } catch (e) {
    await inventory.cancelSale(orderId, input.checkedOutBy).catch((err) => console.error('[Stock] Could not put back stock for order', orderId, err?.message || err));
    throw e;
  }
  async function takePayment() {

  // One-time card payment: the client confirmed a one-time PaymentIntent; finalize it
  // here and record the charge. A walk-in (no customer) pays this way, and so does a
  // customer paying an event registration fee online with a card that is not saved (THE-20).
  // This is the ONLY way a processed payment proceeds without a customer.
  const isWalkinCard = !manual && method === 'card' && !!input.oneTimeChargeRef;

  if (payable > 0 && isWalkinCard) {
    const { finalizeOneTimeOrderCharge } = await import('./walkin-payment.service');
    const payment = await finalizeOneTimeOrderCharge({
      businessId, orderId, providerReference: input.oneTimeChargeRef!, processedBy: input.checkedOutBy,
    });
    if (payment.status === 'failed') {
      throw new OrderPaymentError(payment.failureReason || 'The payment was declined', 'PAYMENT_DECLINED');
    }
    if (!input.paymentReference) input.paymentReference = payment.referenceNumber;
  } else if (payable > 0 && (openOrder.customer_id || !manual)) {
    if (!openOrder.customer_id) {
      throw new OrderPaymentError(msg('errors:checkout.selectACustomerOrTakeA'), 'CUSTOMER_REQUIRED');
    }
    const { rows: tenantRows } = await adminPool.query('SELECT tenant_id FROM sys_businesses WHERE id = $1', [businessId]);
    const { takeOneTimePayment } = await import('./customer-payment.service');
    const payment = await takeOneTimePayment({
      businessId, tenantId: tenantRows[0].tenant_id, customerId: openOrder.customer_id,
      method: method as any, amountCents: payable,
      paymentMethodId: input.paymentMethodId || null, giftCardCode: input.giftCardCode || null,
      checkNumber: method === 'check' ? (input.checkNumber || input.paymentReference || null) : null,
      bookingId: openOrder.booking_id || null, description: `Order ${openOrder.order_number}`,
      processedBy: input.checkedOutBy, orderId, idempotencyKey: orderIdempotencyKey(orderId, method, input),
    });
    if (payment.status === 'failed') {
      throw new OrderPaymentError(payment.failureReason || 'The payment was declined', 'PAYMENT_DECLINED');
    }
    // A reference typed by the member of staff (the customer's transfer or check number) is
    // kept on the order; otherwise the order carries the payment's own reference.
    if (!manual || !input.paymentReference) input.paymentReference = payment.referenceNumber;
  }
  }

  const { rows } = await adminPool.query(
    `UPDATE fin_orders SET status = 'completed', payment_method = $1, payment_reference = $2,
       checked_out_by = $3, walk_in_name = COALESCE($5, walk_in_name), completed_at = NOW(), updated_at = NOW()
     WHERE id = $4 RETURNING *`,
    [input.paymentMethod, input.paymentReference || null, input.checkedOutBy, orderId, input.walkInName || null],
  );

  if (orderRows[0].booking_id) {
    // The payment and the completion, in the appointment's history (spec 51, gap 18, criterion 5).
    const { recordPayment } = await import('./booking-history.service');
    // A no-show fee's own order is the fee charged; any other order, the appointment paid.
    const { rows: fee } = await adminPool.query(
      `SELECT 1 FROM fin_order_items WHERE order_id = $1 AND item_type = 'no_show_fee' LIMIT 1`, [orderId]);
    await recordPayment(orderRows[0].booking_id, {
      kind: fee.length > 0 ? 'fee' : 'paid', fee: fee.length > 0 ? 'no_show' : null,
      order_id: orderId, order_number: rows[0].order_number,
      amount_cents: Number(rows[0].total_amount) + (Number(rows[0].tip_amount) || 0), method: input.paymentMethod,
    }, { userId: input.checkedOutBy || null });
    await completeBookingAtCheckout(orderRows[0].booking_id, input.checkedOutBy, `Checked out (order ${rows[0].order_number})`);
  }

  // An event registration fee paid on this order (online, or at reception through checkout)
  // confirms the place it was holding (THE-20).
  // Opened from Check in (spec 51, gap 6, part 5b-2): paying checks the person in as well.
  const { rows: paidPlaces } = await adminPool.query(
    `UPDATE evt_registrations SET status = 'confirmed', hold_expires_at = NULL, amount_paid = $2,
            checked_in_at = CASE WHEN check_in_on_payment AND checked_in_at IS NULL THEN NOW() ELSE checked_in_at END,
            check_in_method = CASE WHEN check_in_on_payment AND checked_in_at IS NULL THEN 'manual' ELSE check_in_method END
      WHERE order_id = $1 AND status = 'pending' RETURNING id, pay_at`,
    [orderId, rows[0].total_amount],
  );
  // Paid at reception: the customer is told the place is confirmed. (Online payments send it
  // when the payment is finished, see the events route.)
  if (paidPlaces.some((r: any) => r.pay_at !== 'online')) {
    const { queueEventEmail } = await import('./customer-events.service');
    for (const r of paidPlaces) if (r.pay_at !== 'online') await queueEventEmail(r.id, 'confirmed');
  }

  // What the membership or package held for its lines is now used (spec 51, gap 19).
  {
    const { useForOrder } = await import('./benefits.service');
    await useForOrder(orderId).catch((err) => console.error('[Benefits] Allowance not counted as used for order', orderId, err?.message || err));
  }

  // The tip's shares: owed to the staff who served (electronic) or handed over now (manual).
  if (tip > 0) {
    const { recordShares } = await import('./tips.service');
    await recordShares(orderId, method).catch((err) => console.error('[Tips] Shares not recorded for order', orderId, err?.message || err));
  }

  // Auto-generate journal entries for accounting
  try {
    await generateJournalEntries(orderId, businessId, input.checkedOutBy);
  } catch (err: any) {
    console.error('[Journal] Failed to generate entries:', err.message, err.stack);
    // Don't fail the order completion if journaling fails
  }

  // Auto-enroll customer in memberships purchased in this order.
  //
  // The payment is already captured and the order is already 'completed' at this
  // point, so a failure here CANNOT be undone by failing the sale. What it must NOT
  // do is vanish silently (the old behavior only console.error'd — the operator paid
  // and got no membership with no indication). Instead we collect every failure and
  // return them as `enrollment_warnings` on the order so the UI can alert staff to
  // follow up (manually enroll or refund). A customer may hold several memberships,
  // so each membership line is enrolled independently.
  const enrollmentWarnings: Array<{ planId: string; planName: string | null; reason: string }> = [];
  // Gift cards successfully created from this order, surfaced on the response so the
  // receipt/UI can show the code(s) to hand to the purchaser.
  const giftCardsIssued: Array<{ code: string; amountCents: number }> = [];
  try {
    const { rows: membershipItems } = await adminPool.query(
      `SELECT item_id, item_name FROM fin_order_items
       WHERE order_id = $1 AND item_type = 'membership' AND item_id IS NOT NULL`,
      [orderId],
    );
    if (membershipItems.length > 0 && orderRows[0].customer_id) {
      const { enrollCustomer } = await import('./membership.service');
      const today = new Date().toISOString().slice(0, 10);
      for (const item of membershipItems) {
        try {
          await enrollCustomer({
            planId: item.item_id,
            businessId,
            customerId: orderRows[0].customer_id,
            startDate: today,
          });
        } catch (enrollErr: any) {
          const reason = enrollErr?.message || 'Enrollment failed';
          console.error(
            `[Enrollment] Order ${orderId} paid but membership NOT enrolled `
            + `(plan ${item.item_id}): ${reason}`,
          );
          enrollmentWarnings.push({ planId: item.item_id, planName: item.item_name ?? null, reason });
        }
      }
    } else if (membershipItems.length > 0 && !orderRows[0].customer_id) {
      // A membership was sold on a walk-in/no-customer order — it can't be enrolled
      // against anyone. Surface it rather than dropping it.
      for (const item of membershipItems) {
        const reason = 'No customer on the order — membership could not be enrolled.';
        console.error(`[Enrollment] Order ${orderId} paid but membership NOT enrolled (plan ${item.item_id}): ${reason}`);
        enrollmentWarnings.push({ planId: item.item_id, planName: item.item_name ?? null, reason });
      }
    }
  } catch (err: any) {
    console.error('[Enrollment] Failed to process membership enrollments:', err?.message || err);
    enrollmentWarnings.push({ planId: '', planName: null, reason: err?.message || 'Failed to process membership enrollments.' });
  }

  // Give the customer each package sold on this order (owner, 23 Nov 2026: a package bought at
  // Checkout was charged but never given, so it could not be used). One purchase per package on
  // the line; a failure is surfaced like a membership's, since the sale is already paid.
  try {
    const { rows: packageItems } = await adminPool.query(
      `SELECT oi.id, oi.item_id, oi.item_name, oi.quantity,
              (SELECT COUNT(*)::int FROM pkg_purchases pp WHERE pp.order_item_id = oi.id) AS given
         FROM fin_order_items oi WHERE oi.order_id = $1 AND oi.item_type = 'package' AND oi.item_id IS NOT NULL`,
      [orderId],
    );
    if (packageItems.length > 0 && orderRows[0].customer_id) {
      const { purchasePackage } = await import('./package.service');
      for (const item of packageItems) {
        for (let n = item.given; n < item.quantity; n++) {
          try {
            await purchasePackage({ packageId: item.item_id, businessId, customerId: orderRows[0].customer_id, orderItemId: item.id, paid: true });
          } catch (pkgErr: any) {
            const reason = pkgErr?.message || 'The package could not be given to the customer';
            console.error(`[Package] Order ${orderId} paid but package NOT given (package ${item.item_id}): ${reason}`);
            enrollmentWarnings.push({ planId: item.item_id, planName: item.item_name ?? null, reason });
            break;
          }
        }
      }
    } else if (packageItems.length > 0) {
      for (const item of packageItems) {
        enrollmentWarnings.push({ planId: item.item_id, planName: item.item_name ?? null, reason: 'No customer on the order — the package could not be given to anyone.' });
      }
    }
  } catch (err: any) {
    console.error('[Package] Failed to give packages:', err?.message || err);
    enrollmentWarnings.push({ planId: '', planName: 'Package', reason: err?.message || 'Failed to give the package(s) sold.' });
  }

  // Create + fund any gift cards PURCHASED on this order (Model B, C7). Each
  // gift_card line funds a real card whose balance = the line total; the GL booked
  // the sale to Gift Card Liability (see order-journal). Mirrors the membership
  // block: the sale is already paid + completed, so a failure here must be surfaced
  // (not swallowed) so staff can issue the card manually. Reuses enrollment_warnings
  // as the "paid-but-not-fulfilled" channel the checkout UI already alerts on.
  try {
    const { rows: giftLines } = await adminPool.query(
      `SELECT id, item_name, total_price, gift_recipient_name, gift_recipient_email,
              to_char(gift_expiry, 'YYYY-MM-DD') AS gift_expiry
       FROM fin_order_items WHERE order_id = $1 AND item_type = 'gift_card'`,
      [orderId],
    );
    if (giftLines.length > 0) {
      const { createGiftCard } = await import('./gift-card.service');
      const { rows: tRows } = await adminPool.query('SELECT tenant_id FROM sys_businesses WHERE id = $1', [businessId]);
      const tenantId = tRows[0]?.tenant_id;
      for (const line of giftLines) {
        try {
          const card = await createGiftCard({
            businessId, tenantId,
            amountCents: line.total_price,
            recipientName: line.gift_recipient_name ?? null,
            recipientEmail: line.gift_recipient_email ?? null,
            purchaserCustomerId: orderRows[0].customer_id ?? null,
            expiresAt: line.gift_expiry ?? null,
            createdBy: input.checkedOutBy,
            fundedByOrderId: orderId,
          });
          giftCardsIssued.push({ code: card.code, amountCents: line.total_price });
        } catch (gcErr: any) {
          const reason = gcErr?.message || 'Gift card could not be created';
          console.error(`[GiftCard] Order ${orderId} paid but gift card NOT created (line ${line.id}): ${reason}`);
          enrollmentWarnings.push({ planId: '', planName: 'Gift Card', reason });
        }
      }
    }
  } catch (err: any) {
    console.error('[GiftCard] Failed to process gift-card purchases:', err?.message || err);
    enrollmentWarnings.push({ planId: '', planName: 'Gift Card', reason: err?.message || 'Failed to create purchased gift card(s).' });
  }

  // A completed purchase counts as activity for the person (Phase 46).
  const order = await getOrder(orderId);
  if (order && enrollmentWarnings.length > 0) {
    (order as any).enrollment_warnings = enrollmentWarnings;
  }
  // Surface the issued gift-card codes so the UI can show/print them on the receipt.
  if (order && giftCardsIssued.length > 0) {
    (order as any).gift_cards_issued = giftCardsIssued;
  }

  // The code used on this order has now been redeemed once. Neither kind of code was ever
  // counted, so "maximum redemptions" and "maximum uses" never took effect.
  if (order?.promo_code) {
    try {
      if (order.promotion_id) {
        await adminPool.query('UPDATE prm_promotions SET redemption_count = COALESCE(redemption_count, 0) + 1 WHERE id = $1', [order.promotion_id]);
      } else if (order.customer_id) {
        await redeemCode(order.promo_code, businessId, order.customer_id, Math.max(order.discount_amount || 0, 0));
      } else {
        await adminPool.query(
          `UPDATE pri_discount_codes SET current_uses = current_uses + 1 WHERE business_id = $1 AND UPPER(code) = UPPER($2)`,
          [businessId, order.promo_code],
        );
      }
    } catch (err: any) {
      console.error('[Checkout] Code redemption not recorded:', err.message);
    }
  }
  if (order?.customer_id) await touchActivity(order.customer_id).catch(() => undefined);
  return order;
}

/**
 * Charge a no-show fee for a booking. Creates a completed (paid) order with a
 * single "No-Show Fee" line item, which posts to No-Show Fee Revenue (4600) via
 * the standard journal path — so it appears on the Payments, Sales, and Revenue
 * reports like any other sale. Returns the created order.
 *
 * The fee amount comes from the booked variant's no_show_fee (fixed cents).
 * No tax is applied to the fee. Caller is responsible for having already set the
 * booking to 'no_show' and for recording it on apt_no_show_records.
 */
export async function chargeNoShowFee(input: {
  bookingId: string;
  businessId: string;
  customerId?: string | null;
  creditedTo?: string | null;
  feeAmount: number;      // cents
  checkedOutBy: string;
  paymentMethod?: 'cash' | 'card' | 'transfer' | 'other';
}) {
  const order = await createOrder({
    businessId: input.businessId,
    customerId: input.customerId || undefined,
    bookingId: input.bookingId,
    checkedOutBy: input.checkedOutBy,
    creditedTo: input.creditedTo || undefined,
    notes: 'No-show fee',
  });

  await addItem(order.id, {
    itemType: 'no_show_fee',
    itemName: 'No-Show Fee',
    quantity: 1,
    unitPrice: input.feeAmount,
    taxAmount: 0,
    creditedTo: input.creditedTo || undefined,
    bookingId: input.bookingId,
  });

  // The fee is charged to the customer's saved card when they have one. Without a card, or if
  // the card is declined, the fee stays as an open order to collect (it used to be closed as
  // "paid by card" although nothing had been charged).
  if (input.paymentMethod && input.paymentMethod !== 'card') {
    await completeOrder(order.id, input.businessId, { paymentMethod: input.paymentMethod, checkedOutBy: input.checkedOutBy });
  } else if (input.customerId) {
    // The card or bank account held for the reservation comes first (spec 51, gap 5), then the
    // customer's default card.
    const { rows: cards } = await adminPool.query(
      `SELECT pm.id, pm.method_type FROM pay_payment_methods pm
        WHERE pm.owner_level = 'customer' AND pm.customer_id = $1 AND pm.business_id = $2 AND pm.status = 'active'
          AND (pm.method_type = 'card' OR pm.id = (SELECT payment_method_id FROM apt_bookings WHERE id = $3))
        ORDER BY (pm.id = (SELECT payment_method_id FROM apt_bookings WHERE id = $3)) DESC NULLS LAST, pm.is_default DESC, pm.created_at DESC LIMIT 1`,
      [input.customerId, input.businessId, input.bookingId],
    );
    if (cards[0]) {
      try {
        await completeOrder(order.id, input.businessId, { paymentMethod: cards[0].method_type === 'bank_draw' ? 'bank_draw' : 'card', paymentMethodId: cards[0].id, checkedOutBy: input.checkedOutBy });
      } catch (err: any) {
        if (!(err instanceof OrderPaymentError) && !err?.code) throw err;
      }
    }
  }

  return getOrder(order.id);
}

/**
 * Apply a promotional code to an open order.
 * Distributes discount/premium directly onto qualifying line items.
 */
export async function applyPromoCode(orderId: string, businessId: string, promoCode: string) {
  const { rows: orderRows } = await adminPool.query(
    'SELECT * FROM fin_orders WHERE id = $1 AND business_id = $2 AND status = $3', [orderId, businessId, 'open'],
  );
  if (orderRows.length === 0) throw new Error(msg('errors:checkout.orderNotFoundOrNotOpen'));

  // Find and validate promotion
  const { rows: promos } = await adminPool.query(
    `SELECT * FROM prm_promotions WHERE business_id = $1 AND LOWER(promo_code) = LOWER($2) AND status = 'active'`,
    [businessId, promoCode.trim()],
  );
  let promo = promos[0];

  // Not a promotion: it may be a discount code from Pricing → Discount Codes. Those were
  // created and listed but could not be used on an order. Such a code is applied through the
  // same line-by-line discount as a promotion code.
  if (!promo) {
    const { rows: orderItems } = await adminPool.query(
      'SELECT item_type, item_id, unit_price, quantity FROM fin_order_items WHERE order_id = $1', [orderId],
    );
    const purchaseAmount = orderItems.reduce((sum: number, i: any) => sum + i.unit_price * i.quantity, 0);
    const serviceIds = orderItems.filter((i: any) => i.item_type === 'service' && i.item_id).map((i: any) => i.item_id);
    const verdict = await validateCode(promoCode.trim(), businessId, orderRows[0].customer_id || undefined, purchaseAmount, serviceIds);
    if (!verdict.valid) {
      throw new Error(verdict.error === 'Code not found or inactive' ? 'Invalid promotion code' : (verdict.error || 'Invalid promotion code'));
    }
    const { rows: codeRows } = await adminPool.query(
      `SELECT * FROM pri_discount_codes WHERE business_id = $1 AND UPPER(code) = UPPER($2) AND status = 'active'`,
      [businessId, promoCode.trim()],
    );
    const dc = codeRows[0];
    promo = {
      id: null, // no promotion row: fin_orders.promotion_id stays empty and the code text identifies it
      type: dc.discount_type === 'fixed' ? 'discount_fixed' : 'discount_percentage',
      value: dc.discount_value,
      service_ids: dc.applies_to_all_services ? null : dc.service_ids,
    };
  }

  // Date validation
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  if (promo.date_from) {
    const fromStr = typeof promo.date_from === 'string' ? promo.date_from.split('T')[0] : promo.date_from.toISOString().slice(0, 10);
    if (today < fromStr) throw new Error(msg('errors:checkout.promotionHasNotStartedYet'));
  }
  if (promo.date_to) {
    const toStr = typeof promo.date_to === 'string' ? promo.date_to.split('T')[0] : promo.date_to.toISOString().slice(0, 10);
    if (today > toStr) throw new Error(msg('errors:checkout.promotionHasExpired'));
  }
  if (promo.days_of_week && promo.days_of_week.length > 0) {
    if (!promo.days_of_week.includes(now.getDay())) throw new Error(msg('errors:checkout.promotionIsNotValidOnThis'));
  }
  if (promo.time_from && promo.time_to) {
    const mins = now.getHours() * 60 + now.getMinutes();
    const [fh, fm] = String(promo.time_from).split(':').map(Number);
    const [th, tm] = String(promo.time_to).split(':').map(Number);
    if (mins < fh * 60 + fm || mins > th * 60 + tm) throw new Error(msg('errors:checkout.promotionIsNotValidAtThis'));
  }
  if (promo.max_redemptions && promo.redemption_count >= promo.max_redemptions) {
    throw new Error(msg('errors:checkout.promotionHasReachedItsMaximumRedemptions'));
  }

  // Load items and determine scope
  const { rows: items } = await adminPool.query(
    'SELECT * FROM fin_order_items WHERE order_id = $1', [orderId],
  );

  const hasServiceScope = promo.service_ids && promo.service_ids.length > 0;
  const hasVariantScope = promo.variant_ids && promo.variant_ids.length > 0;
  const hasMerchScope = promo.merchandise_ids && promo.merchandise_ids.length > 0;
  const hasAnyScope = hasServiceScope || hasMerchScope;

  // Identify qualifying items and their pre-tax amounts
  const qualifyingItems: Array<{ id: string; itemType: string; itemId: string; grossAmount: number }> = [];
  let qualifyingTotal = 0;

  for (const item of items) {
    let qualifies = false;
    if (!hasAnyScope) {
      qualifies = true;
    } else if (item.item_type === 'service' && hasServiceScope && promo.service_ids.includes(item.item_id)) {
      qualifies = hasVariantScope ? (item.variant_id ? promo.variant_ids.includes(item.variant_id) : false) : true;
    } else if (item.item_type === 'product' && hasMerchScope && promo.merchandise_ids.includes(item.item_id)) {
      qualifies = true;
    }

    if (qualifies) {
      const gross = item.unit_price * item.quantity;
      qualifyingItems.push({ id: item.id, itemType: item.item_type, itemId: item.item_id, grossAmount: gross });
      qualifyingTotal += gross;
    }
  }

  if (qualifyingTotal <= 0) throw new Error(msg('errors:checkout.promotionCodeDoesNotApplyTo'));

  // Calculate total promo amount
  let promoAmount = 0;
  let isDiscount = true;

  if (promo.type === 'discount_percentage') {
    promoAmount = Math.round(qualifyingTotal * promo.value / 100);
  } else if (promo.type === 'discount_fixed') {
    promoAmount = Math.min(promo.value, qualifyingTotal);
  } else if (promo.type === 'premium_percentage') {
    promoAmount = Math.round(qualifyingTotal * promo.value / 100);
    isDiscount = false;
  } else if (promo.type === 'premium_fixed') {
    promoAmount = promo.value;
    isDiscount = false;
  } else if (promo.type === 'price_override') {
    throw new Error(msg('errors:checkout.priceOverridePromotionsCannotBeApplied'));
  }

  if (promoAmount <= 0) throw new Error(msg('errors:checkout.promotionCodeDoesNotApplyTo'));

  // Distribute promo amount to each qualifying line item proportionally
  let distributed = 0;
  for (let i = 0; i < qualifyingItems.length; i++) {
    const qi = qualifyingItems[i];
    let itemPromo: number;

    // Last item gets the remainder to avoid rounding errors
    if (i === qualifyingItems.length - 1) {
      itemPromo = promoAmount - distributed;
    } else {
      itemPromo = Math.round(promoAmount * qi.grossAmount / qualifyingTotal);
    }
    distributed += itemPromo;

    // Calculate the new discount and net amount for this item
    const itemDiscount = isDiscount ? itemPromo : -itemPromo; // negative discount = surcharge
    const netAmount = qi.grossAmount - itemDiscount;

    // Recalculate tax on the net amount using this item's own rate
    const applied = await calculateTaxOnAmount(qi.itemType, qi.itemId, netAmount, qi.id);
    const tax = applied.amount;
    const totalPrice = netAmount + tax;

    // Update the line item
    await adminPool.query(
      `UPDATE fin_order_items SET discount_amount = $1, tax_amount = $2, total_price = $3, tax_category_id = $4, tax_rate = $5 WHERE id = $6`,
      [itemDiscount, tax, totalPrice, applied.taxCategoryId, applied.rate, qi.id],
    );
  }

  // Store promo reference on order
  await adminPool.query(
    `UPDATE fin_orders SET promo_code = $1, promotion_id = $2, updated_at = NOW() WHERE id = $3`,
    [promoCode.trim(), promo.id, orderId],
  );

  // Recalculate order totals (pure sum of line items)
  await recalculateOrderTotals(orderId, { staffChanged: false });
  return getOrder(orderId);
}

/**
 * Remove a promotional code from an open order.
 * Resets discounts on all line items and recalculates tax.
 */
export async function removePromoCode(orderId: string, businessId: string) {
  const { rows } = await adminPool.query(
    'SELECT * FROM fin_orders WHERE id = $1 AND business_id = $2 AND status = $3', [orderId, businessId, 'open'],
  );
  if (rows.length === 0) throw new Error(msg('errors:checkout.orderNotFoundOrNotOpen'));

  // Reset all line item discounts and recalculate their tax
  const { rows: items } = await adminPool.query(
    'SELECT * FROM fin_order_items WHERE order_id = $1', [orderId],
  );

  for (const item of items) {
    if (item.discount_amount !== 0) {
      const grossAmount = item.unit_price * item.quantity;
      const applied = await calculateTaxOnAmount(item.item_type, item.item_id, grossAmount, item.id);
      const tax = applied.amount;
      const totalPrice = grossAmount + tax;
      await adminPool.query(
        `UPDATE fin_order_items SET discount_amount = 0, tax_amount = $1, total_price = $2, tax_category_id = $3, tax_rate = $4 WHERE id = $5`,
        [tax, totalPrice, applied.taxCategoryId, applied.rate, item.id],
      );
    }
  }

  await adminPool.query(
    `UPDATE fin_orders SET promo_code = NULL, promotion_id = NULL, updated_at = NOW() WHERE id = $1`,
    [orderId],
  );

  await recalculateOrderTotals(orderId, { staffChanged: false });
  return getOrder(orderId);
}

/**
 * Update the order-level credited_to staff member.
 */
export async function updateOrderCreditedTo(orderId: string, businessId: string, creditedTo: string | null) {
  const { rows } = await adminPool.query(
    `UPDATE fin_orders SET credited_to = $1, updated_at = NOW()
     WHERE id = $2 AND business_id = $3 AND status = 'open' RETURNING *`,
    [creditedTo, orderId, businessId],
  );
  if (rows.length === 0) throw new Error(msg('errors:checkout.orderNotFoundOrNotOpen'));
  // a split of the tip by hand was for the old staff
  const { refreshOrderTip } = await import('./tips.service');
  await refreshOrderTip(orderId, { staffChanged: true });
  return getOrder(orderId);
}

/**
 * Update the customer on an open order.
 */
export async function updateOrderCustomer(orderId: string, businessId: string, customerId: string | null) {
  const { rows } = await adminPool.query(
    `UPDATE fin_orders SET customer_id = $1, updated_at = NOW()
     WHERE id = $2 AND business_id = $3 AND status = 'open' RETURNING *`,
    [customerId, orderId, businessId],
  );
  if (rows.length === 0) throw new Error(msg('errors:checkout.orderNotFoundOrNotOpen'));
  return getOrder(orderId);
}

/**
 * Void an order.
 */
export async function voidOrder(orderId: string, businessId: string) {
  const { rows } = await adminPool.query(
    `UPDATE fin_orders SET status = 'voided', updated_at = NOW()
     WHERE id = $1 AND business_id = $2 AND status = 'open' RETURNING *`,
    [orderId, businessId],
  );
  if (rows.length === 0) throw new Error(msg('errors:checkout.orderNotFoundOrCannotBe'));
  const { releaseForOrder } = await import('./benefits.service');
  await releaseForOrder(orderId);
  return rows[0];
}

/**
 * Get a single order with items.
 */
export async function getOrder(orderId: string) {
  const { rows } = await adminPool.query(
    `SELECT o.*, c.first_name AS customer_first_name, c.last_name AS customer_last_name
     FROM fin_orders o
     LEFT JOIN cus_customers c ON c.id = o.customer_id
     WHERE o.id = $1`,
    [orderId],
  );
  if (rows.length === 0) return null;

  const { rows: items } = await adminPool.query(
    `SELECT oi.*, u.first_name AS credited_first_name, u.last_name AS credited_last_name,
            -- taken from stock when sold (spec 51, gap 7): a refund asks back into stock or write off
            EXISTS (SELECT 1 FROM inv_movements mv WHERE mv.order_item_id = oi.id AND mv.reason = 'sale') AS from_stock
     FROM fin_order_items oi
     LEFT JOIN usr_users u ON u.id = oi.credited_to
     WHERE oi.order_id = $1
     ORDER BY oi.created_at`,
    [orderId],
  );

  // The order that already paid this order's appointment (paid at reservation), if any: shown on
  // the visit's order read only, its lines and payment staying on that order (spec 51, gap 14).
  const { getPrepaidOrder } = await import('./prepaid-order.service');
  const prepaid = await getPrepaidOrder(orderId, rows[0].booking_id);

  // Each line paid with a membership or package: which one (spec 51, gap 19).
  const { orderLineBenefits } = await import('./benefits.service');
  const benefitOf = await orderLineBenefits(items.map((i: { id: string }) => i.id));
  const withBenefits = items.map((i: { id: string }) => ({ ...i, benefit: benefitOf.get(i.id) ?? null }));

  // What a suggested tip is of (spec 51, gaps 14 and 19): with a service paid at reservation, and
  // lines paid with a membership or package at their normal price. Checkout's slider uses it.
  const { tipBaseOf } = await import('./tips.service');
  const tipBase = await tipBaseOf(orderId);

  return {
    ...rows[0], items: withBenefits, prepaid, prepaid_order_number: prepaid?.order_number ?? null,
    tip_base: { total: tipBase.total, tax: tipBase.tax },
  };
}

/**
 * List orders for a business with filters.
 */
// The orders list's filterable columns (keys as the table's columns).
const ORDER_TZ = "COALESCE((SELECT bz.timezone FROM sys_businesses bz WHERE bz.id = o.business_id), 'UTC')";
const ORDER_COLUMNS: Record<string, FilterableColumn> = {
  order_number: { expr: 'o.order_number' },
  completed_at: { expr: 'COALESCE(o.completed_at, o.created_at)', kind: 'date' },
  customer_first_name: {
    expr: 'o.customer_id',
    label: "COALESCE((SELECT NULLIF(BTRIM(COALESCE(c2.first_name, '') || ' ' || COALESCE(c2.last_name, '')), '') FROM cus_customers c2 WHERE c2.id = o.customer_id), o.walk_in_name)",
  },
  item_count: { expr: '(SELECT COUNT(*) FROM fin_order_items oi2 WHERE oi2.order_id = o.id)' },
  status: { expr: 'o.status' },
  total_amount: { expr: 'o.total_amount', kind: 'amount' },
};

/** Every value of one orders column (with counts) among the orders matching the other filters. */
export async function getOrderColumnValues(businessId: string, column: string, columns: ColumnFilters, product?: string) {
  const col = ORDER_COLUMNS[column];
  if (!col || col.kind === 'date') return [];
  const conditions = ['o.business_id = $1']; const params: any[] = [businessId];
  if (product?.trim()) { params.push(`%${product.trim()}%`); conditions.push(`EXISTS (SELECT 1 FROM fin_order_items oi WHERE oi.order_id = o.id AND oi.item_name ILIKE $${params.length})`); }
  addColumnFilterConditions(columns, ORDER_COLUMNS, conditions, params, ORDER_TZ, column);
  const { rows } = await adminPool.query(columnValuesSql(col, 'fin_orders o', conditions.join(' AND ')), params);
  return rows as Array<{ value: string; label: string; count: number }>;
}

export async function getOrders(businessId: string, filters?: {
  status?: string; customerId?: string; dateFrom?: string; dateTo?: string;
  orderNumber?: string; product?: string; page?: number; limit?: number;
  /** Column filters of the shared table (David, 2026-11-02). */
  columns?: ColumnFilters;
}) {
  const conditions = ['o.business_id = $1'];
  const params: any[] = [businessId];
  let idx = 2;

  if (filters?.status) { conditions.push(`o.status = $${idx++}`); params.push(filters.status); }
  if (filters?.customerId) { conditions.push(`o.customer_id = $${idx++}`); params.push(filters.customerId); }
  if (filters?.dateFrom) { conditions.push(`o.created_at >= $${idx++}::date`); params.push(filters.dateFrom); }
  if (filters?.dateTo) { conditions.push(`o.created_at < ($${idx++}::date + interval '1 day')`); params.push(filters.dateTo); }
  // Order-number search (partial match, e.g. "0076" or "ORD-2026-0076").
  if (filters?.orderNumber?.trim()) { conditions.push(`o.order_number ILIKE $${idx++}`); params.push(`%${filters.orderNumber.trim()}%`); }
  // Product / line-item search: orders containing a line whose name matches.
  if (filters?.product?.trim()) {
    conditions.push(`EXISTS (SELECT 1 FROM fin_order_items oi WHERE oi.order_id = o.id AND oi.item_name ILIKE $${idx++})`);
    params.push(`%${filters.product.trim()}%`);
  }
  if (filters?.columns) { addColumnFilterConditions(filters.columns, ORDER_COLUMNS, conditions, params, ORDER_TZ); idx = params.length + 1; }

  const where = conditions.join(' AND ');
  const limit = Math.min(filters?.limit || 20, 100);
  const page = filters?.page || 1;
  const offset = (page - 1) * limit;

  const [dataResult, countResult] = await Promise.all([
    adminPool.query(
      `SELECT o.*, c.first_name AS customer_first_name, c.last_name AS customer_last_name,
              (SELECT COUNT(*)::int FROM fin_order_items WHERE order_id = o.id) AS item_count
       FROM fin_orders o
       LEFT JOIN cus_customers c ON c.id = o.customer_id
       WHERE ${where}
       ORDER BY o.created_at DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset],
    ),
    adminPool.query(`SELECT COUNT(*)::int AS total FROM fin_orders o WHERE ${where}`, params),
  ]);

  return {
    orders: dataResult.rows,
    meta: { total: countResult.rows[0].total, page, totalPages: Math.ceil(countResult.rows[0].total / limit) },
  };
}

/**
 * Calculate tax for an item based on its tax category rate, applied to a given net amount.
 */
/** Tax applied to a line, with the category and rate captured as-charged for audit. */
interface AppliedTax {
  amount: number;              // cents
  taxCategoryId: string | null;
  rate: number | null;         // basis points (2100 = 21%)
}

/**
 * Tax computed from the business's DEFAULT tax category — used for a gift-card sale
 * when gift-card tax is enabled (a gift card has no item/category of its own).
 * Returns zero if the business has no default category.
 */
async function applyDefaultTaxCategory(businessId: string, netAmount: number): Promise<AppliedTax> {
  if (netAmount <= 0) return { amount: 0, taxCategoryId: null, rate: null };
  const { rows } = await adminPool.query(
    `SELECT id, rate FROM svc_tax_categories WHERE business_id = $1 AND is_default = true LIMIT 1`,
    [businessId],
  );
  if (rows.length === 0) return { amount: 0, taxCategoryId: null, rate: null };
  const rate = rows[0].rate; // basis points
  return { amount: Math.round(netAmount * rate / 10000), taxCategoryId: rows[0].id, rate };
}

export async function calculateTaxOnAmount(itemType: string, itemId: string | null, netAmount: number, orderItemId?: string): Promise<AppliedTax> {
  // An ad hoc add-on is taxed like its appointment's service (spec 51, gap 15): the category was
  // stored on the line when it was added, and stays with it (also while the line is at zero).
  if (itemType === 'add_on') {
    if (!orderItemId) return { amount: 0, taxCategoryId: null, rate: null };
    const { rows } = await adminPool.query('SELECT tax_category_id FROM fin_order_items WHERE id = $1', [orderItemId]);
    const stored: string | null = rows[0]?.tax_category_id ?? null;
    if (!stored) return { amount: 0, taxCategoryId: null, rate: null };
    if (netAmount <= 0) return { amount: 0, taxCategoryId: stored, rate: null };
    return calculateTaxOnCategory(stored, netAmount);
  }
  if (!itemId || netAmount <= 0) return { amount: 0, taxCategoryId: null, rate: null };

  let taxCategoryId: string | null = null;

  if (itemType === 'service') {
    const { rows } = await adminPool.query('SELECT tax_category_id FROM svc_services WHERE id = $1', [itemId]);
    if (rows.length > 0) taxCategoryId = rows[0].tax_category_id;
  } else if (itemType === 'product') {
    const { rows } = await adminPool.query('SELECT tax_category_id FROM prd_merchandise WHERE id = $1', [itemId]);
    if (rows.length > 0) taxCategoryId = rows[0].tax_category_id;
  } else if (itemType === 'membership') {
    const { rows } = await adminPool.query('SELECT tax_category_id FROM mbr_plans WHERE id = $1', [itemId]);
    if (rows.length > 0) taxCategoryId = rows[0].tax_category_id;
  } else if (itemType === 'package') {
    const { rows } = await adminPool.query('SELECT tax_category_id FROM pkg_packages WHERE id = $1', [itemId]);
    if (rows.length > 0) taxCategoryId = rows[0].tax_category_id;
  }

  if (!taxCategoryId) return { amount: 0, taxCategoryId: null, rate: null };
  return calculateTaxOnCategory(taxCategoryId, netAmount);
}

async function calculateTaxOnCategory(taxCategoryId: string, netAmount: number): Promise<AppliedTax> {
  if (netAmount <= 0) return { amount: 0, taxCategoryId: null, rate: null };
  const { rows: taxRows } = await adminPool.query('SELECT rate FROM svc_tax_categories WHERE id = $1', [taxCategoryId]);
  if (taxRows.length === 0) return { amount: 0, taxCategoryId: null, rate: null };

  const rate = taxRows[0].rate; // basis points (2100 = 21%)
  return { amount: Math.round(netAmount * rate / 10000), taxCategoryId, rate };
}

/**
 * Calculate tax for an item using unit_price * quantity (for addItem when no discount yet).
 * Returns only the amount, for callers that just need the number.
 */
export async function calculateTaxForItem(itemType: string, itemId: string | null, unitPrice: number, quantity: number): Promise<number> {
  const { amount } = await calculateTaxOnAmount(itemType, itemId, unitPrice * quantity);
  return amount;
}

/**
 * Recalculate order totals as a pure sum of line items.
 */
async function recalculateOrderTotals(orderId: string, tip: { staffChanged: boolean } = { staffChanged: false }) {
  const { rows } = await adminPool.query(
    `SELECT
       COALESCE(SUM(unit_price * quantity), 0)::int AS subtotal,
       COALESCE(SUM(tax_amount), 0)::int AS tax,
       COALESCE(SUM(discount_amount), 0)::int AS discount,
       COALESCE(SUM(total_price), 0)::int AS total
     FROM fin_order_items WHERE order_id = $1`,
    [orderId],
  );

  await adminPool.query(
    `UPDATE fin_orders SET subtotal = $1, tax_amount = $2, discount_amount = $3, total_amount = $4, updated_at = NOW()
     WHERE id = $5`,
    [rows[0].subtotal, rows[0].tax, rows[0].discount, rows[0].total, orderId],
  );
  // The tip follows the order before payment (spec 51, gap 14; owner, 23 Nov 2026).
  const { refreshOrderTip } = await import('./tips.service');
  await refreshOrderTip(orderId, tip);
}
