import { styled } from '@mui/material/styles';
import { ChevronDown, ChevronRight } from 'lucide-react';

import { useI18n } from '../../i18n/locale.js';
import { tk } from '../../theme/taskoid-theme.js';

export const Section = styled('section')({
  '& + &': { marginTop: 28 },
});

const HeaderRoot = styled('div')(({ theme }) => ({
  position: 'relative',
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

const Toggle = styled('button')(({ theme }) => ({
  position: 'absolute',
  left: -30,
  width: 24,
  height: 24,
  padding: 0,
  display: 'grid',
  placeItems: 'center',
  border: 'none',
  borderRadius: 6,
  background: 'none',
  cursor: 'pointer',
  color: tk(theme).text.tertiary,
  '&:hover': { backgroundColor: tk(theme).bg.hover, color: tk(theme).text.primary },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
  [theme.breakpoints.down('md')]: { position: 'static', marginLeft: -4 },
}));

interface SectionHeaderProps {
  title: string;
  count?: number;
  collapsed?: boolean;
  onToggle?: () => void;
}

export const SectionHeader = ({ title, count, collapsed = false, onToggle }: SectionHeaderProps) => {
  const { f } = useI18n();
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <HeaderRoot>
      {onToggle === undefined ? null : (
        <Toggle type="button" aria-expanded={!collapsed} aria-label={collapsed ? f.expand(title) : f.collapse(title)} onClick={onToggle}>
          <Chevron size={16} strokeWidth={1.8} aria-hidden />
        </Toggle>
      )}
      <Title>{title}</Title>
      {count === undefined ? null : <Count>{count}</Count>}
    </HeaderRoot>
  );
};
