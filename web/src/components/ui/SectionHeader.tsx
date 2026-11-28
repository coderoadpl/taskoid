import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';

export const Section = styled('section')({
  '& + &': { marginTop: 28 },
});

const HeaderRoot = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  height: 36,
  borderBottom: `1px solid ${tk(theme).divider}`,
}));

const Title = styled('h2')({ margin: 0, fontSize: '14px', lineHeight: '20px', fontWeight: 600 });

const Count = styled('span')(({ theme }) => ({
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
}));

interface SectionHeaderProps {
  title: string;
  count?: number;
}

export const SectionHeader = ({ title, count }: SectionHeaderProps) => (
  <HeaderRoot>
    <Title>{title}</Title>
    {count === undefined ? null : <Count>{count}</Count>}
  </HeaderRoot>
);
