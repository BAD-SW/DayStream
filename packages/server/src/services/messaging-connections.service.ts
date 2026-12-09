import nodemailer from 'nodemailer';
import { adminPool } from '../db/pool';
import { encrypt, decrypt } from '../utils/encryption';
import { logAudit } from './audit.service';
import { msg } from '../i18n';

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

/** Record the outcome of a connection test. */
export async function recordTest(businessId: string, channel: MessagingChannel, ok: boolean, error: string | null): Promise<void> {
  await adminPool.query(
    `UPDATE msg_provider_connections SET last_tested_at = NOW(), last_test_ok = $3, last_test_error = $4 WHERE business_id = $1 AND channel = $2`,
    [businessId, channel, ok, error]);
}
