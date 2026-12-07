import { describe, expect, it } from 'vitest';

import { streamExchange } from './mcp-sse.js';

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('streamExchange', () => {
  it('writes notifications, the reply and a done marker, then closes', async () => {
    const response = streamExchange(new AbortController().signal, async (_signal, send) => {
      send({ method: 'n' });
      return { id: 1, result: {} };
    }, { failure: true });
    expect(await response.text()).toBe('event: message\ndata: {"method":"n"}\n\nevent: message\ndata: {"id":1,"result":{}}\n\n: done\n\n');
  });

  it('streams the failure reply when the run rejects', async () => {
    const response = streamExchange(new AbortController().signal, async () => {
      throw new Error('boom');
    }, { failure: true });
    expect(await response.text()).toBe('event: message\ndata: {"failure":true}\n\n: done\n\n');
  });

  it('survives a client abort before the run resolves and aborts the run', async () => {
    const outer = new AbortController();
    const reply = deferred<unknown>();
    let runSignal: AbortSignal | undefined;
    let sendLater: (message: unknown) => void = () => undefined;
    const response = streamExchange(outer.signal, async (signal, send) => {
      runSignal = signal;
      sendLater = send;
      return reply.promise;
    }, { failure: true });
    const reader = response.body?.getReader();
    await tick();
    outer.abort();
    expect(runSignal?.aborted).toBe(true);
    sendLater({ method: 'late' });
    reply.resolve({ id: 1, result: {} });
    await tick();
    expect(await reader?.read()).toEqual({ done: true, value: undefined });
  });

  it('aborts the run when the consumer cancels the stream and ignores later writes', async () => {
    const reply = deferred<unknown>();
    let runSignal: AbortSignal | undefined;
    const response = streamExchange(new AbortController().signal, async (signal) => {
      runSignal = signal;
      return reply.promise;
    }, { failure: true });
    await tick();
    await response.body?.cancel();
    expect(runSignal?.aborted).toBe(true);
    reply.resolve({ id: 1, result: {} });
    await tick();
  });

  it('closes immediately for an already aborted request and sends keepalives while waiting', async () => {
    const aborted = new AbortController();
    aborted.abort();
    expect(await streamExchange(aborted.signal, async () => ({}), { failure: true }).text()).toBe('');
    const reply = deferred<unknown>();
    const response = streamExchange(new AbortController().signal, async () => reply.promise, { failure: true }, 1);
    await new Promise((resolve) => setTimeout(resolve, 15));
    reply.resolve({ id: 2, result: {} });
    const text = await response.text();
    expect(text).toContain(': keepalive\n\n');
    expect(text.endsWith('event: message\ndata: {"id":2,"result":{}}\n\n: done\n\n')).toBe(true);
  });
});
