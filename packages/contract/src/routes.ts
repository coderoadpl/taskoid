import { projectCreateInputSchema, projectUpdateInputSchema, projectsListQuerySchema, projectChildrenQuerySchema, statusCreateInputSchema, statusUpdateInputSchema, statusDeleteInputSchema, sectionCreateInputSchema, sectionUpdateInputSchema, emptyProjectInputSchema } from './project-input.js';
import { projectListItemWireSchema, projectWireSchema, projectWriteOutputSchema } from './project.js';
import { statusIdSchema, statusWireSchema, statusWriteOutputSchema } from './status.js';
import { sectionWireSchema, sectionWriteOutputSchema } from './section.js';
import { z } from 'zod';
import { editCommentSchema, newCommentSchema, workspaceUpdateSchema } from '@taskoid/domain';
import { workspaceWireSchema, workspaceWriteOutputSchema, currentMeSchema } from './workspace.js';

import { auditPageSchema, auditQuerySchema, dryRunSchema, writeQuerySchema } from './write.js';
import { syncSnapshotSchema } from './sync.js';
import { changesPageSchema, changesQuerySchema, eventsStreamQuerySchema, liveEventSchema } from './changes.js';
import { portfolioQuerySchema, portfolioSchema } from './portfolio.js';
import { overviewQuerySchema, overviewSchema } from './overview.js';
import { agentFeedPageSchema, agentFeedQuerySchema } from './agent-feed.js';
import { emptyT3HostMappingInputSchema, t3HostMappingPutInputSchema, t3HostMappingsSchema, t3HostMappingWriteOutputSchema } from './t3.js';
import { workLogDetailSchema, workLogEventInputSchema, workLogGetQuerySchema, workLogEventOutputSchema, workLogLinkOutputSchema, workLogLinkTaskInputSchema, workLogLinkThreadInputSchema, workLogRouteInputSchema, workLogsPageSchema, workLogsQuerySchema, workLogUpdateInputSchema, workLogUpsertInputSchema, workLogWriteOutputSchema } from './work-log.js';
import { taskWireSchema, taskListItemSchema, taskCreateInputSchema, taskUpdateInputSchema, taskIntentInputSchema, tasksFilterSchema } from './task.js';
import { labelWireSchema, labelWriteOutputSchema } from './label.js';
import { commentsPageSchema, commentWriteOutputSchema } from './comment.js';
import { trashPageSchema, trashQuerySchema } from './trash.js';
import { epicBatchInputSchema, epicBatchOutputSchema, epicCloseInputSchema, epicCreateInputSchema, epicListQuerySchema, epicsListOutputSchema, epicUpdateInputSchema, epicWireSchema, epicWriteOutputSchema } from './epic.js';
import { taskBulkInputSchema, taskBulkWriteOutputSchema } from './bulk.js';
import { quickAddInputSchema, quickAddOutputSchema } from './quick-add.js';
import { taskRelationCreateInputSchema, taskRelationsOutputSchema, taskRelationWriteOutputSchema } from './task-relation.js';
import { auditEventIdSchema, auditRevertWriteOutputSchema } from './revert.js';
import { importedAuditInputSchema, importedAuditOutputSchema } from './imported-audit.js';
import { oauthGrantRevokedSchema, oauthGrantsListSchema } from './oauth-grant.js';
import { apiTokenCreateInputSchema, apiTokenIssuedSchema, apiTokenRevokedSchema, apiTokenRevokeInputSchema, apiTokenRotateInputSchema, apiTokenSelfIssueInputSchema, apiTokensListSchema } from './api-token.js';
import { newLabelSchema, labelUpdateSchema } from '@taskoid/domain';

import {
  cardListQuerySchema,
  cardMoveSchema,
  cardSchema,
  type domainAddInputSchema,
  type domainCheckInputSchema,
  type domainRemoveInputSchema,
  memberExportSchema,
  memberRefSchema,
  memberSchema,
  memberUpdateSchema,
  membershipSchema,
  newCardSchema,
  newMemberSchema,
  newTodoSchema,
  grantAdminInputSchema,
  publicTenantProfileSchema,
  revokeAdminInputSchema,
  slugSchema,
  staffMemberSchema,
  staffRoleSchema,
  tenantDomainSchema,
  tenantSchema,
  todoSchema,
} from '@taskoid/domain';

import { openApiDocumentSchema } from './openapi-schema.js';

import { pageQueryInputSchema, pageSchema } from './pagination.js';

/**
 * Single source of truth for the HTTP API shared by server and all clients.
 * Every route is described by its method, path and zod schemas; the server
 * implements them, `core/client` consumes them. Neither side hand-writes URLs
 * or response types anywhere else.
 */

/**
 * Deploy attestation carried by every health response: the release version and
 * the build's commit SHA. `smoke:remote` compares the SHA against the deploy
 * event's SHA to prove it verified the deployment it thinks it did.
 */
const attestationSchema = z.object({
  version: z.string(),
  sha: z.string(),
});

/**
 * Liveness (`/api/health/live`): the process is up and can serve. No database
 * touch — always 200 as long as the process answers. Attestation only.
 */
export const healthLiveOutputSchema = attestationSchema.extend({
  status: z.literal('ok'),
});

/**
 * Readiness (`/api/health/ready`): the process AND its database are ready. A
 * successful body always reports `database: 'up'`; a down database returns the
 * `unavailable` error envelope (HTTP 503), never a 200.
 */
const migrationStatusSchema = z.object({
  state: z.enum(['current', 'pending', 'ahead', 'unknown']),
  applied: z.number().int().nonnegative(),
  expected: z.number().int().nonnegative(),
});

export const healthReadyOutputSchema = attestationSchema.extend({
  status: z.literal('ok'),
  database: z.literal('up'),
  migrations: migrationStatusSchema.optional(),
});

/**
 * Compat `/api/health`: 200 with the database status inline (readiness info
 * without the non-200 gate). New callers should use `/live` for liveness or
 * `/ready` for a readiness gate that goes non-200 when the database is down.
 */
export const healthOutputSchema = attestationSchema.extend({
  status: z.literal('ok'),
  database: z.enum(['up', 'down']),
  migrations: migrationStatusSchema.optional(),
});

export const SIGN_IN_POLICIES = ['open', 'closed-registration', 'together-only'] as const;
export type SignInPolicy = (typeof SIGN_IN_POLICIES)[number];

/**
 * The unauthenticated client config read: which optional auth methods the server
 * has wired, so the login/register pages render the Google button only when the
 * provider is actually configured (FR-26 present-both-or-dormant gating). It
 * exposes flags only — never a secret.
 */
export const authConfigOutputSchema = z.object({
  googleEnabled: z.boolean(),
  /** False when the instance has no mail transport: no magic link, reset or verification mail. */
  emailEnabled: z.boolean().default(true),
  signIn: z.object({
    policy: z.enum(SIGN_IN_POLICIES),
    together: z.boolean(),
  }),
});
export type AuthConfigOutput = z.infer<typeof authConfigOutputSchema>;

export const meOutputSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  emailVerified: z.boolean(),
  tenant: z
    .object({
      id: z.string(),
      slug: z.string(),
      name: z.string(),
      staffRole: staffRoleSchema.nullable(),
      memberId: z.string().nullable(),
    })
    .nullable(),
});

export const tenantListOutputSchema = z.object({
  tenants: z.array(membershipSchema),
  canCreateTenant: z.boolean(),
});

export const todoListOutputSchema = z.object({
  todos: z.array(todoSchema),
});

export const tenantCreateInputSchema = z.object({
  slug: slugSchema,
  name: z.string(),
});

export type TenantCreateInput = z.input<typeof tenantCreateInputSchema>;

export const tenantCreateOutputSchema = z.object({
  tenant: tenantSchema,
});

export const tasksListOutputSchema = pageSchema(taskListItemSchema);
export const labelsListOutputSchema = pageSchema(labelWireSchema);

export const taskWarningSchema = z.object({
  code: z.literal('wip_exceeded'), statusId: statusIdSchema, count: z.number().int().positive(), limit: z.number().int().positive(),
}).meta({ description: 'A soft warning: the write was applied. wip_exceeded means the target status now holds more top-level tasks than its WIP limit.' });

export const taskCreateOutputSchema = z.object({
  task: taskWireSchema,
});

const taskChangeOutputSchema = taskCreateOutputSchema.extend({
  warnings: z.array(taskWarningSchema).optional(),
});

export const taskGetOutputSchema = taskRelationsOutputSchema.extend({ labels: z.array(labelWireSchema), task: taskWireSchema.extend({ openBlockerCount: z.number().int().nonnegative(), openBlockerRef: z.string().nullable() }) });

export const taskWriteOutputSchema = z.union([taskCreateOutputSchema, dryRunSchema(taskCreateOutputSchema)]);

const recordedEvent = {
  auditEventId: auditEventIdSchema.meta({ description: 'The audit event this write recorded for the task; POST /api/v1/audit/{id}/revert with it undoes the write. Absent when an Idempotency-Key replays a response stored before the field existed.' }).optional(),
};

const taskChangeWriteOutputSchema = z.union([taskChangeOutputSchema.extend(recordedEvent), dryRunSchema(taskChangeOutputSchema)]);

const taskTrashWriteOutputSchema = z.union([taskCreateOutputSchema.extend(recordedEvent), dryRunSchema(taskCreateOutputSchema)]);

export const todoCreateInputSchema = newTodoSchema;

export const todoCreateOutputSchema = z.object({
  todo: todoSchema,
});

/**
 * The card list is board-scoped via an optional `?board=` query param (absent =
 * personal). Additive: an old client that sends no query still reads its
 * personal board.
 */
export const cardsListQuerySchema = cardListQuerySchema;

export const cardsListOutputSchema = z.object({
  cards: z.array(cardSchema),
});

export const cardCreateInputSchema = newCardSchema;

export const cardCreateOutputSchema = z.object({
  card: cardSchema,
});

export const cardMoveInputSchema = cardMoveSchema;

export const cardMoveOutputSchema = z.object({
  card: cardSchema,
});

export const memberListOutputSchema = z.object({
  members: z.array(memberSchema),
});

export const memberEnsureInputSchema = newMemberSchema;

export type MemberEnsureInput = z.input<typeof memberEnsureInputSchema>;

export const memberEnsureOutputSchema = z.object({
  member: memberSchema,
  created: z.boolean(),
});

export const memberUpdateInputSchema = memberUpdateSchema;

export type MemberUpdateInput = z.input<typeof memberUpdateInputSchema>;

export const memberUpdateOutputSchema = z.object({
  member: memberSchema,
});

export const memberRemoveInputSchema = memberRefSchema;

export type MemberRemoveInput = z.input<typeof memberRemoveInputSchema>;

export const memberRemoveOutputSchema = z.object({
  memberId: z.string(),
  deleted: z.object({ members: z.number().int() }),
});

/** The export id travels as a `?id=` query param (a read, so a GET, not a body). */
export const memberExportQuerySchema = memberRefSchema;

export const memberExportOutputSchema = memberExportSchema;

export const staffListOutputSchema = z.object({
  staff: z.array(staffMemberSchema),
});

export const staffGrantInputSchema = grantAdminInputSchema;

export type StaffGrantInput = z.input<typeof staffGrantInputSchema>;

export const staffGrantOutputSchema = z.object({
  staff: staffMemberSchema,
  granted: z.boolean(),
});

export const staffRevokeInputSchema = revokeAdminInputSchema;

export type StaffRevokeInput = z.input<typeof staffRevokeInputSchema>;

export const staffRevokeOutputSchema = z.object({
  userId: z.string(),
  revoked: z.number().int(),
});

/**
 * The public target a tenant points a custom domain at, surfaced with the domain
 * list so the web add-flow can render the exact DNS record to create (US-019).
 * Both nullable: the `noop` provisioner (dev default) configures neither, so the
 * UI falls back to generic guidance; `caddy` self-host and the Vercel target
 * (`SELF_HOST_TARGET_CNAME`) set exactly one.
 *
 * @public
 */
export const domainTargetSchema = z.object({
  cname: z.string().nullable(),
  ip: z.string().nullable(),
});

export const domainListOutputSchema = z.object({
  domains: z.array(tenantDomainSchema),
  target: domainTargetSchema,
});

export type DomainAddInput = z.input<typeof domainAddInputSchema>;

const requiredDnsRecordSchema = z.object({
  type: z.string(),
  name: z.string(),
  value: z.string(),
  purpose: z.enum(['ownership-verification', 'pointing']),
});

export const domainAddOutputSchema = z.object({
  domain: tenantDomainSchema,
  requiredDnsRecords: z.array(requiredDnsRecordSchema).optional(),
});

export type DomainCheckInput = z.input<typeof domainCheckInputSchema>;

export const domainCheckOutputSchema = z.object({
  domain: tenantDomainSchema,
  check: z.object({ resolved: z.boolean(), detail: z.string() }),
  requiredDnsRecords: z.array(requiredDnsRecordSchema).optional(),
});

export type DomainRemoveInput = z.input<typeof domainRemoveInputSchema>;

export const domainRemoveOutputSchema = z.object({
  domain: z.string(),
  removed: z.number().int(),
});

/**
 * The public, unauthenticated contract group (US-028, FR-23, §Public surface).
 * A STRUCTURALLY DISTINCT registry with its own `/api/public/...` prefix so a
 * probe can gate the whole group: these routes take no identity, carry open CORS
 * and cacheable responses, and — unlike everything in `API_ROUTES` — never reach
 * a tenant-scoped use-case. `discovery` returns the current content version;
 * `profile` is the version-keyed, long-cached payload (busting is by the version
 * in the URL, per architecture §HTTP caching).
 */
export const PUBLIC_API_PREFIX = '/api/public';

export const PUBLIC_API_ROUTES = {
  tenantDiscovery: { method: 'GET', path: `${PUBLIC_API_PREFIX}/tenants/:slug` },
  tenantProfile: { method: 'GET', path: `${PUBLIC_API_PREFIX}/tenants/:slug/v/:version` },
} as const;

/** The cache-key token derived by `tenantContentVersion` — base36, URL-safe. */
export const publicVersionSchema = z
  .string()
  .regex(/^[a-z0-9]+$/, 'A content version is a base36 token');

export const publicTenantDiscoveryOutputSchema = z.object({
  slug: z.string(),
  contentVersion: z.string(),
});

export const publicTenantProfileOutputSchema = publicTenantProfileSchema;

const fillPath = (template: string, params: Record<string, string>): string =>
  template.replace(/:([a-z]+)/gi, (_, key: string) => encodeURIComponent(params[key] ?? ''));

export const publicTenantDiscoveryPath = (slug: string): string =>
  fillPath(PUBLIC_API_ROUTES.tenantDiscovery.path, { slug });

export const publicTenantProfilePath = (slug: string, version: string): string =>
  fillPath(PUBLIC_API_ROUTES.tenantProfile.path, { slug, version });

export const API_ITEM_INTENTS = Object.freeze([
  'complete', 'reopen', 'cancel', 'restore', 'archive', 'unarchive',
  'decide', 'apply', 'revert', 'test', 'rotate', 'revoke', 'route', 'events', 'link-thread',
  'start', 'close',
  'comments', 'attachments', 'statuses', 'sections', 'reminders', 'relations', 'imported-audit-events',
  'skip', 'pause', 'resume', 'stop',
] as const);

export const API_COLLECTION_INTENTS = {
  tasks: ['bulk', 'quick'],
  epics: ['batch'],
  attachments: ['uploads'],
  events: ['tickets'],
  tokens: ['self-issue'],
} as const;

/**
 * Every route carries its HTTP method so clients can discriminate reads from
 * writes at the type level (CQRS partition). Safe GETs are queries; unsafe
 * verbs are commands. `core/client` brands its call surface from these methods.
 */
export const API_ROUTES = {
  projects: { method: 'GET', path: '/api/v1/projects', contract: { output: pageSchema(projectListItemWireSchema), query: projectsListQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  projectGet: { method: 'GET', path: '/api/v1/projects/:id', contract: { output: projectWireSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  projectCreate: { method: 'POST', path: '/api/v1/projects', contract: { input: projectCreateInputSchema, output: projectWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  projectUpdate: { method: 'PATCH', path: '/api/v1/projects/:id', contract: { input: projectUpdateInputSchema, output: projectWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  projectDelete: { method: 'DELETE', path: '/api/v1/projects/:id', contract: { input: emptyProjectInputSchema, output: projectWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  projectRestore: { method: 'POST', path: '/api/v1/projects/:id/restore', contract: { input: emptyProjectInputSchema, output: projectWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  projectArchive: { method: 'POST', path: '/api/v1/projects/:id/archive', contract: { input: emptyProjectInputSchema, output: projectWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  projectUnarchive: { method: 'POST', path: '/api/v1/projects/:id/unarchive', contract: { input: emptyProjectInputSchema, output: projectWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  statuses: { method: 'GET', path: '/api/v1/statuses', contract: { output: pageSchema(statusWireSchema), query: projectChildrenQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  statusGet: { method: 'GET', path: '/api/v1/statuses/:id', contract: { output: statusWireSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  statusCreate: { method: 'POST', path: '/api/v1/statuses', contract: { input: statusCreateInputSchema, output: statusWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  statusUpdate: { method: 'PATCH', path: '/api/v1/statuses/:id', contract: { input: statusUpdateInputSchema, output: statusWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  statusDelete: { method: 'DELETE', path: '/api/v1/statuses/:id', contract: { input: statusDeleteInputSchema, output: statusWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  sections: { method: 'GET', path: '/api/v1/sections', contract: { output: pageSchema(sectionWireSchema), query: projectChildrenQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  sectionGet: { method: 'GET', path: '/api/v1/sections/:id', contract: { output: sectionWireSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  sectionCreate: { method: 'POST', path: '/api/v1/sections', contract: { input: sectionCreateInputSchema, output: sectionWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  sectionUpdate: { method: 'PATCH', path: '/api/v1/sections/:id', contract: { input: sectionUpdateInputSchema, output: sectionWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  sectionDelete: { method: 'DELETE', path: '/api/v1/sections/:id', contract: { input: emptyProjectInputSchema, output: sectionWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  sectionArchive: { method: 'POST', path: '/api/v1/sections/:id/archive', contract: { input: emptyProjectInputSchema, output: sectionWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  currentMe: { method: 'GET', path: '/api/v1/me', contract: {
    output: currentMeSchema, response: 'envelope',
    errors: ['unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'],
  } },
  workspace: { method: 'GET', path: '/api/v1/workspaces/current', contract: {
    output: workspaceWireSchema, response: 'envelope',
    errors: ['unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'],
  } },
  workspaceUpdate: { method: 'PATCH', path: '/api/v1/workspaces/current', contract: {
    input: workspaceUpdateSchema, output: workspaceWriteOutputSchema, query: writeQuerySchema, response: 'envelope',
    errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused', 'conflict'],
  } },
  health: { method: 'GET', path: '/api/health' },
  healthLive: { method: 'GET', path: '/api/health/live' },
  healthReady: { method: 'GET', path: '/api/health/ready' },
  config: { method: 'GET', path: '/api/config' },
  me: { method: 'GET', path: '/api/me' },
  tenants: { method: 'GET', path: '/api/tenants' },
  tenantsCreate: { method: 'POST', path: '/api/tenants' },
  todos: { method: 'GET', path: '/api/todos' },
  todosCreate: { method: 'POST', path: '/api/todos' },
  openapi: {
    method: 'GET', path: '/api/v1/openapi.json',
    contract: { output: openApiDocumentSchema, response: 'raw', errors: ['payload_too_large', 'internal'] },
  },
  taskUpdate: { method: 'PATCH', path: '/api/v1/tasks/:id', contract: { input: taskUpdateInputSchema, output: taskChangeWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'insufficient_scope', 'not_found', 'workspace_not_found', 'precondition_failed', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskComplete: { method: 'POST', path: '/api/v1/tasks/:id/complete', contract: { input: taskIntentInputSchema, output: taskChangeWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'insufficient_scope', 'not_found', 'workspace_not_found', 'precondition_failed', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskCancel: { method: 'POST', path: '/api/v1/tasks/:id/cancel', contract: { input: taskIntentInputSchema, output: taskChangeWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'insufficient_scope', 'not_found', 'workspace_not_found', 'precondition_failed', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskReopen: { method: 'POST', path: '/api/v1/tasks/:id/reopen', contract: { input: taskIntentInputSchema, output: taskChangeWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'insufficient_scope', 'not_found', 'workspace_not_found', 'precondition_failed', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskDelete: { method: 'DELETE', path: '/api/v1/tasks/:id', contract: { input: emptyProjectInputSchema, output: taskTrashWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'insufficient_scope', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskRestore: { method: 'POST', path: '/api/v1/tasks/:id/restore', contract: { input: emptyProjectInputSchema, output: taskTrashWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'insufficient_scope', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  tasksQuick: { method: 'POST', path: '/api/v1/tasks/quick', contract: { input: quickAddInputSchema, output: quickAddOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  tasksBulk: { method: 'POST', path: '/api/v1/tasks/bulk', contract: { input: taskBulkInputSchema, output: taskBulkWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'insufficient_scope', 'proposal_required', 'not_found', 'workspace_not_found', 'precondition_failed', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  trash: { method: 'GET', path: '/api/v1/trash', contract: { output: trashPageSchema, query: trashQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'] } },
  auditRevert: { method: 'POST', path: '/api/v1/audit/:id/revert', contract: { input: emptyProjectInputSchema, output: auditRevertWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskComments: { method: 'GET', path: '/api/v1/tasks/:id/comments', contract: { output: commentsPageSchema, query: pageQueryInputSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'payload_too_large', 'internal'] } },
  commentCreate: { method: 'POST', path: '/api/v1/tasks/:id/comments', contract: { input: newCommentSchema, output: commentWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  commentUpdate: { method: 'PATCH', path: '/api/v1/comments/:id', contract: { input: editCommentSchema, output: commentWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  commentDelete: { method: 'DELETE', path: '/api/v1/comments/:id', contract: { input: emptyProjectInputSchema, output: commentWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  commentRestore: { method: 'POST', path: '/api/v1/comments/:id/restore', contract: { input: emptyProjectInputSchema, output: commentWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskRelations: { method: 'GET', path: '/api/v1/tasks/:id/relations', contract: { output: taskRelationsOutputSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'payload_too_large', 'internal'] } },
  taskImportedAuditEvents: { method: 'POST', path: '/api/v1/tasks/:id/imported-audit-events', contract: { input: importedAuditInputSchema, output: importedAuditOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskRelationCreate: { method: 'POST', path: '/api/v1/tasks/:id/relations', contract: { input: taskRelationCreateInputSchema, output: taskRelationWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskRelationDelete: { method: 'DELETE', path: '/api/v1/tasks/:id/relations/:relationId', contract: { output: taskRelationWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  taskGet: { method: 'GET', path: '/api/v1/tasks/:id', contract: { output: taskGetOutputSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  labels: { method: 'GET', path: '/api/v1/labels', contract: { output: labelsListOutputSchema, query: pageQueryInputSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  labelGet: { method: 'GET', path: '/api/v1/labels/:id', contract: { output: labelWireSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  labelCreate: { method: 'POST', path: '/api/v1/labels', contract: { output: labelWriteOutputSchema, input: newLabelSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  labelUpdate: { method: 'PATCH', path: '/api/v1/labels/:id', contract: { output: labelWriteOutputSchema, input: labelUpdateSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  labelRestore: { method: 'POST', path: '/api/v1/labels/:id/restore', contract: { output: labelWriteOutputSchema, input: emptyProjectInputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  labelDelete: { method: 'DELETE', path: '/api/v1/labels/:id', contract: { output: labelWriteOutputSchema, input: emptyProjectInputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  epics: { method: 'GET', path: '/api/v1/epics', contract: { output: epicsListOutputSchema, query: epicListQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'] } },
  epicGet: { method: 'GET', path: '/api/v1/epics/:id', contract: { output: epicWireSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'] } },
  epicBatch: { method: 'POST', path: '/api/v1/epics/batch', contract: { input: epicBatchInputSchema, output: epicBatchOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  epicCreate: { method: 'POST', path: '/api/v1/epics', contract: { input: epicCreateInputSchema, output: epicWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  epicUpdate: { method: 'PATCH', path: '/api/v1/epics/:id', contract: { input: epicUpdateInputSchema, output: epicWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  epicDelete: { method: 'DELETE', path: '/api/v1/epics/:id', contract: { input: emptyProjectInputSchema, output: epicWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  epicStart: { method: 'POST', path: '/api/v1/epics/:id/start', contract: { input: emptyProjectInputSchema, output: epicWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  epicComplete: { method: 'POST', path: '/api/v1/epics/:id/complete', contract: { input: epicCloseInputSchema, output: epicWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  epicCancel: { method: 'POST', path: '/api/v1/epics/:id/cancel', contract: { input: epicCloseInputSchema, output: epicWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  epicReopen: { method: 'POST', path: '/api/v1/epics/:id/reopen', contract: { input: emptyProjectInputSchema, output: epicWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  epicRestore: { method: 'POST', path: '/api/v1/epics/:id/restore', contract: { input: emptyProjectInputSchema, output: epicWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'proposal_required', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  tasks: {
    method: 'GET', path: '/api/v1/tasks',
    contract: {
      output: tasksListOutputSchema, query: tasksFilterSchema, response: 'envelope',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'],
    },
  },
  audit: {
    method: 'GET', path: '/api/v1/audit',
    contract: {
      output: auditPageSchema, query: auditQuerySchema, response: 'envelope',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'],
    },
  },
  workLogs: { method: 'GET', path: '/api/v1/worklogs', contract: { output: workLogsPageSchema, query: workLogsQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'payload_too_large', 'internal'] } },
  workLogGet: { method: 'GET', path: '/api/v1/worklogs/:id', contract: { output: workLogDetailSchema, query: workLogGetQuerySchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'payload_too_large', 'internal'] } },
  workLogUpsert: { method: 'PUT', path: '/api/v1/worklogs/by-session/:agentKind/:id', contract: { input: workLogUpsertInputSchema, output: workLogWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  workLogUpdate: { method: 'PATCH', path: '/api/v1/worklogs/:id', contract: { input: workLogUpdateInputSchema, output: workLogWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  workLogLinkTask: { method: 'PUT', path: '/api/v1/worklogs/:id/tasks/:taskId', contract: { input: workLogLinkTaskInputSchema, output: workLogLinkOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  workLogEvent: { method: 'POST', path: '/api/v1/worklogs/:id/events', contract: { input: workLogEventInputSchema, output: workLogEventOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  workLogRoute: { method: 'POST', path: '/api/v1/worklogs/:id/route', contract: { input: workLogRouteInputSchema, output: workLogWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  workLogLinkThread: { method: 'POST', path: '/api/v1/worklogs/:id/link-thread', contract: { input: workLogLinkThreadInputSchema, output: workLogWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  t3HostMappings: { method: 'GET', path: '/api/v1/t3-host-mappings', contract: { output: t3HostMappingsSchema, response: 'envelope', errors: ['unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal'] } },
  t3HostMappingPut: { method: 'PUT', path: '/api/v1/t3-host-mappings/:id', contract: { input: t3HostMappingPutInputSchema, output: t3HostMappingWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  t3HostMappingDelete: { method: 'DELETE', path: '/api/v1/t3-host-mappings/:id', contract: { input: emptyT3HostMappingInputSchema, output: t3HostMappingWriteOutputSchema, query: writeQuerySchema, response: 'envelope', errors: ['precondition_failed', 'validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused'] } },
  tokens: { method: 'GET', path: '/api/v1/tokens', contract: { output: apiTokensListSchema, response: 'envelope', errors: ['unauthorized', 'forbidden', 'workspace_not_found', 'unavailable', 'payload_too_large', 'internal'] } },
  tokenCreate: { method: 'POST', path: '/api/v1/tokens', contract: { input: apiTokenCreateInputSchema, output: apiTokenIssuedSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'recent_auth_required', 'not_found', 'workspace_not_found', 'unavailable', 'payload_too_large', 'internal'] } },
  tokenSelfIssue: { method: 'POST', path: '/api/v1/tokens/self-issue', contract: { input: apiTokenSelfIssueInputSchema, output: apiTokenIssuedSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'conflict', 'unavailable', 'payload_too_large', 'internal'] } },
  tokenRotate: { method: 'POST', path: '/api/v1/tokens/:id/rotate', contract: { input: apiTokenRotateInputSchema, output: apiTokenIssuedSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'recent_auth_required', 'not_found', 'workspace_not_found', 'conflict', 'unavailable', 'payload_too_large', 'internal'] } },
  tokenRevoke: { method: 'POST', path: '/api/v1/tokens/:id/revoke', contract: { input: apiTokenRevokeInputSchema, output: apiTokenRevokedSchema, response: 'envelope', errors: ['validation', 'unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'unavailable', 'payload_too_large', 'internal'] } },
  oauthGrants: { method: 'GET', path: '/api/v1/oauth-grants', contract: { output: oauthGrantsListSchema, response: 'envelope', errors: ['unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'unavailable', 'payload_too_large', 'internal'] } },
  oauthGrantRevoke: { method: 'DELETE', path: '/api/v1/oauth-grants/:id', contract: { output: oauthGrantRevokedSchema, response: 'envelope', errors: ['unauthorized', 'forbidden', 'not_found', 'workspace_not_found', 'unavailable', 'payload_too_large', 'internal'] } },
  overview: {
    method: 'GET', path: '/api/v1/overview',
    contract: {
      output: overviewSchema, query: overviewQuerySchema, response: 'envelope',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'],
    },
  },
  portfolio: {
    method: 'GET', path: '/api/v1/portfolio',
    contract: {
      output: portfolioSchema, query: portfolioQuerySchema, response: 'envelope',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'],
    },
  },
  agentFeed: {
    method: 'GET', path: '/api/v1/agent-feed',
    contract: {
      output: agentFeedPageSchema, query: agentFeedQuerySchema, response: 'envelope',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'],
    },
  },
  changes: {
    method: 'GET', path: '/api/v1/changes',
    contract: {
      output: changesPageSchema, query: changesQuerySchema, response: 'envelope',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'cursor_expired', 'payload_too_large', 'internal', 'idempotency_in_progress'],
    },
  },
  syncSnapshot: {
    method: 'GET', path: '/api/v1/sync/snapshot',
    contract: {
      output: syncSnapshotSchema, response: 'envelope',
      errors: ['unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress'],
    },
  },
  tasksCreate: {
    method: 'POST', path: '/api/v1/tasks',
    contract: {
      input: taskCreateInputSchema, output: taskWriteOutputSchema, query: writeQuerySchema, response: 'envelope',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'payload_too_large', 'internal', 'idempotency_in_progress', 'idempotency_key_reused', 'conflict', 'not_found'],
    },
  },
  cards: { method: 'GET', path: '/api/cards' },
  cardsCreate: { method: 'POST', path: '/api/cards' },
  cardsMove: { method: 'POST', path: '/api/cards/move' },
  members: { method: 'GET', path: '/api/members' },
  membersEnsure: { method: 'POST', path: '/api/members' },
  membersUpdate: { method: 'POST', path: '/api/members/update' },
  membersRemove: { method: 'POST', path: '/api/members/remove' },
  membersExport: { method: 'GET', path: '/api/members/export' },
  staff: { method: 'GET', path: '/api/staff' },
  staffGrant: { method: 'POST', path: '/api/staff' },
  staffRevoke: { method: 'POST', path: '/api/staff/revoke' },
  domains: { method: 'GET', path: '/api/domains' },
  domainsAdd: { method: 'POST', path: '/api/domains' },
  domainsCheck: { method: 'POST', path: '/api/domains/check' },
  domainsRemove: { method: 'POST', path: '/api/domains/remove' },
} as const;

export const STREAM_API_ROUTES = {
  eventsStream: {
    method: 'GET', path: '/api/v1/events/stream',
    contract: {
      output: liveEventSchema, query: eventsStreamQuerySchema, response: 'event-stream',
      errors: ['validation', 'unauthorized', 'forbidden', 'workspace_not_found', 'rate_limited', 'unavailable', 'internal'],
    },
  },
} as const;

export type HttpMethod = (typeof API_ROUTES)[keyof typeof API_ROUTES]['method'];
export type ReadMethod = Extract<HttpMethod, 'GET'>;
export type WriteMethod = Exclude<HttpMethod, ReadMethod>;

export const API_PATHS = {
  projects: API_ROUTES.projects.path,
  projectGet: API_ROUTES.projectGet.path,
  projectCreate: API_ROUTES.projectCreate.path,
  projectUpdate: API_ROUTES.projectUpdate.path,
  projectDelete: API_ROUTES.projectDelete.path,
  projectRestore: API_ROUTES.projectRestore.path,
  projectArchive: API_ROUTES.projectArchive.path,
  projectUnarchive: API_ROUTES.projectUnarchive.path,
  statuses: API_ROUTES.statuses.path,
  statusGet: API_ROUTES.statusGet.path,
  statusCreate: API_ROUTES.statusCreate.path,
  statusUpdate: API_ROUTES.statusUpdate.path,
  statusDelete: API_ROUTES.statusDelete.path,
  sections: API_ROUTES.sections.path,
  sectionGet: API_ROUTES.sectionGet.path,
  sectionCreate: API_ROUTES.sectionCreate.path,
  sectionUpdate: API_ROUTES.sectionUpdate.path,
  sectionDelete: API_ROUTES.sectionDelete.path,
  sectionArchive: API_ROUTES.sectionArchive.path,
  currentMe: API_ROUTES.currentMe.path,
  workspace: API_ROUTES.workspace.path,
  openapi: API_ROUTES.openapi.path,
  audit: API_ROUTES.audit.path,
  changes: API_ROUTES.changes.path,
  syncSnapshot: API_ROUTES.syncSnapshot.path,
  eventsStream: STREAM_API_ROUTES.eventsStream.path,
  health: API_ROUTES.health.path,
  healthLive: API_ROUTES.healthLive.path,
  healthReady: API_ROUTES.healthReady.path,
  config: API_ROUTES.config.path,
  me: API_ROUTES.me.path,
  tenants: API_ROUTES.tenants.path,
  todos: API_ROUTES.todos.path,
  taskUpdate: API_ROUTES.taskUpdate.path,
  taskComplete: API_ROUTES.taskComplete.path,
  taskCancel: API_ROUTES.taskCancel.path,
  taskReopen: API_ROUTES.taskReopen.path,
  taskGet: API_ROUTES.taskGet.path,
  taskComments: API_ROUTES.taskComments.path,
  commentCreate: API_ROUTES.commentCreate.path,
  commentUpdate: API_ROUTES.commentUpdate.path,
  commentDelete: API_ROUTES.commentDelete.path,
  commentRestore: API_ROUTES.commentRestore.path,
  taskRelations: API_ROUTES.taskRelations.path,
  taskImportedAuditEvents: API_ROUTES.taskImportedAuditEvents.path,
  taskRelationCreate: API_ROUTES.taskRelationCreate.path,
  taskRelationDelete: API_ROUTES.taskRelationDelete.path,
  labels: API_ROUTES.labels.path,
  labelGet: API_ROUTES.labelGet.path,
  labelCreate: API_ROUTES.labelCreate.path,
  labelUpdate: API_ROUTES.labelUpdate.path,
  labelDelete: API_ROUTES.labelDelete.path,
  labelRestore: API_ROUTES.labelRestore.path,
  epics: API_ROUTES.epics.path,
  epicGet: API_ROUTES.epicGet.path,
  epicCreate: API_ROUTES.epicCreate.path,
  epicBatch: API_ROUTES.epicBatch.path,
  epicUpdate: API_ROUTES.epicUpdate.path,
  epicDelete: API_ROUTES.epicDelete.path,
  epicStart: API_ROUTES.epicStart.path,
  epicComplete: API_ROUTES.epicComplete.path,
  epicCancel: API_ROUTES.epicCancel.path,
  epicReopen: API_ROUTES.epicReopen.path,
  epicRestore: API_ROUTES.epicRestore.path,
  workLogs: API_ROUTES.workLogs.path,
  workLogGet: API_ROUTES.workLogGet.path,
  workLogUpsert: API_ROUTES.workLogUpsert.path,
  workLogUpdate: API_ROUTES.workLogUpdate.path,
  workLogLinkTask: API_ROUTES.workLogLinkTask.path,
  workLogEvent: API_ROUTES.workLogEvent.path,
  workLogRoute: API_ROUTES.workLogRoute.path,
  workLogLinkThread: API_ROUTES.workLogLinkThread.path,
  t3HostMappings: API_ROUTES.t3HostMappings.path,
  t3HostMappingPut: API_ROUTES.t3HostMappingPut.path,
  t3HostMappingDelete: API_ROUTES.t3HostMappingDelete.path,
  tokens: API_ROUTES.tokens.path,
  tokenCreate: API_ROUTES.tokenCreate.path,
  tokenSelfIssue: API_ROUTES.tokenSelfIssue.path,
  tokenRotate: API_ROUTES.tokenRotate.path,
  tokenRevoke: API_ROUTES.tokenRevoke.path,
  oauthGrants: API_ROUTES.oauthGrants.path,
  oauthGrantRevoke: API_ROUTES.oauthGrantRevoke.path,
  agentFeed: API_ROUTES.agentFeed.path,
  taskDelete: API_ROUTES.taskDelete.path,
  taskRestore: API_ROUTES.taskRestore.path,
  tasksBulk: API_ROUTES.tasksBulk.path,
  tasksQuick: API_ROUTES.tasksQuick.path,
  trash: API_ROUTES.trash.path,
  auditRevert: API_ROUTES.auditRevert.path,
  tasks: API_ROUTES.tasks.path,
  cards: API_ROUTES.cards.path,
  cardsMove: API_ROUTES.cardsMove.path,
  members: API_ROUTES.members.path,
  membersUpdate: API_ROUTES.membersUpdate.path,
  membersRemove: API_ROUTES.membersRemove.path,
  membersExport: API_ROUTES.membersExport.path,
  staff: API_ROUTES.staff.path,
  staffRevoke: API_ROUTES.staffRevoke.path,
  domains: API_ROUTES.domains.path,
  domainsCheck: API_ROUTES.domainsCheck.path,
  domainsRemove: API_ROUTES.domainsRemove.path,
} as const;

/** Header used by non-browser clients (CLI, tests) to select the tenant. */
export const TENANT_HEADER = 'x-tenant';
