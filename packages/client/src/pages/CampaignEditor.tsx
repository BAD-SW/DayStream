import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CAMPAIGN_CHANNELS, AUDIENCE_EXCLUSIONS } from '@daystream/shared';
import type { CampaignChannel, Criterion, LookupKind } from '@daystream/shared';
import { PageHeader } from '../design-system/components/layout/PageHeader';
import { Button } from '../design-system/components/actions/Button';
import { Badge } from '../design-system/components/data/Badge';
import { askConfirm, showMessage } from '../design-system/components/feedback/dialogs';
import { useContextManager } from '../context/ContextManager';
import { useBusinessLanguages } from '../context/useBusinessLanguages';
import { errorText } from '../components/events/eventHelpers';
import { CriterionEditor } from '../components/campaigns/CriterionEditor';
import { AudienceSentence } from '../components/campaigns/AudienceSentence';
import { CampaignWhat } from '../components/campaigns/CampaignWhat';
import { CampaignWhen } from '../components/campaigns/CampaignWhen';
import { CampaignResults } from '../components/campaigns/CampaignResults';
import { describeCriterion } from '../components/campaigns/criteriaText';
import * as api from '../api/campaigns';
import type { Campaign, AudienceSummary, CustomerHit, CampaignPurpose } from '../api/campaigns';
import { MARKETING_CHANNELS } from '../api/campaigns';
import '../components/campaigns/CampaignTemplates.css';

/**
 * A campaign (Phase 43, design 8): its name, its Who (criteria as pills, the count by channel, the list, customers
 * added or removed by hand) and its How (the channels used and the default). The sentence and the language model
 * (part 4b), What and When (parts 4c and 5) come next.
 */

interface Form { name: string; purpose: CampaignPurpose; criteria: Criterion[]; channels: CampaignChannel[]; default_channel: CampaignChannel; template_id: string | null; about: string | null }
const formOf = (c: Campaign): Form => ({ name: c.name, purpose: c.purpose, criteria: c.audience_criteria, channels: c.channels, default_channel: c.default_channel, template_id: c.template_id, about: c.about });
const personName = (r: { first_name: string | null; last_name: string | null }) => [r.first_name, r.last_name].filter(Boolean).join(' ') || '—';
const PAGE = 50;

export function CampaignEditor() {
  const { t } = useTranslation('campaigns');
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { activeContext } = useContextManager();
  const businessId = activeContext.businessId ?? '';
  const { languages } = useBusinessLanguages();

  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<{ index: number | null } | null>(null);
  const [options, setOptions] = useState<Partial<Record<LookupKind, Array<{ id: string; name: string }>>>>({});
  const requested = useRef(new Set<LookupKind>());
  const [summary, setSummary] = useState<AudienceSummary | null>(null);
  const [previewProblem, setPreviewProblem] = useState<string | null>(null);
  const [list, setList] = useState<'receiving' | 'excluded'>('receiving');
  const [offset, setOffset] = useState(0);
  const [membersTick, setMembersTick] = useState(0);
  const [search, setSearch] = useState('');
  const [hits, setHits] = useState<CustomerHit[]>([]);

  useEffect(() => {
    if (!businessId || !id) return;
    api.getCampaign(businessId, id).then((c) => { setCampaign(c); setForm(formOf(c)); }).catch(() => setLoadFailed(true));
  }, [businessId, id]);

  const loadOptions = useCallback((kind: LookupKind) => {
    if (!businessId || requested.current.has(kind)) return;
    requested.current.add(kind);
    api.audienceOptions(businessId, kind).then((rows) => setOptions((o) => ({ ...o, [kind]: rows }))).catch(() => requested.current.delete(kind));
  }, [businessId]);

  // The names of whatever the pills refer to (services, staff, tags...).
  useEffect(() => {
    for (const c of form?.criteria ?? []) for (const [k, v] of Object.entries(c)) {
      if (!Array.isArray(v) || k === 'values') continue;
      const kind: LookupKind | null = k === 'service_ids' ? 'services' : k === 'category_ids' ? (c.kind === 'event' ? 'event_categories' : 'service_categories')
        : k === 'product_ids' ? 'products' : k === 'plan_ids' ? 'membership_plans' : k === 'package_ids' ? 'packages' : k === 'event_ids' ? 'events'
        : k === 'ids' ? (c.kind === 'tags' ? 'tags' : c.kind === 'staff_seen' ? 'staff' : 'locations') : null;
      if (kind) loadOptions(kind);
    }
  }, [form?.criteria, loadOptions]);
  const nameOf = useMemo(() => {
    const all = new Map<string, string>();
    for (const rows of Object.values(options)) for (const r of rows ?? []) all.set(r.id, r.name);
    return (rowId: string) => all.get(rowId) ?? t('who.unknownName');
  }, [options, t]);

  // The preview follows what is on screen, saved or not (a moment after the last change).
  useEffect(() => {
    if (!form || !businessId || !form.channels.length) return;
    let live = true;
    const timer = window.setTimeout(() => {
      api.previewAudience(businessId, id, { criteria: form.criteria, channels: form.channels, default_channel: form.default_channel, list, offset, purpose: form.purpose })
        .then((s) => { if (live) { setSummary(s); setPreviewProblem(null); } })
        .catch((err: unknown) => { if (live) setPreviewProblem(errorText(err, t('who.previewFailed'))); });
    }, 350);
    return () => { live = false; window.clearTimeout(timer); };
  }, [businessId, id, form, list, offset, membersTick, t]);

  useEffect(() => {
    if (search.trim().length < 2) { setHits([]); return; }
    const timer = window.setTimeout(() => { api.searchCustomers(businessId, search.trim()).then(setHits).catch(() => setHits([])); }, 300);
    return () => window.clearTimeout(timer);
  }, [search, businessId]);

  const dirty = !!(campaign && form && JSON.stringify(form) !== JSON.stringify(formOf(campaign)));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const fail = (err: unknown) => { void showMessage({ message: errorText(err, t('templates.actionFailed')), tone: 'error' }); };
  const save = async () => {
    if (!form) return;
    setSaving(true);
    try { const c = await api.updateCampaign(businessId, id, form); setCampaign(c); setForm(formOf(c)); }
    catch (err: unknown) { fail(err); }
    finally { setSaving(false); }
  };
  const member = async (customerId: string, kind: 'included' | 'excluded' | null) => {
    try { const c = await api.setMember(businessId, id, customerId, kind); setCampaign(c); setMembersTick((n) => n + 1); }
    catch (err: unknown) { fail(err); }
  };
  const toggleArchive = async () => {
    if (!campaign) return;
    const archiving = campaign.status !== 'archived';
    if (archiving && !(await askConfirm({ message: t('campaign.archiveConfirm'), confirmLabel: t('templates.archive') }))) return;
    try { const c = await api.setCampaignArchived(businessId, id, archiving); setCampaign(c); } catch (err: unknown) { fail(err); }
  };
  const back = async () => {
    if (dirty && !(await askConfirm({ message: t('editor.leaveConfirm'), confirmLabel: t('campaign.back') }))) return;
    navigate('/campaigns');
  };

  if (loadFailed) return <div className="cte"><p className="cte-error" role="alert">{t('campaign.loadFailed')}</p></div>;
  if (!campaign || !form) return <div className="cte"><p className="cte-muted">{t('common:loading')}</p></div>;

  const setCriteria = (criteria: Criterion[]) => { setForm({ ...form, criteria }); setOffset(0); };
  const toggleChannel = (c: CampaignChannel, on: boolean) => {
    const channels = CAMPAIGN_CHANNELS.filter((x) => (x === c ? on : form.channels.includes(x)));
    const default_channel = channels.includes(form.default_channel) ? form.default_channel : (channels[0] ?? form.default_channel);
    setForm({ ...form, channels, default_channel }); setOffset(0);
  };
  // Marketing campaigns use email and post only (design 5.1a): switching removes the others, after a confirm.
  const allowed = (p: CampaignPurpose) => (p === 'marketing' ? CAMPAIGN_CHANNELS.filter((c) => MARKETING_CHANNELS.includes(c)) : [...CAMPAIGN_CHANNELS]);
  const setPurpose = async (purpose: CampaignPurpose) => {
    if (purpose === form.purpose) return;
    const keep = form.channels.filter((c) => allowed(purpose).includes(c));
    if (keep.length < form.channels.length && !(await askConfirm({ message: t('campaign.purposeDropChannels', { channels: form.channels.filter((c) => !keep.includes(c)).map((c) => t(`channel.${c}`)).join(', ') }), confirmLabel: t('campaign.purposeChange') }))) return;
    const channels: CampaignChannel[] = keep.length ? keep : ['email'];
    setForm({ ...form, purpose, channels, default_channel: channels.includes(form.default_channel) ? form.default_channel : channels[0] }); setOffset(0);
  };
  const excludedMembers = campaign.members.filter((m) => m.kind === 'excluded');
  const addedMembers = campaign.members.filter((m) => m.kind === 'included');

  return (
    <div className="cte">
      <button type="button" className="cte-back" onClick={() => { void back(); }}>← {t('campaign.back')}</button>
      <PageHeader title={campaign.name} subtitle={t(`campaign.status.${campaign.status}`)}
        actions={<div className="cte-actions">
          {dirty && <Badge variant="warning">{t('editor.unsaved')}</Badge>}
          <Button onClick={() => { void save(); }} loading={saving} disabled={(!dirty && campaign.has_query) || !form.name.trim() || !form.channels.length}>{t('campaign.save')}</Button>
          <Button variant="ghost" onClick={() => { void toggleArchive(); }}>{campaign.status === 'archived' ? t('templates.restore') : t('templates.archive')}</Button>
        </div>} />

      <section className="cte-card" aria-labelledby="cmp-name">
        <label className="cte-field" id="cmp-name"><span className="cte-label">{t('campaign.name')}<span className="cte-req" aria-hidden="true">*</span></span>
          <input value={form.name} aria-required="true" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <fieldset className="cte-choice"><legend>{t('campaign.purpose')}</legend>
          {(['marketing', 'service'] as const).map((p) => (
            <label key={p} className="cte-radio"><input type="radio" name="cmp-purpose" checked={form.purpose === p} disabled={campaign.has_runs} onChange={() => { void setPurpose(p); }} /> {t(`campaign.purposes.${p}`)}</label>
          ))}
        </fieldset>
        <span className="cte-muted">{t(`campaign.purposeHint.${form.purpose}`)} {t('campaign.purposeHonest')}</span>
        {campaign.has_runs && <span className="cte-muted">{t('campaign.purposeLocked')}</span>}
      </section>

      {/* Who */}
      <section className="cte-card" aria-labelledby="cmp-who">
        <h2 id="cmp-who" className="cte-card-title">{t('who.title')}</h2>
        <AudienceSentence businessId={businessId} campaignId={id} initialSentence={campaign.audience_prompt ?? ''} initialExchange={campaign.audience_exchange ?? []}
          channels={form.channels} onCriteria={setCriteria}
          onTopic={(topic) => setForm((f) => (f && !(f.about ?? '').trim() ? { ...f, about: topic } : f))}
          onChannel={(ch) => setForm({ ...form, channels: CAMPAIGN_CHANNELS.filter((x) => x === ch || form.channels.includes(x)), default_channel: ch })} />
        <p className="cte-muted">{t('who.intro')}</p>
        <div className="cmp-pills" role="list" aria-label={t('who.criteria')}>
          {form.criteria.map((c, i) => (
            <span key={`${c.kind}-${i}`} role="listitem" className="cmp-pill">
              <button type="button" className="cmp-pill-text" title={t('who.editPill')} onClick={() => setEditing({ index: i })}>{describeCriterion(t, c, nameOf)}</button>
              <button type="button" className="cmp-pill-remove" aria-label={t('who.removePill', { pill: describeCriterion(t, c, nameOf) })}
                onClick={() => setCriteria(form.criteria.filter((_, j) => j !== i))}>×</button>
            </span>
          ))}
          <Button size="sm" variant="secondary" onClick={() => setEditing({ index: null })}>{t('who.addCriterion')}</Button>
        </div>
        {form.criteria.length === 0 && <p className="cte-warn">{t('who.noCriteria')}</p>}

        {previewProblem && <p className="cte-error" role="alert">{previewProblem}</p>}
        {summary && (
          <div className="cmp-summary" aria-live="polite">
            <p className="cmp-count">{t('who.count', { count: summary.matched, receiving: summary.receiving, matched: summary.matched })}</p>
            <div className="cte-row">
              {form.channels.map((c) => <Badge key={c} variant="info">{t('who.byChannel', { channel: t(`channel.${c}`), count: summary.by_channel[c] })}</Badge>)}
            </div>
            {AUDIENCE_EXCLUSIONS.some((x) => summary.excluded[x] > 0) && (
              <ul className="cte-rules">
                {AUDIENCE_EXCLUSIONS.filter((x) => summary.excluded[x] > 0).map((x) => <li key={x} className="cte-muted">{t('who.excludedCount', { count: summary.excluded[x], reason: t(`exclusion.${x}`) })}</li>)}
              </ul>
            )}
          </div>
        )}

        {summary && (
          <div className="cmp-list">
            <div className="cte-row" role="tablist" aria-label={t('who.listLabel')}>
              {(['receiving', 'excluded'] as const).map((l) => (
                <button key={l} type="button" role="tab" aria-selected={list === l} className="cmp-tab" onClick={() => { setList(l); setOffset(0); }}>
                  {t(`who.list.${l}`, { count: l === 'receiving' ? summary.receiving : summary.matched + summary.excluded.removed - summary.receiving })}
                </button>
              ))}
            </div>
            {summary.rows.length === 0 ? <p className="cte-muted">{t('who.listEmpty')}</p> : (
              // A box of its own height that scrolls, so a long list does not stretch the page (owner, 10 Dec 2026).
              <div className="cmp-scroll" tabIndex={0} role="region" aria-label={t(`who.list.${list}`, { count: summary.total_in_list })}>
              <table className="cmp-table cmp-table-sticky">
                <thead><tr><th scope="col">{t('who.col.name')}</th><th scope="col">{t('who.col.contact')}</th><th scope="col">{t('who.col.channel')}</th><th scope="col"><span className="cmp-sr">{t('who.col.actions')}</span></th></tr></thead>
                <tbody>
                  {summary.rows.map((r) => (
                    <tr key={r.id}>
                      <td>{personName(r)}{r.member === 'included' && <span className="cte-muted"> · {t('who.addedByHand')}</span>}</td>
                      <td>{r.channel === 'sms' || r.channel === 'whatsapp' ? r.phone ?? '—' : r.email ?? r.phone ?? '—'}</td>
                      <td>{t(`channel.${r.channel}`)}{r.excluded && <div className="cte-muted">{t(`exclusion.${r.excluded}`)}</div>}</td>
                      <td className="cmp-actions">
                        {r.member === 'excluded'
                          ? <Button size="sm" variant="ghost" onClick={() => { void member(r.id, null); }}>{t('who.putBack')}</Button>
                          : r.member === 'included'
                            ? <Button size="sm" variant="ghost" onClick={() => { void member(r.id, null); }}>{t('who.undoAdd')}</Button>
                            : <Button size="sm" variant="ghost" onClick={() => { void member(r.id, 'excluded'); }}>{t('who.remove')}</Button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
            {summary.total_in_list > PAGE && (
              <div className="cte-row">
                <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>{t('who.previous')}</Button>
                <span className="cte-muted">{t('who.page', { from: offset + 1, to: Math.min(offset + PAGE, summary.total_in_list), total: summary.total_in_list })}</span>
                <Button size="sm" variant="ghost" disabled={offset + PAGE >= summary.total_in_list} onClick={() => setOffset(offset + PAGE)}>{t('who.next')}</Button>
              </div>
            )}
          </div>
        )}

        <div className="cte-field">
          <span className="cte-label">{t('who.addCustomer')}</span>
          <input type="search" value={search} placeholder={t('who.searchPlaceholder')} aria-label={t('who.addCustomer')} onChange={(e) => setSearch(e.target.value)} />
          {hits.length > 0 && (
            <ul className="cte-files">
              {hits.map((h) => {
                const already = campaign.members.find((m) => m.customer_id === h.id);
                return (
                  <li key={h.id} className="cte-file">
                    <span>{personName(h)} <span className="cte-muted">{h.email ?? h.phone ?? ''}</span></span>
                    {already?.kind === 'included'
                      ? <span className="cte-muted">{t('who.alreadyAdded')}</span>
                      : <Button size="sm" variant="secondary" onClick={() => { void member(h.id, 'included'); setSearch(''); }}>{t('who.add')}</Button>}
                  </li>
                );
              })}
            </ul>
          )}
          {(addedMembers.length > 0 || excludedMembers.length > 0) && (
            <span className="cte-muted">{t('who.handSummary', { added: addedMembers.length, removed: excludedMembers.length })}</span>
          )}
        </div>
      </section>

      {/* How */}
      <section className="cte-card" aria-labelledby="cmp-how">
        <h2 id="cmp-how" className="cte-card-title">{t('how.title')}</h2>
        <p className="cte-muted">{t('how.intro')}</p>
        <fieldset className="cte-choice"><legend>{t('how.channels')}</legend>
          {allowed(form.purpose).map((c) => (
            <label key={c} className="cte-radio"><input type="checkbox" checked={form.channels.includes(c)} onChange={(e) => toggleChannel(c, e.target.checked)} /> {t(`channel.${c}`)}</label>
          ))}
        </fieldset>
        {!form.channels.length && <p className="cte-error" role="alert">{t('how.channelRequired')}</p>}
        <label className="cte-field cte-lang-field"><span className="cte-label">{t('how.default')}</span>
          <select value={form.default_channel} disabled={!form.channels.length} onChange={(e) => setForm({ ...form, default_channel: e.target.value as CampaignChannel })}>
            {form.channels.map((c) => <option key={c} value={c}>{t(`channel.${c}`)}</option>)}
          </select>
          <span className="cte-muted">{t('how.defaultHint')}</span>
        </label>
        {form.channels.includes('post') && <p className="cte-muted">{t('how.postNote')}</p>}
      </section>

      <CampaignWhat businessId={businessId} campaignId={id} templateId={form.template_id} about={form.about ?? ''} channels={form.channels} purpose={form.purpose} languages={languages}
        dirty={dirty} onTemplate={(tid) => setForm({ ...form, template_id: tid })} onAbout={(a) => setForm({ ...form, about: a })}
        onSavedDrafts={(tid) => { setCampaign((c) => (c ? { ...c, template_id: tid, about: form.about } : c)); setForm((f) => (f ? { ...f, template_id: tid } : f)); }} />

      <CampaignWhen businessId={businessId} campaign={campaign} dirty={dirty} onChange={setCampaign} />

      <CampaignResults businessId={businessId} campaign={campaign} />

      {editing && (
        <CriterionEditor initial={editing.index === null ? null : form.criteria[editing.index]} languages={languages}
          options={options} loadOptions={loadOptions} onClose={() => setEditing(null)}
          onSave={(c) => {
            setCriteria(editing.index === null ? [...form.criteria, c] : form.criteria.map((x, j) => (j === editing.index ? c : x)));
            setEditing(null);
          }} />
      )}
    </div>
  );
}
