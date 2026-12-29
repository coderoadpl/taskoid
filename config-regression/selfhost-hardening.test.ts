import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const requireFromKnip = createRequire(require.resolve('knip'));
const yaml = z.object({ parse: z.custom<(source: string) => unknown>((value) => typeof value === 'function') })
  .parse(requireFromKnip('yaml'));

const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const composeSource = read('docker-compose.prod.yml');
const compose = z.object({
  services: z.record(z.string(), z.object({
    image: z.string().optional(),
    environment: z.record(z.string(), z.string()).default({}),
    security_opt: z.array(z.string()).default([]),
    cap_drop: z.array(z.string()).default([]),
    cap_add: z.array(z.string()).default([]),
  })),
  volumes: z.record(z.string(), z.object({
    name: z.string().optional(),
  }).nullable()).default({}),
}).parse(yaml.parse(composeSource));

const interpolateCompose = (template: string, env: Readonly<Record<string, string>>): string => {
  const resolve = (expr: string): string => {
    let out = '';
    for (let i = 0; i < expr.length; ) {
      if (expr[i] === '$' && expr[i + 1] === '{') {
        let depth = 1;
        let end = i + 2;
        while (end < expr.length && depth > 0) {
          if (expr[end] === '$' && expr[end + 1] === '{') { depth += 1; end += 2; continue; }
          if (expr[end] === '}') depth -= 1;
          end += 1;
        }
        const body = expr.slice(i + 2, end - 1);
        const sep = body.indexOf(':-');
        if (sep === -1) {
          out += env[body] ?? '';
        } else {
          const name = body.slice(0, sep);
          const fallback = body.slice(sep + 2);
          const value = env[name];
          out += value !== undefined && value !== '' ? value : resolve(fallback);
        }
        i = end;
      } else {
        out += expr[i] ?? '';
        i += 1;
      }
    }
    return out;
  };
  return resolve(template);
};

const caddyfile = read('Caddyfile');

const siteBlock = (address: string): string => {
  const start = caddyfile.indexOf(`\n${address} {\n`);
  expect(start, `${address} site block`).toBeGreaterThanOrEqual(0);
  const end = caddyfile.indexOf('\n}\n', start);
  return caddyfile.slice(start, end === -1 ? undefined : end);
};

describe('docker-compose.prod.yml', () => {
  it('requires POSTGRES_PASSWORD instead of falling back to a built-in password', () => {
    const references = composeSource.match(/\$\{POSTGRES_PASSWORD[^}]*\}/g) ?? [];
    expect(references.length).toBeGreaterThanOrEqual(3);
    for (const reference of references) expect(reference).toMatch(/^\$\{POSTGRES_PASSWORD:\?/);
    expect(parseEnv(read('.env.example'))['POSTGRES_PASSWORD']).toBeTruthy();
  });

  it.each([
    ['app', []],
    ['backup', ['DAC_OVERRIDE']],
    ['backup-offsite', ['DAC_READ_SEARCH']],
  ])('runs %s with every capability dropped except %j and no privilege escalation', (name, kept) => {
    const service = compose.services[name];
    expect(service, name).toBeDefined();
    expect(service?.security_opt).toContain('no-new-privileges:true');
    expect(service?.cap_drop).toEqual(['ALL']);
    expect(service?.cap_add).toEqual(kept);
  });

  it('forwards BACKUP_MAX_KIB to the backup service with an empty default and documents it in .env.example', () => {
    expect(compose.services['backup']?.environment['BACKUP_MAX_KIB']).toBe('${BACKUP_MAX_KIB:-}');
    expect(read('.env.example')).toMatch(/^#\s*BACKUP_MAX_KIB=\s*$/m);
  });

  it('keeps PostgreSQL 16 and taskoid_pgdata as unchanged defaults while allowing a major and volume override', () => {
    const postgresImage = compose.services['postgres']?.image ?? '';
    const backupImage = compose.services['backup']?.image ?? '';
    const backupMajor = compose.services['backup']?.environment['BACKUP_PG_MAJOR'] ?? '';
    const pgdataName = compose.volumes['pgdata']?.name ?? '';

    expect(postgresImage).toBe('postgres:${POSTGRES_MAJOR:-16}');
    expect(backupImage).toBe('postgres:${POSTGRES_MAJOR:-16}');
    expect(backupMajor).toBe('${POSTGRES_MAJOR:-16}');
    expect(pgdataName).toBe('${POSTGRES_DATA_VOLUME:-${COMPOSE_PROJECT_NAME:-taskoid}_pgdata}');

    expect(interpolateCompose(postgresImage, {})).toBe('postgres:16');
    expect(interpolateCompose(backupImage, {})).toBe('postgres:16');
    expect(interpolateCompose(backupMajor, {})).toBe('16');
    expect(interpolateCompose(pgdataName, {})).toBe('taskoid_pgdata');
    expect(interpolateCompose(pgdataName, { COMPOSE_PROJECT_NAME: 'drill' })).toBe('drill_pgdata');

    const pg17Env = { POSTGRES_MAJOR: '17', POSTGRES_DATA_VOLUME: 'taskoid_pgdata_17' };
    expect(interpolateCompose(postgresImage, pg17Env)).toBe('postgres:17');
    expect(interpolateCompose(backupImage, pg17Env)).toBe('postgres:17');
    expect(interpolateCompose(backupMajor, pg17Env)).toBe('17');
    expect(interpolateCompose(pgdataName, pg17Env)).toBe('taskoid_pgdata_17');

    expect(read('.env.example')).toMatch(/^#\s*POSTGRES_MAJOR=16\s*$/m);
    expect(read('.env.example')).toMatch(/^#\s*POSTGRES_DATA_VOLUME=taskoid_pgdata\s*$/m);
  });
});

describe('Caddyfile', () => {
  it('bounds header and body reads and idle connections without a write timeout', () => {
    const timeouts = /timeouts \{([^}]*)\}/.exec(caddyfile)?.[1] ?? '';
    for (const key of ['read_header', 'read_body', 'idle']) expect(timeouts).toMatch(new RegExp(`\\b${key} \\d+[smh]\\b`));
    expect(timeouts).not.toMatch(/\bwrite\b/);
    expect(caddyfile).toMatch(/max_header_size \d+KB/);
    expect(caddyfile).toMatch(/request_body \{\s*max_size \d+MB\s*\}/);
  });

  it('proxies plain HTTP only for loopback hosts and redirects every other host to HTTPS', () => {
    const http = siteBlock('http://');
    expect(http).toMatch(/@loopback host localhost 127\.0\.0\.1 ::1\n/);
    expect(http).toMatch(/handle @loopback \{\s*import app_proxy\s*\}/);
    expect(http).toMatch(/handle \{\s*redir https:\/\/\{host\}\{uri\} 308\s*\}/);
    expect(http.match(/import app_proxy/g)).toHaveLength(1);
    expect(http).not.toMatch(/reverse_proxy/);
  });

  it('keeps on-demand TLS gated on the internal domain check for every HTTPS host', () => {
    expect(caddyfile).toContain('ask http://app:46318/internal/domain-check');
    expect(siteBlock('https://')).toMatch(/tls \{\s*on_demand\s*\}\s*import app_proxy/);
  });
});
