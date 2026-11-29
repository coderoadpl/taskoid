import type { ReactNode } from 'react';
import { styled } from '@mui/material/styles';

import { useThemeMode } from '../../theme-mode.js';
import { tk } from '../../theme/taskoid-theme.js';
import { toPriority } from '../../theme/taskoid-tokens.js';
import { TaskCheckbox, type TaskState } from './TaskCheckbox.js';

export const TaskList = styled('ul')({ listStyle: 'none', margin: 0, padding: 0 });

const RowRoot = styled('li')(({ theme }) => ({
  position: 'relative',
  display: 'flex',
  alignItems: 'flex-start',
  gap: 10,
  minHeight: 44,
  padding: '10px 0 9px',
  borderBottom: `1px solid ${tk(theme).divider}`,
  '&[data-density="compact"]': { minHeight: 32, padding: '6px 0 5px' },
}));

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
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  minHeight: 24,
  '[data-density="compact"] &': { minHeight: 20 },
  marginLeft: 8,
  flex: 'none',
  'li:hover &[data-actions] > .taskoid-row-ref, li:focus-within &[data-actions] > .taskoid-row-ref': { visibility: 'hidden' },
  [theme.breakpoints.down('md')]: { '& > :not(.taskoid-row-actions)': { display: 'none' } },
}));

const Ref = styled('span')(({ theme }) => ({
  ...theme.typography.caption,
  lineHeight: '24px',
  '[data-density="compact"] &': { lineHeight: '20px' },
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
}));

const Actions = styled('div')(({ theme }) => ({
  position: 'absolute',
  right: 0,
  top: '50%',
  transform: 'translateY(-50%)',
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  opacity: 0,
  transition: `opacity ${theme.transitions.duration.shortest}ms`,
  'li:hover &, li:focus-within &': { opacity: 1 },
  [theme.breakpoints.down('md')]: { position: 'static', transform: 'none', opacity: 1 },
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
}: TaskRowProps) => {
  const { density } = useThemeMode();
  const compact = density === 'compact';
  const Content = compact ? CompactBody : Body;
  const hasActions = actions !== undefined && actions !== null;
  return (
    <RowRoot data-density={density}>
      <TaskCheckbox
        title={title}
        priority={toPriority(priority)}
        state={state}
        {...(onToggle === undefined ? {} : { onChange: onToggle })}
      />
      <Content>
        <Title state={state}>{title}</Title>
        {!compact && description ? <Description>{description}</Description> : null}
        {compact && meta ? <CompactMeta>{meta}</CompactMeta> : meta}
      </Content>
      {taskRef === undefined && aside === undefined && !hasActions ? null : (
        <Aside {...(hasActions ? { 'data-actions': '' } : {})}>
          {taskRef === undefined ? null : <Ref className="taskoid-row-ref">{taskRef}</Ref>}
          {aside}
          {hasActions ? <Actions className="taskoid-row-actions">{actions}</Actions> : null}
        </Aside>
      )}
    </RowRoot>
  );
};
