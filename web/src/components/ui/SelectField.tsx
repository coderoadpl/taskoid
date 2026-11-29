import { useId } from 'react';
import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';
import { FieldShell } from './DateField.js';

const Select = styled('select')(({ theme }) => ({
  height: 26,
  maxWidth: 220,
  border: 'none',
  padding: '0 2px',
  background: 'none',
  font: 'inherit',
  color: tk(theme).text.primary,
  colorScheme: 'light dark',
  outline: 'none',
  cursor: 'pointer',
  textOverflow: 'ellipsis',
}));

interface SelectFieldProps {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}

export const SelectField = ({ label, value, options, onChange }: SelectFieldProps) => {
  const id = useId();
  return (
    <FieldShell htmlFor={id}>
      {label}
      <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </Select>
    </FieldShell>
  );
};
