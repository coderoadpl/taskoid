import type { ReactNode } from 'react';
import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';
import { toPriority } from '../../theme/taskoid-tokens.js';
import { TaskCheckbox, type TaskState } from './TaskCheckbox.js';

export const BoardColumns = styled('div')({
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  overflowX: 'auto',
  paddingBottom: 8,
});

const ColumnRoot = styled('section')(({ theme }) => ({
  flex: '0 0 280px',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: '0 8px 10px',
  borderRadius: 10,
  backgroundColor: tk(theme).bg.board,
}));

const ColumnHeader = styled('div')({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  height: 36,
  padding: '0 4px',
});

const ColumnName = styled('h2')({ margin: 0, fontSize: '14px', lineHeight: '20px', fontWeight: 600 });

const ColumnCount = styled('span')(({ theme }) => ({
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
}));

const Cards = styled('ul')({ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 });

interface BoardColumnProps {
  name: string;
  count: number;
  children: ReactNode;
}

export const BoardColumn = ({ name, count, children }: BoardColumnProps) => (
  <ColumnRoot aria-label={name}>
    <ColumnHeader>
      <ColumnName>{name}</ColumnName>
      <ColumnCount>{count}</ColumnCount>
    </ColumnHeader>
    <Cards>{children}</Cards>
  </ColumnRoot>
);

const CardRoot = styled('li')(({ theme }) => ({
  position: 'relative',
  padding: '10px 12px',
  borderRadius: 10,
  backgroundColor: tk(theme).bg.raised,
  boxShadow: tk(theme).shadow.s1,
  transition: `box-shadow ${theme.transitions.duration.shortest}ms`,
  '&:hover': { boxShadow: tk(theme).shadow.s2 },
  '&[data-blocked]': { boxShadow: `inset 3px 0 ${tk(theme).due.overdue}, ${tk(theme).shadow.s1}` },
  '&[data-blocked]:hover': { boxShadow: `inset 3px 0 ${tk(theme).due.overdue}, ${tk(theme).shadow.s2}` },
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
  gap: 8,
  minHeight: 24,
  marginTop: 6,
  paddingLeft: 24,
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
  '& > .taskoid-card-actions': { display: 'inline-flex', gap: 2, marginLeft: 'auto', opacity: 0, transition: `opacity ${theme.transitions.duration.shortest}ms` },
  'li:hover & > .taskoid-card-actions, li:focus-within & > .taskoid-card-actions': { opacity: 1 },
  [theme.breakpoints.down('md')]: { '& > .taskoid-card-actions': { opacity: 1 } },
}));

interface BoardCardProps {
  title: string;
  priority?: number;
  state?: TaskState;
  blocked?: boolean;
  meta?: ReactNode;
  taskRef?: string;
  actions?: ReactNode;
  onToggle?: (completed: boolean) => void;
}

export const BoardCard = ({ title, priority = 4, state = 'open', blocked = false, meta, taskRef, actions, onToggle }: BoardCardProps) => (
  <CardRoot data-blocked={blocked ? '' : undefined}>
    <Top>
      <TaskCheckbox
        title={title}
        priority={toPriority(priority)}
        state={state}
        {...(onToggle === undefined ? {} : { onChange: onToggle })}
      />
      <Title state={state}>{title}</Title>
    </Top>
    {meta ? <Indented>{meta}</Indented> : null}
    <Footer>
      {taskRef === undefined ? null : <span>{taskRef}</span>}
      {actions === undefined || actions === null ? null : <span className="taskoid-card-actions">{actions}</span>}
    </Footer>
  </CardRoot>
);
