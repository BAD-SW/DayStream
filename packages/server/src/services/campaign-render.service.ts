import sanitizeHtml from 'sanitize-html';
import { CAMPAIGN_PLACEHOLDERS, CAMPAIGN_LINK_TOKENS, measureSms } from '@daystream/shared';
import type { SmsMeasure } from '@daystream/shared';
import { adminPool } from '../db/pool';
import { msgIn } from '../i18n';

/**
 * Rendering campaign messages (Phase 43, design 4.1a, 4.1b and 4.2): the one renderer behind the preview, the
 * test send and the real send, so what the business sees is what arrives. Bodies are cleaned with an allow-list
 * before they are saved; placeholders are filled with escaping; a context placeholder that is empty for a customer
 * disappears with its line.
 */

// ── Cleaning a body (the server's allow-list; the client's editor is not trusted) ─────────────────────────

const IMG_SRC = /^(https?:\/\/|\/storage\/)/i;

const CLEAN: sanitizeHtml.IOptions = {
  allowedTags: ['b', 'strong', 'i', 'em', 'u', 'h3', 'h4', 'ul', 'ol', 'li', 'p', 'br', 'div', 'span', 'a', 'img'],
  allowedAttributes: { a: ['href'], img: ['src', 'alt', 'width', 'style'] },
  allowedSchemes: ['https', 'http', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['https', 'http'] },
  allowProtocolRelative: false,
  allowedStyles: {
    img: {
      width: [/^\d{1,3}%$/],
      'max-width': [/^100%$/],
      height: [/^auto$/],
      display: [/^block$/],
      'margin-left': [/^(0|auto)$/],
      'margin-right': [/^(0|auto)$/],
    },
  },
  // An image must come from the web (https or http) or from DayStream's own storage.
  exclusiveFilter: (frame) => frame.tag === 'img' && !IMG_SRC.test(frame.attribs.src || ''),
};

/** Clean an email or post body: only the editor's formatting, safe links and images survive. */
export function cleanBody(html: string | null | undefined): string {
  return sanitizeHtml(String(html ?? ''), CLEAN);
}

/** Clean plain text (SMS, WhatsApp, a subject): no markup at all, line breaks kept. */
export function cleanText(text: string | null | undefined): string {
  return sanitizeHtml(String(text ?? ''), { allowedTags: [], allowedAttributes: {} })
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

// ── Placeholders ─────────────────────────────────────────────────────────────────────────────────────────

export type Tokens = Record<string, string>;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const TOKEN = /\{\{\s*(\w+)\s*\}\}/g;
/** The placeholders whose line goes when they are empty: what the audience matched (design 4.2). */
const LINE_TOKENS = new Set(CAMPAIGN_PLACEHOLDERS.filter((p) => p.group === 'context' || p.link).map((p) => p.token));
const LINK_TOKENS = new Set(CAMPAIGN_LINK_TOKENS);

const isEmpty = (tokens: Tokens, key: string) => !String(tokens[key] ?? '').trim();

/** Fill an HTML body: values escaped, a link placeholder written as text becomes a link, empty context lines go. */
export function fillHtml(html: string, tokens: Tokens): string {
  let out = html;
  for (const key of LINE_TOKENS) {
    if (!isEmpty(tokens, key)) continue;
    const block = new RegExp(`<(p|div|li|h3|h4)>(?:(?!<\\/?(?:p|div|li|h3|h4)\\b)[\\s\\S])*\\{\\{\\s*${key}\\s*\\}\\}(?:(?!<\\/?(?:p|div|li|h3|h4)\\b)[\\s\\S])*<\\/\\1>`, 'gi');
    out = out.replace(block, '');
  }
  const source = out;
  return source.replace(TOKEN, (_m, key: string, offset: number) => {
    const value = String(tokens[key] ?? '');
    if (!LINK_TOKENS.has(key) || !/^https?:\/\//i.test(value)) return esc(value);
    const before = source.slice(0, offset);
    const insideAttribute = /=\s*["']$/.test(before.slice(-12));
    const insideLink = before.toLowerCase().lastIndexOf('<a ') > before.toLowerCase().lastIndexOf('</a>');
    return insideAttribute || insideLink ? esc(value) : `<a href="${esc(value)}">${esc(value)}</a>`;
  });
}

/** Fill plain text (SMS, WhatsApp, a subject): an empty context placeholder takes its line with it. */
export function fillText(text: string, tokens: Tokens): string {
  const lines = text.split(/\r?\n/).filter((line) => {
    const keys = Array.from(line.matchAll(TOKEN)).map((m) => m[1]);
    return !keys.some((k) => LINE_TOKENS.has(k) && isEmpty(tokens, k));
  });
  return lines.join('\n').replace(TOKEN, (_m, key: string) => String(tokens[key] ?? ''));
}

// ── Branding ─────────────────────────────────────────────────────────────────────────────────────────────

export interface TemplateBranding { logo_url?: string | null; color_primary?: string | null; color_secondary?: string | null }
export interface Branding { businessName: string; logoUrl: string | null; primary: string; secondary: string }

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const DEFAULT_PRIMARY = '#1A1A1A';
const DEFAULT_SECONDARY = '#C9A96E';

/** An address an email program can fetch: DayStream's own files get the public address in front. */
export function absoluteUrl(url: string): string {
  if (!url.startsWith('/storage/')) return url;
  const base = (process.env.API_PUBLIC_URL || process.env.CLIENT_URL || 'http://localhost:4000').replace(/\/$/, '');
  return `${base}${url}`;
}

interface BusinessRow { name: string; address: string | null; phone: string | null; email: string | null; default_language: string | null }

async function business(businessId: string): Promise<BusinessRow | null> {
  const { rows } = await adminPool.query<BusinessRow>(
    'SELECT name, address, phone, email, default_language FROM sys_businesses WHERE id = $1', [businessId]);
  return rows[0] ?? null;
}

/**
 * The template's branding, set on the template (design 4.1, owner 8 Dec 2026): its logo (optional; without one the
 * header shows the business's name) and its two colours (the document-template defaults until set). Without a
 * template (the connection test), the defaults.
 */
export async function resolveBranding(businessId: string, t: TemplateBranding | null): Promise<Branding> {
  const b = await business(businessId);
  const logo = (t?.logo_url || '').trim();
  const pick = (own: string | null | undefined, fallback: string) => (own && HEX.test(own) ? own : fallback);
  return {
    businessName: b?.name ?? '',
    logoUrl: logo && IMG_SRC.test(logo) ? absoluteUrl(logo) : null,
    primary: pick(t?.color_primary, DEFAULT_PRIMARY),
    secondary: pick(t?.color_secondary, DEFAULT_SECONDARY),
  };
}

/** The business's own placeholders (real values, in the preview too). */
export async function businessTokens(businessId: string): Promise<Tokens> {
  const b = await business(businessId);
  return { business_name: b?.name ?? '', business_address: b?.address ?? '', business_phone: b?.phone ?? '', business_email: b?.email ?? '' };
}

// ── The channels ─────────────────────────────────────────────────────────────────────────────────────────

/** Width of the message body in pixels (a 600-pixel email less its padding), for images given as a share. */
const BODY_PX = 552;

/** Images: DayStream's files made absolute, and a pixel width for email programs that ignore percentages. */
function prepareImages(html: string): string {
  return html.replace(/<img\b([^>]*)>/gi, (_m, attrs: string) => {
    let a = attrs.replace(/\ssrc="(\/storage\/[^"]*)"/i, (_s, src: string) => ` src="${absoluteUrl(src)}"`);
    const pct = /width:\s*(\d{1,3})%/i.exec(a);
    if (pct) {
      const px = Math.round((Math.min(100, Math.max(10, Number(pct[1]))) / 100) * BODY_PX);
      a = /\swidth="/i.test(a) ? a.replace(/\swidth="[^"]*"/i, ` width="${px}"`) : `${a} width="${px}"`;
    }
    if (!/style="/i.test(a)) a = `${a} style="max-width:100%;height:auto"`;
    return `<img${a}>`;
  });
}

/** Plain text of an HTML body, for the text part of an email. */
export function htmlToText(html: string): string {
  return html
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => `${label} (${href})`)
    .replace(/<img\b[^>]*alt="([^"]*)"[^>]*>/gi, '[$1]')
    .replace(/<\/(p|div|h3|h4|li)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<li>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();
}

export interface EmailFooter { why: string; stopLabel: string; stopUrl: string | null }

/** The footer every campaign email ends with (design 6): why they get it, and how to stop. */
export function campaignFooter(businessName: string, language: string | null, stopUrl: string | null): EmailFooter {
  return { why: msgIn(language, 'email:campaign.footerWhy', { business: businessName }), stopLabel: msgIn(language, 'email:campaign.footerStop'), stopUrl };
}

/** A complete branded email: the header with the logo or the name, the body, and the unsubscribe footer. */
export function emailDocument(branding: Branding, bodyHtml: string, footer: EmailFooter): { html: string; text: string } {
  const header = branding.logoUrl
    ? `<img src="${esc(branding.logoUrl)}" alt="${esc(branding.businessName)}" style="max-height:48px;max-width:220px;" />`
    : `<span style="color:#ffffff;font-size:20px;font-weight:600;">${esc(branding.businessName)}</span>`;
  const stop = footer.stopUrl ? ` <a href="${esc(footer.stopUrl)}" style="color:${esc(branding.secondary)};">${esc(footer.stopLabel)}</a>` : '';
  const body = prepareImages(bodyHtml);
  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:'Inter',Arial,sans-serif;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;">
    <div style="background:${esc(branding.primary)};padding:20px 24px;min-height:24px;">${header}</div>
    <div style="padding:24px;color:#1a1a1a;font-size:15px;line-height:1.6;">
      ${body}
      <div style="margin-top:24px;padding-top:12px;border-top:2px solid ${esc(branding.secondary)};font-size:12px;color:#666666;">${esc(footer.why)}${stop}</div>
    </div>
  </div>
</body>
</html>`;
  const text = `${htmlToText(body)}\n\n--\n${footer.why}${footer.stopUrl ? ` ${footer.stopLabel}: ${footer.stopUrl}` : ''}`;
  return { html, text };
}

export interface RenderedEmail { subject: string; html: string; text: string }
export interface RenderedSms { text: string; measure: SmsMeasure }
export interface RenderedPost { html: string }

/** An email version filled for one customer (or the samples). */
export function renderEmail(branding: Branding, subject: string, body: string, tokens: Tokens, footer: EmailFooter): RenderedEmail {
  const doc = emailDocument(branding, fillHtml(cleanBody(body), tokens), footer);
  return { subject: fillText(cleanText(subject), tokens).replace(/\s*\n\s*/g, ' ').trim(), ...doc };
}

/** An SMS: the text with the STOP line every campaign SMS ends with (design 4.3), measured as networks count it. */
export function renderSms(body: string, tokens: Tokens, language: string | null): RenderedSms {
  const text = `${fillText(cleanText(body), tokens).trim()}\n${msgIn(language, 'email:campaign.smsStop')}`;
  return { text, measure: measureSms(text) };
}

/** A WhatsApp message's text (its one image or document travels beside it). */
export function renderWhatsApp(body: string, tokens: Tokens): { text: string } {
  return { text: fillText(cleanText(body), tokens).trim() };
}

/** A post version as its printed page: the letterhead, the address block for a window envelope, the body. */
export function renderPost(branding: Branding, body: string, tokens: Tokens): RenderedPost {
  const head = branding.logoUrl
    ? `<img src="${esc(branding.logoUrl)}" alt="${esc(branding.businessName)}" style="max-height:56px;max-width:240px;" />`
    : `<div style="font-size:22px;font-weight:600;color:${esc(branding.primary)};">${esc(branding.businessName)}</div>`;
  const address = [tokens.customer_name, tokens.customer_address].filter((v) => v && v.trim()).map((v) => esc(v).replace(/\n/g, '<br>')).join('<br>');
  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:15mm;background:#ffffff;">
<div style="font-family:'Inter',Arial,sans-serif;color:#1a1a1a;font-size:14px;line-height:1.6;">
  <div style="border-bottom:2px solid ${esc(branding.secondary)};padding-bottom:12px;margin-bottom:24px;">${head}</div>
  <div style="min-height:90px;margin-bottom:24px;">${address}</div>
  <div>${prepareImages(fillHtml(cleanBody(body), tokens))}</div>
</div>
</body>
</html>`;
  return { html };
}
