import { constants } from 'node:os';

export const DEV_CHILDREN = ['dev:server', 'dev:web'] as const;
export type DevChild = (typeof DEV_CHILDREN)[number];

export const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
export type ForwardedSignal = (typeof FORWARDED_SIGNALS)[number];

export interface PnpmCommand {
  readonly command: string;
  readonly args: (script: string) => string[];
}

export const pnpmCommand = (env: NodeJS.ProcessEnv, nodePath: string): PnpmCommand => {
  const execPath = env['npm_execpath'];
  return execPath !== undefined && /pnpm/.test(execPath)
    ? { command: nodePath, args: (script) => [execPath, 'run', script] }
    : { command: 'pnpm', args: (script) => ['run', script] };
};

export const exitCodeOf = (code: number | null, signal: NodeJS.Signals | null): number => {
  if (code !== null) return code;
  if (signal !== null) return 128 + constants.signals[signal];
  return 1;
};

export interface DevState {
  readonly running: readonly DevChild[];
  readonly exitCode: number | undefined;
}

export type DevEvent =
  | { readonly kind: 'signal'; readonly signal: ForwardedSignal }
  | { readonly kind: 'exit'; readonly child: DevChild; readonly code: number | null; readonly signal: NodeJS.Signals | null };

export interface DevStep {
  readonly state: DevState;
  readonly send: { readonly signal: NodeJS.Signals; readonly to: readonly DevChild[] } | null;
  readonly exit: number | null;
}

export const initialDevState: DevState = { running: DEV_CHILDREN, exitCode: undefined };

export const devStep = (state: DevState, event: DevEvent): DevStep => {
  if (event.kind === 'signal') {
    const exitCode = state.exitCode ?? exitCodeOf(null, event.signal);
    return {
      state: { ...state, exitCode },
      send: state.running.length === 0 ? null : { signal: event.signal, to: state.running },
      exit: state.running.length === 0 ? exitCode : null,
    };
  }
  const running = state.running.filter((child) => child !== event.child);
  const firstExit = state.exitCode === undefined;
  const exitCode = state.exitCode ?? exitCodeOf(event.code, event.signal);
  return {
    state: { running, exitCode },
    send: firstExit && running.length > 0 ? { signal: 'SIGTERM', to: running } : null,
    exit: running.length === 0 ? exitCode : null,
  };
};
