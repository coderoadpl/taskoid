import { useState, type FormEvent } from 'react';
import { Button, InputBase } from '@mui/material';
import { styled } from '@mui/material/styles';
import { Plus } from 'lucide-react';

import { tk } from '../../theme/taskoid-theme.js';

const AddRow = styled('button')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  height: 40,
  padding: 0,
  border: 'none',
  background: 'none',
  cursor: 'pointer',
  font: 'inherit',
  ...theme.typography.body1,
  color: tk(theme).text.secondary,
  '& .taskoid-plus': {
    width: 18,
    height: 18,
    display: 'grid',
    placeItems: 'center',
    borderRadius: '50%',
    color: tk(theme).accent,
  },
  '&:hover, &:focus-visible': {
    color: tk(theme).accentInk,
    '& .taskoid-plus': { backgroundColor: tk(theme).accent, color: tk(theme).onAccent },
  },
}));

const Card = styled('form')(({ theme }) => ({
  margin: '8px 0 4px',
  borderRadius: 10,
  backgroundColor: tk(theme).bg.raised,
  boxShadow: `0 0 0 1px ${tk(theme).border}, 0 2px 8px rgba(17, 19, 22, 0.05)`,
  '&:focus-within': { boxShadow: `0 0 0 1px ${tk(theme).borderStrong}, ${tk(theme).shadow.s2}` },
}));

const CardBody = styled('div')({ padding: '12px 14px 10px' });

const TitleInput = styled(InputBase)({
  width: '100%',
  fontSize: '15px',
  lineHeight: '24px',
  fontWeight: 500,
  '& input': { padding: 0, height: 24 },
});

const Footer = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 8,
  padding: '10px 12px',
  borderTop: `1px solid ${tk(theme).divider}`,
}));

interface InlineAddProps {
  actionLabel: string;
  inputLabel: string;
  placeholder: string;
  pending: boolean;
  onSubmit: (title: string, reset: () => void) => void;
  defaultOpen?: boolean;
}

export const InlineAdd = ({ actionLabel, inputLabel, placeholder, pending, onSubmit, defaultOpen = false }: InlineAddProps) => {
  const [open, setOpen] = useState(defaultOpen);
  const [title, setTitle] = useState('');

  if (!open) {
    return (
      <AddRow type="button" onClick={() => setOpen(true)}>
        <span className="taskoid-plus">
          <Plus size={16} strokeWidth={2} aria-hidden />
        </span>
        {actionLabel}
      </AddRow>
    );
  }

  return (
    <Card
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (title.trim()) onSubmit(title, () => setTitle(''));
      }}
    >
      <CardBody>
        <TitleInput
          inputRef={(node: HTMLInputElement | null) => node?.focus()}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false);
          }}
          placeholder={placeholder}
          inputProps={{ 'aria-label': inputLabel }}
        />
      </CardBody>
      <Footer>
        <Button variant="contained" color="neutral" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="contained" disabled={pending}>
          {actionLabel}
        </Button>
      </Footer>
    </Card>
  );
};
