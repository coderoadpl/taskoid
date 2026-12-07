import type { AuditSource, FieldChange, PageKey, PageRequest, WorkLogAgentKind, WorkLogOpen, WorkLogState } from '@taskoid/domain';

interface AgentFeedAccess {
  projectIds: readonly string[] | null;
  includeSensitive: boolean;
  workLogItems: boolean;
  auditItems: boolean;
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
  occurredAt: string;
  agentKind: WorkLogAgentKind;
  state: WorkLogState;
  host: string;
  projectId: string | null;
  title: string | null;
  summary: string | null;
  sensitive: boolean;
  taskIds: string[];
  open: WorkLogOpen;
}

export interface AgentFeedAuditRecord {
  kind: 'audit';
  id: string;
  seq: string;
  occurredAt: string;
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

export interface AgentFeedRepository {
  read: (tenantId: string, access: AgentFeedAccess, filter: AgentFeedFilter, page: PageRequest)
    => Promise<{ items: (AgentFeedWorkLogRecord | AgentFeedAuditRecord)[]; next: PageKey | null }>;
}
