import type { CampaignChannel, SmsMeasure } from '@daystream/shared';
import { apiClient } from './client';

/** Campaign templates (Phase 43, design 4): Campaigns > Templates. */

export interface CampaignAttachment { id: string; path: string; filename: string; size: number; content_type: string }
export interface CampaignTemplateVersion {
  id: string; channel: CampaignChannel; language: string; subject: string | null; body: string;
  attachments: CampaignAttachment[]; approval_status: WhatsAppApprovalStatus | null; updated_at: string;
  /** WhatsApp (part 7b): Meta's reason for a rejection, and when it was submitted. */
  approval_reason: string | null; approval_submitted_at: string | null;
}
export type WhatsAppApprovalStatus = 'pending' | 'approved' | 'rejected';
export interface WhatsAppApproval {
  approval_status: WhatsAppApprovalStatus | null; approval_reason: string | null; approval_submitted_at: string | null; approval_checked_at: string | null;
}
export interface CampaignTemplateBranding { logo_url: string | null; color_primary: string | null; color_secondary: string | null }
export interface CampaignTemplate extends CampaignTemplateBranding {
  id: string; name: string; description: string | null; status: 'active' | 'archived';
  created_at: string; updated_at: string; versions: CampaignTemplateVersion[];
}
export interface CampaignTemplateSummary {
  id: string; name: string; description: string | null; status: 'active' | 'archived'; updated_at: string;
  versions: { channel: CampaignChannel; language: string }[];
}
export interface CampaignTemplateInput extends Partial<CampaignTemplateBranding> { name: string; description?: string | null }
export interface VersionInput { subject?: string | null; body: string; attachments?: CampaignAttachment[] }

export type CampaignPreview =
  | { channel: 'email'; email: { subject: string; html: string; text: string } }
  | { channel: 'sms'; sms: { text: string; measure: SmsMeasure } }
  | { channel: 'whatsapp'; whatsapp: { text: string } }
  | { channel: 'post'; post: { html: string } };

const base = '/v1/campaign-templates';
const scope = (businessId: string) => ({ params: { business_id: businessId } });

export async function listTemplates(businessId: string, status: 'active' | 'archived' = 'active'): Promise<CampaignTemplateSummary[]> {
  const res = await apiClient.get(base, { params: { business_id: businessId, status } }); return res.data.data;
}
export async function getTemplate(businessId: string, id: string): Promise<CampaignTemplate> {
  const res = await apiClient.get(`${base}/${id}`, scope(businessId)); return res.data.data;
}
export async function createTemplate(businessId: string, input: CampaignTemplateInput): Promise<CampaignTemplate> {
  const res = await apiClient.post(base, input, scope(businessId)); return res.data.data;
}
export async function updateTemplate(businessId: string, id: string, input: CampaignTemplateInput): Promise<CampaignTemplate> {
  const res = await apiClient.put(`${base}/${id}`, input, scope(businessId)); return res.data.data;
}
export async function copyTemplate(businessId: string, id: string): Promise<CampaignTemplate> {
  const res = await apiClient.post(`${base}/${id}/copy`, {}, scope(businessId)); return res.data.data;
}
export async function setTemplateArchived(businessId: string, id: string, archived: boolean): Promise<CampaignTemplate> {
  const res = await apiClient.post(`${base}/${id}/${archived ? 'archive' : 'restore'}`, {}, scope(businessId)); return res.data.data;
}
export async function saveVersion(businessId: string, id: string, channel: CampaignChannel, language: string, input: VersionInput): Promise<CampaignTemplateVersion> {
  const res = await apiClient.put(`${base}/${id}/versions/${channel}/${language}`, input, scope(businessId)); return res.data.data;
}
export async function removeVersion(businessId: string, id: string, channel: CampaignChannel, language: string): Promise<void> {
  await apiClient.delete(`${base}/${id}/versions/${channel}/${language}`, scope(businessId));
}
export async function previewVersion(businessId: string, input: {
  channel: CampaignChannel; language: string; subject?: string | null; body: string;
  branding: CampaignTemplateBranding; samples: Record<string, string>;
}): Promise<CampaignPreview> {
  const res = await apiClient.post(`${base}/preview`, input, scope(businessId)); return res.data.data;
}
export async function testSendEmail(businessId: string, id: string, language: string, to: string, samples: Record<string, string>): Promise<void> {
  await apiClient.post(`${base}/${id}/versions/email/${language}/test`, { to, samples }, scope(businessId));
}
/** Submit the saved WhatsApp version to Meta for approval; the samples are Meta's examples for its placeholders (part 7b). */
export async function submitWhatsApp(businessId: string, id: string, language: string, samples: Record<string, string>): Promise<WhatsAppApproval> {
  const res = await apiClient.post(`${base}/${id}/versions/whatsapp/${language}/submit`, { samples }, scope(businessId)); return res.data.data;
}
export async function checkWhatsApp(businessId: string, id: string, language: string): Promise<WhatsAppApproval> {
  const res = await apiClient.post(`${base}/${id}/versions/whatsapp/${language}/check`, {}, scope(businessId)); return res.data.data;
}
async function upload(businessId: string, path: string, file: File) {
  const form = new FormData();
  form.append('file', file);
  const res = await apiClient.post(path, form, { ...scope(businessId), headers: { 'Content-Type': 'multipart/form-data' } });
  return res.data.data;
}
export async function uploadImage(businessId: string, id: string, file: File): Promise<{ url: string }> {
  return upload(businessId, `${base}/${id}/images`, file);
}
export async function uploadAttachment(businessId: string, id: string, file: File): Promise<CampaignAttachment> {
  return upload(businessId, `${base}/${id}/attachments`, file);
}
