import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import type { HealthPort } from '#core/index.js';
import { createMigrationStatusReader } from './migration-status.js';
import * as schema from './schema.js';

type Sample = { database: 'down' } | { database: 'up'; migrations: Awaited<ReturnType<HealthPort['migrationStatus']>> };
const down: Sample = { database: 'down' };
const DEADLINE_MS = 1_500;

export const createNodeHealthProbe = (connectionString: string, main: pg.Pool, migrationsSchema: string, report: (error: Error) => void) => {
  let pool: pg.Pool | undefined;
  let closing = false;
  let active: { answer: Promise<Sample>; drained: Promise<void>; cancel: () => void } | undefined;
  let close: Promise<void> | undefined;
  const probePool = () => {
    if (pool !== undefined) return pool;
    const url = new URL(connectionString);
    for (const key of ['options', 'statement_timeout', 'lock_timeout', 'query_timeout', 'connect_timeout', 'application_name']) url.searchParams.delete(key);
    pool = new pg.Pool({ connectionString: url.href, max: 1, connectionTimeoutMillis: 350,
      statement_timeout: 350, lock_timeout: 200, query_timeout: 450, application_name: 'taskoid-readiness', allowExitOnIdle: true });
    pool.on('error', (error) => { try { report(error); } catch { /* Reporting cannot prevent pool cleanup. */ } });
    return pool;
  };
  const saturated = () => main.idleCount === 0 && (main.waitingCount > 0 || main.totalCount >= (main.options.max ?? 10));
  const start = () => {
    let answerWith: (sample: Sample) => void = () => undefined;
    const answer = new Promise<Sample>((resolve) => { answerWith = resolve; });
    let client: pg.PoolClient | undefined;
    let released = false;
    let expired = false;
    let answered = false;
    const deadline = performance.now() + DEADLINE_MS;
    const finish = (sample: Sample) => {
      if (answered) return;
      answered = true; clearTimeout(timer); answerWith(sample);
    };
    const release = (destroy: boolean) => {
      if (client === undefined || released) return;
      released = true;
      client.removeListener('error', cancel);
      client.release(destroy);
    };
    const cancel = () => { expired = true; release(true); finish(down); };
    const timer = setTimeout(cancel, DEADLINE_MS);
    const check = () => {
      if (expired || closing || performance.now() >= deadline) { cancel(); throw new Error('Health deadline'); }
    };
    const drained = (async () => {
      try {
        client = await probePool().connect();
        client.on('error', cancel);
        check();
        await client.query('BEGIN'); check();
        await client.query("SET LOCAL statement_timeout = '350ms'; SET LOCAL lock_timeout = '200ms'"); check();
        await client.query('SELECT 1'); check();
        const migrations = await createMigrationStatusReader(drizzle(client, { schema }), migrationsSchema, undefined, true)();
        check();
        await client.query('COMMIT'); check();
        release(false); finish({ database: 'up', migrations });
      } catch {
        release(true); finish(down);
      } finally {
        clearTimeout(timer);
      }
    })();
    return { answer, drained, cancel };
  };
  const sample = (): Promise<Sample> => {
    if (closing || saturated()) return Promise.resolve(down);
    if (active !== undefined) return active.answer;
    const run = start();
    active = run;
    void run.drained.then(() => { if (active === run) active = undefined; });
    return run.answer;
  };
  const health: HealthPort = {
    sample,
    pingDatabase: async () => (await sample()).database === 'up',
    migrationStatus: async () => {
      const result = await sample();
      return result.database === 'up' ? result.migrations : { state: 'unknown', applied: 0, expected: 0 };
    },
  };
  return {
    health,
    close: (): Promise<void> => {
      close ??= (async () => {
        closing = true;
        active?.cancel();
        await active?.drained;
        await pool?.end();
      })();
      return close;
    },
  };
};
