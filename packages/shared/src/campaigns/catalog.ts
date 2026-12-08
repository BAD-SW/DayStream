/**
 * Campaign templates (Phase 43, design 4): the channels, the placeholder catalog and each channel's rules.
 * Labels, descriptions and sample values of the placeholders are in the campaigns translations
 * (`placeholders.<token>.label|description|sample`), so the preview's sample data is in the language shown.
 */

export const CAMPAIGN_CHANNELS = ['email', 'sms', 'whatsapp', 'post'] as const;
export type CampaignChannel = typeof CAMPAIGN_CHANNELS[number];
export const isCampaignChannel = (v: unknown): v is CampaignChannel =>
  typeof v === 'string' && (CAMPAIGN_CHANNELS as readonly string[]).includes(v);

export type CampaignPlaceholderGroup = 'customer' | 'business' | 'context';
export interface CampaignPlaceholder { token: string; group: CampaignPlaceholderGroup; link?: boolean }

/** The go-live catalog (design 4.2). Context placeholders are filled from the row the audience matched (part 4). */
export const CAMPAIGN_PLACEHOLDERS: readonly CampaignPlaceholder[] = [
  { token: 'customer_first_name', group: 'customer' },
  { token: 'customer_last_name', group: 'customer' },
  { token: 'customer_name', group: 'customer' },
  { token: 'customer_email', group: 'customer' },
  { token: 'customer_phone', group: 'customer' },
  { token: 'customer_address', group: 'customer' },
  { token: 'business_name', group: 'business' },
  { token: 'business_address', group: 'business' },
  { token: 'business_phone', group: 'business' },
  { token: 'business_email', group: 'business' },
  { token: 'sessions_left', group: 'context' },
  { token: 'package_name', group: 'context' },
  { token: 'membership_name', group: 'context' },
  { token: 'membership_ends', group: 'context' },
  { token: 'last_visit_date', group: 'context' },
  { token: 'next_appointment', group: 'context' },
  { token: 'event_name', group: 'context' },
  { token: 'event_date', group: 'context' },
];
export const CAMPAIGN_PLACEHOLDER_TOKENS: readonly string[] = CAMPAIGN_PLACEHOLDERS.map((p) => p.token);
export const CAMPAIGN_LINK_TOKENS: readonly string[] = CAMPAIGN_PLACEHOLDERS.filter((p) => p.link).map((p) => p.token);

/** Each channel's limits (design 4.3). */
export const CAMPAIGN_RULES = {
  email: { subjectMax: 300, attachmentsMaxBytes: 5 * 1024 * 1024, attachmentTypes: ['application/pdf', 'image/png', 'image/jpeg'] },
  sms: { maxParts: 10 },
  whatsapp: { bodyMax: 1024, mediaMax: 1, mediaTypes: ['image/png', 'image/jpeg', 'application/pdf'] },
  post: {},
  bodyImageMaxBytes: 5 * 1024 * 1024,
  bodyImageTypes: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
} as const;

/** The characters an SMS can carry in the GSM 7-bit alphabet (two of them, the extension set, count double). */
const GSM_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXTENDED = '^{}\\[~]|€\f';

export interface SmsMeasure { characters: number; parts: number; encoding: 'gsm' | 'unicode'; perPart: number }

/**
 * How long an SMS is and how many parts it is sent as: 160 GSM characters in one part (153 a part when longer),
 * or 70 in Unicode (67 a part when longer), as phone networks count them.
 */
export function measureSms(text: string): SmsMeasure {
  let gsm = true;
  let units = 0;
  for (const ch of text) {
    if (GSM_BASIC.includes(ch)) units += 1;
    else if (GSM_EXTENDED.includes(ch)) units += 2;
    else { gsm = false; break; }
  }
  if (!gsm) {
    // UCS-2 counts UTF-16 code units (an emoji is two).
    const n = text.length;
    return { characters: n, parts: n === 0 ? 0 : n <= 70 ? 1 : Math.ceil(n / 67), encoding: 'unicode', perPart: n <= 70 ? 70 : 67 };
  }
  return { characters: units, parts: units === 0 ? 0 : units <= 160 ? 1 : Math.ceil(units / 153), encoding: 'gsm', perPart: units <= 160 ? 160 : 153 };
}
