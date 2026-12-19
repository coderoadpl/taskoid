import { expect, it } from 'vitest';

import { runProbe } from './probe-process.js';

const options = { cwd: import.meta.dirname, encoding: 'utf8', timeout: 4_000 } as const;

it('keeps the worker event loop responsive while a probe runs', async () => {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 10);
  try {
    const run = await runProbe(process.execPath, ['-e', 'setTimeout(() => process.stdout.write("done"), 150)'], options);
    expect(run).toEqual({ status: 0, stdout: 'done', stderr: '' });
    expect(ticks).toBeGreaterThan(0);
  } finally {
    clearInterval(timer);
  }
});

it('returns nonzero probe results with stdout and stderr intact', async () => {
  const run = await runProbe(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 2;'], options);
  expect(run).toEqual({ status: 2, stdout: 'out', stderr: 'err' });
});

it('rejects a missing executable rather than treating it as an expected gate failure', async () => {
  await expect(runProbe('/taskoid-missing-probe', ['--flag'], options)).rejects.toMatchObject({
    code: 'ENOENT', message: expect.stringContaining('Probe failed: /taskoid-missing-probe --flag\nstatus=ENOENT'),
  });
});

it('kills a timed-out probe even when it ignores SIGTERM', async () => {
  const hung = runProbe(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); process.stdout.write("half"); process.stderr.write("stalled"); setInterval(() => {}, 1000)'], { ...options, timeout: 500 });
  await expect(hung).rejects.toMatchObject({ killed: true, signal: 'SIGKILL', stdout: 'half', stderr: 'stalled' });
  await expect(hung).rejects.toThrow(/status=null signal=SIGKILL killed=true timeout=500ms\n--- stderr \(7 chars\) ---\nstalled\n--- stdout \(4 chars\) ---\nhalf$/u);
});

it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('rejects an unbounded timeout %s', async (timeout) => {
  await expect(runProbe(process.execPath, [], { ...options, timeout })).rejects.toThrow(RangeError);
});
