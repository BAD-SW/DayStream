import axios from 'axios';
import { apiClient } from './client';

/** The business's messaging connections (Settings > Integrations; Phase 43). */

export interface EmailConnection {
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
  host?: string; port?: number; secure?: boolean; username?: string;
  /** Empty keeps the saved password. */
  password?: string;
  from_email?: string; from_name?: string; reply_to?: string;
}

export async function getEmailConnection(businessId: string): Promise<{ connection: EmailConnection | null; can_provide_daystream: boolean }> {
  const res = await apiClient.get('/v1/messaging-providers/email', { params: { business_id: businessId } }); return res.data.data;
}
export async function saveEmailConnection(businessId: string, input: EmailConnectionInput): Promise<EmailConnection> {
  const res = await apiClient.put('/v1/messaging-providers/email', input, { params: { business_id: businessId } }); return res.data.data;
}
export async function removeEmailConnection(businessId: string): Promise<void> {
  await apiClient.delete('/v1/messaging-providers/email', { params: { business_id: businessId } });
}
export async function testEmailConnection(businessId: string, to: string): Promise<void> {
  await apiClient.post('/v1/messaging-providers/email/test', { to }, { params: { business_id: businessId } });
}

// ── SMS through Twilio (part 7a) ─────────────────────────────────────────────

export interface SmsConnection {
  channel: 'sms';
  provider: 'twilio';
  status: 'active' | 'disabled';
  account_sid: string | null;
  sender: string | null;
  has_auth_token: boolean;
  /** 'Trial' or 'Full', as Twilio said when the connection was saved. */
  account_type: string | null;
  /** Where the Twilio number's incoming messages go; null when the server has no public address. */
  inbound_url: string | null;
  last_tested_at: string | null;
  last_test_ok: boolean | null;
  last_test_error: string | null;
}
export interface SmsConnectionInput {
  account_sid: string;
  /** Empty keeps the saved token. */
  auth_token?: string;
  sender: string;
}

export async function getSmsConnection(businessId: string): Promise<{ connection: SmsConnection | null }> {
  const res = await apiClient.get('/v1/messaging-providers/sms', { params: { business_id: businessId } }); return res.data.data;
}
export async function saveSmsConnection(businessId: string, input: SmsConnectionInput): Promise<SmsConnection> {
  const res = await apiClient.put('/v1/messaging-providers/sms', input, { params: { business_id: businessId } }); return res.data.data;
}
export async function removeSmsConnection(businessId: string): Promise<void> {
  await apiClient.delete('/v1/messaging-providers/sms', { params: { business_id: businessId } });
}
export async function testSmsConnection(businessId: string, to: string): Promise<{ sent: boolean; trial: boolean }> {
  const res = await apiClient.post('/v1/messaging-providers/sms/test', { to }, { params: { business_id: businessId } }); return res.data.data;
}

// ── WhatsApp through Twilio (part 7b): the SMS connection's account ──────────

export interface WhatsAppConnection {
  channel: 'whatsapp';
  provider: 'twilio';
  status: 'active' | 'disabled';
  sender: string | null;
  test_content_sid: string | null;
  has_account: boolean;
  account_type: string | null;
  inbound_url: string | null;
  last_tested_at: string | null;
  last_test_ok: boolean | null;
  last_test_error: string | null;
}

export async function getWhatsAppConnection(businessId: string): Promise<{ connection: WhatsAppConnection | null; has_account: boolean }> {
  const res = await apiClient.get('/v1/messaging-providers/whatsapp', { params: { business_id: businessId } }); return res.data.data;
}
export async function saveWhatsAppConnection(businessId: string, input: { sender: string; test_content_sid?: string }): Promise<WhatsAppConnection> {
  const res = await apiClient.put('/v1/messaging-providers/whatsapp', input, { params: { business_id: businessId } }); return res.data.data;
}
export async function removeWhatsAppConnection(businessId: string): Promise<void> {
  await apiClient.delete('/v1/messaging-providers/whatsapp', { params: { business_id: businessId } });
}
export async function testWhatsAppConnection(businessId: string, to: string): Promise<void> {
  await apiClient.post('/v1/messaging-providers/whatsapp/test', { to }, { params: { business_id: businessId } });
}

// ── The customer's public preference page (no sign-in) ──────────────────────

export interface PreferencePage {
  business_name: string;
  first_name: string | null;
  language: string | null;
  /** subscribed: offers and news; service: service messages (on unless stopped). */
  channels: Array<{ channel: 'email' | 'sms' | 'whatsapp' | 'post'; subscribed: boolean; service: boolean }>;
}
// The page has no login: plain requests (no staff token), as the other public pages; the token in the link is the key.
const API = `${import.meta.env.VITE_API_URL || ''}/api/v1`;

export async function getPreferencePage(token: string): Promise<PreferencePage> {
  const res = await axios.get(`${API}/public/campaign-preferences/${encodeURIComponent(token)}`); return res.data.data;
}
export async function savePreferencePage(token: string, changes: Partial<Record<'email' | 'sms' | 'whatsapp' | 'post', boolean>> & { service?: Partial<Record<'email' | 'sms' | 'whatsapp' | 'post', boolean>> }): Promise<PreferencePage> {
  const res = await axios.put(`${API}/public/campaign-preferences/${encodeURIComponent(token)}`, changes); return res.data.data;
}
