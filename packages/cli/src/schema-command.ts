import { buildOpenApiDocument } from '@taskoid/contract';
import { err, notFound, ok, validation, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

const COMMAND_OPERATIONS = {
  'me': 'currentMe',
  'workspace.show': 'workspace', 'workspace.update': 'workspaceUpdate',
  'overview': 'overview', 'portfolio': 'portfolio',
  'audit.list': 'audit', 'audit.revert': 'auditRevert',
  'trash.list': 'trash',
  'project.list': 'projects', 'project.get': 'projectGet', 'project.create': 'projectCreate', 'project.update': 'projectUpdate',
  'project.archive': 'projectArchive', 'project.unarchive': 'projectUnarchive', 'project.delete': 'projectDelete', 'project.restore': 'projectRestore',
  'status-set.list': 'statuses', 'status-set.get': 'statusGet', 'status-set.create': 'statusCreate', 'status-set.update': 'statusUpdate', 'status-set.delete': 'statusDelete',
  'section.list': 'sections', 'section.get': 'sectionGet', 'section.create': 'sectionCreate', 'section.update': 'sectionUpdate',
  'section.archive': 'sectionArchive', 'section.delete': 'sectionDelete',
  'task.list': 'tasks', 'task.get': 'taskGet', 'task.add': 'tasksCreate', 'task.add.quick': 'tasksQuick', 'task.update': 'taskUpdate', 'task.move': 'taskUpdate',
  'task.complete': 'taskComplete', 'task.cancel': 'taskCancel', 'task.reopen': 'taskReopen', 'task.delete': 'taskDelete', 'task.restore': 'taskRestore',
  'task.bulk': 'tasksBulk', 'task.link': 'taskRelationCreate', 'task.unlink': 'taskRelationDelete',
  'task.comment.add': 'commentCreate', 'task.comment.list': 'taskComments',
  'comment.edit': 'commentUpdate', 'comment.delete': 'commentDelete', 'comment.restore': 'commentRestore',
  'label.list': 'labels', 'label.create': 'labelCreate', 'label.update': 'labelUpdate', 'label.rename': 'labelUpdate', 'label.delete': 'labelDelete', 'label.restore': 'labelRestore',
  'epic.list': 'epics', 'epic.get': 'epicGet', 'epic.create': 'epicCreate', 'epic.update': 'epicUpdate', 'epic.start': 'epicStart', 'epic.complete': 'epicComplete',
  'epic.cancel': 'epicCancel', 'epic.reopen': 'epicReopen', 'epic.delete': 'epicDelete', 'epic.restore': 'epicRestore',
  'worklog.list': 'workLogs', 'worklog.get': 'workLogGet', 'worklog.upsert': 'workLogUpsert', 'worklog.update': 'workLogUpdate', 'worklog.link-task': 'workLogLinkTask',
  'worklog.event': 'workLogEvent', 'worklog.route': 'workLogRoute', 'worklog.link-thread': 'workLogLinkThread',
  'token.list': 'tokens', 'token.create': 'tokenCreate', 'token.rotate': 'tokenRotate', 'token.revoke': 'tokenRevoke',
  't3.map-host': 't3HostMappingPut', 't3.host-mappings': 't3HostMappings', 't3.unmap-host': 't3HostMappingDelete',
} as const satisfies Record<string, string>;

const VERB_ALIASES: Readonly<Record<string, string>> = { show: 'get', add: 'create' };
const COMMAND_ALIASES: Readonly<Record<string, string>> = {
  'task.edit': 'task.update', 'epic.edit': 'epic.update', 'worklog.edit': 'worklog.update', 'epic.close': 'epic.complete',
};
const GROUP_ALIASES: Readonly<Record<string, string>> = { status: 'status-set' };

const jsonSchema = z.record(z.string(), z.unknown());
type JsonSchema = z.infer<typeof jsonSchema>;

const parameterSchema = z.object({ name: z.string(), in: z.enum(['path', 'query', 'header']), required: z.boolean(), schema: jsonSchema });
const operationSchema = z.object({
  operationId: z.string(),
  parameters: z.array(parameterSchema),
  requestBody: z.object({ content: z.object({ 'application/json': z.object({ schema: z.object({ $ref: z.string() }) }) }) }).optional(),
});

export interface CommandSchemaEntry {
  command: string;
  operationId: string;
  method: string;
  path: string;
}

export interface CommandSchema extends CommandSchemaEntry {
  pathParameters: string[];
  input: JsonSchema | null;
  query: JsonSchema | null;
  output: JsonSchema;
}

const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';
const COMPONENT_PREFIX = '#/components/schemas/';

const selfContained = (components: Readonly<Record<string, unknown>>, name: string): JsonSchema => {
  const component = jsonSchema.parse(components[name]);
  return { $schema: JSON_SCHEMA_DIALECT, ...jsonSchema.parse(JSON.parse(JSON.stringify(component).replaceAll(`"${COMPONENT_PREFIX}${name}/`, '"#/'))) };
};

const readOperations = (version: string) => {
  const document = buildOpenApiDocument(version);
  const byId = new Map<string, CommandSchemaEntry & { operation: z.infer<typeof operationSchema> }>();
  for (const [path, methods] of Object.entries(document.paths)) {
    for (const [method, raw] of Object.entries(methods)) {
      const operation = operationSchema.parse(raw);
      byId.set(operation.operationId, { command: operation.operationId, operationId: operation.operationId, method: method.toUpperCase(), path, operation });
    }
  }
  return { byId, components: document.components.schemas };
};

const operationsByVersion = new Map<string, ReturnType<typeof readOperations>>();

const operations = (version: string) => {
  const cached = operationsByVersion.get(version) ?? readOperations(version);
  operationsByVersion.set(version, cached);
  return cached;
};

const normalizeCommand = (words: readonly string[]): string =>
  words.join('.').split(/[.\s]+/u).map((word) => word.replace(/^-+/u, '')).filter((word) => word !== '').join('.');

const canonicalCommand = (command: string): string => {
  const [group = '', ...rest] = command.split('.');
  const grouped = [GROUP_ALIASES[group] ?? group, ...rest].join('.');
  const aliased = COMMAND_ALIASES[grouped];
  if (aliased !== undefined) return aliased;
  const segments = grouped.split('.');
  const verb = segments.length > 1 ? segments.pop() : undefined;
  const canonicalVerb = verb === undefined ? undefined : VERB_ALIASES[verb];
  const candidate = canonicalVerb === undefined ? undefined : [...segments, canonicalVerb].join('.');
  return candidate !== undefined && candidate in COMMAND_OPERATIONS ? candidate : grouped;
};

const commandOperation = (command: string): string | undefined => {
  const commands: Readonly<Record<string, string>> = COMMAND_OPERATIONS;
  return commands[canonicalCommand(command)];
};

export const listCommandSchemas = (version: string): CommandSchemaEntry[] => {
  const { byId } = operations(version);
  return Object.entries(COMMAND_OPERATIONS).map(([command, operationId]) => {
    const entry = byId.get(operationId);
    if (entry === undefined) throw new Error(`Command ${command} maps to ${operationId}, which the OpenAPI document does not define`);
    return { command, operationId, method: entry.method, path: entry.path };
  }).sort((a, b) => a.command.localeCompare(b.command, 'en'));
};

export const commandSchema = (version: string, words: readonly string[]): Result<CommandSchema, AppError> => {
  const command = normalizeCommand(words);
  if (command === '') return err(validation('Name a command (task.add or "task add"), or pass --list'));
  const { byId, components } = operations(version);
  const entry = byId.get(commandOperation(command) ?? command);
  if (entry === undefined) return err(notFound(`Unknown command "${command}"; list the commands with \`taskoid schema --list\``));
  const { operation } = entry;
  const query = operation.parameters.filter((parameter) => parameter.in === 'query');
  const requestRef = operation.requestBody?.content['application/json'].schema.$ref;
  const outputName = `${operation.operationId}${`${operation.operationId}Response` in components ? 'Response' : 'Event'}`;
  return ok({
    command, operationId: entry.operationId, method: entry.method, path: entry.path,
    pathParameters: operation.parameters.filter((parameter) => parameter.in === 'path').map((parameter) => parameter.name),
    input: requestRef === undefined ? null : selfContained(components, requestRef.slice(COMPONENT_PREFIX.length)),
    query: query.length === 0 ? null : {
      $schema: JSON_SCHEMA_DIALECT, type: 'object', additionalProperties: false,
      properties: Object.fromEntries(query.map((parameter) => [parameter.name, parameter.schema])),
      required: query.filter((parameter) => parameter.required).map((parameter) => parameter.name),
    },
    output: selfContained(components, outputName),
  });
};
