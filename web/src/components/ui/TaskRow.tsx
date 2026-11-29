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
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  minHeight: 24,
  '[data-density="compact"] &': { minHeight: 20 },
  marginLeft: 8,
  flex: 'none',
  [theme.breakpoints.down('md')]: { display: 'none' },
}));

const Ref = styled('span')(({ theme }) => ({
  ...theme.typography.caption,
  lineHeight: '24px',
  '[data-density="compact"] &': { lineHeight: '20px' },
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
}));

interface TaskRowProps {
  title: string;
  priority?: number;
  state?: TaskState;
  description?: string;
  meta?: ReactNode;
  taskRef?: string;
  aside?: ReactNode;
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
  onToggle,
}: TaskRowProps) => {
  const { density } = useThemeMode();
  const compact = density === 'compact';
  const Content = compact ? CompactBody : Body;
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
      {taskRef === undefined && aside === undefined ? null : (
        <Aside>
          {taskRef === undefined ? null : <Ref>{taskRef}</Ref>}
          {aside}
        </Aside>
      )}
    </RowRoot>
  );
};
