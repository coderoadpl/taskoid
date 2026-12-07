import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';

import { resolveDatabaseUrl } from '../server/core/config.js';

import { assert, run, tsxBin } from './smoke-cli.js';
import { bootServer, ephemeralPort, killServer } from './server-harness.js';

const baseDatabaseUrl = resolveDatabaseUrl(process.env);

export const databaseUrlFor = (name: string): string => {
  const url = new URL(baseDatabaseUrl);
  url.pathname = `/${name}`;
  return url.toString();
};

export const recreateSeededDatabase = async (name: string): Promise<string> => {
  assert(/^taskoid_[a-z0-9_]+$/.test(name), `refusing to recreate a database outside the taskoid_* namespace: ${name}`);
  const admin = new pg.Client({ connectionString: baseDatabaseUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const databaseUrl = databaseUrlFor(name);
  for (const step of ['server/adapters/db/migrate.ts', 'server/adapters/db/seed.ts']) {
    const result = await run(tsxBin, [step], { DATABASE_URL: databaseUrl });
    assert(result.code === 0, `${step} failed on ${name}:\n${result.stdout}${result.stderr}`);
  }
  return databaseUrl;
};

export interface SeededServer {
  baseUrl: string;
  databaseUrl: string;
  stop: () => Promise<void>;
}

export const startSeededServer = async (name: string, env: NodeJS.ProcessEnv = {}): Promise<SeededServer> => {
  const databaseUrl = await recreateSeededDatabase(name);
  const webDistDir = mkdtempSync(join(tmpdir(), `${name}-web-`));
  writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><title>taskoid</title>\n');
  const port = await ephemeralPort();
  try {
    const child = await bootServer({ port, databaseUrl, webDistDir, env });
    return {
      baseUrl: `http://localhost:${String(port)}`,
      databaseUrl,
      stop: async () => {
        await killServer(child);
        rmSync(webDistDir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(webDistDir, { recursive: true, force: true });
    throw error;
  }
};
