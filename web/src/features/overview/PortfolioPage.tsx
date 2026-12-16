import { useState, type ReactNode } from 'react';
import { Alert, Button, ButtonBase, FormControlLabel, IconButton, Popover, Switch, useMediaQuery } from '@mui/material';
import { styled, useTheme } from '@mui/material/styles';
import { useQuery } from '@tanstack/react-query';
import { createLink } from '@tanstack/react-router';
import { ChartGantt, ChevronLeft, ChevronRight, LayoutDashboard } from 'lucide-react';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { DateField } from '../../components/ui/DateField.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { EpicProgress } from '../../components/ui/EpicProgress.js';
import { ProjectCover } from '../../components/ui/ProjectCover.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { useMinuteClock } from '../../components/ui/useMinuteClock.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { intlLocale } from '../../lib/copy.js';
import { formatCalendarDate, localDate } from '../../lib/due.js';
import { cardShadow, tk } from '../../theme/taskoid-theme.js';
import { hueOf } from '../../theme/taskoid-tokens.js';
import {
  buildHierarchy, customWindow, defaultWindow, ganttRows, latestSessions, monthColumns, outsideGroups, quarterlyMilestones, shiftWindow, todayPct, WINDOW_PRESETS,
  type BarGeometry, type GanttRow, type GanttWindow, type GroupProject, type MonthColumn, type OverviewNode, type PlanBar, type TickGroup,
} from './core/index.js';
import { ActionLink, AGENT_LABELS, AgentBadge, BlockedPill, Dot, EditorialDate, EpicDiamond, Muted, OpenThread, Ref, STATE_CHIPS, StateChip, TextLink, useInstant } from './parts.js';

const TREE_WIDTH = 284;
const QUARTERS = ['quarterOne', 'quarterTwo', 'quarterThree', 'quarterFour'] as const;

const Year = styled('em')(({ theme }) => ({ color: tk(theme).accent, fontStyle: 'normal' }));

const Quarters = styled('ul')({
  listStyle: 'none', margin: '0 0 16px', padding: 0, display: 'grid', gap: 14,
  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
  '@container (max-width: 820px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 },
});

const Quarter = styled('li')(({ theme }) => ({
  backgroundColor: tk(theme).bg.raised, boxShadow: cardShadow(theme), padding: '12px 15px', borderRadius: 15,
  '& header': { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 4, marginBottom: 8 },
  '& h2': { margin: 0, textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.1em', color: tk(theme).text.secondary },
  '& b': { fontFamily: theme.typography.h2.fontFamily, fontSize: 23, fontWeight: 500 },
  '& small': { color: tk(theme).text.secondary, fontSize: 12 },
  '@container (max-width: 460px)': { '& small span': { display: 'none' } },
}));

const Chip = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: string }>(({ theme, hue }) => ({
  display: 'inline-flex', gap: 5, alignItems: 'center', padding: '2px 6px', borderRadius: 6, fontSize: 11, fontWeight: 600,
  backgroundColor: `color-mix(in srgb, ${tk(theme).hue[hueOf(hue)]} ${tk(theme).tint}, ${tk(theme).bg.raised})`,
}));

const Milestones = ({ rows, range }: { rows: readonly GanttRow[]; range: GanttWindow }) => {
  const { t } = useI18n();
  const quarters = quarterlyMilestones(rows, range);
  return (
    <Quarters aria-label={t('milestones')}>
      {QUARTERS.map((key, index) => {
        const items = quarters[index] ?? [];
        const multipleYears = new Set(items.map(({ date }) => date.slice(0, 4))).size > 1;
        return (
          <Quarter key={key}>
            <header><h2>{t(key)}</h2><small><span>{t('milestones')}: </span><b>{items.length}</b></small></header>
            <Group>
              {items.map(({ epic, date }) => (
                <TextLink key={epic.id} to="/app/epics/$epicRef" params={{ epicRef: epic.ref }} title={`${epic.name} · ${date}`}>
                  <Chip hue={epic.color}><Dot hue={epic.color} aria-hidden />{epic.ref}{multipleYears ? ` · ${date.slice(0, 4)}` : null}</Chip>
                </TextLink>
              ))}
            </Group>
          </Quarter>
        );
      })}
    </Quarters>
  );
};

const Thumb = styled('span')({ display: 'block', flex: 'none', width: 48, height: 24, overflow: 'hidden', borderRadius: 6 });

const ProjectMark = ({ node }: { node: OverviewNode }) => node.depth === 1
  ? <Thumb><ProjectCover color={node.color} projectKey={node.key} /></Thumb>
  : <Dot hue={node.color} aria-hidden />;

const Legend = styled('div')(({ theme }) => ({
  display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 18px', marginTop: 12,
  ...theme.typography.caption, color: tk(theme).text.secondary,
  '& span': { display: 'inline-flex', alignItems: 'center', gap: 6 },
  '& span::before': { content: '""', width: 18, height: 4, borderRadius: 4, backgroundColor: 'currentColor' },
  '& [data-plan]::before': { opacity: 0.35 },
  '& [data-end]::before': { width: 8, height: 8 },
  '& [data-today]::before': { width: 2, height: 14, backgroundColor: tk(theme).timeline.today },
  '& [data-projected]::before': { height: 0, borderTop: '2px dashed', background: 'none' },
}));
const PRESET_COPY = { quarter: 'presetQuarter', halfYear: 'presetHalfYear', year: 'presetYear' } as const;

type EpicRowData = Extract<GanttRow, { kind: 'epic' }>;
type UnplannedRowData = Extract<GanttRow, { kind: 'unplanned' }>;

const Toolbar = styled('div')({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 12px', marginBottom: 16 });

const Group = styled('div')({ minWidth: 0, display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 4 });

const Presets = styled(Group)(({ theme }) => ({
  backgroundColor: tk(theme).bg.sidebar, padding: 3, borderRadius: 10, border: `1px solid ${tk(theme).border}`,
  '& [aria-pressed="true"]': { color: tk(theme).text.primary, backgroundColor: tk(theme).bg.raised, boxShadow: tk(theme).shadow.s1 },
}));

const Chart = styled('div')(({ theme }) => ({
  overflowX: 'auto',
  borderRadius: 15,
  backgroundColor: tk(theme).bg.raised,
  border: `1px solid ${tk(theme).border}`,
  boxShadow: tk(theme).shadow.card,
}));

const Grid = styled('div')({ position: 'relative', minWidth: TREE_WIDTH + 620 });

const Row = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: `${TREE_WIDTH}px minmax(0, 1fr)`,
  minHeight: 36,
  backgroundColor: tk(theme).bg.raised,
  borderTop: `1px solid ${tk(theme).divider}`,
  '&[aria-hidden]': { borderTop: 'none', backgroundColor: tk(theme).bg.sidebar },
  '&[data-project]': { fontWeight: 600, backgroundColor: tk(theme).bg.sidebar },
  '&:not([aria-hidden]):hover': { backgroundColor: tk(theme).bg.rowSelected },
  '&:focus-within': { backgroundColor: tk(theme).bg.selected },
}));

const TreeCell = styled('div', { shouldForwardProp: (prop) => prop !== 'depth' })<{ depth: number }>(({ theme, depth }) => ({
  position: 'sticky',
  left: 0,
  zIndex: 3,
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  minWidth: 0,
  padding: `0 8px 0 ${8 + (depth - 1) * 14}px`,
  backgroundColor: 'inherit',
  borderRight: `1px solid ${tk(theme).border}`,
  ...theme.typography.body2,
  fontWeight: 'inherit',
}));

const GroupLabel = styled('span')(({ theme }) => ({ ...theme.typography.caption, fontWeight: 600, color: tk(theme).text.secondary }));

const Lane = styled('div')({ position: 'relative', minWidth: 0 });

const Overlay = styled('div')({ position: 'absolute', top: 0, bottom: 0, left: TREE_WIDTH, right: 0, pointerEvents: 'none' });

const MonthLine = styled('div')(({ theme }) => ({ position: 'absolute', top: 0, bottom: 0, width: 1, zIndex: 1, backgroundColor: tk(theme).divider }));

const TodayLine = styled('div')(({ theme }) => ({
  position: 'absolute',
  top: 34,
  bottom: 0,
  width: 2,
  marginLeft: -1,
  zIndex: 2,
  backgroundColor: tk(theme).timeline.today,
  '&::before': {
    content: '""', position: 'absolute', left: -5, top: -4,
    width: 12, height: 5, borderRadius: 3, backgroundColor: tk(theme).timeline.today,
  },
}));

const MonthLabel = styled('span')(({ theme }) => ({
  position: 'absolute',
  top: 9,
  paddingLeft: 6,
  ...theme.typography.caption,
  fontWeight: 500,
  color: tk(theme).text.secondary,
  whiteSpace: 'nowrap',
}));

const BarAnchor = styled('a', { shouldForwardProp: (prop) => prop !== 'hue' && prop !== 'projected' })<{ hue: string; projected: boolean }>(
  ({ theme, hue, projected }) => ({
    position: 'absolute',
    top: 4,
    bottom: 4,
    zIndex: 1,
    minWidth: 4,
    display: 'flex',
    alignItems: 'center',
    borderRadius: 6,
    textDecoration: 'none',
    color: tk(theme).text.primary,
    '&::before': {
      content: '""', position: 'absolute', left: 0, right: 0, height: 5, borderRadius: 5,
      backgroundColor: projected ? 'transparent' : `color-mix(in srgb, ${hue} ${tk(theme).timeline.fill}, ${tk(theme).bg.raised})`,
      borderTop: projected ? `3px dashed ${hue}` : 'none', boxSizing: 'border-box',
    },
    '&[data-milestone]::after': {
      content: '""', position: 'absolute', right: 0, width: 9, height: 9, borderRadius: '50%',
      backgroundColor: hue, boxShadow: `0 0 0 2px ${tk(theme).bg.raised}`,
    },
    '&:hover': { backgroundColor: tk(theme).bg.hover },
    '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 1 },
  }),
);

const BarLink = createLink(BarAnchor);

const Fill = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: string }>(({ hue }) => ({
  position: 'absolute', height: 5, left: 0, borderRadius: 5, backgroundColor: hue,
}));

const BarText = styled('span')(({ theme }) => ({
  position: 'absolute', left: 'calc(100% + 6px)', whiteSpace: 'nowrap', ...theme.typography.caption,
  backgroundColor: tk(theme).bg.raised, padding: '0 3px', borderRadius: 4,
  '[data-inset] &': { left: 'auto', right: 14 },
}));

const TickButton = styled(ButtonBase)(({ theme }) => ({
  position: 'absolute',
  bottom: 0,
  zIndex: 2,
  minWidth: 10,
  height: 10,
  padding: '0 2px',
  transform: 'translateX(-50%)',
  borderRadius: 999,
  fontSize: '8px',
  lineHeight: '9px',
  fontWeight: 700,
  color: tk(theme).onAccent,
  backgroundColor: tk(theme).accent,
  boxShadow: `0 0 0 2px ${tk(theme).bg.raised}`,
  '&:hover, &[aria-expanded="true"]': { backgroundColor: tk(theme).accentHover },
  '&.Mui-focusVisible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 2 },
}));

const Sessions = styled('ul')({ listStyle: 'none', margin: 0, padding: 0, minWidth: 0 });

const SessionRow = styled('li')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '4px 8px',
  minWidth: 0,
  padding: '6px 0',
  borderTop: `1px solid ${tk(theme).divider}`,
  '&:first-of-type': { borderTop: 'none' },
}));

const PopoverBody = styled('div')({ padding: '6px 12px', maxWidth: 420 });

const Cards = styled('div')({ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 });

const CardsHeading = styled('h2')(({ theme }) => ({
  ...theme.typography.h3,
  margin: '8px 0 0',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
}));

const Card = styled('article', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: string }>(({ theme, hue }) => ({
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  minWidth: 0,
  padding: '10px 12px',
  borderRadius: 15,
  backgroundColor: tk(theme).bg.raised,
  boxShadow: cardShadow(theme),
  borderLeft: `3px solid ${hue}`,
  '&:focus-within': { boxShadow: cardShadow(theme, hue) },
}));

const CardLine = styled('div')({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 8px', minWidth: 0 });

const useHue = () => {
  const theme = useTheme();
  return (color: string) => tk(theme).hue[hueOf(color)];
};

type SessionTick = Pick<PlanBar['ticks'][number], 'workLogId' | 'at' | 'agentKind' | 'state' | 'host' | 'open'>;

const SessionList = ({ sessions }: { sessions: readonly SessionTick[] }) => {
  const { t } = useI18n();
  const instant = useInstant();
  return (
    <Sessions>
      {sessions.map((session) => (
        <SessionRow key={session.workLogId} aria-label={t('workLogLabel')}>
          <AgentBadge kind={session.agentKind} />
          <StateChip tone={STATE_CHIPS[session.state].tone}>{t(STATE_CHIPS[session.state].copyKey)}</StateChip>
          <Muted>{session.host}</Muted>
          <Muted>{instant(session.at)}</Muted>
          <OpenThread open={session.open} />
        </SessionRow>
      ))}
    </Sessions>
  );
};

const TickMarker = ({ group }: { group: TickGroup }) => {
  const { f } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [only, ...rest] = group.sessions;
  const label = only !== undefined && rest.length === 0
    ? f.agentTick(AGENT_LABELS[only.agentKind], only.host, only.day)
    : f.agentTickGroup(group.sessions.length, group.from, group.to);
  return (
    <>
      <TickButton
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        style={{ left: `${String(group.leftPct)}%` }}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        {rest.length === 0 ? null : group.sessions.length}
      </TickButton>
      <Popover
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        transformOrigin={{ vertical: 'top', horizontal: 'center' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': label } }}
      >
        <PopoverBody><SessionList sessions={group.sessions} /></PopoverBody>
      </Popover>
    </>
  );
};

const Ticks = ({ groups }: { groups: readonly TickGroup[] }) => (
  <>{groups.map((group) => <TickMarker key={group.key} group={group} />)}</>
);

const barStyle = (geometry: BarGeometry) => ({ left: `${String(geometry.leftPct)}%`, width: `${String(geometry.widthPct)}%` });

const Fills = ({ hue, percent, children }: { hue: string; percent: number | null; children?: ReactNode }) => (
  <>
    <Fill hue={hue} style={{ width: `${String(percent ?? 0)}%` }} />
    {children === undefined ? null : <BarText aria-hidden>{children}</BarText>}
  </>
);

const EpicGanttRow = ({ row, now }: { row: EpicRowData; now: Date }) => {
  const { t, f, locale } = useI18n();
  const hueOfColor = useHue();
  const { epic, geometry } = row;
  const hue = hueOfColor(epic.color);
  const label = [
    f.portfolioBarLabel(epic.ref, epic.name, epic.percent, formatCalendarDate(epic.span.end, now, locale)),
    ...(geometry.isProjected ? [t('portfolioProjected')] : []),
    ...(epic.blocked ? [t('epicBlocked')] : []),
  ].join(', ');
  return (
    <Row>
      <TreeCell depth={row.depth}>
        <EpicDiamond color={epic.color} />
        <Ref>{epic.ref}</Ref>
        <TextLink to="/app/epics/$epicRef" params={{ epicRef: epic.ref }} title={epic.name}>{epic.name}</TextLink>
        {epic.blocked ? <BlockedPill>{t('epicBlocked')}</BlockedPill> : null}
        {epic.percent === null ? null : <Ref style={{ marginLeft: 'auto' }}>{f.percent(epic.percent)}</Ref>}
      </TreeCell>
      <Lane>
        {geometry.visible ? (
          <BarLink
            to="/app/epics/$epicRef" params={{ epicRef: epic.ref }} aria-label={label} title={label}
            hue={hue} projected={geometry.isProjected} style={barStyle(geometry)}
            data-milestone={geometry.clippedRight ? undefined : ''}
            data-inset={geometry.leftPct + geometry.widthPct > 76 ? '' : undefined}
          >
            <Fills hue={hue} percent={epic.percent}>
              {geometry.clippedRight ? undefined : epic.targetOn === null ? formatCalendarDate(epic.span.end, now, locale) : f.epicTarget(formatCalendarDate(epic.targetOn, now, locale))}
            </Fills>
          </BarLink>
        ) : null}
        <Ticks groups={row.ticks} />
      </Lane>
    </Row>
  );
};

const UnplannedGanttRow = ({ row }: { row: UnplannedRowData }) => {
  const { t, f } = useI18n();
  const hueOfColor = useHue();
  const hue = hueOfColor(row.project.color);
  const label = `${t('portfolioUnplanned')} · ${row.project.name}`;
  return (
    <Row>
      <TreeCell depth={row.depth}>
        <Muted>{t('portfolioUnplanned')}</Muted>
        {row.bar.percent === null ? null : <Ref>{f.percent(row.bar.percent)}</Ref>}
      </TreeCell>
      <Lane>
        {row.geometry.visible ? (
          <BarLink to="/app/tasks" search={{ project: row.project.id }} aria-label={label} hue={hue} projected={row.geometry.isProjected} style={barStyle(row.geometry)}>
            <Fills hue={hue} percent={row.bar.percent} />
          </BarLink>
        ) : null}
        <Ticks groups={row.ticks} />
      </Lane>
    </Row>
  );
};

const GroupLink = ({ project }: { project: GroupProject }) => (
  <TextLink to="/app/tasks" search={{ project: project.id }}>{project.name}</TextLink>
);

const ProjectGanttRow = ({ node }: { node: OverviewNode }) => (
  <Row data-project>
    <TreeCell depth={node.depth}>
      <ProjectMark node={node} />
      <TextLink to="/app/tasks" search={{ project: node.id }}>{node.name}</TextLink>
    </TreeCell>
    <Lane />
  </Row>
);

const useMonthLabel = (columns: readonly MonthColumn[]) => {
  const { locale } = useI18n();
  const month = new Intl.DateTimeFormat(intlLocale(locale), { month: 'short', timeZone: 'UTC' });
  const monthYear = new Intl.DateTimeFormat(intlLocale(locale), { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const sparse = columns.length > 13;
  return (column: MonthColumn, index: number): string | null => {
    const date = new Date(`${column.start}T00:00:00Z`);
    if (sparse) return column.month === 1 ? String(column.year) : null;
    return index === 0 || column.month === 1 ? monthYear.format(date) : month.format(date);
  };
};

const Gantt = ({ rows, range, today, now }: { rows: readonly GanttRow[]; range: GanttWindow; today: string; now: Date }) => {
  const { t } = useI18n();
  const columns = monthColumns(range);
  const monthLabel = useMonthLabel(columns);
  const todayAt = todayPct(range, today);
  return (
    <>
      <Chart>
        <Grid>
          <Overlay aria-hidden>
            {columns.map((column) => <MonthLine key={column.key} style={{ left: `${String(column.leftPct)}%` }} />)}
            {todayAt === null ? null : <TodayLine title={t('today')} style={{ left: `${String(todayAt)}%` }} />}
          </Overlay>
          <Row aria-hidden>
            <TreeCell depth={1}>{t('projectsAndEpics')}</TreeCell>
            <Lane>
              {columns.map((column, index) => {
                const text = monthLabel(column, index);
                return text === null ? null : <MonthLabel key={column.key} style={{ left: `${String(column.leftPct)}%` }}>{text}</MonthLabel>;
              })}
            </Lane>
          </Row>
          {rows.map((row) => {
            switch (row.kind) {
              case 'project': return <ProjectGanttRow key={row.key} node={row.node} />;
              case 'epic': return <EpicGanttRow key={row.key} row={row} now={now} />;
              case 'unplanned': return <UnplannedGanttRow key={row.key} row={row} />;
              case 'group': return (
                <Row key={row.key}>
                  <TreeCell depth={1}><GroupLabel>{row.project === null ? t('overviewUnassignedEpics') : <GroupLink project={row.project} />}</GroupLabel></TreeCell>
                  <Lane />
                </Row>
              );
            }
          })}
        </Grid>
      </Chart>
      <Legend>
        {todayAt === null ? null : <span data-today>{t('today')}</span>}
        <span>{t('portfolioDone')}</span>
        <span data-plan>{t('portfolioPlan')}</span>
        <span data-end>{t('epicTargetOn')}</span>
        <span data-projected>{t('portfolioProjected')}</span>
      </Legend>
    </>
  );
};

const SessionLine = ({ bar }: { bar: PlanBar }) => {
  const { f } = useI18n();
  const sessions = latestSessions(bar.ticks);
  return sessions.length === 0 ? null : (
    <>
      <CardLine><Muted>{f.workLogCount(sessions.length)}</Muted></CardLine>
      <SessionList sessions={sessions} />
    </>
  );
};

const SpanLine = ({ bar, now, children }: { bar: PlanBar; now: Date; children?: ReactNode }) => {
  const { t, f, locale } = useI18n();
  return (
    <CardLine>
      <Muted>{f.dateSpan(formatCalendarDate(bar.span.start, now, locale), formatCalendarDate(bar.span.end, now, locale))}</Muted>
      {bar.span.endSource === 'projected' ? <Muted>{`(${t('portfolioProjected')})`}</Muted> : null}
      {children}
    </CardLine>
  );
};

const PortfolioCards = ({ rows, now }: { rows: readonly GanttRow[]; now: Date }) => {
  const { t } = useI18n();
  const hueOfColor = useHue();
  return (
    <Cards>
      {rows.map((row) => {
        switch (row.kind) {
          case 'project': return (
            <CardsHeading key={row.key}>
              <ProjectMark node={row.node} />
              <TextLink to="/app/tasks" search={{ project: row.node.id }}>{row.node.name}</TextLink>
            </CardsHeading>
          );
          case 'group': return (
            <CardsHeading key={row.key}>
              {row.project === null ? t('overviewUnassignedEpics') : (
                <>
                  <Dot hue={row.project.color} aria-hidden />
                  <GroupLink project={row.project} />
                </>
              )}
            </CardsHeading>
          );
          case 'epic': return (
            <Card key={row.key} hue={hueOfColor(row.epic.color)} aria-label={`${row.epic.ref} ${row.epic.name}`}>
              <CardLine>
                <EpicDiamond color={row.epic.color} />
                <Ref>{row.epic.ref}</Ref>
                <TextLink to="/app/epics/$epicRef" params={{ epicRef: row.epic.ref }}>{row.epic.name}</TextLink>
              </CardLine>
              <SpanLine bar={row.epic} now={now}>{row.epic.blocked ? <BlockedPill>{t('epicBlocked')}</BlockedPill> : null}</SpanLine>
              <EpicProgress progress={row.epic.progress} color={row.epic.color} />
              <SessionLine bar={row.epic} />
            </Card>
          );
          case 'unplanned': return (
            <Card key={row.key} hue={hueOfColor(row.project.color)} aria-label={`${t('portfolioUnplanned')} · ${row.project.name}`}>
              <CardLine><Muted>{t('portfolioUnplanned')}</Muted></CardLine>
              <SpanLine bar={row.bar} now={now} />
              <EpicProgress progress={row.bar.progress} color={row.project.color} />
              <SessionLine bar={row.bar} />
            </Card>
          );
        }
      })}
    </Cards>
  );
};

export const PortfolioPage = () => {
  const { t } = useI18n();
  const [range, setRange] = useState<GanttWindow>(() => defaultWindow(localDate(new Date())));
  const [includeClosed, setIncludeClosed] = useState(false);
  const portfolio = useQuery(actions.portfolio({ from: range.from, to: range.to, includeClosed: includeClosed ? 'true' : 'false' }));
  const projects = useQuery(actions.projects);
  const now = useMinuteClock(portfolio.dataUpdatedAt === 0 ? Date.now() : portfolio.dataUpdatedAt);
  const desktop = useMediaQuery('(min-width: 768px)', { noSsr: true });
  const today = portfolio.data?.today ?? localDate(now);
  const projectRows = projects.data?.items ?? [];
  const roots = buildHierarchy({ projects: projectRows, portfolio: portfolio.data });
  const rows = portfolio.data === undefined ? [] : ganttRows(roots, outsideGroups({ projects: projectRows, portfolio: portfolio.data }), range, portfolio.data.timezone);
  const hasBars = rows.some((row) => row.kind === 'epic' || row.kind === 'unplanned');
  const failed = portfolio.error ?? projects.error;
  const firstYear = range.from.slice(0, 4);
  const lastYear = range.to.slice(0, 4);

  return (
    <PageColumn
      wide
      overline={<EditorialDate now={now} />}
      title={<>{t('portfolio')} <Year>{firstYear === lastYear ? firstYear : `${firstYear}–${lastYear}`}</Year></>}
      actions={<ActionLink to="/app/overview"><LayoutDashboard size={15} aria-hidden />{t('overview')}</ActionLink>}
    >
      {portfolio.data === undefined || projects.data === undefined ? null : <Milestones rows={rows} range={range} />}
      <Toolbar role="toolbar" aria-label={t('portfolioWindow')}>
        <Presets>
          {WINDOW_PRESETS.map((preset) => (
            <Button
              key={preset}
              size="small"
              variant="text"
              aria-pressed={range.preset === preset}
              onClick={() => setRange(defaultWindow(today, preset))}
            >
              {t(PRESET_COPY[preset])}
            </Button>
          ))}
        </Presets>
        <Group>
          <IconButton size="small" aria-label={t('windowPrevious')} onClick={() => setRange(shiftWindow(range, -1))}><ChevronLeft size={16} aria-hidden /></IconButton>
          <Button size="small" variant="text" onClick={() => setRange(defaultWindow(today, range.preset === 'custom' ? 'year' : range.preset))}>{t('today')}</Button>
          <IconButton size="small" aria-label={t('windowNext')} onClick={() => setRange(shiftWindow(range, 1))}><ChevronRight size={16} aria-hidden /></IconButton>
        </Group>
        <Group>
          <DateField label={t('windowFrom')} value={range.from} onCommit={(from) => { if (from !== null) setRange(customWindow(from, range.to)); }} />
          <DateField label={t('windowTo')} value={range.to} onCommit={(to) => { if (to !== null) setRange(customWindow(range.from, to)); }} />
        </Group>
        <FormControlLabel
          control={<Switch size="small" checked={includeClosed} onChange={(event) => setIncludeClosed(event.target.checked)} />}
          label={t('includeClosed')}
        />
      </Toolbar>
      {portfolio.isPending || projects.isPending ? <LoadingLine>{t('portfolioLoading')}</LoadingLine> : null}
      {failed === null ? null : <Alert severity="error">{t(errorMessage(failed))}</Alert>}
      {portfolio.data === undefined || projects.data === undefined ? null : hasBars ? (
        desktop ? <Gantt rows={rows} range={range} today={today} now={now} /> : <PortfolioCards rows={rows} now={now} />
      ) : (
        <EmptyState icon={ChartGantt}>{t('portfolioEmpty')}</EmptyState>
      )}
    </PageColumn>
  );
};
