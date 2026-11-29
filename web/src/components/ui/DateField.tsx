import { useId } from 'react';
import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';

const Root = styled('label')(({ theme }) => ({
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

interface DateFieldProps {
  label: string;
  value: string | null;
  min?: string | undefined;
  max?: string | undefined;
  disabled?: boolean;
  onChange: (value: string | null) => void;
}

export const DateField = ({ label, value, min, max, disabled = false, onChange }: DateFieldProps) => {
  const id = useId();
  return (
    <Root htmlFor={id}>
      {label}
      <Input
        id={id}
        type="date"
        value={value ?? ''}
        {...(min === undefined ? {} : { min })}
        {...(max === undefined ? {} : { max })}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
      />
    </Root>
  );
};
