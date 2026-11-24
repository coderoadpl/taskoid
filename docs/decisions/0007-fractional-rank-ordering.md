# ADR-0007: Fractional rank keys instead of contiguous integer positions (D7)

Status: Accepted 2026-11-18, M0

Amends: the foundation's ordering model — a contiguous, 0-based integer
`position` per column, rewritten on every move, under last-write-wins —
[architecture.md §Data conventions](../foundation/architecture.md#data-conventions)
(the `cards` row shape in the invariant placement matrix and the concurrency
rule) and the index-clamping requirement in
[ADR-0005 §Decision](../foundation/decisions/0005-client-application-state.md#decision).

Divergence: D7 of [PRD §11.2](../PRD.md)

## Context and why

The foundation's boards order cards with integer positions and rewrite the
column on every move. That is fine at the demo's scale, with one human dragging
cards. Taskoid has several agents and a human reordering the same lists at once:

- a move rewrites every row after the insertion point, so two concurrent moves
  conflict on rows neither of them meant to touch, and last-write-wins loses one
  of them;
- every rewritten row is an audit event (ADR-0005) and a change-feed entry
  (ADR-0002), so one drag would flood the feed;
- a client index (`toIndex`) is only meaningful against the list the client saw,
  which is why ADR-0005 had to require clamping.

R07 recommends fractional keys with anchor-based moves
[R07 Recommendation C](../research/07-views-methodologies-and-filters.md).

## Decision

1. Order lives in `task_orders(orderingScopeId, taskId, rank)`, with `rank` as
   text under byte-order collation (`COLLATE "C"`) and unique per scope.
   Sections use the same key scheme.
2. Clients send anchors, never indices: `{before?: tsk_…, after?: tsk_…}`. The
   server computes the key with `generateKeyBetween` semantics.
3. The grouping change (status, section, project) and the new rank are written
   in one statement; a unique-key collision is retried with a fresh key.
4. A move touches one row, so it produces one audit event and one change.
5. Ranks are opaque to clients; no client does arithmetic on them.

## Consequences

- The demo `cards` aggregate keeps integer positions until the exemplar boards
  are retired; new Taskoid aggregates use ranks only.
- Keys grow when many inserts land in one gap; a rebalance job is a named
  follow-up if measured key length warrants it.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: no Taskoid ordering exists yet, and the demo boards keep their position checks. |
| M1 (US-013) | Domain property tests: a generated key sorts strictly between its anchors and is never equal to either. DB invariant per the foundation's placement matrix: a unique `(orderingScopeId, rank)` index and a `CHECK` on the rank alphabet. An integration test runs two concurrent moves into one gap and expects two distinct ranks. A contract test asserts that no move input accepts a numeric position or index. |

US-009–010 (m1-06): statuses and sections use base-62 keys without a library.
A key never ends in the alphabet's zero digit, so another key always exists
between valid bounds. Property testing covers 24,000 deterministic inserts and
very tightly spaced keys. Columns use `COLLATE "C"`, an alphabet CHECK and a
unique `(project_id, rank)` constraint for non-deleted rows. The cursor for these
collections carries rank and id; the project cursor carries creation time and
id. The same statement locks and compares the workspace catalog revision and
writes the entity, audit event, and receipt. A stale revision or rank collision
triggers replanning (up to four attempts), not a replay of the stale write.

Inserting at either end increments or decrements the variable-length integer
part; the fractional part is used for inserts between anchors. A test performs
10,000 inserts at each end, including from ranks written by earlier migrations.
Existing ranks are neither migrated nor reordered. SQL comparisons for the
project cursor truncate timestamps to milliseconds, matching serialization.

## US-013: Default task ordering (m1-08)

The default scope is the project: `tasks.rank` keeps its existing unique
`(project_id, rank)` index, `COLLATE "C"`, and alphabet CHECK. A separate
`task_orders` table is only needed when views introduce additional scopes.
PATCH writes grouping fields and rank in one UPSERT, in the same execution as
the audit event, receipt, and catalog revision. A rank or revision collision
triggers a fresh read and plan; the 128-attempt cap covers a burst of 50 moves.
A PostgreSQL test runs five clients concurrently, with ten moves each.

`position.before` means “place before the named task”; `position.after` means
“place after the named task.” Both anchors must belong to the target project.
Two concurrent moves into the same gap retain distinct ranks. The last
successful write determines the order for concurrent moves of the same task.

### Decisions

- Retain `tasks.rank` for project-scoped ordering.
- When moving a task to a different project without `statusId`, select the active
  default status in the same category, or the first active status in that
  category by rank. Reject the entire move if the category is missing. Clear the
  section unless `sectionId` is explicit. Subtasks keep their structure and
  change project, status by category, ref, and rank in one transaction.
- Moving a subtask without its parent requires explicit `parentId: null` or a new
  parent. The root has depth 0; four edges below it are allowed.
- Follow PRD §23, Q9 ★A: use six default statuses without changing project
  configuration in m1-08.

## Catalog position bounds correction (m1-08 review)

Statuses and sections now accept `position: {before?, after?}` with the same
semantics as tasks. The CLI maps `--before` and `--after` to that object. The
legacy top-level catalog fields keep their existing behavior: `before` is the
lower bound, and `after` is the upper bound. OpenAPI marks them deprecated;
they cannot be combined with `position`. Their internal names are `lower` and
`upper`. This moves the CLI to an unambiguous field without reversing the legacy
API semantics. An empty `position: {}` moves the item to the end. An empty PATCH
or empty label operator is rejected without a new version or audit event.

### Decisions

- Keep legacy API bounds compatible while migrating the CLI to `position`.
- Treat explicit empty `position` as the end of the list and reject empty label
  operators.
- Have `reopen` prefer `unstarted`, then a non-terminal default status, then the
  first active non-terminal status by rank.
- Allow `cascade` only when the parent actually transitions to Completed, per
  PRD §6.5.
