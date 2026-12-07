import { randomBytes } from 'node:crypto';
import { closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { err, ok, validation, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

import { assertRealDirectory, osCode, readRegularFile, UnsafeFileError } from './safe-file.js';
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
interface InitCodexIo { rename: (from: string, to: string) => void; readFile?: (path: string) => Buffer }

interface PlannedFile extends InitCodexFile { target: string; content: string; mode: number; directoryMode: number; directories: string[] }

const jsonObjectSchema = z.record(z.string(), z.unknown());
type JsonObject = z.infer<typeof jsonObjectSchema>;
const hookGroupSchema = z.looseObject({ matcher: z.unknown().optional(), hooks: z.array(z.unknown()).optional() });

class InitCodexError extends Error {}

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

const chain = (root: string, parts: readonly string[]): string[] => [root, ...parts.map((_, index) => join(root, ...parts.slice(0, index + 1)))];

const planFile = (
  file: InitCodexFileName, root: string, segments: readonly string[], defaultMode: number, merge: (text: string | null) => string | null,
  followLinkInside = false,
): PlannedFile => {
  for (const directory of chain(root, segments.slice(0, -1))) assertRealDirectory(directory);
  const path = join(root, ...segments);
  const target = followLinkInside ? linkTargetInside(root, path) : path;
  const inside = relative(root, dirname(target));
  const directories = chain(root, inside === '' ? [] : inside.split(sep));
  for (const directory of directories) assertRealDirectory(directory);
  const existing = readExisting(target);
  const content = merge(existing?.text ?? null);
  const action: InitCodexAction = existing === null ? 'create' : content === null ? 'unchanged' : 'update';
  return {
    file, path, target, action, content: content ?? existing?.text ?? '', mode: existing?.mode ?? defaultMode,
    directoryMode: defaultMode === 0o600 ? 0o700 : 0o755, directories,
  };
};

const assertNoCollision = (codexHome: string, projectDir: string, planned: readonly PlannedFile[]): void => {
  if (codexHome === projectDir) throw new InitCodexError(`the Codex home and the project are the same directory (${codexHome}); their targets collide`);
  const seen = new Map<string, string>();
  for (const file of planned) {
    const other = seen.get(file.target);
    if (other !== undefined) throw new InitCodexError(`${other} and ${file.file} both resolve to ${file.target}; targets collide`);
    seen.set(file.target, file.file);
  }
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

const missingAncestors = (directory: string): string[] => {
  const missing: string[] = [];
  for (let current = directory; !exists(current); current = dirname(current)) {
    missing.unshift(current);
    if (dirname(current) === current) break;
  }
  return missing;
};

const assertNotLink = (path: string): void => {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new UnsafeFileError(`${path} is a symbolic link`);
  } catch (error) {
    if (osCode(error) !== 'ENOENT') throw error;
  }
};

const verifyTarget = (planned: PlannedFile): void => {
  for (const directory of planned.directories) assertRealDirectory(directory);
  assertNotLink(planned.target);
};

const stage = (planned: PlannedFile, created: string[]): string => {
  for (const directory of planned.directories) {
    for (const missing of missingAncestors(directory)) {
      mkdirSync(missing, { mode: planned.directoryMode });
      created.push(missing);
    }
    assertRealDirectory(directory);
  }
  verifyTarget(planned);
  return writeTemporary(planned.target, planned.content, planned.mode);
};

const removeTemporary = (temporary: string, cleanupErrors: string[]): void => {
  try {
    rmSync(temporary, { force: true });
  } catch (error) {
    cleanupErrors.push(`${temporary}: ${message(error)}`);
  }
};

const removeCreated = (created: readonly string[], cleanupErrors: string[]): void => {
  for (const directory of [...created].reverse()) {
    try {
      rmdirSync(directory);
    } catch (error) {
      cleanupErrors.push(`${directory}: ${message(error)}`);
    }
  }
};

const leftovers = (cleanupErrors: readonly string[]): string => (cleanupErrors.length === 0 ? '' : `; ${String(cleanupErrors.length)} leftover path(s) could not be removed`);

interface Staged { planned: PlannedFile; temporary: string; backup: { bytes: Buffer; mode: number } | null }

const backupOf = (planned: PlannedFile, io: InitCodexIo): Staged['backup'] => {
  if (planned.action === 'create') return null;
  assertNotLink(planned.target);
  return { bytes: (io.readFile ?? readFileSync)(planned.target), mode: lstatSync(planned.target).mode & 0o777 };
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
      const backup = backupOf(file, io);
      staged.push({ planned: file, temporary: stage(file, created), backup });
    } catch (error) {
      const cleanupErrors: string[] = [];
      for (const done of staged) removeTemporary(done.temporary, cleanupErrors);
      removeCreated(created, cleanupErrors);
      return err(validation(
        `Cannot write ${file.path}: ${message(error)}${cleanupErrors.length === 0 ? '; nothing was written' : leftovers(cleanupErrors)}`,
        { files, applied: [], rolledBack: [], failed: file.path, cleanupErrors },
      ));
    }
  }
  const committed: Staged[] = [];
  for (const [index, item] of staged.entries()) {
    try {
      verifyTarget(item.planned);
      io.rename(item.temporary, item.planned.target);
      committed.push(item);
    } catch (error) {
      const cleanupErrors: string[] = [];
      const rolledBack: string[] = [];
      for (const done of [...committed].reverse()) {
        try {
          restore(done);
          rolledBack.push(done.planned.path);
        } catch {
          continue;
        }
      }
      for (const pending of staged.slice(index)) removeTemporary(pending.temporary, cleanupErrors);
      if (rolledBack.length === committed.length) removeCreated(created, cleanupErrors);
      const applied = committed.map((done) => done.planned.path);
      const kept = applied.length - rolledBack.length;
      return err(validation(
        `Cannot write ${item.planned.path}: ${message(error)}; ${kept === 0 ? 'every earlier write was rolled back' : `${String(kept)} earlier write(s) could not be rolled back`}${leftovers(cleanupErrors)}`,
        { files, applied, rolledBack, failed: item.planned.path, cleanupErrors },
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
    assertNoCollision(codexHome, projectDir, planned);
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
