import type { AppError, T3HostMapping, Page, PageRequest, Result, WorkLog, WorkLogAgentKind, WorkLogDisplayState, WorkLogEvent, WorkLogTaskLink } from '@taskoid/domain';
import type { AppliedWrite, PlannedWrite, StoredResponse, WriteRequest } from './write.js';

export interface WorkLogListFilter {
  projectId?: string;
  state?: WorkLogDisplayState;
  unrouted?: boolean;
  agentKind?: WorkLogAgentKind;
  taskId?: string;
  epicId?: string;
  stalledBefore: string;
}

export interface WorkLogSessionKey {
  installationId: string | null;
  agentKind: WorkLogAgentKind;
  nativeSessionId: string;
  nativeThreadId: string | null;
  agentId: string | null;
}

export interface StoredWorkLog {
  log: WorkLog;
  sensitive: boolean;
  readSensitive: boolean;
}

export type ProjectSensitivity = 'normal' | 'sensitive';
interface ProjectGuard {
  projectId: string;
  expectedSensitivity: ProjectSensitivity;
}

export interface WorkLogWrite {
  expectedVersion: number | null;
  expectedReadSensitive?: boolean;
  routeTo?: ProjectGuard | null;
  projectGuard?: ProjectGuard;
  event?: WorkLogEvent;
  link?: WorkLogTaskLink & { expectedProjectId: string; expectedSensitivity: ProjectSensitivity };
  parent?: { id: string; expectedProjectId: string | null; catalogVersion: number };
}

export type T3HostMappingWrite =
  | { op: 'insert'; host: string; expectedVersion: null }
  | { op: 'update' | 'revive' | 'unchanged'; host: string; expectedVersion: number }
  | { op: 'delete'; host: string; expectedVersion: number; deletedAt: string };

export interface StoredT3HostMapping {
  mapping: T3HostMapping;
  deleted: boolean;
}

export interface WorkLogRepository {
  list(tenantId: string, page: PageRequest & WorkLogListFilter, visibleProjectIds: readonly string[] | null): Promise<Page<StoredWorkLog>>;
  find(tenantId: string, id: string): Promise<StoredWorkLog | null>;
  findBySession(tenantId: string, key: WorkLogSessionKey): Promise<StoredWorkLog | null>;
  tasks(tenantId: string, workLogId: string): Promise<(WorkLogTaskLink & { projectId: string })[]>;
  events(tenantId: string, workLogId: string, limit: number): Promise<WorkLogEvent[]>;
  latestEventReceivedAt(tenantId: string, workLogId: string): Promise<string | null>;
  findEvent(tenantId: string, workLogId: string, sourceEventId: string): Promise<WorkLogEvent | null>;
  liveProject(tenantId: string, projectId: string): Promise<{ sensitive: boolean } | null>;
  liveTask(tenantId: string, taskId: string): Promise<{ projectId: string; sensitive: boolean } | null>;
  projectSensitivity(tenantId: string, projectId: string): Promise<ProjectSensitivity | null>;
  eventData(tenantId: string, workLogId: string): Promise<Record<string, unknown>[]>;
  catalogVersion(tenantId: string): Promise<number>;
  replay(tenantId: string, request: WriteRequest): Promise<Result<AppliedWrite | null, AppError>>;
  write(plan: PlannedWrite<WorkLog>, write: WorkLogWrite): Promise<Result<AppliedWrite, AppError>>;
  recordReceipt(tenantId: string, log: Pick<WorkLog, 'id' | 'version'>, write: WorkLogWrite, request: WriteRequest,
    response: StoredResponse): Promise<Result<AppliedWrite, AppError>>;
  t3HostMappings(tenantId: string): Promise<T3HostMapping[]>;
  findT3HostMapping(tenantId: string, host: string): Promise<StoredT3HostMapping | null>;
  writeT3HostMapping(plan: PlannedWrite<T3HostMapping>, write: T3HostMappingWrite): Promise<Result<AppliedWrite, AppError>>;
}
