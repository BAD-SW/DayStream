import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DateInput } from '../../design-system/components/forms/DateInput';
import * as eventsApi from '../../api/events';
import type { EventInput, RepeatInput, SessionPreview } from '../../api/events';
import { formatDay, formatTime } from '../../utils/format';
import { weekdayOrder } from '../../utils/displayFormats';
import { clashMessage } from './eventHelpers';
import { repeatSummary, toRepeatInput } from './repeatHelpers';
import type { RepeatForm } from './repeatHelpers';

const pad = (n: number) => String(n).padStart(2, '0');
/** The name of a weekday (0 Sunday … 6 Saturday) in the person's language; 2026-01-04 is a Sunday. */
const weekdayName = (dow: number, style: 'short' | 'long') => formatDay(`2026-01-${pad(4 + dow)}`, { weekday: style });

/** The repeat in plain words ("Every week on Tuesday and Thursday, never ends"). */
export function useRepeatSummary(): (r: RepeatInput) => string {
  const { t } = useTranslation('events');
  return (r) => {
    const order = weekdayOrder();
    const names = [...r.weekdays].sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((d) => weekdayName(d, 'long'));
    const days = names.length > 1 ? `${names.slice(0, -1).join(', ')} ${t('repeat.and')} ${names[names.length - 1]}` : names[0] || '';
    const s = repeatSummary(r, { days: () => days, date: (iso) => formatDay(iso) });
    return t(s.key, s.values);
  };
}

/**
 * The Repeat settings: off by default ("Does not repeat"); on, the weekdays, every N weeks and how it ends.
 * `showSwitch` false is a session of a repeating event, which always repeats.
 */
export function RepeatFields({ repeat, onChange, date, disabled, showSwitch }: {
  repeat: RepeatForm; onChange: (p: Partial<RepeatForm>) => void; date: string; disabled: boolean; showSwitch: boolean;
}) {
  const { t } = useTranslation('events');
  const summarise = useRepeatSummary();
  const uid = useId();
  const input = toRepeatInput(repeat, date);
  const toggleDay = (d: number) => onChange({ weekdays: repeat.weekdays.includes(d) ? repeat.weekdays.filter((x) => x !== d) : [...repeat.weekdays, d] });
  const weeks = Number(repeat.everyWeeks) || 1;
  return (
    <div className="evw-repeat">
      {showSwitch && (
        <label className="evw-switch">
          <input type="checkbox" role="switch" checked={repeat.on} disabled={disabled} onChange={(e) => onChange({ on: e.target.checked })} />
          <span>{t('repeat.repeats')}<small>{repeat.on ? t('repeat.on') : t('repeat.off')}</small></span>
        </label>
      )}
      {repeat.on && (
        <>
          <div className="mk-f">
            <div className="mk-l" id={`${uid}-days`}>{t('repeat.days')}</div>
            <div className="chips" role="group" aria-labelledby={`${uid}-days`}>
              {weekdayOrder().map((d) => (
                <button key={d} type="button" className="ch" aria-pressed={repeat.weekdays.includes(d)} disabled={disabled}
                  aria-label={weekdayName(d, 'long')} onClick={() => toggleDay(d)}>{weekdayName(d, 'short')}</button>
              ))}
            </div>
          </div>
          <div className="mk-f">
            <label className="mk-l" htmlFor={`${uid}-every`}>{t('repeat.every')}</label>
            <div className="evw-rrow">
              <input id={`${uid}-every`} className="evw-narrow" type="number" min={1} max={52} value={repeat.everyWeeks} disabled={disabled}
                onChange={(e) => onChange({ everyWeeks: e.target.value })} />
              <span>{t('repeat.weeks', { count: weeks })}</span>
            </div>
          </div>
          <fieldset className="evw-ends" disabled={disabled}>
            <legend className="mk-l">{t('repeat.ends')}</legend>
            <label className="evw-check">
              <input type="radio" name={`${uid}-ends`} checked={repeat.ends === 'never'} onChange={() => onChange({ ends: 'never' })} />
              <span>{t('repeat.never')}</span>
            </label>
            <div className="evw-rrow">
              <label className="evw-check">
                <input type="radio" name={`${uid}-ends`} checked={repeat.ends === 'on'} onChange={() => onChange({ ends: 'on' })} />
                <span>{t('repeat.endsOn')}</span>
              </label>
              <DateInput value={repeat.endsOn} min={date} onChange={(v) => onChange({ ends: 'on', endsOn: v })} disabled={disabled || repeat.ends !== 'on'} aria-label={t('repeat.endsOnDate')} />
            </div>
            <div className="evw-rrow">
              <label className="evw-check">
                <input type="radio" name={`${uid}-ends`} checked={repeat.ends === 'after'} onChange={() => onChange({ ends: 'after' })} />
                <span>{t('repeat.endsAfter')}</span>
              </label>
              <input className="evw-narrow" type="number" min={1} max={500} value={repeat.endsAfter} disabled={disabled || repeat.ends !== 'after'}
                aria-label={t('repeat.endsAfterCount')} onChange={(e) => onChange({ ends: 'after', endsAfter: e.target.value })} />
              <span>{t('repeat.sessionsWord', { count: Number(repeat.endsAfter) || 0 })}</span>
            </div>
          </fieldset>
          {input && <p className="evw-repeat-summary" role="status" aria-live="polite">{summarise(input)}</p>}
        </>
      )}
    </div>
  );
}

/** The sessions a repeat would make in the next 12 weeks, each with its clash warnings (warnings only). */
export function RepeatPreview({ event, repeat, timezone, excludeScheduleId, excludeEventId }: {
  event: (EventInput & { start_time: string; end_time: string }) | null; repeat: RepeatInput | null; timezone: string;
  excludeScheduleId?: string | null; excludeEventId?: string | null;
}) {
  const { t } = useTranslation('events');
  const [result, setResult] = useState<{ sessions: SessionPreview[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const key = JSON.stringify([event, repeat, excludeScheduleId || null, excludeEventId || null]);
  useEffect(() => {
    if (!event || !repeat) { setResult(null); setFailed(false); return undefined; }
    let off = false;
    const timer = setTimeout(() => {
      eventsApi.previewSchedule({ event, repeat, exclude_schedule_id: excludeScheduleId || null, exclude_event_id: excludeEventId || null })
        .then((r) => { if (!off) { setResult(r); setFailed(false); } })
        .catch(() => { if (!off) { setResult(null); setFailed(true); } });
    }, 400);
    return () => { off = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const clashText = (s: SessionPreview) => s.clashes.map((c) => {
    const m = clashMessage(c, timezone, t('clash.unnamed'), s.occurs_on, (d) => formatDay(d, { day: 'numeric', month: 'short' }));
    return t(m.key, m.values).trim();
  }).join('; ');

  if (!repeat) return <p className="mk-hint">{t('repeat.previewIncomplete')}</p>;
  if (failed) return <p className="mk-hint">{t('repeat.previewFailed')}</p>;
  if (!result) return <p className="mk-hint">{event ? t('common:loading') : t('repeat.previewIncomplete')}</p>;
  const clashing = result.sessions.filter((s) => s.clashes.length > 0).length;
  return (
    <div className="evw-preview">
      <h4 className="evw-sub">{t('repeat.previewTitle', { count: result.sessions.length })}</h4>
      {clashing > 0 && <p className="mk-warn" role="status">{t('repeat.previewClashes', { count: clashing })} {t('clash.hint')}</p>}
      {result.sessions.length === 0 ? <p className="mk-hint">{t('repeat.previewNone')}</p> : (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <ul className="evw-sessions" tabIndex={0} aria-label={t('repeat.previewTitle', { count: result.sessions.length })}>
          {result.sessions.map((s) => (
            <li key={`${s.occurs_on}-${s.start_time}`} className={s.clashes.length ? 'evw-session evw-session-clash' : 'evw-session'}>
              <span>{formatDay(s.occurs_on, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · {formatTime(s.start_time, timezone)}–{formatTime(s.end_time, timezone)}</span>
              {s.clashes.length > 0 && <small>{t('repeat.clashesWith', { clashes: clashText(s) })}</small>}
            </li>
          ))}
        </ul>
      )}
      {result.more && <p className="mk-hint">{t('repeat.previewMore')}</p>}
    </div>
  );
}
