import nodemailer from 'nodemailer';
import { adminPool } from '../db/pool';
import { encrypt, decrypt } from '../utils/encryption';
import { logAudit } from './audit.service';
import { msg } from '../i18n';
import { fetchAccount, sendSms, sendWhatsApp, sendWhatsAppText } from './twilio-gateway';

/**
 * A business's messaging connections (Phase 43, part 2; design 5.2): on Settings > Integrations, beside its card
 * processor. Email is plain SMTP only: the business's own account ('smtp'), or DayStream's email server provided to
 * the business by DayStream ('daystream', set by a system administrator only). Each business pays its own provider.
 * Secrets are kept encrypted and never returned.
 */

export type MessagingChannel = 'email' | 'sms' | 'whatsapp';

export class MessagingConnectionError extends Error {
  constructor(message: string, public status = 400, public code = 'VALIDATION_ERROR') { super(message); this.name = 'MessagingConnectionError'; }
}

export interface EmailConnectionView {
  channel: 'email';
  provider: 'smtp' | 'daystream';
  status: 'active' | 'disabled';
  host: string | null;
  port: number | null;
  secure: boolean;
  username: string | null;
  has_password: boolean;
  from_email: string | null;
  from_name: string | null;
  reply_to: string | null;
  last_tested_at: string | null;
  last_test_ok: boolean | null;
  last_test_error: string | null;
}

export interface EmailConnectionInput {
  provider: 'smtp' | 'daystream';
  host?: string;
  port?: number;
  secure?: boolean;
  username?: string;
  /** Leave empty to keep the saved password. */
  password?: string;
  from_email?: string;
  from_name?: string;
  reply_to?: string;
}

interface Row {
  id: string; provider: string; status: string; config_json: Record<string, unknown>; secrets_encrypted: string | null;
  last_tested_at: Date | null; last_test_ok: boolean | null; last_test_error: string | null;
}

async function row(businessId: string, channel: MessagingChannel): Promise<Row | null> {
  const { rows } = await adminPool.query<Row>(
    `SELECT id, provider, status, config_json, secrets_encrypted, last_tested_at, last_test_ok, last_test_error
       FROM msg_provider_connections WHERE business_id = $1 AND channel = $2`, [businessId, channel]);
  return rows[0] ?? null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function view(r: Row): EmailConnectionView {
  const c = r.config_json || {};
  return {
    channel: 'email',
    provider: r.provider === 'daystream' ? 'daystream' : 'smtp',
    status: r.status === 'disabled' ? 'disabled' : 'active',
    host: str(c.host), port: typeof c.port === 'number' ? c.port : null, secure: c.secure === true,
    username: str(c.username), has_password: !!r.secrets_encrypted,
    from_email: str(c.from_email), from_name: str(c.from_name), reply_to: str(c.reply_to),
    last_tested_at: r.last_tested_at ? r.last_tested_at.toISOString() : null, last_test_ok: r.last_test_ok, last_test_error: r.last_test_error,
  };
}

/** The business's email connection, or null when it has none. */
export async function getEmailConnection(businessId: string): Promise<EmailConnectionView | null> {
  const r = await row(businessId, 'email');
  return r ? view(r) : null;
}

/**
 * Save the business's email connection. `byPlatform`: a system administrator, the only one who may provide
 * DayStream's server to a business (or take it back).
 */
export async function saveEmailConnection(businessId: string, input: EmailConnectionInput, actorUserId: string, byPlatform: boolean): Promise<EmailConnectionView> {
  const { rows: biz } = await adminPool.query('SELECT tenant_id FROM sys_businesses WHERE id = $1', [businessId]);
  if (!biz[0]) throw new MessagingConnectionError(msg('errors:messaging.businessNotFound'), 404, 'NOT_FOUND');
  const existing = await row(businessId, 'email');
  if (input.provider === 'daystream' && !byPlatform) throw new MessagingConnectionError(msg('errors:messaging.onlyDayStreamProvides'), 403, 'FORBIDDEN');
  // A business may not take over or change the DayStream server it was given; it can replace it with its own account.
  const fromEmail = str(input.from_email);
  const replyTo = str(input.reply_to);
  if (replyTo && !EMAIL.test(replyTo)) throw new MessagingConnectionError(msg('errors:messaging.replyToInvalid'));
  let config: Record<string, unknown>;
  let secrets: string | null;
  if (input.provider === 'daystream') {
    if (fromEmail && !EMAIL.test(fromEmail)) throw new MessagingConnectionError(msg('errors:messaging.fromInvalid'));
    config = { from_name: str(input.from_name), reply_to: replyTo };
    secrets = null;
  } else {
    const host = str(input.host);
    const port = Number(input.port);
    const username = str(input.username);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new MessagingConnectionError(msg('errors:messaging.hostPortRequired'));
    if (!fromEmail || !EMAIL.test(fromEmail)) throw new MessagingConnectionError(msg('errors:messaging.fromInvalid'));
    const keep = existing && existing.provider === 'smtp' ? existing.secrets_encrypted : null;
    const password = typeof input.password === 'string' && input.password ? input.password : null;
    if (username && !password && !keep) throw new MessagingConnectionError(msg('errors:messaging.passwordRequired'));
    config = { host, port, secure: input.secure === true || port === 465, username, from_email: fromEmail, from_name: str(input.from_name), reply_to: replyTo };
    secrets = password ? encrypt(JSON.stringify({ password })) : keep;
  }
  await adminPool.query(
    `INSERT INTO msg_provider_connections (tenant_id, business_id, channel, provider, config_json, secrets_encrypted, status, updated_by, last_tested_at, last_test_ok, last_test_error)
     VALUES ($1, $2, 'email', $3, $4, $5, 'active', $6, NULL, NULL, NULL)
     ON CONFLICT (business_id, channel) DO UPDATE SET provider = EXCLUDED.provider, config_json = EXCLUDED.config_json,
       secrets_encrypted = EXCLUDED.secrets_encrypted, status = 'active', updated_by = EXCLUDED.updated_by, updated_at = NOW(),
       last_tested_at = NULL, last_test_ok = NULL, last_test_error = NULL`,
    [biz[0].tenant_id, businessId, input.provider, JSON.stringify(config), secrets, actorUserId]);
  await logAudit({ tenantId: biz[0].tenant_id, userId: actorUserId, action: 'messaging.connection_saved', resourceType: 'business', resourceId: businessId,
    details: { channel: 'email', provider: input.provider } });
  return (await getEmailConnection(businessId))!;
}

export async function removeConnection(businessId: string, channel: MessagingChannel, actorUserId: string, byPlatform: boolean): Promise<void> {
  const existing = await row(businessId, channel);
  if (!existing) return;
  if (existing.provider === 'daystream' && !byPlatform) throw new MessagingConnectionError(msg('errors:messaging.onlyDayStreamProvides'), 403, 'FORBIDDEN');
  const { rows: biz } = await adminPool.query('SELECT tenant_id FROM sys_businesses WHERE id = $1', [businessId]);
  await adminPool.query('DELETE FROM msg_provider_connections WHERE id = $1', [existing.id]);
  if (biz[0]) await logAudit({ tenantId: biz[0].tenant_id, userId: actorUserId, action: 'messaging.connection_removed', resourceType: 'business', resourceId: businessId, details: { channel } });
}

/** How to send a business's campaign email: a transport and the sender, or null when it has no connection. */
export interface CampaignMailer {
  provider: 'smtp' | 'daystream';
  send: (mail: { to: string; subject: string; html: string; text: string; headers?: Record<string, string>; attachments?: { filename: string; content: Buffer; contentType?: string }[] }) => Promise<{ messageId: string }>;
}

export async function campaignMailer(businessId: string): Promise<CampaignMailer | null> {
  const r = await row(businessId, 'email');
  if (!r || r.status !== 'active') return null;
  const c = r.config_json || {};
  const { rows: biz } = await adminPool.query('SELECT name FROM sys_businesses WHERE id = $1', [businessId]);
  const senderName = str(c.from_name) || biz[0]?.name || 'DayStream';
  if (r.provider === 'daystream') {
    const { sendEmail } = await import('./email.service');
    return {
      provider: 'daystream',
      send: async (m) => sendEmail({ to: m.to, subject: m.subject, html: m.html, text: m.text, from: senderName, replyTo: str(c.reply_to) || undefined, headers: m.headers, attachments: m.attachments }),
    };
  }
  const password = r.secrets_encrypted ? (JSON.parse(decrypt(r.secrets_encrypted)) as { password?: string }).password : undefined;
  const transport = nodemailer.createTransport({
    host: String(c.host), port: Number(c.port), secure: c.secure === true,
    ...(str(c.username) ? { auth: { user: String(c.username), pass: password } } : {}),
  });
  const from = `${senderName.replace(/[<>"]/g, '')} <${String(c.from_email)}>`;
  return {
    provider: 'smtp',
    send: async (m) => {
      const info = await transport.sendMail({ from, to: m.to, subject: m.subject, html: m.html, text: m.text,
        ...(str(c.reply_to) ? { replyTo: String(c.reply_to) } : {}), ...(m.headers ? { headers: m.headers } : {}),
        ...(m.attachments?.length ? { attachments: m.attachments } : {}) });
      return { messageId: info.messageId };
    },
  };
}

// ── SMS through Twilio (part 7a; design 5.2a) ───────────────────────────────────────────────────────────

export interface SmsConnectionView {
  channel: 'sms';
  provider: 'twilio';
  status: 'active' | 'disabled';
  account_sid: string | null;
  sender: string | null;
  has_auth_token: boolean;
  /** 'Trial' or 'Full', as Twilio said when the connection was saved. */
  account_type: string | null;
  /** Where the business points its Twilio number's incoming messages; null when this server has no public address. */
  inbound_url: string | null;
  last_tested_at: string | null;
  last_test_ok: boolean | null;
  last_test_error: string | null;
}

export interface SmsConnectionInput {
  account_sid?: string;
  /** Leave empty to keep the saved token. */
  auth_token?: string;
  sender?: string;
}

const ACCOUNT_SID = /^AC[0-9a-f]{32}$/i;
const SERVICE_SID = /^MG[0-9a-f]{32}$/i;
export const E164 = /^\+[1-9]\d{6,14}$/;

/** The API's public address Twilio can reach (in development, a tunnel); null when not set. */
export function publicApiBase(): string | null {
  const base = (process.env.API_PUBLIC_URL || '').trim().replace(/\/$/, '');
  return /^https?:\/\//i.test(base) ? base : null;
}
export function twilioWebhookUrl(connectionId: string, kind: 'status' | 'inbound'): string | null {
  const base = publicApiBase();
  return base ? `${base}/api/v1/public/twilio/${connectionId}/${kind}` : null;
}

function smsView(r: Row): SmsConnectionView {
  const c = r.config_json || {};
  return {
    channel: 'sms', provider: 'twilio', status: r.status === 'disabled' ? 'disabled' : 'active',
    account_sid: str(c.account_sid), sender: str(c.sender), has_auth_token: !!r.secrets_encrypted, account_type: str(c.account_type),
    inbound_url: twilioWebhookUrl(r.id, 'inbound'),
    last_tested_at: r.last_tested_at ? r.last_tested_at.toISOString() : null, last_test_ok: r.last_test_ok, last_test_error: r.last_test_error,
  };
}

export async function getSmsConnection(businessId: string): Promise<SmsConnectionView | null> {
  const r = await row(businessId, 'sms');
  return r ? smsView(r) : null;
}

function tokenOf(r: Row): string | null {
  if (!r.secrets_encrypted) return null;
  return (JSON.parse(decrypt(r.secrets_encrypted)) as { auth_token?: string }).auth_token ?? null;
}

/** Save the business's Twilio account for SMS, after checking the SID and token with Twilio. */
export async function saveSmsConnection(businessId: string, input: SmsConnectionInput, actorUserId: string): Promise<SmsConnectionView> {
  const { rows: biz } = await adminPool.query('SELECT tenant_id FROM sys_businesses WHERE id = $1', [businessId]);
  if (!biz[0]) throw new MessagingConnectionError(msg('errors:messaging.businessNotFound'), 404, 'NOT_FOUND');
  const accountSid = str(input.account_sid);
  const sender = (str(input.sender) ?? '').replace(/[\s()-]/g, '');
  if (!accountSid || !ACCOUNT_SID.test(accountSid)) throw new MessagingConnectionError(msg('errors:messaging.twilioSidInvalid'));
  if (!E164.test(sender) && !SERVICE_SID.test(sender)) throw new MessagingConnectionError(msg('errors:messaging.twilioSenderInvalid'));
  const existing = await row(businessId, 'sms');
  const given = typeof input.auth_token === 'string' && input.auth_token.trim() ? input.auth_token.trim() : null;
  // The saved token is kept only for the same account.
  const kept = existing && !given && str(existing.config_json?.account_sid) === accountSid ? tokenOf(existing) : null;
  const authToken = given ?? kept;
  if (!authToken) throw new MessagingConnectionError(msg('errors:messaging.twilioTokenRequired'));
  let account;
  try { account = await fetchAccount({ accountSid, authToken }); }
  catch (err) { throw new MessagingConnectionError(msg('errors:messaging.twilioCheckFailed', { error: (err as Error).message })); }
  const config = { account_sid: accountSid, sender, account_type: account.type };
  await adminPool.query(
    `INSERT INTO msg_provider_connections (tenant_id, business_id, channel, provider, config_json, secrets_encrypted, status, updated_by, last_tested_at, last_test_ok, last_test_error)
     VALUES ($1, $2, 'sms', 'twilio', $3, $4, 'active', $5, NULL, NULL, NULL)
     ON CONFLICT (business_id, channel) DO UPDATE SET provider = EXCLUDED.provider, config_json = EXCLUDED.config_json,
       secrets_encrypted = EXCLUDED.secrets_encrypted, status = 'active', updated_by = EXCLUDED.updated_by, updated_at = NOW(),
       last_tested_at = NULL, last_test_ok = NULL, last_test_error = NULL`,
    [biz[0].tenant_id, businessId, JSON.stringify(config), encrypt(JSON.stringify({ auth_token: authToken })), actorUserId]);
  await logAudit({ tenantId: biz[0].tenant_id, userId: actorUserId, action: 'messaging.connection_saved', resourceType: 'business', resourceId: businessId,
    details: { channel: 'sms', provider: 'twilio' } });
  return (await getSmsConnection(businessId))!;
}

/** How to send a business's campaign SMS, or null when it has no active connection. */
export interface CampaignTexter {
  connectionId: string;
  trial: boolean;
  send: (to: string, body: string) => Promise<{ sid: string; status: string }>;
}

export async function campaignTexter(businessId: string): Promise<CampaignTexter | null> {
  const r = await row(businessId, 'sms');
  if (!r || r.status !== 'active' || r.provider !== 'twilio') return null;
  const c = r.config_json || {};
  const authToken = tokenOf(r);
  const accountSid = str(c.account_sid);
  const sender = str(c.sender);
  if (!authToken || !accountSid || !sender) return null;
  return {
    connectionId: r.id,
    trial: str(c.account_type) === 'Trial',
    send: (to, body) => sendSms({ accountSid, authToken }, { to, body, sender, statusCallback: twilioWebhookUrl(r.id, 'status') }),
  };
}

/**
 * The connection a Twilio webhook names: its business, its channel and the token its signature is checked with.
 * WhatsApp uses the SMS connection's account, so its token is the SMS connection's.
 */
export async function webhookConnection(connectionId: string): Promise<{ id: string; tenant_id: string; business_id: string; channel: 'sms' | 'whatsapp'; auth_token: string } | null> {
  const { rows } = await adminPool.query<Row & { tenant_id: string; business_id: string; channel: 'sms' | 'whatsapp' }>(
    `SELECT id, tenant_id, business_id, channel, provider, status, config_json, secrets_encrypted, last_tested_at, last_test_ok, last_test_error
       FROM msg_provider_connections WHERE id = $1 AND channel IN ('sms', 'whatsapp') AND provider = 'twilio'`, [connectionId]);
  const r = rows[0];
  if (!r) return null;
  const account = r.channel === 'sms' ? r : await row(r.business_id, 'sms');
  const token = account && account.provider === 'twilio' ? tokenOf(account) : null;
  return token ? { id: r.id, tenant_id: r.tenant_id, business_id: r.business_id, channel: r.channel, auth_token: token } : null;
}

// ── WhatsApp through Twilio (part 7b; design 5.2b) ──────────────────────────────────────────────────────

export interface WhatsAppConnectionView {
  channel: 'whatsapp';
  provider: 'twilio';
  status: 'active' | 'disabled';
  /** The WhatsApp sender (E.164), e.g. Twilio's Sandbox number +14155238886. */
  sender: string | null;
  /** A template id (HX…) the test sends: on a trial, one of Twilio's examples. */
  test_content_sid: string | null;
  /** Whether the SMS connection (the Twilio account) is set. */
  has_account: boolean;
  account_type: string | null;
  inbound_url: string | null;
  last_tested_at: string | null;
  last_test_ok: boolean | null;
  last_test_error: string | null;
}

export interface WhatsAppConnectionInput { sender?: string; test_content_sid?: string }
export const CONTENT_SID = /^HX[0-9a-f]{32}$/i;

/** The business's Twilio account (from the SMS connection): its credentials and type. */
export async function twilioAccount(businessId: string): Promise<{ accountSid: string; authToken: string; trial: boolean } | null> {
  const r = await row(businessId, 'sms');
  if (!r || r.status !== 'active' || r.provider !== 'twilio') return null;
  const accountSid = str(r.config_json?.account_sid);
  const authToken = tokenOf(r);
  return accountSid && authToken ? { accountSid, authToken, trial: str(r.config_json?.account_type) === 'Trial' } : null;
}

export async function getWhatsAppConnection(businessId: string): Promise<WhatsAppConnectionView | null> {
  const [r, sms] = await Promise.all([row(businessId, 'whatsapp'), row(businessId, 'sms')]);
  if (!r) return null;
  const c = r.config_json || {};
  return {
    channel: 'whatsapp', provider: 'twilio', status: r.status === 'disabled' ? 'disabled' : 'active',
    sender: str(c.sender), test_content_sid: str(c.test_content_sid),
    has_account: !!sms && sms.provider === 'twilio', account_type: sms ? str(sms.config_json?.account_type) : null,
    inbound_url: twilioWebhookUrl(r.id, 'inbound'),
    last_tested_at: r.last_tested_at ? r.last_tested_at.toISOString() : null, last_test_ok: r.last_test_ok, last_test_error: r.last_test_error,
  };
}

/** Save the business's WhatsApp sender; the Twilio account is the SMS connection's. */
export async function saveWhatsAppConnection(businessId: string, input: WhatsAppConnectionInput, actorUserId: string): Promise<WhatsAppConnectionView> {
  const { rows: biz } = await adminPool.query('SELECT tenant_id FROM sys_businesses WHERE id = $1', [businessId]);
  if (!biz[0]) throw new MessagingConnectionError(msg('errors:messaging.businessNotFound'), 404, 'NOT_FOUND');
  if (!(await twilioAccount(businessId))) throw new MessagingConnectionError(msg('errors:messaging.whatsappNeedsSms'), 409, 'NO_ACCOUNT');
  const sender = (str(input.sender) ?? '').replace(/^whatsapp:/i, '').replace(/[\s()-]/g, '');
  if (!E164.test(sender)) throw new MessagingConnectionError(msg('errors:messaging.whatsappSenderInvalid'));
  const testSid = str(input.test_content_sid);
  if (testSid && !CONTENT_SID.test(testSid)) throw new MessagingConnectionError(msg('errors:messaging.contentSidInvalid'));
  await adminPool.query(
    `INSERT INTO msg_provider_connections (tenant_id, business_id, channel, provider, config_json, secrets_encrypted, status, updated_by)
     VALUES ($1, $2, 'whatsapp', 'twilio', $3, NULL, 'active', $4)
     ON CONFLICT (business_id, channel) DO UPDATE SET provider = EXCLUDED.provider, config_json = EXCLUDED.config_json,
       secrets_encrypted = NULL, status = 'active', updated_by = EXCLUDED.updated_by, updated_at = NOW(),
       last_tested_at = NULL, last_test_ok = NULL, last_test_error = NULL`,
    [biz[0].tenant_id, businessId, JSON.stringify({ sender, test_content_sid: testSid }), actorUserId]);
  await logAudit({ tenantId: biz[0].tenant_id, userId: actorUserId, action: 'messaging.connection_saved', resourceType: 'business', resourceId: businessId,
    details: { channel: 'whatsapp', provider: 'twilio' } });
  return (await getWhatsAppConnection(businessId))!;
}

/** How to send a business's campaign WhatsApp messages, or null when it has no active connection or account. */
export interface CampaignWhatsApper {
  connectionId: string;
  trial: boolean;
  send: (to: string, contentSid: string, variables: Record<string, string>) => Promise<{ sid: string; status: string }>;
  /** Free text, for a reply within WhatsApp's 24-hour window (the Inbox, part 7d). */
  sendText: (to: string, body: string) => Promise<{ sid: string; status: string }>;
}

export async function campaignWhatsApper(businessId: string): Promise<CampaignWhatsApper | null> {
  const r = await row(businessId, 'whatsapp');
  if (!r || r.status !== 'active' || r.provider !== 'twilio') return null;
  const sender = str(r.config_json?.sender);
  const account = await twilioAccount(businessId);
  if (!sender || !account) return null;
  const creds = { accountSid: account.accountSid, authToken: account.authToken };
  return {
    connectionId: r.id, trial: account.trial,
    send: (to, contentSid, variables) => sendWhatsApp(creds, { to, sender, contentSid, variables, statusCallback: twilioWebhookUrl(r.id, 'status') }),
    sendText: (to, body) => sendWhatsAppText(creds, { to, sender, body, statusCallback: twilioWebhookUrl(r.id, 'status') }),
  };
}

/** Record the outcome of a connection test. */
export async function recordTest(businessId: string, channel: MessagingChannel, ok: boolean, error: string | null): Promise<void> {
  await adminPool.query(
    `UPDATE msg_provider_connections SET last_tested_at = NOW(), last_test_ok = $3, last_test_error = $4 WHERE business_id = $1 AND channel = $2`,
    [businessId, channel, ok, error]);
}
