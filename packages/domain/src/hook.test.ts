import { describe, expect, it } from 'vitest';

import {
  checkedHookRoute, emptyHookSessionState, extractTaskRefs, formatHookContext, HOOK_CONTEXT_MAX_LINES, HOOK_DEDUPE_KEY_MAX, HOOK_EVENTS, HOOK_HARNESSES, hookDedupeKey,
  hookLogKey, hookOutboxEntrySchema, hookOutput, hookPayloadDigest, isNonBlockingHookOutput, isTaskoidTool, normalizeHook, parseHookEvent, parseHookHarness, planHook,
  isWellFormedText, legacyHookDedupeKey, rememberSentKey, renderHookContext, STOP_DEBOUNCE_MS, stopDue, taskRefsChanged,
  type HookEvent, type HookHarness, type HookPayload, type HookPlanInput, type HookRoute, type HookSession, type HookSessionState,
} from './hook.js';
import { encodePublicId } from './public-id.js';

const NOW = Date.parse('2026-12-07T10:00:00.000Z');
const PROJECT = encodePublicId('prj', '0193a5c2-7b1e-7000-8000-000000000001') ?? '';
const INSTALLATION = encodePublicId('ins', '0193a5c2-7b1e-7000-8000-0000000000aa') ?? '';
const unrouted: HookRoute = { kind: 'unrouted', reason: 'unmapped', repoRoot: '/repo', worktreePath: null };

const session = (harness: HookHarness, event: HookEvent, payload: HookPayload, env: Record<string, string> = {}): HookSession => {
  const result = normalizeHook(harness, event, payload, env);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const plan = (overrides: Partial<HookPlanInput> & { session: HookSession }) => planHook({
  route: unrouted, state: emptyHookSessionState(), nowMs: NOW, host: 'mbp', installationId: INSTALLATION,
  origin: 'https://taskoid.example', workspace: 'acme', payloadDigest: 'digest', ...overrides,
});

describe('parsing harnesses and events', () => {
  it('accepts the three harnesses and refuses others', () => {
    expect(HOOK_HARNESSES.map(parseHookHarness)).toEqual([...HOOK_HARNESSES]);
    expect(parseHookHarness(' Codex ')).toBe('codex');
    expect(parseHookHarness('cursor')).toBeNull();
  });

  it('matches event names regardless of case and punctuation', () => {
    expect(parseHookEvent('session-start')).toBe('SessionStart');
    expect(parseHookEvent('post_tool_use_failure')).toBe('PostToolUseFailure');
    expect(parseHookEvent('interrupt')).toBe('Interrupt');
    expect(parseHookEvent('PreToolUse')).toBeNull();
  });
});

describe('normalizeHook', () => {
  it('captures the Claude Code identity fields', () => {
    const captured = session('claude-code', 'SubagentStop', {
      session_id: 'cc-1', cwd: '/repo', transcript_path: '/t.jsonl', source: 'startup', agent_id: 'agent-7', agent_type: 'Explore',
      prompt_id: 'p-1', tool_use_id: 'tu-1', stop_hook_active: true,
    });
    expect(captured).toMatchObject({
      harness: 'claude-code', nativeSessionId: 'cc-1', cwd: '/repo', transcriptPath: '/t.jsonl', source: 'startup',
      agentId: 'agent-7', agentType: 'Explore', promptId: 'p-1', toolUseId: 'tu-1', stopHookActive: true,
    });
    expect(captured.nativeThreadId).toBeUndefined();
  });

  it('captures the Codex identity fields', () => {
    expect(session('codex', 'Stop', {
      session_id: 'cx-1', cwd: '/repo', transcript_path: '/r.jsonl', turn_id: 'turn-3', model: 'gpt-6.2-sol', thread_id: 'th-9', root_session_id: 'root-1',
    })).toMatchObject({ nativeSessionId: 'cx-1', turnId: 'turn-3', model: 'gpt-6.2-sol', nativeThreadId: 'th-9', rootSessionId: 'root-1' });
  });

  it('captures the Antigravity conversationId and workspaceRoot', () => {
    expect(session('antigravity', 'SessionStart', { conversationId: 'conv-42', workspaceRoot: '/work/root' }))
      .toMatchObject({ harness: 'antigravity', nativeSessionId: 'conv-42', repoRoot: '/work/root' });
  });

  it('refuses a payload without a session id', () => {
    expect(normalizeHook('claude-code', 'Stop', {}, {}).ok).toBe(false);
    expect(normalizeHook('antigravity', 'Stop', {}, {}).ok).toBe(false);
  });

  it('takes T3 ids from a thread URL and ignores a malformed value', () => {
    expect(session('codex', 'Stop', { session_id: 'cx-1' }, { T3CODE_THREAD_ID: 'thread-1', T3CODE_ENVIRONMENT_ID: 'env-1' }))
      .toMatchObject({ t3ThreadId: 'thread-1', t3EnvironmentId: 'env-1' });
    const internal = session('codex', 'Stop', { session_id: 'cx-1' }, { T3CODE_THREAD_ID: 't3-thread://thread-1' });
    expect(internal.t3ThreadId).toBeUndefined();
  });

  it('keeps the prompt only for UserPromptSubmit and the failure only for failing events', () => {
    expect(session('claude-code', 'UserPromptSubmit', { session_id: 's', prompt: 'Fix WEB-1' }).prompt).toBe('Fix WEB-1');
    expect(session('claude-code', 'Stop', { session_id: 's', prompt: 'Fix WEB-1' }).prompt).toBeUndefined();
    expect(session('claude-code', 'StopFailure', { session_id: 's', error: { message: 'rate limited' } }).failure).toEqual({ category: 'unknown' });
  });

  it('reduces a failure to an allow-listed category, code and status', () => {
    expect(session('claude-code', 'StopFailure', { session_id: 's', error: { type: 'rate_limit_error', message: 'slow down sk-live_123' }, status: 429 }).failure)
      .toEqual({ category: 'rate_limit', code: 'rate_limit_error', status: 429 });
    expect(session('claude-code', 'StopFailure', { session_id: 's', error_type: 'overloaded_error' }).failure).toEqual({ category: 'overloaded', code: 'overloaded_error' });
    expect(session('claude-code', 'StopFailure', { session_id: 's', error: { status: 401 } }).failure).toEqual({ category: 'authentication', status: 401 });
    expect(session('claude-code', 'StopFailure', { session_id: 's', code: 'ECONNRESET' }).failure).toEqual({ category: 'network', code: 'ECONNRESET' });
    expect(session('claude-code', 'StopFailure', { session_id: 's', code: 'my token is hunter2', status: 9999 }).failure).toEqual({ category: 'unknown' });
    expect(session('claude-code', 'PostToolUseFailure', { session_id: 's', error: 'permission denied for /home/ann' }).failure).toEqual({ category: 'tool_error' });
  });

  it('allow-lists the SessionStart source and the SessionEnd reason', () => {
    expect(session('claude-code', 'SessionStart', { session_id: 's', source: 'resume' }).source).toBe('resume');
    expect(session('claude-code', 'SessionStart', { session_id: 's', source: 'secret-source' }).source).toBeUndefined();
    expect(session('claude-code', 'SessionEnd', { session_id: 's', reason: 'logout' }).reason).toBe('logout');
    expect(session('claude-code', 'SessionEnd', { session_id: 's', reason: 'user typed ann@example.com' }).reason).toBe('other');
  });

  it('marks a model request as failed only when it failed', () => {
    expect(session('codex', 'PostModelRequest', { session_id: 's', status: 500 }).modelFailed).toBe(true);
    expect(session('codex', 'PostModelRequest', { session_id: 's', status: 'failed' }).modelFailed).toBe(true);
    expect(session('codex', 'PostModelRequest', { session_id: 's', status: 'Error' }).modelFailed).toBe(true);
    expect(session('codex', 'PostModelRequest', { session_id: 's', status: 'completed' }).modelFailed).toBe(false);
    expect(session('codex', 'PostModelRequest', { session_id: 's', status: 200 }).modelFailed).toBe(false);
  });

  it('leaves the root session to the plan when the payload names none', () => {
    expect(session('codex', 'Stop', { session_id: 'cx-1', thread_id: 'th-1' }).rootSessionId).toBeUndefined();
    expect(session('claude-code', 'Stop', { session_id: 'cc-1' }).rootSessionId).toBeUndefined();
  });

  it('reads the Codex fork lineage from top-level and nested thread fields', () => {
    expect(session('codex', 'SessionStart', { session_id: 'th-root', thread_id: 'th-fork', source: 'fork', forked_from_id: 'th-root' }))
      .toMatchObject({ source: 'fork', nativeThreadId: 'th-fork', forkedFromThreadId: 'th-root', rootSessionId: undefined });
    expect(session('codex', 'SessionStart', { sessionId: 'cx-1', forkedFromId: 'th-0', rootSessionId: 'cx-0' }))
      .toMatchObject({ nativeSessionId: 'cx-1', forkedFromThreadId: 'th-0', rootSessionId: 'cx-0' });
    expect(session('codex', 'SessionStart', { thread: { id: 'th-2', sessionId: 'cx-root', forkedFromId: 'th-1' } }))
      .toMatchObject({ nativeSessionId: 'cx-root', nativeThreadId: 'th-2', rootSessionId: 'cx-root', forkedFromThreadId: 'th-1' });
    expect(session('codex', 'SessionStart', { thread: { id: 'th-3', session_id: 'cx-root', forked_from_id: 'th-2' } }))
      .toMatchObject({ nativeSessionId: 'cx-root', nativeThreadId: 'th-3', forkedFromThreadId: 'th-2' });
    expect(session('codex', 'Stop', { thread: { id: 'th-4' } })).toMatchObject({ nativeSessionId: 'th-4', nativeThreadId: 'th-4' });
    expect(normalizeHook('claude-code', 'Stop', { thread: { id: 'th-4' } }, {}).ok).toBe(false);
  });

  it('takes the Codex fork parent from the parent session and thread, for Codex only', () => {
    expect(session('codex', 'SessionStart', { session_id: 'cx-2', thread_id: 'th-2', parent_session_id: 'cx-1', forked_from_thread_id: 'th-1' }))
      .toMatchObject({ rootSessionId: 'cx-1', forkedFromThreadId: 'th-1' });
    expect(session('codex', 'SessionStart', { session_id: 'cx-2', root_session_id: 'cx-0', parent_session_id: 'cx-1', parent_thread_id: 'th-1' }))
      .toMatchObject({ rootSessionId: 'cx-0', forkedFromThreadId: 'th-1' });
    const claude = session('claude-code', 'SessionStart', { session_id: 'cc-1', thread_id: 'th-1', parent_session_id: 'cc-0', forked_from_thread_id: 'th-0' });
    expect(claude).toMatchObject({ nativeThreadId: undefined, rootSessionId: undefined, forkedFromThreadId: undefined });
  });
});

describe('task references', () => {
  it('extracts unique KEY-n and tsk_ references', () => {
    expect(extractTaskRefs('Look at WEB-12, then WEB-12 and tsk_0123456789abcdefghjkmnpqrs; not web-1 or A-1')).toEqual(['WEB-12', 'tsk_0123456789abcdefghjkmnpqrs']);
    expect(extractTaskRefs('A1-1 B-2 OPS-3 OPS-4 OPS-5 OPS-6 OPS-7 OPS-8')).toHaveLength(5);
  });

  it('reports a change only for a new non-empty set', () => {
    expect(taskRefsChanged([], ['WEB-1'])).toBe(true);
    expect(taskRefsChanged(['WEB-1'], ['WEB-1'])).toBe(false);
    expect(taskRefsChanged(['WEB-1'], [])).toBe(false);
    expect(taskRefsChanged(['WEB-1'], ['WEB-2'])).toBe(true);
  });
});

describe('stop debounce', () => {
  it('lets one Stop through per sliding minute', () => {
    expect(stopDue(undefined, NOW)).toBe(true);
    expect(stopDue(NOW, NOW + STOP_DEBOUNCE_MS - 1)).toBe(false);
    expect(stopDue(NOW, NOW + STOP_DEBOUNCE_MS)).toBe(true);
    expect(stopDue(NOW, NOW - 1)).toBe(true);
  });
});

describe('hook output', () => {
  it('caps the context at twelve short lines', () => {
    const lines = formatHookContext(Array.from({ length: 20 }, (_, index) => `line ${String(index)} ${'x'.repeat(300)}`));
    expect(lines).toHaveLength(HOOK_CONTEXT_MAX_LINES);
    expect(lines.at(-1)).toBe('… 9 more');
    expect(lines.every((line) => line.length <= 240)).toBe(true);
  });

  it('never blocks, for any harness and event', () => {
    for (const harness of HOOK_HARNESSES) {
      for (const event of HOOK_EVENTS) {
        const output = hookOutput(event, ['Taskoid WorkLog: pending.']);
        expect(isNonBlockingHookOutput(output)).toBe(true);
        expect(JSON.stringify(output)).not.toContain('decision');
        const planned = plan({ session: session(harness, event, { session_id: 's', conversationId: 's', agent_id: 'a', prompt: 'WEB-1' }) });
        const rendered = planned.context === null ? [] : renderHookContext(planned.context, { workLogId: null, pending: 1 });
        expect(isNonBlockingHookOutput(hookOutput(event, rendered))).toBe(true);
      }
    }
    expect(isNonBlockingHookOutput({ decision: 'block', reason: 'no' })).toBe(false);
  });

  it('prints nothing for Stop or an empty context', () => {
    expect(hookOutput('Stop', ['Taskoid WorkLog: pending.'])).toBeNull();
    expect(hookOutput('SessionStart', [])).toBeNull();
    expect(hookOutput('SessionStart', ['a'])).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'a' } });
  });
});

describe('isTaskoidTool', () => {
  it('accepts Taskoid MCP tools only', () => {
    expect(isTaskoidTool('mcp__taskoid__task_get')).toBe(true);
    expect(isTaskoidTool('mcp__plugin_taskoid_taskoid__worklog_upsert')).toBe(true);
    expect(isTaskoidTool('MCP__TASKOID__TASK_GET')).toBe(true);
    expect(isTaskoidTool('mcp__github__create_issue')).toBe(false);
    expect(isTaskoidTool('mcp__other__taskoid_sync')).toBe(false);
    expect(isTaskoidTool('mcp__not_taskoid__task_get')).toBe(false);
    expect(isTaskoidTool('mcp__taskoid_clone__task_get')).toBe(false);
    expect(isTaskoidTool('mcp__plugin_taskoid_cloud__worklog_upsert')).toBe(false);
    expect(isTaskoidTool('mcp__taskoid__')).toBe(false);
    expect(isTaskoidTool('Bash')).toBe(false);
    expect(isTaskoidTool(undefined)).toBe(false);
  });
});

describe('dedupe', () => {
  it('digests payloads independently of key order', () => {
    expect(hookPayloadDigest({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(hookPayloadDigest({ b: [1, { d: 3, c: 2 }], a: 1 }));
    expect(hookPayloadDigest({ a: 1 })).not.toBe(hookPayloadDigest({ a: 2 }));
  });

  it('keys on destination, installation, harness, session, thread, agent, event, source kind, source and epoch', () => {
    const parts = {
      destination: 'https://a.example|acme', installationId: 'ins_1', harness: 'codex', nativeSessionId: 's|1', threadId: 'th', agentId: null,
      event: 'Stop', sourceKind: 'stop', sourceId: 'x@1', epoch: 0,
    } as const;
    expect(hookDedupeKey(parts)).toBe('https%3A%2F%2Fa.example%7Cacme|ins_1|codex|s%7C1|th||Stop|stop|x%401|0');
    expect(hookDedupeKey({ ...parts, destination: 'https://a.example|other' })).not.toBe(hookDedupeKey(parts));
    expect(hookDedupeKey({ ...parts, threadId: 'th-2' })).not.toBe(hookDedupeKey(parts));
    expect(hookDedupeKey({ ...parts, sourceKind: 'digest' })).not.toBe(hookDedupeKey(parts));
    expect(hookDedupeKey({ ...parts, sourceId: 'x', epoch: 1 })).not.toBe(hookDedupeKey(parts));
  });

  it('keeps a key of at most 4096 characters verbatim and hashes a longer one', () => {
    const parts = {
      destination: 'https://taskoid.example|acme', installationId: 'ins_1', harness: 'claude-code', nativeSessionId: 's', threadId: null, agentId: null,
      event: 'PostToolUse', sourceKind: 'tool', sourceId: '', epoch: 0,
    } as const;
    const room = HOOK_DEDUPE_KEY_MAX - hookDedupeKey(parts).length;
    expect(hookDedupeKey({ ...parts, sourceId: 'a'.repeat(room) })).toHaveLength(HOOK_DEDUPE_KEY_MAX);
    const hashed = hookDedupeKey({ ...parts, sourceId: 'a'.repeat(room + 1) });
    expect(hashed).toMatch(/^h:[0-9a-f]{64}$/u);
    expect(hookDedupeKey({ ...parts, sourceId: 'a'.repeat(room + 2) })).not.toBe(hashed);
  });

  it('keeps the latest 64 sent keys', () => {
    let state: HookSessionState = emptyHookSessionState();
    for (let index = 0; index < 70; index += 1) state = rememberSentKey(state, `k${String(index)}`);
    expect(state.sentKeys).toHaveLength(64);
    expect(state.sentKeys.at(-1)).toBe('k69');
  });
});

describe('planHook', () => {
  it('records nothing for a declined repository', () => {
    const planned = plan({ session: session('claude-code', 'SessionStart', { session_id: 's' }), route: { kind: 'declined' } });
    expect(planned).toEqual({ entry: null, context: null, state: emptyHookSessionState() });
  });

  it('upserts the WorkLog on SessionStart and routes a project', () => {
    const route: HookRoute = { kind: 'project', projectId: PROJECT, displayName: 'Taskoid', repoRoot: '/repo', worktreePath: '/wt' };
    const planned = plan({ session: session('claude-code', 'SessionStart', { session_id: 's', source: 'startup', cwd: '/wt' }), route });
    expect(planned.entry?.upsert).toMatchObject({ host: 'mbp', projectId: PROJECT, repoRoot: '/repo', worktreePath: '/wt', startedAt: '2026-12-07T10:00:00.000Z', localSequence: NOW });
    expect(planned.entry?.workLogEvent).toMatchObject({ eventName: 'session.started', sourceEventId: 'hook:session.started:e0:digest:digest' });
    expect(planned.context).toEqual({ kind: 'session-start', route });
    expect(planned.state.lastSequence).toBe(NOW);
  });

  it('never picks a project for a shared repository and lists the candidates', () => {
    const route: HookRoute = { kind: 'shared', candidates: [{ projectId: PROJECT, label: 'Book' }], repoRoot: '/repo', worktreePath: null };
    const planned = plan({ session: session('claude-code', 'SessionStart', { session_id: 's' }), route });
    expect(planned.entry?.upsert).not.toHaveProperty('projectId');
    const lines = planned.context === null ? [] : renderHookContext(planned.context, { workLogId: 'wl_1', pending: 0 });
    expect(lines).toEqual([
      'Taskoid WorkLog: wl_1.', 'Shared repository: no project picked. Route candidates:', `- ${PROJECT} Book`, `Route with: taskoid worklog route wl_1 <prj_id>`,
    ]);
  });

  it('rejects a queued entry whose identifiers carry a lone surrogate', () => {
    const planned = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 'th-1' }) });
    expect(hookOutboxEntrySchema.safeParse(planned.entry).success).toBe(true);
    for (const field of ['nativeSessionId', 'threadId', 'agentId', 'origin', 'workspace'] as const) {
      expect(hookOutboxEntrySchema.safeParse({ ...planned.entry, [field]: 'a\uD800' }).success, field).toBe(false);
    }
    expect(isWellFormedText('\uD83D\uDE00')).toBe(true);
    expect(isWellFormedText('\uDC00x')).toBe(false);
  });

  it('records an unrouted WorkLog with its repository path', () => {
    const planned = plan({ session: session('claude-code', 'SessionStart', { session_id: 's' }) });
    expect(planned.entry?.upsert).toMatchObject({ repoRoot: '/repo' });
    expect(planned.entry?.upsert).not.toHaveProperty('projectId');
    const lines = planned.context === null ? [] : renderHookContext(planned.context, { workLogId: null, pending: 2 });
    expect(lines).toEqual([
      'Taskoid WorkLog: pending.', 'Unrouted: no .taskoid.json for /repo.', 'Taskoid unreachable: 2 update(s) queued offline, retried by the next hook.',
    ]);
  });

  it('only prints context for UserPromptSubmit when the task references change, and never queues the prompt', () => {
    const first = plan({ session: session('claude-code', 'UserPromptSubmit', { session_id: 's', prompt: 'Work on WEB-1 now' }) });
    expect(first.entry).toBeNull();
    expect(first.context).toEqual({ kind: 'task-refs', refs: ['WEB-1'] });
    const again = plan({ session: session('claude-code', 'UserPromptSubmit', { session_id: 's', prompt: 'still WEB-1' }), state: first.state });
    expect(again.context).toBeNull();
    const none = plan({ session: session('claude-code', 'UserPromptSubmit', { session_id: 's', prompt: 'thanks' }), state: first.state });
    expect(none.context).toBeNull();
    const lines = first.context === null ? [] : renderHookContext(first.context, { workLogId: 'wl_1', pending: 0 });
    expect(lines).toEqual(['Taskoid task reference(s) in this prompt: WEB-1.', 'Link them to this session with: taskoid worklog link-task wl_1 <ref>']);
  });

  it('sends receipts for Taskoid tools only, with a category-only failure', () => {
    expect(plan({ session: session('claude-code', 'PostToolUse', { session_id: 's', tool_name: 'Bash' }) }).entry).toBeNull();
    const receipt = plan({ session: session('claude-code', 'PostToolUse', { session_id: 's', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-1' }) });
    expect(receipt.entry?.workLogEvent).toMatchObject({ eventName: 'tool.receipt', sourceEventId: 'hook:tool.receipt:e0:tool:tu-1' });
    const failed = plan({ session: session('claude-code', 'PostToolUseFailure', { session_id: 's', tool_name: 'mcp__taskoid__task_get', error: 'token=abc123 denied' }) });
    expect(failed.entry?.workLogEvent?.data).toEqual({ tool: 'mcp__taskoid__task_get', error: { category: 'tool_error' } });
  });

  it('upserts a child WorkLog for a subagent, linked to its parent', () => {
    const started = plan({ session: session('claude-code', 'SubagentStart', { session_id: 's', agent_id: 'agent-7', agent_type: 'Explore' }) });
    expect(started.entry).toMatchObject({ agentId: 'agent-7', upsert: { agentId: 'agent-7', agentType: 'Explore', state: 'active' } });
    expect(started.entry?.parent).toMatchObject({ host: 'mbp' });
    expect(started.entry?.parent).not.toHaveProperty('agentId');
    const stopped = plan({ session: session('claude-code', 'SubagentStop', { session_id: 's', agent_id: 'agent-7' }), state: started.state, nowMs: NOW + 5 });
    expect(stopped.entry).toMatchObject({ agentId: 'agent-7', upsert: { state: 'ended', endedAt: '2026-12-07T10:00:00.005Z' } });
    expect(stopped.entry?.workLogEvent?.eventName).toBe('subagent.stopped');
  });

  it('debounces Stop on a sliding minute and honors stop_hook_active', () => {
    const stop = session('claude-code', 'Stop', { session_id: 's' });
    const first = plan({ session: stop });
    expect(first.entry).toMatchObject({ workLogEvent: null, upsert: { lastActivityAt: '2026-12-07T10:00:00.000Z' } });
    expect(first.entry?.upsert).not.toHaveProperty('state');
    expect(plan({ session: stop, state: first.state, nowMs: NOW + 1_000 }).entry).toBeNull();
    expect(plan({ session: stop, state: first.state, nowMs: NOW + STOP_DEBOUNCE_MS }).entry).not.toBeNull();
    expect(plan({ session: session('claude-code', 'Stop', { session_id: 's', stop_hook_active: true }) }).entry).toBeNull();
  });

  it('keeps a Stop debounced across a calendar minute boundary', () => {
    const stop = session('claude-code', 'Stop', { session_id: 's' });
    const lateInMinute = Date.parse('2026-12-07T10:00:59.900Z');
    const first = plan({ session: stop, nowMs: lateInMinute });
    expect(first.entry).not.toBeNull();
    const nextMinute = plan({ session: stop, state: first.state, nowMs: lateInMinute + 200 });
    expect(nextMinute.entry).toBeNull();
    const later = plan({ session: stop, state: nextMinute.state, nowMs: lateInMinute + STOP_DEBOUNCE_MS });
    expect(later.entry).not.toBeNull();
    expect(later.entry?.key).not.toBe(first.entry?.key);
  });

  it('debounces Stop per agent, so a subagent never swallows the main Stop', () => {
    const child = plan({ session: session('claude-code', 'Stop', { session_id: 's', agent_id: 'agent-7' }) });
    expect(child.entry?.agentId).toBe('agent-7');
    expect(plan({ session: session('claude-code', 'Stop', { session_id: 's' }), state: child.state, nowMs: NOW + 1 }).entry).not.toBeNull();
  });

  it('dedupes a PostToolUse replayed after an upgrade when its pre-upgrade key was already sent', () => {
    const tool = session('claude-code', 'PostToolUse', { session_id: 's', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-1' });
    const legacy = ['https://taskoid.example|acme', INSTALLATION, 'claude-code', 's', '', '', 'PostToolUse', 'tu-1'].map(encodeURIComponent).join('|');
    expect(legacyHookDedupeKey({
      destination: 'https://taskoid.example|acme', installationId: INSTALLATION, harness: 'claude-code', nativeSessionId: 's', threadId: null, agentId: null,
      event: 'PostToolUse', sourceId: 'tu-1', epoch: 0,
    })).toBe(legacy);
    const fresh = plan({ session: tool });
    expect(fresh.entry).not.toBeNull();
    expect(fresh.aliases).toEqual([legacy]);
    expect(fresh.entry?.key).not.toBe(legacy);
    const upgraded: HookSessionState = { ...emptyHookSessionState(), sentKeys: [legacy] };
    expect(plan({ session: tool, state: upgraded }).entry).toBeNull();
    const start = session('claude-code', 'SessionStart', { session_id: 's', source: 'startup' });
    const startLegacy = ['https://taskoid.example|acme', INSTALLATION, 'claude-code', 's', '', '', 'SessionStart', 'digest'].map(encodeURIComponent).join('|');
    expect(plan({ session: start }).aliases).toEqual([startLegacy]);
    expect(plan({ session: start, state: { ...emptyHookSessionState(), sentKeys: [startLegacy] } }).entry).toBeNull();
  });

  describe('across the epoch a pre-upgrade end advanced', () => {
    const legacyKey = (event: HookEvent, sourceId: string, agentId: string | null = null) =>
      ['https://taskoid.example|acme', INSTALLATION, 'claude-code', 's', '', agentId ?? '', event, sourceId].map(encodeURIComponent).join('|');
    const migrated = (sentKeys: readonly string[], agentId: string | null = null): HookSessionState =>
      ({ ...emptyHookSessionState(), sentKeys: [...sentKeys], logs: { [hookLogKey(null, agentId)]: { epoch: 1 } } });
    const end = session('claude-code', 'SessionEnd', { session_id: 's', reason: 'exit' });
    const resume = session('claude-code', 'SessionStart', { session_id: 's', source: 'resume' });
    const subStop = session('claude-code', 'SubagentStop', { session_id: 's', agent_id: 'agent-7' });
    const startup = [legacyKey('SessionStart', 'digest'), legacyKey('SessionEnd', 'digest')];

    const startups = [
      session('claude-code', 'SessionStart', { session_id: 's', source: 'startup' }),
      session('claude-code', 'SessionStart', { session_id: 's' }),
    ];
    const sentOrQueued = (keys: readonly string[], agentId: string | null = null) =>
      [{ state: migrated(keys, agentId) }, { state: migrated([], agentId), pendingKeys: () => keys }];

    it('dedupes a replayed SessionEnd that was sent or is still queued, leaving the pre-upgrade state', () => {
      for (const input of sentOrQueued(startup)) {
        const replay = plan({ session: end, ...input });
        expect(replay.entry).toBeNull();
        expect(replay.state.logs[hookLogKey(null, null)]).toEqual({ epoch: 1 });
      }
    });

    it('dedupes a replayed SubagentStop that was sent or is still queued, leaving the pre-upgrade state', () => {
      const subagent = [legacyKey('SubagentStart', 'agent-7', 'agent-7'), legacyKey('SubagentStop', 'agent-7', 'agent-7')];
      for (const input of sentOrQueued(subagent, 'agent-7')) {
        const replay = plan({ session: subStop, ...input });
        expect(replay.entry).toBeNull();
        expect(replay.state.logs[hookLogKey(null, 'agent-7')]).toEqual({ epoch: 1 });
      }
    });

    it('rejects a replayed startup and resumes into the next epoch of a session that ended before the upgrade', () => {
      for (const input of sentOrQueued(startup)) {
        for (const start of startups) {
          for (const payloadDigest of ['digest', 'other-digest']) {
            const replay = plan({ session: start, payloadDigest, ...input });
            expect(replay.entry).toBeNull();
            expect(replay.state.logs[hookLogKey(null, null)]).toEqual({ epoch: 1 });
          }
        }
        const resumed = plan({ session: resume, ...input });
        expect(resumed.aliases).toEqual([]);
        expect(resumed.entry?.workLogEvent?.sourceEventId).toBe('hook:session.started:e1:digest:digest');
        expect(resumed.state.logs[hookLogKey(null, null)]).toMatchObject({ epoch: 1, closed: false });
      }
    });

    it('never reads an @-suffixed tool or agent id of the ended epoch as proof of the next one', () => {
      for (const input of sentOrQueued([...startup, legacyKey('PostToolUse', 'call@1')])) {
        expect(plan({ session: end, ...input }).entry).toBeNull();
        for (const start of startups) expect(plan({ session: start, ...input }).entry).toBeNull();
        const resumed = plan({ session: resume, ...input });
        expect(resumed.aliases).toEqual([]);
        expect(resumed.entry?.workLogEvent?.sourceEventId).toBe('hook:session.started:e1:digest:digest');
      }
      const agentStop = session('claude-code', 'SubagentStop', { session_id: 's', agent_id: 'agent@1' });
      for (const input of sentOrQueued([legacyKey('SubagentStart', 'agent@1', 'agent@1'), legacyKey('SubagentStop', 'agent@1', 'agent@1')], 'agent@1')) {
        expect(plan({ session: agentStop, ...input }).entry).toBeNull();
      }
    });

    it('resolves a pre-upgrade session that ended in a later epoch to that epoch', () => {
      const ended = [...startup, legacyKey('SessionStart', 'digest@1'), legacyKey('SessionEnd', 'digest@1')];
      const state: HookSessionState = { ...emptyHookSessionState(), sentKeys: ended, logs: { [hookLogKey(null, null)]: { epoch: 2 } } };
      expect(plan({ session: end, state }).entry).toBeNull();
      for (const start of startups) expect(plan({ session: start, state }).entry).toBeNull();
      const resumed = plan({ session: resume, state });
      expect(resumed.aliases).toEqual([]);
      expect(resumed.entry?.workLogEvent?.sourceEventId).toBe('hook:session.started:e2:digest:digest');
      expect(resumed.state.logs[hookLogKey(null, null)]).toMatchObject({ epoch: 2, closed: false });
    });

    it('normalizes a non-reopening write on a session that ended before the upgrade', () => {
      const stopped = plan({ session: session('claude-code', 'Stop', { session_id: 's' }), state: migrated(startup) });
      expect(stopped.state.logs[hookLogKey(null, null)]).toMatchObject({ epoch: 0, closed: true });
    });

    it('ends a session resumed before the upgrade, whether the resume was sent or is still queued', () => {
      const resumed = [...startup, legacyKey('SessionStart', 'digest@1')];
      const toolKey = hookDedupeKey({
        destination: 'https://taskoid.example|acme', installationId: INSTALLATION, harness: 'claude-code', nativeSessionId: 's', threadId: null, agentId: null,
        event: 'PostToolUse', sourceKind: 'tool', sourceId: 'tu-1', epoch: 1,
      });
      for (const input of [{ state: migrated(resumed) }, { state: migrated([]), pendingKeys: () => resumed }, { state: migrated([...startup, toolKey]) }]) {
        const ended = plan({ session: end, ...input });
        expect(ended.aliases).toEqual([legacyKey('SessionEnd', 'digest@1')]);
        expect(ended.entry?.workLogEvent?.sourceEventId).toBe('hook:session.ended:e1:digest:digest');
        expect(ended.state.logs[hookLogKey(null, null)]).toMatchObject({ epoch: 1, closed: true });
      }
    });

    it('opens a new epoch for a resume identical to the pre-upgrade one once the resumed session ended', () => {
      const ended = plan({ session: end, state: migrated([...startup, legacyKey('SessionStart', 'digest@1')]) });
      const again = plan({ session: resume, state: rememberSentKey(ended.state, ended.entry?.key ?? ''), nowMs: NOW + 1 });
      expect(again.aliases).toEqual([]);
      expect(again.entry?.workLogEvent?.sourceEventId).toBe('hook:session.started:e2:digest:digest');
      expect(again.state.logs[hookLogKey(null, null)]).toMatchObject({ epoch: 2, closed: false });
    });

    it('marks every SessionStart open, so a later end never reaches back to the pre-upgrade epoch', () => {
      const started = plan({ session: resume, state: migrated(startup) });
      expect(started.state.logs[hookLogKey(null, null)]).toMatchObject({ epoch: 1, closed: false });
      expect(plan({ session: end, state: started.state, nowMs: NOW + 1 }).aliases).toEqual([legacyKey('SessionEnd', 'digest@1')]);
      expect(plan({ session: session('claude-code', 'SessionStart', { session_id: 's' }) }).state.logs[hookLogKey(null, null)]).toMatchObject({ closed: false });
    });

    it('keeps a session resumed before the upgrade open once 64 tool receipts evicted its end and resume keys', () => {
      const calls = Array.from({ length: 64 }, (_, index) => `call-${String(index)}`);
      const upgradedKeys = calls.map((sourceId) => hookDedupeKey({
        destination: 'https://taskoid.example|acme', installationId: INSTALLATION, harness: 'claude-code', nativeSessionId: 's', threadId: null, agentId: null,
        event: 'PostToolUse', sourceKind: 'tool', sourceId, epoch: 1,
      }));
      for (const sentKeys of [calls.map((call) => legacyKey('PostToolUse', `${call}@1`)), upgradedKeys]) {
        const state = migrated(sentKeys);
        const replay = plan({ session: session('claude-code', 'PostToolUse', { session_id: 's', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'call-63' }), state });
        expect(replay.entry).toBeNull();
        expect(replay.state).toBe(state);
        const stopped = plan({ session: session('claude-code', 'Stop', { session_id: 's' }), state });
        expect(stopped.state.logs[hookLogKey(null, null)]).toEqual({ epoch: 1, closed: false, lastStopAt: NOW });
        const ended = plan({ session: end, state });
        expect(ended.entry?.workLogEvent?.sourceEventId).toBe('hook:session.ended:e1:digest:digest');
        expect(ended.state.logs[hookLogKey(null, null)]).toEqual({ epoch: 1, closed: true });
      }
    });

    it('leaves the pre-upgrade state of a Codex foreign thread untouched on a duplicate or rejected event', () => {
      const codexLegacy = (event: HookEvent, sourceId: string) =>
        ['https://taskoid.example|acme', INSTALLATION, 'codex', 's', 'th-2', '', event, sourceId].map(encodeURIComponent).join('|');
      const keys = [codexLegacy('SessionStart', 'digest'), codexLegacy('SessionEnd', 'digest')];
      const codexState = (sentKeys: readonly string[]): HookSessionState =>
        ({ ...emptyHookSessionState(), sentKeys: [...sentKeys], logs: { [hookLogKey('th-2', null)]: { epoch: 1 } } });
      const codexEnd = session('codex', 'SessionEnd', { session_id: 's', thread_id: 'th-2', reason: 'exit' });
      const codexStartup = session('codex', 'SessionStart', { session_id: 's', thread_id: 'th-2', source: 'startup' });
      for (const input of [{ state: codexState(keys) }, { state: codexState([]), pendingKeys: () => keys }]) {
        for (const replayed of [codexEnd, codexStartup]) {
          const replay = plan({ session: replayed, ...input });
          expect(replay.entry).toBeNull();
          expect(replay.state).toBe(input.state);
          expect(replay.state.threadId).toBeNull();
          expect(replay.state.logs[hookLogKey('th-2', null)]).toEqual({ epoch: 1 });
        }
      }
      const seen: HookSessionState = { ...emptyHookSessionState(), logs: { [hookLogKey('th-2', null)]: { epoch: 0, seenRunIds: ['r1'] } } };
      const rerun = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 'th-2', source: 'resume', run_id: 'r1' }), state: seen });
      expect(rerun.entry).toBeNull();
      expect(rerun.state).toBe(seen);
    });
  });

  it('dedupes a replayed SessionStart after it was sent', () => {
    const start = session('claude-code', 'SessionStart', { session_id: 's' });
    const first = plan({ session: start });
    const replay = plan({ session: start, state: rememberSentKey(first.state, first.entry?.key ?? '') });
    expect(replay.entry).toBeNull();
    expect(replay.context).not.toBeNull();
  });

  it('marks failures and interruptions', () => {
    expect(plan({ session: session('claude-code', 'StopFailure', { session_id: 's', error: 'Bearer abc.def' }) }).entry)
      .toMatchObject({ upsert: { state: 'failed' }, workLogEvent: { eventName: 'stop.failed', data: { error: { category: 'unknown' } } } });
    expect(plan({ session: session('codex', 'PostModelRequest', { session_id: 's', success: false }) }).entry?.upsert).toMatchObject({ state: 'failed' });
    expect(plan({ session: session('codex', 'PostModelRequest', { session_id: 's', status: 'failed', model: 'gpt-6.2-sol' }) }).entry)
      .toMatchObject({ upsert: { state: 'failed' }, workLogEvent: { eventName: 'model.failed', data: { model: 'gpt-6.2-sol', error: { category: 'unknown' } } } });
    expect(plan({ session: session('codex', 'PostModelRequest', { session_id: 's', success: true }) }).entry).toBeNull();
    expect(plan({ session: session('codex', 'Interrupt', { session_id: 's', turn_id: 't-1' }) }).entry)
      .toMatchObject({ upsert: { state: 'interrupted' }, workLogEvent: { eventName: 'session.interrupted', sourceEventId: 'hook:session.interrupted:e0:turn:t-1' } });
  });

  it('ends the WorkLog on SessionEnd', () => {
    expect(plan({ session: session('claude-code', 'SessionEnd', { session_id: 's', reason: 'logout' }) }).entry)
      .toMatchObject({ upsert: { state: 'ended', endedAt: '2026-12-07T10:00:00.000Z' }, workLogEvent: { data: { reason: 'logout' } } });
  });

  it('keeps a rising local sequence even when the clock steps back', () => {
    const first = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 'th-1' }) });
    const second = plan({ session: session('codex', 'Interrupt', { session_id: 's', thread_id: 'th-1' }), state: first.state, nowMs: NOW - 10 });
    expect(second.entry?.upsert).toMatchObject({ nativeThreadId: 'th-1', localSequence: NOW + 1 });
  });

  it('gives a Codex fork its own WorkLog identity with the root session', () => {
    const first = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 'th-1' }) });
    const fork = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 'th-2', root_session_id: 'root-0' }), state: first.state, nowMs: NOW + 1 });
    expect(fork.entry).toMatchObject({ threadId: 'th-2', upsert: { nativeThreadId: 'th-2', rootSessionId: 'root-0', installationId: INSTALLATION } });
    expect(fork.entry?.key).not.toBe(first.entry?.key);
    expect(fork.state.threadId).toBe('th-1');
    const later = plan({ session: session('codex', 'Interrupt', { session_id: 's' }), state: fork.state, nowMs: NOW + 2 });
    expect(later.entry?.threadId).toBe('th-1');
    expect(Object.keys(fork.state.logs).sort()).toEqual([hookLogKey('th-1', null), hookLogKey('th-2', null)]);
  });

  it('keeps the root of a fork sharing its session and of a fork with its own session', () => {
    const root = plan({ session: session('codex', 'SessionStart', { session_id: 'th-root', thread_id: 'th-root', source: 'startup' }) });
    expect(root.entry?.upsert).toMatchObject({ rootSessionId: 'th-root' });
    expect(root.entry?.upsert).not.toHaveProperty('forkedFromThreadId');
    const fork = plan({
      session: session('codex', 'SessionStart', { session_id: 'th-root', thread_id: 'th-fork', source: 'fork', forked_from_id: 'th-root' }), state: root.state, nowMs: NOW + 1,
    });
    expect(fork.entry?.upsert).toMatchObject({ nativeThreadId: 'th-fork', rootSessionId: 'th-root', forkedFromThreadId: 'th-root', resume: { executable: 'codex', args: ['exec', 'resume', 'th-fork'] } });
    expect(fork.state.threadId).toBe('th-root');
    const forkStop = plan({ session: session('codex', 'Stop', { session_id: 'th-root', thread_id: 'th-fork' }), state: fork.state, nowMs: NOW + 2 });
    expect(forkStop.entry?.upsert).toMatchObject({ nativeThreadId: 'th-fork', rootSessionId: 'th-root', forkedFromThreadId: 'th-root' });
    const rootStop = plan({ session: session('codex', 'Stop', { session_id: 'th-root', thread_id: 'th-root' }), state: forkStop.state, nowMs: NOW + 3 });
    expect(rootStop.entry?.upsert).toMatchObject({ nativeThreadId: 'th-root', rootSessionId: 'th-root' });
    expect(rootStop.entry?.upsert).not.toHaveProperty('forkedFromThreadId');
    expect(rootStop.state.threadId).toBe('th-root');

    const own = plan({ session: session('codex', 'SessionStart', { session_id: 'th-fork-2', thread_id: 'th-fork-2', source: 'fork', forked_from_id: 'th-root' }), state: rootStop.state });
    expect(own.entry?.upsert).toMatchObject({ nativeThreadId: 'th-fork-2', rootSessionId: 'th-root', forkedFromThreadId: 'th-root' });
    const ownStop = plan({ session: session('codex', 'Stop', { session_id: 'th-fork-2', thread_id: 'th-fork-2' }), state: own.state, nowMs: NOW + 1 });
    expect(ownStop.entry?.upsert).toMatchObject({ rootSessionId: 'th-root', forkedFromThreadId: 'th-root' });
    const fresh = plan({ session: session('codex', 'Stop', { session_id: 'th-fork-2', thread_id: 'th-fork-2' }) });
    expect(fresh.entry?.upsert).not.toHaveProperty('rootSessionId');
    expect(fresh.entry?.upsert).not.toHaveProperty('forkedFromThreadId');
    for (const source of ['resume', 'clear', 'compact', 'fork']) {
      const resumed = plan({ session: session('codex', 'SessionStart', { session_id: 'th-fork-2', thread_id: 'th-fork-2', source }) });
      expect(resumed.entry?.upsert, source).not.toHaveProperty('rootSessionId');
    }
    expect(plan({ session: session('codex', 'SessionStart', { session_id: 'th-new', thread_id: 'th-new' }) }).entry?.upsert).toMatchObject({ rootSessionId: 'th-new' });
  });

  it('sends the resume argv of the harness, resuming a Codex fork by its own thread', () => {
    expect(plan({ session: session('claude-code', 'SessionStart', { session_id: 'cc-1' }) }).entry?.upsert)
      .toMatchObject({ resume: { executable: 'claude', args: ['--resume', 'cc-1'] } });
    const fork = plan({ session: session('codex', 'SessionStart', { session_id: 'cx-1', thread_id: 'th-2', forked_from_thread_id: 'th-1' }) });
    expect(fork.entry?.upsert).toMatchObject({ resume: { executable: 'codex', args: ['exec', 'resume', 'th-2'] }, forkedFromThreadId: 'th-1', rootSessionId: 'cx-1' });
    expect(plan({ session: session('codex', 'Stop', { session_id: 'cx-1' }) }).entry?.upsert)
      .toMatchObject({ resume: { executable: 'codex', args: ['exec', 'resume', 'cx-1'] } });
    expect(plan({ session: session('claude-code', 'SessionStart', { session_id: '-rf' }) }).entry?.upsert).not.toHaveProperty('resume');
    expect(plan({ session: session('antigravity', 'SessionStart', { conversationId: 'ag-1' }) }).entry?.upsert).not.toHaveProperty('resume');
  });

  it('keeps the agent id on every event of a subagent', () => {
    for (const event of ['SessionStart', 'PostToolUse', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd'] as const) {
      const planned = plan({ session: session('claude-code', event, { session_id: 's', agent_id: 'agent-7', tool_name: 'mcp__taskoid__task_get' }) });
      expect(planned.entry).toMatchObject({ agentId: 'agent-7', upsert: { agentId: 'agent-7' } });
    }
  });

  it('reopens an ended WorkLog when the session resumes', () => {
    const start = session('claude-code', 'SessionStart', { session_id: 's', source: 'startup' });
    const first = plan({ session: start });
    const ended = plan({ session: session('claude-code', 'SessionEnd', { session_id: 's', reason: 'exit' }), state: first.state, nowMs: NOW + 1 });
    expect(ended.state.logs[hookLogKey(null, null)]).toMatchObject({ epoch: 0, closed: true });
    const resumed = plan({ session: session('claude-code', 'SessionStart', { session_id: 's', source: 'resume' }), state: ended.state, nowMs: NOW + 2 });
    expect(resumed.entry?.upsert).toMatchObject({ state: 'active', endedAt: null });
    expect(resumed.entry?.upsert).not.toHaveProperty('startedAt');
    expect(resumed.entry?.workLogEvent?.sourceEventId).toBe('hook:session.started:e1:digest:digest');
    const replayedStart = plan({ session: start, state: ended.state, nowMs: NOW + 3 });
    expect(replayedStart.entry).toBeNull();
    expect(replayedStart.context).toMatchObject({ kind: 'session-start' });
    expect(replayedStart.state.logs[hookLogKey(null, null)]).toMatchObject({ epoch: 0, closed: true });
    expect(resumed.state.logs[hookLogKey(null, null)]).toMatchObject({ epoch: 1, closed: false });
    const endedAgain = plan({ session: session('claude-code', 'SessionEnd', { session_id: 's', reason: 'exit' }), state: resumed.state, nowMs: NOW + 4 });
    expect(endedAgain.entry?.workLogEvent?.sourceEventId).toBe('hook:session.ended:e1:digest:digest');
    expect(endedAgain.entry?.key).not.toBe(ended.entry?.key);
  });

  it('reopens a closed WorkLog only for a continuation and never for a replayed or unsourced start', () => {
    for (const source of ['startup', 'fork', undefined]) {
      const first = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source: 'startup' }) });
      const ended = plan({ session: session('codex', 'SessionEnd', { session_id: 's', thread_id: 's' }), state: first.state, nowMs: NOW + 1 });
      const again = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 's', ...(source === undefined ? {} : { source }) }), state: ended.state, nowMs: NOW + 2 });
      expect(again.entry, String(source)).toBeNull();
      expect(again.state.logs[hookLogKey('s', null)], String(source)).toMatchObject({ epoch: 0, closed: true });
    }
    for (const source of ['resume', 'clear', 'compact']) {
      const first = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 's' }) });
      const ended = plan({ session: session('codex', 'SessionEnd', { session_id: 's', thread_id: 's' }), state: first.state, nowMs: NOW + 1 });
      const again = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source }), state: ended.state, nowMs: NOW + 2 });
      expect(again.state.logs[hookLogKey('s', null)], source).toMatchObject({ epoch: 1, closed: false });
    }
  });

  it('adds nothing when a whole startup, end, resume and end script is replayed', () => {
    const sent = (planned: ReturnType<typeof plan>): HookSessionState =>
      (planned.entry === null ? planned.state : rememberSentKey(planned.state, planned.entry.key));
    const startup = session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source: 'startup' });
    const end = session('codex', 'SessionEnd', { session_id: 's', thread_id: 's' });
    const resume = session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source: 'resume', event_id: 'run-2' });
    const run = (state: HookSessionState, events: readonly HookSession[], at: number) => {
      let current = state;
      const entries: string[] = [];
      events.forEach((event, index) => {
        const planned = plan({ session: event, state: current, nowMs: at + index });
        if (planned.entry !== null) entries.push(planned.entry.workLogEvent?.sourceEventId ?? planned.entry.key);
        current = sent(planned);
      });
      return { state: current, entries };
    };
    const original = run(emptyHookSessionState(), [startup, end, resume, end], NOW);
    expect(original.entries).toEqual(['hook:session.started:e0:digest:digest', 'hook:session.ended:e0:digest:digest', 'hook:session.started:e1:run:run-2', 'hook:session.ended:e1:digest:digest']);
    expect(original.state.logs[hookLogKey('s', null)]).toMatchObject({ epoch: 1, closed: true });
    expect(run(original.state, [startup, end], NOW + 10).entries).toEqual([]);
    expect(run(original.state, [resume, end], NOW + 20).entries).toEqual([]);
    expect(run(original.state, [startup, end, resume, end], NOW + 30).entries).toEqual([]);
    const unnamed = session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source: 'resume' });
    expect(run(original.state, [unnamed], NOW + 40).entries).toEqual(['hook:session.started:e2:digest:digest']);
  });

  it('never reopens an epoch for a run id it already planned, queued offline or sent in an earlier epoch', () => {
    const startup = session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source: 'startup' });
    const end = session('codex', 'SessionEnd', { session_id: 's', thread_id: 's' });
    const resume = (runId: string) => session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source: 'resume', run_id: runId });
    const replay = (events: readonly HookSession[], markSent: boolean) => {
      let state = emptyHookSessionState();
      events.forEach((event, index) => {
        const planned = plan({ session: event, state, nowMs: NOW + index });
        state = markSent && planned.entry !== null ? rememberSentKey(planned.state, planned.entry.key) : planned.state;
      });
      return state;
    };
    const offline = replay([startup, end, resume('r2'), end], false);
    expect(offline.logs[hookLogKey('s', null)]).toMatchObject({ epoch: 1, closed: true, seenRunIds: ['r2'] });
    const offlineReplay = plan({ session: resume('r2'), state: offline, nowMs: NOW + 10 });
    expect(offlineReplay.entry).toBeNull();
    expect(offlineReplay.context).toMatchObject({ kind: 'session-start' });
    expect(offlineReplay.state.logs[hookLogKey('s', null)]).toMatchObject({ epoch: 1, closed: true });

    for (const markSent of [true, false]) {
      const later = replay([startup, end, resume('r2'), end, resume('r3'), end], markSent);
      expect(later.logs[hookLogKey('s', null)], String(markSent)).toMatchObject({ epoch: 2, closed: true, seenRunIds: ['r2', 'r3'] });
      const crossEpoch = plan({ session: resume('r2'), state: later, nowMs: NOW + 20 });
      expect(crossEpoch.entry, String(markSent)).toBeNull();
      expect(crossEpoch.state.logs[hookLogKey('s', null)], String(markSent)).toMatchObject({ epoch: 2, closed: true });
    }

    const open = plan({ session: resume('r9'), state: emptyHookSessionState() });
    expect(open.entry).not.toBeNull();
    expect(plan({ session: resume('r9'), state: open.state, nowMs: NOW + 1 }).entry).toBeNull();
  });

  it('remembers the latest 64 run ids per WorkLog', () => {
    let state = emptyHookSessionState();
    for (let index = 0; index < 70; index += 1) {
      state = plan({ session: session('claude-code', 'SessionStart', { session_id: 's', run_id: `run-${String(index)}` }), state, nowMs: NOW + index }).state;
    }
    const seen = state.logs[hookLogKey(null, null)]?.seenRunIds ?? [];
    expect(seen).toHaveLength(64);
    expect(seen[0]).toBe('run-6');
    expect(seen.at(-1)).toBe('run-69');
    expect(plan({ session: session('claude-code', 'SessionStart', { session_id: 's', run_id: 'run-0' }), state, nowMs: NOW + 100 }).entry).not.toBeNull();
  });

  it('keeps a resumed run id apart from an earlier run id that carries an epoch-like suffix', () => {
    const first = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source: 'startup', run_id: 'x@1' }) });
    const firstState = first.entry === null ? first.state : rememberSentKey(first.state, first.entry.key);
    const ended = plan({ session: session('codex', 'SessionEnd', { session_id: 's', thread_id: 's' }), state: firstState, nowMs: NOW + 1 });
    const endedState = ended.entry === null ? ended.state : rememberSentKey(ended.state, ended.entry.key);
    const resumed = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source: 'resume', run_id: 'x' }), state: endedState, nowMs: NOW + 2 });
    expect(first.entry?.workLogEvent?.sourceEventId).toBe('hook:session.started:e0:run:x%401');
    expect(resumed.entry?.workLogEvent?.sourceEventId).toBe('hook:session.started:e1:run:x');
    expect(resumed.entry?.key).not.toBe(first.entry?.key);
    expect(resumed.state.logs[hookLogKey('s', null)]).toMatchObject({ epoch: 1, closed: false });
  });

  it('hashes a long source id instead of truncating it, so two ids sharing a long prefix stay apart', () => {
    const prefix = 'p'.repeat(249);
    const receipt = (toolUseId: string) => plan({ session: session('claude-code', 'PostToolUse', { session_id: 's', tool_name: 'mcp__taskoid__task_get', tool_use_id: toolUseId }) });
    const left = receipt(`${prefix}a`);
    const right = receipt(`${prefix}b`);
    expect(left.entry?.key).not.toBe(right.entry?.key);
    const leftId = left.entry?.workLogEvent?.sourceEventId ?? '';
    const rightId = right.entry?.workLogEvent?.sourceEventId ?? '';
    expect(leftId).not.toBe(rightId);
    for (const id of [leftId, rightId]) {
      expect(id).toMatch(/^hook:tool\.receipt:e0:tool:h:[0-9a-f]{64}$/u);
      expect(id.length).toBeLessThanOrEqual(120);
    }
    expect(hookOutboxEntrySchema.safeParse(left.entry).success).toBe(true);
    const short = receipt('tu:1/2');
    expect(short.entry?.workLogEvent?.sourceEventId).toBe('hook:tool.receipt:e0:tool:tu%3A1%2F2');
  });

  it('keeps an explicit SessionStart run id as its source id', () => {
    for (const field of ['event_id', 'eventId', 'run_id', 'runId', 'invocation_id', 'invocationId']) {
      const planned = plan({ session: session('claude-code', 'SessionStart', { session_id: 's', [field]: 'run-1' }) });
      expect(planned.entry?.workLogEvent?.sourceEventId, field).toBe('hook:session.started:e0:run:run-1');
    }
    expect(session('claude-code', 'Stop', { session_id: 's', run_id: 'run-1' }).runId).toBeUndefined();
  });

  it('gives a replayed SessionEnd, SubagentStart and SubagentStop the same key', () => {
    const start = plan({ session: session('claude-code', 'SessionStart', { session_id: 's', source: 'startup' }) });
    const end = session('claude-code', 'SessionEnd', { session_id: 's', reason: 'exit' });
    const ended = plan({ session: end, state: start.state, nowMs: NOW + 1 });
    const replayed = plan({ session: end, state: ended.state, nowMs: NOW + 2 });
    expect(replayed.entry?.key).toBe(ended.entry?.key);
    expect(replayed.entry?.workLogEvent?.sourceEventId).toBe(ended.entry?.workLogEvent?.sourceEventId);
    expect(plan({ session: end, state: rememberSentKey(ended.state, ended.entry?.key ?? ''), nowMs: NOW + 3 }).entry).toBeNull();

    const subStart = session('claude-code', 'SubagentStart', { session_id: 's', agent_id: 'agent-7' });
    const subStop = session('claude-code', 'SubagentStop', { session_id: 's', agent_id: 'agent-7' });
    const started = plan({ session: subStart });
    const stopped = plan({ session: subStop, state: started.state, nowMs: NOW + 1 });
    const startAgain = plan({ session: subStart, state: stopped.state, nowMs: NOW + 2 });
    const stopAgain = plan({ session: subStop, state: startAgain.state, nowMs: NOW + 3 });
    expect(startAgain.entry?.key).toBe(started.entry?.key);
    expect(stopAgain.entry?.key).toBe(stopped.entry?.key);
    expect(stopAgain.entry?.workLogEvent?.sourceEventId).toBe('hook:subagent.stopped:e0:agent:agent-7');
  });

  it('keeps a failure or an interruption as the final state and recovers on the next successful Stop', () => {
    const start = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 's' }) });
    const firstStop = plan({ session: session('codex', 'Stop', { session_id: 's', thread_id: 's' }), state: start.state, nowMs: NOW + 1 });
    const failed = plan({ session: session('codex', 'StopFailure', { session_id: 's', thread_id: 's' }), state: firstStop.state, nowMs: NOW + 2 });
    expect(failed.state.logs[hookLogKey('s', null)]?.outcome).toBe('failed');
    const end = plan({ session: session('codex', 'SessionEnd', { session_id: 's', thread_id: 's' }), state: failed.state, nowMs: NOW + 3 });
    expect(end.entry?.upsert).toMatchObject({ state: 'failed', endedAt: new Date(NOW + 3).toISOString() });

    const recovered = plan({ session: session('codex', 'Stop', { session_id: 's', thread_id: 's' }), state: failed.state, nowMs: NOW + 4 });
    expect(recovered.entry?.upsert).toMatchObject({ state: 'active' });
    expect(recovered.state.logs[hookLogKey('s', null)]?.outcome).toBeUndefined();
    const cleanEnd = plan({ session: session('codex', 'SessionEnd', { session_id: 's', thread_id: 's' }), state: recovered.state, nowMs: NOW + 5 });
    expect(cleanEnd.entry?.upsert).toMatchObject({ state: 'ended' });

    const interrupted = plan({ session: session('codex', 'Interrupt', { session_id: 's', thread_id: 's' }), state: start.state, nowMs: NOW + 2 });
    const interruptedEnd = plan({ session: session('codex', 'SessionEnd', { session_id: 's', thread_id: 's' }), state: interrupted.state, nowMs: NOW + 3 });
    expect(interruptedEnd.entry?.upsert).toMatchObject({ state: 'interrupted', endedAt: new Date(NOW + 3).toISOString() });
    const receipt = plan({ session: session('codex', 'PostToolUse', { session_id: 's', thread_id: 's', tool_name: 'mcp__taskoid__task_get' }), state: interrupted.state, nowMs: NOW + 4 });
    expect(receipt.state.logs[hookLogKey('s', null)]?.outcome).toBeUndefined();
    const restarted = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 's', source: 'resume' }), state: interruptedEnd.state, nowMs: NOW + 5 });
    expect(restarted.state.logs[hookLogKey('s', null)]).toMatchObject({ epoch: 1, closed: false });
    expect(restarted.state.logs[hookLogKey('s', null)]?.outcome).toBeUndefined();
  });

  it('refuses a non-canonical project id and routes the session as invalid', () => {
    const bad: HookRoute = { kind: 'project', projectId: 'prj_not-a-real-id', displayName: null, repoRoot: '/repo', worktreePath: null };
    expect(checkedHookRoute(bad)).toEqual({ kind: 'unrouted', reason: 'invalid', repoRoot: '/repo', worktreePath: null });
    const upper: HookRoute = { kind: 'project', projectId: PROJECT.toUpperCase().replace('PRJ_', 'prj_'), displayName: null, repoRoot: '/repo', worktreePath: null };
    expect(checkedHookRoute(upper).kind).toBe('unrouted');
    const shared: HookRoute = { kind: 'shared', candidates: [{ projectId: PROJECT, label: 'A' }, { projectId: 'prj_x', label: 'B' }], repoRoot: '/repo', worktreePath: null };
    const planned = plan({ session: session('claude-code', 'SessionStart', { session_id: 's' }), route: shared });
    expect(planned.entry?.upsert).not.toHaveProperty('projectId');
    expect(planned.context).toEqual({ kind: 'session-start', route: { kind: 'unrouted', reason: 'invalid', repoRoot: '/repo', worktreePath: null } });
  });

  it('keeps the shared candidates and the Route with line inside twelve lines', () => {
    const candidates = Array.from({ length: 20 }, (_, index) => ({
      projectId: encodePublicId('prj', `0193a5c2-7b1e-7000-8000-${String(index).padStart(12, '0')}`) ?? '', label: `Project ${String(index)}`,
    }));
    const route: HookRoute = { kind: 'shared', candidates, repoRoot: '/repo', worktreePath: null };
    const planned = plan({ session: session('claude-code', 'SessionStart', { session_id: 's' }), route });
    for (const pending of [0, 3]) {
      const lines = planned.context === null ? [] : renderHookContext(planned.context, { workLogId: 'wl_1', pending });
      expect(lines.length).toBeLessThanOrEqual(HOOK_CONTEXT_MAX_LINES);
      expect(lines.some((line) => line.startsWith('Route with: taskoid worklog route wl_1'))).toBe(true);
      expect(lines.some((line) => /^… \d+ more candidate\(s\) in \.taskoid\.json$/u.test(line))).toBe(true);
    }
  });

  it('explains a retargeted session and a git failure in the context', () => {
    const retargeted = renderHookContext({ kind: 'session-start', route: { kind: 'unrouted', reason: 'retargeted', repoRoot: '/repo', worktreePath: null } }, { workLogId: null, pending: 0 });
    expect(retargeted).toEqual(['Taskoid WorkLog: pending.', 'Unrouted: the origin or workspace override differs from .taskoid.json for /repo.']);
    const git = renderHookContext({ kind: 'session-start', route: { kind: 'unrouted', reason: 'git', repoRoot: '/repo', worktreePath: null } }, { workLogId: null, pending: 0 });
    expect(git).toEqual(['Taskoid: nothing recorded, git could not resolve the repository for /repo.']);
  });
});
