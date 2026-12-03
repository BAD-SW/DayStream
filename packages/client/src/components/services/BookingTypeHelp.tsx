import { useTranslation } from 'react-i18next';
import { FieldHelp } from '../../design-system/components/feedback/FieldHelp';

/** The Booking Types, in the order the Booking Type list shows them. */
export const BOOKING_TYPES = ['individual', 'shared', 'group', 'resource'] as const;

/**
 * What each Booking Type is for (spec 51, gap 6, stage 3; design 6.8), in a help button next to the
 * Booking Type label of Service Details and Add service.
 */
export function BookingTypeHelp() {
  const { t } = useTranslation('offerings');
  return (
    <FieldHelp label={t('shared.bookingTypeHelp.label')} width={380}>
      <span style={styles.list}>
        {BOOKING_TYPES.map((type) => (
          <span key={type} style={styles.item}>
            <strong>{t(`shared.bookingType.${type}`)}</strong>
            <span>{t(`shared.bookingTypeHelp.${type}`)}</span>
          </span>
        ))}
        <span style={styles.note}>{t('shared.bookingTypeHelp.staff')}</span>
      </span>
    </FieldHelp>
  );
}

const styles: Record<string, React.CSSProperties> = {
  list: { display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)' },
  item: { display: 'flex', flexDirection: 'column', gap: '2px' },
  note: { color: 'var(--color-text-secondary)', borderTop: '1px solid var(--color-border)', paddingTop: 'var(--space-sm)' },
};
