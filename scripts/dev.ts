import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

import {
  DEV_CHILDREN,
  FORWARDED_SIGNALS,
  devStep,
  initialDevState,
  pnpmCommand,
  type DevChild,
  type DevEvent,
} from './dev-plan.js';

const pnpm = pnpmCommand(process.env, process.execPath);

const stack = spawnSync(pnpm.command, pnpm.args('db:up'), { stdio: 'inherit' });
if (stack.status !== 0) {
  process.stderr.write(`dev: db:up failed${stack.error ? `: ${stack.error.message}` : ''}\n`);
  process.exit(stack.status ?? 1);
}

const children = new Map<DevChild, ChildProcess>(
  DEV_CHILDREN.map((name) => [
    name,
    spawn(pnpm.command, pnpm.args(name), { stdio: ['ignore', 'inherit', 'inherit'], detached: true }),
  ]),
);

const signalGroup = (child: ChildProcess, signal: NodeJS.Signals): void => {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
};

let state = initialDevState;

const handle = (event: DevEvent): void => {
  const step = devStep(state, event);
  state = step.state;
  if (step.send !== null) {
    for (const name of step.send.to) {
      const child = children.get(name);
      if (child !== undefined) signalGroup(child, step.send.signal);
    }
  }
  if (step.exit !== null) process.exit(step.exit);
};

for (const [name, child] of children) {
  child.once('error', (cause) => {
    process.stderr.write(`dev: ${name} did not start: ${cause.message}\n`);
    handle({ kind: 'exit', child: name, code: 1, signal: null });
  });
  child.once('exit', (code, signal) => handle({ kind: 'exit', child: name, code, signal }));
}

for (const signal of FORWARDED_SIGNALS) {
  process.on(signal, () => handle({ kind: 'signal', signal }));
}
