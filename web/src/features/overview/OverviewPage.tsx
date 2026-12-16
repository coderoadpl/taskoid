import { useId, useState, type ReactNode } from 'react';
import { Alert, Button, IconButton } from '@mui/material';
import { styled } from '@mui/material/styles';
import { useQuery } from '@tanstack/react-query';
import { ChartGantt, ChevronDown, ChevronRight, FolderTree, Pencil, Plus } from 'lucide-react';

import type { Overview } from '@taskoid/contract';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { EpicProgress } from '../../components/ui/EpicProgress.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { useProjectDialog } from '../../components/ui/project-dialog-context.js';
import { useTaskInspector } from '../../components/ui/task-inspector-context.js';
import { useMinuteClock } from '../../components/ui/useMinuteClock.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { formatCalendarDate, localDate } from '../../lib/due.js';
import type { Message } from '../../lib/copy.js';
import { cardShadow, tk } from '../../theme/taskoid-theme.js';
import { hueOf } from '../../theme/taskoid-tokens.js';
import {
  attentionRows, buildHierarchy, epicsOutsidePortfolio, outsideGroups, overviewKpis, overviewWindow,
  type EpicBar, type EpicGroup, type EpicSummary, type OverviewKpis, type OverviewNode,
} from './core/index.js';
import { PillarStrip } from './PillarStrip.js';
import { ActionLink, AgentBadge, EditorialDate, BlockedPill, Dot, EpicDiamond, Muted, OpenThread, Ref, STATE_CHIPS, StateChip, TextLink, useInstant } from './parts.js';

const Kpis = styled('ul')({
  display: 'flex', flexWrap: 'wrap', listStyle: 'none', margin: '0 0 0 auto', padding: 0, rowGap: 10,
  '@container (max-width: 1030px)': { order: 1, width: '100%', marginTop: 6 },
  '@container (max-width: 620px)': { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
});

type KpiTone = 'warn' | 'none';

const KpiCard = styled('li', { shouldForwardProp: (prop) => prop !== 'tone' })<{ tone: KpiTone }>(({ theme, tone }) => ({
  minWidth: 0,
  padding: '0 13px',
  borderLeft: `1px solid ${tk(theme).border}`,
  display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', alignItems: 'center', columnGap: 6,
  '& strong': {
    fontFamily: theme.typography.h1.fontFamily, fontSize: '28px', lineHeight: '32px', fontWeight: 500,
    color: tone === 'warn' ? tk(theme).warn.text : tk(theme).text.primary,
  },
  '@container (max-width: 620px)': {
    padding: '0 7px', display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
    '& strong': { order: -1 },
  },
}));

const KpiLabel = styled('span')(({ theme }) => ({
  ...theme.typography.caption,
  gridColumn: '1 / -1', gridRow: 2, alignSelf: 'start',
  fontWeight: 500, color: tk(theme).text.secondary,
}));

const Columns = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: 20,
  alignItems: 'start',
  '@container (min-width: 850px)': { gridTemplateColumns: 'minmax(0, 1fr) minmax(300px, 28%)' },
});

const Stack = styled('div')({ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 });

const Card = styled('section', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue?: string }>(({ theme, hue }) => ({
  minWidth: 0,
  padding: '15px 17px',
  borderRadius: 14,
  backgroundColor: tk(theme).bg.raised,
  boxShadow: cardShadow(theme),
  ...(hue === undefined ? {} : { borderLeft: `3px solid ${tk(theme).hue[hueOf(hue)]}` }),
}));

const CardHead = styled('div')({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, minWidth: 0 });

const CardTitle = styled('h2')(({ theme }) => ({
  ...theme.typography.h2,
  fontSize: 20,
  margin: 0,
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  minWidth: 0,
  flex: '1 1 160px',
}));

const Badges = styled('div')({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px', minWidth: 0 });

const Tools = styled('div')({ display: 'flex', alignItems: 'center', gap: 2, marginLeft: 'auto' });

const List = styled('ul')({ listStyle: 'none', margin: 0, padding: 0 });

const NodeItem = styled('li', { shouldForwardProp: (prop) => prop !== 'indent' })<{ indent: number }>(({ theme, indent }) => ({
  marginLeft: indent * 16,
  paddingTop: 8,
  borderTop: `1px solid ${tk(theme).divider}`,
  marginTop: 8,
}));

const Line = styled('div')({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px', minWidth: 0, minHeight: 28 });

const Lead = styled('div')({ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 180px' });

const ProjectLead = styled(Lead)({ fontWeight: 600 });

const EpicItem = styled('li', { shouldForwardProp: (prop) => prop !== 'indent' })<{ indent: number }>(({ indent }) => ({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '4px 10px',
  marginLeft: indent * 16,
  padding: '6px 0',
  minWidth: 0,
  fontSize: '13px',
  '& > :last-child': { flex: '0 1 220px', minWidth: 160 },
}));

const SideTitle = styled('h2')(({ theme }) => ({
  ...theme.typography.h2,
  fontSize: 20,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  margin: '0 0 6px',
  '&[data-tone]::before': {
    content: '""', width: 3, height: 14, borderRadius: 2, backgroundColor: tk(theme).accent,
  },
  '&[data-tone="attention"]::before': { backgroundColor: tk(theme).warn.line },
}));

const AttentionButton = styled('button')(({ theme }) => ({
  all: 'unset',
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '4px 8px',
  width: '100%',
  minHeight: 36,
  padding: '8px 4px',
  borderRadius: 6,
  cursor: 'pointer',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
}));

const Title = styled('span')(({ theme }) => ({
  ...theme.typography.body2,
  color: tk(theme).text.primary,
  minWidth: 0,
  flex: '1 1 140px',
  overflowWrap: 'anywhere',
}));

const SessionTitle = styled('span')(({ theme }) => ({
  ...theme.typography.body2,
  fontWeight: 500,
  color: tk(theme).text.primary,
  minWidth: 0,
  overflowWrap: 'anywhere',
}));

const SessionItem = styled('li')(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  padding: '8px 0',
  borderTop: `1px solid ${tk(theme).divider}`,
  '&:first-of-type': { borderTop: 'none' },
}));

const KPI_ITEMS: readonly { readonly key: Message; readonly tone: KpiTone; readonly value: (kpis: OverviewKpis) => number; readonly sub?: (kpis: OverviewKpis, f: ReturnType<typeof useI18n>['f']) => string }[] = [
  { key: 'kpiProjects', tone: 'none', value: (kpis) => kpis.projects },
  { key: 'kpiOpenTasks', tone: 'none', value: (kpis) => kpis.openTasks, sub: (kpis, f) => f.startedCount(kpis.startedTasks) },
  { key: 'epics', tone: 'none', value: (kpis) => kpis.openEpics, sub: (kpis, f) => f.averagePercent(kpis.epicAveragePercent) },
  { key: 'kpiBlocked', tone: 'warn', value: (kpis) => kpis.blocked },
  { key: 'kpiNeedsDecision', tone: 'warn', value: (kpis) => kpis.needsDecision },
  { key: 'kpiActiveAgents', tone: 'none', value: (kpis) => kpis.activeAgents },
];

const KpiStrip = ({ kpis, sessions }: { kpis: OverviewKpis; sessions: boolean }) => {
  const { t, f } = useI18n();
  return (
    <Kpis aria-label={t('overviewSummary')}>
      {KPI_ITEMS.filter((item) => sessions || item.key !== 'kpiActiveAgents').map((item) => {
        const value = item.value(kpis);
        return (
          <KpiCard key={item.key} tone={value > 0 ? item.tone : 'none'}>
            <KpiLabel>{t(item.key)}</KpiLabel>
            <strong>{value}</strong>
            {item.sub === undefined ? null : <Muted>{item.sub(kpis, f)}</Muted>}
          </KpiCard>
        );
      })}
    </Kpis>
  );
};

type EpicLineData = Pick<EpicBar, 'id' | 'ref' | 'name' | 'color' | 'targetOn' | 'blocked' | 'progress'>;

const summaryLine = ({ id, ref, name, progress }: EpicSummary): EpicLineData => ({ id, ref, name, progress, color: 'gray', targetOn: null, blocked: false });

const EpicLine = ({ epic, indent, now }: { epic: EpicLineData; indent: number; now: Date }) => {
  const { t, f, locale } = useI18n();
  return (
    <EpicItem indent={indent}>
      <Lead>
        <EpicDiamond color={epic.color} />
        <Ref>{epic.ref}</Ref>
        <TextLink to="/app/epics/$epicRef" params={{ epicRef: epic.ref }}>{epic.name}</TextLink>
      </Lead>
      {epic.targetOn === null ? null : <Muted>{f.epicTarget(formatCalendarDate(epic.targetOn, now, locale))}</Muted>}
      {epic.blocked ? <BlockedPill>{t('epicBlocked')}</BlockedPill> : null}
      <EpicProgress progress={epic.progress} color={epic.color} />
    </EpicItem>
  );
};

const NodeBadges = ({ node, now, rollup }: { node: OverviewNode; now: Date; rollup: boolean }) => {
  const { f, locale } = useI18n();
  const due = rollup ? node.subtreeNextDueOn : node.nextDueOn;
  const epics = rollup ? node.subtreeEpicCount : node.epics.length;
  return (
    <Badges>
      <Muted>{f.openCount(rollup ? node.totalOpenCount : node.openCount)}</Muted>
      <Muted>{f.startedCount(rollup ? node.totalStartedCount : node.startedCount)}</Muted>
      {epics === 0 ? null : <Muted>{rollup ? `${f.epicCount(epics)} · ${f.averagePercent(node.subtreeAveragePercent)}` : f.epicCount(epics)}</Muted>}
      {due === null ? null : <Muted>{f.nextDue(formatCalendarDate(due, now, locale))}</Muted>}
    </Badges>
  );
};

const SubprojectTree = ({ nodes, now }: { nodes: readonly OverviewNode[]; now: Date }) => (
  <List>
    {nodes.map((node) => (
      <NodeItem key={node.id} indent={node.depth - 2}>
        <Line>
          <ProjectLead>
            <Dot hue={node.color} aria-hidden />
            <TextLink to="/app/tasks" search={{ project: node.id }}>{node.name}</TextLink>
          </ProjectLead>
          <NodeBadges node={node} now={now} rollup={false} />
        </Line>
        {node.epics.length === 0 ? null : <List>{node.epics.map((epic) => <EpicLine key={epic.id} epic={epic} indent={1} now={now} />)}</List>}
        {node.children.length === 0 ? null : <SubprojectTree nodes={node.children} now={now} />}
      </NodeItem>
    ))}
  </List>
);

const PillarCard = ({ node, now }: { node: OverviewNode; now: Date }) => {
  const { t, f } = useI18n();
  const dialog = useProjectDialog();
  const [collapsed, setCollapsed] = useState(false);
  const can = dialog?.capabilities(node.id);
  const hasBody = node.epics.length > 0 || node.children.length > 0;
  return (
    <Card hue={node.color} aria-label={node.name}>
      <CardHead>
        <CardTitle>
          {hasBody ? (
            <IconButton size="small" aria-expanded={!collapsed} aria-label={collapsed ? f.expand(node.name) : f.collapse(node.name)} onClick={() => setCollapsed(!collapsed)}>
              {collapsed ? <ChevronRight size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
            </IconButton>
          ) : null}
          <TextLink to="/app/tasks" search={{ project: node.id }}>{node.name}</TextLink>
        </CardTitle>
        <Tools>
          {dialog !== null && can?.canAddSubproject === true && node.depth < 3 ? (
            <Button size="small" variant="text" startIcon={<Plus size={14} aria-hidden />} aria-label={f.addSubprojectTo(node.name)} onClick={() => dialog.create(node.id)}>
              {t('newSubproject')}
            </Button>
          ) : null}
          {dialog !== null && can?.canEdit === true ? (
            <IconButton size="small" aria-label={f.editProjectNamed(node.name)} onClick={() => dialog.edit(node.id)}>
              <Pencil size={14} aria-hidden />
            </IconButton>
          ) : null}
        </Tools>
      </CardHead>
      <NodeBadges node={node} now={now} rollup />
      {collapsed ? null : (
        <>
          {node.epics.length === 0 ? null : <List>{node.epics.map((epic) => <EpicLine key={epic.id} epic={epic} indent={0} now={now} />)}</List>}
          {node.children.length === 0 ? null : <SubprojectTree nodes={node.children} now={now} />}
        </>
      )}
    </Card>
  );
};

const REASONS = { agentQuestion: 'reasonAgentQuestion', agentReview: 'reasonAgentReview' } as const;

const AttentionCard = ({ overview }: { overview: Overview }) => {
  const { t } = useI18n();
  const inspector = useTaskInspector();
  const rows = attentionRows(overview);
  return (
    <Card aria-labelledby="overview-attention">
      <SideTitle id="overview-attention" data-tone={rows.length > 0 ? 'attention' : undefined}>{t('overviewAttention')}</SideTitle>
      {rows.length === 0 ? <Muted>{t('overviewNothingNeedsYou')}</Muted> : (
        <List>
          {rows.map((row) => (
            <li key={row.id}>
              <AttentionButton type="button" onClick={(event) => inspector?.open(row.ref, event.currentTarget)}>
                <Ref>{row.ref}</Ref>
                <Title>{row.title}</Title>
                {row.reasons.map((reason) => <StateChip key={reason} tone="attention">{t(REASONS[reason])}</StateChip>)}
                {row.blocked ? <BlockedPill>{t('kpiBlocked')}</BlockedPill> : null}
              </AttentionButton>
            </li>
          ))}
        </List>
      )}
    </Card>
  );
};

const EpicListCard = ({ title, epics, now }: { title: ReactNode; epics: readonly EpicLineData[]; now: Date }) => {
  const id = useId();
  return (
    <Card aria-labelledby={id}>
      <SideTitle id={id}>{title}</SideTitle>
      <List>{epics.map((epic) => <EpicLine key={epic.id} epic={epic} indent={0} now={now} />)}</List>
    </Card>
  );
};

const GroupCard = ({ group, now }: { group: EpicGroup; now: Date }) => {
  const { t } = useI18n();
  return group.epics.length === 0 ? null : (
    <EpicListCard
      title={group.project === null ? t('overviewUnassignedEpics') : <TextLink to="/app/tasks" search={{ project: group.project.id }}>{group.project.name}</TextLink>}
      epics={group.epics}
      now={now}
    />
  );
};

const SessionsCard = ({ overview, projectNames }: { overview: Overview; projectNames: ReadonlyMap<string, string> }) => {
  const { t } = useI18n();
  const instant = useInstant();
  const activeIds = new Set(overview.activeWorkLogs.map((log) => log.id));
  const unrouted = overview.unroutedWorkLogs.filter((log) => !activeIds.has(log.id));
  return (
    <Card aria-label={t('overviewAgentSessions')}>
      <SideTitle data-tone="sessions">{t('overviewAgentSessions')}</SideTitle>
      <List>
        {overview.activeWorkLogs.map((log) => (
          <SessionItem key={log.id} aria-label={t('workLogLabel')}>
            <Line>
              <AgentBadge kind={log.agentKind} />
              <StateChip tone={STATE_CHIPS.active.tone}>{t(STATE_CHIPS.active.copyKey)}</StateChip>
              <Muted>{log.host}</Muted>
            </Line>
            {log.projectId === null ? null : <SessionTitle>{projectNames.get(log.projectId) ?? ''}</SessionTitle>}
            <Line>
              <Muted>{`${t('workLogLastActivity')} ${instant(log.lastActivityAt)}`}</Muted>
              <OpenThread open={log.open} />
            </Line>
          </SessionItem>
        ))}
        {unrouted.map((log) => {
          const chip = STATE_CHIPS[log.displayState];
          return (
            <SessionItem key={log.id} aria-label={t('workLogLabel')}>
              <Line>
                <AgentBadge kind={log.agentKind} />
                <StateChip tone={chip.tone}>{t(chip.copyKey)}</StateChip>
                <Muted>{log.host}</Muted>
                <Muted>{t('overviewUnrouted')}</Muted>
              </Line>
              {log.title === null ? null : <SessionTitle>{log.title}</SessionTitle>}
              <Line>
                <Muted>{`${t('workLogLastActivity')} ${instant(log.lastActivityAt)}`}</Muted>
                <OpenThread open={log.open} />
              </Line>
            </SessionItem>
          );
        })}
      </List>
    </Card>
  );
};

export const OverviewPage = () => {
  const { t } = useI18n();
  const dialog = useProjectDialog();
  const overview = useQuery(actions.overview);
  const projects = useQuery(actions.projects);
  const [span] = useState(() => overviewWindow(localDate(new Date())));
  const portfolio = useQuery(actions.portfolio(span));
  const now = useMinuteClock(overview.dataUpdatedAt || Date.now());
  const rows = projects.data?.items ?? [];
  const roots = buildHierarchy({ projects: rows, overview: overview.data, portfolio: portfolio.data });
  const projectNames = new Map(rows.map((project) => [project.id, project.name]));
  const groups = outsideGroups({ projects: rows, portfolio: portfolio.data });
  const missing = overview.data === undefined || portfolio.isPending ? [] : epicsOutsidePortfolio(overview.data, portfolio.data);
  const failed = overview.error ?? projects.error;
  const [selected, select] = useState<string | null>(null);
  const focused = roots.find((node) => node.id === selected);
  const sessions = overview.data !== undefined && (overview.data.activeWorkLogs.length > 0 || overview.data.unroutedWorkLogs.length > 0);

  return (
    <PageColumn
      wide
      overline={<EditorialDate now={now} />}
      title={t('overview')}
      summary={overview.data === undefined ? null : <KpiStrip kpis={overviewKpis(rows, overview.data)} sessions={sessions} />}
      actions={
        <>
          <ActionLink to="/app/portfolio"><ChartGantt size={15} aria-hidden />{t('portfolio')}</ActionLink>
          {dialog === null ? null : (
            <Button variant="contained" startIcon={<Plus size={15} aria-hidden />} onClick={() => dialog.create()}>{t('newProject')}</Button>
          )}
        </>
      }
    >
      {overview.isPending || projects.isPending ? <LoadingLine>{t('overviewLoading')}</LoadingLine> : null}
      {failed === null ? null : <Alert severity="error">{t(errorMessage(failed))}</Alert>}
      {roots.length === 0 || overview.data === undefined ? null : (
        <PillarStrip roots={roots} now={now} active={focused?.id ?? null} select={select} />
      )}
      {overview.data === undefined || projects.data === undefined ? null : (
        <Columns>
          <Stack>
            {portfolio.isPending ? <LoadingLine>{t('overviewEpicsLoading')}</LoadingLine> : null}
            {portfolio.isError ? <Alert severity="warning">{t('overviewEpicsFailed')}</Alert> : null}
            {focused === undefined ? null : (
              <Line>
                <Button size="small" variant="outlined" onClick={() => select(null)}>{t('allPillars')}</Button>
              </Line>
            )}
            {roots.length === 0 ? (
              <EmptyState
                icon={FolderTree}
                action={dialog === null ? undefined : (
                  <Button variant="contained" startIcon={<Plus size={15} aria-hidden />} onClick={() => dialog.create()}>{t('overviewCreateFirst')}</Button>
                )}
              >
                {t('overviewNoProjects')}
              </EmptyState>
            ) : (focused === undefined ? roots : [focused]).map((node) => <PillarCard key={focused?.id === node.id ? `focused:${node.id}` : node.id} node={node} now={now} />)}
            {focused === undefined && groups.map((group) => <GroupCard key={group.key} group={group} now={now} />)}
            {focused !== undefined || missing.length === 0 ? null : <EpicListCard title={t('overviewEpicsOutsideTimeline')} epics={missing.map(summaryLine)} now={now} />}
          </Stack>
          <Stack>
            <AttentionCard overview={overview.data} />
            {sessions ? <SessionsCard overview={overview.data} projectNames={projectNames} /> : null}
          </Stack>
        </Columns>
      )}
    </PageColumn>
  );
};
