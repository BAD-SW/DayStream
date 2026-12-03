import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatClock } from '../../../utils/format';
import { uses12Hour } from '../../../utils/displayFormats';

/**
 * Times are shown in the person's clock, 12 or 24 hours (utils/displayFormats); am/pm can be typed.
 * A time field that suggests quarter hours (David, 2026-10-28): opening it lists 00:00, 00:15 …
 * 23:45, scrolled to the current time; any other minute can still be typed ("20:20", "2020" or
 * "20.20"). Value is "HH:mm" (24 h) or "" while empty.
 */

interface Props {
  value: string;
  onChange: (value: string) => void;
  'aria-label': string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  id?: string;
  name?: string;
  className?: string;
  style?: React.CSSProperties;
  required?: boolean;
  disabled?: boolean;
  title?: string;
  onBlur?: () => void;
}

const OPTIONS = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);

/**
 * "9" → "09:00", "930" → "09:30", "9:5" → "09:05", "20.20" → "20:20"; with am/pm on either clock:
 * "2:30 pm", "230p", "2p", "12 a.m.", "2:30 p. m." → "14:30", "00:00"…; null when not a time.
 */
export function normaliseTime(text: string): string | null {
  let t = text.trim().toLowerCase();
  if (!t) return null;
  // am / pm (also "a.m.", "p. m." as Spanish writes it, or just "a" / "p")
  const period = /\s*([ap])\.?\s*(m\.?)?$/.exec(t);
  let pm: boolean | null = null;
  if (period && /\d/.test(t.slice(0, period.index))) { pm = period[1] === 'p'; t = t.slice(0, period.index).trim(); }
  let h: number; let m: number;
  const sep = /^(\d{1,2})[:.h ](\d{1,2})$/.exec(t);
  const digits = /^\d{1,4}$/.test(t) ? t : null;
  if (sep) { h = +sep[1]; m = +sep[2]; }
  else if (digits) {
    if (digits.length <= 2) { h = +digits; m = 0; } else { h = +digits.slice(0, -2); m = +digits.slice(-2); }
  } else return null;
  if (pm !== null) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (pm ? 12 : 0);
  }
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function QuarterTimeInput({ value, onChange, 'aria-label': ariaLabel, 'aria-labelledby': labelledBy, 'aria-describedby': describedBy, id, name, className, style, required, disabled, title, onBlur }: Props) {
  const { t: tr } = useTranslation('common');
  const show = (v: string) => (v ? formatClock(v) : '');
  const [text, setText] = useState(show(value));
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [invalid, setInvalid] = useState(false);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // Scroll the list to the highlighted time when it opens or the arrow keys move it, never when the
  // mouse moves over it: scrolling under the pointer highlighted another time, which scrolled again.
  const scrollToActive = useRef(true);

  // The clock can change while the field is shown (the person's formats), so it is part of the key.
  const clock = uses12Hour() ? '12' : '24';
  useEffect(() => { setText(show(value)); setInvalid(false); }, [value, clock]); // eslint-disable-line react-hooks/exhaustive-deps

  // Open on the option at or just before the current value.
  const nearest = () => {
    const i = OPTIONS.findIndex((o) => o > (value || '09:00'));
    return Math.max(0, (i === -1 ? OPTIONS.length : i) - 1);
  };

  useEffect(() => {
    if (!open || !listRef.current || !scrollToActive.current) return;
    const el = listRef.current.children[active] as HTMLElement | undefined;
    if (el) listRef.current.scrollTop = el.offsetTop - listRef.current.clientHeight / 2 + el.clientHeight / 2;
  }, [open, active]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const commit = (raw: string) => {
    const t = normaliseTime(raw);
    if (t) { setInvalid(false); setText(show(t)); if (t !== value) onChange(t); }
    else if (!raw.trim()) { setInvalid(false); if (value) onChange(''); }
    else setInvalid(true);
  };

  const choose = (t: string) => { setText(show(t)); setInvalid(false); setOpen(false); if (t !== value) onChange(t); };

  return (
    <div ref={wrapRef} style={styles.wrap}>
      <input
        type="text"
        inputMode={clock === '12' ? 'text' : 'numeric'}
        id={id}
        name={name}
        className={className}
        title={title}
        disabled={disabled}
        autoComplete="off"
        role="combobox"
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-expanded={open}
        aria-controls={listId}
        aria-invalid={invalid}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        placeholder={tr(clock === '12' ? 'quarterTime.placeholder12' : 'quarterTime.placeholder')}
        required={required}
        value={text}
        onFocus={() => { if (disabled) return; scrollToActive.current = true; setActive(nearest()); setOpen(true); }}
        onClick={() => { if (!open && !disabled) { scrollToActive.current = true; setActive(nearest()); setOpen(true); } }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { commit(text); setOpen(false); onBlur?.(); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); scrollToActive.current = true; setOpen(true); setActive((a) => Math.min(OPTIONS.length - 1, a + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); scrollToActive.current = true; setOpen(true); setActive((a) => Math.max(0, a - 1)); }
          else if (e.key === 'Enter') {
            e.preventDefault();
            // A typed time wins over the highlighted suggestion.
            if (open && text === show(value)) choose(OPTIONS[active]); else { commit(text); setOpen(false); }
          }
          else if (e.key === 'Escape') setOpen(false);
        }}
        style={{ ...style, ...(invalid ? { borderColor: 'var(--color-error)' } : {}) }}
      />
      {open && (
        <ul ref={listRef} id={listId} role="listbox" aria-label={ariaLabel} style={styles.list}>
          {OPTIONS.map((o, i) => (
            <li
              key={o}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={o === value}
              onMouseDown={(e) => { e.preventDefault(); choose(o); }}
              onMouseEnter={() => { scrollToActive.current = false; setActive(i); }}
              style={{ ...styles.option, ...(i === active ? styles.optionActive : {}), ...(o === value ? styles.optionChosen : {}) }}
            >
              {formatClock(o)}
            </li>
          ))}
        </ul>
      )}
      {invalid && <span role="alert" style={styles.error}>{tr(clock === '12' ? 'quarterTime.invalid12' : 'quarterTime.invalid')}</span>}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { position: 'relative', display: 'inline-flex', flexDirection: 'column' },
  list: {
    position: 'absolute', top: '100%', left: 0, zIndex: 30, margin: '4px 0 0', padding: '4px 0', listStyle: 'none',
    width: '100%', minWidth: '112px', maxHeight: '220px', overflowY: 'auto',
    background: 'var(--color-surface-elevated, var(--color-surface))', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)',
    boxShadow: 'var(--shadow-md, 0 4px 12px rgba(0,0,0,0.12))',
  },
  option: { padding: '6px 12px', fontSize: 'var(--font-size-sm)', color: 'var(--color-text)', cursor: 'pointer', fontVariantNumeric: 'tabular-nums' },
  optionActive: { background: 'var(--color-surface-hover)' },
  optionChosen: { fontWeight: 600, color: 'var(--color-primary)' },
  error: { fontSize: 'var(--font-size-xs)', color: 'var(--color-error)', marginTop: '2px' },
};
