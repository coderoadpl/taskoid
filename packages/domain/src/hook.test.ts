import { describe, expect, it } from 'vitest';

import {
  emptyHookSessionState, extractTaskRefs, formatHookContext, HOOK_CONTEXT_MAX_LINES, HOOK_EVENTS, HOOK_HARNESSES, hookDedupeKey, hookOutput,
  hookPayloadDigest, isNonBlockingHookOutput, isTaskoidTool, normalizeHook, parseHookEvent, parseHookHarness, planHook, redactHookText,
  rememberSentKey, renderHookContext, STOP_DEBOUNCE_MS, stopDue, taskRefsChanged,
  type HookEvent, type HookHarness, type HookPayload, type HookPlanInput, type HookRoute, type HookSession, type HookSessionState,
} from './hook.js';
import { encodePublicId } from './public-id.js';

const NOW = Date.parse('2026-12-07T10:00:00.000Z');
const PROJECT = encodePublicId('prj', '0193a5c2-7b1e-7000-8000-000000000001') ?? '';
const unrouted: HookRoute = { kind: 'unrouted', reason: 'unmapped', repoRoot: '/repo', worktreePath: null };

const session = (harness: HookHarness, event: HookEvent, payload: HookPayload, env: Record<string, string> = {}): HookSession => {
  const result = normalizeHook(harness, event, payload, env);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const plan = (overrides: Partial<HookPlanInput> & { session: HookSession }) => planHook({
  route: unrouted, state: emptyHookSessionState(), nowMs: NOW, host: 'mbp', installation: 'mbp',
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
    expect(session('claude-code', 'StopFailure', { session_id: 's', error: { message: 'rate limited' } }).failure).toBe('rate limited');
  });

  it('marks a model request as failed only when it failed', () => {
    expect(session('codex', 'PostModelRequest', { session_id: 's', status: 500 }).modelFailed).toBe(true);
    expect(session('codex', 'PostModelRequest', { session_id: 's', status: 200 }).modelFailed).toBe(false);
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
  it('lets one Stop through per minute', () => {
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

describe('redactHookText', () => {
  it('removes secrets, emails and URL credentials', () => {
    const redacted = redactHookText(
      'Bearer abc.def token=s3cr3t sk-live_1234567890abcdef mail ann@example.com https://user:pw@host/x ' + 'Z'.repeat(50),
    );
    expect(redacted).not.toMatch(/abc\.def|s3cr3t|1234567890abcdef|ann@example\.com|user:pw|Z{50}/u);
    expect(redacted).toContain('[email]');
  });

  it('cuts long text', () => {
    expect(redactHookText('word '.repeat(400)).length).toBeLessThanOrEqual(500);
  });
});

describe('isTaskoidTool', () => {
  it('accepts Taskoid MCP tools only', () => {
    expect(isTaskoidTool('mcp__taskoid__task_get')).toBe(true);
    expect(isTaskoidTool('mcp__plugin_taskoid_cloud__worklog_upsert')).toBe(true);
    expect(isTaskoidTool('mcp__github__create_issue')).toBe(false);
    expect(isTaskoidTool('Bash')).toBe(false);
    expect(isTaskoidTool(undefined)).toBe(false);
  });
});

describe('dedupe', () => {
  it('digests payloads independently of key order', () => {
    expect(hookPayloadDigest({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(hookPayloadDigest({ b: [1, { d: 3, c: 2 }], a: 1 }));
    expect(hookPayloadDigest({ a: 1 })).not.toBe(hookPayloadDigest({ a: 2 }));
  });

  it('keys on installation, session, agent, event and source', () => {
    const key = hookDedupeKey({ installation: 'mbp', nativeSessionId: 's|1', agentId: null, event: 'Stop', sourceId: 'x' });
    expect(key).toBe('mbp|s%7C1||Stop|x');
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
    expect(planned.entry?.workLogEvent).toMatchObject({ eventName: 'session.started', sourceEventId: 'hook:session.started:digest' });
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

  it('sends receipts for Taskoid tools only, with a redacted failure', () => {
    expect(plan({ session: session('claude-code', 'PostToolUse', { session_id: 's', tool_name: 'Bash' }) }).entry).toBeNull();
    const receipt = plan({ session: session('claude-code', 'PostToolUse', { session_id: 's', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-1' }) });
    expect(receipt.entry?.workLogEvent).toMatchObject({ eventName: 'tool.receipt', sourceEventId: 'hook:tool.receipt:tu-1' });
    const failed = plan({ session: session('claude-code', 'PostToolUseFailure', { session_id: 's', tool_name: 'mcp__taskoid__task_get', error: 'token=abc123 denied' }) });
    expect(failed.entry?.workLogEvent?.data).toEqual({ tool: 'mcp__taskoid__task_get', error: 'token=[redacted] denied' });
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

  it('debounces Stop, honors stop_hook_active and dedupes a replay', () => {
    const stop = session('claude-code', 'Stop', { session_id: 's' });
    const first = plan({ session: stop });
    expect(first.entry).toMatchObject({ workLogEvent: null, upsert: { lastActivityAt: '2026-12-07T10:00:00.000Z' } });
    expect(first.entry?.upsert).not.toHaveProperty('state');
    expect(plan({ session: stop, state: first.state, nowMs: NOW + 1_000 }).entry).toBeNull();
    expect(plan({ session: stop, state: first.state, nowMs: NOW + STOP_DEBOUNCE_MS }).entry).not.toBeNull();
    expect(plan({ session: session('claude-code', 'Stop', { session_id: 's', stop_hook_active: true }) }).entry).toBeNull();
    const key = first.entry?.key ?? '';
    const replay = plan({ session: stop, state: rememberSentKey({ ...first.state, lastStopAt: undefined }, key) });
    expect(replay.entry).toBeNull();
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
      .toMatchObject({ upsert: { state: 'failed' }, workLogEvent: { eventName: 'stop.failed', data: { error: '[redacted]' } } });
    expect(plan({ session: session('codex', 'PostModelRequest', { session_id: 's', success: false }) }).entry?.upsert).toMatchObject({ state: 'failed' });
    expect(plan({ session: session('codex', 'PostModelRequest', { session_id: 's', success: true }) }).entry).toBeNull();
    expect(plan({ session: session('codex', 'Interrupt', { session_id: 's', turn_id: 't-1' }) }).entry)
      .toMatchObject({ upsert: { state: 'interrupted' }, workLogEvent: { eventName: 'session.interrupted', sourceEventId: 'hook:session.interrupted:t-1' } });
  });

  it('ends the WorkLog on SessionEnd', () => {
    expect(plan({ session: session('claude-code', 'SessionEnd', { session_id: 's', reason: 'logout' }) }).entry)
      .toMatchObject({ upsert: { state: 'ended', endedAt: '2026-12-07T10:00:00.000Z' }, workLogEvent: { data: { reason: 'logout' } } });
  });

  it('keeps the first Codex thread id and a rising local sequence', () => {
    const first = plan({ session: session('codex', 'SessionStart', { session_id: 's', thread_id: 'th-1' }) });
    const second = plan({ session: session('codex', 'Interrupt', { session_id: 's', thread_id: 'th-2' }), state: first.state, nowMs: NOW - 10 });
    expect(second.entry?.upsert).toMatchObject({ nativeThreadId: 'th-1', localSequence: NOW + 1 });
  });
});
