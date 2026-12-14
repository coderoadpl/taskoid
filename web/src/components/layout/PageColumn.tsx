import type { ReactNode } from 'react';
import { Typography } from '@mui/material';
import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';

const Column = styled('div', { shouldForwardProp: (prop) => prop !== 'wide' })<{ wide: boolean }>(
  ({ theme, wide }) => ({
    maxWidth: wide ? 'none' : 800,
    margin: '0 auto',
    padding: wide ? '4px 24px 48px' : '4px 40px 96px',
    [theme.breakpoints.down('md')]: { padding: '0 16px 120px' },
  }),
);

const TitleRow = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'baseline',
  flexWrap: 'wrap',
  columnGap: 12,
  margin: '12px 0 20px',
  [theme.breakpoints.down('md')]: { margin: '16px 0' },
}));

const Actions = styled('div')({ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8 });

const Subtitle = styled('span')(({ theme }) => ({
  ...theme.typography.body1,
  color: tk(theme).text.tertiary,
}));

interface PageColumnProps {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}

export const PageColumn = ({ title, subtitle, actions, wide = false, children }: PageColumnProps) => (
  <Column wide={wide}>
    <TitleRow>
      <Typography variant="h1" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{title}</Typography>
      {subtitle === undefined ? null : <Subtitle>{subtitle}</Subtitle>}
      {actions === undefined ? null : <Actions>{actions}</Actions>}
    </TitleRow>
    {children}
  </Column>
);
