import { ok, type AppError, type AuditSource, type FieldChange, type Result } from '@taskoid/domain';

interface AuditEntry {
  entityType: string;
  entityId: string;
  action: string;
  changes: FieldChange[];
}
export interface ChangeSet<T> {
  tenantId: string;
  result: T;
  rows: T[];
  audit: AuditEntry[];
}
export interface WriteRequest {
  requestId: string;
  source: AuditSource;
  host: string | null;
  sessionId: string | null;
  actorUserId: string;
  principal: string;
  idempotencyKey: string | null;
  requestHash: string;
  dryRun: boolean;
}
interface StoredResponse {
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
export const executePlan = async <T, O>(
  plan: ChangeSet<T>,
  request: WriteRequest,
  output: (result: T) => O,
  apply: (changeSet: PlannedWrite<T>) => Promise<Result<AppliedWrite, AppError>>,
): Promise<Result<AppliedWrite | DryRun<O>, AppError>> => {
  const result = output(plan.result);
  if (request.dryRun) return ok({
    dryRun: true, result,
    changes: plan.audit.flatMap((event) => event.changes.map((change) => ({ entity: event.entityType, id: event.entityId, ...change }))),
    warnings: [],
  });
  return apply({ ...plan, request, response: {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-request-id': request.requestId },
    body: JSON.stringify({ ok: true, data: result }),
  } });
};
