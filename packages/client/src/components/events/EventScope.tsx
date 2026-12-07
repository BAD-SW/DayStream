import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button } from '../../design-system/components/actions/Button';
import { Modal } from '../../design-system/components/feedback/Modal';
import { Alert } from '../../design-system/components/feedback/Alert';
import * as eventsApi from '../../api/events';
import type { Event, Scope, SessionMaterialChange } from '../../api/events';
import { formatDay, formatTime } from '../../utils/format';
import { errorText } from './eventHelpers';

/**
 * What a change to a session of a repeating event applies to: this session, or this and later sessions
 * (spec 51, design 6.7). `laterOnly` is for a change to how the event repeats, which only the later sessions can take.
 */
export function ScopeDialog({ title, confirmLabel, laterOnly, busy, onClose, onConfirm }: {
  title: string; confirmLabel: string; laterOnly?: boolean; busy?: boolean; onClose: () => void; onConfirm: (scope: Scope) => void;
}) {
  const { t } = useTranslation('events');
  const name = useId();
  const [scope, setScope] = useState<Scope>(laterOnly ? 'later' : 'this');
  return (
    <Modal open onClose={onClose} title={title} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>{t('scope.back')}</Button><Button onClick={() => onConfirm(scope)} loading={busy}>{confirmLabel}</Button></>}>
      <fieldset className="evw-scope">
        <legend className="evw-scope-legend">{t('scope.question')}</legend>
        <label className="evw-radio">
          <input type="radio" name={name} value="this" checked={scope === 'this'} disabled={laterOnly} onChange={() => setScope('this')} autoFocus={!laterOnly} />
          <span>{t('scope.this')}<small>{t('scope.thisHint')}</small></span>
        </label>
        <label className="evw-radio">
          <input type="radio" name={name} value="later" checked={scope === 'later'} onChange={() => setScope('later')} autoFocus={!!laterOnly} />
          <span>{t('scope.later')}<small>{t('scope.laterHint')}</small></span>
        </label>
      </fieldset>
      {laterOnly && <p className="mk-hint">{t('scope.repeatOnlyLater')}</p>}
    </Modal>
  );
}

/**
 * After a change to this and later sessions that moved the time or place of sessions with people registered:
 * one step that sends the same message to each of those sessions' people (decision 14). Sessions already
 * sent to stay sent when a retry is needed.
 */
export function SessionsNotice({ event, changes, timezone, onClose }: {
  event: Event; changes: SessionMaterialChange[]; timezone: string; onClose: () => void;
}) {
  const { t } = useTranslation('events');
  const people = changes.reduce((n, c) => n + c.registrations, 0);
  const days = changes[0]?.refund_days ?? 0;
  const [subject, setSubject] = useState(t('notice.subject', { title: event.title }));
  const [content, setContent] = useState(t('later.noticeMessage', {
    title: event.title, start: formatTime(event.start_time, timezone), end: formatTime(event.end_time, timezone),
    place: event.location_name ? t('notice.at', { location: event.location_name }) : '', days,
  }));
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const left = changes.filter((c) => !sent.has(c.event_id));
  const send = async () => {
    setSending(true); setError('');
    const done = new Set(sent);
    let problem = '';
    for (const c of left) {
      try { await eventsApi.sendCommunication(c.event_id, { subject, content }); done.add(c.event_id); }
      catch (err: unknown) { problem = errorText(err, t('notice.sendFailed')); break; }
    }
    setSent(done); setSending(false);
    if (problem) setError(t('later.noticePartial', { sent: done.size, total: changes.length, reason: problem }));
    else onClose();
  };
  return (
    <Modal open onClose={onClose} title={t('later.noticeTitle', { count: changes.length })} size="md"
      footer={<><Button variant="ghost" onClick={onClose}>{t('notice.dontSend')}</Button><Button onClick={send} loading={sending}>{t('notice.send', { count: left.reduce((n, c) => n + c.registrations, 0) })}</Button></>}>
      <p style={{ marginTop: 0, fontSize: 'var(--font-size-sm)' }}>
        <Trans i18nKey="later.noticeBody" ns="events" count={people} values={{ sessions: changes.length, days }} components={[<b key="b" />]} />
      </p>
      <ul className="evw-list" aria-label={t('later.noticeSessions')}>
        {changes.map((c) => (
          <li key={c.event_id} className="evw-item">
            <div className="evw-item-main">
              <b>{c.occurs_on ? formatDay(c.occurs_on, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : event.title}</b>
              <small>{t('later.noticePeople', { count: c.registrations })}{sent.has(c.event_id) ? ` · ${t('later.noticeSent')}` : ''}</small>
            </div>
          </li>
        ))}
      </ul>
      <div className="evw-modal-field">
        <label htmlFor="evw-sn-subject">{t('messages.subject')}</label>
        <input id="evw-sn-subject" type="text" value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="evw-modal-field">
        <label htmlFor="evw-sn-message">{t('messages.message')}</label>
        <textarea id="evw-sn-message" rows={8} value={content} onChange={(e) => setContent(e.target.value)} />
      </div>
      {error && <Alert variant="error">{error}</Alert>}
    </Modal>
  );
}
