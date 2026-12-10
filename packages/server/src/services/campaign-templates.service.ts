import crypto from 'crypto';
import { CAMPAIGN_RULES, businessLanguages, isCampaignChannel } from '@daystream/shared';
import type { CampaignChannel } from '@daystream/shared';
import { adminPool } from '../db/pool';
import { storage } from './storage.service';
import { storagePaths } from '../utils/storage-paths';
import { logAudit } from './audit.service';
import { msg, msgIn } from '../i18n';
import {
  cleanBody, cleanText, fillHtml, fillText, resolveBranding, businessTokens, renderEmail, renderSms, renderWhatsApp, renderPost, campaignFooter,
} from './campaign-render.service';
import type { Tokens, TemplateBranding, RenderedEmail, RenderedSms, RenderedPost } from './campaign-render.service';
import { sendCampaignEmail } from './campaign-send.service';

/**
 * Campaign templates (Phase 43 part 3; design 4): a template has its branding and a version per channel and
 * language. Kept apart from document templates. Every body is cleaned here, whatever the client sends.
 */

export class CampaignTemplateError extends Error {
  constructor(message: string, public status = 400, public code = 'VALIDATION_ERROR') { super(message); this.name = 'CampaignTemplateError'; }
}

export interface Attachment { id: string; path: string; filename: string; size: number; content_type: string }
export interface TemplateVersion {
  id: string; channel: CampaignChannel; language: string; subject: string | null; body: string;
  attachments: Attachment[]; approval_status: string | null; updated_at: string;
  /** WhatsApp (part 7b): Meta's reason for a rejection, and when it was submitted. */
  approval_reason: string | null; approval_submitted_at: string | null;
}
export interface CampaignTemplate {
  id: string; name: string; description: string | null; status: 'active' | 'archived';
  logo_url: string | null; color_primary: string | null; color_secondary: string | null;
  created_at: string; updated_at: string;
  versions: TemplateVersion[];
}
export interface TemplateSummary {
  id: string; name: string; description: string | null; status: 'active' | 'archived'; updated_at: string;
  versions: { channel: CampaignChannel; language: string }[];
}

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const notFound = () => new CampaignTemplateError(msg('errors:campaignTemplates.notFound'), 404, 'NOT_FOUND');

interface BusinessInfo { tenant_id: string; name: string; languages: string[] }
async function businessInfo(businessId: string): Promise<BusinessInfo> {
  const { rows } = await adminPool.query<{ tenant_id: string; name: string; default_language: string | null; languages: string[] | null }>(
    'SELECT tenant_id, name, default_language, languages FROM sys_businesses WHERE id = $1', [businessId]);
  if (!rows[0]) throw new CampaignTemplateError(msg('errors:campaignTemplates.businessNotFound'), 404, 'NOT_FOUND');
  return { tenant_id: rows[0].tenant_id, name: rows[0].name, languages: businessLanguages(rows[0].default_language, rows[0].languages) };
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** A logo is a link to an image (https) or one of DayStream's files; empty follows the business. */
function logoOf(v: unknown): string | null {
  const s = str(v, 2000);
  if (!s) return null;
  if (!/^(https:\/\/|\/storage\/)/i.test(s)) throw new CampaignTemplateError(msg('errors:campaignTemplates.logoInvalid'));
  return s;
}
function colorOf(v: unknown): string | null {
  const s = str(v, 9);
  if (!s) return null;
  if (!HEX.test(s)) throw new CampaignTemplateError(msg('errors:campaignTemplates.colorInvalid'));
  return s;
}

// ── Templates ────────────────────────────────────────────────────────────────────────────────────────────

export async function listTemplates(businessId: string, status: 'active' | 'archived' = 'active'): Promise<TemplateSummary[]> {
  const { rows } = await adminPool.query<TemplateSummary>(
    `SELECT t.id, t.name, t.description, t.status, t.updated_at,
            COALESCE(json_agg(json_build_object('channel', v.channel, 'language', v.language) ORDER BY v.channel, v.language)
                     FILTER (WHERE v.id IS NOT NULL), '[]') AS versions
       FROM cmp_templates t
       LEFT JOIN cmp_template_versions v ON v.template_id = t.id
      WHERE t.business_id = $1 AND t.status = $2
      GROUP BY t.id
      ORDER BY lower(t.name)`, [businessId, status]);
  return rows;
}

export async function getTemplate(businessId: string, id: string): Promise<CampaignTemplate> {
  const { rows } = await adminPool.query<Omit<CampaignTemplate, 'versions'>>(
    `SELECT id, name, description, status, logo_url, color_primary, color_secondary, created_at, updated_at
       FROM cmp_templates WHERE id = $1 AND business_id = $2`, [id, businessId]);
  if (!rows[0]) throw notFound();
  const { rows: versions } = await adminPool.query<TemplateVersion>(
    `SELECT id, channel, language, subject, body, attachments, approval_status, approval_reason, approval_submitted_at, updated_at
       FROM cmp_template_versions WHERE template_id = $1 AND business_id = $2 ORDER BY channel, language`, [id, businessId]);
  return { ...rows[0], versions };
}

export interface TemplateInput { name?: unknown; description?: unknown; logo_url?: unknown; color_primary?: unknown; color_secondary?: unknown }

export async function createTemplate(businessId: string, input: TemplateInput, actorId: string): Promise<CampaignTemplate> {
  const biz = await businessInfo(businessId);
  const name = str(input.name, 200);
  if (!name) throw new CampaignTemplateError(msg('errors:campaignTemplates.nameRequired'));
  const { rows } = await adminPool.query<{ id: string }>(
    `INSERT INTO cmp_templates (tenant_id, business_id, name, description, logo_url, color_primary, color_secondary, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
    [biz.tenant_id, businessId, name, str(input.description, 2000) || null, logoOf(input.logo_url), colorOf(input.color_primary), colorOf(input.color_secondary), actorId]);
  await logAudit({ tenantId: biz.tenant_id, userId: actorId, action: 'campaign_template.created', resourceType: 'campaign_template', resourceId: rows[0].id, details: { businessId, name } });
  return getTemplate(businessId, rows[0].id);
}

export async function updateTemplate(businessId: string, id: string, input: TemplateInput, actorId: string): Promise<CampaignTemplate> {
  const biz = await businessInfo(businessId);
  const name = str(input.name, 200);
  if (!name) throw new CampaignTemplateError(msg('errors:campaignTemplates.nameRequired'));
  const { rowCount } = await adminPool.query(
    `UPDATE cmp_templates SET name = $3, description = $4, logo_url = $5, color_primary = $6, color_secondary = $7, updated_by = $8, updated_at = NOW()
      WHERE id = $1 AND business_id = $2`,
    [id, businessId, name, str(input.description, 2000) || null, logoOf(input.logo_url), colorOf(input.color_primary), colorOf(input.color_secondary), actorId]);
  if (!rowCount) throw notFound();
  await logAudit({ tenantId: biz.tenant_id, userId: actorId, action: 'campaign_template.updated', resourceType: 'campaign_template', resourceId: id, details: { businessId } });
  return getTemplate(businessId, id);
}

/** Archive or restore (templates are never deleted: campaigns may refer to them). */
export async function setTemplateStatus(businessId: string, id: string, status: 'active' | 'archived', actorId: string): Promise<CampaignTemplate> {
  const biz = await businessInfo(businessId);
  const { rowCount } = await adminPool.query(
    `UPDATE cmp_templates SET status = $3, updated_by = $4, updated_at = NOW() WHERE id = $1 AND business_id = $2`, [id, businessId, status, actorId]);
  if (!rowCount) throw notFound();
  await logAudit({ tenantId: biz.tenant_id, userId: actorId, action: `campaign_template.${status === 'archived' ? 'archived' : 'restored'}`, resourceType: 'campaign_template', resourceId: id, details: { businessId } });
  return getTemplate(businessId, id);
}

/** A copy with every version; images and attachments are shared with the original (files are never removed). */
export async function copyTemplate(businessId: string, id: string, actorId: string): Promise<CampaignTemplate> {
  const biz = await businessInfo(businessId);
  const source = await getTemplate(businessId, id);
  const client = await adminPool.connect();
  let newId = '';
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO cmp_templates (tenant_id, business_id, name, description, logo_url, color_primary, color_secondary, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
      [biz.tenant_id, businessId, msgIn(biz.languages[0], 'errors:campaignTemplates.copyName', { name: source.name }).slice(0, 200),
        source.description, source.logo_url, source.color_primary, source.color_secondary, actorId]);
    newId = rows[0].id;
    await client.query(
      `INSERT INTO cmp_template_versions (tenant_id, business_id, template_id, channel, language, subject, body, attachments, updated_by)
       SELECT tenant_id, business_id, $2, channel, language, subject, body, attachments, $3
         FROM cmp_template_versions WHERE template_id = $1 AND business_id = $4`, [id, newId, actorId, businessId]);
    await client.query('COMMIT');
  } catch (err) { await client.query('ROLLBACK'); throw err; } finally { client.release(); }
  await logAudit({ tenantId: biz.tenant_id, userId: actorId, action: 'campaign_template.copied', resourceType: 'campaign_template', resourceId: newId, details: { businessId, from: id } });
  return getTemplate(businessId, newId);
}

// ── Versions ─────────────────────────────────────────────────────────────────────────────────────────────

export interface VersionInput { subject?: unknown; body?: unknown; attachments?: unknown }

function channelOf(v: unknown): CampaignChannel {
  if (!isCampaignChannel(v)) throw new CampaignTemplateError(msg('errors:campaignTemplates.channelInvalid'));
  return v;
}

/** The attachments a version may carry: files uploaded for this template, within the channel's limits. */
function attachmentsOf(v: unknown, channel: CampaignChannel, privateFolder: string): Attachment[] {
  const list = Array.isArray(v) ? v : [];
  if (channel === 'sms' || channel === 'post') {
    if (list.length) throw new CampaignTemplateError(msg('errors:campaignTemplates.noAttachments'));
    return [];
  }
  const out: Attachment[] = list.map((a: unknown) => {
    const r = (a ?? {}) as Record<string, unknown>;
    const path = str(r.path, 500);
    if (!path.startsWith(`${privateFolder}/`) || path.includes('..')) throw new CampaignTemplateError(msg('errors:campaignTemplates.attachmentInvalid'));
    return { id: str(r.id, 64) || crypto.randomUUID(), path, filename: str(r.filename, 200) || 'file', size: Math.max(0, Math.trunc(Number(r.size) || 0)), content_type: str(r.content_type, 100) };
  });
  if (channel === 'whatsapp' && out.length > CAMPAIGN_RULES.whatsapp.mediaMax) throw new CampaignTemplateError(msg('errors:campaignTemplates.whatsappOneMedia'));
  if (out.reduce((n, a) => n + a.size, 0) > CAMPAIGN_RULES.email.attachmentsMaxBytes) throw new CampaignTemplateError(msg('errors:campaignTemplates.attachmentsTooLarge'));
  return out;
}

export async function saveVersion(businessId: string, templateId: string, channelIn: unknown, language: string, input: VersionInput, actorId: string): Promise<TemplateVersion> {
  const biz = await businessInfo(businessId);
  const channel = channelOf(channelIn);
  if (!biz.languages.includes(language)) throw new CampaignTemplateError(msg('errors:campaignTemplates.languageInvalid'));
  await getTemplate(businessId, templateId);
  const rich = channel === 'email' || channel === 'post';
  const body = rich ? cleanBody(typeof input.body === 'string' ? input.body : '') : cleanText(typeof input.body === 'string' ? input.body : '');
  const subject = channel === 'email' ? cleanText(str(input.subject, CAMPAIGN_RULES.email.subjectMax)).replace(/\s*\n\s*/g, ' ') : null;
  if (channel === 'whatsapp' && body.length > CAMPAIGN_RULES.whatsapp.bodyMax) throw new CampaignTemplateError(msg('errors:campaignTemplates.whatsappTooLong', { max: CAMPAIGN_RULES.whatsapp.bodyMax }));
  const attachments = attachmentsOf(input.attachments, channel, storagePaths.campaignTemplateFolder(biz.tenant_id, businessId, templateId, 'private'));
  const { rows } = await adminPool.query<TemplateVersion>(
    `INSERT INTO cmp_template_versions (tenant_id, business_id, template_id, channel, language, subject, body, attachments, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
     ON CONFLICT (template_id, channel, language) DO UPDATE
        SET subject = EXCLUDED.subject, body = EXCLUDED.body, attachments = EXCLUDED.attachments, updated_by = EXCLUDED.updated_by, updated_at = NOW(),
            -- A WhatsApp text changed after submitting needs a new approval (owner, 10 Dec 2026).
            provider_template_id = CASE WHEN cmp_template_versions.body IS DISTINCT FROM EXCLUDED.body THEN NULL ELSE cmp_template_versions.provider_template_id END,
            provider_variables = CASE WHEN cmp_template_versions.body IS DISTINCT FROM EXCLUDED.body THEN NULL ELSE cmp_template_versions.provider_variables END,
            approval_status = CASE WHEN cmp_template_versions.body IS DISTINCT FROM EXCLUDED.body THEN NULL ELSE cmp_template_versions.approval_status END,
            approval_reason = CASE WHEN cmp_template_versions.body IS DISTINCT FROM EXCLUDED.body THEN NULL ELSE cmp_template_versions.approval_reason END,
            approval_submitted_at = CASE WHEN cmp_template_versions.body IS DISTINCT FROM EXCLUDED.body THEN NULL ELSE cmp_template_versions.approval_submitted_at END
     RETURNING id, channel, language, subject, body, attachments, approval_status, approval_reason, approval_submitted_at, updated_at`,
    [biz.tenant_id, businessId, templateId, channel, language, subject, body, JSON.stringify(attachments), actorId]);
  await adminPool.query('UPDATE cmp_templates SET updated_at = NOW(), updated_by = $2 WHERE id = $1', [templateId, actorId]);
  return rows[0];
}

export async function removeVersion(businessId: string, templateId: string, channelIn: unknown, language: string): Promise<void> {
  const channel = channelOf(channelIn);
  const { rowCount } = await adminPool.query(
    'DELETE FROM cmp_template_versions WHERE template_id = $1 AND business_id = $2 AND channel = $3 AND language = $4', [templateId, businessId, channel, language]);
  if (!rowCount) throw notFound();
}

// ── Files ────────────────────────────────────────────────────────────────────────────────────────────────

export interface UploadedFile { originalname: string; mimetype: string; size: number; buffer: Buffer }
const extOf = (name: string) => (name.split('.').pop() || 'bin').toLowerCase();

/** An image for a message body: public, so email programs can show it. */
export async function uploadImage(businessId: string, templateId: string, file: UploadedFile): Promise<{ url: string }> {
  const biz = await businessInfo(businessId);
  await getTemplate(businessId, templateId);
  if (!(CAMPAIGN_RULES.bodyImageTypes as readonly string[]).includes(file.mimetype)) throw new CampaignTemplateError(msg('errors:campaignTemplates.imageType'));
  if (file.size > CAMPAIGN_RULES.bodyImageMaxBytes) throw new CampaignTemplateError(msg('errors:campaignTemplates.imageTooLarge'));
  const path = storagePaths.campaignImage(biz.tenant_id, businessId, templateId, extOf(file.originalname));
  await storage.save(path, file.buffer);
  return { url: storage.getUrl(path) };
}

/** An attachment (email) or the WhatsApp image or document: private, read by the server when sending. */
export async function uploadAttachment(businessId: string, templateId: string, file: UploadedFile): Promise<Attachment> {
  const biz = await businessInfo(businessId);
  await getTemplate(businessId, templateId);
  if (!(CAMPAIGN_RULES.email.attachmentTypes as readonly string[]).includes(file.mimetype)) throw new CampaignTemplateError(msg('errors:campaignTemplates.attachmentType'));
  if (file.size > CAMPAIGN_RULES.email.attachmentsMaxBytes) throw new CampaignTemplateError(msg('errors:campaignTemplates.attachmentsTooLarge'));
  const path = storagePaths.campaignAttachment(biz.tenant_id, businessId, templateId, extOf(file.originalname));
  await storage.save(path, file.buffer);
  return { id: crypto.randomUUID(), path, filename: file.originalname.slice(0, 200), size: file.size, content_type: file.mimetype };
}

// ── Preview and test send ────────────────────────────────────────────────────────────────────────────────

export interface PreviewInput {
  channel: unknown; language: string; subject?: unknown; body?: unknown; branding?: TemplateBranding; samples?: unknown;
}
export type Preview =
  | { channel: 'email'; email: RenderedEmail }
  | { channel: 'sms'; sms: RenderedSms }
  | { channel: 'whatsapp'; whatsapp: { text: string } }
  | { channel: 'post'; post: RenderedPost };

/** The sample values shown in the preview (from the client's translations), with the business's real details. */
async function previewTokens(businessId: string, samples: unknown): Promise<Tokens> {
  const tokens: Tokens = {};
  if (samples && typeof samples === 'object') {
    for (const [k, v] of Object.entries(samples as Record<string, unknown>)) if (/^\w{1,64}$/.test(k) && typeof v === 'string') tokens[k] = v.slice(0, 500);
  }
  return { ...tokens, ...(await businessTokens(businessId)) };
}

/** The message as it will arrive, from what is on screen (saved or not), filled with sample values. */
export async function preview(businessId: string, input: PreviewInput): Promise<Preview> {
  const biz = await businessInfo(businessId);
  const channel = channelOf(input.channel);
  const language = biz.languages.includes(input.language) ? input.language : biz.languages[0];
  const tokens = await previewTokens(businessId, input.samples);
  const body = typeof input.body === 'string' ? input.body : '';
  const branding = await resolveBranding(businessId, {
    logo_url: input.branding?.logo_url ? logoOf(input.branding.logo_url) : null,
    color_primary: colorOf(input.branding?.color_primary), color_secondary: colorOf(input.branding?.color_secondary),
  });
  if (channel === 'email') {
    // The preview shows where the customer's own unsubscribe link will be.
    const footer = campaignFooter(biz.name, language, '#');
    return { channel, email: renderEmail(branding, str(input.subject, CAMPAIGN_RULES.email.subjectMax), body, tokens, footer) };
  }
  if (channel === 'sms') return { channel, sms: renderSms(body, tokens, language) };
  if (channel === 'whatsapp') return { channel, whatsapp: renderWhatsApp(body, tokens) };
  return { channel, post: renderPost(branding, body, tokens) };
}

/** Send the saved email version, filled with the sample values, to an address the business gives. */
export async function testSendEmail(businessId: string, templateId: string, language: string, to: string, samples: unknown): Promise<{ sent: boolean; error: string | null }> {
  const template = await getTemplate(businessId, templateId);
  const version = template.versions.find((v) => v.channel === 'email' && v.language === language);
  if (!version) throw new CampaignTemplateError(msg('errors:campaignTemplates.versionMissing'), 404, 'NOT_FOUND');
  const tokens = await previewTokens(businessId, samples);
  const branding = await resolveBranding(businessId, template);
  const attachments = await Promise.all(version.attachments.map(async (a) => {
    const content = await storage.read(a.path);
    if (!content) throw new CampaignTemplateError(msg('errors:campaignTemplates.attachmentMissing', { name: a.filename }), 409, 'ATTACHMENT_MISSING');
    return { filename: a.filename, content, contentType: a.content_type || undefined };
  }));
  // The send wraps the filled body in the branded document with the footer, as for a real delivery.
  const out = await sendCampaignEmail({
    businessId, to, isTest: true, language, branding,
    subject: msgIn(language, 'email:campaign.testPrefix', { subject: fillText(cleanText(version.subject ?? ''), tokens).replace(/\s*\n\s*/g, ' ').trim() }),
    bodyHtml: fillHtml(cleanBody(version.body), tokens),
    attachments,
  });
  return { sent: out.status === 'sent', error: out.error };
}
