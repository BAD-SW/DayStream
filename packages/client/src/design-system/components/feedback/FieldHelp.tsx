import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../icons/Icon';

/**
 * A help button (?) next to a field's label that opens a short explanation (spec 51, gap 6, stage 3:
 * the Booking Type definitions). The explanation opens below the button on click, Enter or Space, and
 * closes on a second click, Escape (focus returns to the button) or a click elsewhere. It sits on the
 * solid raised surface, so the form underneath never shows through.
 */
export interface FieldHelpProps {
  /** What the help is about, read to screen readers: "About booking types". */
  label: string;
  children: ReactNode;
  /** The panel's width; it never grows past the screen. */
  width?: number;
}

export function FieldHelp({ label, children, width = 340 }: FieldHelpProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); buttonRef.current?.focus(); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <span ref={wrapRef} style={styles.wrap}>
      <button
        ref={buttonRef}
        type="button"
        style={styles.button}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={(e) => { e.preventDefault(); setOpen((o) => !o); }}
      >
        <Icon name="CircleQuestionMark" size="sm" />
      </button>
      {open && (
        <span id={panelId} role="region" aria-label={label} style={{ ...styles.panel, width: `min(${width}px, calc(100vw - 32px))` }}>
          {children}
        </span>
      )}
    </span>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { position: 'relative', display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle' },
  // A small icon with a 44px touch target; the negative margins keep the label line its usual height.
  button: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '44px', height: '44px', margin: '-14px -10px',
    padding: 0, border: 'none', borderRadius: 'var(--radius-full)', background: 'transparent',
    color: 'var(--color-text-secondary)', cursor: 'pointer',
  },
  panel: {
    position: 'absolute', top: '100%', left: 0, zIndex: 40, marginTop: 'var(--space-xs)', padding: 'var(--space-md)',
    display: 'block', background: 'var(--color-surface-elevated, var(--color-surface))', border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-md)', boxShadow: 'var(--shadow-lg)', color: 'var(--color-text)',
    fontSize: 'var(--font-size-sm)', fontWeight: 400, lineHeight: 1.5, textTransform: 'none', letterSpacing: 'normal', textAlign: 'left',
    whiteSpace: 'normal',
  },
};
