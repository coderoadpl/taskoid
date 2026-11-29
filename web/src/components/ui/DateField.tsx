import { useId, useState } from 'react';
import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';

export const FieldShell = styled('label')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 28,
  padding: '0 4px 0 9px',
  borderRadius: 6,
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
  ...theme.typography.caption,
  fontSize: '13px',
  color: tk(theme).text.secondary,
  cursor: 'text',
  '&:focus-within': { boxShadow: `inset 0 0 0 1px ${tk(theme).borderStrong}` },
}));

const Input = styled('input')(({ theme }) => ({
  height: 26,
  border: 'none',
  padding: 0,
  background: 'none',
  font: 'inherit',
  color: tk(theme).text.primary,
  colorScheme: 'light dark',
  outline: 'none',
  '&:invalid': { color: tk(theme).text.tertiary },
}));

const MIN_FULL_YEAR = 1000;

const isFullDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number(value.slice(0, 4)) >= MIN_FULL_YEAR;

interface DateFieldBase {
  label: string;
  value: string | null;
  min?: string | undefined;
  max?: string | undefined;
  disabled?: boolean;
  onEditStart?: () => void;
}

type DateFieldProps = DateFieldBase & (
  | { onChange: (value: string | null) => void; onCommit?: never }
  | { onCommit: (value: string | null) => void; onChange?: never }
);

export const DateField = ({ label, value, min, max, disabled = false, onEditStart, onChange, onCommit }: DateFieldProps) => {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);

  const commit = (input: HTMLInputElement) => {
    if (draft === null || onCommit === undefined) return;
    setDraft(null);
    if (input.validity.badInput) return;
    const next = draft === '' ? null : draft;
    if (next !== value && (next === null || isFullDate(next))) onCommit(next);
  };

  return (
    <FieldShell htmlFor={id}>
      {label}
      <Input
        id={id}
        type="date"
        value={draft ?? value ?? ''}
        {...(min === undefined ? {} : { min })}
        {...(max === undefined ? {} : { max })}
        disabled={disabled}
        onChange={(event) => {
          if (onChange === undefined) {
            if (draft === null) onEditStart?.();
            setDraft(event.target.value);
          } else onChange(event.target.value === '' ? null : event.target.value);
        }}
        onBlur={(event) => commit(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit(event.currentTarget);
        }}
      />
    </FieldShell>
  );
};
