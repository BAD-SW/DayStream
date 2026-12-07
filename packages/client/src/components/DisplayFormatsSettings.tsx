import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { setPreference } from '../api/preferences';
import { AUTOMATIC, applyDisplayFormats, displayFormats, localeDateOrder, localeUses12Hour, localeWeekStart } from '../utils/displayFormats';
import type { DateOrder, DisplayFormats, TimeFormat, WeekStart } from '../utils/displayFormats';
import { showDate } from '../design-system/components/forms/DateInput';
import { formatDay } from '../utils/format';
import { currentLocale } from '../i18n';

/**
 * The person's own date and time formats (Profile → Date and time). Automatic follows their language
 * and region; each can be overridden. Saved to their account at once, and used straight away.
 */
export function DisplayFormatsSettings() {
  const { t } = useTranslation('account');
  const [value, setValue] = useState<DisplayFormats>(displayFormats());
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async (next: DisplayFormats) => {
    const previous = value;
    setValue(next); applyDisplayFormats(next); setStatus(null);
    try {
      await setPreference('display.formats', JSON.stringify(next) === JSON.stringify(AUTOMATIC) ? null : next);
      setStatus({ ok: true, text: t('formats.saved') });
    } catch {
      setValue(previous); applyDisplayFormats(previous);
      setStatus({ ok: false, text: t('formats.saveFailed') });
    }
  };

  const clock = (twelve: boolean) => new Intl.DateTimeFormat(currentLocale(), { timeZone: 'UTC', hour: 'numeric', minute: '2-digit', hourCycle: twelve ? 'h12' : 'h23' }).format(Date.UTC(2026, 0, 1, 14, 30));
  const weekday = (d: number) => formatDay(`2026-01-${String(4 + d).padStart(2, '0')}`, { weekday: 'long' }); // 2026-01-04 is a Sunday
  const sample = '2026-11-24';

  return (
    <div style={styles.card}>
      <p style={styles.hint}>{t('formats.hint')}</p>
      <label style={styles.field}>
        <span style={styles.label}>{t('formats.time')}</span>
        <select style={styles.select} value={value.time} onChange={(e) => void save({ ...value, time: e.target.value as TimeFormat })}>
          <option value="auto">{t('formats.automatic', { example: clock(localeUses12Hour()) })}</option>
          <option value="12">{t('formats.time12', { example: clock(true) })}</option>
          <option value="24">{t('formats.time24', { example: clock(false) })}</option>
        </select>
      </label>
      <label style={styles.field}>
        <span style={styles.label}>{t('formats.date')}</span>
        <select style={styles.select} value={value.date} onChange={(e) => void save({ ...value, date: e.target.value as DateOrder })}>
          <option value="auto">{t('formats.automatic', { example: showDate(sample, localeDateOrder()) })}</option>
          <option value="dmy">{t('formats.dmy', { example: showDate(sample, 'dmy') })}</option>
          <option value="mdy">{t('formats.mdy', { example: showDate(sample, 'mdy') })}</option>
          <option value="ymd">{t('formats.ymd', { example: showDate(sample, 'ymd') })}</option>
        </select>
      </label>
      <label style={styles.field}>
        <span style={styles.label}>{t('formats.weekStart')}</span>
        <select style={styles.select} value={String(value.week_start)}
          onChange={(e) => void save({ ...value, week_start: (e.target.value === 'auto' ? 'auto' : Number(e.target.value)) as WeekStart })}>
          <option value="auto">{t('formats.automatic', { example: weekday(localeWeekStart()) })}</option>
          <option value="1">{weekday(1)}</option>
          <option value="0">{weekday(0)}</option>
          <option value="6">{weekday(6)}</option>
        </select>
      </label>
      {status && <span role={status.ok ? 'status' : 'alert'} style={{ ...styles.hint, color: status.ok ? 'var(--color-success)' : 'var(--color-error)' }}>{status.text}</span>}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  card: { backgroundColor: 'var(--color-surface)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', padding: 'var(--space-lg)', display: 'flex', flexDirection: 'column', gap: 'var(--space-md)' },
  field: { display: 'flex', flexDirection: 'column', gap: 'var(--space-xs)', maxWidth: '360px' },
  label: { fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', fontWeight: 500 },
  select: { minHeight: '44px', padding: 'var(--space-sm) var(--space-md)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text)', fontSize: 'var(--font-size-base)', fontFamily: 'var(--font-family)' },
  hint: { fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', margin: 0 },
};
