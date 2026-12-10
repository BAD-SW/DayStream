import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CAMPAIGN_RULES, measureSms } from '@daystream/shared';
import type { CampaignChannel } from '@daystream/shared';
import { Button } from '../../design-system/components/actions/Button';
import { Badge } from '../../design-system/components/data/Badge';
import { askConfirm, showMessage } from '../../design-system/components/feedback/dialogs';
import { RichTextEditor } from '../../design-system/components/forms/RichTextEditor';
import { errorText } from '../events/eventHelpers';
import { languageName } from './criteriaText';
import * as templatesApi from '../../api/campaignTemplates';
import type { CampaignTemplate, CampaignTemplateSummary } from '../../api/campaignTemplates';
import * as api from '../../api/campaigns';
import type { Draft, CampaignPurpose } from '../../api/campaigns';

/**
 * A campaign's What (Phase 43, design 4 and 8): the template it uses, which versions its channels and the business's
 * languages still need, and Draft it for me: from "What is this campaign about?" a first draft per channel and
 * language, changed in the business's own words, used only once saved into the template.
 */
export function CampaignWhat({ businessId, campaignId, templateId, about, channels, purpose, languages, dirty, onTemplate, onAbout, onSavedDrafts }: {
  businessId: string; campaignId: string; templateId: string | null; about: string; channels: CampaignChannel[]; languages: string[];
  /** The type on screen: drafts are written for it and for the channels on screen (saved or not). */
  purpose: CampaignPurpose;
  /** Unsaved changes elsewhere on the page (opening the template would lose them). */
  dirty: boolean;
  onTemplate: (id: string | null) => void;
  onAbout: (about: string) => void;
  /** Drafts were saved into this template (perhaps a new one). */
  onSavedDrafts: (templateId: string) => void;
}) {
  const { t } = useTranslation('campaigns');
  const navigate = useNavigate();
  const [list, setList] = useState<CampaignTemplateSummary[]>([]);
  const [template, setTemplate] = useState<CampaignTemplate | null>(null);
  // One language at a time (a business may offer many); drafts are kept per language while flipping.
  const [language, setLanguage] = useState(languages[0] ?? '');
  const [draftsBy, setDraftsBy] = useState<Record<string, Draft[]>>({});
  const drafts: Draft[] | null = draftsBy[language] ?? null;
  const setDrafts = (list: Draft[] | null) => setDraftsBy((all) => { const next = { ...all }; if (list) next[language] = list; else delete next[language]; return next; });
  const [change, setChange] = useState('');
  const [busy, setBusy] = useState<'draft' | 'save' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const updateDraft = (index: number, patch: Partial<Draft>) => { if (drafts) setDrafts(drafts.map((x, j) => (j === index ? { ...x, ...patch } : x))); };
  const loadList = useCallback(() => { templatesApi.listTemplates(businessId).then(setList).catch(() => setList([])); }, [businessId]);
  useEffect(() => { loadList(); }, [loadList]);
  const loadTemplate = useCallback(() => {
    if (!templateId) { setTemplate(null); return; }
    templatesApi.getTemplate(businessId, templateId).then(setTemplate).catch(() => setTemplate(null));
  }, [businessId, templateId]);
  useEffect(() => { loadTemplate(); }, [loadTemplate]);

  const written = (c: CampaignChannel, l: string) => !!template?.versions.some((v) => v.channel === c && v.language === l);
  useEffect(() => { if (!languages.includes(language) && languages[0]) setLanguage(languages[0]); }, [languages, language]);
  const missing = channels.filter((c) => !written(c, language));
  const languageState = (l: string) => (draftsBy[l] ? t('what.drafted') : channels.every((c) => written(c, l)) ? t('editor.versionSaved') : t('editor.versionMissing'));

  const draft = async (withChange: boolean) => {
    setBusy('draft'); setProblem(null);
    try {
      const r = await api.draftMessages(businessId, campaignId, { about, language, channels, purpose, ...(withChange && drafts ? { change, previous: drafts } : {}) });
      setDrafts(r.drafts); setChange('');
    } catch (err: unknown) { setProblem(errorText(err, t('what.draftFailed'))); }
    finally { setBusy(null); }
  };
  const save = async () => {
    if (!drafts?.length) return;
    const clash = drafts.filter((d) => written(d.channel, d.language));
    let replace = false;
    if (clash.length) {
      replace = await askConfirm({ message: t('what.replaceConfirm', { count: clash.length }), confirmLabel: t('what.replace'), cancelLabel: t('what.keepMine') });
    }
    setBusy('save');
    try {
      const r = await api.saveDrafts(businessId, campaignId, drafts, replace);
      onSavedDrafts(r.template_id);
      loadList();
      if (r.template_id === templateId) loadTemplate();
      setDrafts(null);
      void showMessage({ message: t('what.saved', { saved: r.saved, kept: r.kept }), tone: 'success' });
    } catch (err: unknown) { void showMessage({ message: errorText(err, t('templates.actionFailed')), tone: 'error' }); }
    finally { setBusy(null); }
  };
  const openTemplate = async () => {
    if (!templateId) return;
    if (dirty && !(await askConfirm({ message: t('editor.leaveConfirm'), confirmLabel: t('what.openTemplate') }))) return;
    navigate(`/campaigns/templates/${templateId}`);
  };

  return (
    <section className="cte-card" aria-labelledby="cmp-what">
      <h2 id="cmp-what" className="cte-card-title">{t('what.title')}</h2>
      <p className="cte-muted">{t('what.intro')}</p>

      <div className="cte-row">
        <label className="cte-field cte-lang-field"><span className="cte-label">{t('what.template')}</span>
          <select value={templateId ?? ''} onChange={(e) => onTemplate(e.target.value || null)}>
            <option value="">{t('what.noTemplate')}</option>
            {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
        {templateId && <Button size="sm" variant="secondary" onClick={() => { void openTemplate(); }}>{t('what.openTemplate')}</Button>}
      </div>

      <label className="cte-field cte-lang-field"><span className="cte-label">{t('editor.language')}</span>
        <select value={language} onChange={(e) => { setLanguage(e.target.value); setChange(''); setProblem(null); }}>
          {languages.map((l) => <option key={l} value={l}>{t('editor.languageOption', { language: languageName(l), state: languageState(l) })}</option>)}
        </select>
      </label>

      {templateId && template && (
        <div className="cte-field">
          <span className="cte-label">{t('what.versions')}</span>
          <div className="cte-row">
            {channels.map((c) => (
              <Badge key={c} variant={written(c, language) ? 'success' : 'warning'}>
                {`${t(`channel.${c}`)}: ${written(c, language) ? t('editor.versionSaved') : t('editor.versionMissing')}`}
              </Badge>
            ))}
          </div>
          {missing.length > 0 && language !== languages[0] && <span className="cte-muted">{t('what.missingHint')}</span>}
        </div>
      )}

      <div className="cmp-sentence">
        <label className="cte-field" htmlFor="cmp-about"><span className="cte-label">{t('what.about')}</span>
          <input id="cmp-about" value={about} maxLength={500} placeholder={t('what.aboutPlaceholder')} onChange={(e) => onAbout(e.target.value)} />
          <span className="cte-muted">{t('what.aboutHint')}</span>
        </label>
        <div className="cte-actions">
          <Button onClick={() => { void draft(false); }} loading={busy === 'draft' && !change} disabled={!about.trim() || !channels.length || busy !== null}>{t('what.draft')}</Button>
        </div>
        {problem && <p className="cte-error" role="alert">{problem}</p>}
      </div>

      {drafts && (
        <div className="cte-stack" aria-live="polite">
          <span className="cte-label">{t('what.drafts')}</span>
          {drafts.length === 0 && <p className="cte-muted">{t('what.noDraft')}</p>}
          {drafts.map((d, i) => (
            <article key={`${d.channel}:${d.language}`} className="cmp-draft">
              <header className="cte-row"><Badge variant="info">{t(`channel.${d.channel}`)}</Badge>
                {written(d.channel, d.language) && <span className="cte-muted">{t('what.alreadyWritten')}</span>}</header>
              {/* Editable here: often quicker than asking for a change (owner, 8 Dec 2026). The server cleans it again on save. */}
              {d.channel === 'email' && (
                <label className="cte-field"><span className="cte-label">{t('editor.subject')}</span>
                  <input value={d.subject ?? ''} maxLength={CAMPAIGN_RULES.email.subjectMax} onChange={(e) => updateDraft(i, { subject: e.target.value })} /></label>
              )}
              {d.channel === 'email' || d.channel === 'post'
                ? <RichTextEditor key={`${language}:${d.channel}`} ariaLabel={t('editor.body')} value={d.body} allowMedia minHeight={160}
                    onChange={(html) => updateDraft(i, { body: html })} />
                : (
                  <>
                    <textarea aria-label={t('editor.body')} value={d.body} onChange={(e) => updateDraft(i, { body: e.target.value })} />
                    <span className="cte-muted">{d.channel === 'sms'
                      ? t('editor.smsCount', { characters: measureSms(d.body).characters, parts: measureSms(d.body).parts })
                      : t('editor.whatsappCount', { count: d.body.length, max: CAMPAIGN_RULES.whatsapp.bodyMax })}</span>
                  </>
                )}
            </article>
          ))}
          {drafts.length > 0 && (
            <>
              <label className="cte-field" htmlFor="cmp-change"><span className="cte-label">{t('what.change')}</span>
                <input id="cmp-change" value={change} maxLength={300} placeholder={t('what.changePlaceholder')} onChange={(e) => setChange(e.target.value)} /></label>
              <div className="cte-actions">
                <Button variant="secondary" onClick={() => { void draft(true); }} loading={busy === 'draft' && !!change} disabled={!change.trim() || busy !== null}>{t('what.changeIt')}</Button>
                <Button onClick={() => { void save(); }} loading={busy === 'save'} disabled={busy !== null}>{templateId ? t('what.saveToTemplate') : t('what.saveNewTemplate')}</Button>
                <Button variant="ghost" disabled={busy !== null} onClick={() => setDrafts(null)}>{t('what.discard')}</Button>
              </div>
              <span className="cte-muted">{t('what.draftNote')}</span>
            </>
          )}
        </div>
      )}
    </section>
  );
}
