import { randomBytes } from 'node:crypto';
import { closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { err, ok, validation, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

import { assertRealDirectory, readRegularFile, UnsafeFileError } from './safe-file.js';
import { TASKOID_SKILL } from './taskoid-skill.js';
import { upsertTomlTable } from './toml-table.js';

export const CODEX_HOOK_EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'SessionEnd', 'Interrupt', 'SubagentStart', 'SubagentStop', 'PostModelRequest',
] as const;
const SHORT_HOOK_EVENTS: ReadonlySet<string> = new Set(['SessionEnd', 'Interrupt']);
const HOOK_COMMAND_PREFIX = 'taskoid hook codex ';
const MCP_TABLE = ['mcp_servers', 'taskoid'];
const MCP_ENTRIES = [['command', '"taskoid"'], ['args', '["mcp"]'], ['startup_timeout_sec', '10'], ['tool_timeout_sec', '60']] as const;
const AGENTS_START = '<!-- taskoid:start -->';
const AGENTS_END = '<!-- taskoid:end -->';
const AGENTS_SNIPPET = [
  AGENTS_START,
  '## Taskoid',
  '',
  'This repository tracks its work in Taskoid. Follow the `taskoid` skill in `.agents/skills/taskoid/SKILL.md` and use the `taskoid` MCP server:',
  'call `get_context` before any task write, move the task to In progress when you start and to Review when you finish, and say',
  '"Taskoid unreachable: skipped, will retry" when the server does not answer. Ending a turn never finishes a task.',
  AGENTS_END,
];

type InitCodexAction = 'create' | 'update' | 'unchanged';
type InitCodexFileName = 'hooks.json' | 'config.toml' | 'AGENTS.md' | 'SKILL.md';
interface InitCodexFile { file: InitCodexFileName; path: string; action: InitCodexAction }
interface InitCodexReport { codexHome: string; projectDir: string; dryRun: boolean; files: InitCodexFile[] }
interface InitCodexOptions { codexHome: string; projectDir: string; dryRun: boolean }

interface PlannedFile extends InitCodexFile { content: string; mode: number; directoryMode: number; directories: string[] }

const jsonObjectSchema = z.record(z.string(), z.unknown());
type JsonObject = z.infer<typeof jsonObjectSchema>;
const hookGroupSchema = z.looseObject({ hooks: z.array(z.unknown()).optional() });

class InitCodexError extends Error {}

const osCode = (error: unknown) => z.object({ code: z.string() }).safeParse(error).data?.code;

const readExisting = (path: string): { text: string; mode: number } | null => {
  try {
    const text = readRegularFile(path);
    return { text, mode: lstatSync(path).mode & 0o777 };
  } catch (error) {
    if (osCode(error) === 'ENOENT') return null;
    throw error;
  }
};

const realRoot = (path: string): string => {
  const absolute = resolve(path);
  try {
    const real = realpathSync(absolute);
    if (!lstatSync(real).isDirectory()) throw new InitCodexError(`${absolute} is not a directory`);
    return real;
  } catch (error) {
    if (osCode(error) === 'ENOENT') return absolute;
    throw error;
  }
};

const isOurHook = (handler: unknown): boolean => {
  const parsed = z.object({ command: z.string() }).safeParse(handler);
  return parsed.success && parsed.data.command.trim().startsWith(HOOK_COMMAND_PREFIX);
};

const ourHandler = (event: string) => ({ type: 'command', command: `${HOOK_COMMAND_PREFIX}${event}`, timeout: SHORT_HOOK_EVENTS.has(event) ? 2 : 5 });

const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

const mergeEvent = (event: string, value: unknown): unknown[] => {
  const groups = z.array(z.unknown()).safeParse(value ?? []);
  if (!groups.success) throw new InitCodexError(`hooks.json: hooks.${event} is not an array`);
  const parsed = groups.data.map((group) => {
    const shaped = hookGroupSchema.safeParse(group);
    if (!shaped.success) throw new InitCodexError(`hooks.json: hooks.${event} has an entry that is not a hook group`);
    return shaped.data;
  });
  const ours = parsed.flatMap((group) => (group.hooks ?? []).filter(isOurHook));
  if (ours.length === 1 && sameJson(ours[0], ourHandler(event))) return groups.data;
  const kept = parsed.flatMap((group) => {
    const handlers = group.hooks ?? [];
    if (!handlers.some(isOurHook)) return [group];
    const rest = handlers.filter((handler) => !isOurHook(handler));
    return rest.length === 0 ? [] : [{ ...group, hooks: rest }];
  });
  return [...kept, { hooks: [ourHandler(event)] }];
};

const mergeHooks = (text: string | null): string | null => {
  let raw: unknown = {};
  if (text !== null) {
    try {
      raw = JSON.parse(text);
    } catch (error) {
      throw new InitCodexError(`hooks.json is not valid JSON (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  const root = jsonObjectSchema.safeParse(raw);
  if (!root.success) throw new InitCodexError('hooks.json is not a JSON object');
  const hooks = jsonObjectSchema.safeParse(root.data['hooks'] ?? {});
  if (!hooks.success) throw new InitCodexError('hooks.json: hooks is not an object');
  const merged: JsonObject = { ...hooks.data };
  for (const event of CODEX_HOOK_EVENTS) merged[event] = mergeEvent(event, hooks.data[event]);
  const next = { ...root.data, hooks: merged };
  return text !== null && sameJson(next, root.data) ? null : `${JSON.stringify(next, null, 2)}\n`;
};

const mergeConfig = (text: string | null): string | null => {
  const merged = upsertTomlTable(text ?? '', MCP_TABLE, MCP_ENTRIES);
  if (!merged.ok) throw new InitCodexError(merged.error);
  return merged.value === text ? null : merged.value;
};

const count = (text: string, token: string) => text.split(token).length - 1;
const mergeAgents = (text: string | null): string | null => {
  const source = text ?? '';
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const snippet = AGENTS_SNIPPET.join(eol);
  const starts = count(source, AGENTS_START);
  const ends = count(source, AGENTS_END);
  if (starts === 0 && ends === 0) {
    const separator = source === '' ? '' : source.endsWith(`${eol}${eol}`) ? '' : source.endsWith(eol) ? eol : `${eol}${eol}`;
    return `${source}${separator}${snippet}${eol}`;
  }
  const start = source.indexOf(AGENTS_START);
  const end = source.indexOf(AGENTS_END);
  if (starts !== 1 || ends !== 1 || end < start) throw new InitCodexError(`AGENTS.md has unbalanced ${AGENTS_START} / ${AGENTS_END} markers`);
  const next = `${source.slice(0, start)}${snippet}${source.slice(end + AGENTS_END.length)}`;
  return next === source ? null : next;
};

const planFile = (
  file: InitCodexFileName, root: string, segments: readonly string[], defaultMode: number, merge: (text: string | null) => string | null,
): PlannedFile => {
  const directories = segments.slice(0, -1).map((_, index) => join(root, ...segments.slice(0, index + 1)));
  for (const directory of [root, ...directories]) assertRealDirectory(directory);
  const path = join(root, ...segments);
  const existing = readExisting(path);
  const content = merge(existing?.text ?? null);
  const action: InitCodexAction = existing === null ? 'create' : content === null ? 'unchanged' : 'update';
  return {
    file, path, action, content: content ?? existing?.text ?? '', mode: existing?.mode ?? defaultMode,
    directoryMode: defaultMode === 0o600 ? 0o700 : 0o755, directories: [root, ...directories],
  };
};

const writeAtomically = (planned: PlannedFile): void => {
  for (const [index, directory] of planned.directories.entries()) {
    try {
      mkdirSync(directory, { mode: planned.directoryMode, recursive: index === 0 });
    } catch (error) {
      if (osCode(error) !== 'EEXIST') throw error;
    }
    assertRealDirectory(directory);
  }
  const temporary = `${planned.path}.taskoid-${randomBytes(6).toString('hex')}.tmp`;
  try {
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, planned.mode);
    try {
      fchmodSync(fd, planned.mode);
      writeFileSync(fd, planned.content);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, planned.path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
};

export const defaultCodexHome = (env: Readonly<Record<string, string | undefined>>, home: string): string => {
  const configured = env['CODEX_HOME']?.trim();
  return configured === undefined || configured === '' ? join(home, '.codex') : configured;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const initCodex = (options: InitCodexOptions): Result<InitCodexReport, AppError> => {
  let codexHome: string;
  let projectDir: string;
  let planned: PlannedFile[];
  try {
    codexHome = realRoot(options.codexHome);
    projectDir = realRoot(options.projectDir);
    planned = [
      planFile('hooks.json', codexHome, ['hooks.json'], 0o600, mergeHooks),
      planFile('config.toml', codexHome, ['config.toml'], 0o600, mergeConfig),
      planFile('AGENTS.md', projectDir, ['AGENTS.md'], 0o644, mergeAgents),
      planFile('SKILL.md', projectDir, ['.agents', 'skills', 'taskoid', 'SKILL.md'], 0o644, (text) => (text === TASKOID_SKILL ? null : TASKOID_SKILL)),
    ];
  } catch (error) {
    if (error instanceof InitCodexError || error instanceof UnsafeFileError) return err(validation(`${error.message}; nothing was written`));
    return err(validation(`Cannot read the Codex setup: ${message(error)}; nothing was written`));
  }
  const files = planned.map(({ file, path, action }) => ({ file, path, action }));
  if (!options.dryRun) {
    for (const file of planned) {
      if (file.action === 'unchanged') continue;
      try {
        writeAtomically(file);
      } catch (error) {
        return err(validation(`Cannot write ${file.path}: ${message(error)}`, { files }));
      }
    }
  }
  return ok({ codexHome, projectDir, dryRun: options.dryRun, files });
};

export const initCodexLines = (report: InitCodexReport): string =>
  [
    ...report.files.map(({ action, path }) => `${report.dryRun && action !== 'unchanged' ? `would ${action}` : action}  ${path}`),
    report.dryRun ? 'Dry run: nothing was written.' : 'Restart Codex and approve the taskoid hooks in /hooks.',
  ].join('\n');
