import { existsSync, readFileSync } from 'node:fs';

import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';

import { waitForHealth } from './e2e-stack.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('health can become ready after 20 seconds inside an explicitly longer budget', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const request = vi.fn<typeof fetch>(async () => new Response(null, { status: Date.now() >= 25_000 ? 200 : 503 }));
  vi.stubGlobal('fetch', request);
  const pending = waitForHealth(29390, 30_000);
  await vi.advanceTimersByTimeAsync(25_200);
  await expect(pending).resolves.toBeUndefined();
  expect(request.mock.calls.length).toBeGreaterThan(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('an unresolved health request is aborted by the helper deadline', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  let observedSignal: AbortSignal | null = null;
  const request = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal === undefined || signal === null) return;
    observedSignal = signal;
    const abort = () => { reject(new DOMException('Aborted', 'AbortError')); };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  }));
  vi.stubGlobal('fetch', request);
  const pending = waitForHealth(29390, 1_000);
  const outcome = expect(pending).rejects.toThrow('did not become ready');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(observedSignal).not.toBeNull();
  expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await outcome;
  expect(request).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(([
  ['e2e-server.ts', 120_000],
  ['e2e-together-server.ts', 240_000],
  ['e2e-oauth-server.ts', 240_000],
  ['e2e-closed-server.ts', 240_000],
] as const).filter(([file]) => existsSync(new URL(file, import.meta.url))))('%s supplies an explicit slow-runner budget below its parent bound', (file, parentMs) => {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const constants = new Map<string, number>();
  const ownWaits: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && ts.isNumericLiteral(node.initializer)) {
      constants.set(node.name.text, Number(node.initializer.text));
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'waitForHealth') {
      const port = node.arguments[0];
      if (port !== undefined && ts.isIdentifier(port) && port.text === 'PORT') ownWaits.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  expect(ownWaits).toHaveLength(1);
  const argument = ownWaits[0]?.arguments[1];
  const budget = argument === undefined ? undefined : ts.isNumericLiteral(argument) ? Number(argument.text)
    : ts.isIdentifier(argument) ? constants.get(argument.text) : undefined;
  expect(budget).toBeGreaterThan(20_000);
  expect(budget).toBeLessThan(parentMs);
});
