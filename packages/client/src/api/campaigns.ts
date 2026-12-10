import type { AudienceExclusion, CampaignChannel, Criterion, CriterionProblem, LookupKind } from '@daystream/shared';
import { apiClient } from './client';

/** Campaigns (Phase 43, design 8): the list, a campaign's Who and How, and the audience preview. */

export type CampaignStatus = 'draft' | 'scheduled' | 'active' | 'paused' | 'completed' | 'archived';
export interface CampaignMember { customer_id: string; kind: 'included' | 'excluded'; first_name: string | null; last_name: string | null; email: string | null }
export interface Campaign {
  id: string; name: string; status: CampaignStatus;
  audience_prompt: string | null; audience_exchange: ExchangeTurn[]; audience_criteria: Criterion[]; has_query: boolean;
  channels: CampaignChannel[]; default_channel: CampaignChannel; template_id: string | null; about: string | null;
  /** Marketing (email and post) or Non-marketing ('service', every channel); locked once sent (has_runs). */
  purpose: CampaignPurpose; has_runs: boolean;
  schedule_kind: 'fixed' | 'recurring'; send_at: string | null; starts_at: string | null; every_value: number | null; every_unit: EveryUnit | null;
  ends_at: string | null; resend_to_previous: boolean; next_run_at: string | null; paused_reason: string | null; timezone: string; last_checked_at: string | null;
  /** The business's wall clock ("2026-12-18T10:00"), for the date and time fields. */
  send_at_local: string | null; starts_at_local: string | null; ends_at_local: string | null; next_run_local: string | null;
  created_at: string; updated_at: string; members: CampaignMember[];
}
export type EveryUnit = 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
export interface Readiness { reason: 'not_saved' | 'no_template' | 'missing_version' | 'not_approved' | 'channel_not_allowed'; channel?: string; language?: string }
export interface CampaignRun { id: string; started_at: string; finished_at: string | null; status: 'running' | 'finished' | 'failed'; matched: number; sent: number; failed: number; bounced: number; skipped: number; pending: number;
  /** Letters made (part 7c), and when they were marked as posted. */
  letters: number; posted_at: string | null }
export type ScheduleInput =
  | { kind: 'fixed'; now?: boolean; send_at?: string }
  | { kind: 'recurring'; starts_at: string; every_value: number; every_unit: EveryUnit; ends_at: string | null; resend_to_previous: boolean };
export interface ExchangeTurn { question: string; choices: string[]; answer: string | null }
export interface InterpretResult {
  criteria: Criterion[]; questions: Array<{ question: string; choices: string[] }>; ignored: string[]; unsupported: string[];
  channel: CampaignChannel | null; topic: string | null; provider: string;
}
export type CampaignPurpose = 'marketing' | 'service';
/** Marketing campaigns go by email or post only (owner, 10 Dec 2026). */
export const MARKETING_CHANNELS: readonly CampaignChannel[] = ['email', 'post'];
export interface CampaignSummary { id: string; name: string; status: CampaignStatus; purpose: CampaignPurpose; channels: CampaignChannel[]; criteria_count: number; updated_at: string }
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
export async function updateCampaign(businessId: string, id: string, input: { name: string; purpose: CampaignPurpose; criteria: Criterion[]; channels: CampaignChannel[]; default_channel: CampaignChannel; template_id: string | null; about: string | null }): Promise<Campaign> {
  const res = await apiClient.put(`${base}/${id}`, input, scope(businessId)); return res.data.data;
}
export async function setCampaignArchived(businessId: string, id: string, archived: boolean): Promise<Campaign> {
  const res = await apiClient.post(`${base}/${id}/${archived ? 'archive' : 'restore'}`, {}, scope(businessId)); return res.data.data;
}
export async function previewAudience(businessId: string, id: string, input: {
  criteria: Criterion[]; channels: CampaignChannel[]; default_channel: CampaignChannel; list: 'receiving' | 'excluded'; offset: number; purpose: CampaignPurpose;
}): Promise<AudienceSummary> {
  const res = await apiClient.post(`${base}/${id}/audience/preview`, input, scope(businessId)); return res.data.data;
}
/** The sentence and the answers so far, to criteria and questions (the language model; design 2.1b). */
export async function interpretAudience(businessId: string, id: string, input: { sentence: string; exchange: ExchangeTurn[]; language: string }): Promise<InterpretResult> {
  const res = await apiClient.post(`${base}/${id}/audience/interpret`, input, scope(businessId)); return res.data.data;
}
export interface Draft { channel: CampaignChannel; language: string; subject: string | null; body: string }
/** Draft it for me (design 4.4): a subject and body per channel and language; change asks for a new version of previous. */
export async function draftMessages(businessId: string, id: string, input: { about: string; language: string; change?: string; previous?: Draft[]; channels: CampaignChannel[]; purpose: CampaignPurpose }): Promise<{ drafts: Draft[]; provider: string }> {
  const res = await apiClient.post(`${base}/${id}/draft`, input, scope(businessId)); return res.data.data;
}
export async function saveDrafts(businessId: string, id: string, drafts: Draft[], replace: boolean): Promise<{ campaign: Campaign; template_id: string; saved: number; kept: number }> {
  const res = await apiClient.post(`${base}/${id}/draft/save`, { drafts, replace }, scope(businessId)); return res.data.data;
}
/** The campaign's channels the business cannot send yet (no connection set for them; post needs none). */
export async function unconnectedChannels(businessId: string, id: string): Promise<CampaignChannel[]> {
  const res = await apiClient.get(`${base}/${id}/unconnected`, scope(businessId)); return res.data.data;
}
export async function campaignReadiness(businessId: string, id: string): Promise<Readiness[]> {
  const res = await apiClient.get(`${base}/${id}/readiness`, scope(businessId)); return res.data.data;
}
export async function campaignRuns(businessId: string, id: string, offset = 0, limit = 20): Promise<{ rows: CampaignRun[]; total: number }> {
  const res = await apiClient.get(`${base}/${id}/runs`, { params: { business_id: businessId, offset, limit } }); return res.data.data;
}
export async function scheduleCampaign(businessId: string, id: string, input: ScheduleInput): Promise<Campaign> {
  const res = await apiClient.post(`${base}/${id}/schedule`, input, scope(businessId)); return res.data.data;
}
/** Run now (to try a campaign): a run at once, outside its schedule. */
export async function runCampaignNow(businessId: string, id: string): Promise<{ runId: string | null; matched: number; sent: number; failed: number; skipped: number; pending: number }> {
  const res = await apiClient.post(`${base}/${id}/run-now`, {}, scope(businessId)); return res.data.data;
}
export type ResultKind = 'matched' | 'sent' | 'delivered' | 'failed' | 'not_sent' | 'unsubscribed' | 'replies';
export type CampaignResults = Record<ResultKind | 'waiting' | 'sends', number> & { last_sent_at: string | null };
export interface ResultPerson {
  delivery_id: string; customer_id: string | null; first_name: string | null; last_name: string | null; address: string | null;
  channel: string; status: string; error: string | null; run_started_at: string; sent_at: string | null; unsubscribed_at: string | null;
  delivered_at: string | null;
  /** The latest reply to this message (SMS, part 7a). */
  reply: string | null; replied_at: string | null;
}
/** The letters of a send (part 7c): the print-ready PDF (A4 or US Letter) or the list as CSV. */
export async function downloadLetters(businessId: string, id: string, runId: string, kind: 'pdf' | 'csv', size?: 'a4' | 'letter'): Promise<Blob> {
  const res = await apiClient.get(`${base}/${id}/runs/${runId}/letters.${kind}`, { params: { business_id: businessId, ...(size ? { size } : {}) }, responseType: 'blob' });
  return res.data;
}
export async function markPosted(businessId: string, id: string, runId: string, posted: boolean): Promise<{ posted_at: string | null }> {
  const res = await apiClient.post(`${base}/${id}/runs/${runId}/posted`, { posted }, scope(businessId)); return res.data.data;
}
/** Results (part 6): the totals across all sends, and who is behind each. */
export async function campaignResults(businessId: string, id: string): Promise<CampaignResults> {
  const res = await apiClient.get(`${base}/${id}/results`, scope(businessId)); return res.data.data;
}
export async function resultPeople(businessId: string, id: string, kind: ResultKind, offset = 0, limit = 20): Promise<{ rows: ResultPerson[]; total: number }> {
  const res = await apiClient.get(`${base}/${id}/results/people`, { params: { business_id: businessId, kind, offset, limit } }); return res.data.data;
}
export async function pauseCampaign(businessId: string, id: string): Promise<Campaign> {
  const res = await apiClient.post(`${base}/${id}/pause`, {}, scope(businessId)); return res.data.data;
}
export async function resumeCampaign(businessId: string, id: string): Promise<Campaign> {
  const res = await apiClient.post(`${base}/${id}/resume`, {}, scope(businessId)); return res.data.data;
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
