import {
  err,
  fieldChangeSchema,
  new__SINGULAR_PASCAL__Schema,
  ok,
  validation,
  type AppError,
  type New__SINGULAR_PASCAL__,
  type Page,
  type PageRequest,
  type Result,
  type __SINGULAR_PASCAL__,
} from '@taskoid/domain';

import { __SINGULAR_CAMEL__ToWire } from '@taskoid/contract';
import { executePlan, type ChangeSet, type WriteRequest, type StoredResponse } from '../write.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock, IdGenerator, __SINGULAR_PASCAL__Repository } from '../ports.js';

export interface __SINGULAR_PASCAL__Deps {
  __PLURAL_CAMEL__: __SINGULAR_PASCAL__Repository;
  ids: IdGenerator;
  clock: Clock;
}

export const list__PLURAL_PASCAL__ = async (
  ctx: Ctx,
  page: PageRequest,
  deps: __SINGULAR_PASCAL__Deps,
): Promise<Result<Page<__SINGULAR_PASCAL__>, AppError>> => {
  const scope = authorizeTenant(ctx, '__SINGULAR_KEBAB__:read');
  if (!scope.ok) return scope;
  return ok(await deps.__PLURAL_CAMEL__.listPageByTenant(scope.value, page));
};

export const plan__SINGULAR_PASCAL__ = (
  ctx: Ctx,
  input: New__SINGULAR_PASCAL__,
  reads: { id: string; auditId: string; at: string },
): Result<ChangeSet<__SINGULAR_PASCAL__>, AppError> => {
  const scope = authorizeTenant(ctx, '__SINGULAR_KEBAB__:write');
  if (!scope.ok) return scope;
  const parsed = new__SINGULAR_PASCAL__Schema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid __SINGULAR_CAMEL__', parsed.error.flatten()));
  const __SINGULAR_CAMEL__: __SINGULAR_PASCAL__ = {
    id: reads.id, tenantId: scope.value, title: parsed.data.title,
    createdBy: ctx.identity.userId, createdAt: reads.at,
  };
  return ok({ tenantId: scope.value, result: __SINGULAR_CAMEL__, rows: [__SINGULAR_CAMEL__], audit: [{
    id: reads.auditId, entityType: '__SINGULAR_CAMEL__', entityId: __SINGULAR_CAMEL__ToWire(__SINGULAR_CAMEL__).id, action: '__SINGULAR_CAMEL__.create',
    changes: fieldChangeSchema.array().parse(Object.entries(__SINGULAR_CAMEL__ToWire(__SINGULAR_CAMEL__)).map(([field, after]) => ({ field, before: null, after }))),
  }] });
};

export const add__SINGULAR_PASCAL__ = async (
  ctx: Ctx, input: New__SINGULAR_PASCAL__, deps: __SINGULAR_PASCAL__Deps, request: WriteRequest, serialize: (data: { __SINGULAR_CAMEL__: ReturnType<typeof __SINGULAR_CAMEL__ToWire> }) => StoredResponse,
) => {
  const scope = authorizeTenant(ctx, '__SINGULAR_KEBAB__:write');
  if (!scope.ok) return scope;
  const plan = plan__SINGULAR_PASCAL__(ctx, input, { id: deps.ids.nextId(), auditId: deps.ids.nextId(), at: deps.clock.nowIso() });
  if (!plan.ok) return plan;
  return executePlan(plan.value, request, (__SINGULAR_CAMEL__) => ({ __SINGULAR_CAMEL__: __SINGULAR_CAMEL__ToWire(__SINGULAR_CAMEL__) }), serialize, deps.__PLURAL_CAMEL__.apply);
};
