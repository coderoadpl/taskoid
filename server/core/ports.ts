import type { Actor, ProjectAccess, Comment, Epic, EpicProgressBucket, EpicState, Label, Inbox, Project, Section, Status, Workspace, WorkspaceUpdate, BoardId, Card, Member, Membership, Page, PageRequest, StaffMember, StaffRole, Tenant, TenantDomain, Task, TaskRelation, RelationTask, Todo, QuickAddDirectory } from '@taskoid/domain';

/**
 * Ports: interfaces the core depends on, implemented in `adapters/`.
 * The core never knows which database, auth provider or platform sits behind them.
 */

import type { AppliedWrite, PlannedWrite } from './write.js';
import type { JobRequest } from './jobs.js';
import type { AppError, AuditEvent, Result } from '@taskoid/domain';

export interface WorkLogAuditAccess {
  projectIds: readonly string[] | null;
  includeSensitive: boolean;
}

export interface AuditReadAccess {
  projectIds: readonly string[] | undefined;
  taskProjectIds: readonly string[] | undefined;
  commentProjectIds: readonly string[] | undefined;
  workLogs: WorkLogAuditAccess | null;
  includeSensitive: boolean;
}

export interface AuditRepository {
  list(tenantId: string, after: string, limit: number, access: AuditReadAccess): Promise<AuditEvent[]>;
  find(tenantId: string, id: string): Promise<AuditEvent | null>;
  latestFor(tenantId: string, entityId: string): Promise<string | null>;
  caused(tenantId: string, causeEventId: string, entityIds: readonly string[]): Promise<AuditEvent[]>;
}

export interface ChangeRecord {
  seq: string;
  entityType: string;
  entityId: string;
  action: string;
  at: string;
  actorId: string | null;
  actorKind: 'human' | 'agent' | null;
  requestId: string;
  /** The projects the change touched as of its sequence, a move's destination first; empty when none resolves. */
  projectIds: readonly string[];
  /** `all` when the entity links several projects and is readable only through every one of them. */
  projectMatch: 'any' | 'all';
  taskIds: readonly string[];
}

export interface ChangeFeed {
  head(tenantId: string): Promise<string>;
  replay(tenantId: string, after: string, limit: number, cutoff: string): Promise<{ head: string; expired: boolean; rows: ChangeRecord[] }>;
}

interface SyncSnapshotAccess {
  projectIds: readonly string[] | null;
  workspace: boolean;
  projects: boolean;
  statuses: boolean;
  sections: boolean;
  labels: boolean;
  tasks: boolean;
  epics: boolean;
  comments: boolean;
  sensitive: boolean;
}

export interface SyncSnapshotOverBudget {
  overBudget: { rows: number; bytes: number; maxRows: number; maxBytes: number };
}

export interface SyncSnapshotReader {
  read(tenantId: string, access: SyncSnapshotAccess): Promise<SyncSnapshotOverBudget | {
    seq: string;
    workspace: Workspace | null;
    projects: Project[];
    statuses: Status[];
    sections: Section[];
    labels: Label[];
    tasks: Task[];
    epics: Epic[];
    epicBuckets: (EpicProgressBucket & { epicId: string })[];
    comments: Comment[];
    taskRelations: TaskRelation[];
  }>;
}

export interface TrashItem {
  entityType: 'task' | 'project' | 'label' | 'epic' | 'comment';
  id: string;
  name: string;
  ref: string | null;
  projectId: string | null;
  deletedAt: string;
  deletedByActorId: string | null;
  version: number;
}

export interface TrashRepository {
  list(tenantId: string, page: { after: { deletedAt: string; id: string } | null; limit: number; entityType: TrashItem['entityType'] | undefined; commentProjectIds?: readonly string[] }): Promise<TrashItem[]>;
}

/**
 * A use-case that must enqueue together with a domain change puts the job on its
 * ChangeSet instead of calling this port, so the outbox row commits in the same
 * statement as the change (ADR-0011). Delivery is at-least-once: a job whose lease
 * expires mid-run is claimed again while the first run may still be going, so every
 * handler must be idempotent.
 */
export interface JobsPort {
  enqueue(job: JobRequest): Promise<void>;
  schedule(job: JobRequest & { runAt: string }): Promise<void>;
}

export interface MaintenancePort {
  purgeTrash(cutoffIso: string): Promise<{ tasks: number; projects: number; labels: number; epics: number; comments: number }>;
  purgeIdempotencyRecords(): Promise<void>;
  purgeExpiredOAuth(cutoff: { expiredBefore: string; grantsCreatedBefore: string }): Promise<{ grants: number; secrets: number }>;
}

export interface CommentRepository {
  listByTask(tenantId: string, taskId: string, projectId: string, page: PageRequest): Promise<Page<Comment>>;
}

export interface TaskRepository {
  relations(tenantId: string, taskIds: readonly string[], blockersOnly?: boolean): Promise<{ taskId: string; relation: TaskRelation; other: RelationTask }[]>;
  find(tenantId: string, key: { id: string } | { ref: string }): Promise<{ task: Task; labels: Label[] } | null>;
  listPageByTenant(tenantId: string, page: PageRequest & TaskListFilter): Promise<Page<Task>>;
  quickAddDirectory(tenantId: string): Promise<QuickAddDirectory>;
}
interface TaskListFilter {
  projectId?: string | undefined; statusId?: string | undefined; labelId?: string | undefined; epicId?: string | undefined; allowedProjectIds?: readonly string[];
  dueFrom?: string | undefined; dueTo?: string | undefined; deadlineFrom?: string | undefined; deadlineTo?: string | undefined; hasDue?: boolean | undefined; open?: boolean | undefined;
}

export interface EpicRepository {
  list(tenantId: string, page: { after: { rank: string; id: string } | null; limit: number; state: EpicState | undefined }): Promise<Epic[]>;
  find(tenantId: string, key: { id: string } | { refNumber: number }): Promise<Epic | null>;
  progress(tenantId: string, epicIds: readonly string[], projectIds: readonly string[] | null): Promise<(EpicProgressBucket & { epicId: string })[]>;
}

export interface TodoRepository {
  listByTenant(tenantId: string): Promise<Todo[]>;
  create(todo: Todo): Promise<void>;
}

/**
 * The end-customer roster, tenant-scoped. Every method requires `tenantId` (the
 * tenant-scoping rule), so a member id can never be read or mutated across
 * tenants. `deleteByTenantAndId` returns the number of rows removed so the
 * removal use-case can prove the cascade (and distinguish a real delete from a
 * no-op when the id belongs to another tenant).
 */
export interface MemberRepository {
  listByTenant(tenantId: string): Promise<Member[]>;
  findByEmail(tenantId: string, email: string): Promise<Member | null>;
  findByTenantAndId(tenantId: string, id: string): Promise<Member | null>;
  create(member: Member): Promise<void>;
  update(member: Member): Promise<void>;
  deleteByTenantAndId(tenantId: string, id: string): Promise<number>;
}

/**
 * A single card's new column + 0-based position, applied tenant-scoped.
 * `visited` is set only for the moving card (the one whose column changed), so
 * the reorder pass leaves every other card's history untouched.
 */
export interface CardPositionUpdate {
  id: string;
  column: string;
  position: number;
  visited?: readonly string[];
}

export interface CardRepository {
  listByTenant(tenantId: string, board: BoardId): Promise<Card[]>;
  create(card: Card): Promise<void>;
  updatePositions(
    tenantId: string,
    board: BoardId,
    updates: readonly CardPositionUpdate[],
  ): Promise<void>;
}

export interface TenantDomainRepository {
  /** Verified-only lookup by host — tenant resolution and the on-demand-TLS ask. */
  findByDomain(domain: string): Promise<TenantDomain | null>;
  listVerifiedDomains(): Promise<TenantDomain[]>;
  /** The tenant's attached domains (any verification state), for the settings roster. */
  listByTenant(tenantId: string): Promise<TenantDomain[]>;
  /** Global uniqueness check (a host attaches to at most one tenant), any state. */
  findAnyByDomain(domain: string): Promise<TenantDomain | null>;
  /** Tenant-scoped lookup (any verification state) for check/remove. */
  findByTenantAndDomain(tenantId: string, domain: string): Promise<TenantDomain | null>;
  add(input: {
    id: string;
    tenantId: string;
    domain: string;
    kind: TenantDomain['kind'];
    verified: boolean;
  }): Promise<TenantDomain>;
  /** Flip the verified flag after a provisioner check; null when the row is gone. */
  setVerified(tenantId: string, domain: string, verified: boolean): Promise<TenantDomain | null>;
  /** Tenant-scoped delete; the row count is the proof (0 = not this tenant's domain). */
  removeByTenantAndDomain(tenantId: string, domain: string): Promise<number>;
}

/** @public */
export type TenantLookup = { tenantId: string } | { tenantSlug: string };

export interface TenantRepository {
  findById(tenantId: string): Promise<Tenant | null>;
  findBySlug(slug: string): Promise<Tenant | null>;
  /**
   * MUST-ATOMIC (§Transactions): the tenant row and its founding owner grant are
   * created in ONE database round-trip (a single-statement CTE on both drivers),
   * so a tenant can never exist without an owner. Merging the two former inserts
   * into one port method makes the atomicity compiler-enforced — a use-case can
   * no longer half-do it by calling the tenant insert and skipping the grant.
   */
  createTenantWithOwner(input: {
    tenant: { id: string; slug: string; name: string; createdAt: string };
    ownerGrant: { id: string; userId: string; displayName?: string };
    plan: PlannedProvision;
  }): Promise<Result<Tenant, AppError>>;
  /** Offboarding: deletes the tenant row; every tenant-owned aggregate cascades. */
  deleteTenant(tenantId: string): Promise<void>;
}

export interface TenantAccessReader {
  listTenantCreationGrants(userId: string): Promise<Membership[]>;
  listTenantsForStaff(userId: string): Promise<Membership[]>;
  findStaffGrant(userId: string, lookup: TenantLookup): Promise<Membership | null>;
  findMember(userId: string, tenantId: string): Promise<Member | null>;
}

/** One raw `tenant_admins` grant, before the account join that yields email/name. */
export interface StaffGrant {
  id: string;
  userId: string;
  role: StaffRole;
}

/**
 * The tenant-staff roster aggregate (FR-8). Every method is tenant-scoped on
 * `tenant_admins` so a grant can never be read, minted or revoked across tenants.
 * `listByTenant` joins the global account for the human-readable email/name;
 * `grant` is insert-only (idempotency is decided in the use-case, which checks
 * `findGrant` first).
 */
export interface StaffRepository {
  listByTenant(tenantId: string): Promise<StaffMember[]>;
  findGrant(tenantId: string, userId: string): Promise<StaffGrant | null>;
  grant(input: { id: string; tenantId: string; userId: string; role: StaffRole }): Promise<void>;
  /**
   * MUST-ATOMIC (§Transactions): the last-owner lockout check and the delete as
   * ONE conditional statement. Deletes the grant UNLESS it is the tenant's last
   * owner; the owner count is taken under a row lock so two concurrent revokes of
   * different owners serialize and can never both pass, so the tenant can never
   * reach zero owners. Returns the grants removed (1 = revoked, 0 = refused as the
   * last owner, or no such grant). The count-based guard is the authoritative
   * enforcement; a use-case `findGrant` read only shapes the error taxonomy.
   */
  revokeLastOwnerSafe(tenantId: string, userId: string): Promise<number>;
}

/** One global account, resolved from the auth `user` table for an FR-8 grant. */
export interface DirectoryUser {
  userId: string;
  email: string;
  name: string;
}

/**
 * Read-only lookup into the global account directory (the auth `user` table). FR-8
 * grants admin access to a user who must ALREADY have an account — there are no
 * invitations (post-MVP) — so `grantAdmin` resolves the email here and returns
 * `not_found` when it has no account. Distinct from `AuthPort` (session → identity):
 * this is an unauthenticated-by-session, email → account directory read.
 */
export interface UserDirectory {
  findByEmail(email: string): Promise<DirectoryUser | null>;
}

/** Established authenticated session, before tenant resolution. */
export interface ApiTokenGrant {
  tokenId: string;
  tenantId: string;
  actor: Actor;
  scopes: readonly string[];
  projectAccess: ProjectAccess;
  audience?: 'api' | 'mcp';
}

export interface AuthenticatedUser {
  sessionId?: string;
  userId: string;
  email: string;
  name: string;
  emailVerified: boolean;
  authenticatedAt?: string;
  apiToken?: ApiTokenGrant;
}

export interface AuthPort {
  /** Returns the authenticated user for a request, or null when anonymous. */
  getAuthenticatedUser(requestHeaders: Headers, options?: { dryRun: boolean }): Promise<AuthenticatedUser | null>;
}

export interface MigrationStatus {
  state: 'current' | 'pending' | 'ahead' | 'unknown';
  applied: number;
  expected: number;
}

export interface HealthPort {
  sample?(): Promise<{ database: 'down' } | { database: 'up'; migrations: MigrationStatus }>;
  pingDatabase(): Promise<boolean>;
  migrationStatus(): Promise<MigrationStatus>;
}

type DnsRecordPurpose = 'ownership-verification' | 'pointing';

export interface RequiredDnsRecord {
  readonly type: string;
  readonly name: string;
  readonly value: string;
  readonly purpose: DnsRecordPurpose;
}

interface DomainProvision {
  readonly requiredDnsRecords: RequiredDnsRecord[];
}

/** Whether a tenant domain points at the deploy's public target, with a human detail. */
export interface DomainCheck {
  readonly resolved: boolean;
  readonly detail: string;
  readonly requiredDnsRecords: RequiredDnsRecord[];
}

/**
 * Provisioning + verification for tenant custom domains. Selected by
 * `DOMAIN_PROVISIONER` in the composition root, per deploy target:
 *   - `vercel` (Vercel target): `provision`/`remove` attach and detach the host
 *     on the Vercel project over the Domains API (each host gets its own HTTP-01
 *     certificate), and `check` reads the domain plus its config back.
 *   - `caddy` (self-host): `provision`/`remove` are no-ops — Caddy issues certs
 *     on demand via the `ask` endpoint — and `check` is a DNS lookup that the
 *     domain resolves to the configured target (`SELF_HOST_TARGET_CNAME`/`_IP`).
 *   - `noop` (dev/default): every method resolves without side effects.
 */
export interface DomainPort {
  provision(domain: string): Promise<DomainProvision>;
  check(domain: string): Promise<DomainCheck>;
  remove(domain: string): Promise<void>;
}

/**
 * One outbound email. `link` is the optional primary-action URL a transactional
 * mail carries (a magic link, a verification link); a transport embeds it in
 * `text`/`html` and otherwise ignores the field. Keeping the port at `sendMail`
 * makes the magic link ONE consumer of the seam, not the port's shape.
 *
 * @public
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  link?: string;
}

export interface EmailPort {
  sendMail(message: EmailMessage): Promise<void>;
}

export interface IdGenerator {
  nextId(): string;
}

export interface Clock {
  nowIso(): string;
}

/**
 * One backfill's durable progress (§Backfills). `cursor` is the opaque resume
 * token the backfill advances each batch; `processed` is the running total;
 * `done` latches true once every row has been handled, so a re-invocation
 * short-circuits. Persisted in `backfill_checkpoints`, one row per registry name.
 */
export interface BackfillCheckpoint {
  readonly name: string;
  readonly cursor: string | null;
  readonly processed: number;
  readonly done: boolean;
}

/** One batch's outcome: how many rows it handled and where the next batch resumes. */
export interface BatchOutcome {
  readonly processed: number;
  readonly nextCursor: string | null;
  readonly done: boolean;
}

/**
 * The backfill executor's substrate (§Backfills, DECIDE C4): checkpoint
 * persistence plus the data operations the registered backfills perform. Each
 * data op processes AT MOST `limit` rows from `cursor` and is idempotent, so a
 * cron-driven run can be replayed or resumed with no double effect.
 */
export interface BackfillPort {
  loadCheckpoint(name: string): Promise<BackfillCheckpoint | null>;
  saveCheckpoint(checkpoint: BackfillCheckpoint): Promise<void>;
  /**
   * Demo backfill: idempotently lowercases member emails one page at a time,
   * ordered by id. Re-running over already-normalised rows is a no-op re-stamp.
   */
  normalizeMemberEmails(cursor: string | null, limit: number): Promise<BatchOutcome>;
}

export type ProvisionRow = Workspace | Actor | Inbox | Status;

export interface PlannedProvision extends PlannedWrite<ProvisionRow> {
  managedDomain: string | null;
  personalUserId: string | null;
  ownerGrantId: string;
}

export interface WorkspaceRepository {
  applyHumanActor(plan: PlannedWrite<Actor>): Promise<Result<Actor, AppError>>;
  find(tenantId: string): Promise<Workspace | null>;
  findActor(tenantId: string, userId: string): Promise<Actor | null>;
  findInbox(tenantId: string): Promise<Inbox | null>;
  applyUpdate(plan: PlannedWrite<Workspace>, patch: WorkspaceUpdate, before: Workspace): Promise<Result<AppliedWrite, AppError>>;
  applyProvision(plan: PlannedProvision): Promise<Result<AppliedWrite, AppError>>;
}
