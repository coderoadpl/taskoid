import { z } from 'zod';

import { validation, type AppError } from './errors.js';
import { decodePublicId } from './public-id.js';
import { safeParseTaskoidJson, type TaskoidJson, type TaskoidJsonRoute } from './repo-config.js';
import { err, ok, type Result } from './result.js';

const sourceIdSchema = z.string().trim().min(1);
const themesSchema = z.union([z.string(), z.array(z.string())]);

const todoistAlternativeSchema = z.looseObject({
  projectId: sourceIdSchema,
  projectName: z.string().optional(),
  displayName: z.string().optional(),
  themes: themesSchema.optional(),
  description: z.string().optional(),
  sensitive: z.boolean().optional(),
});
type TodoistAlternative = z.infer<typeof todoistAlternativeSchema>;

const todoistDeclinedSchema = z.looseObject({
  declined: z.literal(true),
  askedAt: z.string().trim().min(1),
});

const todoistProjectSchema = todoistAlternativeSchema.extend({
  sharedCwd: z.boolean().optional(),
  alternatives: z.array(todoistAlternativeSchema).optional(),
  repositoryUrl: z.string().optional(),
  workspaceRoot: z.string().optional(),
  defaultLabelIds: z.array(sourceIdSchema).optional(),
  defaultLabels: z.array(z.string()).optional(),
});


export const todoistProjectMapSchema = z.record(sourceIdSchema, sourceIdSchema);
export type TodoistProjectMap = z.infer<typeof todoistProjectMapSchema>;

type TodoistJsonWarningCode =
  | 'sensitive-dropped'
  | 'fields-dropped'
  | 'default-labels-dropped'
  | 'project-id-kept'
  | 'duplicate-route-merged';

export interface TodoistJsonWarning {
  code: TodoistJsonWarningCode;
  path: string;
  message: string;
}

export interface TodoistJsonConversionOptions {
  workspaceId?: string | undefined;
  origin?: string | undefined;
  projectMap?: TodoistProjectMap | undefined;
  write?: boolean | undefined;
}

export interface TodoistJsonConversion {
  taskoidJson: TaskoidJson;
  warnings: TodoistJsonWarning[];
}

const CARRIED_KEYS = new Set(['projectId', 'projectName', 'displayName', 'themes', 'description', 'sensitive', 'alternatives', 'sharedCwd', 'defaultLabelIds', 'defaultLabels']);
const DECLINED_KEYS = new Set(['declined', 'askedAt']);

const issuesOf = (error: z.ZodError): string[] =>
  error.issues.map((issue) => `${issue.path.length === 0 ? '(root)' : issue.path.join('.')}: ${issue.message}`);

const invalid = (message: string, issues: string[]): Result<never, AppError> => err(validation(message, { issues }));

const droppedFields = (source: Record<string, unknown>, carried: ReadonlySet<string>, path: string): TodoistJsonWarning[] => {
  const dropped = Object.keys(source).filter((key) => !carried.has(key)).sort();
  return dropped.length === 0 ? [] : [{
    code: 'fields-dropped',
    path,
    message: `Not carried into .taskoid.json: ${dropped.join(', ')}`,
  }];
};

const sensitiveWarning = (source: { sensitive?: boolean | undefined }, path: string): TodoistJsonWarning[] =>
  source.sensitive === undefined ? [] : [{
    code: 'sensitive-dropped',
    path: `${path}.sensitive`,
    message: `Sensitivity (${String(source.sensitive)}) is a project property on the server; set it on the Taskoid project, not in .taskoid.json`,
  }];

const nonEmpty = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
};

const routeDescription = (source: TodoistAlternative): string | undefined => {
  const themes = typeof source.themes === 'string' ? [source.themes] : source.themes ?? [];
  const parts = [...themes, ...(source.description === undefined ? [] : [source.description])]
    .map((part) => part.trim()).filter((part) => part !== '');
  return parts.length === 0 ? undefined : parts.join('; ');
};

interface ProjectIdMapping {
  projectId: string;
  warnings: TodoistJsonWarning[];
  missing: string | null;
}

const uuidSchema = z.uuid();
const isTaskoidProjectId = (id: string): boolean => uuidSchema.safeParse(decodePublicId('prj', id)).success;

const mapProjectId = (sourceId: string, path: string, options: TodoistJsonConversionOptions): ProjectIdMapping => {
  const { projectMap, write = false } = options;
  if (projectMap === undefined) {
    if (write && !isTaskoidProjectId(sourceId)) {
      return { projectId: sourceId, missing: `${path}.projectId: Todoist project ${sourceId} is not a Taskoid project id; pass --project-map`, warnings: [] };
    }
    return {
      projectId: sourceId,
      missing: null,
      warnings: [{ code: 'project-id-kept', path: `${path}.projectId`, message: `No project map given; the Todoist project id ${sourceId} was kept as is` }],
    };
  }
  const mapped = projectMap[sourceId];
  if (mapped === undefined) return { projectId: sourceId, missing: `${path}.projectId: Todoist project ${sourceId} has no entry in the project map`, warnings: [] };
  if (write && !isTaskoidProjectId(mapped)) {
    return { projectId: mapped, missing: `${path}.projectId: the project map sends ${sourceId} to ${mapped}, which is not a Taskoid project id`, warnings: [] };
  }
  return { projectId: mapped, missing: null, warnings: [] };
};

const incompleteMap = (options: TodoistJsonConversionOptions, missing: string[]): Result<never, AppError> =>
  invalid(options.projectMap === undefined ? 'Writing needs Taskoid project ids; pass --project-map' : 'Project map is incomplete', missing);

const mergeRoutes = (routes: readonly { route: TaskoidJsonRoute; path: string }[]): { routes: TaskoidJsonRoute[]; warnings: TodoistJsonWarning[] } => {
  const merged = new Map<string, TaskoidJsonRoute>();
  const warnings: TodoistJsonWarning[] = [];
  for (const { route, path } of routes) {
    const existing = merged.get(route.projectId);
    if (existing === undefined) {
      merged.set(route.projectId, route);
      continue;
    }
    const descriptions = [existing.description, route.description].filter((part): part is string => part !== undefined);
    const description = [...new Set(descriptions)].join('; ');
    merged.set(route.projectId, { ...existing, ...(description === '' ? {} : { description }) });
    warnings.push({
      code: 'duplicate-route-merged',
      path,
      message: `Route "${route.label}" points at project ${route.projectId} already routed as "${existing.label}"; merged into one route`,
    });
  }
  return { routes: [...merged.values()], warnings };
};

const finish = (candidate: unknown, warnings: TodoistJsonWarning[]): Result<TodoistJsonConversion, AppError> => {
  const parsed = safeParseTaskoidJson(candidate);
  return parsed.success
    ? ok({ taskoidJson: parsed.data, warnings })
    : invalid('The converted .taskoid.json is invalid', issuesOf(parsed.error));
};

export const convertTodoistJson = (source: unknown, options: TodoistJsonConversionOptions = {}): Result<TodoistJsonConversion, AppError> => {
  const declined = todoistDeclinedSchema.safeParse(source);
  if (declined.success) {
    return finish(
      { version: 1, declined: true, askedAt: declined.data.askedAt.trim() },
      droppedFields(declined.data, DECLINED_KEYS, '$'),
    );
  }
  const parsed = todoistProjectSchema.safeParse(source);
  if (!parsed.success) return invalid('Unrecognized .claude/todoist.json shape', issuesOf(parsed.error));
  const config = parsed.data;
  const workspaceId = nonEmpty(options.workspaceId);
  if (workspaceId === undefined) return invalid('A workspace id is required to convert a project mapping', ['workspaceId: pass --workspace <id>']);
  const header = { version: 1, ...(options.origin === undefined ? {} : { origin: options.origin }), workspaceId };
  const alternatives = config.alternatives ?? [];
  const warnings: TodoistJsonWarning[] = [...droppedFields(config, CARRIED_KEYS, '$'), ...sensitiveWarning(config, '$')];
  const main = mapProjectId(config.projectId, '$', options);

  if (config.sharedCwd !== true && alternatives.length === 0) {
    if (main.missing !== null) return incompleteMap(options, [main.missing]);
    const displayName = nonEmpty(config.displayName) ?? nonEmpty(config.projectName);
    const labelWarnings: TodoistJsonWarning[] = config.defaultLabels === undefined ? [] : [{
      code: 'default-labels-dropped',
      path: '$.defaultLabels',
      message: `Label names (${config.defaultLabels.join(', ')}) cannot become label ids offline; set defaultLabelIds by hand`,
    }];
    return finish({
      ...header,
      mode: 'project',
      projectId: main.projectId,
      ...(displayName === undefined ? {} : { displayName }),
      ...(config.defaultLabelIds === undefined ? {} : { defaultLabelIds: config.defaultLabelIds }),
    }, [...warnings, ...main.warnings, ...labelWarnings]);
  }

  const sources = [
    { source: config, path: '$', mapping: main },
    ...alternatives.map((alternative, index) => {
      const path = `$.alternatives[${String(index)}]`;
      return { source: alternative, path, mapping: mapProjectId(alternative.projectId, path, options) };
    }),
  ];
  const missing = sources.flatMap(({ mapping }) => mapping.missing === null ? [] : [mapping.missing]);
  if (missing.length > 0) return incompleteMap(options, missing);
  for (const [index, alternative] of alternatives.entries()) {
    const path = `$.alternatives[${String(index)}]`;
    warnings.push(...droppedFields(alternative, CARRIED_KEYS, path), ...sensitiveWarning(alternative, path));
  }
  if (config.defaultLabels !== undefined || config.defaultLabelIds !== undefined) {
    warnings.push({ code: 'fields-dropped', path: '$', message: 'A shared mapping has no default labels; dropped defaultLabels/defaultLabelIds' });
  }
  const { routes, warnings: routeWarnings } = mergeRoutes(sources.map(({ source: entry, path, mapping }) => {
    const description = routeDescription(entry);
    return {
      path,
      route: {
        projectId: mapping.projectId,
        label: nonEmpty(entry.displayName) ?? nonEmpty(entry.projectName) ?? entry.projectId,
        ...(description === undefined ? {} : { description }),
      },
    };
  }));
  return finish(
    { ...header, mode: 'shared', routes },
    [...warnings, ...sources.flatMap(({ mapping }) => mapping.warnings), ...routeWarnings],
  );
};

export type TodoistJsonCandidate = {
  source: string;
  target: string;
  primary: boolean;
  repoKey?: string | null | undefined;
} & ({ document: unknown } | { error: AppError });

export type TodoistJsonPlanScope = 'target' | 'repository';

export type TodoistJsonPlanItem =
  | { status: 'convert'; source: string; target: string; taskoidJson: TaskoidJson; warnings: TodoistJsonWarning[] }
  | {
    status: 'duplicate'; scope: TodoistJsonPlanScope; source: string; target: string; duplicateOf: string;
    taskoidJson: TaskoidJson; warnings: TodoistJsonWarning[];
  }
  | {
    status: 'conflict'; scope: TodoistJsonPlanScope; source: string; target: string; conflictsWith: string[];
    taskoidJson: TaskoidJson; warnings: TodoistJsonWarning[];
  }
  | { status: 'invalid'; source: string; target: string; error: AppError };

type ConvertItem = Extract<TodoistJsonPlanItem, { status: 'convert' }>;

const sameJson = (left: TaskoidJson, right: TaskoidJson): boolean => JSON.stringify(left) === JSON.stringify(right);

const warningKey = (warning: TodoistJsonWarning): string => JSON.stringify([warning.code, warning.path, warning.message]);

const mergeWarnings = (into: ConvertItem, from: readonly TodoistJsonWarning[]): void => {
  const seen = new Set(into.warnings.map(warningKey));
  for (const warning of from) {
    if (seen.has(warningKey(warning))) continue;
    seen.add(warningKey(warning));
    into.warnings.push(warning);
  }
};

type ValidConversion = { ok: true; candidate: TodoistJsonCandidate; taskoidJson: TaskoidJson; warnings: TodoistJsonWarning[] };
type CandidateConversion = ValidConversion | { ok: false; candidate: TodoistJsonCandidate; error: AppError };

const convertCandidate = (candidate: TodoistJsonCandidate, options: TodoistJsonConversionOptions): CandidateConversion => {
  const converted = 'error' in candidate ? err(candidate.error) : convertTodoistJson(candidate.document, options);
  return converted.ok
    ? { ok: true, candidate, taskoidJson: converted.value.taskoidJson, warnings: converted.value.warnings }
    : { ok: false, candidate, error: converted.error };
};

const targetWinner = (winnerEntry: ValidConversion, target: string): { candidate: TodoistJsonCandidate; item: ConvertItem } => ({
  candidate: winnerEntry.candidate,
  item: {
    status: 'convert',
    source: winnerEntry.candidate.source,
    target,
    taskoidJson: winnerEntry.taskoidJson,
    warnings: [...winnerEntry.warnings],
  },
});

export const planTodoistJsonMigration = (
  candidates: readonly TodoistJsonCandidate[],
  options: TodoistJsonConversionOptions = {},
): TodoistJsonPlanItem[] => {
  const ordered = [...candidates.filter((candidate) => candidate.primary), ...candidates.filter((candidate) => !candidate.primary)];
  const byTarget = new Map<string, CandidateConversion[]>();
  const items = new Map<TodoistJsonCandidate, TodoistJsonPlanItem>();
  for (const candidate of ordered) {
    const entry = convertCandidate(candidate, options);
    if (!entry.ok) {
      items.set(candidate, { status: 'invalid', source: candidate.source, target: candidate.target, error: entry.error });
    }
    byTarget.set(candidate.target, [...byTarget.get(candidate.target) ?? [], entry]);
  }

  type TargetWinner = { candidate: TodoistJsonCandidate; item: ConvertItem; repoKeys: Set<string> };
  const winners = new Map<string, TargetWinner>();
  for (const [target, group] of byTarget.entries()) {
    const valid = group.filter((entry): entry is ValidConversion => entry.ok);
    const invalid = group.filter((entry): entry is Extract<CandidateConversion, { ok: false }> => !entry.ok);
    const primaries = group.filter((entry) => entry.candidate.primary);
    const invalidPrimaries = primaries.filter((entry): entry is Extract<CandidateConversion, { ok: false }> => !entry.ok);
    const validPrimaries = primaries.filter((entry): entry is ValidConversion => entry.ok);

    if (primaries.length > 0 && invalidPrimaries.length > 0) {
      const blockerSources = invalidPrimaries.map((entry) => entry.candidate.source);
      for (const entry of valid) {
        items.set(entry.candidate, {
          status: 'conflict', scope: 'target', source: entry.candidate.source, target,
          conflictsWith: blockerSources.filter((source) => source !== entry.candidate.source),
          taskoidJson: entry.taskoidJson, warnings: entry.warnings,
        });
      }
      continue;
    }

    const firstValid = primaries.length > 0 ? validPrimaries[0] : (invalid.length === 0 ? valid[0] : undefined);
    const unanimous = primaries.length > 0
      ? firstValid !== undefined && validPrimaries.every((entry) => sameJson(firstValid.taskoidJson, entry.taskoidJson))
      : firstValid !== undefined && valid.every((entry) => sameJson(firstValid.taskoidJson, entry.taskoidJson));

    if (firstValid !== undefined && unanimous) {
      const { candidate, item } = targetWinner(firstValid, target);
      const repoKeys = new Set<string>();
      if (firstValid.candidate.repoKey !== undefined && firstValid.candidate.repoKey !== null) repoKeys.add(firstValid.candidate.repoKey);
      winners.set(target, { candidate, item, repoKeys });
      items.set(firstValid.candidate, item);
      for (const entry of valid) {
        if (entry === firstValid) continue;
        if (sameJson(item.taskoidJson, entry.taskoidJson)) {
          items.set(entry.candidate, {
            status: 'duplicate', scope: 'target', source: entry.candidate.source, target,
            duplicateOf: item.source, taskoidJson: entry.taskoidJson, warnings: entry.warnings,
          });
          mergeWarnings(item, entry.warnings);
          if (entry.candidate.repoKey !== undefined && entry.candidate.repoKey !== null) repoKeys.add(entry.candidate.repoKey);
        } else {
          items.set(entry.candidate, {
            status: 'conflict', scope: 'target', source: entry.candidate.source, target,
            conflictsWith: [item.source], taskoidJson: entry.taskoidJson, warnings: entry.warnings,
          });
        }
      }
      continue;
    }

    const allSources = group.map((entry) => entry.candidate.source);
    for (const entry of valid) {
      items.set(entry.candidate, {
        status: 'conflict', scope: 'target', source: entry.candidate.source, target,
        conflictsWith: allSources.filter((source) => source !== entry.candidate.source),
        taskoidJson: entry.taskoidJson, warnings: entry.warnings,
      });
    }
  }

  const byRepository = new Map<string, TargetWinner[]>();
  const unresolvedByRepository = new Map<string, string[]>();
  for (const winner of winners.values()) {
    for (const key of winner.repoKeys) {
      byRepository.set(key, [...byRepository.get(key) ?? [], winner]);
    }
  }
  for (const candidate of ordered) {
    const key = candidate.repoKey;
    const item = items.get(candidate);
    if (key === undefined || key === null || item === undefined || winners.get(candidate.target)?.repoKeys.has(key) === true) continue;
    if (item.status === 'invalid' || item.status === 'conflict') {
      unresolvedByRepository.set(key, [...unresolvedByRepository.get(key) ?? [], item.source]);
    }
  }
  const setRepositoryConflict = (candidate: TodoistJsonCandidate, item: ConvertItem, conflicts: readonly string[]): void => {
    items.set(candidate, {
      status: 'conflict',
      scope: 'repository',
      source: item.source,
      target: item.target,
      conflictsWith: [...new Set(conflicts.filter((other) => other !== item.source))],
      taskoidJson: item.taskoidJson,
      warnings: item.warnings,
    });
  };
  const winnerRank = new Map<TodoistJsonCandidate, number>(ordered.map((candidate, index) => [candidate, index]));
  const visitedWinners = new Set<TargetWinner>();
  const visitedKeys = new Set<string>();
  const collectComponent = (start: TargetWinner) => {
    const componentWinners: TargetWinner[] = [];
    const componentKeys = new Set<string>();
    const queue: TargetWinner[] = [start];
    visitedWinners.add(start);
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) continue;
      componentWinners.push(current);
      for (const key of current.repoKeys) {
        if (visitedKeys.has(key)) continue;
        visitedKeys.add(key);
        componentKeys.add(key);
        for (const neighbor of byRepository.get(key) ?? []) {
          if (visitedWinners.has(neighbor)) continue;
          visitedWinners.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
    componentWinners.sort((left, right) => (winnerRank.get(left.candidate) ?? 0) - (winnerRank.get(right.candidate) ?? 0));
    return { componentWinners, componentKeys };
  };
  for (const winner of winners.values()) {
    if (visitedWinners.has(winner) || winner.repoKeys.size === 0) continue;
    const { componentWinners, componentKeys } = collectComponent(winner);
    const unresolved = [...new Set([...componentKeys].flatMap((key) => unresolvedByRepository.get(key) ?? []))];
    if (unresolved.length > 0) {
      const allSources = [...new Set([...componentWinners.map((clone) => clone.item.source), ...unresolved])];
      for (const { candidate, item } of componentWinners) setRepositoryConflict(candidate, item, allSources);
      continue;
    }
    const [first, ...others] = componentWinners;
    if (first === undefined || others.length === 0) continue;
    if (others.every(({ item }) => sameJson(first.item.taskoidJson, item.taskoidJson))) {
      for (const { candidate, item } of others) {
        items.set(candidate, { ...item, status: 'duplicate', scope: 'repository', duplicateOf: first.item.source });
        mergeWarnings(first.item, item.warnings);
      }
      continue;
    }
    const allSources = componentWinners.map((clone) => clone.item.source);
    for (const { candidate, item } of componentWinners) setRepositoryConflict(candidate, item, allSources);
  }

  return candidates.flatMap((candidate) => {
    const item = items.get(candidate);
    return item === undefined ? [] : [item];
  });
};
