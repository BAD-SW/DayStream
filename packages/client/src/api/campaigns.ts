import type { AudienceExclusion, CampaignChannel, Criterion, CriterionProblem, LookupKind } from '@daystream/shared';
import { apiClient } from './client';

/** Campaigns (Phase 43, design 8): the list, a campaign's Who and How, and the audience preview. */

export type CampaignStatus = 'draft' | 'scheduled' | 'active' | 'paused' | 'completed' | 'archived';
export interface CampaignMember { customer_id: string; kind: 'included' | 'excluded'; first_name: string | null; last_name: string | null; email: string | null }
export interface Campaign {
  id: string; name: string; status: CampaignStatus;
  audience_prompt: string | null; audience_exchange: ExchangeTurn[]; audience_criteria: Criterion[]; has_query: boolean;
  channels: CampaignChannel[]; default_channel: CampaignChannel; template_id: string | null; about: string | null;
  created_at: string; updated_at: string; members: CampaignMember[];
}
export interface ExchangeTurn { question: string; choices: string[]; answer: string | null }
export interface InterpretResult {
  criteria: Criterion[]; questions: Array<{ question: string; choices: string[] }>; ignored: string[]; unsupported: string[];
  channel: CampaignChannel | null; topic: string | null; provider: string;
}
export interface CampaignSummary { id: string; name: string; status: CampaignStatus; channels: CampaignChannel[]; criteria_count: number; updated_at: string }
export interface AudienceRow {
  id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null;
  channel: CampaignChannel; excluded: AudienceExclusion | null; member: 'included' | 'excluded' | null;
}
export interface AudienceSummary {
  matched: number; receiving: number; by_channel: Record<CampaignChannel, number>; excluded: Record<AudienceExclusion, number>;
  rows: AudienceRow[]; list: 'receiving' | 'excluded'; total_in_list: number; offset: number;
}
export interface CustomerHit { id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null }

const base = '/v1/campaigns';
const scope = (businessId: string) => ({ params: { business_id: businessId } });

export async function listCampaigns(businessId: string, archived: boolean): Promise<CampaignSummary[]> {
  const res = await apiClient.get(base, { params: { business_id: businessId, status: archived ? 'archived' : undefined } }); return res.data.data;
}
export async function createCampaign(businessId: string, name: string): Promise<Campaign> {
  const res = await apiClient.post(base, { name }, scope(businessId)); return res.data.data;
}
export async function getCampaign(businessId: string, id: string): Promise<Campaign> {
  const res = await apiClient.get(`${base}/${id}`, scope(businessId)); return res.data.data;
}
export async function updateCampaign(businessId: string, id: string, input: { name: string; criteria: Criterion[]; channels: CampaignChannel[]; default_channel: CampaignChannel; template_id: string | null; about: string | null }): Promise<Campaign> {
  const res = await apiClient.put(`${base}/${id}`, input, scope(businessId)); return res.data.data;
}
export async function setCampaignArchived(businessId: string, id: string, archived: boolean): Promise<Campaign> {
  const res = await apiClient.post(`${base}/${id}/${archived ? 'archive' : 'restore'}`, {}, scope(businessId)); return res.data.data;
}
export async function previewAudience(businessId: string, id: string, input: {
  criteria: Criterion[]; channels: CampaignChannel[]; default_channel: CampaignChannel; list: 'receiving' | 'excluded'; offset: number;
}): Promise<AudienceSummary> {
  const res = await apiClient.post(`${base}/${id}/audience/preview`, input, scope(businessId)); return res.data.data;
}
/** The sentence and the answers so far, to criteria and questions (the language model; design 2.1b). */
export async function interpretAudience(businessId: string, id: string, input: { sentence: string; exchange: ExchangeTurn[]; language: string }): Promise<InterpretResult> {
  const res = await apiClient.post(`${base}/${id}/audience/interpret`, input, scope(businessId)); return res.data.data;
}
export interface Draft { channel: CampaignChannel; language: string; subject: string | null; body: string }
/** Draft it for me (design 4.4): a subject and body per channel and language; change asks for a new version of previous. */
export async function draftMessages(businessId: string, id: string, input: { about: string; language: string; change?: string; previous?: Draft[] }): Promise<{ drafts: Draft[]; provider: string }> {
  const res = await apiClient.post(`${base}/${id}/draft`, input, scope(businessId)); return res.data.data;
}
export async function saveDrafts(businessId: string, id: string, drafts: Draft[], replace: boolean): Promise<{ campaign: Campaign; template_id: string; saved: number; kept: number }> {
  const res = await apiClient.post(`${base}/${id}/draft/save`, { drafts, replace }, scope(businessId)); return res.data.data;
}
export async function setMember(businessId: string, id: string, customerId: string, kind: 'included' | 'excluded' | null): Promise<Campaign> {
  const res = await apiClient.put(`${base}/${id}/members/${customerId}`, { kind }, scope(businessId)); return res.data.data;
}
export async function audienceOptions(businessId: string, kind: LookupKind): Promise<Array<{ id: string; name: string }>> {
  const res = await apiClient.get(`${base}/audience/options`, { params: { business_id: businessId, kind } }); return res.data.data;
}
export async function searchCustomers(businessId: string, q: string): Promise<CustomerHit[]> {
  const res = await apiClient.get(`${base}/audience/customers`, { params: { business_id: businessId, q } }); return res.data.data;
}
/** The problems the server found in the criteria (400 with details), if that is what went wrong. */
export function criteriaProblems(err: unknown): CriterionProblem[] | null {
  const details = (err as { response?: { data?: { details?: unknown } } })?.response?.data?.details;
  return Array.isArray(details) ? (details as CriterionProblem[]) : null;
}
