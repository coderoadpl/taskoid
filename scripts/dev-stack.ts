import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import pg from 'pg';

import {
  classifyMailpitPid,
  composeArgs,
  type DatabasePlan,
  type MailpitPidState,
  type MailpitPlan,
  mailpitArgs,
  missingMailpitRemedy,
  missingPostgresRemedy,
  nativeDatabaseMismatch,
  nativeStackPlan,
  parseStackCommand,
  pgCtlStartArgs,
  pgCtlStatusArgs,
  pgCtlStopArgs,
  type PostgresPlan,
  selectStackMode,
  type StackCommand,
} from './dev-stack-plan.js';
import { waitForMailpit } from './mailpit.js';

const PG_CTL_NOT_RUNNING = 3;

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const say = (message: string): void => {
  process.stdout.write(`${message}\n`);
};

const dockerDaemonAvailable = (): boolean =>
  spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { stdio: 'ignore' }).status === 0;

const runDocker = async (command: StackCommand): Promise<void> => {
  if (command === 'up') await import('./db-up-preflight.js');
  const result = spawnSync('docker', composeArgs(command), { stdio: 'inherit' });
  if (result.error) fail(`db:${command}: docker compose did not run: ${result.error.message}`);
  process.exitCode = result.status ?? 1;
};

const postgresRunning = (postgres: PostgresPlan): boolean => {
  const status = spawnSync(postgres.pgCtl, pgCtlStatusArgs(postgres), { encoding: 'utf8' });
  if (status.status === 0) return true;
  if (status.status === PG_CTL_NOT_RUNNING) return false;
  return fail(`db:up: pg_ctl status failed (exit ${String(status.status)}):\n${status.stdout}${status.stderr}`);
};

const startPostgres = (postgres: PostgresPlan): void => {
  if (!existsSync(postgres.pgCtl) || !existsSync(join(postgres.dataDir, 'PG_VERSION'))) {
    fail(missingPostgresRemedy(postgres));
  }
  if (postgresRunning(postgres)) {
    say(`db:up: Postgres already running on localhost:${String(postgres.port)} (${postgres.dataDir})`);
    return;
  }
  const start = spawnSync(postgres.pgCtl, pgCtlStartArgs(postgres), { encoding: 'utf8' });
  if (start.status !== 0) {
    fail(`db:up: pg_ctl start failed — see ${postgres.logFile}\n${start.stdout}${start.stderr}`);
  }
  say(`db:up: Postgres started on localhost:${String(postgres.port)} (${postgres.dataDir})`);
};

const stopPostgres = (postgres: PostgresPlan): void => {
  if (!existsSync(postgres.pgCtl) || !postgresRunning(postgres)) {
    say('db:down: Postgres not running');
    return;
  }
  const stop = spawnSync(postgres.pgCtl, pgCtlStopArgs(postgres), { encoding: 'utf8' });
  if (stop.status !== 0) fail(`db:down: pg_ctl stop failed:\n${stop.stdout}${stop.stderr}`);
  say('db:down: Postgres stopped');
};

const ensureDatabase = async (database: DatabasePlan): Promise<void> => {
  const client = new pg.Client({ connectionString: database.maintenanceUrl });
  try {
    await client.connect();
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database.name]);
    if (existing.rowCount === 0) {
      await client.query(`CREATE DATABASE ${pg.escapeIdentifier(database.name)}`);
      say(`db:up: created database ${database.name}`);
    }
  } catch (cause) {
    fail(`db:up: could not ensure database "${database.name}": ${String(cause)}`);
  } finally {
    await client.end();
  }
};

const readPid = (pidFile: string): number | undefined => {
  if (!existsSync(pidFile)) return undefined;
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
};

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const portInUse = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

const readCmdline = (pid: number): string | undefined => {
  try {
    return readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8');
  } catch {
    return undefined;
  }
};

const mailpitPidState = (mailpit: MailpitPlan): MailpitPidState => {
  const pid = readPid(mailpit.pidFile);
  if (pid === undefined) return classifyMailpitPid(undefined, false, undefined, mailpit.bin);
  return classifyMailpitPid(pid, processAlive(pid), readCmdline(pid), mailpit.bin);
};

const dropStalePidFile = (mailpit: MailpitPlan, pid: number, step: StackCommand): void => {
  rmSync(mailpit.pidFile, { force: true });
  say(`db:${step}: removed a stale Mailpit pid file (pid ${String(pid)} is not ${mailpit.bin})`);
};

const startMailpit = async (mailpit: MailpitPlan): Promise<void> => {
  const state = mailpitPidState(mailpit);
  if (state.kind === 'ours') {
    say(`db:up: Mailpit already running (pid ${String(state.pid)}, UI ${mailpit.apiUrl})`);
    return;
  }
  if (state.kind === 'stale') dropStalePidFile(mailpit, state.pid, 'up');
  if (!existsSync(mailpit.bin)) fail(missingMailpitRemedy(mailpit));
  for (const port of [mailpit.smtpPort, mailpit.apiPort]) {
    if (await portInUse(port)) {
      fail(`db:up: port ${String(port)} is taken by a process db:up did not start; free it and retry.`);
    }
  }
  mkdirSync(dirname(mailpit.pidFile), { recursive: true });
  const log = openSync(mailpit.logFile, 'a');
  const child = spawn(mailpit.bin, mailpitArgs(mailpit), { detached: true, stdio: ['ignore', log, log] });
  if (child.pid === undefined) return fail(`db:up: Mailpit did not start — see ${mailpit.logFile}`);
  child.unref();
  writeFileSync(mailpit.pidFile, `${String(child.pid)}\n`);
  await waitForMailpit(mailpit.apiUrl, 10000).catch((cause: unknown) =>
    fail(`db:up: ${String(cause)} — see ${mailpit.logFile}`),
  );
  say(`db:up: Mailpit started (pid ${String(child.pid)}, SMTP 127.0.0.1:${String(mailpit.smtpPort)}, UI ${mailpit.apiUrl})`);
};

const stopMailpit = async (mailpit: MailpitPlan): Promise<void> => {
  const state = mailpitPidState(mailpit);
  if (state.kind === 'stale') dropStalePidFile(mailpit, state.pid, 'down');
  if (state.kind !== 'ours') {
    say('db:down: Mailpit not running');
    return;
  }
  rmSync(mailpit.pidFile, { force: true });
  const { pid } = state;
  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + 5000;
  while (processAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (processAlive(pid)) fail(`db:down: Mailpit (pid ${String(pid)}) ignored SIGTERM`);
  say('db:down: Mailpit stopped');
};

const runNative = async (command: StackCommand): Promise<void> => {
  const plan = nativeStackPlan(process.env, homedir());
  if (command === 'up') {
    const mismatch = nativeDatabaseMismatch(plan.database, plan.postgres);
    if (mismatch !== undefined) fail(mismatch);
    startPostgres(plan.postgres);
    await ensureDatabase(plan.database);
    await startMailpit(plan.mailpit);
    return;
  }
  await stopMailpit(plan.mailpit);
  stopPostgres(plan.postgres);
};

const command = parseStackCommand(process.argv.slice(2));
if (command === undefined) {
  process.stderr.write('usage: tsx scripts/dev-stack.ts <up|down>\n');
  process.exit(2);
}

try {
  const mode = selectStackMode(process.env, dockerDaemonAvailable);
  say(`db:${command}: ${mode} dev stack`);
  await (mode === 'docker' ? runDocker(command) : runNative(command));
} catch (cause) {
  fail(`db:${command}: ${cause instanceof Error ? cause.message : String(cause)}`);
}
