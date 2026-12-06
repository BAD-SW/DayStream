import { useTranslation } from 'react-i18next';

/** An appointment counts as late this many minutes after its start: its No-show button turns red. */
export const LATE_MINUTES = 15;

/** Whether something that started at `start` is late (more than LATE_MINUTES ago). */
export const isLateStart = (start: string | Date, now = Date.now()) => now - new Date(start).getTime() > LATE_MINUTES * 60000;

/**
 * The small row button of the Bookings list (Check-in, Cancel, No-show, ...), shared so an event's people
 * have exactly the same buttons as an appointment (owner, Dec 2026). `danger`: the red "late" variant.
 */
export function ActionBtn({ label, onClick, danger }: { label: string; onClick: () => void; danger?: boolean }) {
  const { t } = useTranslation('portal');
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onClick(); }} style={danger ? { ...styles.actionBtn, ...styles.lateBtn } : styles.actionBtn}
      title={danger ? t('bookings.lateTitle', { n: LATE_MINUTES }) : undefined}>
      {label}
    </button>
  );
}

const styles: Record<string, React.CSSProperties> = {
  actionBtn: { background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--button-radius)', padding: '2px 8px', fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'var(--font-family)', minHeight: 'var(--button-height-sm)' },
  lateBtn: { background: 'var(--color-error)', color: 'var(--color-text-inverse)', borderColor: 'var(--color-error)', fontWeight: 700 },
};
