import type { AuditSource, FieldChange, WorkLogAgentKind, WorkLogOpen, WorkLogState } from '@taskoid/domain';
import type { WorkLogVisibility } from './work-log-visibility.js';

interface AgentFeedAccess extends WorkLogVisibility {
  withWorkLogs: boolean;
  withTasks: boolean;
  withComments: boolean;
}

export interface AgentFeedFilter {
  agentKind?: WorkLogAgentKind;
  host?: string;
  projectId?: string;
  action?: string;
  unrouted?: boolean;
}

export interface AgentFeedWorkLogRecord {
  kind: 'worklog';
  id: string;
  at: string;
  agentKind: WorkLogAgentKind;
  state: WorkLogState;
  host: string;
  projectId: string | null;
  title: string | null;
  summary: string | null;
  taskIds: string[];
  open: WorkLogOpen;
}

export interface AgentFeedAuditRecord {
  kind: 'audit';
  id: string;
  at: string;
  seq: string;
  action: string;
  entityType: string;
  entityId: string;
  projectId: string | null;
  actorId: string;
  agentKind: WorkLogAgentKind;
  host: string | null;
  source: AuditSource;
  changes: FieldChange[];
}

export interface AgentFeedBound {
  at: string;
  id: string;
  inclusive: boolean;
}

export interface AgentFeedScan<T> {
  items: T[];
  last: { at: string; id: string } | null;
}

type Scan<T> = (tenantId: string, access: AgentFeedAccess, filter: AgentFeedFilter, after: AgentFeedBound | null, batch: number)
  => Promise<AgentFeedScan<T>>;

export interface AgentFeedRepository {
  scanWorkLogs: Scan<AgentFeedWorkLogRecord>;
  scanAudit: Scan<AgentFeedAuditRecord>;
}
