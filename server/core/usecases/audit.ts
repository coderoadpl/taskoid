import { err, forbidden, ok, type AppError, type AuditEvent, type Result } from '@taskoid/domain';
import { authorize, authorizeTenant, commentReadProjectIds } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { AuditRepository, WorkLogAuditAccess } from '../ports.js';

const workLogAccess = (ctx: Ctx): WorkLogAuditAccess | null => {
  const { scopes, projectAccess } = ctx.identity;
  if (scopes?.includes('worklogs:read') === false || authorize(ctx, 'worklog:read') !== null) return null;
  return { projectIds: projectAccess?.mode === 'listed' ? projectAccess.projectIds : null, includeSensitive: scopes?.includes('sensitive:read') !== false };
};

export const listAudit = async (
  ctx: Ctx, after: string, limit: number, deps: { audit: Pick<AuditRepository, 'list'> },
): Promise<Result<AuditEvent[], AppError>> => {
  const scope = authorizeTenant(ctx, 'audit:read');
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('audit:read') === false) return err(forbidden('The token cannot read audit events'));
  const access = ctx.identity.projectAccess;
  return ok(await deps.audit.list(scope.value, after, limit, commentReadProjectIds(ctx), workLogAccess(ctx), ctx.identity.scopes?.includes('sensitive:read') !== false,
    access?.mode === 'listed' ? access.projectIds : null));
};
