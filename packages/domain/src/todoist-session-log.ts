import { z } from 'zod';
import type { WorkLogAgentKind, WorkLogResume } from './work-log.js';
import { compareTodoistIds, todoistSourceKey, type TodoistSnapshot } from './todoist-source.js';

type SourceComment = TodoistSnapshot['comments'][number];
type SourceTask = TodoistSnapshot['tasks'][number];

export const isTodoistSessionLog = (content: string) => /^\*\s+/u.test(content) && /\bSession\s+log\b|📓/iu.test(content);

interface ImportedLogEntry {
  kind: 'session' | 'imported_note';
  sourceKey: string;
  summary: string;
  originalTimestamp: string;
  postedUid: string | null;
  attachment: SourceComment['attachment'];
  agentKind: WorkLogAgentKind;
  nativeSessionId: string;
  host: string;
  t3ThreadId: string | null;
  resume: WorkLogResume | null;
  startedAt: string;
  lastActivityAt: string;
  endedAt: string;
  state: 'ended';
}

const importedNote = (id: string, sourceKey: string, summary: string, originalTimestamp: string,
  postedUid: string | null, attachment: SourceComment['attachment']): ImportedLogEntry => {
  const at = new Date(originalTimestamp).toISOString();
  return { kind: 'imported_note', sourceKey, summary, originalTimestamp, postedUid, attachment,
    agentKind: 'other', nativeSessionId: `todoist-note:${id}`, host: 'todoist-import', t3ThreadId: null, resume: null,
    startedAt: at, lastActivityAt: at, endedAt: at, state: 'ended' };
};

const structured = /^🤖\s+(\d{4}-\d{2}-\d{2})\s+—\s+([\s\S]+?)\s+—\s+(?:T3 thread:\s+(\S+)\s+—\s+)?(?:session|id):\s+(\S+)\s+—\s+host:\s+(\S+)\s+—\s+(claude\s+--resume|codex\s+(?:--)?resume)\s+(\S+)$/u;
const safeSessionId = /^[a-z\d][a-z\d_.:-]{0,255}$/iu;
const safeHost = /^[a-z\d][a-z\d.-]{0,252}$/iu;

export const parseTodoistSessionLogComment = (comment: SourceComment): ImportedLogEntry => {
  const note = importedNote(comment.id, `todoist:comment:${comment.id}`, comment.content, comment.posted_at, comment.posted_uid ?? null, comment.attachment ?? null);
  const match = structured.exec(comment.content.trim());
  if (!match) return note;
  const [, day = '', summary = '', thread, session = '', host = '', command = '', resumeId] = match;
  const t3ThreadId = thread?.replace(/^t3-thread:\/\//u, '').split('/').at(-1) ?? null;
  if (!z.iso.date().safeParse(day).success || day.startsWith('0000') || session !== resumeId || !safeSessionId.test(session) ||
    !safeHost.test(host) || (t3ThreadId !== null && !safeSessionId.test(t3ThreadId))) return note;
  const claude = command.startsWith('claude');
  const dayStart = `${day}T00:00:00.000Z`;
  return {
    ...note, kind: 'session', summary, agentKind: claude ? 'claude-code' : 'codex', nativeSessionId: session, host, t3ThreadId,
    resume: claude ? { executable: 'claude', args: ['--resume', session] } : { executable: 'codex', args: ['resume', session] },
    startedAt: dayStart < note.lastActivityAt ? dayStart : note.lastActivityAt,
  };
};

export interface TodoistWorkLogOperation extends ImportedLogEntry {
  type: 'workLogs';
  key: string;
  projectKey: string;
  entries: ImportedLogEntry[];
  hasKnownDate: boolean;
}

export const planTodoistWorkLogs = (
  logs: readonly SourceTask[], comments: ReadonlyMap<string, SourceComment[]>, warn: (warning: string) => void,
): TodoistWorkLogOperation[] => {
  const bySession = new Map<string, TodoistWorkLogOperation>();
  const append = (task: SourceTask, entry: ImportedLogEntry, hasKnownDate: boolean) => {
    const projectKey = todoistSourceKey('project', task.project_id);
    const key = todoistSourceKey('worklog', `${task.project_id}:${entry.agentKind}:${entry.nativeSessionId}`);
    const existing = bySession.get(key);
    if (!existing) {
      bySession.set(key, { ...entry, type: 'workLogs', key, projectKey, entries: [entry], hasKnownDate });
    } else {
      const latest = entry.lastActivityAt >= existing.lastActivityAt ? entry : existing;
      bySession.set(key, {
        ...existing, ...latest, t3ThreadId: latest.t3ThreadId ?? entry.t3ThreadId ?? existing.t3ThreadId,
        startedAt: entry.startedAt < existing.startedAt ? entry.startedAt : existing.startedAt,
        entries: [...existing.entries, entry],
      });
    }
  };
  for (const task of [...logs].sort((a, b) => compareTodoistIds(a.id, b.id))) {
    const history = [...(comments.get(task.id) ?? [])].sort((a, b) => Date.parse(a.posted_at) - Date.parse(b.posted_at) || compareTodoistIds(a.id, b.id));
    if (task.description.trim() !== '') {
      const originalTimestamp = task.added_at ?? history[0]?.posted_at;
      const sourceKey = `todoist:task-description:${task.id}`;
      if (!originalTimestamp) warn(`Session log ${task.id} has no timestamp for its description; using the Unix epoch`);
      const note = importedNote(`task-description:${task.id}`, sourceKey, task.description, originalTimestamp ?? '1970-01-01T00:00:00Z', null, null);
      append(task, note, originalTimestamp !== undefined);
    }
    for (const comment of history) append(task, parseTodoistSessionLogComment(comment), true);
  }
  return [...bySession.values()];
};
