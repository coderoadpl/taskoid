import type { ComponentPropsWithRef, Ref } from 'react';
import { styled, type Theme } from '@mui/material/styles';
import { ChevronDown, Plus, X, type LucideIcon } from 'lucide-react';

import { tk } from '../../theme/taskoid-theme.js';
import { hueOf, toPriority } from '../../theme/taskoid-tokens.js';

type TokenTone = 'time' | 'name' | 'priority' | 'warn';

interface EditorSegment {
  start: number;
  text: string;
  tone: TokenTone | null;
  priority: number;
}

const toneStyle = (theme: Theme, tone: TokenTone, priority: number) => {
  const tokens = tk(theme);
  switch (tone) {
    case 'time': return { color: tokens.due.today, backgroundColor: `color-mix(in srgb, ${tokens.due.today} ${tokens.tint}, transparent)` };
    case 'name': return { color: tokens.accentInk, backgroundColor: tokens.accentSoft };
    case 'priority': {
      const level = tokens.priority[`p${toPriority(priority)}`];
      return { color: level.ink, backgroundColor: priority === 4 ? tokens.bg.hoverStrong : level.fill };
    }
    case 'warn': return {
      color: tokens.warn.text, backgroundColor: tokens.warn.wash,
      textDecoration: `underline wavy ${tokens.warn.line}`, textUnderlineOffset: 3,
    };
  }
};

export const AddTaskRow = styled('button')(({ theme }) => ({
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

export const AddTaskRowContent = ({ label }: { label: string }) => (
  <>
    <span className="taskoid-plus">
      <Plus size={16} strokeWidth={2} aria-hidden />
    </span>
    {label}
  </>
);

export const QuickAddFrame = styled('form', { shouldForwardProp: (prop) => prop !== 'flat' })<{ flat?: boolean }>(({ theme, flat = false }) => ({
  margin: flat ? 0 : '8px 0 4px',
  borderRadius: flat ? 0 : 14,
  backgroundColor: tk(theme).bg.raised,
  boxShadow: flat ? 'none' : `0 0 0 1px ${tk(theme).border}, 0 2px 8px rgba(17, 19, 22, 0.05)`,
  '&:focus-within': { boxShadow: flat ? 'none' : `0 0 0 2px ${tk(theme).accent}, ${tk(theme).shadow.s2}` },
}));

export const QuickAddBody = styled('div')({ padding: '12px 14px 10px' });

const typing = { fontSize: '15px', lineHeight: '24px', fontWeight: 500, letterSpacing: 'normal' } as const;

const EditorRoot = styled('div')({ position: 'relative' });

const Mirror = styled('div')(({ theme }) => ({
  ...typing,
  minHeight: 24,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  color: tk(theme).text.primary,
  pointerEvents: 'none',
}));

const Mark = styled('mark', { shouldForwardProp: (prop) => prop !== 'tone' && prop !== 'level' })<{ tone: TokenTone; level: number }>(
  ({ theme, tone, level }) => {
    const style = toneStyle(theme, tone, level);
    return { ...style, borderRadius: 4, boxShadow: `0 0 0 2px ${style.backgroundColor}` };
  },
);

const Field = styled('textarea')(({ theme }) => ({
  ...typing,
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  margin: 0,
  padding: 0,
  border: 0,
  outline: 'none',
  resize: 'none',
  overflow: 'hidden',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  fontFamily: 'inherit',
  background: 'transparent',
  color: 'transparent',
  caretColor: tk(theme).text.primary,
  '&::placeholder': { color: tk(theme).text.disabled },
  '&::selection': { color: 'transparent', backgroundColor: tk(theme).accentSoft },
}));

interface TokenEditorProps extends Omit<ComponentPropsWithRef<'textarea'>, 'value' | 'children'> {
  value: string;
  segments: readonly EditorSegment[];
  fieldRef?: Ref<HTMLTextAreaElement>;
}

/** The textarea keeps native editing, selection and IME; the mirror beneath it paints the recognized tokens. */
export const TokenEditor = ({ value, segments, fieldRef, ...field }: TokenEditorProps) => (
  <EditorRoot>
    <Mirror aria-hidden data-testid="quick-add-mirror">
      {segments.map((segment) => segment.tone === null
        ? <span key={segment.start}>{segment.text}</span>
        : <Mark key={segment.start} tone={segment.tone} level={segment.priority} data-tone={segment.tone}>{segment.text}</Mark>)}
      {'​'}
    </Mirror>
    <Field {...field} ref={fieldRef} value={value} rows={1} spellCheck={false} />
  </EditorRoot>
);

export const ChipRow = styled('div')({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 10 });

export type ChipTone = 'time' | 'name' | 'priority' | 'warn' | 'neutral';

const chipBase = (theme: Theme) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 28,
  maxWidth: '100%',
  padding: '0 9px',
  borderRadius: 6,
  fontSize: '13px',
  lineHeight: '18px',
  fontFamily: 'inherit',
  whiteSpace: 'nowrap',
  color: tk(theme).text.secondary,
});

const ChipRoot = styled('span', { shouldForwardProp: (prop) => prop !== 'tone' && prop !== 'level' })<{ tone: ChipTone; level: number }>(
  ({ theme, tone, level }) => ({
    ...chipBase(theme),
    ...(tone === 'priority' ? {
      fontWeight: 600,
      boxShadow: `inset 0 0 0 1px color-mix(in srgb, currentColor ${tk(theme).tint}, transparent)`,
    } : {}),
    ...(tone === 'neutral' ? { backgroundColor: tk(theme).bg.hover } : toneStyle(theme, tone, level)),
    textDecoration: 'none',
    '& .taskoid-chip-label': { overflow: 'hidden', textOverflow: 'ellipsis' },
  }),
);

const ChipRemove = styled('button')({
  display: 'grid',
  placeItems: 'center',
  width: 18,
  height: 18,
  margin: '0 -4px 0 0',
  padding: 0,
  border: 0,
  borderRadius: 4,
  background: 'none',
  color: 'inherit',
  opacity: 0.7,
  cursor: 'pointer',
  '&:hover, &:focus-visible': { opacity: 1 },
});

interface PreviewChipProps {
  tone: ChipTone;
  priority?: number;
  icon: LucideIcon;
  label: string;
  removeLabel?: string;
  onRemove?: () => void;
}

export const PreviewChip = ({ tone, priority = 4, icon: Icon, label, removeLabel, onRemove }: PreviewChipProps) => (
  <ChipRoot tone={tone} level={priority} data-chip-tone={tone}>
    <Icon size={14} strokeWidth={1.8} aria-hidden />
    <span className="taskoid-chip-label">{label}</span>
    {onRemove === undefined ? null : (
      <ChipRemove type="button" aria-label={removeLabel} onClick={onRemove}>
        <X size={12} strokeWidth={2} aria-hidden />
      </ChipRemove>
    )}
  </ChipRoot>
);

const PickerRoot = styled('button')(({ theme }) => ({
  ...chipBase(theme),
  border: 0,
  background: 'none',
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
  cursor: 'pointer',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 1 },
}));

export const PickerChip = ({ icon: Icon, label, ...button }: { icon: LucideIcon; label: string } & ComponentPropsWithRef<'button'>) => (
  <PickerRoot type="button" {...button}>
    <Icon size={14} strokeWidth={1.8} aria-hidden />
    {label}
  </PickerRoot>
);

export const QuickAddNotice = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  margin: '10px 0 0',
  padding: '8px 10px',
  borderRadius: 8,
  ...theme.typography.body2,
  color: tk(theme).warn.text,
  backgroundColor: tk(theme).warn.wash,
}));

export const QuickAddFooter = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  padding: '10px 12px',
  borderTop: `1px solid ${tk(theme).divider}`,
  '& .taskoid-footer-spacer': { flex: 1 },
}));

const DestinationRoot = styled('button')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  minWidth: 0,
  maxWidth: '100%',
  height: 28,
  padding: '0 8px',
  border: 0,
  borderRadius: 6,
  background: 'none',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: '13px',
  fontWeight: 500,
  color: tk(theme).text.secondary,
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
  '& .taskoid-destination-text': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  '& .taskoid-destination-separator': { color: tk(theme).text.disabled },
}));

const DestinationDot = styled('span', { shouldForwardProp: (prop) => prop !== 'colorToken' })<{ colorToken: string }>(({ theme, colorToken }) => ({
  width: 8,
  height: 8,
  flex: 'none',
  borderRadius: '50%',
  backgroundColor: tk(theme).hue[hueOf(colorToken)],
}));

interface DestinationButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'color'> {
  project: string;
  section: string | null;
  color: string;
}

export const DestinationButton = ({ project, section, color, ...button }: DestinationButtonProps) => (
  <DestinationRoot type="button" {...button}>
    <DestinationDot colorToken={color} aria-hidden />
    <span className="taskoid-destination-text">
      {project}
      {section === null ? null : <><span className="taskoid-destination-separator">{' / '}</span>{section}</>}
    </span>
    <ChevronDown size={14} strokeWidth={1.8} aria-hidden />
  </DestinationRoot>
);

export const MenuDot = DestinationDot;

export const Spacer = () => <span className="taskoid-footer-spacer" />;
