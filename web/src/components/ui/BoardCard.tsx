import type { ComponentPropsWithRef, ReactNode } from 'react';
import { GlobalStyles } from '@mui/material';
import { styled } from '@mui/material/styles';
import { Flag } from 'lucide-react';

import { useI18n } from '../../i18n/locale.js';
import { tk } from '../../theme/taskoid-theme.js';
import { hueOf, toPriority } from '../../theme/taskoid-tokens.js';
import { AgentMark, LiveFlash } from './LivePresence.js';
import { useLivePresence } from './live-presence-context.js';
import { useShortcutRow } from './shortcut-context.js';
import { TaskCheckbox, type TaskState } from './TaskCheckbox.js';
import { SrOnly } from './TaskMeta.js';

type Category = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled';

export const BoardCanvas = () => <GlobalStyles styles={(theme) => ({ body: { backgroundColor: tk(theme).bg.board } })} />;

export const BoardColumns = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  overflowX: 'auto',
  paddingBottom: 24,
  minHeight: 240,
  [theme.breakpoints.down('md')]: { marginRight: -16, paddingRight: 16 },
}));

const Dot = styled('span', { shouldForwardProp: (prop) => prop !== 'category' && prop !== 'hue' })<{ category: Category; hue: string }>(({ theme, category, hue }) => {
  const tokens = tk(theme);
  const fallback = { backlog: tokens.text.disabled, unstarted: tokens.text.tertiary, started: tokens.priority.p3.ring, completed: tokens.due.today, cancelled: tokens.text.disabled }[category];
  const color = hue === 'gray' ? fallback : tokens.hue[hueOf(hue)];
  return {
    width: 10,
    height: 10,
    flex: 'none',
    boxSizing: 'border-box',
    borderRadius: '50%',
    border: `2px ${category === 'backlog' ? 'dotted' : 'solid'} ${color}`,
    background: category === 'started' ? `linear-gradient(90deg, ${color} 50%, transparent 50%)` : category === 'completed' || category === 'cancelled' ? color : 'transparent',
  };
});

export const StatusDot = ({ category, hue = 'gray' }: { category: Category; hue?: string }) => <Dot category={category} hue={hue} aria-hidden />;

const ColumnRoot = styled('section')(({ theme }) => ({
  flex: '0 0 280px',
  display: 'flex',
  flexDirection: 'column',
  transition: `opacity ${theme.transitions.duration.shortest}ms`,
  '&[data-dimmed]': { opacity: 0.4 },
}));

const ColumnHeader = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  height: 36,
  padding: '0 4px 0 8px',
  borderRadius: 8,
  '&[data-over]': { backgroundColor: tk(theme).warn.wash, boxShadow: `inset 0 0 0 1px ${tk(theme).warn.line}` },
  '[data-target] > &': { backgroundColor: tk(theme).bg.hoverStrong },
  '&[data-over] .taskoid-column-count': { color: tk(theme).warn.text, fontWeight: 600 },
}));

const ColumnName = styled('h2')({ margin: 0, fontSize: '14px', lineHeight: '20px', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });

const ColumnCount = styled('span')(({ theme }) => ({
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
}));

const ColumnActions = styled('span')({ marginLeft: 'auto', display: 'inline-flex' });

const WipNote = styled('p')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  margin: '6px 8px 0',
  ...theme.typography.caption,
  color: tk(theme).warn.text,
}));

const Cards = styled('ul')({ listStyle: 'none', margin: 0, padding: '8px 0 0', display: 'flex', flexDirection: 'column', gap: 8, minHeight: 48 });

interface WipCount {
  visible: number;
  full: number;
  limit: number;
  overBy: number;
}

interface BoardColumnProps {
  name: string;
  count: number;
  wip?: WipCount | undefined;
  dot?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  dimmed?: boolean;
  target?: boolean;
  columnKey?: string;
  children: ReactNode;
}

export const BoardColumn = ({ name, count, wip, dot, actions, footer, dimmed = false, target = false, columnKey, children }: BoardColumnProps) => {
  const { f } = useI18n();
  const over = wip !== undefined && wip.overBy > 0;
  return (
    <ColumnRoot aria-label={name} data-board-column={columnKey} data-dimmed={dimmed ? '' : undefined} data-target={target ? '' : undefined}>
      <ColumnHeader data-over={over ? '' : undefined}>
        {dot}
        <ColumnName>{name}</ColumnName>
        {wip === undefined ? (
          <ColumnCount className="taskoid-column-count">{count}</ColumnCount>
        ) : (
          <ColumnCount className="taskoid-column-count" aria-label={f.wipCountLabel(wip.visible, wip.full, wip.limit)} data-testid="wip-count">
            {f.wipCount(wip.visible, wip.full, wip.limit)}
          </ColumnCount>
        )}
        {actions === undefined ? null : <ColumnActions>{actions}</ColumnActions>}
      </ColumnHeader>
      {over ? (
        <WipNote>
          <Flag size={13} strokeWidth={1.9} aria-hidden />
          {f.overWipLimit(wip.overBy)}
        </WipNote>
      ) : null}
      <Cards>{children}</Cards>
      {footer}
    </ColumnRoot>
  );
};

const RailRoot = styled('button')(({ theme }) => ({
  flex: '0 0 48px',
  alignSelf: 'stretch',
  maxHeight: 420,
  minHeight: 200,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 10,
  padding: '12px 0',
  border: 0,
  borderRadius: 10,
  backgroundColor: tk(theme).bg.hover,
  color: tk(theme).text.secondary,
  font: 'inherit',
  cursor: 'pointer',
  transition: `background-color ${theme.transitions.duration.shortest}ms, opacity ${theme.transitions.duration.shortest}ms`,
  '&:hover, &[data-target]': { backgroundColor: tk(theme).bg.hoverStrong },
  '&[data-dimmed]': { opacity: 0.4 },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 2 },
  '& .taskoid-rail-count': { ...theme.typography.caption, color: tk(theme).text.tertiary, fontVariantNumeric: 'tabular-nums' },
  '& .taskoid-rail-name': { writingMode: 'vertical-rl', fontSize: '13px', fontWeight: 600, letterSpacing: '0.01em', whiteSpace: 'nowrap' },
}));

interface BoardRailProps {
  name: string;
  count: number;
  dot?: ReactNode;
  dimmed?: boolean;
  target?: boolean;
  columnKey?: string;
  onExpand: () => void;
}

export const BoardRail = ({ name, count, dot, dimmed = false, target = false, columnKey, onExpand }: BoardRailProps) => {
  const { f } = useI18n();
  return (
    <RailRoot type="button" aria-label={f.expandColumn(name, count)} aria-expanded={false} onClick={onExpand}
      data-board-column={columnKey} data-rail="" data-dimmed={dimmed ? '' : undefined} data-target={target ? '' : undefined}>
      {dot}
      <span className="taskoid-rail-count">{count}</span>
      <span className="taskoid-rail-name">{name}</span>
    </RailRoot>
  );
};

export const DropSlot = styled('li')(({ theme }) => ({
  flex: 'none',
  boxSizing: 'border-box',
  borderRadius: 10,
  border: `1.5px dashed ${tk(theme).borderStrong}`,
  backgroundColor: `color-mix(in srgb, ${tk(theme).accent} 6%, transparent)`,
}));

export const DragLayer = styled('div')(({ theme }) => ({
  position: 'fixed',
  top: 0,
  left: 0,
  zIndex: theme.zIndex.tooltip,
  width: 280,
  pointerEvents: 'none',
  listStyle: 'none',
  '& > ul': { listStyle: 'none', margin: 0, padding: 0 },
}));

const CardRoot = styled('li')(({ theme }) => ({
  position: 'relative',
  padding: '10px 12px',
  borderRadius: 10,
  backgroundColor: tk(theme).bg.raised,
  boxShadow: tk(theme).shadow.s1,
  transition: `box-shadow ${theme.transitions.duration.shortest}ms, transform 180ms ${theme.transitions.easing.easeOut}`,
  outline: 'none',
  '&:hover': { boxShadow: tk(theme).shadow.s2 },
  '&:focus-visible': { boxShadow: `0 0 0 2px ${tk(theme).accent}, ${tk(theme).shadow.s2}` },
  '&[data-blocked]': { boxShadow: `inset 3px 0 ${tk(theme).due.overdue}, ${tk(theme).shadow.s1}` },
  '&[data-blocked]:hover': { boxShadow: `inset 3px 0 ${tk(theme).due.overdue}, ${tk(theme).shadow.s2}` },
  '&[data-draggable]': { cursor: 'grab', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' },
  '&[data-dragging]': { transform: 'rotate(2deg)', boxShadow: tk(theme).shadow.s3, cursor: 'grabbing' },
  '&[data-dragging][data-blocked]': { boxShadow: `inset 3px 0 ${tk(theme).due.overdue}, ${tk(theme).shadow.s3}` },
  '&[aria-busy="true"]': { opacity: 0.72 },
  '&[data-selected]': { backgroundColor: tk(theme).bg.rowSelected, boxShadow: `0 0 0 1px ${tk(theme).accent}, ${tk(theme).shadow.s1}` },
  '&[data-marked]': { backgroundColor: tk(theme).bg.selected },
  '&[data-cursor]': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 2 },
  '@media (prefers-reduced-motion: reduce)': { transition: 'none', '&[data-dragging]': { transform: 'none' } },
}));

const Top = styled('div')({ display: 'flex', alignItems: 'flex-start', gap: 8 });

const TITLE_COLOR = { open: 'primary', completed: 'tertiary', cancelled: 'disabled' } as const;

const Title = styled('div', { shouldForwardProp: (prop) => prop !== 'state' })<{ state: TaskState }>(({ theme, state }) => ({
  flex: 1,
  minWidth: 0,
  fontSize: '14px',
  lineHeight: '20px',
  fontWeight: 450,
  overflowWrap: 'anywhere',
  color: tk(theme).text[TITLE_COLOR[state]],
  ...(state === 'open' ? {} : { textDecoration: 'line-through', textDecorationColor: tk(theme).text.disabled }),
}));

const Indented = styled('div')({ paddingLeft: 24, '& > div': { marginTop: 4 } });

const Footer = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  minHeight: 24,
  marginTop: 6,
  paddingLeft: 24,
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
  '& > .taskoid-card-spacer': { flex: 1 },
  '& > .taskoid-card-actions': { display: 'inline-flex', gap: 2, opacity: 0, transition: `opacity ${theme.transitions.duration.shortest}ms` },
  'li:hover & > .taskoid-card-actions, li:focus-within & > .taskoid-card-actions': { opacity: 1 },
  [theme.breakpoints.down('md')]: { '& > .taskoid-card-actions': { opacity: 1 } },
}));

const Progress = styled('span')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  '& .taskoid-progress-bar': { width: 36, height: 4, borderRadius: 2, overflow: 'hidden', backgroundColor: tk(theme).divider },
  '& .taskoid-progress-fill': { display: 'block', height: '100%', borderRadius: 2, backgroundColor: tk(theme).accent },
}));

export const SubtaskProgress = ({ done, total }: { done: number; total: number }) => {
  const { f } = useI18n();
  return (
    <Progress role="img" aria-label={f.subtaskProgress(done, total)}>
      <span className="taskoid-progress-bar"><span className="taskoid-progress-fill" style={{ width: `${Math.round((done / total) * 100)}%` }} /></span>
      <span aria-hidden>{f.epicProgressCount(done, total)}</span>
    </Progress>
  );
};

interface BoardCardProps extends Omit<ComponentPropsWithRef<'li'>, 'title' | 'onToggle'> {
  title: string;
  priority?: number;
  state?: TaskState;
  blocked?: boolean;
  meta?: ReactNode;
  taskRef?: string;
  footer?: ReactNode;
  actions?: ReactNode;
  dragging?: boolean;
  draggable?: boolean;
  selected?: boolean;
  shortcutId?: string | undefined;
  liveId?: string | undefined;
  onToggle?: (completed: boolean) => void;
}

export const BoardCard = ({ title, priority = 4, state = 'open', blocked = false, meta, taskRef, footer, actions, dragging = false, draggable = false, selected = false, shortcutId, liveId = shortcutId, onToggle, ...root }: BoardCardProps) => {
  const { t } = useI18n();
  const { cursor, marked } = useShortcutRow(shortcutId);
  const live = useLivePresence(liveId);
  return (
    <CardRoot
      {...root}
      data-blocked={blocked ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-draggable={draggable ? '' : undefined}
      data-selected={selected ? '' : undefined}
      data-shortcut-row={shortcutId}
      data-cursor={cursor ? '' : undefined}
      data-marked={marked ? '' : undefined}
    >
      <LiveFlash touchedAt={live.touchedAt} />
      <Top>
        <TaskCheckbox
          title={title}
          priority={toPriority(priority)}
          state={state}
          {...(onToggle === undefined ? {} : { onChange: onToggle })}
        />
        <Title state={state}>{title}{marked ? <SrOnly>{` ${t('rowSelected')}`}</SrOnly> : null}</Title>
      </Top>
      {meta ? <Indented>{meta}</Indented> : null}
      <Footer>
        {taskRef === undefined ? null : <span>{taskRef}</span>}
        {footer}
        <span className="taskoid-card-spacer" />
        <AgentMark active={live.agent} />
        {actions === undefined || actions === null ? null : <span className="taskoid-card-actions">{actions}</span>}
      </Footer>
    </CardRoot>
  );
};
