import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { toProblem, workLogEventToWire, workLogToWire } from '@taskoid/contract';
import { encodePublicId, type WorkLog } from '@taskoid/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { CliConfig } from './config.js';
import { runHook, readProcessStdin, type HookDeps } from './hook.js';
import { defaultOutboxDir, openHookOutbox } from './hook-outbox.js';

const ORIGIN = 'http://taskoid.test';
const PROJECT = encodePublicId('prj', '0193a5c2-7b1e-7000-8000-000000000001') ?? '';

interface Recorded { method: string; path: string; headers: Record<string, string>; body: Record<string, unknown> }

const bodySchema = z.record(z.string(), z.unknown());

const sampleLog = (id: string, agentKind: WorkLog['agentKind'], nativeSessionId: string, agentId: string | null, parent: string | null): WorkLog => ({
  id, tenantId: 'acme', projectId: null, actorId: null, tokenId: null, installationId: null, agentKind, provider: null,
  nativeSessionId, nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId, agentType: null, parentWorkLogId: parent,
  t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'test-host', cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null,
  commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null, artifacts: [],
  state: 'active', evidenceLevel: 'client-reported', startedAt: '2026-12-07T10:00:00.000Z', lastActivityAt: '2026-12-07T10:00:00.000Z',
  endedAt: null, localSequence: 0, version: 1,
});

const json = (status: number, value: unknown, contentType = 'application/json') =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': contentType } });

const fakeServer = () => {
  const requests: Recorded[] = [];
  const logs = new Map<string, string>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const text = typeof init?.body === 'string' ? init.body : '{}';
    const body = bodySchema.parse(JSON.parse(text));
    requests.push({ method: init?.method ?? 'GET', path: url.pathname, headers, body });
    const upsert = /^\/api\/v1\/worklogs\/by-session\/([^/]+)\/([^/]+)$/u.exec(url.pathname);
    if (upsert !== null) {
      const agentKind = z.enum(['claude-code', 'codex', 'antigravity']).parse(upsert[1]);
      const nativeSessionId = decodeURIComponent(upsert[2] ?? '');
      const agentId = typeof body['agentId'] === 'string' ? body['agentId'] : null;
      const key = `${agentKind}|${nativeSessionId}|${agentId ?? ''}`;
      const id = logs.get(key) ?? randomUUID();
      logs.set(key, id);
      const parent = typeof body['parentWorkLogId'] === 'string' ? body['parentWorkLogId'] : null;
      const parentUuid = parent === null ? null : [...logs.entries()].find(([, uuid]) => encodePublicId('wl', uuid) === parent)?.[1] ?? null;
      return json(200, { ok: true, data: { workLog: workLogToWire(sampleLog(id, agentKind, nativeSessionId, agentId, parentUuid)) } });
    }
    const event = /^\/api\/v1\/worklogs\/([^/]+)\/events$/u.exec(url.pathname);
    if (event !== null) {
      const uuid = [...logs.values()].find((candidate) => encodePublicId('wl', candidate) === event[1]) ?? randomUUID();
      const now = '2026-12-07T10:00:00.000Z';
      return json(200, { ok: true, data: {
        workLog: workLogToWire(sampleLog(uuid, 'claude-code', 's', null, null)),
        event: workLogEventToWire({
          id: randomUUID(), workLogId: uuid, eventName: z.string().parse(body['eventName']), sourceEventId: z.string().parse(body['sourceEventId']),
          occurredAt: now, receivedAt: now, data: bodySchema.parse(body['data'] ?? {}),
        }),
        duplicate: false,
      } });
    }
    return json(404, { ok: false });
  };
  return { requests, fetchImpl, logs };
};

const downFetch: typeof fetch = () => Promise.reject(new TypeError('fetch failed'));
const hangingFetch: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')); });
});

const config: CliConfig = { version: 2, currentOrigin: ORIGIN, profiles: { [ORIGIN]: { token: 'tok', tenant: 'acme' } } };

let root: string;

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=taskoid', '-c', 'user.email=taskoid@example.test', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'ignore' });
};

const initRepo = (path: string, taskoidJson?: unknown): string => {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q');
  if (taskoidJson !== undefined) writeFileSync(join(path, '.taskoid.json'), `${JSON.stringify(taskoidJson)}\n`);
  git(path, 'commit', '-q', '--allow-empty', '-m', 'init');
  return path;
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-hook-')));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const fresh = (name: string): string => {
  const path = join(root, `${name}-${randomUUID().slice(0, 8)}`);
  mkdirSync(path, { recursive: true });
  return path;
};

interface Harness { outboxDir: string; cwd: string; clock: { now: number } }

const setup = (cwd?: string): Harness => ({ outboxDir: join(fresh('outbox'), 'outbox'), cwd: cwd ?? fresh('plain'), clock: { now: Date.parse('2026-12-07T10:00:00.000Z') } });

const deps = (harness: Harness, payload: Record<string, unknown>, fetchImpl: typeof fetch, realClock = false): HookDeps => ({
  env: {}, cwd: harness.cwd, hostname: 'test-host',
  now: realClock ? Date.now : () => harness.clock.now,
  loadConfig: () => config,
  readStdin: () => Promise.resolve(JSON.stringify(payload)),
  fetchImpl,
});

const hook = (harness: Harness, name: string, event: string, payload: Record<string, unknown>, fetchImpl: typeof fetch, realClock = false) =>
  runHook({ harness: name, event, outboxDir: harness.outboxDir, budgetMs: 1200 }, deps(harness, { cwd: harness.cwd, ...payload }, fetchImpl, realClock));

describe('runHook offline', () => {
  it('exits within the budget when the server hangs, keeps the entry private, and the next hook flushes it', async () => {
    const harness = setup();
    const started = Date.now();
    const offline = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'off-1', source: 'startup' }, hangingFetch, true);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(offline).toMatchObject({ action: 'recorded', queued: true, flushed: 0, pending: 1 });
    expect(offline.output?.hookSpecificOutput.additionalContext).toContain('Taskoid unreachable: 1 update(s) queued offline');
    expect(JSON.stringify(offline.output)).not.toContain('decision');
    const entries = join(harness.outboxDir, 'entries');
    const [file = ''] = readdirSync(entries);
    expect(statSync(join(entries, file)).mode & 0o777).toBe(0o600);
    expect(statSync(entries).mode & 0o777).toBe(0o700);
    expect(statSync(harness.outboxDir).mode & 0o777).toBe(0o700);

    const down = await hook(harness, 'claude-code', 'PostToolUse', { session_id: 'off-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-1' }, downFetch);
    expect(down).toMatchObject({ queued: true, flushed: 0, pending: 2 });

    const server = fakeServer();
    harness.clock.now += 1_000;
    const online = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'off-1', source: 'resume' }, server.fetchImpl);
    expect(online).toMatchObject({ flushed: 3, dropped: 0, pending: 0 });
    expect(online.output?.hookSpecificOutput.additionalContext).toMatch(/^Taskoid WorkLog: wl_/u);
    expect(server.requests.filter((request) => request.path.endsWith('/events')).map((request) => request.body['eventName']))
      .toEqual(['session.started', 'tool.receipt', 'session.started']);
    const upserts = server.requests.filter((request) => request.method === 'PUT');
    expect(upserts[0]?.body).toMatchObject({ host: 'test-host', startedAt: expect.any(String) });
    expect(upserts[0]?.headers).toMatchObject({ authorization: 'Bearer tok', 'taskoid-source': 'hook', 'x-tenant': 'acme' });
    expect(readdirSync(entries)).toEqual([]);
  });

  it('drops an entry the server rejects for good', async () => {
    const harness = setup();
    const conflict: typeof fetch = () => Promise.resolve(json(409, toProblem({ code: 'conflict', message: 'stale' }, { instance: '/x', requestId: 'r' }), 'application/problem+json'));
    const result = await hook(harness, 'codex', 'Interrupt', { session_id: 'cx-1' }, conflict);
    expect(result).toMatchObject({ queued: true, flushed: 0, dropped: 1, pending: 0 });
  });
});

describe('runHook events', () => {
  it('prints nothing on Stop, debounces it and dedupes a replay', async () => {
    const harness = setup();
    const server = fakeServer();
    const first = await hook(harness, 'claude-code', 'Stop', { session_id: 'st-1' }, server.fetchImpl);
    expect(first).toMatchObject({ queued: true, flushed: 1, output: null });
    harness.clock.now += 10_000;
    const debounced = await hook(harness, 'claude-code', 'Stop', { session_id: 'st-1' }, server.fetchImpl);
    expect(debounced).toMatchObject({ queued: false, flushed: 0, output: null });
    const active = await hook(harness, 'claude-code', 'Stop', { session_id: 'st-2', stop_hook_active: true }, server.fetchImpl);
    expect(active).toMatchObject({ queued: false, output: null });
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.body).not.toHaveProperty('state');

    const offline = setup();
    await hook(offline, 'codex', 'Interrupt', { session_id: 'rp-1', turn_id: 't-1' }, downFetch);
    const replay = await hook(offline, 'codex', 'Interrupt', { session_id: 'rp-1', turn_id: 't-1' }, downFetch);
    expect(replay).toMatchObject({ queued: false, pending: 1 });
    const sent = fakeServer();
    await hook(offline, 'codex', 'SessionStart', { session_id: 'rp-1' }, sent.fetchImpl);
    const afterSend = await hook(offline, 'codex', 'Interrupt', { session_id: 'rp-1', turn_id: 't-1' }, sent.fetchImpl);
    expect(afterSend).toMatchObject({ queued: false, flushed: 0 });
    expect(sent.requests.filter((request) => request.body['state'] === 'interrupted')).toHaveLength(1);
  });

  it('never sends the prompt and prints context only when the task reference changes', async () => {
    const harness = setup();
    const server = fakeServer();
    const prompt = 'Please fix WEB-7 with the secret plan';
    const first = await hook(harness, 'claude-code', 'UserPromptSubmit', { session_id: 'up-1', prompt }, server.fetchImpl);
    expect(first.output?.hookSpecificOutput).toEqual({
      hookEventName: 'UserPromptSubmit',
      additionalContext: 'Taskoid task reference(s) in this prompt: WEB-7.\nLink them to this session with: taskoid worklog link-task <worklog> <ref>',
    });
    const same = await hook(harness, 'claude-code', 'UserPromptSubmit', { session_id: 'up-1', prompt: 'WEB-7 again' }, server.fetchImpl);
    expect(same.output).toBeNull();
    const changed = await hook(harness, 'claude-code', 'UserPromptSubmit', { session_id: 'up-1', prompt: 'now OPS-2' }, server.fetchImpl);
    expect(changed.output?.hookSpecificOutput.additionalContext).toContain('OPS-2');
    expect(JSON.stringify(server.requests)).not.toContain('secret plan');
    expect(server.requests).toHaveLength(0);
  });

  it('creates a child WorkLog linked to its parent for a subagent', async () => {
    const harness = setup();
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SubagentStart', { session_id: 'sa-1', agent_id: 'agent-7', agent_type: 'Explore' }, server.fetchImpl);
    expect(result).toMatchObject({ flushed: 1, pending: 0 });
    const [parent, child] = server.requests.filter((request) => request.method === 'PUT');
    expect(parent?.body).not.toHaveProperty('agentId');
    expect(child?.body).toMatchObject({ agentId: 'agent-7', agentType: 'Explore', state: 'active' });
    expect(child?.body['parentWorkLogId']).toBe(encodePublicId('wl', server.logs.get('claude-code|sa-1|') ?? ''));
    await hook(harness, 'claude-code', 'SubagentStop', { session_id: 'sa-1', agent_id: 'agent-7' }, server.fetchImpl);
    const stop = server.requests.filter((request) => request.method === 'PUT').at(-1);
    expect(stop?.body).toMatchObject({ agentId: 'agent-7', state: 'ended', parentWorkLogId: child?.body['parentWorkLogId'] });
  });

  it('marks a Codex interrupt and records Antigravity identity', async () => {
    const harness = setup();
    const server = fakeServer();
    await hook(harness, 'codex', 'interrupt', { session_id: 'cx-9', thread_id: 'th-1' }, server.fetchImpl);
    expect(server.requests[0]?.path).toBe('/api/v1/worklogs/by-session/codex/cx-9');
    expect(server.requests[0]?.body).toMatchObject({ state: 'interrupted', nativeThreadId: 'th-1', provider: 'codex' });

    const workspaceRoot = fresh('antigravity');
    await runHook({ harness: 'antigravity', event: 'SessionStart', outboxDir: harness.outboxDir, budgetMs: 1200 },
      deps(harness, { conversationId: 'conv-1', workspaceRoot }, server.fetchImpl));
    const upsert = server.requests.find((request) => request.path === '/api/v1/worklogs/by-session/antigravity/conv-1');
    expect(upsert?.body).toMatchObject({ repoRoot: workspaceRoot, provider: 'antigravity' });
  });

  it('ignores an unknown harness, an unknown event and a payload without a session', async () => {
    const harness = setup();
    const server = fakeServer();
    expect((await hook(harness, 'cursor', 'Stop', { session_id: 's' }, server.fetchImpl)).action).toBe('ignored');
    expect((await hook(harness, 'codex', 'PreToolUse', { session_id: 's' }, server.fetchImpl)).action).toBe('ignored');
    expect((await hook(harness, 'codex', 'Stop', {}, server.fetchImpl)).action).toBe('ignored');
    expect(server.requests).toHaveLength(0);
  });
});

describe('runHook routing through .taskoid.json', () => {
  it('does nothing in a declined repository', async () => {
    const repo = initRepo(fresh('declined'), { version: 1, declined: true, askedAt: '2026-12-01T10:00:00.000Z' });
    const harness = setup(repo);
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'd-1' }, server.fetchImpl);
    expect(result).toMatchObject({ action: 'declined', queued: false, output: null });
    expect(server.requests).toHaveLength(0);
    expect(() => readdirSync(harness.outboxDir)).toThrow();
  });

  it('routes a project repository to its project', async () => {
    const repo = initRepo(fresh('project'), { version: 1, workspaceId: 'acme', mode: 'project', projectId: PROJECT, displayName: 'Taskoid' });
    const harness = setup(repo);
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'p-1' }, server.fetchImpl);
    expect(server.requests[0]?.body).toMatchObject({ projectId: PROJECT, repoRoot: repo });
    expect(result.output?.hookSpecificOutput.additionalContext).toContain(`Project: ${PROJECT} (Taskoid).`);
  });

  it('never picks a project in a shared repository and lists the candidates', async () => {
    const repo = initRepo(fresh('shared'), {
      version: 1, workspaceId: 'acme', mode: 'shared', routes: [{ projectId: PROJECT, label: 'Book' }],
    });
    const harness = setup(repo);
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'sh-1' }, server.fetchImpl);
    expect(server.requests[0]?.body).not.toHaveProperty('projectId');
    expect(result.output?.hookSpecificOutput.additionalContext).toContain(`- ${PROJECT} Book`);
  });

  it('records an unmapped repository as unrouted with its path', async () => {
    const repo = initRepo(fresh('unmapped'));
    const harness = setup(repo);
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'u-1' }, server.fetchImpl);
    expect(server.requests[0]?.body).toMatchObject({ repoRoot: repo });
    expect(server.requests[0]?.body).not.toHaveProperty('projectId');
    expect(result.output?.hookSpecificOutput.additionalContext).toContain(`Unrouted: no .taskoid.json for ${repo}.`);
  });

  it('resolves a linked worktree through the main checkout', async () => {
    const main = initRepo(fresh('main'), { version: 1, workspaceId: 'acme', mode: 'project', projectId: PROJECT });
    const worktree = join(fresh('worktrees'), 'feature');
    git(main, 'worktree', 'add', '-q', '-b', 'feature', worktree);
    const harness = setup(realpathSync(worktree));
    const server = fakeServer();
    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'wt-1' }, server.fetchImpl);
    expect(server.requests[0]?.body).toMatchObject({ projectId: PROJECT, repoRoot: main, worktreePath: realpathSync(worktree) });
  });
});

describe('outbox', () => {
  it('defaults to the XDG state directory', () => {
    expect(defaultOutboxDir({ TASKOID_OUTBOX_DIR: '/custom' }, '/home/u')).toBe('/custom');
    expect(defaultOutboxDir({ XDG_STATE_HOME: '/state' }, '/home/u')).toBe('/state/taskoid/outbox');
    expect(defaultOutboxDir({}, '/home/u')).toBe('/home/u/.local/state/taskoid/outbox');
  });

  it('discards an unreadable entry and survives a corrupt session state', () => {
    const outboxDir = join(fresh('corrupt'), 'outbox');
    const outbox = openHookOutbox(outboxDir);
    writeFileSync(join(outboxDir, 'entries', 'broken.json'), '{');
    writeFileSync(join(outboxDir, 'sessions', 'x.json'), '{');
    expect(outbox.list()).toEqual([]);
    expect(readdirSync(join(outboxDir, 'entries'))).toEqual([]);
    expect(outbox.readState('codex', 'x').sentKeys).toEqual([]);
    outbox.writeState('codex', 'x', { version: 1, lastSequence: 5, taskRefs: [], sentKeys: ['k'] });
    expect(outbox.readState('codex', 'x')).toMatchObject({ lastSequence: 5, sentKeys: ['k'] });
    const [stateFile = ''] = readdirSync(join(outboxDir, 'sessions')).filter((name) => name !== 'x.json');
    expect(statSync(join(outboxDir, 'sessions', stateFile)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(outboxDir, 'sessions', stateFile), 'utf8'))).toMatchObject({ lastSequence: 5 });
  });
});

describe('readProcessStdin', () => {
  it('reads a finished stream and gives up on one that stays open', async () => {
    const done = new PassThrough();
    const reading = readProcessStdin(500, done);
    done.end('{"session_id":"s"}');
    expect(await reading).toBe('{"session_id":"s"}');

    const open = new PassThrough();
    const started = Date.now();
    open.write('{"partial":');
    expect(await readProcessStdin(50, open)).toBe('{"partial":');
    expect(Date.now() - started).toBeLessThan(400);
    expect(await readProcessStdin(0, new PassThrough())).toBe('');
  });
});
