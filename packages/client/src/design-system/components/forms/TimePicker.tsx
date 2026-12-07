import { FormField } from './FormField';
import { QuarterTimeInput } from './QuarterTimeInput';

interface TimePickerProps {
  label: string;
  name: string;
  value: string; // HH:MM format
  onChange: (value: string) => void;
  error?: string;
  helperText?: string;
  required?: boolean;
  disabled?: boolean;
  min?: string;
  max?: string;
  step?: number; // interval in seconds (e.g., 900 = 15 minutes)
}

export function TimePicker({ label, name, value, onChange, error, helperText, required, disabled }: TimePickerProps) {
  return (
    <FormField label={label} name={name} error={error} helperText={helperText} required={required}>
      <QuarterTimeInput
        id={name}
        name={name}
        aria-label={label}
        value={value}
        onChange={onChange}
        required={required}
        disabled={disabled}
        style={{
          ...inputStyle,
          borderColor: error ? 'var(--color-error)' : 'var(--color-border)',
        }}
      />
    </FormField>
  );
}

const inputStyle: React.CSSProperties = {
  background: 'var(--color-background)',
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-md)',
  padding: '10px 12px',
  fontSize: 'var(--font-size-base)',
  color: 'var(--color-text)',
  fontFamily: 'var(--font-family)',
  outline: 'none',
  width: '100%',
  boxSizing: 'border-box',
  colorScheme: 'dark',
};
