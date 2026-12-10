import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CAMPAIGN_CHANNELS, CAMPAIGN_PLACEHOLDERS, CAMPAIGN_PLACEHOLDER_TOKENS, CAMPAIGN_RULES, LANGUAGE_DETAILS, measureSms } from '@daystream/shared';
import type { CampaignChannel, CampaignPlaceholderGroup, SupportedLanguage } from '@daystream/shared';
import i18n, { loadLanguage } from '../i18n';
import { PageHeader } from '../design-system/components/layout/PageHeader';
import { TabBar } from '../design-system/components/navigation/TabBar';
import { Button } from '../design-system/components/actions/Button';
import { Badge } from '../design-system/components/data/Badge';
import { RichTextEditor, sanitizeRichText } from '../design-system/components/forms/RichTextEditor';
import type { RichTextEditorHandle } from '../design-system/components/forms/RichTextEditor';
import { askConfirm, showMessage } from '../design-system/components/feedback/dialogs';
import { useContextManager } from '../context/ContextManager';
import { useBusinessLanguages } from '../context/useBusinessLanguages';
import { errorText } from '../components/events/eventHelpers';
import { CampaignPreviewModal } from '../components/campaigns/CampaignPreviewModal';
import type { PreviewRequest } from '../components/campaigns/CampaignPreviewModal';
import * as api from '../api/campaignTemplates';
import type { CampaignTemplate, CampaignAttachment } from '../api/campaignTemplates';
import '../components/campaigns/CampaignTemplates.css';

/**
 * A campaign template (Phase 43, design 4): its name and branding, then a version per channel and language with
 * the editor, placeholders, attachments, each channel's rules, the preview and the email test send.
 */

interface Details { name: string; description: string; logo_url: string; color_primary: string; color_secondary: string }
interface Draft { subject: string; body: string; attachments: CampaignAttachment[] }

const HEX = /^#[0-9a-f]{6}$/i;
// The colours a new template starts with, as on document templates.
const DEFAULT_PRIMARY = '#1A1A1A';
const DEFAULT_SECONDARY = '#C9A96E';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GROUPS: CampaignPlaceholderGroup[] = ['customer', 'business', 'context'];
const key = (channel: CampaignChannel, language: string) => `${channel}:${language}`;
const emptyDraft: Draft = { subject: '', body: '', attachments: [] };
const sameDraft = (a: Draft, b: Draft) => a.subject === b.subject && a.body === b.body && JSON.stringify(a.attachments) === JSON.stringify(b.attachments);
const textOf = (html: string) => html.replace(/<img\b[^>]*>/gi, 'x').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
const sizeText = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const languageName = (code: string) => LANGUAGE_DETAILS[code as SupportedLanguage]?.label ?? code.toUpperCase();

function toDetails(tpl: CampaignTemplate): Details {
  return {
    name: tpl.name, description: tpl.description ?? '',
    logo_url: tpl.logo_url ?? '',
    color_primary: tpl.color_primary ?? DEFAULT_PRIMARY, color_secondary: tpl.color_secondary ?? DEFAULT_SECONDARY,
  };
}
function savedDrafts(tpl: CampaignTemplate): Record<string, Draft> {
  const out: Record<string, Draft> = {};
  // Rich bodies in the editor's own form (the server writes <br /> where the browser writes <br>), so an
  // unchanged version is not shown as changed.
  for (const v of tpl.versions) {
    const body = v.channel === 'email' || v.channel === 'post' ? sanitizeRichText(v.body, { media: true }) : v.body;
    out[key(v.channel, v.language)] = { subject: v.subject ?? '', body, attachments: v.attachments };
  }
  return out;
}

export function CampaignTemplateEditor() {
  const { t } = useTranslation('campaigns');
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { activeContext } = useContextManager();
  const businessId = activeContext.businessId ?? '';
  const { languages } = useBusinessLanguages();

  const [template, setTemplate] = useState<CampaignTemplate | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [details, setDetails] = useState<Details | null>(null);
  const [savingDetails, setSavingDetails] = useState(false);
  const [channel, setChannel] = useState<CampaignChannel>('email');
  const [language, setLanguage] = useState('');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [savingVersion, setSavingVersion] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<PreviewRequest | null>(null);
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);
  const [samples, setSamples] = useState<Record<string, string>>({});
  const [approving, setApproving] = useState<'submit' | 'check' | null>(null);

  const bodyRef = useRef<RichTextEditorHandle>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const lastField = useRef<'subject' | 'body'>('body');
  const fileRef = useRef<HTMLInputElement>(null);
  const logoFileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    if (!businessId || !id) return;
    setLoadFailed(false);
    api.getTemplate(businessId, id)
      .then((tpl) => { setTemplate(tpl); setDetails(toDetails(tpl)); setDrafts(savedDrafts(tpl)); })
      .catch(() => setLoadFailed(true));
  }, [businessId, id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!language && languages.length) setLanguage(languages[0]); }, [languages, language]);

  // The sample values in the version's language (its translations are loaded first).
  useEffect(() => {
    if (!language) return;
    let live = true;
    loadLanguage(language).catch(() => undefined).then(() => {
      if (!live) return;
      const tl = i18n.getFixedT(language, 'campaigns');
      const out: Record<string, string> = {};
      for (const p of CAMPAIGN_PLACEHOLDERS) out[p.token] = tl(`placeholders.${p.token}.sample`);
      setSamples(out);
    });
    return () => { live = false; };
  }, [language]);

  const saved = useMemo(() => (template ? savedDrafts(template) : {}), [template]);
  const current = drafts[key(channel, language)] ?? emptyDraft;
  const savedCurrent = saved[key(channel, language)];
  const versionDirty = !sameDraft(current, savedCurrent ?? emptyDraft) && !(savedCurrent === undefined && sameDraft(current, emptyDraft));
  const detailsDirty = !!(template && details && JSON.stringify(details) !== JSON.stringify(toDetails(template)));
  const anyDirty = detailsDirty || Object.keys(drafts).some((k) => {
    const s = saved[k];
    return s ? !sameDraft(drafts[k], s) : !sameDraft(drafts[k], emptyDraft);
  });

  // Leaving the page (or reloading) with unsaved work asks first.
  useEffect(() => {
    if (!anyDirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [anyDirty]);

  const setDraft = (patch: Partial<Draft>) => setDrafts((all) => ({ ...all, [key(channel, language)]: { ...(all[key(channel, language)] ?? emptyDraft), ...patch } }));
  const versionState = (c: CampaignChannel, l: string): 'saved' | 'changed' | 'missing' => {
    const d = drafts[key(c, l)], s = saved[key(c, l)];
    if (s) return d && !sameDraft(d, s) ? 'changed' : 'saved';
    return d && !sameDraft(d, emptyDraft) ? 'changed' : 'missing';
  };

  const fail = (err: unknown, fallback: string) => { void showMessage({ message: errorText(err, fallback), tone: 'error' }); };

  // ── Details and branding ──
  // The logo is optional (without one the header shows the business's name); when given it must be an image link.
  const logoBad = !!details && details.logo_url.trim() !== '' && !/^(https:\/\/|\/storage\/)/i.test(details.logo_url.trim());
  const primaryBad = !!details && !HEX.test(details.color_primary);
  const secondaryBad = !!details && !HEX.test(details.color_secondary);
  const brandingOf = (d: Details): api.CampaignTemplateBranding => ({
    logo_url: d.logo_url.trim() || null,
    color_primary: d.color_primary,
    color_secondary: d.color_secondary,
  });
  const saveDetails = async () => {
    if (!details || !details.name.trim() || logoBad || primaryBad || secondaryBad) return;
    setSavingDetails(true);
    try {
      const out = await api.updateTemplate(businessId, id, { name: details.name.trim(), description: details.description.trim() || null, ...brandingOf(details) });
      setTemplate(out); setDetails(toDetails(out));
    } catch (err: unknown) { fail(err, t('templates.actionFailed')); }
    finally { setSavingDetails(false); }
  };
  const uploadLogo = async (file: File) => {
    setUploading(true);
    try { const { url } = await api.uploadImage(businessId, id, file); setDetails((d) => (d ? { ...d, logo_url: url } : d)); }
    catch (err: unknown) { fail(err, t('editor.uploadFailed')); }
    finally { setUploading(false); }
  };

  // ── Placeholders ──
  const insertToken = (token: string) => {
    const text = `{{${token}}}`;
    const rich = channel === 'email' || channel === 'post';
    if (channel === 'email' && lastField.current === 'subject' && subjectRef.current) {
      const el = subjectRef.current; const s = el.selectionStart ?? el.value.length; const e = el.selectionEnd ?? s;
      setDraft({ subject: el.value.slice(0, s) + text + el.value.slice(e) });
      requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + text.length, s + text.length); });
      return;
    }
    if (rich) { bodyRef.current?.insertText(text); return; }
    const el = textRef.current;
    if (!el) { setDraft({ body: current.body + text }); return; }
    const s = el.selectionStart ?? el.value.length; const e = el.selectionEnd ?? s;
    setDraft({ body: el.value.slice(0, s) + text + el.value.slice(e) });
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + text.length, s + text.length); });
  };

  // ── Channel rules (design 4.3) ──
  const sms = channel === 'sms' ? measureSms(current.body) : null;
  const attachmentsBytes = current.attachments.reduce((n, a) => n + a.size, 0);
  const problems: string[] = [];
  const notes: string[] = [];
  if (channel === 'email' && !current.subject.trim()) problems.push(t('rule.subjectMissing'));
  if (!(channel === 'email' || channel === 'post' ? textOf(current.body) : current.body.trim())) problems.push(t('rule.bodyMissing'));
  if (sms && sms.parts > CAMPAIGN_RULES.sms.maxParts) problems.push(t('rule.smsTooLong', { max: CAMPAIGN_RULES.sms.maxParts }));
  if (sms && sms.encoding === 'unicode') notes.push(t('editor.smsUnicode'));
  if (channel === 'whatsapp' && current.body.length > CAMPAIGN_RULES.whatsapp.bodyMax) problems.push(t('rule.whatsappTooLong', { max: CAMPAIGN_RULES.whatsapp.bodyMax }));
  if (channel === 'whatsapp') {
    // Meta's rules (checked again when submitting): the business's own details are written in, so only the others count.
    const business = new Set(CAMPAIGN_PLACEHOLDERS.filter((p) => p.group === 'business').map((p) => p.token));
    const text = current.body.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => (business.has(k) ? 'x' : m)).trim();
    if (/^\{\{\s*\w+\s*\}\}/.test(text) || /\{\{\s*\w+\s*\}\}$/.test(text)) problems.push(t('rule.whatsappEdgePlaceholder'));
    if (/\{\{\s*\w+\s*\}\}\s*\{\{\s*\w+\s*\}\}/.test(text)) problems.push(t('rule.whatsappAdjacentPlaceholders'));
  }
  if (attachmentsBytes > CAMPAIGN_RULES.email.attachmentsMaxBytes) problems.push(t('rule.attachmentsTooLarge'));
  for (const m of `${current.subject} ${current.body}`.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) {
    if (!CAMPAIGN_PLACEHOLDER_TOKENS.includes(m[1])) problems.push(t('rule.unknownPlaceholder', { token: m[1] }));
  }

  // ── Versions ──
  const saveVersion = async () => {
    setSavingVersion(true);
    try {
      await api.saveVersion(businessId, id, channel, language, {
        subject: channel === 'email' ? current.subject : null, body: current.body,
        // WhatsApp is text only for now (owner, 10 Dec 2026).
        attachments: channel === 'email' ? current.attachments : [],
      });
      const tpl = await api.getTemplate(businessId, id);
      setTemplate(tpl);
      // The saved version as the server cleaned it; other unsaved versions are kept.
      const fresh = savedDrafts(tpl)[key(channel, language)];
      if (fresh) setDrafts((all) => ({ ...all, [key(channel, language)]: fresh }));
    } catch (err: unknown) { fail(err, t('templates.actionFailed')); }
    finally { setSavingVersion(false); }
  };
  const removeVersion = async () => {
    if (!(await askConfirm({ message: t('editor.removeVersionConfirm', { channel: t(`channel.${channel}`), language: languageName(language) }), confirmLabel: t('editor.removeVersion'), destructive: true }))) return;
    try {
      await api.removeVersion(businessId, id, channel, language);
      const tpl = await api.getTemplate(businessId, id);
      setTemplate(tpl);
      setDrafts((all) => { const next = { ...all }; delete next[key(channel, language)]; return next; });
    } catch (err: unknown) { fail(err, t('templates.actionFailed')); }
  };
  const attach = async (file: File) => {
    setUploading(true);
    try {
      const a = await api.uploadAttachment(businessId, id, file);
      setDraft({ attachments: [...current.attachments, a] });
    } catch (err: unknown) { fail(err, t('editor.uploadFailed')); }
    finally { setUploading(false); }
  };
  // ── WhatsApp approval by Meta (part 7b) ──
  const approval = async (kind: 'submit' | 'check') => {
    setApproving(kind);
    try {
      if (kind === 'submit') await api.submitWhatsApp(businessId, id, language, samples); else await api.checkWhatsApp(businessId, id, language);
      setTemplate(await api.getTemplate(businessId, id));
    } catch (err: unknown) { fail(err, t('editor.whatsappApprovalFailed')); }
    finally { setApproving(null); }
  };
  const sendTest = async () => {
    setTesting(true);
    try {
      await api.testSendEmail(businessId, id, language, testTo.trim(), samples);
      void showMessage({ message: t('editor.testSent', { to: testTo.trim() }), tone: 'success' });
    } catch (err: unknown) { fail(err, t('editor.testFailed')); }
    finally { setTesting(false); }
  };

  const back = async () => {
    if (anyDirty && !(await askConfirm({ message: t('editor.leaveConfirm'), confirmLabel: t('editor.back') }))) return;
    navigate('/campaigns?tab=templates');
  };
  const copy = async () => {
    try { const out = await api.copyTemplate(businessId, id); navigate(`/campaigns/templates/${out.id}`); }
    catch (err: unknown) { fail(err, t('templates.actionFailed')); }
  };
  const toggleArchive = async () => {
    if (!template) return;
    const archiving = template.status === 'active';
    if (archiving && !(await askConfirm({ message: t('templates.archiveConfirm'), confirmLabel: t('templates.archive') }))) return;
    try { const out = await api.setTemplateArchived(businessId, id, archiving); setTemplate(out); }
    catch (err: unknown) { fail(err, t('templates.actionFailed')); }
  };

  if (loadFailed) return <div className="cte"><p className="cte-error" role="alert">{t('editor.loadFailed')}</p><button type="button" className="cte-back" onClick={() => navigate('/campaigns?tab=templates')}>{t('editor.back')}</button></div>;
  if (!template || !details || !language) return <div className="cte"><p className="cte-muted">{t('common:loading')}</p></div>;

  const rich = channel === 'email' || channel === 'post';
  const canAttach = channel === 'email';
  const savedVersion = template.versions.find((v) => v.channel === channel && v.language === language);
  const tokensByGroup = (g: CampaignPlaceholderGroup) => CAMPAIGN_PLACEHOLDERS.filter((p) => p.group === g);

  return (
    <div className="cte">
      <button type="button" className="cte-back" onClick={() => { void back(); }}>← {t('editor.back')}</button>
      <PageHeader title={template.name} subtitle={t('editor.subtitle')}
        actions={<div className="cte-actions">
          {template.status === 'archived' && <Badge variant="neutral">{t('templates.archived')}</Badge>}
          <Button variant="secondary" onClick={() => { void copy(); }}>{t('templates.copy')}</Button>
          <Button variant="ghost" onClick={() => { void toggleArchive(); }}>{template.status === 'active' ? t('templates.archive') : t('templates.restore')}</Button>
        </div>} />

      {/* Name and branding */}
      <section className="cte-card" aria-labelledby="cte-details">
        <div className="cte-card-head">
          <h2 id="cte-details" className="cte-card-title">{t('editor.details')}{detailsDirty && <Badge variant="warning">{t('editor.unsaved')}</Badge>}</h2>
          <Button onClick={() => { void saveDetails(); }} loading={savingDetails} disabled={!detailsDirty || !details.name.trim() || logoBad || primaryBad || secondaryBad}>{t('editor.saveDetails')}</Button>
        </div>
        <div className="cte-grid">
          <label className="cte-field"><span className="cte-label">{t('editor.name')}<span className="cte-req" aria-hidden="true">*</span></span>
            <input value={details.name} aria-required="true" onChange={(e) => setDetails({ ...details, name: e.target.value })} /></label>
          <label className="cte-field"><span className="cte-label">{t('editor.description')}</span>
            <input value={details.description} onChange={(e) => setDetails({ ...details, description: e.target.value })} /></label>
        </div>
        <div className="cte-grid">
          <fieldset className="cte-choice">
            <legend>{t('editor.logo')}</legend>
            <label className="cte-field"><span>{t('editor.logoUrl')}</span>
              <input value={details.logo_url} placeholder={t('richText.urlPlaceholder', { ns: 'common' })} aria-invalid={logoBad} onChange={(e) => setDetails({ ...details, logo_url: e.target.value })} /></label>
            <div className="cte-row">
              <Button size="sm" variant="secondary" loading={uploading} onClick={() => logoFileRef.current?.click()}>{t('editor.logoUpload')}</Button>
              {!logoBad && details.logo_url && <img className="cte-logo-preview" src={details.logo_url} alt="" />}
            </div>
            <input ref={logoFileRef} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadLogo(f); }} />
            {logoBad ? <p className="cte-error" role="alert">{t('editor.logoInvalid')}</p> : <p className="cte-muted">{t('editor.logoHint')}</p>}
          </fieldset>
          <fieldset className="cte-choice">
            <legend>{t('editor.colours')}</legend>
              <div className="cte-grid">
                {(['color_primary', 'color_secondary'] as const).map((f) => (
                  <label key={f} className="cte-field"><span>{t(f === 'color_primary' ? 'editor.primary' : 'editor.secondary')}</span>
                    <span className="cte-colour">
                      <input type="color" aria-label={t(f === 'color_primary' ? 'editor.primary' : 'editor.secondary')} value={HEX.test(details[f]) ? details[f] : (f === 'color_primary' ? DEFAULT_PRIMARY : DEFAULT_SECONDARY)} onChange={(e) => setDetails({ ...details, [f]: e.target.value.toUpperCase() })} />
                      <input value={details[f]} aria-invalid={f === 'color_primary' ? primaryBad : secondaryBad} onChange={(e) => setDetails({ ...details, [f]: e.target.value.trim() })} />
                    </span>
                  </label>
                ))}
                {(primaryBad || secondaryBad) && <p className="cte-error" role="alert">{t('editor.colourInvalid')}</p>}
              </div>
          </fieldset>
        </div>
      </section>

      {/* Messages: a version per channel and language */}
      <section className="cte-card" aria-labelledby="cte-messages">
        <div className="cte-card-head">
          <h2 id="cte-messages" className="cte-card-title">{t('editor.messages')}</h2>
        </div>
        <p className="cte-muted">{t('editor.messagesHint')}</p>
        <TabBar aria-label={t('editor.messages')} active={channel} onChange={(c) => setChannel(c)}
          tabs={CAMPAIGN_CHANNELS.map((c) => ({ key: c, label: t(`channel.${c}`), changed: languages.some((l) => versionState(c, l) === 'changed') }))} />
        {/* A list, not buttons: a business may offer many languages. Each shows whether its version is written. */}
        <label className="cte-field cte-lang-field"><span className="cte-label">{t('editor.language')}</span>
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>
            {languages.map((l) => {
              const state = versionState(channel, l);
              return <option key={l} value={l}>{t('editor.languageOption', { language: languageName(l), state: t(state === 'saved' ? 'editor.versionSaved' : state === 'changed' ? 'editor.versionChanged' : 'editor.versionMissing') })}</option>;
            })}
          </select>
        </label>

        <div className="cte-field">
          <span className="cte-label">{t('editor.insertPlaceholder')}</span>
          <span className="cte-muted">{t('editor.insertHint')}</span>
          {GROUPS.map((g) => (
            <div key={g} className="cte-chips">
              <span className="cte-chip-group">{t(`editor.group.${g}`)}</span>
              {tokensByGroup(g).map((p) => (
                <button key={p.token} type="button" className="cte-chip"
                  title={t('editor.placeholderTitle', { description: t(`placeholders.${p.token}.description`), sample: samples[p.token] ?? '' })}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => insertToken(p.token)}>
                  {t(`placeholders.${p.token}.label`)}
                </button>
              ))}
            </div>
          ))}
        </div>

        {channel === 'email' && (
          <label className="cte-field"><span className="cte-label">{t('editor.subject')}<span className="cte-req" aria-hidden="true">*</span></span>
            <input ref={subjectRef} value={current.subject} maxLength={CAMPAIGN_RULES.email.subjectMax}
              onFocus={() => { lastField.current = 'subject'; }} onChange={(e) => setDraft({ subject: e.target.value })} /></label>
        )}

        <div className="cte-field">
          <span className="cte-label" id="cte-body-label">{t('editor.body')}<span className="cte-req" aria-hidden="true">*</span></span>
          {rich
            ? <RichTextEditor key={key(channel, language)} ref={bodyRef} ariaLabel={t('editor.body')} value={current.body} allowMedia minHeight={240}
                onFocus={() => { lastField.current = 'body'; }} onChange={(html) => setDraft({ body: html })}
                onUploadImage={async (file) => (await api.uploadImage(businessId, id, file)).url} />
            : <textarea ref={textRef} aria-labelledby="cte-body-label" value={current.body}
                onFocus={() => { lastField.current = 'body'; }} onChange={(e) => setDraft({ body: e.target.value })} />}
          {sms && <span className="cte-muted">{t('editor.smsCount', { characters: sms.characters, parts: sms.parts })}. {t('editor.smsStopNote')}</span>}
          {channel === 'whatsapp' && <span className="cte-muted">{t('editor.whatsappCount', { count: current.body.length, max: CAMPAIGN_RULES.whatsapp.bodyMax })}</span>}
          {channel === 'post' && <span className="cte-muted">{t('editor.postNote')}</span>}
        </div>

        {canAttach && (
          <div className="cte-field">
            <span className="cte-label">{t('editor.attachments')}</span>
            <span className="cte-muted">{t('editor.attachmentsHint')}</span>
            {current.attachments.length > 0 && (
              <ul className="cte-files">
                {current.attachments.map((a) => (
                  <li key={a.id} className="cte-file">
                    <span>{a.filename} ({sizeText(a.size)})</span>
                    <Button size="sm" variant="ghost" aria-label={t('editor.removeAttachment', { name: a.filename })}
                      onClick={() => setDraft({ attachments: current.attachments.filter((x) => x.id !== a.id) })}>{t('richText.removeImage', { ns: 'common' })}</Button>
                  </li>
                ))}
              </ul>
            )}
            {channel === 'email' && current.attachments.length > 0 && <span className="cte-muted">{t('editor.attachmentsTotal', { size: sizeText(attachmentsBytes) })}</span>}
            <div className="cte-row">
              <Button size="sm" variant="secondary" loading={uploading}
                onClick={() => fileRef.current?.click()}>{t('editor.attach')}</Button>
            </div>
            <input ref={fileRef} type="file" hidden accept={CAMPAIGN_RULES.email.attachmentTypes.join(',')}
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void attach(f); }} />
          </div>
        )}

        {channel === 'whatsapp' && (
          <div className="cte-field">
            <span className="cte-label">{t('editor.whatsappApproval')}</span>
            <div className="cte-row">
              <Badge variant={savedVersion?.approval_status === 'approved' ? 'success' : savedVersion?.approval_status === 'rejected' ? 'error' : savedVersion?.approval_status === 'pending' ? 'warning' : 'neutral'}>
                {t(`editor.approval.${savedVersion?.approval_status ?? 'none'}`)}
              </Badge>
              {savedVersion && !versionDirty && savedVersion.approval_status !== 'approved' && savedVersion.approval_status !== 'pending' && (
                <Button size="sm" variant="secondary" loading={approving === 'submit'} disabled={approving !== null || problems.length > 0} onClick={() => { void approval('submit'); }}>{t('editor.whatsappSubmit')}</Button>
              )}
              {savedVersion?.approval_status === 'pending' && !versionDirty && (
                <Button size="sm" variant="ghost" loading={approving === 'check'} disabled={approving !== null} onClick={() => { void approval('check'); }}>{t('editor.whatsappCheck')}</Button>
              )}
            </div>
            {savedVersion?.approval_status === 'rejected' && savedVersion.approval_reason && <span className="cte-error">{t('editor.whatsappRejectedReason', { reason: savedVersion.approval_reason })}</span>}
            <span className="cte-muted">{!savedVersion || versionDirty ? t('editor.whatsappSaveFirst') : t(`editor.approvalHint.${savedVersion.approval_status ?? 'none'}`)}</span>
          </div>
        )}

        {(problems.length > 0 || notes.length > 0) && (
          <ul className="cte-rules" aria-live="polite">
            {problems.map((p) => <li key={p} className="cte-error">{p}</li>)}
            {notes.map((n) => <li key={n} className="cte-warn">{n}</li>)}
          </ul>
        )}

        <div className="cte-actions">
          <Button onClick={() => { void saveVersion(); }} loading={savingVersion} disabled={!versionDirty}>{t('editor.saveVersion')}</Button>
          <Button variant="secondary" onClick={() => setPreview({
            channel, language, languageLabel: languageName(language), subject: channel === 'email' ? current.subject : null, body: current.body,
            branding: brandingOf(details), samples, attachments: canAttach ? current.attachments : [],
          })}>{t('editor.preview')}</Button>
          {versionDirty && <Badge variant="warning">{t('editor.unsaved')}</Badge>}
          {savedCurrent && <Button variant="ghost" onClick={() => { void removeVersion(); }}>{t('editor.removeVersion')}</Button>}
        </div>

        {channel === 'email' && (
          <div className="cte-test">
            <span className="cte-label">{t('editor.test')}</span>
            <div className="cte-row">
              <input type="email" aria-label={t('editor.testTo')} placeholder={t('editor.testTo')} value={testTo} onChange={(e) => setTestTo(e.target.value)} />
              <Button variant="secondary" loading={testing} disabled={!savedCurrent || versionDirty || !EMAIL.test(testTo.trim())} onClick={() => { void sendTest(); }}>{t('editor.testSend')}</Button>
            </div>
            <span className="cte-muted">{!savedCurrent || versionDirty ? t('editor.testSaveFirst') : t('editor.testHint')}</span>
          </div>
        )}
      </section>

      {preview && <CampaignPreviewModal businessId={businessId} request={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
