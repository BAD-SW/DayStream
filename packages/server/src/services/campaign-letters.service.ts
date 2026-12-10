import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { parseDocument } from 'htmlparser2';
import type { ChildNode, Element } from 'domhandler';
import { adminPool } from '../db/pool';
import { msgIn } from '../i18n';
import { storage } from './storage.service';
import { safeColor } from './document-pdf';
import { resolveBranding } from './campaign-render.service';
import { preferenceUrl } from './campaign-preferences.service';

/**
 * Print-ready letters (Phase 43 part 7c; design 5.3). Each post delivery keeps its letter as made at the run (the
 * message filled for the customer, and the address); the PDF is drawn from those each time it is downloaded, on A4 or
 * US Letter, with the address where a window envelope shows it. The template's HTML is drawn with pdfkit directly:
 * paragraphs, headings, bold, italic, underline, lists, line breaks and images; anything else as text.
 */

export type PaperSize = 'a4' | 'letter';
type Doc = InstanceType<typeof PDFDocument>;

const MM = 72 / 25.4;
const IN = 72;

interface Layout {
  size: 'A4' | 'LETTER';
  margin: number;
  /** The address block, where the envelope's window is. */
  address: { x: number; y: number; width: number };
  /** Where the message starts, below the window area. */
  bodyTop: number;
}

const LAYOUTS: Record<PaperSize, Layout> = {
  // A DL window envelope (DIN 5008): the window 20 mm from the left, the address from about 50 mm down.
  a4: { size: 'A4', margin: 20 * MM, address: { x: 20 * MM, y: 50 * MM, width: 80 * MM }, bodyTop: 100 * MM },
  // A #10 window envelope, the letter folded in three: 7/8 in from the left, about 2 in down.
  letter: { size: 'LETTER', margin: 0.875 * IN, address: { x: 0.875 * IN, y: 2 * IN, width: 4 * IN }, bodyTop: 3.75 * IN },
};

/** The business's usual paper: US Letter in the Americas' time zones (the US, Canada, Mexico...), A4 elsewhere. */
export function paperFor(timezone: string | null | undefined): PaperSize {
  return (timezone || '').startsWith('America/') ? 'letter' : 'a4';
}

// ── The template's HTML, drawn with pdfkit ───────────────────────────────────────────────────────────────

interface Span { text: string; bold: boolean; italic: boolean; underline: boolean }
type Block =
  | { kind: 'text'; spans: Span[]; size: number; indent: number; bullet: string | null; gap: number }
  | { kind: 'image'; src: string; widthPct: number | null };

const HEADING: Record<string, number> = { h1: 18, h2: 16, h3: 14, h4: 12 };
const BLOCK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'li', 'blockquote']);

const isElement = (n: ChildNode): n is Element => n.type === 'tag';
const decode = (s: string) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** The HTML as blocks of styled text and images, in order. */
export function htmlBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  let spans: Span[] = [];
  let size = 11; let indent = 0; let bullet: string | null = null;
  const flush = (gap = 6) => {
    const text = spans.map((s) => s.text).join('');
    if (text.trim()) blocks.push({ kind: 'text', spans: spans.map((s) => ({ ...s })), size, indent, bullet, gap });
    spans = []; bullet = null;
  };
  const walk = (nodes: ChildNode[], style: Omit<Span, 'text'>, listDepth: number) => {
    for (const n of nodes) {
      if (n.type === 'text') {
        const text = decode(n.data).replace(/\s+/g, ' ');
        if (text) spans.push({ text, ...style });
        continue;
      }
      if (!isElement(n)) continue;
      const tag = n.name.toLowerCase();
      if (tag === 'br') { spans.push({ text: '\n', ...style }); continue; }
      if (tag === 'img') {
        flush();
        const width = /width:\s*(\d{1,3})%/i.exec(n.attribs.style || '');
        if (n.attribs.src) blocks.push({ kind: 'image', src: n.attribs.src, widthPct: width ? Number(width[1]) : null });
        continue;
      }
      if (tag === 'ul' || tag === 'ol') {
        flush();
        let i = 0;
        for (const li of n.children) {
          if (!isElement(li) || li.name.toLowerCase() !== 'li') continue;
          i += 1;
          indent = 14 * (listDepth + 1);
          walk(li.children, style, listDepth + 1);
          bullet = tag === 'ol' ? `${i}.` : '•';
          flush(3);
          indent = 14 * listDepth;
        }
        flush();
        continue;
      }
      const next = {
        bold: style.bold || tag === 'strong' || tag === 'b' || tag in HEADING,
        italic: style.italic || tag === 'em' || tag === 'i',
        underline: style.underline || tag === 'u' || tag === 'a',
      };
      if (BLOCK_TAGS.has(tag)) {
        flush();
        const before = size;
        if (tag in HEADING) size = HEADING[tag];
        walk(n.children, next, listDepth);
        flush(tag in HEADING ? 4 : 8);
        size = before;
      } else {
        walk(n.children, next, listDepth);
      }
    }
  };
  walk(parseDocument(html).children, { bold: false, italic: false, underline: false }, 0);
  flush();
  return blocks;
}

const fontOf = (s: Span) => (s.bold && s.italic ? 'Helvetica-BoldOblique' : s.bold ? 'Helvetica-Bold' : s.italic ? 'Helvetica-Oblique' : 'Helvetica');

/** An image from DayStream's storage (/storage/…) or an https link, scaled for print; null when it cannot be read. */
async function imageOf(src: string, cache: Map<string, Buffer | null>): Promise<Buffer | null> {
  if (cache.has(src)) return cache.get(src)!;
  let raw: Buffer | null = null;
  try {
    const local = /^(?:https?:\/\/[^/]+)?\/storage\/(.+)$/i.exec(src);
    if (local && !/(^|\/)private(\/|$)/i.test(local[1])) raw = await storage.read(decodeURIComponent(local[1]));
    else if (/^https:\/\//i.test(src)) {
      const res = await fetch(src, { signal: AbortSignal.timeout(5000) });
      if (res.ok && /^image\//i.test(res.headers.get('content-type') || '')) raw = Buffer.from(await res.arrayBuffer());
    }
  } catch { raw = null; }
  const out = raw && raw.length <= 10_000_000
    ? await sharp(raw).resize({ width: 1600, withoutEnlargement: true }).png().toBuffer().catch(() => null)
    : null;
  cache.set(src, out);
  return out;
}

async function drawBody(doc: Doc, blocks: Block[], left: number, width: number, images: Map<string, Buffer | null>): Promise<void> {
  for (const b of blocks) {
    if (b.kind === 'image') {
      const img = await imageOf(b.src, images);
      if (!img) continue;
      const meta = await sharp(img).metadata();
      const w = Math.min(width, width * ((b.widthPct ?? 100) / 100));
      const h = meta.width && meta.height ? (w * meta.height) / meta.width : w / 2;
      const fit = Math.min(1, 260 / h);
      if (doc.y + h * fit > doc.page.height - doc.page.margins.bottom) doc.addPage();
      doc.image(img, left, doc.y, { width: w * fit });
      doc.y += h * fit + 8;
      continue;
    }
    const x = left + b.indent;
    const w = width - b.indent;
    doc.fontSize(b.size);
    if (b.bullet) doc.font('Helvetica').text(b.bullet, x - 12, doc.y, { width: 12, continued: false, lineBreak: false }).moveUp();
    b.spans.forEach((s, i) => {
      doc.font(fontOf(s));
      const opts = { width: w, continued: i < b.spans.length - 1, underline: s.underline, lineGap: 2 };
      if (i === 0) doc.text(s.text.replace(/^ /, ''), x, doc.y, opts); else doc.text(s.text, opts);
    });
    doc.y += b.gap;
  }
}

// ── The letters of a send ────────────────────────────────────────────────────────────────────────────────

interface LetterRow { id: string; customer_id: string | null; address: string | null; letter_html: string | null; language: string | null; first_name: string | null; last_name: string | null }

async function lettersOf(businessId: string, campaignId: string, runId: string): Promise<LetterRow[]> {
  const { rows } = await adminPool.query<LetterRow>(
    `SELECT d.id, d.customer_id, d.address, d.letter_html, d.language, c.first_name, c.last_name
       FROM cmp_deliveries d LEFT JOIN cus_customers c ON c.id = d.customer_id
      WHERE d.business_id = $1 AND d.campaign_id = $2 AND d.run_id = $3 AND d.channel = 'post' AND d.status = 'produced'
      ORDER BY lower(COALESCE(c.last_name, '')), lower(COALESCE(c.first_name, '')), d.id`, [businessId, campaignId, runId]);
  return rows;
}

/** How many letters a send has (for Results). */
export async function letterCount(businessId: string, campaignId: string, runId: string): Promise<number> {
  return (await lettersOf(businessId, campaignId, runId)).length;
}

const nameOf = (r: LetterRow) => [r.first_name, r.last_name].filter(Boolean).join(' ');

/** The send's letters as one PDF, one letter per customer, each from a new page. Null when it has none. */
export async function lettersPdf(businessId: string, campaignId: string, runId: string, sizeIn?: PaperSize): Promise<{ pdf: Buffer; size: PaperSize; count: number } | null> {
  const letters = await lettersOf(businessId, campaignId, runId);
  if (!letters.length) return null;
  const { rows: info } = await adminPool.query<{ name: string; timezone: string | null; logo_url: string | null; color_primary: string | null; color_secondary: string | null }>(
    `SELECT b.name, b.timezone, t.logo_url, t.color_primary, t.color_secondary
       FROM cmp_campaigns m JOIN sys_businesses b ON b.id = m.business_id LEFT JOIN cmp_templates t ON t.id = m.template_id
      WHERE m.id = $1 AND m.business_id = $2`, [campaignId, businessId]);
  const biz = info[0];
  const size = sizeIn ?? paperFor(biz?.timezone);
  const layout = LAYOUTS[size];
  const branding = await resolveBranding(businessId, biz ? { logo_url: biz.logo_url, color_primary: biz.color_primary, color_secondary: biz.color_secondary } : null);
  const logo = branding.logoUrl ? await imageOf(branding.logoUrl, new Map()) : null;
  const primary = safeColor(branding.primary, '#1a1a1a');
  const secondary = safeColor(branding.secondary, '#999999');
  const images = new Map<string, Buffer | null>();

  const doc = new PDFDocument({ size: layout.size, margins: { top: layout.margin, bottom: layout.margin, left: layout.margin, right: layout.margin }, autoFirstPage: false });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const left = layout.margin;
  for (const l of letters) {
    doc.addPage();
    const width = doc.page.width - layout.margin * 2;
    // The letterhead, above the window.
    if (logo) doc.image(logo, left, layout.margin, { fit: [180, 48] });
    else doc.font('Helvetica-Bold').fontSize(16).fillColor(primary).text(branding.businessName, left, layout.margin, { width });
    const line = layout.margin + 56;
    doc.moveTo(left, line).lineTo(left + width, line).lineWidth(1.5).strokeColor(secondary).stroke();
    // The address, where the envelope's window shows it.
    doc.font('Helvetica').fontSize(11).fillColor('#1a1a1a')
      .text([nameOf(l), l.address ?? ''].filter((s) => s.trim()).join('\n'), layout.address.x, layout.address.y, { width: layout.address.width, lineGap: 1 });
    // The message.
    doc.y = layout.bodyTop;
    await drawBody(doc, htmlBlocks(l.letter_html ?? ''), left, width, images);
    // How to stop letters (design 5.3).
    if (l.customer_id) {
      const stop = msgIn(l.language, 'email:campaign.postStop', { business: branding.businessName, link: preferenceUrl(l.customer_id) });
      doc.font('Helvetica').fontSize(8).fillColor('#666666');
      const y = Math.max(doc.y + 12, doc.page.height - layout.margin - 20);
      if (y + 20 > doc.page.height - doc.page.margins.bottom + 20) doc.addPage();
      doc.text(stop, left, Math.min(y, doc.page.height - layout.margin - 20), { width });
      doc.fillColor('#1a1a1a');
    }
  }
  doc.end();
  return { pdf: await done, size, count: letters.length };
}

const csvCell = (v: string) => (/[",\n\r;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The send's list of letters as CSV: name, the address lines, language. */
export async function lettersCsv(businessId: string, campaignId: string, runId: string, headers: { name: string; line1: string; line2: string; language: string }): Promise<string> {
  const letters = await lettersOf(businessId, campaignId, runId);
  const lines = [[headers.name, headers.line1, headers.line2, headers.language].map(csvCell).join(',')];
  for (const l of letters) {
    const [first = '', ...rest] = (l.address ?? '').split('\n');
    lines.push([nameOf(l), first, rest.join(' ').trim(), l.language ?? ''].map(csvCell).join(','));
  }
  // A byte order mark, so spreadsheet programs read accents correctly.
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

/** Mark the send as posted (the date recorded), or not. */
export async function markPosted(businessId: string, campaignId: string, runId: string, posted: boolean, actorId: string): Promise<{ posted_at: string | null }> {
  const { rows } = await adminPool.query<{ posted_at: Date | null }>(
    `UPDATE cmp_runs SET posted_at = CASE WHEN $4 THEN COALESCE(posted_at, NOW()) ELSE NULL END, posted_by = CASE WHEN $4 THEN $5::uuid ELSE NULL END
      WHERE id = $3 AND campaign_id = $2 AND business_id = $1 RETURNING posted_at`, [businessId, campaignId, runId, posted, actorId]);
  return { posted_at: rows[0]?.posted_at ? rows[0].posted_at.toISOString() : null };
}
