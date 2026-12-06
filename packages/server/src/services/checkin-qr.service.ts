import crypto from 'crypto';
import { adminPool } from '../db/pool';
import { logAudit } from './audit.service';
import { msg } from '../i18n';

/**
 * Generate a unique QR code string with a given prefix.
 */
function generateCode(prefix: string): string {
  const hex = crypto.randomBytes(3).toString('hex');
  return `${prefix}-${hex}`;
}

/**
 * Generate a QR code for a specific booking.
 * Code expires at end of the booking day.
 */
export async function generateBookingQrCode(tenantId: string, bookingId: string) {
  const code = generateCode('DSCI');

  // Get booking date to set expiry at end of day
  const { rows: bookingRows } = await adminPool.query(
    `SELECT b.start_time FROM apt_bookings b JOIN sys_businesses bus ON bus.id = b.business_id
     WHERE b.id = $1 AND bus.tenant_id = $2`,
    [bookingId, tenantId],
  );
  if (bookingRows.length === 0) throw new Error(msg('errors:checkinQr.bookingNotFound'));

  const bookingDate = new Date(bookingRows[0].start_time);
  const expiresAt = new Date(bookingDate);
  expiresAt.setHours(23, 59, 59, 999);

  const { rows } = await adminPool.query(
    `INSERT INTO apt_check_in_qr_codes (tenant_id, booking_id, code, code_type, expires_at)
     VALUES ($1, $2, $3, 'booking', $4)
     RETURNING *`,
    [tenantId, bookingId, code, expiresAt.toISOString()],
  );

  return rows[0];
}

/**
 * Generate a persistent QR code for a customer (no expiry).
 */
export async function generateCustomerQrCode(tenantId: string, customerId: string) {
  const code = generateCode('DSCC');

  const { rows } = await adminPool.query(
    `INSERT INTO apt_check_in_qr_codes (tenant_id, customer_id, code, code_type)
     VALUES ($1, $2, $3, 'customer')
     RETURNING *`,
    [tenantId, customerId, code],
  );

  return rows[0];
}

/**
 * Regenerate a customer QR code: deactivates the old one, creates a new one.
 */
export async function regenerateCustomerQrCode(tenantId: string, customerId: string) {
  // Deactivate existing codes
  await adminPool.query(
    `UPDATE apt_check_in_qr_codes SET is_active = false
     WHERE tenant_id = $1 AND customer_id = $2 AND code_type = 'customer' AND is_active = true`,
    [tenantId, customerId],
  );

  const newCode = await generateCustomerQrCode(tenantId, customerId);

  await logAudit({
    tenantId,
    action: 'checkin.qr_regenerated',
    resourceType: 'customer',
    resourceId: customerId,
    details: { new_code_id: newCode.id },
  });

  return newCode;
}

/**
 * Validate a QR code: checks is_active, not expired, returns the record with type info.
 */
export async function validateQrCode(code: string) {
  const { rows } = await adminPool.query(
    `SELECT * FROM apt_check_in_qr_codes
     WHERE code = $1 AND is_active = true
       AND (expires_at IS NULL OR expires_at > NOW())`,
    [code],
  );

  if (rows.length === 0) return null;
  return rows[0];
}

/**
 * Get existing active QR code for a booking, or generate one.
 */
export async function getBookingQrCode(tenantId: string, bookingId: string) {
  const { rows } = await adminPool.query(
    `SELECT * FROM apt_check_in_qr_codes
     WHERE tenant_id = $1 AND booking_id = $2 AND code_type = 'booking'
       AND is_active = true AND (expires_at IS NULL OR expires_at > NOW())
     LIMIT 1`,
    [tenantId, bookingId],
  );

  if (rows.length > 0) return rows[0];
  return generateBookingQrCode(tenantId, bookingId);
}

/**
 * Get existing active QR code for a customer, or generate one.
 */
export async function getCustomerQrCode(tenantId: string, customerId: string) {
  const { rows } = await adminPool.query(
    `SELECT * FROM apt_check_in_qr_codes
     WHERE tenant_id = $1 AND customer_id = $2 AND code_type = 'customer'
       AND is_active = true
     LIMIT 1`,
    [tenantId, customerId],
  );

  if (rows.length > 0) return rows[0];
  return generateCustomerQrCode(tenantId, customerId);
}

// ---------------------------------------------------------------------------
// Personal check-in link (spec 51: forms at self check-in)
// ---------------------------------------------------------------------------

/** A code used in a public link is long enough that it cannot be guessed (the short QR codes are not). */
const LINK_CODE_MIN_LENGTH = 21;

/** True for a code that is long enough to be used in a public link. */
export function isLinkCode(code: string): boolean {
  return typeof code === 'string' && code.length >= LINK_CODE_MIN_LENGTH && /^DSCI-[0-9a-f]+$/.test(code);
}

/**
 * The booking's personal check-in code for its link: a long random code (96 bits), valid until
 * 12 hours after the appointment starts, so a reminder sent a day ahead still works on the day.
 * An existing one is reused, so every email and "copy link" for a booking gives the same link.
 */
export async function getBookingLinkCode(tenantId: string, bookingId: string): Promise<string> {
  const { rows } = await adminPool.query(
    `SELECT code FROM apt_check_in_qr_codes
      WHERE tenant_id = $1 AND booking_id = $2 AND code_type = 'booking' AND is_active = true
        AND length(code) >= $3 AND (expires_at IS NULL OR expires_at > NOW())
      LIMIT 1`,
    [tenantId, bookingId, LINK_CODE_MIN_LENGTH],
  );
  if (rows[0]) return rows[0].code as string;

  const { rows: booking } = await adminPool.query(
    `SELECT b.start_time FROM apt_bookings b JOIN sys_businesses bus ON bus.id = b.business_id
      WHERE b.id = $1 AND bus.tenant_id = $2`,
    [bookingId, tenantId],
  );
  if (booking.length === 0) throw new Error(msg('errors:checkinQr.bookingNotFound'));
  const expiresAt = new Date(new Date(booking[0].start_time).getTime() + 12 * 60 * 60 * 1000);
  const code = `DSCI-${crypto.randomBytes(12).toString('hex')}`;
  await adminPool.query(
    `INSERT INTO apt_check_in_qr_codes (tenant_id, booking_id, code, code_type, expires_at)
     VALUES ($1, $2, $3, 'booking', $4)`,
    [tenantId, bookingId, code, expiresAt.toISOString()],
  );
  return code;
}

/**
 * An event registration's personal check-in code for its link (spec 51, gap 6, stage 5a), as for a
 * booking: long and random, valid until the event ends, reused for every email and "copy link".
 */
export async function getRegistrationLinkCode(tenantId: string, registrationId: string): Promise<string> {
  const { rows } = await adminPool.query(
    `SELECT code FROM apt_check_in_qr_codes
      WHERE tenant_id = $1 AND registration_id = $2 AND code_type = 'event_registration' AND is_active = true
        AND (expires_at IS NULL OR expires_at > NOW())
      LIMIT 1`,
    [tenantId, registrationId],
  );
  if (rows[0]) return rows[0].code as string;
  const { rows: reg } = await adminPool.query(
    `SELECT e.end_time FROM evt_registrations r JOIN evt_events e ON e.id = r.event_id
      WHERE r.id = $1 AND e.tenant_id = $2`,
    [registrationId, tenantId],
  );
  if (reg.length === 0) throw new Error(msg('errors:eventCheckin.registrationNotFound'));
  const code = `DSCI-${crypto.randomBytes(12).toString('hex')}`;
  await adminPool.query(
    `INSERT INTO apt_check_in_qr_codes (tenant_id, registration_id, code, code_type, expires_at)
     VALUES ($1, $2, $3, 'event_registration', $4)`,
    [tenantId, registrationId, code, new Date(reg[0].end_time).toISOString()],
  );
  return code;
}

/**
 * A waiting-list offer's personal link code (spec 51, gap 6, part 5b-2): long and random, valid only
 * while the offer is held; reused for the same offer, made anew for a later one.
 */
export async function getWaitlistOfferLinkCode(tenantId: string, waitlistId: string, expiresAt: string): Promise<string> {
  const { rows } = await adminPool.query(
    `SELECT code FROM apt_check_in_qr_codes
      WHERE tenant_id = $1 AND waitlist_id = $2 AND code_type = 'waitlist_offer' AND is_active = true AND expires_at = $3
      LIMIT 1`,
    [tenantId, waitlistId, expiresAt],
  );
  if (rows[0]) return rows[0].code as string;
  const code = `DSCI-${crypto.randomBytes(12).toString('hex')}`;
  await adminPool.query(
    `INSERT INTO apt_check_in_qr_codes (tenant_id, waitlist_id, code, code_type, expires_at)
     VALUES ($1, $2, $3, 'waitlist_offer', $4)`,
    [tenantId, waitlistId, code, expiresAt],
  );
  return code;
}

/** The address a person opens to accept a waiting-list offer. */
export function offerLinkUrl(code: string): string {
  const base = (process.env.CLIENT_URL || 'http://localhost:4000').replace(/\/$/, '');
  return `${base}/event-offer/${code}`;
}

/** The address a customer opens to check in from their phone. */
export function checkInLinkUrl(code: string): string {
  const base = (process.env.CLIENT_URL || 'http://localhost:4000').replace(/\/$/, '');
  return `${base}/check-in/${code}`;
}
