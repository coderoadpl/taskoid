import { compareTodoistIds, todoistNameKey, todoistSourceKey } from './todoist-source.js';

interface ProposalTask {
  key: string;
  parentKey: string | null;
  title: string;
  workflow: 'backlog' | 'started' | 'blocked' | 'done' | null;
  open: boolean;
  days: readonly string[];
  epicKey?: string | null;
}

interface ProposalLog {
  key: string;
  taskKeys: readonly string[];
  days: readonly string[];
}

export interface TodoistEpicProject {
  key: string;
  name: string;
  isAiProject: boolean;
  tasks: readonly ProposalTask[];
  workLogs: readonly ProposalLog[];
}

export interface ExistingTodoistEpic {
  idempotencyKey?: string;
  projectKey?: string;
  name?: string;
  ref?: string;
  rootTaskKeys?: readonly string[];
}

export interface TodoistEpicProposal {
  idempotencyKey: string;
  projectKey: string;
  name: string;
  rootTaskKeys: string[];
  taskKeys: string[];
  workLogKeys: string[];
  startOn: string | null;
  targetOn: string | null;
}

const epicName = (name: string) => [...name.trim()].slice(0, 120).join('').trimEnd();
const workflowOpen = (task: ProposalTask) => task.open && (task.workflow === 'started' || task.workflow === 'blocked');

const forProject = (project: TodoistEpicProject): TodoistEpicProposal[] => {
  const children = new Map<string, ProposalTask[]>();
  for (const task of project.tasks) {
    if (task.parentKey !== null) children.set(task.parentKey, [...(children.get(task.parentKey) ?? []), task]);
  }
  const tree = (roots: readonly ProposalTask[]) => {
    const found = new Map<string, ProposalTask>();
    const pending = [...roots];
    for (let node = pending.shift(); node; node = pending.shift()) {
      if (found.has(node.key)) continue;
      found.set(node.key, node);
      pending.push(...(children.get(node.key) ?? []));
    }
    return [...found.values()];
  };
  const candidate = (id: string, name: string, roots: ProposalTask[], tasks: ProposalTask[]): TodoistEpicProposal => {
    const included = new Set(tasks.map((task) => task.key));
    const logs = project.workLogs.filter((log) => log.taskKeys.length === 0 || log.taskKeys.some((key) => included.has(key)));
    const dates = [...tasks.flatMap((task) => task.days), ...logs.flatMap((log) => log.days)].sort();
    return {
      idempotencyKey: todoistSourceKey('epic', id), projectKey: project.key, name: epicName(name),
      rootTaskKeys: roots.map((task) => task.key).sort(compareTodoistIds), taskKeys: [...included],
      workLogKeys: logs.map((log) => log.key).sort(compareTodoistIds), startOn: dates[0] ?? null, targetOn: dates.at(-1) ?? null,
    };
  };
  const roots = project.tasks.filter((task) => task.parentKey === null);
  const qualifying = roots.map((root) => ({ root, tasks: tree([root]) })).filter(({ tasks }) => tasks.length >= 3);
  if (qualifying.length > 0) {
    return qualifying.filter(({ tasks }) => tasks.every((task) => !task.epicKey))
      .map(({ root, tasks }) => candidate(`root:${root.key}`, root.title, [root], tasks));
  }
  if (!project.isAiProject) return [];
  const openRoots = roots.filter((root) => {
    const tasks = tree([root]);
    return root.open && tasks.every((task) => !task.epicKey) && tasks.some(workflowOpen);
  });
  return openRoots.length === 0 ? [] : [candidate(`project:${project.key}`, `${project.name} — Open work`, openRoots, tree(openRoots))];
};

export const planTodoistEpicProposals = (
  projects: readonly TodoistEpicProject[], existingEpics: readonly ExistingTodoistEpic[] = [],
): TodoistEpicProposal[] => projects.flatMap(forProject).filter((proposal) => !existingEpics.some((epic) => {
  if (epic.idempotencyKey === proposal.idempotencyKey) return true;
  if (epic.rootTaskKeys?.some((key) => proposal.rootTaskKeys.includes(key))) return true;
  return epic.projectKey === proposal.projectKey && [epic.name, epic.ref].some((value) =>
    value !== undefined && todoistNameKey(value) === todoistNameKey(proposal.name));
})).sort((a, b) => compareTodoistIds(a.idempotencyKey, b.idempotencyKey));
