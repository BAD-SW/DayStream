import twilio from 'twilio';

/**
 * The only place DayStream talks to Twilio (Phase 43 part 7a; design 5.2a), through Twilio's official package.
 * Kept thin so tests replace it and never reach the network.
 */

export interface TwilioCredentials { accountSid: string; authToken: string }

/** The account as Twilio knows it: a trial can only send Twilio's own example texts to verified numbers. */
export interface TwilioAccount { name: string; type: 'Trial' | 'Full' | string; status: string }

export interface TwilioSendInput {
  to: string;
  body: string;
  /** A phone number (E.164) or a Messaging Service SID (MG…). */
  sender: string;
  statusCallback?: string | null;
}

/** A refusal from Twilio, with its error code (https://www.twilio.com/docs/api/errors). */
export class TwilioError extends Error {
  constructor(message: string, public code: number | null, public status: number | null) { super(message); this.name = 'TwilioError'; }
}

function asTwilioError(err: unknown): TwilioError {
  const e = err as { message?: string; code?: number; status?: number };
  return new TwilioError(e?.message || String(err), typeof e?.code === 'number' ? e.code : null, typeof e?.status === 'number' ? e.status : null);
}

/** Check the SID and token: returns the account, or throws a TwilioError. */
export async function fetchAccount(creds: TwilioCredentials): Promise<TwilioAccount> {
  try {
    const a = await twilio(creds.accountSid, creds.authToken).api.v2010.accounts(creds.accountSid).fetch();
    return { name: a.friendlyName, type: a.type, status: a.status };
  } catch (err) { throw asTwilioError(err); }
}

/** Send one SMS. Returns Twilio's message id and its first status. */
export async function sendSms(creds: TwilioCredentials, input: TwilioSendInput): Promise<{ sid: string; status: string }> {
  const from = /^MG[0-9a-f]{32}$/i.test(input.sender) ? { messagingServiceSid: input.sender } : { from: input.sender };
  try {
    const m = await twilio(creds.accountSid, creds.authToken).messages.create({
      to: input.to, body: input.body, ...from, ...(input.statusCallback ? { statusCallback: input.statusCallback } : {}),
    });
    return { sid: m.sid, status: m.status };
  } catch (err) { throw asTwilioError(err); }
}

// ── WhatsApp (part 7b; design 5.2b) ──────────────────────────────────────────────────────────────────────

export interface TwilioWhatsAppInput {
  /** E.164; the whatsapp: prefix is added here. */
  to: string;
  sender: string;
  /** An approved template (HX…). */
  contentSid: string;
  /** The values of its numbered variables ({"1": "Ana"}). */
  variables?: Record<string, string>;
  statusCallback?: string | null;
}

const wa = (n: string) => (n.startsWith('whatsapp:') ? n : `whatsapp:${n}`);

/** Send one WhatsApp template message. */
export async function sendWhatsApp(creds: TwilioCredentials, input: TwilioWhatsAppInput): Promise<{ sid: string; status: string }> {
  try {
    const m = await twilio(creds.accountSid, creds.authToken).messages.create({
      to: wa(input.to), from: wa(input.sender), contentSid: input.contentSid,
      ...(input.variables && Object.keys(input.variables).length ? { contentVariables: JSON.stringify(input.variables) } : {}),
      ...(input.statusCallback ? { statusCallback: input.statusCallback } : {}),
    });
    return { sid: m.sid, status: m.status };
  } catch (err) { throw asTwilioError(err); }
}

/**
 * Send free text on WhatsApp: allowed only within 24 hours of the customer's last message (WhatsApp's customer
 * service window); used for replies from the Inbox (part 7d).
 */
export async function sendWhatsAppText(creds: TwilioCredentials, input: { to: string; sender: string; body: string; statusCallback?: string | null }): Promise<{ sid: string; status: string }> {
  try {
    const m = await twilio(creds.accountSid, creds.authToken).messages.create({
      to: wa(input.to), from: wa(input.sender), body: input.body, ...(input.statusCallback ? { statusCallback: input.statusCallback } : {}),
    });
    return { sid: m.sid, status: m.status };
  } catch (err) { throw asTwilioError(err); }
}
export interface WhatsAppTemplateInput {
  /** DayStream's name for it (not shown to customers). */
  friendlyName: string;
  /** Meta's template name: lower case, digits and underscores. */
  name: string;
  language: string;
  /** The text with numbered variables ({{1}}). */
  body: string;
  /** An example value for each variable, which Meta reviews. */
  examples: Record<string, string>;
}

type ContentClient = ReturnType<typeof twilio>['content']['v1'];

/** Create the content and submit it to WhatsApp for approval as a UTILITY template (service messages; design 5.1a). Returns the content id (HX…). */
export async function submitWhatsAppTemplate(creds: TwilioCredentials, t: WhatsAppTemplateInput): Promise<{ sid: string; status: string }> {
  try {
    const content: ContentClient = twilio(creds.accountSid, creds.authToken).content.v1;
    // The package sends this body as it is, so it is written in the API's own field names.
    const request = { friendly_name: t.friendlyName, language: t.language, variables: t.examples, types: { 'twilio/text': { body: t.body } } };
    const created = await content.contents.create(request as unknown as Parameters<ContentClient['contents']['create']>[0]);
    const approval = await content.contents(created.sid).approvalCreate.create({ name: t.name, category: 'UTILITY' } as Parameters<ReturnType<ContentClient['contents']>['approvalCreate']['create']>[0]);
    return { sid: created.sid, status: String(approval.status || 'received').toLowerCase() };
  } catch (err) { throw asTwilioError(err); }
}

/** WhatsApp's decision on a submitted template: its status (received, pending, approved, rejected, …) and the reason. */
export async function fetchWhatsAppApproval(creds: TwilioCredentials, contentSid: string): Promise<{ status: string; reason: string | null }> {
  try {
    const out = await twilio(creds.accountSid, creds.authToken).content.v1.contents(contentSid).approvalFetch().fetch();
    const w = (out.whatsapp ?? {}) as Record<string, unknown>;
    const reason = typeof w.rejection_reason === 'string' && w.rejection_reason ? w.rejection_reason : null;
    return { status: String(w.status ?? 'unsubmitted').toLowerCase(), reason };
  } catch (err) { throw asTwilioError(err); }
}

/** Whether a webhook request really comes from Twilio: its signature over the exact address and the form fields. */
export function validSignature(authToken: string, signature: string, url: string, params: Record<string, string>): boolean {
  if (!signature) return false;
  return twilio.validateRequest(authToken, signature, url, params);
}
