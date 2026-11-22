import { constants } from 'node:os';

import { describe, expect, it } from 'vitest';

import { devStep, exitCodeOf, initialDevState, pnpmCommand, type DevState } from './dev-plan.js';

describe('pnpmCommand', () => {
  it('re-enters the running pnpm through node when pnpm launched the script', () => {
    const pnpm = pnpmCommand({ npm_execpath: '/opt/pnpm/bin/pnpm.cjs' }, '/usr/bin/node');
    expect(pnpm.command).toBe('/usr/bin/node');
    expect(pnpm.args('db:up')).toEqual(['/opt/pnpm/bin/pnpm.cjs', 'run', 'db:up']);
  });

  it('falls back to pnpm on PATH otherwise', () => {
    for (const env of [{}, { npm_execpath: '/usr/lib/npm/bin/npm-cli.js' }]) {
      const pnpm = pnpmCommand(env, '/usr/bin/node');
      expect(pnpm.command).toBe('pnpm');
      expect(pnpm.args('dev:web')).toEqual(['run', 'dev:web']);
    }
  });
});

describe('exitCodeOf', () => {
  it('keeps an exit code, maps a signal to 128 + its number and defaults to 1', () => {
    expect(exitCodeOf(0, null)).toBe(0);
    expect(exitCodeOf(3, null)).toBe(3);
    expect(exitCodeOf(null, 'SIGINT')).toBe(128 + constants.signals.SIGINT);
    expect(exitCodeOf(null, null)).toBe(1);
  });
});

describe('devStep', () => {
  it('stops the sibling when one child exits and exits with the first code once both are gone', () => {
    const first = devStep(initialDevState, { kind: 'exit', child: 'dev:server', code: 2, signal: null });
    expect(first.send).toEqual({ signal: 'SIGTERM', to: ['dev:web'] });
    expect(first.exit).toBeNull();
    const second = devStep(first.state, { kind: 'exit', child: 'dev:web', code: null, signal: 'SIGTERM' });
    expect(second.send).toBeNull();
    expect(second.exit).toBe(2);
  });

  it('forwards a signal to every running child and exits with its code after they stop', () => {
    const forwarded = devStep(initialDevState, { kind: 'signal', signal: 'SIGINT' });
    expect(forwarded.send).toEqual({ signal: 'SIGINT', to: ['dev:server', 'dev:web'] });
    expect(forwarded.exit).toBeNull();
    const webGone = devStep(forwarded.state, { kind: 'exit', child: 'dev:web', code: 0, signal: null });
    expect(webGone.send).toBeNull();
    const serverGone = devStep(webGone.state, { kind: 'exit', child: 'dev:server', code: 0, signal: null });
    expect(serverGone.exit).toBe(128 + constants.signals.SIGINT);
  });

  it('exits at once on a signal when nothing is running', () => {
    const idle: DevState = { running: [], exitCode: undefined };
    expect(devStep(idle, { kind: 'signal', signal: 'SIGTERM' })).toEqual({
      state: { running: [], exitCode: 128 + constants.signals.SIGTERM },
      send: null,
      exit: 128 + constants.signals.SIGTERM,
    });
  });

  it('ignores a repeated exit of a child that is already gone', () => {
    const first = devStep(initialDevState, { kind: 'exit', child: 'dev:web', code: 1, signal: null });
    const repeat = devStep(first.state, { kind: 'exit', child: 'dev:web', code: 1, signal: null });
    expect(repeat).toEqual({ state: { running: ['dev:server'], exitCode: 1 }, send: null, exit: null });
  });
});
