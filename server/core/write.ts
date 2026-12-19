import { ok, type AppError, type AuditSource, type FieldChange, type Result } from '@taskoid/domain';
import type { JobRequest } from './jobs.js';
import { redactTaskChange } from './task-redaction.js';

interface AuditEntry {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  changes: FieldChange[];
  revertedEventId?: string;
  causeEventId?: string;
  at?: string;
  source?: AuditSource;
}
export interface ChangeSet<T> {
  tenantId: string;
  result: T;
  rows: T[];
  audit: AuditEntry[];
  primaryAudit?: AuditEntry;
  jobs?: JobRequest[];
  warnings?: string[];
  concealed?: readonly string[];
  redacted?: readonly string[];
  auditOnly?: true;
}
export interface WriteRequest {
  ifMatch?: string | undefined;
  requestId: string;
  source: AuditSource;
  host: string | null;
  sessionId: string | null;
  actorUserId: string;
  actorId?: string | null;
  principal: string;
  idempotencyKey: string | null;
  requestHash: string;
  dryRun: boolean;
}
export interface StoredResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}
export interface PlannedWrite<T> extends ChangeSet<T> {
  request: WriteRequest;
  response: StoredResponse;
}
export interface AppliedWrite {
  response: StoredResponse;
  replayed: boolean;
}
export interface DryRun<T> {
  dryRun: true;
  result: T;
  changes: (FieldChange & { entity: string; id: string })[];
  warnings: string[];
}
export const auditEntries = (plan: Pick<ChangeSet<unknown>, 'audit' | 'primaryAudit'>) =>
  plan.primaryAudit === undefined ? plan.audit : [...plan.audit, plan.primaryAudit];

export const executePlan = async <T, O>(
  plan: ChangeSet<T>,
  request: WriteRequest,
  output: (result: T) => O,
  serialize: (data: O) => StoredResponse,
  apply: (changeSet: PlannedWrite<T>) => Promise<Result<AppliedWrite, AppError>>,
): Promise<Result<AppliedWrite | DryRun<O>, AppError>> => {
  const result = output(plan.result);
  if (request.dryRun) return ok({
    dryRun: true, result,
    changes: auditEntries(plan).filter((event) => !plan.concealed?.includes(event.entityId))
      .flatMap((event) => event.changes.map((change) => ({ entity: event.entityType, id: event.entityId,
        ...(plan.redacted?.includes(event.entityId) ? redactTaskChange(change) : change) }))),
    warnings: plan.warnings ?? [],
  });
  return apply({ ...plan, request, response: serialize(result) });
};
