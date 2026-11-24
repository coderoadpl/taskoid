# ADR-0005: Soft delete for listed aggregates and an append-only audit log (D5)

Status: Accepted 2026-11-18, M0

Amends: the foundation rules "Hard delete is the default" and "OUT OF SCOPE —
audit trail" —
[architecture.md §Data lifecycle](../foundation/architecture.md#data-lifecycle).

Divergence: D5 of [PRD §11.2](../PRD.md) · Relies on: Q12 ★A

## Context and why

The foundation keeps the soft-deleting surface tiny because every query must
remember `deleted_at IS NULL`, and it defers an audit trail until a compliance
or contractual requirement appears. Taskoid's requirement is the product
itself. "Agent-proof" (PRD §1.3) means a misbehaving agent cannot cause damage
the human cannot see and undo:

- pain 14 in [R00](../research/00-owner-pain-points.md): changes and deletions
  by agents with no trace of who did them;
- P2: every write is attributed to an actor, and for agents to a token, host and
  session;
- the UI offers Undo for 10 s, the audit log offers revert for 7 days, and
  approved Plans offer "Undo all" (Q12 ★A routes destructive agent operations
  through Plans).

architecture.md itself says that a real audit need is "a new aggregate with its
own retention, not a telemetry setting", and that soft delete is legitimate for
an aggregate with a real trash requirement. Taskoid takes both doors the
foundation leaves open; what differs is the size of the surface.

## Decision

1. Six aggregates are soft-deleted: tasks, projects, comments, attachments,
   views and labels. Everything else is hard-deleted as the foundation
   prescribes.
2. Every query of a soft-deleted aggregate filters `deleted_at IS NULL`, and a
   partial unique index covers every natural key, exactly as the foundation
   requires. The trash keeps items 30 days, then a purge job (ADR-0011) removes
   them and their storage objects.
3. `AuditEvent` (PRD §6.16) is an append-only aggregate with a `seq` that is
   monotonic per workspace and doubles as the change-feed cursor (PRD §10.3).
   The audit row is written in the same atomic statement as the domain change,
   using the foundation's MUST-ATOMIC idiom, so no write exists without its
   event.
4. `POST /api/v1/audit/{id}/revert` restores `before` values within 7 days if
   the entity has not changed since; otherwise it returns 409 `conflict` with
   `reason: "stale_revert"`.

## Consequences

- Six aggregates is no longer "tiny", so review alone cannot carry the filter
  rule; Taskoid adds a probe (below) where the foundation relies on review.
- Audit volume grows with agent activity; retention and export follow PRD §14.4.
- Tenant offboarding stays one cascading delete: audit rows FK-chain to the
  workspace like every tenant-scoped table.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: the demo `todos` and `cards` stay hard-deleted. |
| M1 (US-019), m1-09 | `config-regression/soft-delete.test.ts`: every read of `tasks`, `projects` and `labels` in `server/adapters/db` states its liveness (`deleted_at IS NULL`, an explicit trash predicate or `isNull(<table>.deletedAt)`), and every natural-key unique index on them is partial on `deleted_at IS NULL`; both checks fail on planted violations. Comments, attachments and views have no repositories yet and join the probe's list when they land. `trash-revert-bulk.integration.test.ts`: `deleted task disappears from lists, appears in trash, restores with history intact`. |
| M1 (US-018), m1-04 | `write-pipeline.integration.test.ts`: `rejects UPDATE and direct DELETE but allows owning-tenant offboarding cascade`, `allocates gap-free workspace sequences under concurrent unrelated writes`, `rolls back the domain write and receipt when its audit insert fails`, `pages the authorized audit log on seq without leaking other tenants`. `audit.test.ts` proves authorize-first owner/admin reads. Task creation records session user, session, request id, declared source/host and optional key; actor/token/plan ids remain nullable until their milestones. |
| M1 (US-018), m1-09 | `trash-revert-bulk.integration.test.ts`: `revert of an unchanged entity restores it`, `revert of a changed entity returns conflict stale_revert`, `refuses events older than seven days with stale_revert`; `audit-revert.test.ts` covers create, delete and restore events of tasks, projects, labels, statuses and sections. |
| M4 | Audit reads are filtered by project access (PRD §9.4), covered by the NFR-32 suite. |

## m1-04 boundary

`GET /api/v1/audit` requires `audit:read` (owner/admin only), with an opaque
base-36 sequence cursor and a 200-event cap. Sequence values travel as decimal
strings, avoiding JavaScript bigint precision loss. `Taskoid-Source` is a closed
enum (default `api`); `Taskoid-Host` and `Idempotency-Key` are bounded to 255
visible ASCII characters. These declarations are attribution, not authorization.
The CLI sends its hostname and `cli`; the web client sends `web`.

The foundation MUST-ATOMIC list is extended in Taskoid by
`ProjectCatalog.apply`: a single statement writes domain rows, audit events and
the idempotency receipt. The probe reads the original foundation list unchanged
and separately enforces this Taskoid addition.

Audit entry ids are allocated through `IdGenerator` in the pure plan's inputs:
UUIDv7 in storage, `aud_` public ids on the wire. The audit paging integration
test decodes these ids and checks their UUID version. Page limits above 200 are
validation errors. `assigns contiguous sequences to three audit entries in one
atomic plan` covers multi-entry counter allocation. Append-only enforcement also
rejects `TRUNCATE` at statement level; the offboarding integration test checks
that guard alongside UPDATE, DELETE and the allowed tenant cascade.

US-007 ties `actor_id` to the human actor in the resolved identity and retains
`actor_user_id`. `WorkspaceRepository.applyUpdate` and `applyProvision` use
the same atomic pipeline; provisioning writes three events. The evidence and
backfill are described in [ADR-0016](0016-personal-workspace-provisioning.md).

## Tasks and labels (m1-07)

Deleting a label writes a tombstone and removes its id from live tasks in the
same plan. Each affected task gets its own event, a new version, and an update
actor from the principal. Renaming a label does not rewrite tasks: a single-task
read returns `task.labelIds` and the current definitions in `labels`. TQL remains
in scope for M5.

Deleting a status that is in use requires a `replacementStatusId` from the same
project. The plan updates the status and category of every live task, retains the
existing completion time if the terminal category is unchanged, and transfers
the default designation from the deleted status to its replacement. An audit
failure rolls back the entire write; an integration test forces this failure
while detaching a label.

### Decisions

- Include tasks and labels in the shared catalog plan so changes across entities
  have a single atomic write point.
- Return label definitions separately from the task's stored ids in a single-task
  read; the task list still omits descriptions.
- Keep M0 columns in migration 0017 and support legacy writes with a trigger that
  fills in Inbox, status, ref, and actor. The code-level reversal does not remove
  the data or the added columns.
- Keep the default status set from PRD §23, ★9A. When a default status in use is
  deleted, transfer the designation to the explicit replacement.
- Recompute ref prefixes for live tasks in the same plan as a project key change,
  without changing task numbers or ids. Reserve a deleted project's key while
  there are live tasks with that prefix, so reusing the key cannot cause a ref
  collision.

## Trash and revert (m1-09)

`DELETE /api/v1/tasks/{id|ref}` moves a task and its live subtasks to the trash in
one write. Each row receives a shared `deletion_id`, so
`POST /api/v1/tasks/{id}/restore` restores exactly that group. When restoring a
subtask whose parent is live, it restores only that subtask's subtree within the
group. Restore rejects with 409 `conflict` and `reason: "parent_trashed"`,
`"project_deleted"`, or `"not_trashed"`. `GET /api/v1/trash` lists tasks, projects,
and labels newest first, with the actor taken from the deletion event. An agent
attempting to delete a task receives 403 `proposal_required` (PRD §23, Q12 ★A).

`POST /api/v1/audit/{aud_id}/revert` compares the entity's current version with
the version produced by the event. Reverting a `create` event deletes the entity
(statuses and sections are hard-deleted); reverting a delete restores it;
reverting a restore deletes it again. Reverting other events restores the
`before` fields. A revert event uses `<encja>.revert` as its action, with the
entity name in place of the placeholder, and has a `reverted_event_id` column.
Only the event author or the workspace owner
(`audit:revert`) can revert an event. Hard-deleted statuses and sections are
restored from audit values, which have millisecond precision (`to_char … MS`);
restored timestamps lose their microseconds. The restored row's version is the
deletion version plus one and never repeats a version a client may have seen.
Reverting a hard delete succeeds only if that deletion is the latest audit
event for the row (`AuditRepository.latestFor`).

Reverting task fields checks the same invariants as a normal edit: the project,
status, and section must be live and not archived; the restored assignee must be
active; an external ref cannot belong to another task; and a parent with open
subtasks cannot be closed. Reverting a cross-project move moves the entire subtree
back and gives subtasks new refs. Reverting a bulk event that combines field
changes with deletion restores the task and its `before` values. The parent is
checked against the final state (the previous parent), so deleting the parent
that the bulk operation moved the task under does not block the revert. A bulk
event that moves a task or its subtree to another project and then deletes it
cannot be reverted: the response is 409 `conflict` with
`reason: "revert_unsupported"`. Reverting project creation fails if the project
has live subprojects. Reverting a `sensitivity` change requires a human session.
An agent cannot delete a status by reverting its creation (`proposal_required`).
Repeating the request with the same `Idempotency-Key` replays the stored response
even more than seven days after the event.

Purge (ADR-0011) hard-deletes tasks, labels, and projects that have been in the
trash for more than 30 days; audit events remain. A parent waits if a more
recently trashed child still has to wait. A project waits while any tasks or
subprojects fall outside the purge set.

### Decisions (m1-09)

- Keep a restored task's id. If its ref is taken or the project key changed,
  assign a new number under the current project key.
- When restoring a task, replace a deleted status with one in the same category
  (or the default), clear a deleted section, and omit deleted labels.
- Do not reattach a restored label to tasks; revert the corresponding task events
  to reattach it.
- Revert task deletion by restoring the entire deletion group, as required by the
  “Undo” toast. Revert task creation by deleting the task and its live subtasks.
- Keep a trashed task's external refs reserved through `task_external_refs`.
  `POST /tasks` and bulk `create` return 409 `conflict` with
  `reason: "external_ref_trashed"` instead of creating a duplicate. Purge frees
  the ref with the row.
- Reject a revert that combines a cross-project move and deletion of the same
  task or subtree with 409 `revert_unsupported`. Restore the task from the trash
  and move it separately.
- Lock the workspace row and increment `catalog_version` in the purge statement.
  A restore planned before the purge retries instead of recreating a purged row.
