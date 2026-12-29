import { describe, expect, it, vi } from 'vitest';

import {
  assertWithinBudget,
  formatCpuReference,
  measureCpuReference,
  type CpuReference,
} from './runner-speed.js';

describe('runner-speed', () => {
  it('measures deterministic plain-JS CPU work and formats raw wall and CPU time', async ({ annotate }) => {
    const first = measureCpuReference();
    const second = measureCpuReference();
    expect(first.checksum).toBe(second.checksum);
    expect(first.wallMs).toBeGreaterThan(0);
    expect(first.cpuMs).toBeGreaterThanOrEqual(0);
    const formatted = formatCpuReference(first);
    await annotate(formatted, 'CPU reference');
    expect(formatted).toContain('wall=');
    expect(formatted).toContain('cpu=');
    expect(formatted).toContain('wall/cpu=');
    expect(formatted).toContain('compare with the "CPU reference" notice of a green check job');
    expect(formatted).not.toContain('normal runner');
  });

  it('passes without measuring when observed time is inside the budget', () => {
    const measure = vi.fn<() => CpuReference>();
    expect(() => assertWithinBudget('Portfolio', 1000, 450, 'min 450 ms', measure)).not.toThrow();
    expect(measure).not.toHaveBeenCalled();
  });

  it('fails with raw CPU reference on a miss and never claims normal runner', () => {
    const slowSample: CpuReference = { wallMs: 520, cpuMs: 65, checksum: 1 };
    const measure = vi.fn<() => CpuReference>(() => slowSample);
    let thrown: unknown;
    try {
      assertWithinBudget('Overview', 1000, 1250.4, 'Overview took 1250.4 ms', measure);
    } catch (error) {
      thrown = error;
    }
    expect(measure).toHaveBeenCalledTimes(1);
    expect(thrown).toBeInstanceOf(Error);
    const message = thrown instanceof Error ? thrown.message : '';
    expect(message).toContain('Budget exceeded (Overview): observed 1250.4 ms >= 1000 ms.');
    expect(message).toContain('wall=520.0 ms, cpu=65.0 ms, wall/cpu=8.00x');
    expect(message).toContain('compare with the "CPU reference" notice of a green check job');
    expect(message).toContain('Overview took 1250.4 ms');
    expect(message).not.toContain('normal runner');
  });

  it('also fails on a miss without optional details', () => {
    expect(() => assertWithinBudget('Portfolio', 1000, 1000)).toThrow(/Budget exceeded \(Portfolio\): observed 1000\.0 ms >= 1000 ms\./);
  });
});
