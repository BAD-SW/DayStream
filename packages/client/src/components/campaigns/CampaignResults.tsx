import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../design-system/components/actions/Button';
import { Modal } from '../../design-system/components/feedback/Modal';
import { showMessage } from '../../design-system/components/feedback/dialogs';
import { formatDateTime } from '../../utils/format';
import * as api from '../../api/campaigns';
import type { Campaign, CampaignRun, CampaignResults as Totals, ResultKind, ResultPerson } from '../../api/campaigns';

/**
 * A campaign's Results (Phase 43 part 6; design 6): its totals across all sends (matched, sent, failed, not sent,
 * unsubscribed), each opening who is behind it, and its sends (the 5 latest, View all sends). Open and click
 * tracking is left for later (owner, 8 Dec 2026).
 */
const KINDS: ResultKind[] = ['matched', 'sent', 'delivered', 'failed', 'not_sent', 'unsubscribed', 'replies'];
/** Delivered and Replies are known for SMS and WhatsApp only (parts 7a and 7b): shown when the campaign uses either. */
const SMS_ONLY: ResultKind[] = ['delivered', 'replies'];
const LATEST = 5;
const PAGE = 20;

export function CampaignResults({ businessId, campaign }: { businessId: string; campaign: Campaign }) {
  const { t } = useTranslation('campaigns');
  const [totals, setTotals] = useState<Totals | null>(null);
  const [runs, setRuns] = useState<CampaignRun[]>([]);
  const [runsTotal, setRunsTotal] = useState(0);
  const [people, setPeople] = useState<ResultKind | null>(null);
  const [allRuns, setAllRuns] = useState(false);

  const load = useCallback(() => {
    api.campaignResults(businessId, campaign.id).then(setTotals).catch(() => setTotals(null));
    api.campaignRuns(businessId, campaign.id, 0, LATEST).then((r) => { setRuns(r.rows); setRunsTotal(r.total); }).catch(() => setRuns([]));
  }, [businessId, campaign.id]);
  // Read again whenever the page has a fresh copy of the campaign (after Run now, a schedule change, a send).
  useEffect(() => { load(); }, [load, campaign]);
  // While a send is going out, the numbers follow it.
  const sending = !!totals?.waiting || runs.some((r) => r.status === 'running');
  useEffect(() => {
    if (!sending) return;
    const timer = window.setInterval(load, 15_000);
    return () => window.clearInterval(timer);
  }, [sending, load]);

  return (
    <section className="cte-card" aria-labelledby="cmp-results">
      <h2 id="cmp-results" className="cte-card-title">{t('results.title')}</h2>
      {!totals || totals.sends === 0 ? <p className="cte-muted">{t('when.noRuns')}</p> : (
        <>
          <div className="cmp-totals">
            {KINDS.filter((k) => !SMS_ONLY.includes(k) || campaign.channels.includes('sms') || campaign.channels.includes('whatsapp')).map((k) => (
              <button key={k} type="button" className="cmp-total" disabled={!totals[k]} onClick={() => setPeople(k)}
                aria-label={t('results.open', { what: t(`results.kind.${k}`), count: totals[k] })}>
                <span className="cmp-total-value">{totals[k]}</span>
                <span className="cmp-total-label">{t(`results.kind.${k}`)}</span>
              </button>
            ))}
          </div>
          {totals.waiting > 0 && <p className="cte-muted">{t('results.waiting', { count: totals.waiting })}</p>}
          <p className="cte-muted">{t('results.note')}</p>
        </>
      )}

      <div className="cte-field">
        <span className="cte-label">{t('when.runs')}</span>
        {runs.length === 0 ? <span className="cte-muted">{t('when.noRuns')}</span> : (
          <>
            <RunsTable runs={runs} businessId={businessId} campaignId={campaign.id} onChange={load} />
            {runsTotal > runs.length && <Button size="sm" variant="ghost" onClick={() => setAllRuns(true)}>{t('when.viewAll', { count: runsTotal })}</Button>}
          </>
        )}
      </div>

      {people && <PeopleList businessId={businessId} campaignId={campaign.id} kind={people} onClose={() => setPeople(null)} />}
      {allRuns && <AllRuns businessId={businessId} campaignId={campaign.id} onClose={() => setAllRuns(false)} />}
    </section>
  );
}

function RunsTable({ runs, businessId, campaignId, onChange }: { runs: CampaignRun[]; businessId: string; campaignId: string; onChange: () => void }) {
  const { t } = useTranslation('campaigns');
  const anyLetters = runs.some((r) => r.letters > 0);
  return (
    <table className="cmp-table">
      <thead><tr>
        <th scope="col">{t('when.col.started')}</th><th scope="col">{t('when.col.status')}</th><th scope="col">{t('when.col.matched')}</th>
        <th scope="col">{t('when.col.sent')}</th><th scope="col">{t('when.col.failed')}</th><th scope="col">{t('when.col.skipped')}</th><th scope="col">{t('when.col.waiting')}</th>
        {anyLetters && <th scope="col">{t('letters.col')}</th>}
      </tr></thead>
      <tbody>
        {runs.map((r) => (
          <tr key={r.id}>
            <td>{formatDateTime(r.started_at)}</td><td>{t(`when.runStatus.${r.status}`)}</td><td>{r.matched}</td>
            <td>{r.sent}</td><td>{r.failed + r.bounced}</td><td>{r.skipped}</td><td>{r.pending}</td>
            {anyLetters && <td>{r.letters > 0 && <Letters run={r} businessId={businessId} campaignId={campaignId} onChange={onChange} />}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A send's letters (part 7c): the PDF on either paper, the list, and Mark as posted. */
function Letters({ run, businessId, campaignId, onChange }: { run: CampaignRun; businessId: string; campaignId: string; onChange: () => void }) {
  const { t } = useTranslation('campaigns');
  const [busy, setBusy] = useState(false);
  const save = async (kind: 'pdf' | 'csv', size?: 'a4' | 'letter') => {
    setBusy(true);
    try {
      const blob = await api.downloadLetters(businessId, campaignId, run.id, kind, size);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `letters-${run.id.slice(0, 8)}${size ? `-${size}` : ''}.${kind}`;
      document.body.appendChild(a); a.click(); a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { void showMessage({ message: t('letters.downloadFailed'), tone: 'error' }); }
    finally { setBusy(false); }
  };
  const posted = async (value: boolean) => {
    setBusy(true);
    try { await api.markPosted(businessId, campaignId, run.id, value); onChange(); }
    catch { void showMessage({ message: t('letters.postedFailed'), tone: 'error' }); }
    finally { setBusy(false); }
  };
  return (
    <div className="cmp-letters">
      <span className="cte-muted">{t('letters.count', { count: run.letters })}</span>
      <div className="cte-row">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => { void save('pdf'); }}>{t('letters.pdf')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void save('pdf', 'a4'); }}>{t('letters.a4')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void save('pdf', 'letter'); }}>{t('letters.letter')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void save('csv'); }}>{t('letters.csv')}</Button>
      </div>
      {run.posted_at
        ? <span className="cte-muted">{t('letters.postedOn', { when: formatDateTime(run.posted_at) })} <button type="button" className="lk2" disabled={busy} onClick={() => { void posted(false); }}>{t('letters.undoPosted')}</button></span>
        : <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void posted(true); }}>{t('letters.markPosted')}</Button>}
    </div>
  );
}

function Pager({ offset, total, onChange }: { offset: number; total: number; onChange: (offset: number) => void }) {
  const { t } = useTranslation('campaigns');
  if (total <= PAGE) return null;
  return (
    <div className="cte-row">
      <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - PAGE))}>{t('who.previous')}</Button>
      <span className="cte-muted">{t('who.page', { from: offset + 1, to: Math.min(offset + PAGE, total), total })}</span>
      <Button size="sm" variant="ghost" disabled={offset + PAGE >= total} onClick={() => onChange(offset + PAGE)}>{t('who.next')}</Button>
    </div>
  );
}

/** Every send of the campaign, a page at a time. */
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
        <div className="cte-stack"><RunsTable runs={page.rows} businessId={businessId} campaignId={campaignId} onChange={() => setOffset((o) => o)} /><Pager offset={offset} total={page.total} onChange={setOffset} /></div>
      )}
    </Modal>
  );
}

/** Who is behind one of the totals, a page at a time, with why for those not sent or failed. */
function PeopleList({ businessId, campaignId, kind, onClose }: { businessId: string; campaignId: string; kind: ResultKind; onClose: () => void }) {
  const { t } = useTranslation('campaigns');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ rows: ResultPerson[]; total: number } | null>(null);
  useEffect(() => {
    let live = true;
    api.resultPeople(businessId, campaignId, kind, offset, PAGE).then((r) => { if (live) setPage(r); }).catch(() => { if (live) setPage({ rows: [], total: 0 }); });
    return () => { live = false; };
  }, [businessId, campaignId, kind, offset]);
  const name = (p: ResultPerson) => [p.first_name, p.last_name].filter(Boolean).join(' ') || t('results.removedPerson');
  const why = (p: ResultPerson) => {
    if (p.status === 'skipped') return t(`results.reason.${p.error ?? 'other'}`, { defaultValue: t('results.reason.other') });
    // DayStream's own reasons are shown in words; a provider's message as it came.
    if (p.status === 'failed' || p.status === 'bounced') return p.error ? t(`results.reason.${p.error}`, { defaultValue: p.error }) : '';
    return '';
  };
  return (
    <Modal open onClose={onClose} size="lg" title={t('results.peopleTitle', { what: t(`results.kind.${kind}`) })}>
      {!page ? <p className="cte-muted">{t('common:loading')}</p> : (
        <div className="cte-stack">
          <table className="cmp-table">
            <thead><tr>
              <th scope="col">{t('who.col.name')}</th><th scope="col">{t('who.col.contact')}</th><th scope="col">{t('results.col.send')}</th>
              <th scope="col">{t('results.col.outcome')}</th>
            </tr></thead>
            <tbody>
              {page.rows.map((p) => (
                <tr key={p.delivery_id}>
                  <td>{name(p)}</td><td>{p.address ?? '—'}</td><td>{formatDateTime(p.run_started_at)}</td>
                  <td>{t(`results.status.${p.status}`)}{p.unsubscribed_at && <div className="cte-muted">{t('results.unsubscribedOn', { when: formatDateTime(p.unsubscribed_at) })}</div>}
                    {why(p) && <div className="cte-muted">{why(p)}</div>}
                    {p.reply && <blockquote className="cmp-reply">{p.reply}<div className="cte-muted">{t('results.repliedOn', { when: formatDateTime(p.replied_at ?? '') })}</div></blockquote>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager offset={offset} total={page.total} onChange={setOffset} />
        </div>
      )}
    </Modal>
  );
}
