import { useEffect, useState } from 'react';
import { useTranslation, Trans } from 'react-i18next';
import { Button } from '../../design-system/components/actions/Button';
import { Modal } from '../../design-system/components/feedback/Modal';
import { Alert } from '../../design-system/components/feedback/Alert';
import * as eventsApi from '../../api/events';
import type { Event, EventReport, Communication, EventHistoryEntry, MaterialChange, Clash } from '../../api/events';
import { formatCurrency } from '../../utils/currency';
import { formatDate, formatDateTime, formatPercent, formatTime } from '../../utils/format';
import { dayLabel } from '../../utils/zonedTime';
import { errorText, changedGroups, clashMessage } from './eventHelpers';

/** A clash in plain words ("Anna is in an appointment (Massage) 10:00–11:00"). */
export function useClashText(timezone: string, eventDate?: string) {
  const { t } = useTranslation('events');
  return (c: Clash): string => {
    const m = clashMessage(c, timezone, t('clash.unnamed'), eventDate, (d) => dayLabel(d, { day: 'numeric', month: 'short' }));
    return t(m.key, m.values).trim();
  };
}

/** The figures strip: registered of capacity, confirmed, revenue, attendance, waiting list and cancellations. */
export function EventFigures({ event, refreshKey }: { event: Event; refreshKey: number }) {
  const { t } = useTranslation('events');
  const [report, setReport] = useState<EventReport | null>(null);
  useEffect(() => {
    let off = false;
    eventsApi.getEventReport(event.id).then((r) => { if (!off) setReport(r); }).catch(() => { if (!off) setReport(null); });
    return () => { off = true; };
  }, [event.id, refreshKey]);
  const pct = (v: number | undefined) => formatPercent(Number(v || 0));
  const figures: Array<[string, string]> = [
    [event.capacity === null ? `${event.registered} · ${t('figures.noLimit')}` : `${event.registered} / ${event.capacity}`,
      event.capacity === null ? t('figures.registeredNoLimit') : t('figures.registered', { percent: pct(report?.capacityUtilization) })],
    [String(report?.registrations?.confirmed ?? 0), t('figures.confirmed')],
    [formatCurrency(report?.revenue || 0), t('figures.revenue')],
    [pct(report?.attendanceRate), t('figures.attendanceRate')],
    [String(report?.waitlistSize ?? event.waiting), t('figures.waitingList')],
    [pct(report?.cancellationRate), t('figures.cancellationRate')],
  ];
  return (
    <div className="evw-kpis" aria-label={t('figures.title')}>
      {figures.map(([value, label]) => (
        <div key={label} className="evw-kpi"><b>{report ? value : '—'}</b><small>{label}</small></div>
      ))}
    </div>
  );
}

/** Tell the registered people about a date, time or place change (decision 14); prefilled and editable. */
export function ChangeNotice({ event, notice, timezone, onClose }: { event: Event; notice: MaterialChange; timezone: string; onClose: () => void }) {
  const { t } = useTranslation('events');
  const day = (iso: string) => formatDate(iso, { timeZone: timezone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const time = (iso: string) => formatTime(iso, timezone);
  const until = formatDate(notice.refund_until, { timeZone: timezone, day: 'numeric', month: 'long', year: 'numeric' });
  const [subject, setSubject] = useState(t('notice.subject', { title: event.title }));
  const [content, setContent] = useState(t('notice.message', {
    title: event.title, day: day(event.start_time), start: time(event.start_time), end: time(event.end_time),
    place: event.location_name ? t('notice.at', { location: event.location_name }) : '', until,
  }));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const send = async () => {
    setSending(true); setError('');
    try { await eventsApi.sendCommunication(event.id, { subject, content }); onClose(); }
    catch (err: unknown) { setError(errorText(err, t('notice.sendFailed'))); }
    finally { setSending(false); }
  };
  return (
    <Modal open onClose={onClose} title={t('notice.title')} size="md"
      footer={<><Button variant="ghost" onClick={onClose}>{t('notice.dontSend')}</Button><Button onClick={send} loading={sending}>{t('notice.send', { count: notice.registrations })}</Button></>}>
      <p style={{ marginTop: 0, fontSize: 'var(--font-size-sm)' }}><Trans i18nKey="notice.body" ns="events" count={notice.registrations} values={{ until, days: notice.refund_days }} components={[<b key="b" />]} /></p>
      <div className="evw-modal-field">
        <label htmlFor="evw-notice-subject">{t('messages.subject')}</label>
        <input id="evw-notice-subject" type="text" value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="evw-modal-field">
        <label htmlFor="evw-notice-message">{t('messages.message')}</label>
        <textarea id="evw-notice-message" rows={8} value={content} onChange={(e) => setContent(e.target.value)} />
      </div>
      {error && <Alert variant="error">{error}</Alert>}
    </Modal>
  );
}

/** Messages: send one to everyone registered, and the list of those sent. */
export function EventMessages({ event, canAct }: { event: Event; canAct: boolean }) {
  const { t } = useTranslation('events');
  const [sent, setSent] = useState<Communication[]>([]);
  const [subject, setSubject] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => eventsApi.getCommunications(event.id).then(setSent).catch(() => setSent([]));
  useEffect(() => { void load(); }, [event.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    setBusy(true); setNote(null);
    try {
      await eventsApi.sendCommunication(event.id, { subject: subject.trim(), content: content.trim() });
      setSubject(''); setContent(''); setNote({ ok: true, text: t('messages.sent') }); await load();
    } catch (err: unknown) { setNote({ ok: false, text: errorText(err, t('messages.sendFailed')) }); }
    finally { setBusy(false); }
  };
  return (
    <div className="q-sec">
      <div className="q-sec-h">{t('messages.title')}</div>
      <div className="q-sec-b">
        {canAct && (
          <>
            <div className="mk-f">
              <div className="mk-l">{t('messages.subject')}</div>
              <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} aria-label={t('messages.subject')} />
            </div>
            <div className="mk-f">
              <div className="mk-l">{t('messages.message')}</div>
              <textarea rows={4} value={content} onChange={(e) => setContent(e.target.value)} aria-label={t('messages.message')} />
            </div>
            <p className="mk-hint">{t('messages.toEveryone', { count: event.registered })}</p>
            {note && <p className={note.ok ? 'mk-hint' : 'mk-warn'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
            <div className="evw-inline evw-end">
              <button type="button" className="btn" disabled={busy || !subject.trim() || !content.trim() || event.registered === 0} onClick={send}>{busy ? t('window.saving') : t('messages.send')}</button>
            </div>
          </>
        )}
        <h4 className="evw-sub">{t('messages.sentTitle')}</h4>
        {sent.length === 0 ? <p className="mk-hint">{t('messages.none')}</p> : (
          <ul className="evw-list">
            {sent.map((c) => (
              <li key={c.id} className="evw-item">
                <div className="evw-item-main"><b>{c.subject}</b><small>{formatDateTime(c.sent_at)} · {t('messages.recipients', { count: Number(c.recipient_count) })}</small></div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** History: what was done to the event and by whom, newest first; collapsed until opened. */
export function EventHistory({ eventId, timezone, refreshKey }: { eventId: string; timezone: string; refreshKey: number }) {
  const { t } = useTranslation('events');
  const clashText = useClashText(timezone);
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<EventHistoryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let off = false;
    setFailed(false);
    eventsApi.getEventHistory(eventId)
      .then((r) => { if (!off) setEntries([...r].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())); })
      .catch(() => { if (!off) setFailed(true); });
    return () => { off = true; };
  }, [open, eventId, refreshKey]);
  const what = (action: string) => t(`history.action.${action.replace(/^event\./, '')}`, { defaultValue: action.replace(/^event\./, '').replace(/_/g, ' ') });
  return (
    <div className="q-sec">
      <div className="q-sec-h evw-head">
        <span>{t('history.title')}</span>
        <button type="button" className="btn ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('history.hide') : t('history.show')}</button>
      </div>
      {open && (
        <div className="q-sec-b">
          {failed ? <p className="mk-warn">{t('history.loadFailed')}</p>
            : !entries ? <p className="mk-hint">{t('common:loading')}</p>
            : entries.length === 0 ? <p className="mk-hint">{t('history.empty')}</p> : (
              <div className="evw-table-wrap">
                <table className="evw-table">
                  <thead><tr><th>{t('history.when')}</th><th>{t('history.who')}</th><th>{t('history.what')}</th><th>{t('history.details')}</th></tr></thead>
                  <tbody>
                    {entries.map((e) => {
                      const groups = e.action === 'event.updated' ? changedGroups(e.details) : [];
                      const clashes = e.details?.clashes ?? [];
                      return (
                        <tr key={e.id}>
                          <td className="evw-when">{formatDateTime(e.at, timezone)}</td>
                          <td>{e.who || t('history.system')}</td>
                          <td>{what(e.action)}</td>
                          <td>
                            {groups.length > 0 && <div>{t('history.changed', { fields: groups.map((g) => t(`history.field.${g}`, { defaultValue: g })).join(', ') })}</div>}
                            {clashes.length > 0 && <div>{t('history.clashes')} {clashes.map(clashText).join('; ')}</div>}
                            {groups.length === 0 && clashes.length === 0 && <span className="evw-muted">—</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      )}
    </div>
  );
}
