import type { MouseEvent, ReactNode } from 'react';
import { styled } from '@mui/material/styles';

import { useI18n } from '../../i18n/locale.js';
import { useThemeMode } from '../../theme-mode.js';
import { tk } from '../../theme/taskoid-theme.js';
import { toPriority } from '../../theme/taskoid-tokens.js';
import { AgentMark, LiveFlash } from './LivePresence.js';
import { useLivePresence } from './live-presence-context.js';
import { useShortcutRow } from './shortcut-context.js';
import { TaskCheckbox, type TaskState } from './TaskCheckbox.js';
import { SrOnly } from './TaskMeta.js';

export const TaskList = styled('ul')({ listStyle: 'none', margin: 0, padding: 0 });

const RowRoot = styled('li')(({ theme }) => ({
  position: 'relative',
  display: 'flex',
  alignItems: 'flex-start',
  gap: 10,
  minHeight: 44,
  padding: '12px 0 11px',
  borderBottom: `1px solid ${tk(theme).divider}`,
  '&[data-density="compact"]': { minHeight: 32, padding: '6px 0 5px' },
  '&[data-opens]': { cursor: 'pointer' },
  '@media (hover: hover)': {
    '&[data-opens]:not([data-selected], [data-marked]):hover': { backgroundColor: tk(theme).bg.hover },
  },
  '&[data-selected]': {
    backgroundColor: tk(theme).bg.rowSelected,
    boxShadow: `-12px 0 0 ${tk(theme).bg.rowSelected}, 12px 0 0 ${tk(theme).bg.rowSelected}`,
    '&::before': {
      content: '""', position: 'absolute', top: 6, bottom: 6, left: -10,
      width: 3, borderRadius: 2, backgroundColor: tk(theme).accent,
    },
  },
  '&[data-marked]': {
    backgroundColor: tk(theme).bg.selected,
    boxShadow: `-12px 0 0 ${tk(theme).bg.selected}, 12px 0 0 ${tk(theme).bg.selected}`,
  },
  '&[data-cursor]': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2, borderRadius: 6 },
}));

const TitleButton = styled('button')(({ theme }) => ({
  display: 'block',
  width: '100%',
  padding: 0,
  border: 'none',
  background: 'none',
  font: 'inherit',
  color: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  borderRadius: 4,
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 2 },
  '[data-cursor] &:focus-visible': { outline: 'none' },
}));

const INTERACTIVE = 'button, a, input, textarea, select, label, [role="checkbox"], [role="button"], [role="menuitem"]';

/** React bubbles portal events (menus, dialogs, their backdrops) through the row, so only a click on the row's own DOM opens it. */
export const opensFrom = (event: MouseEvent<HTMLElement>) => {
  const target = event.target;
  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return false;
  const hit = target.closest(INTERACTIVE);
  return hit === null || hit === event.currentTarget || !event.currentTarget.contains(hit);
};

const Body = styled('div')({ flex: 1, minWidth: 0 });
const CompactBody = styled(Body)({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  columnGap: 10,
  '& > :first-child': { lineHeight: '20px' },
});
const CompactMeta = styled('div')({ minWidth: 0, '& > div': { marginTop: 0, lineHeight: '16px' } });

const TITLE_COLOR = { open: 'primary', completed: 'tertiary', cancelled: 'disabled' } as const;

const Title = styled('div', { shouldForwardProp: (prop) => prop !== 'state' })<{ state: TaskState }>(
  ({ theme, state }) => ({
    ...theme.typography.body1,
    overflowWrap: 'anywhere',
    color: tk(theme).text[TITLE_COLOR[state]],
    ...(state === 'open' ? {} : { textDecoration: 'line-through', textDecorationColor: tk(theme).text.disabled }),
  }),
);

const Description = styled('div')(({ theme }) => ({
  ...theme.typography.caption,
  marginTop: 1,
  color: tk(theme).text.secondary,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}));

const Aside = styled('div')(({ theme }) => ({
  position: 'relative',
  display: 'grid',
  gridAutoFlow: 'column',
  justifyItems: 'end',
  alignItems: 'center',
  gap: 2,
  minHeight: 24,
  '[data-density="compact"] &': { minHeight: 20 },
  marginLeft: 8,
  flex: 'none',
  'li:hover &[data-actions] > .taskoid-row-ref, li:focus-within &[data-actions] > .taskoid-row-ref': { visibility: 'hidden' },
  [theme.breakpoints.down('md')]: { '& > :not(.taskoid-row-actions, .taskoid-row-live)': { display: 'none' } },
}));

const Ref = styled('span')(({ theme }) => ({
  gridArea: '1 / 1',
  ...theme.typography.caption,
  lineHeight: '24px',
  '[data-density="compact"] &': { lineHeight: '20px' },
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
}));

const Actions = styled('div')(({ theme }) => ({
  gridArea: '1 / 1',
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  opacity: 0,
  transition: `opacity ${theme.transitions.duration.shortest}ms`,
  'li:hover &, li:focus-within &': { opacity: 1 },
  [theme.breakpoints.down('md')]: { opacity: 1 },
}));

interface TaskRowProps {
  title: string;
  priority?: number;
  state?: TaskState;
  description?: string;
  meta?: ReactNode;
  taskRef?: string;
  aside?: ReactNode;
  actions?: ReactNode;
  onToggle?: (completed: boolean) => void;
  onOpen?: ((invoker: HTMLElement) => void) | undefined;
  selected?: boolean;
  shortcutId?: string | undefined;
  liveId?: string | undefined;
}

export const TaskRow = ({
  title,
  priority = 4,
  state = 'open',
  description,
  meta,
  taskRef,
  aside,
  actions,
  onToggle,
  onOpen,
  selected = false,
  shortcutId,
  liveId = shortcutId,
}: TaskRowProps) => {
  const { t } = useI18n();
  const { density } = useThemeMode();
  const { cursor, marked } = useShortcutRow(shortcutId);
  const compact = density === 'compact';
  const Content = compact ? CompactBody : Body;
  const hasActions = actions !== undefined && actions !== null;
  const live = useLivePresence(liveId);
  return (
    <RowRoot
      data-density={density}
      {...(selected ? { 'data-selected': '' } : {})}
      {...(shortcutId === undefined ? {} : { 'data-shortcut-row': shortcutId })}
      {...(cursor ? { 'data-cursor': '' } : {})}
      {...(marked ? { 'data-marked': '' } : {})}
      {...(onOpen === undefined ? {} : {
        'data-opens': '',
        onClick: (event: MouseEvent<HTMLLIElement>) => {
          if (opensFrom(event)) onOpen(event.currentTarget.querySelector<HTMLElement>('[data-row-open]') ?? event.currentTarget);
        },
      })}
    >
      <LiveFlash touchedAt={live.touchedAt} />
      <TaskCheckbox
        title={title}
        priority={toPriority(priority)}
        state={state}
        {...(onToggle === undefined ? {} : { onChange: onToggle })}
      />
      <Content>
        <Title state={state}>
          {onOpen === undefined ? title : (
            <TitleButton type="button" data-row-open="" aria-current={selected ? 'true' : undefined} onClick={(event) => onOpen(event.currentTarget)}>
              {title}
              {marked ? <SrOnly>{` ${t('rowSelected')}`}</SrOnly> : null}
            </TitleButton>
          )}
        </Title>
        {!compact && description ? <Description>{description}</Description> : null}
        {compact && meta ? <CompactMeta>{meta}</CompactMeta> : meta}
      </Content>
      {taskRef === undefined && aside === undefined && !hasActions && !live.agent ? null : (
        <Aside {...(hasActions ? { 'data-actions': '' } : {})}>
          {taskRef === undefined ? null : <Ref className="taskoid-row-ref">{taskRef}</Ref>}
          <AgentMark active={live.agent} className="taskoid-row-live" />
          {aside}
          {hasActions ? <Actions className="taskoid-row-actions">{actions}</Actions> : null}
        </Aside>
      )}
    </RowRoot>
  );
};
