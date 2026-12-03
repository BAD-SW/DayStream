import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../icons/Icon';
import { formatDay } from '../../../utils/format';
import { dateOrder, weekdayOrder } from '../../../utils/displayFormats';

/**
 * A date field in the person's own date format (utils/displayFormats): it shows and reads the date
 * as day/month/year, month/day/year or year-month-day, and its calendar starts the week on their
 * first day. The browser's own date field cannot be told either, so this replaces it.
 * Value is "YYYY-MM-DD" or "" while empty, as the browser's field gives.
 */

export interface DateInputProps {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  name?: string;
  /** Earliest and latest day, "YYYY-MM-DD". */
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  style?: React.CSSProperties;
  className?: string;
  title?: string;
  autoFocus?: boolean;
  onBlur?: () => void;
}

type Order = 'dmy' | 'mdy' | 'ymd';
const pad = (n: number) => String(n).padStart(2, '0');
const isoOf = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** "2026-11-24" as the person writes it: 24/11/2026, 11/24/2026 or 2026-11-24. */
export function showDate(iso: string, order: Order = dateOrder()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  const [, y, mo, d] = m;
  return order === 'dmy' ? `${d}/${mo}/${y}` : order === 'mdy' ? `${mo}/${d}/${y}` : `${y}-${mo}-${d}`;
}

/**
 * What the person typed, in their order, as "YYYY-MM-DD"; null when it is not a real date. Any
 * separator works ("24.11.2026", "24 11 26"), so do 6 or 8 digits ("241126", "24112026"), and a
 * date written year first ("2026-11-24") is always read as one. A 2-digit year is 20yy.
 */
export function parseDate(text: string, order: Order = dateOrder()): string | null {
  const t = text.trim();
  if (!t) return null;
  let nums: number[];
  if (/^\d{6}$|^\d{8}$/.test(t)) {
    const yearFirst = order === 'ymd';
    const yl = t.length === 8 ? 4 : 2;
    nums = yearFirst ? [t.slice(0, yl), t.slice(yl, yl + 2), t.slice(yl + 2)].map(Number) : [t.slice(0, 2), t.slice(2, 4), t.slice(4)].map(Number);
  } else {
    const parts = t.split(/[^\d]+/).filter(Boolean);
    if (parts.length !== 3) return null;
    nums = parts.map(Number);
    if (parts[0].length === 4) return check(nums[0], nums[1], nums[2]);
  }
  const [a, b, c] = nums;
  if (order === 'dmy') return check(year(c), b, a);
  if (order === 'mdy') return check(year(c), a, b);
  return check(year(a), b, c);
}
const year = (y: number) => (y < 100 ? 2000 + y : y);
function check(y: number, m: number, d: number): string | null {
  if (!y || m < 1 || m > 12 || d < 1 || d > 31 || y < 1000 || y > 9999) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? isoOf(y, m, d) : null;
}

const todayIso = () => { const d = new Date(); return isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
function addDaysIso(iso: string, n: number): string {
  const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
function addMonthsIso(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return isoOf(first.getUTCFullYear(), first.getUTCMonth() + 1, Math.min(d, last));
}

export function DateInput({ value, onChange, id, name, min, max, required, disabled, style, className, title, autoFocus, onBlur, ...aria }: DateInputProps) {
  const { t } = useTranslation('common');
  const order = dateOrder();
  const [text, setText] = useState(showDate(value, order));
  const [invalid, setInvalid] = useState(false);
  const [open, setOpen] = useState(false);
  // The day with keyboard focus in the calendar, and so the month shown.
  const [focusDay, setFocusDay] = useState(value || todayIso());
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const dialogId = useId();

  useEffect(() => { setText(showDate(value, order)); setInvalid(false); }, [value, order]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const el = gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]`);
    el?.focus();
  }, [open, focusDay]);

  const outOfRange = (iso: string) => (!!min && iso < min) || (!!max && iso > max);

  const commit = () => {
    const raw = text.trim();
    if (!raw) { setInvalid(false); if (value) onChange(''); return; }
    const iso = parseDate(raw, order);
    if (!iso || outOfRange(iso)) { setInvalid(true); return; }
    setInvalid(false); setText(showDate(iso, order));
    if (iso !== value) onChange(iso);
  };

  const pick = (iso: string) => {
    if (outOfRange(iso)) return;
    setInvalid(false); setText(showDate(iso, order)); setOpen(false);
    if (iso !== value) onChange(iso);
    buttonRef.current?.focus();
  };

  const openCalendar = () => {
    if (disabled) return;
    const typed = parseDate(text, order);
    setFocusDay(typed || value || (min && todayIso() < min ? min : todayIso()));
    setOpen(true);
  };

  // The month around the focused day, in weeks starting on the person's first day.
  const [fy, fm] = focusDay.split('-').map(Number);
  const firstOfMonth = isoOf(fy, fm, 1);
  const days = weekdayOrder();
  const lead = (new Date(firstOfMonth + 'T12:00:00Z').getUTCDay() - days[0] + 7) % 7;
  const gridStart = addDaysIso(firstOfMonth, -lead);
  const cells = Array.from({ length: 42 }, (_, i) => addDaysIso(gridStart, i));
  const weeks = Array.from({ length: 6 }, (_, w) => cells.slice(w * 7, w * 7 + 7)).filter((wk) => wk.some((d) => Number(d.slice(5, 7)) === fm));
  const weekdayName = (dow: number) => formatDay(`2026-01-${pad(4 + dow)}`, { weekday: 'short' }); // 2026-01-04 is a Sunday
  const today = todayIso();

  const onGridKey = (e: React.KeyboardEvent) => {
    const moves: Record<string, () => string> = {
      ArrowLeft: () => addDaysIso(focusDay, -1), ArrowRight: () => addDaysIso(focusDay, 1),
      ArrowUp: () => addDaysIso(focusDay, -7), ArrowDown: () => addDaysIso(focusDay, 7),
      PageUp: () => addMonthsIso(focusDay, -1), PageDown: () => addMonthsIso(focusDay, 1),
      Home: () => addDaysIso(focusDay, -((new Date(focusDay + 'T12:00:00Z').getUTCDay() - days[0] + 7) % 7)),
      End: () => addDaysIso(focusDay, 6 - ((new Date(focusDay + 'T12:00:00Z').getUTCDay() - days[0] + 7) % 7)),
    };
    if (moves[e.key]) { e.preventDefault(); setFocusDay(moves[e.key]()); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); buttonRef.current?.focus(); }
  };

  const { width, ...inputStyle } = style || {};
  return (
    <div ref={wrapRef} style={{ ...styles.wrap, ...(width !== undefined ? { width } : {}) }}>
      <input
        id={id}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className={className}
        title={title}
        autoFocus={autoFocus}
        required={required}
        disabled={disabled}
        placeholder={t(`dateInput.placeholder.${order}`)}
        aria-label={aria['aria-label']}
        aria-labelledby={aria['aria-labelledby']}
        aria-describedby={aria['aria-describedby']}
        aria-invalid={invalid || aria['aria-invalid'] || undefined}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { commit(); onBlur?.(); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(); }
          else if (e.key === 'ArrowDown' && e.altKey) { e.preventDefault(); openCalendar(); }
        }}
        style={{ ...inputStyle, width: '100%', paddingRight: '40px', ...(invalid ? { borderColor: 'var(--color-error)' } : {}) }}
      />
      <button
        ref={buttonRef}
        type="button"
        style={styles.button}
        disabled={disabled}
        aria-label={t('dateInput.choose')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => (open ? setOpen(false) : openCalendar())}
      >
        <Icon name="Calendar" size="sm" />
      </button>
      {open && (
        <div id={dialogId} role="dialog" aria-label={t('dateInput.choose')} style={styles.pop}>
          <div style={styles.head}>
            <button type="button" style={styles.nav} onClick={() => setFocusDay(addMonthsIso(focusDay, -1))} aria-label={t('dateInput.previousMonth')}>
              <Icon name="ChevronLeft" size="sm" />
            </button>
            <span style={styles.month} aria-live="polite">{formatDay(firstOfMonth, { month: 'long', year: 'numeric' })}</span>
            <button type="button" style={styles.nav} onClick={() => setFocusDay(addMonthsIso(focusDay, 1))} aria-label={t('dateInput.nextMonth')}>
              <Icon name="ChevronRight" size="sm" />
            </button>
          </div>
          <div ref={gridRef} role="grid" onKeyDown={onGridKey} style={styles.grid}>
            <div role="row" style={styles.row}>
              {days.map((dow) => <span key={dow} role="columnheader" style={styles.dow}>{weekdayName(dow)}</span>)}
            </div>
            {weeks.map((wk) => (
              <div role="row" key={wk[0]} style={styles.row}>
                {wk.map((d) => {
                  const inMonth = Number(d.slice(5, 7)) === fm;
                  const chosen = d === value;
                  const off = outOfRange(d);
                  return (
                    <span role="gridcell" key={d} aria-selected={chosen}>
                      <button
                        type="button"
                        data-day={d}
                        tabIndex={d === focusDay ? 0 : -1}
                        disabled={off}
                        aria-label={formatDay(d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                        aria-current={d === today ? 'date' : undefined}
                        onClick={() => pick(d)}
                        style={{
                          ...styles.day,
                          ...(inMonth ? {} : styles.dayOther),
                          ...(d === today ? styles.dayToday : {}),
                          ...(chosen ? styles.dayChosen : {}),
                          ...(off ? styles.dayOff : {}),
                        }}
                      >
                        {Number(d.slice(8))}
                      </button>
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
          <div style={styles.foot}>
            <button type="button" style={styles.link} disabled={outOfRange(today)} onClick={() => pick(today)}>{t('dateInput.today')}</button>
            {!required && value && <button type="button" style={styles.link} onClick={() => { setText(''); setInvalid(false); setOpen(false); onChange(''); }}>{t('dateInput.clear')}</button>}
          </div>
        </div>
      )}
      {invalid && <span role="alert" style={styles.error}>{t('dateInput.invalid', { example: showDate('2026-11-24', order) })}</span>}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { position: 'relative', display: 'inline-flex', flexDirection: 'column', minWidth: '150px' },
  button: {
    position: 'absolute', top: 0, right: 0, height: '100%', maxHeight: '44px', width: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer', padding: 0,
  },
  pop: {
    position: 'absolute', top: '100%', left: 0, zIndex: 40, marginTop: 'var(--space-xs)', padding: 'var(--space-sm)', width: '296px',
    background: 'var(--color-surface-elevated, var(--color-surface))', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', boxShadow: 'var(--shadow-lg)',
  },
  head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-xs)' },
  month: { fontWeight: 600, fontSize: 'var(--font-size-sm)', color: 'var(--color-text)', textTransform: 'capitalize' },
  nav: { width: '36px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'transparent', border: 'none', borderRadius: 'var(--radius-sm)', color: 'var(--color-text)', cursor: 'pointer' },
  grid: { display: 'flex', flexDirection: 'column', gap: '2px' },
  row: { display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '2px' },
  dow: { textAlign: 'center', fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', padding: 'var(--space-xs) 0', textTransform: 'capitalize' },
  day: {
    width: '100%', height: '36px', border: '1px solid transparent', borderRadius: 'var(--radius-sm)', background: 'transparent',
    color: 'var(--color-text)', fontSize: 'var(--font-size-sm)', cursor: 'pointer', fontVariantNumeric: 'tabular-nums',
  },
  dayOther: { color: 'var(--color-text-secondary)', opacity: 0.6 },
  dayToday: { borderColor: 'var(--color-border)', fontWeight: 600 },
  dayChosen: { background: 'var(--color-primary)', color: 'var(--color-primary-contrast)', borderColor: 'var(--color-primary)' },
  dayOff: { opacity: 0.35, cursor: 'not-allowed' },
  foot: { display: 'flex', justifyContent: 'space-between', marginTop: 'var(--space-xs)' },
  link: { background: 'transparent', border: 'none', color: 'var(--color-primary)', cursor: 'pointer', fontSize: 'var(--font-size-sm)', padding: 'var(--space-xs) var(--space-sm)', minHeight: '32px' },
  error: { fontSize: 'var(--font-size-xs)', color: 'var(--color-error)', marginTop: '2px' },
};
