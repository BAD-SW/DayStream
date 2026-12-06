/**
 * Document-branding artifact catalog — the single source of truth for which
 * customer-facing documents a business can brand, and which placeholders each
 * document supports.
 *
 * Both client and server consume this: the client renders the artifact-type
 * dropdown and the clickable placeholder chips in the Templates editor, and the
 * server validates incoming template payloads and (later, in the resolver)
 * substitutes placeholders when rendering a real document.
 *
 * A placeholder token is written `{{token}}` inside a template field. The
 * resolver replaces it with the resolved value for a given artifact instance.
 * Keep tokens stable: once a business has saved a template referencing a token,
 * renaming it silently breaks their document.
 */

/** A single insertable placeholder for an artifact type. */
export interface DocumentPlaceholder {
  /** Token name without braces, e.g. `business_name` → inserted as `{{business_name}}`. */
  token: string;
  /** Short human label shown on the clickable chip. */
  label: string;
  /** One-line description shown on hover / in the chip's title. */
  description: string;
  /** Example resolved value, used for the live preview before a real document exists. */
  sample: string;
}

/** Which template fields a placeholder chip can be inserted into. */
export type DocumentFieldKey = 'subject' | 'body' | 'footer';

/**
 * The `{{details_table}}` token. Unlike scalar placeholders (which substitute a
 * string), this is a PLACEMENT MARKER: each renderer (on-screen, PDF) replaces it
 * with a natively-drawn line-item table at the position the user placed it.
 */
export const DETAILS_TABLE_TOKEN = 'details_table';

/** One row of a document's line-item (details) table. */
export interface DocumentTableRow {
  description: string;
  /** null: a line with no quantity, such as Tax or Tip (shown blank). */
  qty: number | null;
  /** Amount in minor units (cents). */
  amountCents: number;
}

/** The structured details table a renderer draws where `{{details_table}}` sits. */
export interface DocumentDetailsTable {
  rows: DocumentTableRow[];
  totalCents: number;
  currency: string;
}

/** A brandable customer-facing document type. */
export interface DocumentArtifactType {
  /**
   * Stable dotted key that matches the notification `type` string used across
   * the platform (e.g. `invoice.issued`, `payment.receipt`). This is what the
   * resolver keys off when deciding which business template to apply.
   */
  key: string;
  /** Human label for the artifact-type dropdown. */
  label: string;
  /** One-line description of when this document is sent. */
  description: string;
  /** Placeholders available to this artifact's templates. */
  placeholders: DocumentPlaceholder[];
}

/**
 * Placeholders common to every artifact — business identity and the recipient.
 * Spread into each artifact's list so the shared set stays consistent.
 */
const COMMON_PLACEHOLDERS: DocumentPlaceholder[] = [
  {
    token: 'business_name',
    label: 'Business Name',
    description: "The sending business's display name.",
    sample: 'Transcend Health',
  },
  {
    token: 'business_address',
    label: 'Business Address',
    description: "The business's postal address.",
    sample: '12 Carrer Gran, Barcelona',
  },
  {
    token: 'business_email',
    label: 'Business Email',
    description: "The business's contact email.",
    sample: 'hello@transcend.test',
  },
  {
    token: 'business_phone',
    label: 'Business Phone',
    description: "The business's contact phone number.",
    sample: '+34 600 000 000',
  },
  {
    token: 'customer_name',
    label: 'Customer Name',
    description: "The recipient customer's full name.",
    sample: 'Alex Rivera',
  },
  {
    token: 'customer_first_name',
    label: 'Customer First Name',
    description: "The recipient customer's first name, for a friendly greeting.",
    sample: 'Alex',
  },
  {
    token: 'customer_email',
    label: 'Customer Email',
    description: "The recipient customer's email.",
    sample: 'alex@example.com',
  },
];

/**
 * Appointment-specific placeholders, shared by every artifact about a booking
 * (confirmation, cancellation, reschedule). Kept in one place so the chips and
 * the resolver stay in lockstep across those templates.
 */
const APPOINTMENT_PLACEHOLDERS: DocumentPlaceholder[] = [
  {
    token: 'service_name',
    label: 'Service',
    description: 'The booked service (and variant, if any).',
    sample: 'Infrared Sauna — 60 min',
  },
  {
    token: 'appointment_date',
    label: 'Appointment Date',
    description: 'The date of the appointment.',
    sample: '24 Oct 2026',
  },
  {
    token: 'appointment_time',
    label: 'Appointment Time',
    description: 'The start time of the appointment.',
    sample: '2:30 PM',
  },
  {
    token: 'staff_name',
    label: 'Staff / Practitioner',
    description: 'Who the appointment is with (if assigned).',
    sample: 'Javier Ruiz',
  },
  {
    token: 'booking_reference',
    label: 'Booking Reference',
    description: 'The appointment reference code.',
    sample: 'BK-7K4M9Q',
  },
  {
    token: 'calendar_links',
    label: 'Add to Calendar',
    // Contract (implemented with the Appointment/email-engine build): placing this
    // chip is the single opt-in for calendar delivery. When {{calendar_links}} is
    // present in the body, the send path (1) renders the add-to-calendar links
    // (Google / Outlook / Apple-.ics) here AND (2) attaches the generated invite.ics
    // to the email. If the chip is absent, neither the links nor the attachment are
    // included.
    description: 'Add this to include "Add to calendar" links (Google, Outlook, Apple) in the email AND attach a calendar invite (.ics). Leave it out to send neither.',
    sample: 'Add to calendar: Google · Outlook · Apple',
  },
  {
    token: 'check_in_link',
    label: 'Check-in Link',
    description: 'Personal page where the customer checks in from their phone when they arrive and completes any forms.',
    sample: 'https://app.daystream.app/check-in/DSCI-4f9a7c21e0b3d58a6c91f02e',
  },
  {
    token: 'manage_link',
    label: 'Manage Link',
    description: 'URL where the customer can view, reschedule, or cancel the appointment.',
    sample: 'https://pay.daystream.app/appointments/BK-7K4M9Q',
  },
];

/** The personal check-in link of an event registration (spec 51, gap 6, part 5d). */
const EVENT_CHECK_IN_LINK: DocumentPlaceholder = {
  token: 'check_in_link',
  label: 'Check-in Link',
  description: 'Personal page where the customer checks in from their phone when they arrive (events with check-in).',
  sample: 'https://app.daystream.app/check-in/DSCI-4f9a7c21e0b3d58a6c91f02e',
};

/** Placeholders of the event registration emails (spec 51, gap 17). */
const EVENT_PLACEHOLDERS: DocumentPlaceholder[] = [
  { token: 'event_name', label: 'Event', description: 'The event the customer registered for.', sample: 'Breathwork Workshop' },
  { token: 'event_when', label: 'Event Date and Time', description: 'When the event is, in the business\'s time zone.', sample: 'Thursday 12 March 2026, 18:00–20:00' },
  { token: 'event_location', label: 'Event Location', description: 'Where the event is held.', sample: 'Studio 2' },
  { token: 'event_fee', label: 'Registration Fee', description: 'The registration fee and how many people it is paid for.', sample: '€20.00 × 2' },
  { token: 'booking_reference', label: 'Booking Reference', description: 'The registration reference.', sample: 'EVR-2026-0042' },
];

/**
 * The brandable artifact types. We ship the framework proven end-to-end with
 * Invoice; the remaining types are registered here so adding them later is a
 * catalog edit, not a code change.
 */
export const DOCUMENT_ARTIFACT_TYPES: DocumentArtifactType[] = [
  {
    key: 'booking.confirmation',
    label: 'Appointment',
    description: 'Sent when a customer books an appointment (self-service or in person).',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...APPOINTMENT_PLACEHOLDERS,
    ],
  },
  {
    key: 'booking.reminder',
    label: 'Appointment Reminder',
    description: 'Sent automatically before an appointment (24 and 2 hours before, unless the business chose other times). Without a template, a plain reminder with the check-in link is sent.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...APPOINTMENT_PLACEHOLDERS,
      {
        token: 'reminder_lead',
        label: 'Time Until Appointment',
        description: 'How long until the appointment, for example "24 hours" or "2 hours". Write the words around it yourself, such as "Your appointment is in {{reminder_lead}}".',
        sample: '24 hours',
      },
    ],
  },
  {
    key: 'invoice.issued',
    label: 'Adjustment',
    description: 'A customer adjustment — an invoice (debit) or a credit note (credit).',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      {
        token: 'adjustment_number',
        label: 'Adjustment Number',
        description: 'The adjustment reference number (e.g. credit note CN-1001 or debit note DN-1001).',
        sample: 'CN-1001',
      },
      {
        token: 'adjustment_date',
        label: 'Adjustment Date',
        description: 'The date the adjustment was issued.',
        sample: '15 Oct 2026',
      },
      {
        token: 'amount_due',
        label: 'Amount Due',
        description: 'The total amount payable, formatted in the business currency.',
        sample: '€120.00',
      },
      {
        token: 'details_table',
        label: 'Details Table',
        description: 'A line-item table (Description, Qty, Amount) with a total. Expands where you place it.',
        sample: '[line-item table]',
      },
    ],
  },
  {
    key: 'payment.receipt',
    label: 'Payment Receipt',
    description: 'Sent after a payment is successfully taken.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      {
        token: 'receipt_number',
        label: 'Receipt Number',
        description: 'The receipt reference number.',
        sample: 'RCP-2026-00117',
      },
      {
        token: 'payment_date',
        label: 'Payment Date',
        description: 'The date the payment was taken.',
        sample: '15 Oct 2026',
      },
      {
        token: 'amount_paid',
        label: 'Amount Paid',
        description: 'The amount paid, formatted in the business currency.',
        sample: '€120.00',
      },
      {
        token: 'payment_method',
        label: 'Payment Method',
        description: 'How the payment was made (e.g. card ending 4242).',
        sample: 'Visa ending 4242',
      },
      {
        token: 'details_table',
        label: 'Details Table',
        description: 'A line-item table (Description, Qty, Amount) with a total. Expands where you place it.',
        sample: '[line-item table]',
      },
    ],
  },
  {
    key: 'payment.refund_confirmation',
    label: 'Refund Confirmation',
    description: 'Confirms to the customer that a refund has been processed.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      {
        token: 'refund_amount',
        label: 'Refund Amount',
        description: 'The refunded amount, formatted in the business currency.',
        sample: '€120.00',
      },
      {
        token: 'refund_date',
        label: 'Refund Date',
        description: 'The date the refund was processed.',
        sample: '16 Oct 2026',
      },
      {
        token: 'payment_method',
        label: 'Payment Method',
        description: 'Where the refund was sent (e.g. card ending 4242).',
        sample: 'Visa ending 4242',
      },
      {
        token: 'original_payment_date',
        label: 'Original Payment Date',
        description: 'The date of the payment being refunded.',
        sample: '15 Oct 2026',
      },
      {
        token: 'reference_number',
        label: 'Reference Number',
        description: 'The refund transaction reference.',
        sample: 'RFN-2026-00042',
      },
    ],
  },
  {
    key: 'payment.dunning',
    label: 'Failed Payment',
    description: 'Sent when an automatic payment fails and will be retried.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      {
        token: 'amount_due',
        label: 'Amount Due',
        description: 'The outstanding amount, formatted in the business currency.',
        sample: '€59.00',
      },
      {
        token: 'failure_reason',
        label: 'Failure Reason',
        description: 'Why the payment failed (e.g. card declined).',
        sample: 'Card declined',
      },
      {
        token: 'retry_date',
        label: 'Retry Date',
        description: 'When the next automatic retry will happen.',
        sample: '19 Oct 2026',
      },
      {
        token: 'update_payment_link',
        label: 'Update Payment Link',
        description: 'URL where the customer can update their payment method.',
        sample: 'https://pay.daystream.app/update/abc123',
      },
    ],
  },
  {
    key: 'membership.renewal_reminder',
    label: 'Renewal Reminder',
    description: 'Reminds a customer that their membership is about to renew.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      {
        token: 'membership_name',
        label: 'Membership Name',
        description: 'The name of the membership plan.',
        sample: 'Unlimited Monthly',
      },
      {
        token: 'renewal_date',
        label: 'Renewal Date',
        description: 'When the membership will renew.',
        sample: '1 Nov 2026',
      },
      {
        token: 'renewal_amount',
        label: 'Renewal Amount',
        description: 'The amount that will be charged on renewal.',
        sample: '€89.00',
      },
      {
        token: 'payment_method',
        label: 'Payment Method',
        description: 'The card/method that will be charged.',
        sample: 'Visa ending 4242',
      },
      {
        token: 'manage_link',
        label: 'Manage Link',
        description: 'URL where the customer can manage their membership.',
        sample: 'https://pay.daystream.app/membership/abc123',
      },
    ],
  },
  {
    key: 'gift_card.issued',
    label: 'Gift Card',
    description: 'Sent to the recipient when a gift card is issued.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      {
        token: 'gift_card_code',
        label: 'Gift Card Code',
        description: 'The redeemable gift card code.',
        sample: 'GC-7K4M-9QP2',
      },
      {
        token: 'gift_card_amount',
        label: 'Gift Card Amount',
        description: 'The value of the gift card, formatted in the business currency.',
        sample: '€50.00',
      },
      {
        token: 'recipient_name',
        label: 'Recipient Name',
        description: 'The name of the gift card recipient.',
        sample: 'Jordan Lee',
      },
      {
        token: 'sender_name',
        label: 'Sender Name',
        description: 'Who the gift card is from.',
        sample: 'Alex Rivera',
      },
      {
        token: 'expiry_date',
        label: 'Expiry Date',
        description: 'When the gift card expires (if applicable).',
        sample: '15 Oct 2027',
      },
      {
        token: 'redeem_link',
        label: 'Redeem Link',
        description: 'URL where the recipient can redeem the gift card.',
        sample: 'https://pay.daystream.app/gift/GC-7K4M-9QP2',
      },
    ],
  },
  {
    // Spec 51, gap 7: emailed to the vendor from the purchase order page (Email to vendor).
    // The recipient is the vendor, so the customer placeholders are left out.
    key: 'purchase_order.sent',
    label: 'Purchase Order',
    description: 'Emailed to a vendor when a purchase order is sent from Accounting > Purchase Orders.',
    placeholders: [
      ...COMMON_PLACEHOLDERS.filter((p) => p.token.startsWith('business_')),
      {
        token: 'vendor_name',
        label: 'Vendor Name',
        description: 'The vendor the order is placed with.',
        sample: 'Palma Plumbing',
      },
      {
        token: 'vendor_contact_name',
        label: 'Vendor Contact',
        description: "The vendor's contact person (blank when none is set).",
        sample: 'Pablo Pipefitter',
      },
      {
        token: 'po_number',
        label: 'PO Number',
        description: 'The purchase order number.',
        sample: 'PO-0007',
      },
      {
        token: 'po_date',
        label: 'Order Date',
        description: 'The date the purchase order is sent.',
        sample: '18 Nov 2026',
      },
      {
        token: 'expected_date',
        label: 'Expected Date',
        description: 'When the delivery is expected (blank when not set).',
        sample: '25 Nov 2026',
      },
      {
        token: 'deliver_to',
        label: 'Deliver To',
        description: 'The location the order is delivered to.',
        sample: 'Transcend Health',
      },
      {
        token: 'deliver_to_address',
        label: 'Delivery Address',
        description: "The delivery location's address.",
        sample: '12 Carrer Gran, Barcelona',
      },
      {
        token: 'po_total',
        label: 'Order Total',
        description: 'The total of the order at the unit costs on it, formatted in the business currency.',
        sample: '€149.50',
      },
      {
        token: 'po_note',
        label: 'Note for the Vendor',
        description: 'The note written on the purchase order (blank when none).',
        sample: 'Please deliver before noon.',
      },
      {
        token: 'details_table',
        label: 'Details Table',
        description: 'A table of the products ordered (Description with unit cost, Qty, Amount) with a total. Expands where you place it.',
        sample: '[line-item table]',
      },
    ],
  },
  // ---- Planned document types (shown in the dropdown; "Coming Soon" in the label) ----
  {
    key: 'booking.cancellation',
    label: 'Cancellation',
    description: 'Sent when an appointment is cancelled.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...APPOINTMENT_PLACEHOLDERS,
      {
        token: 'reason',
        label: 'Cancellation Reason',
        description: 'Why the appointment was cancelled.',
        sample: 'Cancelled by customer',
      },
    ],
  },
  {
    key: 'customer.document',
    label: 'New Customer',
    description: 'Sent to new customers that have an email address.',
    placeholders: [...COMMON_PLACEHOLDERS],
  },
  // ---- Emails that were sent as plain text only (spec 51, gap 17, criterion 5) ----
  {
    key: 'booking.reschedule',
    label: 'Appointment Rescheduled',
    description: 'Sent when an appointment is moved to another day or time.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...APPOINTMENT_PLACEHOLDERS,
      { token: 'previous_date', label: 'Previous Date', description: 'The day the appointment was on before it moved.', sample: 'Mar 12, 2026' },
      { token: 'previous_time', label: 'Previous Time', description: 'The time the appointment was at before it moved.', sample: '10:00 AM' },
    ],
  },
  {
    key: 'event.registration_confirmed',
    label: 'Event Registration',
    description: 'Sent when a customer is registered for an event (paid, or free).',
    placeholders: [...COMMON_PLACEHOLDERS, ...EVENT_PLACEHOLDERS, EVENT_CHECK_IN_LINK],
  },
  {
    key: 'event.registration_reserved',
    label: 'Event Place Reserved',
    description: 'Sent when a place at an event is reserved, to be paid at reception.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...EVENT_PLACEHOLDERS,
      EVENT_CHECK_IN_LINK,
      { token: 'event_payment_note', label: 'Amount to Pay', description: 'What is left to pay at reception, as a sentence.', sample: 'To pay at reception: €30.00' },
    ],
  },
  {
    key: 'event.registration_cancelled',
    label: 'Event Registration Cancelled',
    description: 'Sent when an event registration is cancelled.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...EVENT_PLACEHOLDERS,
      { token: 'event_refund_note', label: 'Refund', description: 'What is refunded and how, as a sentence (empty when nothing is refunded).', sample: '€30.00 will be refunded to your card' },
    ],
  },
  // A reminder before the event, and a message from staff (spec 51, gap 6, part 5d).
  {
    key: 'event.reminder',
    label: 'Event Reminder',
    description: "Sent before an event at the business's Appointment reminders times, to the people registered.",
    placeholders: [...COMMON_PLACEHOLDERS, ...EVENT_PLACEHOLDERS, EVENT_CHECK_IN_LINK],
  },
  {
    key: 'event.message',
    label: 'Event Message',
    description: 'A message staff send to the people registered for an event, such as a change of date, time or place.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...EVENT_PLACEHOLDERS.filter((p) => p.token !== 'booking_reference' && p.token !== 'event_fee'),
      { token: 'message_subject', label: 'Message Subject', description: 'The subject staff wrote.', sample: 'The workshop moves to Studio 2' },
      { token: 'message_body', label: 'Message', description: 'The message staff wrote.', sample: 'Our Thursday workshop now starts at 19:00 in Studio 2.' },
    ],
  },
  // The waiting list of an event (spec 51, gap 6, part 5b-2).
  {
    key: 'event.waitlist_joined',
    label: 'Event Waiting List Joined',
    description: 'Sent when a customer is put on the waiting list of a full event: they are waiting, not registered.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...EVENT_PLACEHOLDERS.filter((p) => p.token !== 'booking_reference' && p.token !== 'event_fee'),
      { token: 'waitlist_position', label: 'Place in Line', description: 'Their place on the waiting list.', sample: '3' },
    ],
  },
  {
    key: 'event.waitlist_offer',
    label: 'Event Waiting-List Offer',
    description: 'Sent when a place comes free on a paid event and is held for the next person on the waiting list.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...EVENT_PLACEHOLDERS.filter((p) => p.token !== 'booking_reference'),
      { token: 'offer_held_until', label: 'Held Until', description: 'Until when the place is held for them.', sample: 'Thursday 12 March, 14:00' },
      { token: 'offer_link', label: 'Accept Link', description: 'Personal page where they accept the place (or give it to the next person), without logging in.', sample: 'https://app.daystream.app/event-offer/DSCI-4f9a7c21e0b3d58a6c91f02e' },
    ],
  },
  {
    key: 'event.waitlist_closed',
    label: 'Event Waiting List Closed',
    description: 'Sent when an event starts to the people still on its waiting list: no place came free.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      ...EVENT_PLACEHOLDERS.filter((p) => p.token !== 'booking_reference' && p.token !== 'event_fee'),
    ],
  },
  {
    key: 'customer.task_reminder',
    label: 'Task Reminder',
    description: 'Sent to a customer when staff set a task with a reminder for them.',
    placeholders: [
      ...COMMON_PLACEHOLDERS,
      { token: 'task_title', label: 'Task', description: 'What the task is.', sample: 'Bring your blood test results' },
      { token: 'task_details', label: 'Task Details', description: 'More about the task, when staff added any.', sample: 'Results from the last three months, please.' },
      { token: 'task_due_date', label: 'Due Date', description: 'When the task is due.', sample: 'Mar 12, 2026, 10:00 AM' },
    ],
  },
  {
    key: 'marketing.email',
    label: 'Marketing Email (Coming Soon)',
    description: 'A marketing message to customers (delivered through the marketing pipeline).',
    placeholders: [...COMMON_PLACEHOLDERS],
  },
];

/** Look up an artifact type by its dotted key. */
export function getArtifactType(key: string): DocumentArtifactType | undefined {
  return DOCUMENT_ARTIFACT_TYPES.find((a) => a.key === key);
}

/** Returns true if the given dotted key is a known brandable artifact type. */
export function isKnownArtifactType(key: string): boolean {
  return DOCUMENT_ARTIFACT_TYPES.some((a) => a.key === key);
}
