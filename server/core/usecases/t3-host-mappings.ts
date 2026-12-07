import { appError, err, forbidden, ok, t3HostSchema, validation, type T3HostMapping, validationDetails, type AppError, type Result } from '@taskoid/domain';
import { emptyT3HostMappingInputSchema, ifMatchSchema, t3HostMappingPutInputSchema, type t3HostMappingWriteResultSchema } from '@taskoid/contract';
import type { z } from 'zod';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import { isCatalogRetry } from '../project-catalog.js';
import type { T3HostMappingWrite } from '../work-log-port.js';
import { executePlan, type StoredResponse, type WriteRequest } from '../write.js';
import { readScope, writeScope, type WorkLogDeps } from './work-logs.js';

type WriteResult = z.infer<typeof t3HostMappingWriteResultSchema>;
type Serialize = (data: WriteResult) => StoredResponse;
interface Change { mapping: T3HostMapping; write: T3HostMappingWrite }

const ENTITY = 't3_host_mapping';
const RETRIES = 8;

const writableTenant = (ctx: Ctx, authorized: Result<string, AppError>, host: string): Result<{ tenantId: string; host: string }, AppError> => {
  const scope = writeScope(ctx, authorized);
  if (!scope.ok) return scope;
  if (ctx.identity.projectAccess?.mode === 'listed') return err(forbidden('A project-scoped token cannot change T3 host mappings'));
  const parsed = t3HostSchema.safeParse(host);
  return parsed.success ? ok({ tenantId: scope.value.tenantId, host: parsed.data }) : err(validation('Invalid host', validationDetails(parsed.error)));
};

const mappingCondition = (request: WriteRequest, current: T3HostMapping | null): Result<true, AppError> => {
  if (request.ifMatch === undefined) return ok(true);
  if (current === null) return err(appError('precondition_failed', 'T3 host mapping version has changed'));
  return request.ifMatch === `"${String(current.version)}"`
    ? ok(true)
    : err(appError('precondition_failed', 'T3 host mapping version has changed', { current }));
};

const validCondition = (request: WriteRequest): Result<true, AppError> =>
  ifMatchSchema.optional().safeParse(request.ifMatch).success ? ok(true) : err(validation('Invalid If-Match validator'));

const persist = async (deps: WorkLogDeps, tenantId: string, host: string, request: WriteRequest, serialize: Serialize,
  change: (current: T3HostMapping | null, now: string) => Result<Change, AppError>) => {
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    const replay = await deps.workLogs.replay(tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const current = (await deps.workLogs.t3HostMappings(tenantId)).find((mapping) => mapping.host === host) ?? null;
    const condition = mappingCondition(request, current);
    if (!condition.ok) return condition;
    const planned = change(current, deps.clock.nowIso());
    if (!planned.ok) return planned;
    const { mapping, write } = planned.value;
    const audit = write.op === 'unchanged' ? [] : [{
      id: deps.ids.nextId(), entityType: ENTITY, entityId: host, action: `${ENTITY}.${write.op === 'delete' ? 'delete' : 'upsert'}`,
      changes: [{ field: 'environmentId', before: current?.environmentId ?? null, after: write.op === 'delete' ? null : mapping.environmentId }],
    }];
    const result = await executePlan({ tenantId, result: mapping, rows: write.op === 'unchanged' ? [] : [mapping], audit }, request,
      (saved): WriteResult => ({ mapping: saved }), serialize, (changeSet) => deps.workLogs.writeT3HostMapping(changeSet, write));
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'T3 host mapping is changing; retry the request'));
};

export const listT3HostMappings = async (ctx: Ctx, deps: Pick<WorkLogDeps, 'workLogs'>) => {
  const scope = readScope(ctx, authorizeTenant(ctx, 'worklog:read'));
  if (!scope.ok) return scope;
  return ok({ items: await deps.workLogs.t3HostMappings(scope.value) });
};

export const putT3HostMapping = async (ctx: Ctx, hostParam: string, body: unknown, deps: WorkLogDeps, request: WriteRequest, serialize: Serialize) => {
  const target = writableTenant(ctx, authorizeTenant(ctx, 'worklog:write'), hostParam);
  if (!target.ok) return target;
  const input = t3HostMappingPutInputSchema.safeParse(body);
  if (!input.success) return err(validation('Invalid T3 host mapping', validationDetails(input.error)));
  const condition = validCondition(request);
  if (!condition.ok) return condition;
  const { tenantId, host } = target.value;
  const { environmentId } = input.data;
  return persist(deps, tenantId, host, request, serialize, (current, now) => {
    if (current === null) return ok({ mapping: { host, environmentId, version: 1, updatedAt: now }, write: { op: 'insert', host, expectedVersion: null } });
    return ok(current.environmentId === environmentId
      ? { mapping: current, write: { op: 'unchanged', host, expectedVersion: current.version } }
      : { mapping: { host, environmentId, version: current.version + 1, updatedAt: now }, write: { op: 'update', host, expectedVersion: current.version } });
  });
};

export const deleteT3HostMapping = async (ctx: Ctx, hostParam: string, body: unknown, deps: WorkLogDeps, request: WriteRequest, serialize: Serialize) => {
  const target = writableTenant(ctx, authorizeTenant(ctx, 'worklog:write'), hostParam);
  if (!target.ok) return target;
  const input = emptyT3HostMappingInputSchema.safeParse(body ?? {});
  if (!input.success) return err(validation('Invalid T3 host mapping delete', validationDetails(input.error)));
  const condition = validCondition(request);
  if (!condition.ok) return condition;
  const { tenantId, host } = target.value;
  return persist(deps, tenantId, host, request, serialize, (current) => (current === null
    ? err(appError('not_found', 'T3 host mapping not found'))
    : ok({ mapping: current, write: { op: 'delete', host, expectedVersion: current.version } })));
};
