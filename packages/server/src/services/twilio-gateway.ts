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

/** Whether a webhook request really comes from Twilio: its signature over the exact address and the form fields. */
export function validSignature(authToken: string, signature: string, url: string, params: Record<string, string>): boolean {
  if (!signature) return false;
  return twilio.validateRequest(authToken, signature, url, params);
}
