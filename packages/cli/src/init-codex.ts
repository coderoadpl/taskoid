import { randomBytes } from 'node:crypto';
import { closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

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
interface InitCodexIo { rename: (from: string, to: string) => void }

interface PlannedFile extends InitCodexFile { target: string; content: string; mode: number; directoryMode: number; directories: string[] }

const jsonObjectSchema = z.record(z.string(), z.unknown());
type JsonObject = z.infer<typeof jsonObjectSchema>;
const hookGroupSchema = z.looseObject({ matcher: z.unknown().optional(), hooks: z.array(z.unknown()).optional() });

class InitCodexError extends Error {}

const osCode = (error: unknown) => z.object({ code: z.string() }).safeParse(error).data?.code;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
  const ours = parsed.flatMap((group) => (group.hooks ?? []).filter(isOurHook).map((handler) => ({ group, handler })));
  const [only] = ours;
  if (ours.length === 1 && only !== undefined && only.group.matcher === undefined && sameJson(only.handler, ourHandler(event))) return groups.data;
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

const linkTargetInside = (root: string, path: string): string => {
  let stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if (osCode(error) === 'ENOENT') return path;
    throw error;
  }
  if (!stats.isSymbolicLink()) return path;
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new UnsafeFileError(`${path} is a symbolic link that does not resolve`);
  }
  const inside = relative(root, real);
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new UnsafeFileError(`${path} links outside ${root}`);
  const parts = inside.split(sep);
  for (const index of parts.slice(0, -1).keys()) assertRealDirectory(join(root, ...parts.slice(0, index + 1)));
  if (!lstatSync(real).isFile()) throw new UnsafeFileError(`${path} does not link to a regular file`);
  return real;
};

const planFile = (
  file: InitCodexFileName, root: string, segments: readonly string[], defaultMode: number, merge: (text: string | null) => string | null,
  followLinkInside = false,
): PlannedFile => {
  const directories = segments.slice(0, -1).map((_, index) => join(root, ...segments.slice(0, index + 1)));
  for (const directory of [root, ...directories]) assertRealDirectory(directory);
  const path = join(root, ...segments);
  const target = followLinkInside ? linkTargetInside(root, path) : path;
  const existing = readExisting(target);
  const content = merge(existing?.text ?? null);
  const action: InitCodexAction = existing === null ? 'create' : content === null ? 'unchanged' : 'update';
  return {
    file, path, target, action, content: content ?? existing?.text ?? '', mode: existing?.mode ?? defaultMode,
    directoryMode: defaultMode === 0o600 ? 0o700 : 0o755, directories: [root, ...directories],
  };
};

const temporaryFor = (path: string): string => `${path}.taskoid-${randomBytes(6).toString('hex')}.tmp`;

const writeTemporary = (path: string, content: string | Buffer, mode: number): string => {
  const temporary = temporaryFor(path);
  try {
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
    try {
      fchmodSync(fd, mode);
      writeFileSync(fd, content);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return temporary;
};

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (osCode(error) === 'ENOENT') return false;
    throw error;
  }
};

const stage = (planned: PlannedFile, created: string[]): string => {
  for (const [index, directory] of planned.directories.entries()) {
    if (!exists(directory)) {
      mkdirSync(directory, { mode: planned.directoryMode, recursive: index === 0 });
      created.push(directory);
    }
    assertRealDirectory(directory);
  }
  return writeTemporary(planned.target, planned.content, planned.mode);
};

const removeCreated = (created: readonly string[]): void => {
  for (const directory of [...created].reverse()) {
    try {
      rmdirSync(directory);
    } catch {
      continue;
    }
  }
};

interface Staged { planned: PlannedFile; temporary: string; backup: { bytes: Buffer; mode: number } | null }

const backupOf = (planned: PlannedFile): Staged['backup'] => {
  if (planned.action === 'create') return null;
  return { bytes: readFileSync(planned.target), mode: lstatSync(planned.target).mode & 0o777 };
};

const restore = (staged: Staged): void => {
  if (staged.backup === null) {
    rmSync(staged.planned.target, { force: true });
    return;
  }
  renameSync(writeTemporary(staged.planned.target, staged.backup.bytes, staged.backup.mode), staged.planned.target);
};

const DEFAULT_IO: InitCodexIo = { rename: renameSync };

const apply = (planned: readonly PlannedFile[], files: readonly InitCodexFile[], io: InitCodexIo): Result<null, AppError> => {
  const staged: Staged[] = [];
  const created: string[] = [];
  for (const file of planned) {
    try {
      staged.push({ planned: file, temporary: stage(file, created), backup: backupOf(file) });
    } catch (error) {
      for (const done of staged) rmSync(done.temporary, { force: true });
      removeCreated(created);
      return err(validation(`Cannot write ${file.path}: ${message(error)}; nothing was written`, { files, applied: [], rolledBack: [], failed: file.path }));
    }
  }
  const committed: Staged[] = [];
  for (const [index, item] of staged.entries()) {
    try {
      io.rename(item.temporary, item.planned.target);
      committed.push(item);
    } catch (error) {
      const rolledBack: string[] = [];
      for (const done of [...committed].reverse()) {
        try {
          restore(done);
          rolledBack.push(done.planned.path);
        } catch {
          continue;
        }
      }
      for (const pending of staged.slice(index)) rmSync(pending.temporary, { force: true });
      if (rolledBack.length === committed.length) removeCreated(created);
      const applied = committed.map((done) => done.planned.path);
      const kept = applied.length - rolledBack.length;
      return err(validation(
        `Cannot write ${item.planned.path}: ${message(error)}; ${kept === 0 ? 'every earlier write was rolled back' : `${String(kept)} earlier write(s) could not be rolled back`}`,
        { files, applied, rolledBack, failed: item.planned.path },
      ));
    }
  }
  return ok(null);
};

export const defaultCodexHome = (env: Readonly<Record<string, string | undefined>>, home: string): string => {
  const configured = env['CODEX_HOME']?.trim();
  return configured === undefined || configured === '' ? join(home, '.codex') : configured;
};

export const initCodex = (options: InitCodexOptions, io: InitCodexIo = DEFAULT_IO): Result<InitCodexReport, AppError> => {
  let codexHome: string;
  let projectDir: string;
  let planned: PlannedFile[];
  try {
    codexHome = realRoot(options.codexHome);
    projectDir = realRoot(options.projectDir);
    planned = [
      planFile('hooks.json', codexHome, ['hooks.json'], 0o600, mergeHooks),
      planFile('config.toml', codexHome, ['config.toml'], 0o600, mergeConfig),
      planFile('AGENTS.md', projectDir, ['AGENTS.md'], 0o644, mergeAgents, true),
      planFile('SKILL.md', projectDir, ['.agents', 'skills', 'taskoid', 'SKILL.md'], 0o644, (text) => (text === TASKOID_SKILL ? null : TASKOID_SKILL)),
    ];
  } catch (error) {
    if (error instanceof InitCodexError || error instanceof UnsafeFileError) return err(validation(`${error.message}; nothing was written`));
    return err(validation(`Cannot read the Codex setup: ${message(error)}; nothing was written`));
  }
  const files = planned.map(({ file, path, action }) => ({ file, path, action }));
  if (!options.dryRun) {
    const applied = apply(planned.filter((file) => file.action !== 'unchanged'), files, io);
    if (!applied.ok) return applied;
  }
  return ok({ codexHome, projectDir, dryRun: options.dryRun, files });
};

export const initCodexLines = (report: InitCodexReport): string =>
  [
    ...report.files.map(({ action, path }) => `${report.dryRun && action !== 'unchanged' ? `would ${action}` : action}  ${path}`),
    report.dryRun ? 'Dry run: nothing was written.' : 'Restart Codex and approve the taskoid hooks in /hooks.',
  ].join('\n');
