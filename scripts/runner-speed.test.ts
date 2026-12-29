import { describe, expect, it, vi } from 'vitest';

import { setup } from './integration-speed-setup.js';
import {
  assertNfrBudget,
  checkNfrBudget,
  computeRunnerSpeed,
  formatRunnerSpeed,
  getRunnerSpeed,
  HARD_TIMEOUT_CAP_MS,
  integrationTimeout,
  MAX_TIMEOUT_SCALE,
  measureRunnerSpeed,
  NFR_MAX_SLOWDOWN,
  parseRunnerSpeed,
  REFERENCE_BASELINE_MS,
  RUNNER_SPEED_ENV,
  scaleTimeout,
  type RunnerSpeed,
} from './runner-speed.js';

const normalSpeed: RunnerSpeed = {
  wallMs: 50,
  cpuMs: 50,
  baselineMs: REFERENCE_BASELINE_MS,
  slowdownFactor: 1,
};

const starvedSpeed: RunnerSpeed = {
  wallMs: 360,
  cpuMs: 50,
  baselineMs: REFERENCE_BASELINE_MS,
  slowdownFactor: 7.2,
};

describe('runner-speed', () => {
  it('computes normal and starved slowdown factors from CPU samples', () => {
    expect(computeRunnerSpeed([
      { wallMs: 45, cpuMs: 45 },
      { wallMs: 50, cpuMs: 49 },
      { wallMs: 48, cpuMs: 48 },
    ], 75)).toEqual({
      wallMs: 48,
      cpuMs: 48,
      baselineMs: 75,
      slowdownFactor: 1,
    });

    const throttled = computeRunnerSpeed([
      { wallMs: 350, cpuMs: 50 },
      { wallMs: 360, cpuMs: 50 },
      { wallMs: 370, cpuMs: 50 },
    ], 75);
    expect(throttled.slowdownFactor).toBeCloseTo(7.2, 5);

    const evenSamples = computeRunnerSpeed([
      { wallMs: 300, cpuMs: 300 },
      { wallMs: 450, cpuMs: 450 },
    ], 75);
    expect(evenSamples.slowdownFactor).toBeCloseTo(5, 5);

    expect(() => computeRunnerSpeed([])).toThrow('at least one sample');
  });

  it('measures real CPU reference and parses serialized speed safely', () => {
    const measured = measureRunnerSpeed();
    expect(measured.wallMs).toBeGreaterThan(0);
    expect(measured.slowdownFactor).toBeGreaterThanOrEqual(1);
    expect(parseRunnerSpeed(JSON.stringify(measured))).toEqual(measured);
    expect(parseRunnerSpeed(undefined)).toBeNull();
    expect(parseRunnerSpeed('')).toBeNull();
    expect(parseRunnerSpeed('not-json')).toBeNull();
    expect(parseRunnerSpeed('{"wallMs":-1}')).toBeNull();
    expect(formatRunnerSpeed(normalSpeed)).toContain('slowdown=1.00x');
  });

  it('reuses serialized env speed and populates it when missing', () => {
    const env: NodeJS.ProcessEnv = { [RUNNER_SPEED_ENV]: JSON.stringify(starvedSpeed) };
    expect(getRunnerSpeed(env)).toEqual(starvedSpeed);

    const freshEnv: NodeJS.ProcessEnv = {};
    const fresh = getRunnerSpeed(freshEnv);
    expect(parseRunnerSpeed(freshEnv[RUNNER_SPEED_ENV])).toEqual(fresh);
  });

  it('scales timeouts by slowdown factor with a hard upper bound', () => {
    expect(scaleTimeout(5_000, normalSpeed)).toBe(5_000);
    expect(scaleTimeout(5_000, starvedSpeed)).toBe(36_000);
    expect(scaleTimeout(10_000, { ...starvedSpeed, slowdownFactor: 25 })).toBe(10_000 * MAX_TIMEOUT_SCALE);
    expect(scaleTimeout(120_000, { ...starvedSpeed, slowdownFactor: 8 })).toBe(HARD_TIMEOUT_CAP_MS);
    expect(scaleTimeout(10_000, starvedSpeed, 20_000)).toBe(20_000);
    expect(scaleTimeout(0, normalSpeed)).toBe(1);

    const prior = process.env[RUNNER_SPEED_ENV];
    try {
      process.env['TASKOID_RUNNER_SPEED'] = JSON.stringify(starvedSpeed);
      expect(integrationTimeout(10_000)).toBe(72_000);
    } finally {
      if (prior === undefined) delete process.env['TASKOID_RUNNER_SPEED'];
      else process.env['TASKOID_RUNNER_SPEED'] = prior;
    }
  });

  it('never silently scales NFR budgets and names a starved machine on failure', () => {
    expect(checkNfrBudget({ label: 'Portfolio', budgetMs: 1000, observedMs: 250 }, normalSpeed)).toBeNull();
    expect(() => assertNfrBudget({ label: 'Portfolio', budgetMs: 1000, observedMs: 250 }, normalSpeed)).not.toThrow();

    const regression = checkNfrBudget({ label: 'Portfolio', budgetMs: 1000, observedMs: 1250, details: 'min 1250 ms' }, normalSpeed);
    expect(regression).toContain('NFR budget exceeded');
    expect(regression).toContain('normal runner');
    expect(regression).toContain('min 1250 ms');
    expect(() => assertNfrBudget({ label: 'Portfolio', budgetMs: 1000, observedMs: 1250 }, normalSpeed)).toThrow('NFR budget exceeded');

    const tooSlowEvenIfUnder = checkNfrBudget({ label: 'Portfolio', budgetMs: 1000, observedMs: 400 }, starvedSpeed);
    expect(tooSlowEvenIfUnder).toContain('Runner too slow to judge NFR budget');
    expect(tooSlowEvenIfUnder).toContain('Starved machine, not a query regression');
    expect(tooSlowEvenIfUnder).toContain(`<= ${NFR_MAX_SLOWDOWN.toFixed(1)}x`);

    const tooSlowAndOver = checkNfrBudget({ label: 'Overview', budgetMs: 1000, observedMs: 2500, details: '2500 ms' }, starvedSpeed);
    expect(tooSlowAndOver).toContain('Runner too slow to judge NFR budget');
    expect(tooSlowAndOver).toContain('2500 ms');
    expect(() => assertNfrBudget({ label: 'Overview', budgetMs: 1000, observedMs: 2500 }, starvedSpeed)).toThrow('Runner too slow to judge NFR budget');
  });

  it('integration-speed-setup populates TASKOID_RUNNER_SPEED once and logs it', () => {
    const prior = process.env[RUNNER_SPEED_ENV];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      delete process.env['TASKOID_RUNNER_SPEED'];
      setup();
      const first = parseRunnerSpeed(process.env[RUNNER_SPEED_ENV]);
      expect(first).not.toBeNull();
      expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining('[integration] runner CPU reference:'));

      process.env['TASKOID_RUNNER_SPEED'] = JSON.stringify(starvedSpeed);
      setup();
      expect(parseRunnerSpeed(process.env[RUNNER_SPEED_ENV])).toEqual(starvedSpeed);
    } finally {
      writeSpy.mockRestore();
      if (prior === undefined) delete process.env['TASKOID_RUNNER_SPEED'];
      else process.env['TASKOID_RUNNER_SPEED'] = prior;
    }
  });
});
