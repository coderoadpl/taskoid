import { execFileSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { basename, dirname, sep } from 'node:path';
import {
  err, internal, isHttpsUrl, isT3InternalUri, ok, resumeAgentKindSchema, resumeArgv, safeResumeSessionIdSchema,
  type AppError, type Result, type WorkLogOpen,
} from '@taskoid/domain';

export type OpenStep =
  | { kind: 'run'; argv: string[]; cwd: string | null }
  | { kind: 'copy'; text: string; label: string };

export type OpenExecutor = (argv: readonly string[], cwd: string | null) => Promise<number>;

export interface OpenOutcome {
  open: WorkLogOpen;
  step: OpenStep;
  ran: boolean;
}

export interface OpenPlace {
  localHost: string;
  platform: NodeJS.Platform;
  trustedRoots: readonly string[];
  realDirectory: (path: string) => string | null;
}

export const realDirectory = (path: string): string | null => {
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
};

const gitPath = (cwd: string, args: readonly string[]): string | null => {
  try {
    const output = execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return output === '' ? null : output;
  } catch {
    return null;
  }
};

export const localTrustedRoots = (cwd: string): string[] => {
  const commonDir = gitPath(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const candidates = [cwd, gitPath(cwd, ['rev-parse', '--show-toplevel']), commonDir !== null && basename(commonDir) === '.git' ? dirname(commonDir) : null];
  return [...new Set(candidates.flatMap((candidate) => {
    const real = candidate === null ? null : realDirectory(candidate);
    return real === null ? [] : [real];
  }))];
};

const isWithin = (path: string, root: string) => path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);

const urlOpener = (platform: NodeJS.Platform, url: string): string[] => {
  if (platform === 'darwin') return ['open', url];
  if (platform === 'win32') return ['explorer.exe', url];
  return ['xdg-open', url];
};

const urlStep = (url: string, platform: NodeJS.Platform): OpenStep =>
  isHttpsUrl(url) && !isT3InternalUri(url)
    ? { kind: 'run', argv: urlOpener(platform, url), cwd: null }
    : { kind: 'copy', text: url, label: 'Link (not an https URL, not opened)' };

const terminalStep = (open: Extract<WorkLogOpen, { kind: 'terminal' }>, place: OpenPlace): OpenStep => {
  const agentKind = resumeAgentKindSchema.safeParse(open.agentKind);
  const sessionId = safeResumeSessionIdSchema.safeParse(open.sessionId);
  if (!agentKind.success || !sessionId.success) return { kind: 'copy', text: JSON.stringify(open.sessionId), label: 'Session id (not safe to resume)' };
  const argv = resumeArgv(agentKind.data, sessionId.data);
  const command = argv.join(' ');
  const where = open.cwd === null ? '' : ` in ${open.cwd}`;
  if (open.host !== place.localHost && open.host !== 'localhost') return { kind: 'copy', text: command, label: `Resume on ${open.host}${where}` };
  if (open.cwd === null) return { kind: 'run', argv, cwd: null };
  const cwd = place.realDirectory(open.cwd);
  return cwd !== null && place.trustedRoots.some((root) => isWithin(cwd, root))
    ? { kind: 'run', argv, cwd }
    : { kind: 'copy', text: command, label: `Resume${where} (not a directory under a trusted root, not run)` };
};

export const planOpen = (open: WorkLogOpen, place: OpenPlace): OpenStep => {
  if (open.kind === 'url') return urlStep(open.url, place.platform);
  if (open.kind === 'copy') return { kind: 'copy', text: open.text, label: open.label };
  return terminalStep(open, place);
};

export const runOpen = async (open: WorkLogOpen, options: OpenPlace & { print: boolean; execute: OpenExecutor }):
  Promise<Result<OpenOutcome, AppError>> => {
  const step = planOpen(open, options);
  if (options.print || step.kind === 'copy') return ok({ open, step, ran: false });
  const code = await options.execute(step.argv, step.cwd);
  return code === 0 ? ok({ open, step, ran: true }) : err(internal(`${step.argv[0] ?? 'command'} exited with code ${String(code)}`));
};

export const describeOpen = ({ step, ran }: OpenOutcome): string => {
  if (step.kind === 'copy') return `${step.label}: ${step.text}`;
  return `${ran ? 'opened' : 'run'}: ${step.argv.join(' ')}${step.cwd === null ? '' : ` (in ${step.cwd})`}`;
};
