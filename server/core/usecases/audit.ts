import { err, forbidden, ok, type AppError, type AuditEvent, type Result } from '@taskoid/domain';
import { authorizeTenant, commentReadProjectIds } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { AuditRepository } from '../ports.js';

export const listAudit = async (
  ctx: Ctx, after: string, limit: number, deps: { audit: Pick<AuditRepository, 'list'> },
): Promise<Result<AuditEvent[], AppError>> => {
  const scope = authorizeTenant(ctx, 'audit:read');
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('audit:read') === false) return err(forbidden('The token cannot read audit events'));
  return ok(await deps.audit.list(scope.value, after, limit, commentReadProjectIds(ctx)));
};
