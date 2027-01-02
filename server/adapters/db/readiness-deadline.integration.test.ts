import net from 'node:net';
import { setImmediate } from 'node:timers/promises';

import pg from 'pg';
import { z } from 'zod';
import { afterEach, expect, it, vi } from 'vitest';

import type { HealthPort } from '#core/index.js';
import { testDatabase } from '../../../scripts/test-database.js';
import journal from '../../drizzle/meta/_journal.json' with { type: 'json' };
import { createDbHandle, type DbHandle } from './client.js';
import { createHealthPort } from './repositories.js';

const healthOf = (handle: DbHandle & { health?: (schema: string) => HealthPort }) => handle.health?.('drizzle') ?? createHealthPort(handle.db, 'drizzle');
const sample = async (health: HealthPort) => {
  if (health.sample !== undefined) return health.sample();
  return await health.pingDatabase()
    ? { database: 'up' as const, migrations: await health.migrationStatus() }
    : { database: 'down' as const };
};
afterEach(() => { vi.useRealTimers(); });

it('a real driver handshake that stops answering is bounded and its socket is destroyed', async () => {
  const sockets = new Set<net.Socket>();
  let received = (): void => undefined;
  const started = new Promise<void>((resolve) => { received = resolve; });
  let closed = (): void => undefined;
  const disconnected = new Promise<void>((resolve) => { closed = resolve; });
  const listener = net.createServer((socket) => {
    sockets.add(socket); socket.on('data', received);
    socket.once('close', () => { sockets.delete(socket); closed(); });
  });
  await new Promise<void>((resolve) => { listener.listen(0, '127.0.0.1', resolve); });
  const address = listener.address();
  if (address === null || typeof address === 'string') throw new Error('Missing local fixture address');
  const handle = createDbHandle('node-postgres', `postgresql://fixture:fixture@127.0.0.1:${String(address.port)}/fixture?sslmode=disable`);
  try {
    const health = healthOf(handle);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let result: Awaited<ReturnType<typeof sample>> | undefined;
    const pending = sample(health).then((value) => { result = value; });
    await started;
    await vi.advanceTimersByTimeAsync(1_500);
    expect(result?.database).toBe('down');
    vi.useRealTimers(); await disconnected;
    expect(sockets.size).toBe(0); await pending;
  } finally {
    vi.useRealTimers();
    for (const socket of sockets) socket.destroy();
    await handle.close();
    await new Promise<void>((resolve) => { listener.close(() => resolve()); });
  }
}, 10_000);

it('a locked real ledger drains one shared probe and leaves normal query timeouts unchanged', async () => {
  const database = testDatabase('taskoid_health_deadline'); await database.create();
  const admin = new pg.Client({ connectionString: database.url });
  const target = new URL(database.url);
  target.searchParams.set('statement_timeout', '10000'); target.searchParams.set('query_timeout', '10000');
  const handle = createDbHandle('node-postgres', target.href);
  try {
    await admin.connect();
    await admin.query('CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (created_at bigint)');
    for (const entry of journal.entries) await admin.query('INSERT INTO drizzle.__drizzle_migrations VALUES ($1)', [entry.when]);
    const health = healthOf(handle);
    expect(await sample(health)).toMatchObject({ database: 'up', migrations: { state: 'current' } });
    await admin.query('BEGIN; LOCK TABLE drizzle.__drizzle_migrations IN ACCESS EXCLUSIVE MODE');
    const burst = Array.from({ length: 10 }, () => sample(health));
    const deadline = performance.now() + 1_500;
    let waiting = 0;
    while (waiting === 0 && performance.now() < deadline) {
      await admin.query('SELECT pg_stat_clear_snapshot()');
      const rows = await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'taskoid-readiness' AND wait_event_type = 'Lock'");
      waiting = z.object({ n: z.number() }).parse(rows.rows[0]).n;
      if (waiting === 0) await setImmediate();
    }
    expect(waiting).toBe(1);
    expect(await Promise.all(burst)).toEqual(Array.from({ length: 10 }, () => ({ database: 'down' })));
    expect(performance.now()).toBeLessThan(deadline);
    await admin.query('ROLLBACK');
    expect(await sample(health)).toMatchObject({ database: 'up', migrations: { state: 'current' } });
    const normal = await admin.query('SHOW statement_timeout');
    expect(z.object({ statement_timeout: z.literal('0') }).parse(normal.rows[0]).statement_timeout).toBe('0');
  } finally {
    await admin.query('ROLLBACK').catch(() => undefined);
    await handle.close(); await admin.end(); await database.drop();
  }
}, 15_000);
