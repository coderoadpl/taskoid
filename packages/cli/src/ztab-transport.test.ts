import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createApiClient } from '@taskoid/client';
import { EXIT_CODE_BY_ERROR_CODE, toProblem } from '@taskoid/contract';
import { encodePublicId, notFound, type AppError } from '@taskoid/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createZtabFetch, resolveTransport } from './ztab-transport.js';

const ORIGIN = 'https://taskoid.example.com';
const TRANSPORT = 'ztab:example-pool/taskoid';
const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsxLoader = pathToFileURL(createRequire(join(rootDir, 'package.json')).resolve('tsx')).href;
const uuid = '019b0000-0000-7000-8000-000000000001';
const label = { id: encodePublicId('lbl', uuid), name: 'Example', color: 'grey' };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const tempDir = (): string => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-ztab-')));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

const executable = (directory: string, body: string): string => {
  const file = join(directory, 'ztab');
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
  return file;
};

const callSchema = z.object({ argv: z.array(z.string()), stdin: z.string() });

const fakeZtab = (stdout: string) => {
  const directory = tempDir();
  const log = join(directory, 'calls.jsonl');
  const command = executable(directory, `
    const { appendFileSync, readFileSync } = require('node:fs');
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), stdin: readFileSync(0, 'utf8') }) + '\\n');
    process.stdout.write(${JSON.stringify(stdout)});
  `);
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => callSchema.parse(JSON.parse(line))) : [];
  return { calls, fetchImpl: createZtabFetch(TRANSPORT, { command }) };
};

const executed = (response: Record<string, unknown>): string => JSON.stringify({
  ok: true, actor: 'agent',
  data: {
    status: 'executed', projectId: 'project-1', operationId: 'operation-1',
    result: { response: { status: 200, headers: { 'content-type': 'application/json' }, body: null, bodyOmitted: null, scrubbed: 0, ...response } },
  },
}, null, 2);
const json = (value: unknown) => ({ encoding: 'json', value });
const refused = (code: string, details?: Record<string, unknown>): string =>
  JSON.stringify({ ok: false, actor: 'agent', error: { code, message: 'broker says no', ...(details === undefined ? {} : { details }) } });

const clientWith = (fetchImpl: typeof fetch, extra: Record<string, string> = {}) => createApiClient({
  baseUrl: ORIGIN, fetchImpl,
  headers: () => ({ 'Idempotency-Key': 'key-1', 'Taskoid-Source': 'cli', 'Taskoid-Host': 'worker-1', 'x-tenant': 'acme', ...extra }),
});

const errorOf = async (result: Promise<{ ok: true } | { ok: false; error: AppError }>): Promise<AppError> => {
  const settled = await result;
  if (settled.ok) throw new Error('expected a failure');
  return settled.error;
};

describe('createZtabFetch', () => {
  it('passes the Taskoid headers in argv and the body on stdin, in one command per request', async () => {
    const ztab = fakeZtab(executed({ body: json({ ok: true, data: label }) }));
    await clientWith(ztab.fetchImpl, { 'If-Match': '"3"' }).addLabel({ name: 'private wording' });
    const [call, ...others] = ztab.calls();
    expect(others).toEqual([]);
    expect(call?.argv).toEqual([
      '--json', 'call', 'example-pool/taskoid', 'POST', `${ORIGIN}/api/v1/labels`, '--wait', '--wait-timeout', '45',
      '--header', 'idempotency-key: key-1', '--header', 'if-match: "3"', '--header', 'taskoid-host: worker-1',
      '--header', 'taskoid-source: cli', '--header', 'x-tenant: acme', '--json-body', '-',
    ]);
    expect(JSON.parse(call?.stdin ?? '')).toEqual({ name: 'private wording' });
  });

  it('hands the answer of the server to the API client, problems included', async () => {
    const read = fakeZtab(executed({ body: json({ ok: true, data: { status: 'ok', version: '1.0.0', sha: 'abc' } }) }));
    expect(await clientWith(read.fetchImpl).healthLive()).toMatchObject({ ok: true, value: { status: 'ok' } });
    expect(read.calls()[0]?.argv).not.toContain('--json-body');

    const problem = toProblem(notFound('No such label'), { instance: '/api/v1/labels/x', requestId: 'req-1' });
    const missing = fakeZtab(executed({ status: 404, headers: { 'content-type': 'application/problem+json' }, body: json(problem) }));
    expect(await errorOf(clientWith(missing.fetchImpl).getLabel('x'))).toMatchObject({ code: 'not_found', requestId: 'req-1' });
  });

  it('keeps response headers, text bodies and empty bodies', async () => {
    const text = fakeZtab(executed({ status: 502, headers: { 'content-type': 'text/html', etag: '"1"' }, body: { encoding: 'text', value: '<p>bad gateway</p>' } }));
    const answered = await text.fetchImpl(`${ORIGIN}/api/health`);
    expect([answered.status, answered.headers.get('etag'), await answered.text()]).toEqual([502, '"1"', '<p>bad gateway</p>']);
    const empty = await fakeZtab(executed({ status: 204, headers: {} })).fetchImpl(new URL(`${ORIGIN}/api/health`));
    expect([empty.status, empty.body]).toEqual([204, null]);
  });

  it('never passes an Authorization header', async () => {
    const ztab = fakeZtab(executed({}));
    await expect(ztab.fetchImpl(new Request(`${ORIGIN}/api/v1/me`), { headers: { authorization: 'Bearer example' } })).rejects.toThrow('Authorization');
    expect(ztab.calls()).toEqual([]);
  });

  it.each([
    ['forbidden', undefined, 'forbidden', 4],
    ['constraint_violation', { reason: 'host_not_allowed' }, 'forbidden', 4],
    ['approval_required', { reason: 'secret_policy_batch' }, 'forbidden', 4],
    ['not_found', { reason: 'secret_not_found' }, 'forbidden', 4],
    ['conflict', { reason: 'not_executed', status: 'rejected' }, 'forbidden', 4],
    ['validation', { reason: 'scheme_mismatch' }, 'validation', 2],
    ['validation', { reason: 'request_too_large', requestSent: false }, 'payload_too_large', 2],
    ['provider_error', { reason: 'connect_failed', requestSent: false }, 'unavailable', 8],
  ] as const)('maps a ztab %s %j refusal that never reached Taskoid to %s', async (code, details, expected, exitCode) => {
    const error = await errorOf(clientWith(fakeZtab(refused(code, details)).fetchImpl).addLabel({ name: 'Example' }));
    expect(error).toMatchObject({ code: expected, details: { broker: 'ztab', reason: details?.reason ?? code, mayHaveRun: false, idempotencyKey: 'key-1' } });
    expect(error.message).not.toContain('may still be applied');
    expect(EXIT_CODE_BY_ERROR_CODE[error.code]).toBe(exitCode);
  });

  it.each([
    ['uncertain_outcome', { reason: 'timeout', requestSent: true }, 'unavailable', 8],
    ['conflict', { status: 'executing', awaiting: null }, 'unavailable', 8],
    ['internal', undefined, 'unavailable', 8],
    ['rate_limited', undefined, 'rate_limited', 9],
    ['credential_expired', undefined, 'unauthorized', 3],
    ['unauthorized', undefined, 'unauthorized', 3],
  ] as const)('tells the caller to reuse the key when a write may have run (ztab %s)', async (code, details, expected, exitCode) => {
    const ztab = fakeZtab(refused(code, details));
    const error = await errorOf(clientWith(ztab.fetchImpl).addLabel({ name: 'Example' }));
    expect(error).toMatchObject({ code: expected, details: { mayHaveRun: true, idempotencyKey: 'key-1' } });
    expect(error.message).toContain('--idempotency-key key-1');
    expect(EXIT_CODE_BY_ERROR_CODE[error.code]).toBe(exitCode);
    expect(ztab.calls()).toHaveLength(1);
  });

  it('gives no write advice for a failed read, nor a key that was not sent', async () => {
    const read = await errorOf(clientWith(fakeZtab(refused('internal')).fetchImpl).healthLive());
    expect(read.message).toBe('ztab could not complete the request (internal): broker says no');
    expect(read.details).toEqual({ broker: 'ztab', reason: 'internal' });
    const api = createApiClient({ baseUrl: ORIGIN, fetchImpl: fakeZtab(refused('internal')).fetchImpl });
    expect((await errorOf(api.addLabel({ name: 'Example' }))).message).toContain('check whether it was applied');
  });

  it('names the header the secret does not admit', async () => {
    const error = await errorOf(clientWith(fakeZtab(refused('validation', { reason: 'forbidden_header', header: 'taskoid-host', requestSent: false })).fetchImpl).healthLive());
    expect(error).toMatchObject({ code: 'forbidden', message: expect.stringContaining('--allow-header taskoid-host') });
  });

  it('reports a request that waits for the owner as a pending conflict', async () => {
    const pending = JSON.stringify({ ok: true, actor: 'agent', data: { status: 'submitted', awaiting: 'owner', projectId: 'project-1', operationId: 'operation-1' } });
    const error = await errorOf(clientWith(fakeZtab(pending).fetchImpl).addLabel({ name: 'Example' }));
    expect(error).toMatchObject({
      code: 'conflict', details: { reason: 'broker_approval_pending', projectId: 'project-1', operationId: 'operation-1', idempotencyKey: 'key-1' },
    });
    expect(error.message).toMatch(/owner to approve project project-1.*--idempotency-key key-1/u);
    expect(EXIT_CODE_BY_ERROR_CODE[error.code]).toBe(6);
  });

  it('explains an answer that ztab did not deliver', async () => {
    const tooLarge = fakeZtab(executed({ bodyOmitted: { reason: 'too_large', bytesRead: 3_000_000 } }));
    expect(await errorOf(clientWith(tooLarge.fetchImpl).listLabels())).toMatchObject({ code: 'internal', message: expect.stringContaining('--limit') });
  });

  it.each(['', 'not json', '{"ok":true,"data":{"status":"odd"}}', '{"ok":"maybe"}'])('refuses the unexpected output %j', async (stdout) => {
    expect(await errorOf(clientWith(fakeZtab(stdout).fetchImpl).addLabel({ name: 'Example' })))
      .toMatchObject({ code: 'internal', details: { reason: 'broker_output_invalid', mayHaveRun: true } });
  });

  it('says that the command is missing or cannot start', async () => {
    const directory = tempDir();
    const missing = createZtabFetch(TRANSPORT, { command: join(directory, 'absent') });
    expect(await errorOf(clientWith(missing).addLabel({ name: 'Example' })))
      .toMatchObject({ code: 'unavailable', message: expect.stringContaining('not found on PATH'), details: { reason: 'broker_missing', mayHaveRun: false } });
    const plainFile = join(directory, 'plain');
    writeFileSync(plainFile, '', { mode: 0o600 });
    expect(await errorOf(clientWith(createZtabFetch(TRANSPORT, { command: plainFile })).healthLive())).toMatchObject({ details: { reason: 'broker_not_started' } });
  });

  it('stops a command that hangs, on its own deadline and on the abort of the caller', async () => {
    const command = executable(tempDir(), 'setInterval(() => {}, 1000);');
    const error = await errorOf(clientWith(createZtabFetch(TRANSPORT, { command, timeoutMs: 100 })).addLabel({ name: 'Example' }));
    expect(error).toMatchObject({ code: 'unavailable', details: { reason: 'broker_timeout', mayHaveRun: true, idempotencyKey: 'key-1' } });
    const hanging = createZtabFetch(TRANSPORT, { command });
    await expect(hanging(`${ORIGIN}/api/health`, { signal: AbortSignal.timeout(100) })).rejects.toThrow('timeout');
    await expect(hanging(`${ORIGIN}/api/health`, { signal: AbortSignal.abort('stop') })).rejects.toBe('stop');
  });
});

describe('resolveTransport', () => {
  it('prefers the environment, lets it select a direct connection and defaults to none', () => {
    expect(resolveTransport({}, {})).toEqual({ ok: true, value: null });
    expect(resolveTransport({ transport: TRANSPORT }, {})).toEqual({ ok: true, value: TRANSPORT });
    expect(resolveTransport({ transport: TRANSPORT }, { TASKOID_TRANSPORT: 'ztab:other/secret' })).toEqual({ ok: true, value: 'ztab:other/secret' });
    expect(resolveTransport({ transport: TRANSPORT }, { TASKOID_TRANSPORT: 'none' })).toEqual({ ok: true, value: null });
  });

  it.each(['', 'ztab', 'ztab:agents', 'ztab:--project/x', 'ztab:example-pool/taskoid extra', 'curl:example-pool/taskoid'])('refuses %j instead of connecting directly', (value) => {
    expect(resolveTransport({}, { TASKOID_TRANSPORT: value })).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});

describe('the CLI through a broker', () => {
  const BROKER_TOKEN = 'token-held-by-the-broker';
  const requestSchema = z.object({ method: z.string(), url: z.string(), headers: z.record(z.string(), z.unknown()), body: z.string() });

  const startServer = async () => {
    const requests: z.output<typeof requestSchema>[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        requests.push(requestSchema.parse({ method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString('utf8') }));
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ ok: true, data: { status: 'ok', version: '1.0.0', sha: 'abc', database: 'up' } }));
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    cleanups.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
    return { requests, origin: `http://127.0.0.1:${String(z.object({ port: z.number() }).parse(server.address()).port)}` };
  };

  const forwardingZtab = (directory: string): void => {
    executable(directory, `
      const args = process.argv.slice(2);
      const [method, url] = [args[3], args[4]];
      const headers = { authorization: 'Bearer ${BROKER_TOKEN}' };
      args.forEach((arg, index) => { if (arg === '--header') { const [name, ...value] = args[index + 1].split(': '); headers[name] = value.join(': '); } });
      const body = args.includes('--json-body') ? require('node:fs').readFileSync(0, 'utf8') : undefined;
      fetch(url, { method, headers, body }).then(async (answer) => {
        const response = { status: answer.status, headers: { 'content-type': answer.headers.get('content-type') }, body: { encoding: 'json', value: await answer.json() }, bodyOmitted: null };
        console.log(JSON.stringify({ ok: true, actor: 'agent', data: { status: 'executed', projectId: 'p', operationId: 'o', result: { response } } }));
      });
    `);
  };

  const cli = (args: readonly string[], home: string, env: NodeJS.ProcessEnv, input = '') => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, ['--import', tsxLoader, join(rootDir, 'packages/cli/src/main.ts'), '--json', ...args], {
      cwd: home, env: { PATH: `${join(home, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`, HOME: home, TMPDIR: tmpdir(), ...env }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.end(input);
    const output = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => { output.stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { output.stderr += String(chunk); });
    child.on('close', (code) => resolve({ code, ...output }));
  });

  it('works without a login from a saved profile, and refuses to sign in', async () => {
    const server = await startServer();
    const home = tempDir();
    mkdirSync(join(home, 'bin'));
    forwardingZtab(join(home, 'bin'));
    const selected = await cli(['origin', 'use', server.origin, '--transport', TRANSPORT], home, {});
    expect(JSON.parse(selected.stdout)).toEqual({ ok: true, data: { origin: server.origin, transport: TRANSPORT } });

    const [health, login] = await Promise.all([
      cli(['--workspace', 'acme', 'health'], home, {}),
      cli(['login', '--email', 'demo@example.com', '--password', 'example'], home, {}),
    ]);
    expect([health.code, JSON.parse(health.stdout)]).toEqual([0, expect.objectContaining({ ok: true })]);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({ method: 'GET', url: '/api/health', headers: { authorization: `Bearer ${BROKER_TOKEN}`, 'x-tenant': 'acme', 'taskoid-source': 'cli' } });
    expect([login.code, JSON.parse(login.stdout)]).toEqual([2, expect.objectContaining({ code: 'validation', detail: expect.stringContaining('ztab') })]);
    expect(health.stdout + health.stderr + readFileSync(join(home, '.config', 'taskoid', 'config.json'), 'utf8')).not.toContain(BROKER_TOKEN);
  }, 30_000);

  it('serves MCP tools through the broker and passes its refusal on', async () => {
    const server = await startServer();
    const home = tempDir();
    mkdirSync(join(home, 'bin'));
    const env = { TASKOID_ORIGIN: server.origin, TASKOID_WORKSPACE: 'acme', TASKOID_TRANSPORT: TRANSPORT };
    const call = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_context', arguments: { include: [] } } })}\n`;
    forwardingZtab(join(home, 'bin'));
    await cli(['mcp'], home, env, call);
    expect(server.requests[0]).toMatchObject({ url: '/api/v1/me', headers: { authorization: `Bearer ${BROKER_TOKEN}`, 'taskoid-source': 'mcp' } });

    const sent = server.requests.length;
    executable(join(home, 'bin'), `process.stdout.write(${JSON.stringify(refused('constraint_violation', { reason: 'path_not_allowed' }))});`);
    const denied = await cli(['mcp'], home, env, call);
    expect(JSON.parse(denied.stdout)).toMatchObject({ result: { structuredContent: { ok: false, error: { code: 'forbidden', details: { broker: 'ztab', reason: 'path_not_allowed' } } } } });
    expect(server.requests).toHaveLength(sent);
  }, 30_000);
});
