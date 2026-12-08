import { useRef, useEffect, useCallback, useState, forwardRef, useImperativeHandle } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../feedback/Modal';
import { Button } from '../actions/Button';

/**
 * A small, dependency-free rich-text editor for document body content.
 *
 * Scope is deliberately constrained to formatting that survives BOTH email and
 * PDF rendering: bold, italic, underline, bullet/numbered lists, and a couple of
 * semantic heading sizes. We intentionally do NOT expose arbitrary font family
 * or pixel font sizes — the business's brand/theme owns typography, and free
 * fonts break in email clients. The value is a constrained HTML subset.
 *
 * Content is held in a contentEditable surface. On every change we read innerHTML,
 * run it through a whitelist sanitizer (allowed tags only, no attributes), and
 * hand the clean HTML to the parent. That keeps the XSS surface minimal without
 * pulling in a sanitizer dependency.
 *
 * With `allowMedia` (campaign templates, Phase 43 design 4.1a) the editor also takes links and images. An image is
 * a container: selected with a click, it can be resized (a share of the message's width), aligned, given its
 * alternative text, replaced or removed. The server cleans the body again before saving.
 */

/** Tags we keep. Everything else is unwrapped; all attributes are stripped. */
const ALLOWED_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'H3', 'H4', 'UL', 'OL', 'LI', 'P', 'BR', 'DIV', 'SPAN']);
const MEDIA_TAGS = new Set([...ALLOWED_TAGS, 'A', 'IMG']);

const SAFE_HREF = /^(https?:\/\/|mailto:|tel:|\{\{\s*\w+\s*\}\}$)/i;
const SAFE_SRC = /^(https?:\/\/|\/storage\/)/i;
/** The message body's width in pixels (600 less padding), for email programs that ignore percentages. */
const BODY_PX = 552;

export type ImageAlign = 'left' | 'center' | 'right';

/** The one way an image's size and alignment are written, so the editor and the sanitizer agree exactly. */
function imageStyle(width: number, align: ImageAlign): string {
  const margins = align === 'left' ? 'margin-left:0;margin-right:auto' : align === 'right' ? 'margin-left:auto;margin-right:0' : 'margin-left:auto;margin-right:auto';
  return `width:${width}%;max-width:100%;height:auto;display:block;${margins}`;
}
function readImage(img: HTMLImageElement): { width: number; align: ImageAlign } {
  const w = Number.parseInt(img.style.width, 10);
  const width = Number.isFinite(w) ? Math.min(100, Math.max(10, w)) : 100;
  const left = img.style.marginLeft, right = img.style.marginRight;
  const align: ImageAlign = left === 'auto' && right !== 'auto' ? 'right' : left !== 'auto' && right === 'auto' ? 'left' : 'center';
  return { width, align };
}
function applyImage(img: HTMLImageElement, width: number, align: ImageAlign) {
  img.setAttribute('width', String(Math.round((width / 100) * BODY_PX)));
  img.setAttribute('style', imageStyle(width, align));
}

/**
 * Whitelist-sanitize an HTML fragment: drop disallowed elements (keeping their
 * text), and remove every attribute (so no style/onclick/href can ride along).
 * With `media`, safe links (href only) and images (src, alt and their size and alignment) are kept.
 */
export function sanitizeRichText(html: string, options: { media?: boolean } = {}): string {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstChild as HTMLElement | null;
  if (!root) return '';
  const allowed = options.media ? MEDIA_TAGS : ALLOWED_TAGS;

  const walk = (node: Node) => {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        walk(el);
        if (!allowed.has(el.tagName)) {
          // Unwrap: replace the element with its children.
          while (el.firstChild) node.insertBefore(el.firstChild, el);
          node.removeChild(el);
        } else if (el.tagName === 'IMG') {
          const img = el as HTMLImageElement;
          const src = img.getAttribute('src') || '';
          if (!SAFE_SRC.test(src)) { node.removeChild(img); continue; }
          const alt = img.getAttribute('alt') || '';
          const { width, align } = readImage(img);
          for (const attr of Array.from(img.attributes)) img.removeAttribute(attr.name);
          img.setAttribute('src', src);
          img.setAttribute('alt', alt);
          applyImage(img, width, align);
        } else if (el.tagName === 'A') {
          const href = (el.getAttribute('href') || '').trim();
          for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
          if (SAFE_HREF.test(href)) el.setAttribute('href', href);
          else { while (el.firstChild) node.insertBefore(el.firstChild, el); node.removeChild(el); }
        } else {
          // Strip every attribute.
          for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
        }
      }
    }
  };
  walk(root);
  return root.innerHTML;
}

export interface RichTextEditorHandle {
  /** Insert plain text at the current caret (used by placeholder chips). */
  insertText: (text: string) => void;
  /** Focus the editable surface. */
  focus: () => void;
}

interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  onFocus?: () => void;
  ariaLabel?: string;
  minHeight?: number;
  /** Links and images (campaign templates). Off by default: document templates stay text only. */
  allowMedia?: boolean;
  /** Upload an image chosen from the computer; returns its address. Without it, images are added by link only. */
  onUploadImage?: (file: File) => Promise<string>;
}

type Command = { cmd: string; arg?: string; labelKey: string; titleKey: string };

const TOOLBAR: Command[] = [
  { cmd: 'bold', labelKey: 'richText.boldLabel', titleKey: 'richText.bold' },
  { cmd: 'italic', labelKey: 'richText.italicLabel', titleKey: 'richText.italic' },
  { cmd: 'underline', labelKey: 'richText.underlineLabel', titleKey: 'richText.underline' },
  { cmd: 'formatBlock', arg: 'H3', labelKey: 'richText.heading', titleKey: 'richText.heading' },
  { cmd: 'formatBlock', arg: 'H4', labelKey: 'richText.subheading', titleKey: 'richText.subheading' },
  { cmd: 'formatBlock', arg: 'P', labelKey: 'richText.normal', titleKey: 'richText.normalText' },
  { cmd: 'insertUnorderedList', labelKey: 'richText.bulletListLabel', titleKey: 'richText.bulletList' },
  { cmd: 'insertOrderedList', labelKey: 'richText.numberedListLabel', titleKey: 'richText.numberedList' },
  { cmd: 'removeFormat', labelKey: 'richText.clearLabel', titleKey: 'richText.clearFormatting' },
];

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A typed address made usable: "www.example.com" becomes https; only web, email and phone links are taken. */
function normaliseHref(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (SAFE_HREF.test(s)) return s;
  if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(s)) return `https://${s}`;
  return null;
}

export const RichTextEditor = forwardRef<RichTextEditorHandle, RichTextEditorProps>(
  function RichTextEditor({ value, onChange, onFocus, ariaLabel, minHeight = 180, allowMedia = false, onUploadImage }, ref) {
    const { t } = useTranslation('common');
    const editableRef = useRef<HTMLDivElement>(null);
    const surfaceRef = useRef<HTMLDivElement>(null);
    // Where the caret was when a toolbar button was pressed, so a link or image goes there.
    const savedRange = useRef<Range | null>(null);
    // The selected image, by its place among the body's images (the element itself may be redrawn).
    const [selected, setSelected] = useState<number | null>(null);
    const [frame, setFrame] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
    const [linkOpen, setLinkOpen] = useState(false);
    const [imageOpen, setImageOpen] = useState<'insert' | 'replace' | null>(null);
    const [, setRedraws] = useState(0);

    // Keep the DOM in sync when the value changes from outside (e.g. loading a
    // template), but never while the user is typing in this field (that would
    // reset the caret). We compare against current innerHTML to decide.
    useEffect(() => {
      const el = editableRef.current;
      if (el && el.innerHTML !== value) {
        el.innerHTML = value;
      }
    }, [value]);

    const emit = useCallback(() => {
      const el = editableRef.current;
      if (el) onChange(sanitizeRichText(el.innerHTML, { media: allowMedia }));
    }, [onChange, allowMedia]);

    const images = () => Array.from(editableRef.current?.querySelectorAll('img') ?? []);
    const selectedImage = (): HTMLImageElement | null => (selected == null ? null : images()[selected] ?? null);

    // The outline drawn over the selected image (drawn beside the content, so the content is never changed by it).
    useEffect(() => {
      const img = selectedImage();
      const surface = surfaceRef.current;
      if (!img || !surface) { setFrame((f) => (f ? null : f)); return; }
      const a = img.getBoundingClientRect(), b = surface.getBoundingClientRect();
      const next = { top: Math.round(a.top - b.top), left: Math.round(a.left - b.left), width: Math.round(a.width), height: Math.round(a.height) };
      // Only when it moved: setting it every time would draw forever.
      setFrame((f) => (f && f.top === next.top && f.left === next.left && f.width === next.width && f.height === next.height ? f : next));
    });
    // An image that has not loaded yet has no size: draw the outline again once it has.
    useEffect(() => {
      const el = editableRef.current;
      if (!el || !allowMedia) return;
      const redraw = () => setRedraws((n) => n + 1);
      el.addEventListener('load', redraw, true);
      return () => el.removeEventListener('load', redraw, true);
    }, [allowMedia]);

    const exec = (c: Command) => {
      editableRef.current?.focus();
      // execCommand is deprecated but still the only cross-browser, dependency-free
      // way to format a contentEditable region; acceptable for this constrained set.
      document.execCommand(c.cmd, false, c.arg);
      emit();
    };

    const saveRange = () => {
      const sel = window.getSelection();
      const el = editableRef.current;
      savedRange.current = sel && sel.rangeCount && el && el.contains(sel.getRangeAt(0).commonAncestorContainer) ? sel.getRangeAt(0).cloneRange() : null;
    };
    const restoreRange = () => {
      const el = editableRef.current;
      if (!el) return;
      el.focus();
      const sel = window.getSelection();
      if (!sel) return;
      sel.removeAllRanges();
      if (savedRange.current) sel.addRange(savedRange.current);
      else { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); sel.addRange(r); }
    };

    useImperativeHandle(ref, () => ({
      insertText: (text: string) => {
        editableRef.current?.focus();
        document.execCommand('insertText', false, text);
        emit();
      },
      focus: () => editableRef.current?.focus(),
    }), [emit]);

    const insertLink = (href: string, text: string) => {
      restoreRange();
      const sel = window.getSelection();
      if (sel && sel.rangeCount && !sel.getRangeAt(0).collapsed) document.execCommand('createLink', false, href);
      else document.execCommand('insertHTML', false, `<a href="${escAttr(href)}">${escAttr(text || href)}</a>`);
      emit();
    };
    const insertImage = (src: string, alt: string) => {
      if (imageOpen === 'replace') {
        const img = selectedImage();
        if (img) { img.setAttribute('src', src); img.setAttribute('alt', alt); emit(); }
        return;
      }
      restoreRange();
      const html = `<img src="${escAttr(src)}" alt="${escAttr(alt)}" width="${BODY_PX}" style="${imageStyle(100, 'center')}">`;
      document.execCommand('insertHTML', false, html);
      emit();
      // The new image is selected, ready to be sized.
      const list = images();
      const i = list.findIndex((im) => im.getAttribute('src') === src);
      setSelected(i >= 0 ? i : null);
    };

    const changeImage = (patch: Partial<{ width: number; align: ImageAlign; alt: string }>) => {
      const img = selectedImage();
      if (!img) return;
      const now = readImage(img);
      applyImage(img, patch.width ?? now.width, patch.align ?? now.align);
      if (patch.alt !== undefined) img.setAttribute('alt', patch.alt);
      emit();
    };
    const removeImage = () => {
      const img = selectedImage();
      if (!img) return;
      img.remove();
      setSelected(null);
      emit();
    };

    const onSurfaceClick = (e: React.MouseEvent) => {
      if (!allowMedia) return;
      const target = e.target as HTMLElement;
      if (target.tagName === 'IMG') { setSelected(images().indexOf(target as HTMLImageElement)); return; }
      setSelected(null);
    };

    const img = allowMedia ? selectedImage() : null;
    const imgState = img ? readImage(img) : null;

    return (
      <div style={styles.wrap}>
        <div style={styles.toolbar} role="toolbar" aria-label={t('richText.textFormatting')}>
          {TOOLBAR.map((c) => (
            <button
              key={c.titleKey}
              type="button"
              title={t(c.titleKey)}
              aria-label={t(c.titleKey)}
              style={styles.toolBtn}
              // Use onMouseDown + preventDefault so the editor keeps its selection.
              onMouseDown={(e) => { e.preventDefault(); exec(c); }}
            >
              {t(c.labelKey)}
            </button>
          ))}
          {allowMedia && (
            <>
              <button type="button" title={t('richText.link')} aria-label={t('richText.link')} style={styles.toolBtn}
                onMouseDown={(e) => { e.preventDefault(); saveRange(); setLinkOpen(true); }}>{t('richText.linkLabel')}</button>
              <button type="button" title={t('richText.image')} aria-label={t('richText.image')} style={styles.toolBtn}
                onMouseDown={(e) => { e.preventDefault(); saveRange(); setImageOpen('insert'); }}>{t('richText.imageLabel')}</button>
            </>
          )}
        </div>

        {img && imgState && (
          <div style={styles.imagePanel} role="group" aria-label={t('richText.imageSelected')}>
            <label style={styles.panelField}>
              <span>{t('richText.imageWidth')}</span>
              <input type="range" min={10} max={100} step={5} value={imgState.width} aria-valuetext={`${imgState.width}%`}
                onChange={(e) => changeImage({ width: Number(e.target.value) })} />
              <span style={styles.panelValue}>{imgState.width}%</span>
            </label>
            <div style={styles.panelField} role="radiogroup" aria-label={t('richText.imageAlign')}>
              {(['left', 'center', 'right'] as const).map((a) => (
                <button key={a} type="button" role="radio" aria-checked={imgState.align === a}
                  style={{ ...styles.toolBtn, ...(imgState.align === a ? styles.toolBtnOn : {}) }}
                  onClick={() => changeImage({ align: a })}>{t(`richText.align.${a}`)}</button>
              ))}
            </div>
            <label style={styles.panelField}>
              <span>{t('richText.imageAlt')}</span>
              <input style={styles.panelInput} value={img.getAttribute('alt') || ''} onChange={(e) => changeImage({ alt: e.target.value })} />
            </label>
            <div style={styles.panelField}>
              <button type="button" style={styles.toolBtn} onClick={() => setImageOpen('replace')}>{t('richText.replaceImage')}</button>
              <button type="button" style={styles.toolBtn} onClick={removeImage}>{t('richText.removeImage')}</button>
              <button type="button" style={styles.toolBtn} onClick={() => setSelected(null)}>{t('richText.doneImage')}</button>
            </div>
          </div>
        )}

        <div ref={surfaceRef} style={styles.surface}>
          <div
            ref={editableRef}
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label={ariaLabel}
            style={{ ...styles.editable, minHeight }}
            onInput={emit}
            onBlur={emit}
            onFocus={onFocus}
            onClick={onSurfaceClick}
          />
          {frame && <div aria-hidden="true" style={{ ...styles.frame, top: frame.top, left: frame.left, width: frame.width, height: frame.height }} />}
        </div>
        {allowMedia && <p style={styles.hint}>{t('richText.imageHint')}</p>}

        {linkOpen && <LinkDialog onClose={() => setLinkOpen(false)} onInsert={(href, text) => { setLinkOpen(false); insertLink(href, text); }} />}
        {imageOpen && (
          <ImageDialog replace={imageOpen === 'replace'} initialAlt={imageOpen === 'replace' ? img?.getAttribute('alt') || '' : ''}
            onUpload={onUploadImage} onClose={() => setImageOpen(null)}
            onInsert={(src, alt) => { insertImage(src, alt); setImageOpen(null); }} />
        )}
      </div>
    );
  },
);

function LinkDialog({ onClose, onInsert }: { onClose: () => void; onInsert: (href: string, text: string) => void }) {
  const { t } = useTranslation('common');
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const submit = () => { const href = normaliseHref(url); if (!href) { setBad(true); return; } onInsert(href, text.trim()); };
  return (
    <Modal open onClose={onClose} title={t('richText.linkTitle')} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button onClick={submit}>{t('richText.insert')}</Button></>}>
      <div style={styles.dialog}>
        <label style={styles.dialogField}>{t('richText.linkUrl')}
          <input style={styles.panelInput} value={url} autoFocus placeholder={t('richText.urlPlaceholder')} aria-invalid={bad}
            onChange={(e) => { setUrl(e.target.value); setBad(false); }} onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} /></label>
        {bad && <span style={styles.error} role="alert">{t('richText.linkInvalid')}</span>}
        <label style={styles.dialogField}>{t('richText.linkText')}
          <input style={styles.panelInput} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <span style={styles.hint}>{t('richText.linkTextHint')}</span>
      </div>
    </Modal>
  );
}

function ImageDialog({ replace, initialAlt, onUpload, onClose, onInsert }: {
  replace: boolean; initialAlt: string; onUpload?: (file: File) => Promise<string>; onClose: () => void; onInsert: (src: string, alt: string) => void;
}) {
  const { t } = useTranslation('common');
  const [mode, setMode] = useState<'upload' | 'link'>(onUpload ? 'upload' : 'link');
  const [url, setUrl] = useState('');
  const [alt, setAlt] = useState(initialAlt);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async () => {
    setProblem(null);
    if (mode === 'link') {
      if (!/^https:\/\//i.test(url.trim())) { setProblem(t('richText.imageInvalid')); return; }
      onInsert(url.trim(), alt.trim());
      return;
    }
    if (!file || !onUpload) { setProblem(t('richText.imageChoose')); return; }
    setBusy(true);
    try { onInsert(await onUpload(file), alt.trim()); }
    catch (err: unknown) {
      const data = (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data;
      setProblem(data?.error?.message || t('richText.uploadFailed'));
    } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={t(replace ? 'richText.replaceImage' : 'richText.imageTitle')} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button onClick={() => { void submit(); }} loading={busy}>{t(replace ? 'richText.replace' : 'richText.insert')}</Button></>}>
      <div style={styles.dialog}>
        {onUpload && (
          <div style={styles.panelField} role="radiogroup" aria-label={t('richText.imageSource')}>
            <label style={styles.radio}><input type="radio" checked={mode === 'upload'} onChange={() => setMode('upload')} /> {t('richText.imageUpload')}</label>
            <label style={styles.radio}><input type="radio" checked={mode === 'link'} onChange={() => setMode('link')} /> {t('richText.imageLink')}</label>
          </div>
        )}
        {mode === 'upload'
          ? <label style={styles.dialogField}>{t('richText.imageFile')}
              <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
          : <label style={styles.dialogField}>{t('richText.imageUrl')}
              <input style={styles.panelInput} value={url} placeholder={t('richText.urlPlaceholder')} onChange={(e) => setUrl(e.target.value)} /></label>}
        <label style={styles.dialogField}>{t('richText.imageAlt')}
          <input style={styles.panelInput} value={alt} onChange={(e) => setAlt(e.target.value)} /></label>
        <span style={styles.hint}>{t('richText.imageAltHint')}</span>
        {problem && <span style={styles.error} role="alert">{problem}</span>}
      </div>
    </Modal>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md, 8px)', background: 'var(--color-surface)', overflow: 'hidden' },
  toolbar: { display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '6px 8px', borderBottom: '1px solid var(--color-border)', background: 'var(--color-background)' },
  toolBtn: { padding: '4px 8px', fontSize: 'var(--font-size-xs)', fontWeight: 600, border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm, 4px)', background: 'var(--color-surface)', color: 'var(--color-text)', cursor: 'pointer', fontFamily: 'var(--font-family)', minHeight: '28px' },
  toolBtnOn: { borderColor: 'var(--color-primary)', color: 'var(--color-primary)' },
  surface: { position: 'relative' },
  editable: { padding: '10px 12px', fontSize: 'var(--font-size-base)', color: 'var(--color-text)', fontFamily: 'var(--font-family)', lineHeight: 1.5, outline: 'none', overflowY: 'auto' },
  frame: { position: 'absolute', outline: '2px solid var(--color-primary)', outlineOffset: '2px', pointerEvents: 'none', borderRadius: 'var(--radius-sm, 4px)' },
  imagePanel: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-md, 16px)', padding: '6px 8px', borderBottom: '1px solid var(--color-border)', background: 'var(--color-background)', fontSize: 'var(--font-size-xs)', color: 'var(--color-text)' },
  panelField: { display: 'flex', alignItems: 'center', gap: 'var(--space-xs, 4px)' },
  panelValue: { minWidth: '3ch', fontVariantNumeric: 'tabular-nums' },
  panelInput: { padding: '6px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm, 4px)', background: 'var(--color-surface)', color: 'var(--color-text)', fontFamily: 'var(--font-family)', fontSize: 'var(--font-size-sm)' },
  hint: { margin: 0, padding: '4px 12px 8px', fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)' },
  dialog: { display: 'grid', gap: 'var(--space-sm, 8px)' },
  dialogField: { display: 'grid', gap: '4px', fontSize: 'var(--font-size-sm)', color: 'var(--color-text)' },
  radio: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: 'var(--font-size-sm)' },
  error: { fontSize: 'var(--font-size-xs)', color: 'var(--color-error)' },
};
