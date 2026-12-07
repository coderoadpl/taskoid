import { err, internal, ok, type AppError, type Result, type WorkLogOpen } from '@taskoid/domain';

export type OpenStep =
  | { kind: 'run'; argv: string[]; cwd: string | null }
  | { kind: 'copy'; text: string; label: string };

export type OpenExecutor = (argv: readonly string[], cwd: string | null) => Promise<number>;

export interface OpenOutcome {
  open: WorkLogOpen;
  step: OpenStep;
  ran: boolean;
}

const urlOpener = (platform: NodeJS.Platform, url: string): string[] => {
  if (platform === 'darwin') return ['open', url];
  if (platform === 'win32') return ['explorer.exe', url];
  return ['xdg-open', url];
};

export const planOpen = (open: WorkLogOpen, localHost: string, platform: NodeJS.Platform): OpenStep => {
  if (open.kind === 'url') return { kind: 'run', argv: urlOpener(platform, open.url), cwd: null };
  if (open.kind === 'copy') return { kind: 'copy', text: open.text, label: open.label };
  return open.host === localHost || open.host === 'localhost'
    ? { kind: 'run', argv: open.argv, cwd: open.cwd }
    : { kind: 'run', argv: open.remoteArgv, cwd: null };
};

export const runOpen = async (open: WorkLogOpen, options: { localHost: string; platform: NodeJS.Platform; print: boolean; execute: OpenExecutor }):
  Promise<Result<OpenOutcome, AppError>> => {
  const step = planOpen(open, options.localHost, options.platform);
  if (options.print || step.kind === 'copy') return ok({ open, step, ran: false });
  const code = await options.execute(step.argv, step.cwd);
  return code === 0 ? ok({ open, step, ran: true }) : err(internal(`${step.argv[0] ?? 'command'} exited with code ${String(code)}`));
};

export const describeOpen = ({ step, ran }: OpenOutcome): string => {
  if (step.kind === 'copy') return `${step.label}: ${step.text}`;
  return `${ran ? 'opened' : 'run'}: ${step.argv.join(' ')}${step.cwd === null ? '' : ` (in ${step.cwd})`}`;
};
