import type { AppError, Page, PageRequest, Result, WorkLog, WorkLogAgentKind, WorkLogEvent, WorkLogState, WorkLogTaskLink } from '@taskoid/domain';
import type { AppliedWrite, PlannedWrite, StoredResponse, WriteRequest } from './write.js';

export interface WorkLogListFilter {
  projectId?: string;
  state?: WorkLogState;
  unrouted?: boolean;
  agentKind?: WorkLogAgentKind;
  taskId?: string;
}

export interface WorkLogSessionKey {
  installationId: string | null;
  agentKind: WorkLogAgentKind;
  nativeSessionId: string;
  nativeThreadId: string | null;
  agentId: string | null;
}

export interface WorkLogWrite {
  expectedVersion: number | null;
  routeTo?: string | null;
  event?: WorkLogEvent;
  link?: WorkLogTaskLink;
}

export interface WorkLogRepository {
  list(tenantId: string, page: PageRequest & WorkLogListFilter, visibleProjectIds: readonly string[] | null): Promise<Page<WorkLog>>;
  find(tenantId: string, id: string): Promise<WorkLog | null>;
  findBySession(tenantId: string, key: WorkLogSessionKey): Promise<WorkLog | null>;
  tasks(tenantId: string, workLogId: string): Promise<(WorkLogTaskLink & { projectId: string })[]>;
  events(tenantId: string, workLogId: string, limit: number): Promise<WorkLogEvent[]>;
  findEvent(tenantId: string, workLogId: string, sourceEventId: string): Promise<WorkLogEvent | null>;
  liveProject(tenantId: string, projectId: string): Promise<boolean>;
  liveTask(tenantId: string, taskId: string): Promise<{ projectId: string } | null>;
  replay(tenantId: string, request: WriteRequest): Promise<Result<AppliedWrite | null, AppError>>;
  write(plan: PlannedWrite<WorkLog>, write: WorkLogWrite): Promise<Result<AppliedWrite, AppError>>;
  recordReceipt(tenantId: string, log: Pick<WorkLog, 'id' | 'version'>, request: WriteRequest, response: StoredResponse): Promise<Result<AppliedWrite, AppError>>;
}
