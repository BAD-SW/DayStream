import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../design-system/components/actions/Button';
import { Badge } from '../../design-system/components/data/Badge';
import { Modal } from '../../design-system/components/feedback/Modal';
import { askConfirm, showMessage } from '../../design-system/components/feedback/dialogs';
import { errorText } from '../events/eventHelpers';
import { DateInput } from '../../design-system/components/forms/DateInput';
import { QuarterTimeInput } from '../../design-system/components/forms/QuarterTimeInput';
import { formatDateTime } from '../../utils/format';
import * as api from '../../api/campaigns';
import type { Campaign, CampaignRun, Readiness, EveryUnit } from '../../api/campaigns';

/**
 * A campaign's When (Phase 43, design 3): fixed (a date and time, or Send now) or recurring (a start, every N
 * minutes to months, an optional end, whether to send again to people who already received it), in the business's
 * time zone; Pause and Resume; what is still missing; the runs so far.
 */
const UNITS: EveryUnit[] = ['minutes', 'hours', 'days', 'weeks', 'months'];
/** Recurring campaigns run at most every 15 minutes (owner, 8 Dec 2026). */
const MIN_MINUTES = 15;
/** Sends shown on the page; the rest in View all sends. */
const LATEST = 5;
const PAGE = 20;

/**
 * A date and a time side by side (owner, 8 Dec 2026: the browser's combined field is hard to use): the calendar in the
 * person's date format, and a time they can type ("9:30 pm", "2130") or pick by the quarter hour. The value is
 * "YYYY-MM-DDTHH:mm" once both are given, "" until then.
 */
function DateTimeField({ id, label, value, onChange, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  const { t } = useTranslation('campaigns');
  const [date, setDate] = useState(value.slice(0, 10));
  const [time, setTime] = useState(value.slice(11, 16));
  const emit = (d: string, tm: string) => onChange(d && tm ? `${d}T${tm}` : '');
  return (
    <div className="cte-field">
      <span className="cte-label" id={`${id}-label`}>{label}</span>
      <div className="cte-row" role="group" aria-labelledby={`${id}-label`}>
        <DateInput id={`${id}-date`} aria-label={t('when.date')} style={{ width: '11rem' }} value={date} onChange={(d) => { setDate(d); emit(d, time); }} />
        <QuarterTimeInput id={`${id}-time`} aria-label={t('when.time')} className="cmp-time" value={time} onChange={(tm) => { setTime(tm); emit(date, tm); }} />
      </div>
      {hint && <span className="cte-muted">{hint}</span>}
    </div>
  );
}

export function CampaignWhen({ businessId, campaign, dirty, onChange }: {
  businessId: string; campaign: Campaign;
  /** Unsaved changes on the page: they must be saved before the campaign is scheduled. */
  dirty: boolean;
  onChange: (c: Campaign) => void;
}) {
  const { t } = useTranslation('campaigns');
  const [kind, setKind] = useState<'fixed' | 'recurring'>(campaign.schedule_kind);
  const [sendAt, setSendAt] = useState(campaign.send_at_local ?? '');
  const [startsAt, setStartsAt] = useState(campaign.starts_at_local ?? '');
  const [everyValue, setEveryValue] = useState(String(campaign.every_value ?? 1));
  const [everyUnit, setEveryUnit] = useState<EveryUnit>(campaign.every_unit ?? 'weeks');
  const [endsAt, setEndsAt] = useState(campaign.ends_at_local ?? '');
  const [resend, setResend] = useState(campaign.resend_to_previous);
  const [missing, setMissing] = useState<Readiness[]>([]);
  const [runs, setRuns] = useState<CampaignRun[]>([]);
  const [runsTotal, setRunsTotal] = useState(0);
  const [allOpen, setAllOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    api.campaignReadiness(businessId, campaign.id).then(setMissing).catch(() => setMissing([]));
    api.campaignRuns(businessId, campaign.id, 0, LATEST).then((r) => { setRuns(r.rows); setRunsTotal(r.total); }).catch(() => setRuns([]));
  }, [businessId, campaign.id]);
  useEffect(() => { refresh(); }, [refresh, campaign.updated_at, campaign.template_id]);
  // While a run is sending, its numbers are refreshed.
  const sending = runs.some((r) => r.status === 'running') || campaign.status === 'scheduled' || campaign.status === 'active';
  useEffect(() => {
    if (!sending) return;
    const timer = window.setInterval(() => {
      api.campaignRuns(businessId, campaign.id, 0, LATEST).then((r) => { setRuns(r.rows); setRunsTotal(r.total); }).catch(() => undefined);
      api.getCampaign(businessId, campaign.id).then((c) => { if (c.status !== campaign.status || c.next_run_at !== campaign.next_run_at) onChange(c); }).catch(() => undefined);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [sending, businessId, campaign.id, campaign.status, campaign.next_run_at, onChange]);

  const act = async (work: () => Promise<Campaign>) => {
    setBusy(true);
    try { onChange(await work()); refresh(); }
    catch (err: unknown) {
      const details = (err as { response?: { data?: { details?: unknown } } })?.response?.data?.details;
      if (Array.isArray(details)) setMissing(details as Readiness[]);
      void showMessage({ message: errorText(err, t('templates.actionFailed')), tone: 'error' });
    } finally { setBusy(false); }
  };
  // With no criteria the campaign reaches every customer who can be reached: confirmed first.
  const everyone = campaign.audience_criteria.length === 0 && !campaign.members.some((m) => m.kind === 'included');
  const confirmEveryone = async () => !everyone || askConfirm({ message: t('when.everyoneConfirm'), confirmLabel: t('when.everyoneYes') });
  const schedule = async () => { if (!(await confirmEveryone())) return; return act(() => api.scheduleCampaign(businessId, campaign.id, kind === 'fixed'
    ? { kind, send_at: sendAt }
    : { kind, starts_at: startsAt, every_value: Number(everyValue), every_unit: everyUnit, ends_at: endsAt || null, resend_to_previous: resend })); };
  /** Run now (to try it): sent at once to everyone it reaches; the schedule stays as it is. */
  const runNow = async () => {
    if (!(await askConfirm({ message: t('when.runNowConfirm'), confirmLabel: t('when.runNow') }))) return;
    if (!(await confirmEveryone())) return;
    setBusy(true);
    try {
      const r = await api.runCampaignNow(businessId, campaign.id);
      refresh();
      onChange(await api.getCampaign(businessId, campaign.id));
      void showMessage({ message: r.matched ? t('when.runNowDone', { matched: r.matched, sent: r.sent, skipped: r.skipped, pending: r.pending }) : t('when.runNowNobody'), tone: r.matched ? 'success' : 'info' });
    } catch (err: unknown) {
      const details = (err as { response?: { data?: { details?: unknown } } })?.response?.data?.details;
      if (Array.isArray(details)) setMissing(details as Readiness[]);
      void showMessage({ message: errorText(err, t('templates.actionFailed')), tone: 'error' });
    } finally { setBusy(false); }
  };

  // Only an archived campaign is closed; a completed one can be given a new time (owner, 8 Dec 2026).
  const closed = campaign.status === 'archived';
  const blocked = dirty || missing.length > 0 || closed;
  const unconnected = campaign.channels.filter((c) => c !== 'email');
  const running = campaign.status === 'scheduled' || campaign.status === 'active';

  return (
    <section className="cte-card" aria-labelledby="cmp-when">
      <div className="cte-card-head">
        <h2 id="cmp-when" className="cte-card-title">{t('when.title')}</h2>
        <Badge variant={running ? 'success' : campaign.status === 'paused' ? 'warning' : 'neutral'}>{t(`campaign.status.${campaign.status}`)}</Badge>
      </div>
      {campaign.next_run_local && running && <p className="cte-muted">{t('when.next', { when: campaign.next_run_local.replace('T', ' ') })}</p>}
      {campaign.status === 'paused' && <p className="cte-warn">{t(`when.paused.${campaign.paused_reason ?? 'owner'}`)}</p>}
      {campaign.status === 'completed' && <p className="cte-muted">{t(campaign.schedule_kind === 'fixed' ? 'when.completedFixed' : 'when.completedRecurring')}</p>}
      <p className="cte-muted">{t('when.timezone', { timezone: campaign.timezone })}</p>
      {campaign.last_checked_at && <p className="cte-muted">{t('when.lastChecked', { when: formatDateTime(campaign.last_checked_at) })}</p>}

      {!closed && (
        <>
          <div className="cte-row" role="radiogroup" aria-labelledby="cmp-kind-label">
            <span className="cte-label" id="cmp-kind-label">{t('when.kind')}</span>
            <label className="cte-radio"><input type="radio" name="cmp-kind" checked={kind === 'fixed'} onChange={() => setKind('fixed')} /> {t('when.fixed')}</label>
            <label className="cte-radio"><input type="radio" name="cmp-kind" checked={kind === 'recurring'} onChange={() => setKind('recurring')} /> {t('when.recurring')}</label>
          </div>
          {kind === 'fixed' ? (
            <div className="cte-row">
              <DateTimeField id="cmp-send-at" label={t('when.sendAt')} value={sendAt} onChange={setSendAt} />
            </div>
          ) : (
            <div className="cte-grid">
              <DateTimeField id="cmp-starts-at" label={t('when.startsAt')} value={startsAt} onChange={setStartsAt} />
              <div className="cte-field"><span className="cte-label" id="cmp-every">{t('when.every')}</span>
                <div className="cte-row" role="group" aria-labelledby="cmp-every">
                  <input inputMode="numeric" aria-label={t('when.everyValue')} className="cmp-every-value" value={everyValue}
                    onChange={(e) => setEveryValue(e.target.value.replace(/\D/g, ''))}
                    onBlur={() => { if (everyUnit === 'minutes' && Number(everyValue || 0) < MIN_MINUTES) setEveryValue(String(MIN_MINUTES)); else if (!Number(everyValue)) setEveryValue('1'); }} />
                  <select aria-label={t('when.everyUnit')} value={everyUnit} onChange={(e) => {
                    const unit = e.target.value as EveryUnit;
                    setEveryUnit(unit);
                    if (unit === 'minutes' && Number(everyValue || 0) < MIN_MINUTES) setEveryValue(String(MIN_MINUTES));
                  }}>
                    {UNITS.map((u) => <option key={u} value={u}>{t(`when.unit.${u}`)}</option>)}
                  </select>
                  {everyUnit === 'minutes' && <span className="cte-muted">{t('when.minimum', { minutes: MIN_MINUTES })}</span>}
                </div>
              </div>
              <DateTimeField id="cmp-ends-at" label={t('when.endsAt')} value={endsAt} onChange={setEndsAt} hint={t('when.endsHint')} />
              <label className="cte-radio"><input type="checkbox" checked={resend} onChange={(e) => setResend(e.target.checked)} /> {t('when.resend')}</label>
            </div>
          )}

          {(dirty || missing.length > 0) && (
            <ul className="cte-rules" aria-live="polite">
              {dirty && <li className="cte-warn">{t('when.saveFirst')}</li>}
              {missing.map((m, i) => <li key={i} className="cte-warn">{t(`when.missing.${m.reason}`, { channel: m.channel ? t(`channel.${m.channel}`) : '', language: m.language ?? '' })}</li>)}
            </ul>
          )}
          {unconnected.length > 0 && <p className="cte-warn">{t('when.notConnected', { channels: unconnected.map((c) => t(`channel.${c}`)).join(', ') })}</p>}

          <div className="cte-actions">
            {kind === 'fixed'
              ? <Button onClick={() => { void schedule(); }} loading={busy} disabled={blocked || !sendAt}>{running ? t('when.update') : t('when.schedule')}</Button>
              : <Button onClick={() => { void schedule(); }} loading={busy} disabled={blocked || !startsAt || !everyValue}>{running ? t('when.update') : t('when.start')}</Button>}
            {/* The same for both: a run at once, to try the campaign (owner, 8 Dec 2026). */}
            <Button variant="secondary" onClick={() => { void runNow(); }} disabled={blocked || busy || campaign.status === 'paused'}>{t('when.runNow')}</Button>
            {running && <Button variant="ghost" disabled={busy} onClick={() => { void act(() => api.pauseCampaign(businessId, campaign.id)); }}>{t('when.pause')}</Button>}
            {campaign.status === 'paused' && <Button variant="secondary" disabled={busy || dirty} onClick={() => { void act(() => api.resumeCampaign(businessId, campaign.id)); }}>{t('when.resume')}</Button>}
          </div>
        </>
      )}

      <div className="cte-field">
        <span className="cte-label">{t('when.runs')}</span>
        {runs.length === 0 ? <span className="cte-muted">{t('when.noRuns')}</span> : (
          <>
            <RunsTable runs={runs} />
            {runsTotal > runs.length && <Button size="sm" variant="ghost" onClick={() => setAllOpen(true)}>{t('when.viewAll', { count: runsTotal })}</Button>}
          </>

        )}
      </div>
      {allOpen && <AllRuns businessId={businessId} campaignId={campaign.id} onClose={() => setAllOpen(false)} />}
    </section>
  );
}

function RunsTable({ runs }: { runs: CampaignRun[] }) {
  const { t } = useTranslation('campaigns');
  return (
    <table className="cmp-table">
      <thead><tr>
        <th scope="col">{t('when.col.started')}</th><th scope="col">{t('when.col.status')}</th><th scope="col">{t('when.col.matched')}</th>
        <th scope="col">{t('when.col.sent')}</th><th scope="col">{t('when.col.failed')}</th><th scope="col">{t('when.col.skipped')}</th><th scope="col">{t('when.col.waiting')}</th>
      </tr></thead>
      <tbody>
        {runs.map((r) => (
          <tr key={r.id}>
            <td>{formatDateTime(r.started_at)}</td><td>{t(`when.runStatus.${r.status}`)}</td><td>{r.matched}</td>
            <td>{r.sent}</td><td>{r.failed + r.bounced}</td><td>{r.skipped}</td><td>{r.pending}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Every send of the campaign, a page at a time (owner, 8 Dec 2026: the list keeps growing). */
function AllRuns({ businessId, campaignId, onClose }: { businessId: string; campaignId: string; onClose: () => void }) {
  const { t } = useTranslation('campaigns');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ rows: CampaignRun[]; total: number } | null>(null);
  useEffect(() => {
    let live = true;
    api.campaignRuns(businessId, campaignId, offset, PAGE).then((r) => { if (live) setPage(r); }).catch(() => { if (live) setPage({ rows: [], total: 0 }); });
    return () => { live = false; };
  }, [businessId, campaignId, offset]);
  return (
    <Modal open onClose={onClose} size="lg" title={t('when.allTitle')}>
      {!page ? <p className="cte-muted">{t('common:loading')}</p> : (
        <div className="cte-stack">
          <RunsTable runs={page.rows} />
          {page.total > PAGE && (
            <div className="cte-row">
              <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>{t('who.previous')}</Button>
              <span className="cte-muted">{t('who.page', { from: offset + 1, to: Math.min(offset + PAGE, page.total), total: page.total })}</span>
              <Button size="sm" variant="ghost" disabled={offset + PAGE >= page.total} onClick={() => setOffset(offset + PAGE)}>{t('who.next')}</Button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}