import { adminPool } from '../db/pool';
import { formatCurrency, DETAILS_TABLE_TOKEN } from '@daystream/shared';
import { getArtifactType, isKnownArtifactType, DEFAULT_LANGUAGE, languageLocale } from '@daystream/shared';
import { msgIn, hasMessage } from '../i18n';
import type { DocumentDetailsTable } from '@daystream/shared';
import { listTemplates, DocumentBrandingTemplate } from './document-branding.service';

/**
 * Document branding RESOLVER + RENDER layer (spec 10, task 6.2 / Requirement C12).
 *
 * Two responsibilities, kept separate from the CRUD surface
 * (document-branding.service.ts):
 *
 *   1. SELECT — given a business, an artifact/notification type, and optional
 *      language, pick the applicable template from the candidate rows. Falls back
 *      to a language-agnostic active template, then to a platform default when the
 *      business has no template at all.
 *
 *   2. RENDER — substitute {{placeholder}} tokens with real values (money
 *      formatted via the shared currency helper), then assemble a branded HTML
 *      email (logo + primary/secondary colors + subject + body + footer with a
 *      safe clickable link). The body is already stored as a sanitized HTML
 *      subset by the editor; we treat it as trusted-but-constrained here.
 *
 * Isolation follows Section C convention: adminPool, scoped by business_id.
 */

/**
 * Some notification types aren't 1:1 with artifact catalog keys. Map them to the
 * catalog key whose branding should apply. Anything not listed is used as-is.
 */
const TYPE_ALIASES: Record<string, string> = {
  // A paid-invoice receipt is branded as a Receipt.
  'invoice.paid': 'payment.receipt',
};

/** Resolve a notification type to its branding artifact key. */
export function resolveArtifactKey(notificationType: string): string {
  return TYPE_ALIASES[notificationType] ?? notificationType;
}

/**
 * From a list of active templates, the one for a recipient's language (Phase 44, requirement 5): the
 * template in that language, else the English one, else one with no language set; null when none of
 * them fits (a template in another language is never sent).
 */
export function pickTemplateForLanguage<T extends { language?: string | null }>(templates: T[], language?: string | null): T | null {
  const lang = (language || DEFAULT_LANGUAGE).toLowerCase();
  const of = (t: T) => (t.language ?? '').toLowerCase();
  return templates.find((t) => of(t) === lang)
    ?? templates.find((t) => of(t) === DEFAULT_LANGUAGE)
    ?? templates.find((t) => !t.language)
    ?? null;
}

/**
 * Pick the applicable template for a business + artifact type and the recipient's language:
 *   1. the business's active template in that language
 *   2. the business's active English template, or one with no language set
 *   3. the platform's active system template in that language (spec 51, gap 17)
 *   4. the platform's active English system template, or one with no language set
 * Returns null when none fits — callers then send the built-in email in the recipient's language.
 */
export async function selectTemplate(
  businessId: string,
  notificationType: string,
  language?: string | null,
): Promise<DocumentBrandingTemplate | null> {
  const artifactKey = resolveArtifactKey(notificationType);
  if (!isKnownArtifactType(artifactKey)) return null;

  const own = pickTemplateForLanguage((await listTemplates(businessId, artifactKey)).filter((t) => t.isActive), language);
  if (own) return own;
  const { activeSystemTemplate } = await import('./system-document-templates.service');
  return activeSystemTemplate(artifactKey, language);
}

/** Business identity + locale, used as placeholder fallbacks and for formatting. */
interface BusinessIdentity {
  name: string;
  address: string | null;
  email: string | null;
  phone: string | null;
  currency: string;
  locale: string;
  /** The business's time zone (IANA), for dates and times. */
  timeZone?: string;
  /** The recipient's language, for built-in words (Phase 44). */
  language?: string | null;
}

async function getBusinessIdentity(businessId: string): Promise<BusinessIdentity> {
  const { rows } = await adminPool.query(
    `SELECT name, address, email, phone, currency, default_language, timezone
       FROM sys_businesses WHERE id = $1`,
    [businessId],
  );
  const r = rows[0] ?? {};
  return {
    name: r.name ?? '',
    address: r.address ?? null,
    email: r.email ?? null,
    phone: r.phone ?? null,
    currency: r.currency ?? process.env.PLATFORM_CURRENCY ?? 'EUR',
    locale: localeFor(r.default_language),
    timeZone: r.timezone || undefined,
  };
}

/** The identity with the recipient's language's format (Phase 44): dates and amounts as the reader writes them. */
function forLanguage(identity: BusinessIdentity, language?: string | null): BusinessIdentity {
  return language ? { ...identity, locale: languageLocale(language), language } : identity;
}

/** Map a stored language tag to an Intl locale, defaulting sensibly. */
function localeFor(language?: string | null): string {
  if (!language) return 'en-US';
  // Stored tags are short (en, es, ...); Intl accepts them directly.
  return language;
}

/**
 * A date-ish value → a readable date string; passes through non-dates unchanged.
 *
 * Date-only strings (YYYY-MM-DD) are parsed as LOCAL dates, not UTC. `new Date('2026-10-29')`
 * is interpreted as UTC midnight, which in any timezone behind UTC renders as the
 * previous day — so we construct the date from its parts to keep it stable.
 */
function fmtDate(value: unknown, locale: string, timeZone?: string): string {
  if (value == null || value === '') return '';
  const raw = String(value);
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const d = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  // A date-only value is that day already; a moment is shown on the business's day (its time zone).
  return d.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', ...(dateOnly || !timeZone ? {} : { timeZone }) });
}

/** Format the time-of-day from an ISO timestamp (for appointment_time). */
function fmtTime(value: unknown, locale: string, timeZone?: string): string {
  if (value == null || value === '') return '';
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value);
  // In the business's time zone (it used to be the server's; found with spec 51 gap 17).
  return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
}

/**
 * Build the flat token→string map the renderer substitutes. This is the single
 * place that knows how raw queued `data` (with *_cents integers and ISO dates)
 * becomes catalog placeholder tokens. Business-identity tokens fall back to
 * sys_businesses when the queued data / branding doesn't override them.
 */
export function buildTokenMap(
  data: Record<string, unknown>,
  identity: BusinessIdentity,
): Record<string, string> {
  const currency = typeof data.currency === 'string' ? data.currency : identity.currency;
  const locale = identity.locale;
  const timeZone = identity.timeZone;

  const money = (cents: unknown): string =>
    typeof cents === 'number' ? formatCurrency(cents, currency, locale) : '';

  const str = (v: unknown): string => (v == null ? '' : String(v));

  // Derive a first name from a full "customer_name" when not given explicitly.
  const customerName = str(data.customer_name);
  const customerFirst = str(data.customer_first_name) || customerName.split(' ')[0] || '';

  const map: Record<string, string> = {
    // Business identity (queued data may override; otherwise sys_businesses).
    business_name: str(data.business_name) || identity.name,
    business_address: str(data.business_address) || str(identity.address),
    business_email: str(data.business_email) || str(identity.email),
    business_phone: str(data.business_phone) || str(identity.phone),
    // Recipient.
    customer_name: customerName,
    customer_first_name: customerFirst,
    customer_email: str(data.customer_email),
    // Common money/date/reference fields across artifacts (formatted).
    amount_due: money(data.total_cents ?? data.amount_due_cents ?? data.amount_cents),
    amount_paid: money(data.amount_cents ?? data.amount_paid_cents),
    credit_amount: money(data.credit_amount_cents ?? data.amount_cents),
    refund_amount: money(data.refund_amount_cents ?? data.amount_cents),
    renewal_amount: money(data.renewal_amount_cents ?? data.amount_cents),
    gift_card_amount: money(data.gift_card_amount_cents ?? data.amount_cents),
    // The Adjustment template's number/date. The current tokens are
    // `adjustment_number`/`adjustment_date`; `invoice_number`/`invoice_date` are
    // kept as legacy aliases so templates saved before the rename still resolve
    // (they'd otherwise render blank). Both read the same data-bag keys.
    adjustment_number: str(data.adjustment_number ?? data.invoice_number),
    invoice_number: str(data.adjustment_number ?? data.invoice_number),
    adjustment_date: fmtDate(data.adjustment_date ?? data.invoice_date ?? data.issue_date, locale, timeZone),
    invoice_date: fmtDate(data.adjustment_date ?? data.invoice_date ?? data.issue_date, locale, timeZone),
    receipt_number: str(data.receipt_number ?? data.reference_number),
    credit_note_number: str(data.credit_note_number),
    reference_number: str(data.reference_number),
    original_invoice_number: str(data.original_invoice_number),
    credit_note_date: fmtDate(data.credit_note_date, locale, timeZone),
    due_date: fmtDate(data.due_date, locale, timeZone),
    payment_date: fmtDate(data.payment_date, locale, timeZone),
    refund_date: fmtDate(data.refund_date, locale, timeZone),
    original_payment_date: fmtDate(data.original_payment_date, locale, timeZone),
    retry_date: fmtDate(data.retry_date, locale, timeZone),
    renewal_date: fmtDate(data.renewal_date, locale, timeZone),
    expiry_date: fmtDate(data.expiry_date, locale, timeZone),
    payment_method: str(data.payment_method ?? data.method),
    failure_reason: str(data.failure_reason),
    reason: str(data.reason),
    membership_name: str(data.membership_name),
    gift_card_code: str(data.gift_card_code),
    recipient_name: str(data.recipient_name),
    sender_name: str(data.sender_name),
    // Appointment template (booking.confirmation). Date/time derive from
    // start_time; service/staff/reference pass through from the booking data bag.
    service_name: str(data.service_name),
    staff_name: str(data.staff_name),
    booking_reference: str(data.booking_reference),
    appointment_date: fmtDate(data.appointment_date ?? data.start_time, locale, timeZone),
    appointment_time: fmtTime(data.appointment_time ?? data.start_time, locale, timeZone),
    // Links (pass through; validated at save time).
    payment_link: str(data.payment_link),
    update_payment_link: str(data.update_payment_link),
    manage_link: str(data.manage_link),
    // The customer's personal page to check in from their phone and complete forms.
    check_in_link: str(data.check_in_link),
    // Reminders: how long until the appointment (the reminder's lead time, in hours).
    reminder_lead: typeof data.hours_before === 'number' && data.hours_before > 0
      ? msgIn(identity.language, 'email:hours', { count: data.hours_before }) : '',
    redeem_link: str(data.redeem_link),
    // Purchase order (purchase_order.sent, spec 51 gap 7): the recipient is the vendor.
    vendor_name: str(data.vendor_name),
    vendor_contact_name: str(data.vendor_contact_name),
    po_number: str(data.po_number),
    po_date: fmtDate(data.po_date, locale, timeZone),
    expected_date: fmtDate(data.expected_date, locale, timeZone),
    deliver_to: str(data.deliver_to),
    deliver_to_address: str(data.deliver_to_address),
    po_total: money(data.po_total_cents),
    po_note: str(data.po_note),
    // Add-to-calendar block (links + .ics attachment) — not generated yet;
    // resolves empty until the calendar/portal work lands.
    calendar_links: str(data.calendar_links),
    // Appointment rescheduled (spec 51, gap 17): where it was before.
    previous_date: fmtDate(data.old_start_time, locale, timeZone),
    previous_time: fmtTime(data.old_start_time, locale, timeZone),
    // Event registration emails: already written in the hosting business's time zone.
    event_name: str(data.event_title),
    event_when: str(data.when_text),
    event_location: str(data.location),
    event_fee: str(data.fee_text),
    event_payment_note: str(data.amount_text),
    event_refund_note: str(data.refund_text),
    // The waiting list (spec 51, gap 6, part 5b-2).
    waitlist_position: str(data.waitlist_position),
    offer_held_until: str(data.until_text),
    offer_link: str(data.offer_link),
    // A message staff send to the people registered (spec 51, gap 6, part 5d); written into the body as text.
    message_subject: str(data.message_subject),
    message_body: str(data.message_body),
    // Task reminder.
    task_title: str(data.task_title),
    task_details: str(data.task_description),
    task_due_date: data.due_at ? `${fmtDate(data.due_at, locale, timeZone)}, ${fmtTime(data.due_at, locale, timeZone)}` : '',
  };
  return map;
}

/**
 * Build the token map for a business from a data bag, doing the identity lookup
 * internally. Shared entry point so email (resolver) and PDF (invoice renderer)
 * fill placeholders identically.
 */
export async function buildTokensForBusiness(
  businessId: string,
  data: Record<string, unknown>,
  language?: string | null,
): Promise<Record<string, string>> {
  const identity = forLanguage(await getBusinessIdentity(businessId), language);
  return buildTokenMap(data, identity);
}

/** The established {{token}} substitution (tolerates inner whitespace). */
export function substitute(text: string | null | undefined, tokens: Record<string, string>): string {
  if (!text) return '';
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, key: string) => {
    // The details-table token is a placement marker, not a text value — leave it
    // literal so the renderers can split the body on it and draw the table there.
    if (key === DETAILS_TABLE_TOKEN) return `{{${DETAILS_TABLE_TOKEN}}}`;
    return Object.prototype.hasOwnProperty.call(tokens, key) ? tokens[key] : '';
  });
}

/** Link placeholders whose value is a web address; in an email body they become clickable links. */
const LINK_TOKENS = new Set(['check_in_link', 'manage_link', 'payment_link', 'update_payment_link', 'redeem_link', 'offer_link']);
/** Placeholders holding what staff typed; escaped in an email body. */
const TEXT_TOKENS = new Set(['message_subject', 'message_body']);

/**
 * Like substitute, for an email body (HTML): a link placeholder written as plain text becomes a clickable
 * link showing the address. If the author put it inside an attribute (for example href="{{check_in_link}}"),
 * it stays the plain address so their own markup keeps working.
 */
export function substituteBodyHtml(text: string | null | undefined, tokens: Record<string, string>): string {
  if (!text) return '';
  // A line that only gives the check-in link goes when there is none (an event without check-in), with the empty line after it.
  if (!tokens.check_in_link) {
    text = text.replace(/<(div|p)>(?:(?!<\/?(?:div|p)\b)[\s\S])*\{\{\s*check_in_link\s*\}\}(?:(?!<\/?(?:div|p)\b)[\s\S])*<\/\1>(?:<div><br\s*\/?><\/div>)?/gi, '');
  }
  const source = text;
  return source.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, key: string, offset: number) => {
    if (key === DETAILS_TABLE_TOKEN) return `{{${DETAILS_TABLE_TOKEN}}}`;
    const value = Object.prototype.hasOwnProperty.call(tokens, key) ? tokens[key] : '';
    // What staff wrote is text: shown as written, line breaks kept.
    if (TEXT_TOKENS.has(key)) return escapeHtml(value).replace(/\r?\n/g, '<br>');
    if (!LINK_TOKENS.has(key) || !/^https?:\/\//i.test(value)) return value;
    const before = source.slice(0, offset);
    const insideAttribute = /=\s*["']$/.test(before.slice(-12));
    // Already inside a link the author wrote: leave the address as plain text.
    const insideLink = before.toLowerCase().lastIndexOf('<a ') > before.toLowerCase().lastIndexOf('</a>');
    return insideAttribute || insideLink ? value : `<a href="${escapeHtml(value)}">${escapeHtml(value)}</a>`;
  });
}

/** Escape a string for safe interpolation into HTML text/attribute context. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only allow http(s) URLs through to an href; anything else becomes empty. */
function safeUrl(url: string): string {
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

export interface RenderedDocument {
  subject: string;
  /** Full HTML email document. */
  html: string;
  /** Plain-text fallback for email clients without HTML. */
  text: string;
  /** Sender identity for the transport, when branded. */
  senderName: string | null;
  replyTo: string | null;
}

/**
 * The resolved, placeholder-filled document FIELDS for on-screen rendering
 * (the order receipt page and, by the same contract, the editor preview). Lets
 * the client render the identical branded document without re-implementing the
 * resolver — one source of truth for how a document looks.
 */
export interface ResolvedDocumentFields {
  primaryColor: string;
  secondaryColor: string;
  logoUrl: string | null;
  businessName: string;
  subject: string;
  /**
   * Sanitized body HTML with scalar placeholders filled. The `{{details_table}}`
   * token is left as a literal marker in place; renderers split the body on it and
   * draw `detailsTable` natively at that position.
   */
  bodyHtml: string;
  footerText: string;
  footerLinkText: string;
  footerLinkUrl: string;
  /** The line-item table to draw where `{{details_table}}` appears (null = none). */
  detailsTable: DocumentDetailsTable | null;
}

/**
 * Resolve the applicable template for an artifact + business and fill its
 * placeholders from `data`, returning structured fields for on-screen display.
 * `detailsTable` is passed through untouched for the renderers to draw where the
 * `{{details_table}}` token sits.
 */
export async function resolveDocumentFields(
  businessId: string,
  notificationType: string,
  data: Record<string, unknown>,
  language?: string | null,
  detailsTable: DocumentDetailsTable | null = null,
): Promise<ResolvedDocumentFields> {
  const identity = forLanguage(await getBusinessIdentity(businessId), language);
  const tokens = buildTokenMap(data, identity);
  const template = await selectTemplate(businessId, notificationType, language);
  return {
    primaryColor: template?.colorPrimary || '#1A1A1A',
    secondaryColor: template?.colorSecondary || '#C9A96E',
    logoUrl: safeUrl(template?.logoUrl || '') || null,
    businessName: tokens.business_name || identity.name,
    subject: substitute(template?.subjectTemplate, tokens),
    bodyHtml: substitute(template?.bodyTemplate, tokens),
    footerText: substitute(template?.footerText, tokens),
    footerLinkText: substitute(template?.footerLinkText, tokens),
    footerLinkUrl: safeUrl(substitute(template?.footerLinkUrl, tokens)),
    detailsTable,
  };
}

/**
 * Render a resolved template (or a platform default when template is null) into
 * a branded HTML email for a given data bag.
 */
export async function renderDocument(
  businessId: string,
  notificationType: string,
  data: Record<string, unknown>,
  template: DocumentBrandingTemplate | null,
  language?: string | null,
  detailsTable: DocumentDetailsTable | null = null,
): Promise<RenderedDocument> {
  const identity = forLanguage(await getBusinessIdentity(businessId), language);
  const tokens = buildTokenMap(data, identity);

  const primary = template?.colorPrimary || '#1A1A1A';
  const secondary = template?.colorSecondary || '#C9A96E';
  const logoUrl = safeUrl(template?.logoUrl || '');

  // Subject: branded template if present, else a sensible default per artifact.
  const artifact = getArtifactType(resolveArtifactKey(notificationType));
  const typeKey = resolveArtifactKey(notificationType);
  // The document type's name in the recipient's language (the shared English name when it has none).
  const typeName = artifact && hasMessage(`email:types.${typeKey}`) ? msgIn(language, `email:types.${typeKey}`) : artifact?.label;
  const defaultSubject = typeName ? `${identity.name} — ${typeName}` : identity.name;
  const subject = template?.subjectTemplate
    ? substitute(template.subjectTemplate, tokens)
    : defaultSubject;

  // Body: branded HTML (already a sanitized subset), else a minimal default.
  const bodyWithMarker = template?.bodyTemplate
    ? substituteBodyHtml(template.bodyTemplate, tokens)
    : `<p>${escapeHtml(tokens.customer_first_name ? msgIn(language, 'email:greeting', { name: tokens.customer_first_name }) : msgIn(language, 'email:greetingNoName'))}</p>`;

  // The {{details_table}} token is a placement MARKER left literal by substitute.
  // Draw the native line-item table where it sits (or remove the marker cleanly
  // when there's no table), matching the on-screen/PDF renderers.
  const detailsMarker = `{{${DETAILS_TABLE_TOKEN}}}`;
  const tableHtml = detailsTable ? renderDetailsTableHtml(detailsTable, secondary, identity, language) : '';
  const bodyHtml = bodyWithMarker.split(detailsMarker).join(tableHtml);

  // Footer text + optional safe clickable link.
  const footerText = substitute(template?.footerText, tokens);
  const footerLinkText = substitute(template?.footerLinkText, tokens);
  const footerLinkUrl = safeUrl(substitute(template?.footerLinkUrl, tokens));
  const footerLinkHtml = footerLinkText && footerLinkUrl
    ? `<a href="${escapeHtml(footerLinkUrl)}" style="color:${escapeHtml(secondary)};font-weight:600;">${escapeHtml(footerLinkText)}</a>`
    : '';

  const headerInner = logoUrl
    ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(identity.name)}" style="max-height:48px;max-width:220px;" />`
    : `<span style="color:#ffffff;font-size:20px;font-weight:600;">${escapeHtml(tokens.business_name)}</span>`;

  const footerInner = (footerText || footerLinkHtml)
    ? `<div style="margin-top:24px;padding-top:12px;border-top:2px solid ${escapeHtml(secondary)};font-size:12px;color:#666666;">
         ${footerText ? escapeHtml(footerText) : ''}${footerText && footerLinkHtml ? ' ' : ''}${footerLinkHtml}
       </div>`
    : '';

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:'Inter',Arial,sans-serif;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;">
    <div style="background:${escapeHtml(primary)};padding:20px 24px;display:flex;align-items:center;min-height:64px;">
      ${headerInner}
    </div>
    <div style="padding:24px;color:#1a1a1a;font-size:15px;line-height:1.6;">
      ${bodyHtml}
      ${footerInner}
    </div>
  </div>
</body>
</html>`;

  // Plain-text fallback: strip tags from the body, keep footer text + link URL.
  // Plain-text body: strip tags from the marker-preserving body, then swap the
  // marker for a text rendering of the table (so the table survives stripTags).
  const tableText = detailsTable ? renderDetailsTableText(detailsTable, identity.locale, language) : '';
  const bodyText = stripTags(bodyWithMarker).split(detailsMarker).join(tableText);
  const text = [
    bodyText,
    footerText,
    footerLinkText && footerLinkUrl ? `${footerLinkText}: ${footerLinkUrl}` : '',
  ].filter(Boolean).join('\n\n');

  return {
    subject,
    html,
    text,
    senderName: template?.senderName ?? null,
    replyTo: template?.replyTo ?? null,
  };
}

/** Crude tag strip for the plain-text fallback (body is a constrained subset). */
function stripTags(html: string): string {
  return html
    .replace(/<\/(p|div|h3|h4|li|tr|table)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Render the line-item details table as an HTML table (Description / Qty / Amount
 * + Total), drawn where {{details_table}} sits. Mirrors the on-screen/PDF table.
 * The table's own currency wins; locale comes from the business identity.
 */
function renderDetailsTableHtml(
  table: DocumentDetailsTable, accent: string, identity: BusinessIdentity, language?: string | null,
): string {
  const money = (cents: number) => formatCurrency(cents, table.currency || identity.currency, identity.locale);
  const header = `
    <tr>
      <th align="left" style="padding:6px 8px;border-bottom:2px solid ${escapeHtml(accent)};font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#666;">${escapeHtml(msgIn(language, 'email:table.description'))}</th>
      <th align="right" style="padding:6px 8px;border-bottom:2px solid ${escapeHtml(accent)};font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#666;">${escapeHtml(msgIn(language, 'email:table.qty'))}</th>
      <th align="right" style="padding:6px 8px;border-bottom:2px solid ${escapeHtml(accent)};font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#666;">${escapeHtml(msgIn(language, 'email:table.amount'))}</th>
    </tr>`;
  const body = (table.rows || []).map((r) => `
    <tr>
      <td style="padding:6px 8px;border-bottom:1px solid #eee;">${escapeHtml(r.description)}</td>
      <td align="right" style="padding:6px 8px;border-bottom:1px solid #eee;">${r.qty == null ? '' : escapeHtml(String(r.qty))}</td>
      <td align="right" style="padding:6px 8px;border-bottom:1px solid #eee;">${escapeHtml(money(r.amountCents))}</td>
    </tr>`).join('');
  const total = `
    <tr>
      <td></td>
      <td align="right" style="padding:8px;font-weight:700;">${escapeHtml(msgIn(language, 'email:table.total'))}</td>
      <td align="right" style="padding:8px;font-weight:700;">${escapeHtml(money(table.totalCents))}</td>
    </tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:16px 0;font-size:14px;color:#1a1a1a;">${header}${body}${total}</table>`;
}

/** Plain-text rendering of the details table for the text/plain fallback. */
function renderDetailsTableText(table: DocumentDetailsTable, currencyLocale = 'en-US', language?: string | null): string {
  const money = (cents: number) => formatCurrency(cents, table.currency || 'EUR', currencyLocale);
  const lines = (table.rows || []).map((r) => `  ${r.description}${r.qty == null ? '' : `  x${r.qty}`}  ${money(r.amountCents)}`);
  lines.push(`  ${msgIn(language, 'email:table.total')}: ${money(table.totalCents)}`);
  return lines.join('\n');
}

/**
 * One-shot convenience: select the applicable template and render it. Used by the
 * notification dispatch seam.
 */
export async function resolveAndRender(
  businessId: string,
  notificationType: string,
  data: Record<string, unknown>,
  language?: string | null,
  detailsTable: DocumentDetailsTable | null = null,
): Promise<RenderedDocument> {
  const template = await selectTemplate(businessId, notificationType, language);
  return renderDocument(businessId, notificationType, data, template, language, detailsTable);
}
