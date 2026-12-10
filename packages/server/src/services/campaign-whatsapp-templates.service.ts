import crypto from 'crypto';
import { CAMPAIGN_PLACEHOLDERS, CAMPAIGN_RULES } from '@daystream/shared';
import { adminPool } from '../db/pool';
import { logger } from '../middleware/logger';
import { logAudit } from './audit.service';
import { msg } from '../i18n';
import { businessTokens, cleanText } from './campaign-render.service';
import type { Tokens } from './campaign-render.service';
import { twilioAccount } from './messaging-connections.service';
import { submitWhatsAppTemplate, fetchWhatsAppApproval } from './twilio-gateway';
import { CampaignTemplateError } from './campaign-templates.service';

/**
 * WhatsApp versions as templates approved by Meta (Phase 43 part 7b; design 5.2b). A version is submitted through
 * the business's Twilio account (Content API) in category UTILITY, since only Non-marketing campaigns use WhatsApp (design 5.1a);
 * only an approved one is sent. Editing the text
 * makes it Not submitted again (owner, 10 Dec 2026).
 *
 * The business's own details (its name, address, phone, email) are written into the template when it is submitted;
 * the customer's and the audience's placeholders become WhatsApp's numbered variables, in order of appearance.
 */

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

const TOKEN = /\{\{\s*(\w+)\s*\}\}/g;
const BUSINESS = new Set(CAMPAIGN_PLACEHOLDERS.filter((p) => p.group === 'business').map((p) => p.token));
const KNOWN = new Set(CAMPAIGN_PLACEHOLDERS.map((p) => p.token));
/** How often a pending version is checked by the campaign runs job. */
const CHECK_EVERY_MINUTES = 15;

export interface NumberedTemplate { body: string; variables: string[] }

/**
 * DayStream's text as WhatsApp's: business placeholders filled in, the others numbered ({{1}}, {{2}}) in order of
 * first appearance, the same placeholder keeping its number. Unknown placeholders are removed (as when sending).
 */
export function toNumbered(text: string, business: Tokens): NumberedTemplate {
  const variables: string[] = [];
  const body = text.replace(TOKEN, (_m, key: string) => {
    if (!KNOWN.has(key)) return '';
    if (BUSINESS.has(key)) return String(business[key] ?? '');
    let n = variables.indexOf(key);
    if (n < 0) { variables.push(key); n = variables.length - 1; }
    return `{{${n + 1}}}`;
  });
  return { body: body.trim(), variables };
}

/** Meta's rules for a template's text, checked before submitting; the message key of the first one broken, or null. */
export function ruleBroken(numbered: string): string | null {
  if (!numbered) return 'errors:campaignTemplates.whatsappEmpty';
  if (numbered.length > CAMPAIGN_RULES.whatsapp.bodyMax) return 'errors:campaignTemplates.whatsappTooLong';
  // Meta's own wording is "not at the start or end"; a closing full stop after the last one is left for Meta to judge.
  if (/^\{\{\d+\}\}/.test(numbered) || /\{\{\d+\}\}$/.test(numbered)) return 'errors:campaignTemplates.whatsappEdgePlaceholder';
  if (/\{\{\d+\}\}\s*\{\{\d+\}\}/.test(numbered)) return 'errors:campaignTemplates.whatsappAdjacentPlaceholders';
  return null;
}

/** Twilio's approval statuses as DayStream's: only approved is sent; paused and disabled are treated as rejected. */
export function approvalOf(twilioStatus: string): ApprovalStatus {
  const s = twilioStatus.toLowerCase();
  if (s === 'approved') return 'approved';
  if (s === 'rejected' || s === 'paused' || s === 'disabled') return 'rejected';
  return 'pending';
}

/** Meta's template name: lower case letters, digits and underscores, unique for each submission. */
function metaName(templateName: string, language: string): string {
  const slug = templateName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'campaign';
  return `ds_${slug}_${language.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${crypto.randomBytes(3).toString('hex')}`;
}

interface VersionRow { id: string; tenant_id: string; body: string; template_name: string }

async function whatsappVersion(businessId: string, templateId: string, language: string): Promise<VersionRow> {
  const { rows } = await adminPool.query<VersionRow>(
    `SELECT v.id, v.tenant_id, v.body, t.name AS template_name FROM cmp_template_versions v JOIN cmp_templates t ON t.id = v.template_id
      WHERE v.template_id = $1 AND v.business_id = $2 AND v.channel = 'whatsapp' AND v.language = $3`, [templateId, businessId, language]);
  if (!rows[0]) throw new CampaignTemplateError(msg('errors:campaignTemplates.notFound'), 404, 'NOT_FOUND');
  return rows[0];
}

export interface ApprovalView {
  approval_status: ApprovalStatus | null; approval_reason: string | null; approval_submitted_at: string | null; approval_checked_at: string | null;
}
async function approvalView(id: string): Promise<ApprovalView> {
  const { rows } = await adminPool.query<ApprovalView>(
    `SELECT approval_status, approval_reason, approval_submitted_at, approval_checked_at FROM cmp_template_versions WHERE id = $1`, [id]);
  return rows[0];
}

/**
 * Submit the saved WhatsApp version for approval. `samples` are the placeholders' sample values on screen (the client's
 * translations, as for the preview): Meta reviews the template with them as examples.
 */
export async function submitVersion(businessId: string, templateId: string, language: string, samples: unknown, actorId: string): Promise<ApprovalView> {
  const v = await whatsappVersion(businessId, templateId, language);
  const account = await twilioAccount(businessId);
  if (!account) throw new CampaignTemplateError(msg('errors:messaging.whatsappNeedsSms'), 409, 'NO_ACCOUNT');
  const numbered = toNumbered(cleanText(v.body), await businessTokens(businessId));
  const broken = ruleBroken(numbered.body);
  if (broken) throw new CampaignTemplateError(msg(broken, { max: CAMPAIGN_RULES.whatsapp.bodyMax }));
  const given = samples && typeof samples === 'object' ? samples as Record<string, unknown> : {};
  const examples: Record<string, string> = {};
  numbered.variables.forEach((key, i) => {
    const s = given[key];
    examples[String(i + 1)] = (typeof s === 'string' && s.trim() ? s.trim() : key.replace(/_/g, ' ')).slice(0, 200);
  });
  let out;
  try {
    out = await submitWhatsAppTemplate({ accountSid: account.accountSid, authToken: account.authToken }, {
      friendlyName: `${v.template_name} (${language})`.slice(0, 200), name: metaName(v.template_name, language), language, body: numbered.body, examples,
    });
  } catch (err) { throw new CampaignTemplateError(msg('errors:campaignTemplates.whatsappSubmitFailed', { error: (err as Error).message }), 502, 'PROVIDER_ERROR'); }
  await adminPool.query(
    `UPDATE cmp_template_versions SET provider_template_id = $2, provider_variables = $3::jsonb, approval_status = $4, approval_reason = NULL,
            approval_submitted_at = NOW(), approval_checked_at = NOW() WHERE id = $1`,
    [v.id, out.sid, JSON.stringify(numbered.variables), approvalOf(out.status)]);
  await logAudit({ tenantId: v.tenant_id, userId: actorId, action: 'campaign_template.whatsapp_submitted', resourceType: 'campaign_template', resourceId: templateId,
    details: { businessId, language, contentSid: out.sid } });
  return approvalView(v.id);
}

async function refresh(versionId: string, businessId: string, contentSid: string): Promise<void> {
  const account = await twilioAccount(businessId);
  if (!account) return;
  const out = await fetchWhatsAppApproval({ accountSid: account.accountSid, authToken: account.authToken }, contentSid);
  const status = approvalOf(out.status);
  // A pause or a disabling has no reason of its own from Meta: Twilio's status says which.
  const reason = status === 'rejected' ? (out.reason ?? out.status) : null;
  await adminPool.query(
    `UPDATE cmp_template_versions SET approval_status = $2, approval_reason = $3, approval_checked_at = NOW() WHERE id = $1 AND provider_template_id = $4`,
    [versionId, status, reason, contentSid]);
}

/** Check now: read the version's approval from Twilio. */
export async function checkVersion(businessId: string, templateId: string, language: string): Promise<ApprovalView> {
  const v = await whatsappVersion(businessId, templateId, language);
  const { rows } = await adminPool.query<{ provider_template_id: string | null }>(`SELECT provider_template_id FROM cmp_template_versions WHERE id = $1`, [v.id]);
  const sid = rows[0]?.provider_template_id;
  if (!sid) throw new CampaignTemplateError(msg('errors:campaignTemplates.whatsappNotSubmitted'), 409, 'NOT_SUBMITTED');
  try { await refresh(v.id, businessId, sid); }
  catch (err) { throw new CampaignTemplateError(msg('errors:campaignTemplates.whatsappCheckFailed', { error: (err as Error).message }), 502, 'PROVIDER_ERROR'); }
  return approvalView(v.id);
}

/** For the campaign runs job: pending versions not checked in the last 15 minutes, a few at a time. */
export async function checkPendingApprovals(limit = 20): Promise<number> {
  const { rows } = await adminPool.query<{ id: string; business_id: string; provider_template_id: string }>(
    `SELECT id, business_id, provider_template_id FROM cmp_template_versions
      WHERE approval_status = 'pending' AND provider_template_id IS NOT NULL
        AND (approval_checked_at IS NULL OR approval_checked_at < NOW() - make_interval(mins => $1))
      ORDER BY approval_checked_at NULLS FIRST LIMIT $2`, [CHECK_EVERY_MINUTES, limit]);
  let checked = 0;
  for (const r of rows) {
    try { await refresh(r.id, r.business_id, r.provider_template_id); checked += 1; }
    catch (err) {
      // Tried again next time; the check time moves on so one failing account does not hold up the others.
      await adminPool.query(`UPDATE cmp_template_versions SET approval_checked_at = NOW() WHERE id = $1`, [r.id]);
      logger.warn('WhatsApp approval check failed', { versionId: r.id, error: (err as Error)?.message }); // i18n-ignore
    }
  }
  return checked;
}
