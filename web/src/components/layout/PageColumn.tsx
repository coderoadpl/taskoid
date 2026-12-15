import type { ReactNode } from 'react';
import { Typography } from '@mui/material';
import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';

const Column = styled('div', { shouldForwardProp: (prop) => prop !== 'wide' })<{ wide: boolean }>(
  ({ theme, wide }) => ({
    maxWidth: wide ? 'none' : 800,
    containerType: 'inline-size',
    margin: '0 auto',
    padding: wide ? '8px 28px 48px' : '4px 40px 96px',
    [theme.breakpoints.down('md')]: { padding: '0 16px 120px' },
  }),
);

const TitleRow = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  rowGap: 12,
  flexWrap: 'wrap',
  columnGap: 12,
  margin: '12px 0 20px',
  [theme.breakpoints.down('md')]: { margin: '16px 0' },
}));

const Actions = styled('div')({ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8 });

const Overline = styled('div')(({ theme }) => ({
  fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.12em',
  lineHeight: '18px', color: tk(theme).text.tertiary, marginBottom: 4,
}));

const Subtitle = styled('span')(({ theme }) => ({
  ...theme.typography.body1,
  color: tk(theme).text.tertiary,
}));

interface PageColumnProps {
  title: ReactNode;
  subtitle?: ReactNode;
  overline?: ReactNode;
  summary?: ReactNode;
  actions?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}

export const PageColumn = ({ title, subtitle, overline, summary, actions, wide = false, children }: PageColumnProps) => (
  <Column wide={wide}>
    <TitleRow>
      <div style={{ minWidth: 0 }}>
        {overline === undefined ? null : <Overline>{overline}</Overline>}
        <Typography variant="h1" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
      </div>
      {summary}
      {subtitle === undefined ? null : <Subtitle>{subtitle}</Subtitle>}
      {actions === undefined ? null : <Actions>{actions}</Actions>}
    </TitleRow>
    {children}
  </Column>
);
