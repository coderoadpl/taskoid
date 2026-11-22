import { join } from 'node:path';

export type StackCommand = 'up' | 'down';
export type StackMode = 'docker' | 'native';

export const DEV_COMPOSE_FILE = 'docker-compose.dev.yml';

const DEFAULT_DB_PORT = 46354;
const DEFAULT_MAILPIT_SMTP_PORT = 46325;
const DEFAULT_MAILPIT_API_PORT = 46380;
const EMBEDDED_POSTGRES_PACKAGE = '@embedded-postgres/linux-x64@16.15.0-beta.19';

export interface StackEnv {
  readonly TASKOID_DEV_STACK?: string | undefined;
  readonly TASKOID_PG_DIR?: string | undefined;
  readonly TASKOID_MAILPIT_BIN?: string | undefined;
  readonly TASKOID_STATE_DIR?: string | undefined;
  readonly XDG_STATE_HOME?: string | undefined;
  readonly DB_PORT?: string | undefined;
  readonly MAILPIT_SMTP_PORT?: string | undefined;
  readonly MAILPIT_API_PORT?: string | undefined;
  readonly DATABASE_URL?: string | undefined;
}

export interface PostgresPlan {
  readonly baseDir: string;
  readonly pgCtl: string;
  readonly dataDir: string;
  readonly logFile: string;
  readonly port: number;
}

export interface DatabasePlan {
  readonly maintenanceUrl: string;
  readonly name: string;
  readonly host: string;
  readonly port: number;
}

export interface MailpitPlan {
  readonly bin: string;
  readonly smtpPort: number;
  readonly apiPort: number;
  readonly apiUrl: string;
  readonly pidFile: string;
  readonly logFile: string;
}

export interface NativeStackPlan {
  readonly postgres: PostgresPlan;
  readonly database: DatabasePlan;
  readonly mailpit: MailpitPlan;
}

export const parseStackCommand = (args: readonly string[]): StackCommand | undefined => {
  const [command] = args[0] === '--' ? args.slice(1) : args;
  return command === 'up' || command === 'down' ? command : undefined;
};

export const selectStackMode = (env: StackEnv, dockerDaemonAvailable: () => boolean): StackMode => {
  const requested = env.TASKOID_DEV_STACK;
  if (requested === 'docker' || requested === 'native') return requested;
  if (requested !== undefined && requested !== '') {
    throw new Error(`TASKOID_DEV_STACK must be "docker" or "native", got "${requested}"`);
  }
  return dockerDaemonAvailable() ? 'docker' : 'native';
};

const portFrom = (value: string | undefined, fallback: number, name: string): number => {
  if (value === undefined || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a TCP port, got "${value}"`);
  }
  return port;
};

const POSTGRES_DEFAULT_PORT = 5432;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const CREDENTIAL_PARAMS = ['password', 'sslpassword'];

export const redactUrl = (raw: string): string => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return '<unparseable URL>';
  }
  if (url.password !== '') url.password = '***';
  for (const param of CREDENTIAL_PARAMS) {
    if (url.searchParams.has(param)) url.searchParams.set(param, '***');
  }
  return url.toString();
};

const databasePlan = (databaseUrl: string): DatabasePlan => {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL');
  }
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (name === '') throw new Error(`DATABASE_URL names no database: ${redactUrl(databaseUrl)}`);
  // pg lets ?host= and ?port= override the authority, so the target check must
  // see what pg will actually connect to.
  const host = url.searchParams.get('host') ?? url.hostname;
  const rawPort = url.searchParams.get('port') ?? url.port;
  const port = rawPort === '' ? POSTGRES_DEFAULT_PORT : Number(rawPort);
  url.pathname = '/postgres';
  return { maintenanceUrl: url.toString(), name, host, port };
};

export const nativeDatabaseMismatch = (database: DatabasePlan, postgres: PostgresPlan): string | undefined => {
  if (LOOPBACK_HOSTS.has(database.host) && database.port === postgres.port) return undefined;
  return [
    `db:up: DATABASE_URL points at ${database.host}:${String(database.port)}, but the native dev stack runs Postgres on localhost:${String(postgres.port)}.`,
    `Point DATABASE_URL at localhost:${String(postgres.port)}, set DB_PORT to the port it names,`,
    'or run Docker and use the compose stack (TASKOID_DEV_STACK=docker).',
  ].join('\n');
};

export type MailpitPidState =
  | { readonly kind: 'absent' }
  | { readonly kind: 'ours'; readonly pid: number }
  | { readonly kind: 'stale'; readonly pid: number };

export const classifyMailpitPid = (
  pid: number | undefined,
  alive: boolean,
  cmdline: string | undefined,
  bin: string,
): MailpitPidState => {
  if (pid === undefined) return { kind: 'absent' };
  const argv0 = cmdline?.split('\0')[0];
  return alive && argv0 === bin ? { kind: 'ours', pid } : { kind: 'stale', pid };
};

export const nativeStackPlan = (env: StackEnv, home: string): NativeStackPlan => {
  const port = portFrom(env.DB_PORT, DEFAULT_DB_PORT, 'DB_PORT');
  const smtpPort = portFrom(env.MAILPIT_SMTP_PORT, DEFAULT_MAILPIT_SMTP_PORT, 'MAILPIT_SMTP_PORT');
  const apiPort = portFrom(env.MAILPIT_API_PORT, DEFAULT_MAILPIT_API_PORT, 'MAILPIT_API_PORT');
  const baseDir = env.TASKOID_PG_DIR ?? join(home, '.local', 'share', 'taskoid-pg');
  const stateDir =
    env.TASKOID_STATE_DIR ?? join(env.XDG_STATE_HOME ?? join(home, '.local', 'state'), 'taskoid');
  return {
    postgres: {
      baseDir,
      pgCtl: join(baseDir, 'pkg', 'package', 'native', 'bin', 'pg_ctl'),
      dataDir: join(baseDir, 'data'),
      logFile: join(baseDir, 'postgres.log'),
      port,
    },
    database: databasePlan(
      env.DATABASE_URL ?? `postgresql://taskoid:taskoid@localhost:${String(port)}/taskoid`,
    ),
    mailpit: {
      bin: env.TASKOID_MAILPIT_BIN ?? join(home, '.local', 'share', 'taskoid-mailpit', 'bin', 'mailpit'),
      smtpPort,
      apiPort,
      apiUrl: `http://localhost:${String(apiPort)}`,
      pidFile: join(stateDir, 'mailpit.pid'),
      logFile: join(stateDir, 'mailpit.log'),
    },
  };
};

export const composeArgs = (command: StackCommand): string[] => [
  'compose',
  '-f',
  DEV_COMPOSE_FILE,
  ...(command === 'up' ? ['up', '-d'] : ['down']),
];

export const pgCtlStatusArgs = (postgres: PostgresPlan): string[] => ['-D', postgres.dataDir, 'status'];

export const pgCtlStartArgs = (postgres: PostgresPlan): string[] => [
  '-D',
  postgres.dataDir,
  '-l',
  postgres.logFile,
  '-o',
  `-p ${String(postgres.port)}`,
  '-w',
  'start',
];

export const pgCtlStopArgs = (postgres: PostgresPlan): string[] => [
  '-D',
  postgres.dataDir,
  '-m',
  'fast',
  '-w',
  'stop',
];

export const mailpitArgs = (mailpit: MailpitPlan): string[] => [
  '--smtp',
  `127.0.0.1:${String(mailpit.smtpPort)}`,
  '--listen',
  `127.0.0.1:${String(mailpit.apiPort)}`,
  '--smtp-auth-accept-any',
  '--smtp-auth-allow-insecure',
];

export const missingPostgresRemedy = (postgres: PostgresPlan): string =>
  [
    `db:up: no initialised Postgres 16 under ${postgres.baseDir} (expected ${postgres.pgCtl} and ${join(postgres.dataDir, 'PG_VERSION')}).`,
    `db:up never runs initdb for you. Create the instance once from ${EMBEDDED_POSTGRES_PACKAGE}`,
    `(initdb -U taskoid --auth=scram-sha-256, port ${String(postgres.port)}) as docs/development.md "Native dev stack" shows,`,
    'point TASKOID_PG_DIR at an existing instance, or run Docker and use the compose stack.',
  ].join('\n');

export const missingMailpitRemedy = (mailpit: MailpitPlan): string =>
  [
    `db:up: no Mailpit binary at ${mailpit.bin}.`,
    'Download a v1.21 release binary (https://github.com/axllent/mailpit/releases) to that path,',
    'or point TASKOID_MAILPIT_BIN at one.',
  ].join('\n');
