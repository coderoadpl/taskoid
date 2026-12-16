import { ButtonBase } from '@mui/material';
import { styled } from '@mui/material/styles';

import { hueOf } from '../../theme/taskoid-tokens.js';
import { cardShadow, tk } from '../../theme/taskoid-theme.js';

export const Panel = styled('section')(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  minHeight: 0,
  backgroundColor: tk(theme).bg.raised,
  outline: 'none',
}));

export const Header = styled('header')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flex: 'none',
  height: 52,
  padding: '0 12px 0 20px',
  borderBottom: `1px solid ${tk(theme).divider}`,
}));

export const Crumbs = styled('nav')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  minWidth: 0,
  flex: 1,
  ...theme.typography.caption,
  fontSize: '13px',
  color: tk(theme).text.secondary,
  '& > span': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
}));

export const Dot = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: string }>(({ theme, hue }) => ({
  flex: 'none',
  width: 8,
  height: 8,
  borderRadius: '50%',
  backgroundColor: tk(theme).hue[hueOf(hue)],
}));

export const RefPill = styled('span')(({ theme }) => ({
  flex: 'none',
  padding: '1px 7px',
  backgroundColor: tk(theme).bg.raised,
  borderRadius: 999,
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
  ...theme.typography.caption,
  fontSize: '12px',
  fontVariantNumeric: 'tabular-nums',
  color: tk(theme).text.secondary,
}));

export const Body = styled('div')({
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  padding: '20px 24px 24px',
  '@media (max-width: 599px)': { padding: '16px' },
});

export const TitleRow = styled('div')({ display: 'flex', alignItems: 'flex-start', gap: 10 });

export const TitleInput = styled('textarea')(({ theme }) => ({
  flex: 1,
  minWidth: 0,
  margin: 0,
  padding: '0 4px',
  border: 'none',
  borderRadius: 6,
  resize: 'none',
  overflow: 'hidden',
  fieldSizing: 'content',
  background: 'none',
  font: 'inherit',
  fontFamily: theme.typography.h2.fontFamily,
  fontSize: '23px',
  lineHeight: '28px',
  fontWeight: 600,
  color: tk(theme).text.primary,
  outline: 'none',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus': { backgroundColor: 'transparent' },
  '&:focus-visible': { boxShadow: `inset 0 0 0 2px ${tk(theme).accent}` },
}));

export const DescriptionBox = styled('div')(({ theme }) => ({
  margin: '10px 0 18px',
  fontSize: '14px',
  lineHeight: '22px',
  color: tk(theme).text.primary,
  '& p, & ul, & pre': { margin: '0 0 8px' },
  '& ul': { paddingLeft: 20 },
  '& pre': { padding: '8px 10px', borderRadius: 6, backgroundColor: tk(theme).bg.hover, overflowX: 'auto' },
  '& code': { fontSize: '13px' },
  '& a': { color: tk(theme).accent },
}));

export const DescriptionInput = styled('textarea')(({ theme }) => ({
  width: '100%',
  minHeight: 88,
  padding: '6px 8px',
  border: 'none',
  borderRadius: 6,
  resize: 'vertical',
  fieldSizing: 'content',
  font: 'inherit',
  fontSize: '14px',
  lineHeight: '22px',
  color: tk(theme).text.primary,
  background: 'none',
  boxShadow: `inset 0 0 0 1px ${tk(theme).borderStrong}`,
  outline: 'none',
  '&:focus-visible': { boxShadow: `inset 0 0 0 2px ${tk(theme).accent}` },
}));

export const Ghost = styled(ButtonBase)(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  minHeight: 28,
  padding: '0 8px',
  borderRadius: 6,
  ...theme.typography.body2,
  fontSize: '13px',
  color: tk(theme).text.secondary,
  textAlign: 'left',
  '&:hover': { backgroundColor: tk(theme).bg.hover, color: tk(theme).text.primary },
  '&.Mui-focusVisible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
}));

export const Grid = styled('dl')({
  display: 'grid',
  gridTemplateColumns: '112px 1fr',
  gridAutoRows: 'minmax(32px, auto)',
  alignItems: 'center',
  columnGap: 8,
  margin: '0 0 22px',
  '& dt, & dd': { margin: 0, minWidth: 0 },
});

export const Term = styled('dt')(({ theme }) => ({ ...theme.typography.caption, fontSize: '13px', color: tk(theme).text.tertiary }));

export const Value = styled('dd')({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 });

export const SectionTitle = styled('h3')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  margin: '0 0 6px',
  ...theme.typography.subtitle2,
  fontSize: '13px',
  fontWeight: 600,
  color: tk(theme).text.secondary,
}));

export const Bar = styled('span')(({ theme }) => ({
  position: 'relative',
  display: 'inline-block',
  width: 64,
  height: 4,
  borderRadius: 2,
  overflow: 'hidden',
  backgroundColor: tk(theme).bg.hoverStrong,
  '& > span': { position: 'absolute', inset: 0, right: 'auto', backgroundColor: tk(theme).accent },
}));

export const SubRow = styled('li')(({ theme }) => ({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minHeight: 38,
  borderBottom: `1px solid ${tk(theme).divider}`,
  '&[data-done] button': { color: tk(theme).text.tertiary, textDecoration: 'line-through' },
}));

export const Tabs = styled('div')(({ theme }) => ({
  display: 'flex',
  gap: 4,
  margin: '22px 0 12px',
  '& [role="tab"]': {
    height: 26,
    padding: '0 10px',
    borderRadius: 999,
    ...theme.typography.caption,
    fontSize: '13px',
    color: tk(theme).text.secondary,
  },
  '& [role="tab"][aria-selected="true"]': { backgroundColor: tk(theme).bg.selected, color: tk(theme).accentInk, fontWeight: 600 },
}));

export const Spine = styled('ol')(({ theme }) => ({
  position: 'relative',
  listStyle: 'none',
  margin: 0,
  padding: 0,
  '&::before': {
    content: '""',
    position: 'absolute',
    top: 6,
    bottom: 6,
    left: 13,
    width: 1,
    backgroundColor: tk(theme).divider,
  },
  '& > li': { position: 'relative', display: 'flex', gap: 10, padding: '8px 0' },
}));

export const Avatar = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: string }>(({ theme, hue }) => ({
  position: 'relative',
  flex: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 28,
  borderRadius: '50%',
  fontSize: '12px',
  fontWeight: 600,
  color: tk(theme).onAccent,
  backgroundColor: tk(theme).hue[hueOf(hue)],
  boxShadow: `0 0 0 3px ${tk(theme).bg.raised}`,
}));

export const HollowDot = styled('span')(({ theme }) => ({
  position: 'relative',
  flex: 'none',
  width: 28,
  display: 'flex',
  justifyContent: 'center',
  paddingTop: 6,
  '&::after': {
    content: '""',
    width: 8,
    height: 8,
    borderRadius: '50%',
    boxShadow: `inset 0 0 0 2px ${tk(theme).accent}, 0 0 0 3px ${tk(theme).bg.raised}`,
    backgroundColor: tk(theme).bg.raised,
  },
}));

export const Meta = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'baseline',
  flexWrap: 'wrap',
  gap: 6,
  ...theme.typography.caption,
  fontSize: '12px',
  color: tk(theme).text.tertiary,
  '& strong': { fontWeight: 600, color: tk(theme).text.primary, fontSize: '13px' },
}));

export const CommentBody = styled('div')(({ theme }) => ({
  fontSize: '14px',
  lineHeight: '22px',
  color: tk(theme).text.primary,
  overflowWrap: 'anywhere',
  '& p, & ul, & pre': { margin: '2px 0 4px' },
  '& ul': { paddingLeft: 20 },
  '& a': { color: tk(theme).accent },
}));

export const WorkCard = styled('div')(({ theme }) => ({
  flex: 1,
  padding: '8px 12px',
  borderRadius: 10,
  boxShadow: cardShadow(theme),
  backgroundColor: tk(theme).bg.raised,
  ...theme.typography.body2,
  fontSize: '13px',
  color: tk(theme).text.secondary,
}));

export type StateTone = 'live' | 'attention' | 'done';

export const StateChip = styled('span', { shouldForwardProp: (prop) => prop !== 'tone' })<{ tone: StateTone }>(({ theme, tone }) => ({
  padding: '0 6px',
  lineHeight: '18px',
  borderRadius: 5,
  boxShadow: `inset 0 0 0 1px color-mix(in srgb, currentColor ${tk(theme).tint}, transparent)`,
  fontSize: '11px',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: tone === 'live' ? tk(theme).accentInk : tone === 'attention' ? tk(theme).warn.text : tk(theme).text.secondary,
  backgroundColor: tone === 'live' ? tk(theme).accentSoft : tone === 'attention' ? tk(theme).warn.wash : tk(theme).bg.hover,
}));

export const WorkTitle = styled('div')(({ theme }) => ({
  marginTop: 2,
  fontSize: '14px',
  fontWeight: 600,
  color: tk(theme).text.primary,
  overflowWrap: 'anywhere',
}));

export const WorkSummary = styled('div')(({ theme }) => ({
  marginTop: 2,
  color: tk(theme).text.secondary,
  overflowWrap: 'anywhere',
}));

export const WorkLink = styled('a')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  minHeight: 28,
  padding: '0 8px',
  borderRadius: 6,
  fontSize: '13px',
  color: tk(theme).accent,
  textDecoration: 'none',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
}));

export const Composer = styled('form')(({ theme }) => ({
  display: 'flex',
  alignItems: 'flex-start',
  gap: 10,
  flex: 'none',
  padding: '12px 20px 14px',
  borderTop: `1px solid ${tk(theme).divider}`,
  backgroundColor: tk(theme).bg.raised,
}));

export const ComposerField = styled('textarea')(({ theme }) => ({
  flex: 1,
  minHeight: 38,
  maxHeight: 200,
  padding: '8px 12px',
  border: 'none',
  borderRadius: 8,
  resize: 'none',
  fieldSizing: 'content',
  font: 'inherit',
  fontSize: '14px',
  lineHeight: '22px',
  color: tk(theme).text.primary,
  backgroundColor: tk(theme).bg.input,
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
  outline: 'none',
  '&:focus-visible': { boxShadow: `inset 0 0 0 2px ${tk(theme).accent}` },
}));

export const Notice = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  margin: '0 0 12px',
  padding: '8px 12px',
  borderRadius: 8,
  ...theme.typography.body2,
  fontSize: '13px',
  color: tk(theme).warn.text,
  backgroundColor: tk(theme).warn.wash,
  boxShadow: `inset 0 0 0 1px ${tk(theme).warn.line}`,
}));

export const InlineToggle = styled(ButtonBase)({
  font: 'inherit',
  textDecoration: 'underline',
});

export const focusAtEnd = (node: HTMLTextAreaElement | null) => {
  if (node === null) return;
  node.focus();
  node.setSelectionRange(node.value.length, node.value.length);
};

export const initialOf = (name: string) => name.trim().slice(0, 1).toUpperCase() || '?';

const AVATAR_HUES = ['rose', 'orange', 'amber', 'green', 'cyan', 'blue', 'violet', 'slate'] as const;
export const hueForActor = (id: string) => AVATAR_HUES[[...id].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 997, 0) % AVATAR_HUES.length] ?? 'gray';
