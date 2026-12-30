import { type ApiClient } from '@taskoid/client';
import { type Overview, type Portfolio } from '@taskoid/contract';
import { requireValue } from './client.js';
import { epicLink } from './links.js';

const dayString = (date: Date) => date.toISOString().slice(0, 10);

const quarterOf = (date: Date) => {
  const year = date.getUTCFullYear();
  const month = Math.floor(date.getUTCMonth() / 3) * 3;
  return {
    from: dayString(new Date(Date.UTC(year, month, 1))),
    to: dayString(new Date(Date.UTC(year, month + 3, 0))),
  };
};

const risks = ['Overdue', 'Blocked', 'Due soon', 'On track', 'No target'] as const;
type Risk = typeof risks[number];

const riskFor = (target: string | null, blocked: boolean, today: string, soon: string): Risk => {
  if (target !== null && target < today) return 'Overdue';
  if (blocked) return 'Blocked';
  if (target === null) return 'No target';
  return target <= soon ? 'Due soon' : 'On track';
};

const epicRows = (overview: Overview, portfolio: Portfolio) => {
  const projects = new Map(overview.projects.map(({ id, name }) => [id, name]));
  const progress = new Map(overview.epics.map((epic) => [epic.id, epic.progress]));
  const today = portfolio.today;
  const soon = dayString(new Date(Date.parse(today) + 7 * 86_400_000));
  const rows = [
    ...portfolio.projects.flatMap((project) => project.epics.map((epic) => ({ epic, projectName: projects.get(project.id) ?? project.name }))),
    ...portfolio.unassignedEpics.map((epic) => ({ epic, projectName: 'No home project' })),
  ];
  return rows.map(({ epic, projectName }) => ({
    id: epic.id, ref: epic.ref, name: epic.name, projectName,
    targetOn: epic.targetOn, percent: (progress.get(epic.id) ?? epic.progress).percent,
    risk: riskFor(epic.targetOn, epic.blocked, today, soon), url: epicLink(epic.id),
  })).sort((a, b) => risks.indexOf(a.risk) - risks.indexOf(b.risk) ||
    (a.targetOn ?? '9999-12-31').localeCompare(b.targetOn ?? '9999-12-31') || a.ref.localeCompare(b.ref, 'en', { numeric: true }));
};

export const loadOverview = async (client: Pick<ApiClient, 'overview' | 'portfolio'>, now = new Date(), signal?: AbortSignal) => {
  const initialQuarter = quarterOf(now);
  const [overviewResult, portfolioResult] = await Promise.all([client.overview({}, signal), client.portfolio(initialQuarter, signal)]);
  const overview = requireValue(overviewResult);
  const initialPortfolio = requireValue(portfolioResult);
  const workspaceQuarter = quarterOf(new Date(initialPortfolio.today));
  const portfolio = initialQuarter.from === workspaceQuarter.from
    ? initialPortfolio
    : requireValue(await client.portfolio(workspaceQuarter, signal));
  return { quarter: workspaceQuarter, epics: epicRows(overview, portfolio) };
};
