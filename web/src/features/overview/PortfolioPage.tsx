import { useState, type ReactNode } from 'react';
import { Alert, Button, FormControlLabel, IconButton, Switch, useMediaQuery } from '@mui/material';
import { styled, useTheme } from '@mui/material/styles';
import { useQuery } from '@tanstack/react-query';
import { createLink } from '@tanstack/react-router';
import { ChartGantt, ChevronLeft, ChevronRight, LayoutDashboard } from 'lucide-react';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { DateField } from '../../components/ui/DateField.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { EpicProgress } from '../../components/ui/EpicProgress.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { useMinuteClock } from '../../components/ui/useMinuteClock.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { intlLocale } from '../../lib/copy.js';
import { formatCalendarDate, localDate } from '../../lib/due.js';
import { tk } from '../../theme/taskoid-theme.js';
import { hueOf } from '../../theme/taskoid-tokens.js';
import {
  buildHierarchy, customWindow, defaultWindow, ganttRows, isWebUrl, monthColumns, shiftWindow, todayPct, WINDOW_PRESETS,
  type BarGeometry, type GanttRow, type GanttWindow, type MonthColumn, type OverviewNode, type PlanBar, type TickMark,
} from './core/index.js';
import { ActionLink, AGENT_LABELS, BlockedPill, Dot, EpicDiamond, Muted, OpenThread, Ref, TextLink } from './parts.js';

const TREE_WIDTH = 260;
const PRESET_COPY = { quarter: 'presetQuarter', halfYear: 'presetHalfYear', year: 'presetYear' } as const;

type EpicRowData = Extract<GanttRow, { kind: 'epic' }>;
type UnplannedRowData = Extract<GanttRow, { kind: 'unplanned' }>;

const Toolbar = styled('div')({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 16px', marginBottom: 16 });

const Group = styled('div')({ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 4 });

const Chart = styled('div')(({ theme }) => ({
  overflowX: 'auto',
  borderRadius: 10,
  backgroundColor: tk(theme).bg.raised,
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
}));

const Grid = styled('div')({ position: 'relative', minWidth: TREE_WIDTH + 640 });

const Row = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: `${TREE_WIDTH}px minmax(0, 1fr)`,
  minHeight: 36,
  borderTop: `1px solid ${tk(theme).divider}`,
  '&:first-of-type': { borderTop: 'none' },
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
  backgroundColor: tk(theme).bg.raised,
  borderRight: `1px solid ${tk(theme).divider}`,
  ...theme.typography.body2,
}));

const GroupLabel = styled('span')(({ theme }) => ({ ...theme.typography.caption, fontWeight: 600, color: tk(theme).text.secondary }));

const Lane = styled('div')({ position: 'relative', minWidth: 0 });

const Overlay = styled('div')({ position: 'absolute', top: 0, bottom: 0, left: TREE_WIDTH, right: 0, pointerEvents: 'none' });

const MonthLine = styled('div')(({ theme }) => ({ position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: tk(theme).divider }));

const TodayLine = styled('div')(({ theme }) => ({ position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, zIndex: 2, backgroundColor: tk(theme).due.today }));

const MonthLabel = styled('span')(({ theme }) => ({
  position: 'absolute',
  top: 9,
  paddingLeft: 6,
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
  whiteSpace: 'nowrap',
}));

const BarAnchor = styled('a', { shouldForwardProp: (prop) => prop !== 'hue' && prop !== 'projected' })<{ hue: string; projected: boolean }>(
  ({ theme, hue, projected }) => ({
    position: 'absolute',
    top: 6,
    bottom: 6,
    zIndex: 1,
    minWidth: 6,
    display: 'flex',
    alignItems: 'center',
    overflow: 'hidden',
    borderRadius: 5,
    textDecoration: 'none',
    color: tk(theme).text.primary,
    backgroundColor: `color-mix(in srgb, ${hue} 22%, transparent)`,
    outline: projected ? `1px dashed ${hue}` : 'none',
    outlineOffset: -1,
    '&:hover': { backgroundColor: `color-mix(in srgb, ${hue} 34%, transparent)` },
    '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 1 },
  }),
);

const BarLink = createLink(BarAnchor);

const Fill = styled('span')({ position: 'absolute', top: 0, bottom: 0, left: 0, opacity: 0.5 });

const BarText = styled('span')(({ theme }) => ({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '0 8px',
  ...theme.typography.caption,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
}));

const TickDot = styled('span')(({ theme }) => ({
  position: 'absolute',
  bottom: 1,
  zIndex: 2,
  width: 7,
  height: 7,
  marginLeft: -3.5,
  borderRadius: '50%',
  backgroundColor: tk(theme).accent,
  boxShadow: `0 0 0 1.5px ${tk(theme).bg.raised}`,
}));

const TickAnchor = TickDot.withComponent('a');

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
  borderRadius: 10,
  backgroundColor: tk(theme).bg.raised,
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
  borderLeft: `4px solid ${hue}`,
}));

const CardLine = styled('div')({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 8px', minWidth: 0 });

const useHue = () => {
  const theme = useTheme();
  return (color: string) => tk(theme).hue[hueOf(color)];
};

const Tick = ({ mark }: { mark: TickMark }) => {
  const { f } = useI18n();
  const label = f.agentTick(AGENT_LABELS[mark.agentKind], mark.host, mark.day);
  const style = { left: `${String(mark.leftPct)}%` };
  return mark.open.kind === 'url' && isWebUrl(mark.open.url)
    ? <TickAnchor href={mark.open.url} target="_blank" rel="noopener noreferrer" aria-label={label} title={label} style={style} />
    : <TickDot role="img" aria-label={label} title={label} style={style} />;
};

const Ticks = ({ marks }: { marks: readonly TickMark[] }) => (
  <>{marks.map((mark, index) => <Tick key={`${mark.workLogId}:${String(index)}`} mark={mark} />)}</>
);

const barStyle = (geometry: BarGeometry) => ({ left: `${String(geometry.leftPct)}%`, width: `${String(geometry.widthPct)}%` });

const Fills = ({ hue, percent, children }: { hue: string; percent: number | null; children: ReactNode }) => (
  <>
    <Fill style={{ width: `${String(percent ?? 0)}%`, backgroundColor: hue }} />
    <BarText aria-hidden>{children}</BarText>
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
        <TextLink to="/app/epics/$epicRef" params={{ epicRef: epic.ref }}>{epic.name}</TextLink>
      </TreeCell>
      <Lane>
        {geometry.visible ? (
          <BarLink to="/app/epics/$epicRef" params={{ epicRef: epic.ref }} aria-label={label} hue={hue} projected={geometry.isProjected} style={barStyle(geometry)}>
            <Fills hue={hue} percent={epic.percent}>
              <span>{epic.ref}</span>
              <span>{epic.name}</span>
              {epic.percent === null ? null : <span>{f.percent(epic.percent)}</span>}
              {epic.targetOn === null ? null : <span>{f.epicTarget(formatCalendarDate(epic.targetOn, now, locale))}</span>}
              {epic.blocked ? <BlockedPill>{t('epicBlocked')}</BlockedPill> : null}
            </Fills>
          </BarLink>
        ) : null}
        <Ticks marks={row.ticks} />
      </Lane>
    </Row>
  );
};

const UnplannedGanttRow = ({ row }: { row: UnplannedRowData }) => {
  const { t, f } = useI18n();
  const hueOfColor = useHue();
  const hue = hueOfColor(row.node.color);
  const label = `${t('portfolioUnplanned')} · ${row.node.name}`;
  return (
    <Row>
      <TreeCell depth={row.depth}><Muted>{t('portfolioUnplanned')}</Muted></TreeCell>
      <Lane>
        {row.geometry.visible ? (
          <BarLink to="/app/tasks" search={{ project: row.node.id }} aria-label={label} hue={hue} projected={row.geometry.isProjected} style={barStyle(row.geometry)}>
            <Fills hue={hue} percent={row.bar.percent}>
              {row.bar.percent === null ? null : <span>{f.percent(row.bar.percent)}</span>}
            </Fills>
          </BarLink>
        ) : null}
        <Ticks marks={row.ticks} />
      </Lane>
    </Row>
  );
};

const ProjectGanttRow = ({ node }: { node: OverviewNode }) => (
  <Row>
    <TreeCell depth={node.depth}>
      <Dot hue={node.color} aria-hidden />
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
    <Chart>
      <Grid>
        <Overlay aria-hidden>
          {columns.map((column) => <MonthLine key={column.key} style={{ left: `${String(column.leftPct)}%` }} />)}
          {todayAt === null ? null : <TodayLine title={t('today')} style={{ left: `${String(todayAt)}%` }} />}
        </Overlay>
        <Row aria-hidden>
          <TreeCell depth={1} />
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
            case 'unassigned': return (
              <Row key={row.key}>
                <TreeCell depth={1}><GroupLabel>{t('overviewUnassignedEpics')}</GroupLabel></TreeCell>
                <Lane />
              </Row>
            );
          }
        })}
      </Grid>
    </Chart>
  );
};

const latestOpen = (bar: PlanBar) => bar.ticks.reduce<PlanBar['ticks'][number] | null>((latest, tick) => (latest === null || tick.at > latest.at ? tick : latest), null)?.open ?? null;

const SessionLine = ({ bar }: { bar: PlanBar }) => {
  const { f } = useI18n();
  const sessions = new Set(bar.ticks.map((tick) => tick.workLogId)).size;
  const open = latestOpen(bar);
  return sessions === 0 ? null : (
    <CardLine>
      <Muted>{f.workLogCount(sessions)}</Muted>
      {open === null ? null : <OpenThread open={open} />}
    </CardLine>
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
              <Dot hue={row.node.color} aria-hidden />
              <TextLink to="/app/tasks" search={{ project: row.node.id }}>{row.node.name}</TextLink>
            </CardsHeading>
          );
          case 'unassigned': return <CardsHeading key={row.key}>{t('overviewUnassignedEpics')}</CardsHeading>;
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
            <Card key={row.key} hue={hueOfColor(row.node.color)} aria-label={`${t('portfolioUnplanned')} · ${row.node.name}`}>
              <CardLine><Muted>{t('portfolioUnplanned')}</Muted></CardLine>
              <SpanLine bar={row.bar} now={now} />
              <EpicProgress progress={row.bar.progress} color={row.node.color} />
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
  const now = useMinuteClock(portfolio.dataUpdatedAt);
  const desktop = useMediaQuery('(min-width: 768px)', { noSsr: true });
  const today = portfolio.data?.today ?? localDate(now);
  const roots = buildHierarchy({ projects: projects.data?.items ?? [], portfolio: portfolio.data });
  const rows = portfolio.data === undefined ? [] : ganttRows(roots, portfolio.data.unassignedEpics, range, portfolio.data.timezone);
  const hasBars = rows.some((row) => row.kind === 'epic' || row.kind === 'unplanned');
  const failed = portfolio.error ?? projects.error;

  return (
    <PageColumn
      wide
      title={t('portfolio')}
      actions={<ActionLink to="/app/overview"><LayoutDashboard size={15} aria-hidden />{t('overview')}</ActionLink>}
    >
      <Toolbar role="toolbar" aria-label={t('portfolioWindow')}>
        <Group>
          {WINDOW_PRESETS.map((preset) => (
            <Button
              key={preset}
              size="small"
              variant={range.preset === preset ? 'contained' : 'text'}
              aria-pressed={range.preset === preset}
              onClick={() => setRange(defaultWindow(today, preset))}
            >
              {t(PRESET_COPY[preset])}
            </Button>
          ))}
        </Group>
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
