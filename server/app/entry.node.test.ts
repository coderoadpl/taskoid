import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ShutdownModule from './shutdown.js';
import { closeListener, createInflightRequests, createShutdown, type HttpListener, type ShutdownPlan } from './shutdown.js';

interface StaticContext {
  header: (name: string, value: string) => void;
}

interface StaticOptions {
  root?: string;
  path?: string;
  onFound?: (path: string, context: StaticContext) => void;
}

interface EntryEnv {
  PORT: number;
  INTERNAL_PORT: number | undefined;
  INTERNAL_HOST: string;
  AUTH_TRUSTED_PROXIES: string[];
  WEB_DIST_DIR: string;
  ROLE: 'web' | 'worker' | 'all';
  TASKOID_AUTH_MODE?: 'better-auth' | 'tailscale-single-owner';
}

const h = vi.hoisted(() => {
  const env: EntryEnv = {
    PORT: 46317,
    INTERNAL_PORT: undefined,
    INTERNAL_HOST: '127.0.0.1',
    AUTH_TRUSTED_PROXIES: ['10.247.0.3'],
    WEB_DIST_DIR: '/web-dist',
    ROLE: 'all',
  };
  const deps = { worker: { start: vi.fn<(signal: AbortSignal) => Promise<void>>(async () => {}) } };
  const closeDb = vi.fn(async () => {});
  const flushTelemetry = vi.fn(async () => {});
  const listener = () => ({
    close: vi.fn((callback: () => void) => callback()),
    closeIdleConnections: vi.fn(),
    closeAllConnections: vi.fn(),
  });
  const app = { fetch: vi.fn(), get: vi.fn(), use: vi.fn() };
  const internalApp = { fetch: vi.fn() };
  return {
    env,
    app,
    internalApp,
    deps,
    closeDb,
    flushTelemetry,
    listener,
    buildApp: vi.fn(() => app),
    buildInternalApp: vi.fn(() => internalApp),
    createNodeRuntime: vi.fn(() => ({ deps, closeDb })),
    loadEnv: vi.fn(() => env),
    serve: vi.fn<(options: { fetch: (request: Request) => unknown; port: number; hostname: string }, onListen?: unknown) => ReturnType<typeof listener>>(() => listener()),
    serveStatic: vi.fn<(options: StaticOptions) => StaticOptions>((options) => options),
    startServerObservability: vi.fn((): (() => Promise<void>) | undefined => flushTelemetry),
    warnIfDistStale: vi.fn(),
    exitProcess: vi.fn(),
  };
});

vi.mock('@hono/node-server', () => ({ serve: h.serve }));
vi.mock('@hono/node-server/serve-static', () => ({ serveStatic: h.serveStatic }));
vi.mock('./app.js', () => ({ buildApp: h.buildApp }));
vi.mock('./composition.js', () => ({ createNodeRuntime: h.createNodeRuntime }));
vi.mock('./dist-freshness.js', () => ({ warnIfDistStale: h.warnIfDistStale }));
vi.mock('./env.js', () => ({ loadEnv: h.loadEnv }));
vi.mock('./internal-app.js', () => ({ buildInternalApp: h.buildInternalApp }));
vi.mock('./shutdown.js', async (importOriginal) => ({
  ...await importOriginal<typeof ShutdownModule>(),
  exitProcess: h.exitProcess,
}));
vi.mock('./observability.js', () => ({
  startServerObservability: h.startServerObservability,
}));

const importEntry = () => import('./entry.node.js');

const signalHandlers = new Map<string | symbol, () => void>();
const processSpies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of processSpies.splice(0)) spy.mockRestore();
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  signalHandlers.clear();
  processSpies.push(
    vi.spyOn(process, 'on').mockImplementation((event, handler) => {
      signalHandlers.set(event, () => handler());
      return process;
    }),
    vi.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  h.env.PORT = 46317;
  h.env.INTERNAL_PORT = undefined;
  h.env.INTERNAL_HOST = '127.0.0.1';
  h.env.WEB_DIST_DIR = '/web-dist';
  h.env.ROLE = 'all';
  h.env.TASKOID_AUTH_MODE = 'better-auth';
});

describe('entry.node composition', () => {
  it('registers immutable asset caching and revalidating SPA fallback', async () => {
    await importEntry();

    expect(h.serveStatic).toHaveBeenCalledTimes(2);
    expect(h.app.use).toHaveBeenCalledWith('*', h.serveStatic.mock.results[0]?.value);
    expect(h.app.get).toHaveBeenCalledWith('*', h.serveStatic.mock.results[1]?.value);

    const assetHeaders = vi.fn();
    h.serveStatic.mock.calls[0]?.[0].onFound?.('/assets/app-123.js', {
      header: assetHeaders,
    });
    expect(assetHeaders).toHaveBeenCalledWith(
      'cache-control',
      'public, max-age=31536000, immutable',
    );

    const indexHeaders = vi.fn();
    h.serveStatic.mock.calls[1]?.[0].onFound?.('/web-dist/index.html', {
      header: indexHeaders,
    });
    expect(indexHeaders).toHaveBeenCalledWith(
      'cache-control',
      'public, max-age=0, must-revalidate',
    );
    expect(h.serveStatic.mock.calls[1]?.[0].path).toBe('/web-dist/index.html');
  });

  it('starts only the public listener when INTERNAL_PORT is absent', async () => {
    await importEntry();

    expect(h.serve).toHaveBeenCalledTimes(1);
    expect(h.serve).toHaveBeenCalledWith(
      { fetch: expect.any(Function), port: 46317, hostname: '0.0.0.0' },
      expect.any(Function),
    );
    expect(h.serve.mock.calls[0]?.[0].fetch).not.toBe(h.app.fetch);
    expect(h.buildInternalApp).not.toHaveBeenCalled();
  });

  it('binds only the native IPv4 loopback API when Tailscale mode is selected', async () => {
    h.env.TASKOID_AUTH_MODE = 'tailscale-single-owner';
    await importEntry();
    expect(h.serve).toHaveBeenCalledExactlyOnceWith(
      { fetch: expect.any(Function), port: 46317, hostname: '127.0.0.1' }, expect.any(Function),
    );
    expect(h.serveStatic).not.toHaveBeenCalled();
    expect(h.buildInternalApp).not.toHaveBeenCalled();
  });

  it('starts the internal listener on loopback when INTERNAL_PORT is configured', async () => {
    h.env.INTERNAL_PORT = 46318;

    await importEntry();

    expect(h.serve).toHaveBeenCalledTimes(2);
    expect(h.buildInternalApp).toHaveBeenCalledWith(h.deps);
    expect(h.serve).toHaveBeenNthCalledWith(
      2,
      { fetch: expect.any(Function), port: 46318, hostname: '127.0.0.1' },
      expect.any(Function),
    );
    const request = new Request('http://internal/check');
    h.internalApp.fetch.mockReturnValueOnce('response');
    expect(h.serve.mock.calls[1]?.[0].fetch(request)).toBe('response');
    expect(h.internalApp.fetch).toHaveBeenCalledWith(request);
  });

  it('binds the internal listener to the configured INTERNAL_HOST', async () => {
    h.env.INTERNAL_PORT = 46318;
    h.env.INTERNAL_HOST = '0.0.0.0';

    await importEntry();

    expect(h.serve).toHaveBeenNthCalledWith(
      2,
      { fetch: expect.any(Function), port: 46318, hostname: '0.0.0.0' },
      expect.any(Function),
    );
  });

  it.each([
    ['all', 2, true],
    ['web', 2, false],
    ['worker', 0, true],
  ] as const)('ROLE=%s starts %i HTTP listeners and the job worker: %s', async (role, listeners, worker) => {
    h.env.ROLE = role;
    h.env.INTERNAL_PORT = 46318;

    await importEntry();

    expect(h.serve).toHaveBeenCalledTimes(listeners);
    expect(h.deps.worker.start).toHaveBeenCalledTimes(worker ? 1 : 0);
  });

  it('propagates public-listener startup failures', async () => {
    h.serve.mockImplementationOnce(() => {
      throw new Error('port unavailable');
    });

    await expect(importEntry()).rejects.toThrow('port unavailable');
    expect(h.buildInternalApp).not.toHaveBeenCalled();
  });
});

describe('entry.node shutdown wiring', () => {
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  it('drains both listeners, the worker and the pool on SIGTERM, then exits 0', async () => {
    h.env.INTERNAL_PORT = 46318;
    await importEntry();

    expect([...signalHandlers.keys()]).toEqual(['SIGTERM', 'SIGINT']);
    const workerSignal = h.deps.worker.start.mock.calls[0]?.[0];
    expect(workerSignal?.aborted).toBe(false);

    signalHandlers.get('SIGTERM')?.();
    signalHandlers.get('SIGINT')?.();
    await settle();

    expect(workerSignal?.aborted).toBe(true);
    for (const result of h.serve.mock.results) {
      const listener = result.value;
      expect(listener.close).toHaveBeenCalledTimes(1);
      expect(listener.closeIdleConnections).toHaveBeenCalledTimes(1);
    }
    expect(h.closeDb).toHaveBeenCalledTimes(1);
    expect(h.flushTelemetry).toHaveBeenCalledTimes(1);
    expect(h.exitProcess).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('closes only the pool when ROLE=worker has no listeners', async () => {
    h.env.ROLE = 'worker';
    h.startServerObservability.mockReturnValueOnce(undefined);
    await importEntry();

    signalHandlers.get('SIGINT')?.();
    await settle();

    expect(h.serve).not.toHaveBeenCalled();
    expect(h.deps.worker.start.mock.calls[0]?.[0].aborted).toBe(true);
    expect(h.closeDb).toHaveBeenCalledTimes(1);
    expect(h.flushTelemetry).not.toHaveBeenCalled();
    expect(h.exitProcess).toHaveBeenCalledExactlyOnceWith(0);
  });
});

describe('createShutdown', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const fakeListener = () => ({
    close: vi.fn((callback: (error?: Error) => void) => callback()),
    closeIdleConnections: vi.fn(),
    closeAllConnections: vi.fn(),
  });

  const planWith = (over: Partial<ShutdownPlan>): ShutdownPlan => ({
    listeners: [],
    requestsSettled: vi.fn(async () => {}),
    worker: null,
    closeDb: vi.fn(async () => {}),
    flushTelemetry: undefined,
    graceMs: 5_000,
    timeoutMs: 12_000,
    exit: vi.fn(),
    log: vi.fn(),
    ...over,
  });

  it('runs one drain however many signals arrive', async () => {
    const plan = planWith({ listeners: [fakeListener(), fakeListener()] });
    const shutdown = createShutdown(plan);

    const first = shutdown('SIGTERM');
    expect(shutdown('SIGTERM')).toBe(first);
    expect(shutdown('SIGINT')).toBe(first);

    await expect(first).resolves.toBe(0);
    expect(plan.closeDb).toHaveBeenCalledTimes(1);
    expect(plan.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(plan.log).toHaveBeenCalledWith('taskoid shutdown already in progress, ignoring SIGINT');
  });

  it('aborts the worker and closes the pool only after the worker and listeners settle', async () => {
    const order: string[] = [];
    const controller = new AbortController();
    let finishJob: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      finishJob = resolve;
    }).then(() => {
      order.push('worker');
    });
    const listener = fakeListener();
    listener.close.mockImplementation((callback) => {
      order.push('http');
      callback();
    });
    const plan = planWith({
      listeners: [listener],
      worker: { controller, done },
      closeDb: vi.fn(async () => {
        order.push('db');
      }),
      flushTelemetry: vi.fn(async () => {
        order.push('telemetry');
      }),
    });

    const running = createShutdown(plan)('SIGTERM');
    expect(controller.signal.aborted).toBe(true);
    await Promise.resolve();
    expect(plan.closeDb).not.toHaveBeenCalled();

    finishJob();
    await expect(running).resolves.toBe(0);
    expect(order).toEqual(['http', 'worker', 'db', 'telemetry']);
  });

  it('exits 1 when a step fails but still runs the remaining steps', async () => {
    const plan = planWith({
      closeDb: vi.fn(async () => {
        throw new Error('pool already ended');
      }),
      flushTelemetry: vi.fn(async () => {}),
    });

    await expect(createShutdown(plan)('SIGTERM')).resolves.toBe(1);
    expect(plan.flushTelemetry).toHaveBeenCalledTimes(1);
    expect(plan.log).toHaveBeenCalledWith('taskoid shutdown: database failed: pool already ended');
    expect(plan.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('keeps the pool open until a handler outlives the forced socket close', async () => {
    vi.useFakeTimers();
    const requests = createInflightRequests();
    let finishHandler: () => void = () => {};
    const handler = requests.trackFetch(() => new Promise<string>((resolve) => {
      finishHandler = () => resolve('saved checkpoint');
    }));
    let finishClose: () => void = () => {};
    const listener = {
      close: vi.fn((callback: (error?: Error) => void) => {
        finishClose = () => callback();
      }),
      closeIdleConnections: vi.fn(),
      closeAllConnections: vi.fn(() => finishClose()),
    };
    const plan = planWith({ listeners: [listener], requestsSettled: requests.settled });

    const response = handler();
    const running = createShutdown(plan)('SIGTERM');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(listener.closeAllConnections).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(plan.closeDb).not.toHaveBeenCalled();

    finishHandler();
    await expect(response).resolves.toBe('saved checkpoint');
    await expect(running).resolves.toBe(0);
    expect(plan.closeDb).toHaveBeenCalledTimes(1);
    expect(plan.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('still forces exit 1 when a handler never settles', async () => {
    vi.useFakeTimers();
    const requests = createInflightRequests();
    void requests.trackFetch(() => new Promise<never>(() => {}))();
    const plan = planWith({ listeners: [fakeListener()], requestsSettled: requests.settled });

    void createShutdown(plan)('SIGTERM');
    await vi.advanceTimersByTimeAsync(12_000);

    expect(plan.closeDb).not.toHaveBeenCalled();
    expect(plan.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(plan.log).toHaveBeenCalledWith('taskoid shutdown exceeded 12000ms, forcing exit');
  });

  it('forces exit 1 when a resource hangs past the bounded timeout', async () => {
    vi.useFakeTimers();
    const plan = planWith({ closeDb: vi.fn(() => new Promise<void>(() => {})) });

    void createShutdown(plan)('SIGTERM');
    await vi.advanceTimersByTimeAsync(11_999);
    expect(plan.exit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(plan.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(plan.log).toHaveBeenCalledWith('taskoid shutdown exceeded 12000ms, forcing exit');
  });
});

describe('createInflightRequests', () => {
  it('passes results through and settles once rejected and streaming handlers have returned', async () => {
    const requests = createInflightRequests();
    const stream = new Response(new ReadableStream({ start: () => undefined }));
    await expect(requests.trackFetch(async () => stream)()).resolves.toBe(stream);
    await expect(requests.trackFetch(async () => {
      throw new Error('handler failed');
    })()).rejects.toThrow('handler failed');
    expect(requests.trackFetch((value: number) => value * 2)(21)).toBe(42);
    await expect(requests.settled()).resolves.toBeUndefined();
  });

  it('waits for handlers that start while it is already waiting', async () => {
    const requests = createInflightRequests();
    const order: string[] = [];
    let finishLate: () => void = () => {};
    void requests.trackFetch(async () => {
      await Promise.resolve();
      void requests.trackFetch(() => new Promise<void>((resolve) => {
        finishLate = () => {
          order.push('late');
          resolve();
        };
      }))();
    })();

    const settled = requests.settled().then(() => order.push('settled'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(order).toEqual([]);
    finishLate();
    await settled;
    expect(order).toEqual(['late', 'settled']);
  });
});

describe('closeListener', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('drops idle keep-alive sockets at once and resolves without forcing a clean close', async () => {
    vi.useFakeTimers();
    const listener: HttpListener & { closeAllConnections: () => void } = {
      close: vi.fn((callback: (error?: Error) => void) => callback()),
      closeIdleConnections: vi.fn(),
      closeAllConnections: vi.fn(),
    };

    await closeListener(listener, 5_000);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(listener.closeIdleConnections).toHaveBeenCalledTimes(1);
    expect(listener.closeAllConnections).not.toHaveBeenCalled();
  });

  it('cuts open SSE streams after the grace period so close can finish', async () => {
    vi.useFakeTimers();
    let finish: () => void = () => {};
    const listener = {
      close: vi.fn((callback: (error?: Error) => void) => {
        finish = () => callback();
      }),
      closeIdleConnections: vi.fn(),
      closeAllConnections: vi.fn(() => finish()),
    };
    const closed = vi.fn();

    void closeListener(listener, 5_000).then(closed);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(closed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(listener.closeAllConnections).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('resolves on servers without connection controls', async () => {
    await expect(closeListener({ close: (callback) => callback() }, 10)).resolves.toBeUndefined();
  });
});
