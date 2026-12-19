export interface HttpListener {
  close(callback: (error?: Error) => void): unknown;
  closeIdleConnections?(): void;
  closeAllConnections?(): void;
}

export interface RunningWorker {
  controller: AbortController;
  done: Promise<void>;
}

export interface ShutdownPlan {
  listeners: readonly HttpListener[];
  requestsSettled: () => Promise<void>;
  worker: RunningWorker | null;
  closeDb: () => Promise<void>;
  flushTelemetry: (() => Promise<void>) | undefined;
  graceMs: number;
  timeoutMs: number;
  exit: (code: number) => void;
  log: (message: string) => void;
}

export const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

export const SHUTDOWN_DEFAULTS = { graceMs: 5_000, timeoutMs: 12_000 } as const;

export const exitProcess = (code: number): void => {
  process.exit(code);
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface InflightRequests {
  trackFetch: <A extends unknown[], R>(fetch: (...args: A) => R) => (...args: A) => R;
  settled: () => Promise<void>;
}

export const createInflightRequests = (): InflightRequests => {
  const pending = new Set<Promise<void>>();
  const ignore = () => undefined;
  return {
    trackFetch: (fetch) => (...args) => {
      const result = fetch(...args);
      if (result instanceof Promise) {
        const settled = result.then(ignore, ignore);
        pending.add(settled);
        void settled.then(() => pending.delete(settled));
      }
      return result;
    },
    settled: async () => {
      while (pending.size > 0) await Promise.all(pending);
    },
  };
};

export const closeListener = (listener: HttpListener, graceMs: number): Promise<void> => new Promise((resolve) => {
  const force = setTimeout(() => listener.closeAllConnections?.(), graceMs);
  force.unref();
  listener.close(() => {
    clearTimeout(force);
    resolve();
  });
  listener.closeIdleConnections?.();
});

export const createShutdown = (plan: ShutdownPlan): ((signal: string) => Promise<number>) => {
  let running: Promise<number> | null = null;

  const step = async (name: string, action: () => Promise<unknown>): Promise<boolean> => {
    try {
      await action();
      return true;
    } catch (error) {
      plan.log(`taskoid shutdown: ${name} failed: ${messageOf(error)}`);
      return false;
    }
  };

  const drain = async (): Promise<number> => {
    const { worker } = plan;
    worker?.controller.abort();
    const workerStopped = worker === null ? Promise.resolve(true) : step('worker', () => worker.done);
    const listenersClosed = await Promise.all(
      plan.listeners.map((listener) => step('http', () => closeListener(listener, plan.graceMs))),
    );
    const requestsSettled = await step('requests', plan.requestsSettled);
    const stopped = [...listenersClosed, requestsSettled, await workerStopped];
    const dbClosed = await step('database', plan.closeDb);
    const flushed = plan.flushTelemetry === undefined || await step('telemetry', plan.flushTelemetry);
    return stopped.every(Boolean) && dbClosed && flushed ? 0 : 1;
  };

  return (signal) => {
    if (running !== null) {
      plan.log(`taskoid shutdown already in progress, ignoring ${signal}`);
      return running;
    }
    plan.log(`taskoid received ${signal}, draining`);
    const failSafe = setTimeout(() => {
      plan.log(`taskoid shutdown exceeded ${String(plan.timeoutMs)}ms, forcing exit`);
      plan.exit(1);
    }, plan.timeoutMs);
    failSafe.unref();
    running = drain().then((code) => {
      clearTimeout(failSafe);
      plan.log(`taskoid shutdown complete (exit ${String(code)})`);
      plan.exit(code);
      return code;
    });
    return running;
  };
};
