import type { ReactNode } from 'react';
import { styled } from '@mui/material/styles';
import type { LucideIcon } from 'lucide-react';

import { tk } from '../../theme/taskoid-theme.js';

const Root = styled('div')(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 12,
  padding: '76px 0 24px',
  textAlign: 'center',
  color: tk(theme).text.disabled,
}));

const Sentence = styled('p')(({ theme }) => ({
  ...theme.typography.body1,
  margin: 0,
  maxWidth: 360,
  color: tk(theme).text.secondary,
}));

interface EmptyStateProps {
  icon: LucideIcon;
  children: ReactNode;
  action?: ReactNode;
}

export const EmptyState = ({ icon: Icon, children, action }: EmptyStateProps) => (
  <Root data-state="empty">
    <Icon size={48} strokeWidth={1.2} aria-hidden />
    <Sentence>{children}</Sentence>
    {action}
  </Root>
);
