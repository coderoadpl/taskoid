# ADR-0018: Epics are one flat, cross-project task grouping (D18, US-092)

Status: Accepted 2026-11-28, M2

Amends: the foundation's "Hard delete is the default" rule in
[architecture.md §Data lifecycle](../foundation/architecture.md#data-lifecycle):
epics become the seventh soft-deleted aggregate, with the same mandatory
`deleted_at IS NULL` filter and partial unique indexes.

Divergence: D18, additional to the D1–D14 register in [PRD §11.2](../PRD.md);
it extends the six-aggregate list of [ADR-0005](0005-soft-delete-and-audit-log.md).
Product scope: [PRD §6.18](../PRD.md#618-epic), FR-130, US-092.

## Context and why

The owner asked for "enterprise features, like epics". Taskoid already groups
work three ways, and none of them answers "how far is this outcome across
everything it touches":

- a **project** owns tasks, their status set, their refs and their access
  policy (PRD §6.2, §9.4), so one project cannot also hold work that lives in
  three repositories;
- a **section** is grouping inside one project and never status (pain 12);
- a **parent task** is limited to one project and depth 4, and completing it is
  blocked by open subtasks (FR-8), which is the wrong rule for an outcome that
  may be closed with descoped work left over;
- a **label** is cross-project but carries no state, owner, dates or progress.

A typical case: "Launch hosted beta" spans `TKD` (server), `WEB` (pricing page)
and `OPS` (backups). The owner wants one place that says 14 of 22 done, target
date 12 December, and lists what is still open per project.

## Decision

1. **Own entity, not a task type.** `Epic` is a workspace-scoped aggregate
   with public id prefix `epc` (added to `PUBLIC_ID_PREFIXES`). Modelling it as
   a task would break three task invariants at once: `projectId` is never null,
   `statusId` must belong to that project's status set, and `ref` is
   `PROJECTKEY-n`. A task-type flag would need exceptions in every one of those
   rules and in the subtask depth limit.
2. **Cross-project.** An epic belongs to the workspace, not to a project. Tasks
   from any project link to it; moving a task to another project keeps its epic.
   The projects an epic touches are derived from its tasks, never stored.
3. **Fields.** `id`, `workspaceId`, `ref`, `name` (1–120 code points, not
   unique), `description` (markdown ≤ 32 KiB), `state`, `ownerActorId?` (human
   or agent actor, default null), `startOn?` and `targetOn?` (local calendar
   dates `YYYY-MM-DD` in the workspace timezone, `targetOn ≥ startOn`), `color`
   (token, default `gray`), `rank` (fractional key, workspace-wide epic order,
   ADR-0007), server-set `startedAt?`, `completedAt?`, `cancelledAt?`,
   `createdByActorId`, `updatedByActorId`, `createdAt`, `updatedAt`,
   `deletedAt?` and `version`.
4. **Human ref `E-n`.** A per-workspace counter (`workspaces.next_epic_number`)
   gives `E-1`, `E-2`, …; the ref never changes because an epic never changes
   workspace. A single letter cannot collide with a project key (2–6 letters,
   PRD §6.1), so no key is reserved and no existing project is affected.
   `GET /epics/{id|ref}` and every CLI epic argument accept either form.
5. **State machine** (closed set, one transition table in `packages/domain`,
   like the task one in PRD §6.5):

   ```text
   planned --start--> active                         sets startedAt
   [planned|active] --complete--> completed          sets completedAt
   [planned|active] --cancel----> cancelled          sets cancelledAt
   [completed|cancelled] --reopen--> active if startedAt is set, else planned
   [any] --delete--> trashed --restore--> previous state | --purge(30d)--> gone
   ```

   The names follow the sprint lifecycle (`planned/active/completed/cancelled`,
   PRD §6.9), so "done" is `completed` everywhere. Completing or cancelling an
   epic never completes its tasks. With open linked tasks the call returns 409
   `conflict` with `details.reason: "open_epic_tasks"` and `details.openCount`
   unless the body sets `openTasks: "keep"` (they stay linked and show as open
   in a closed epic) or `openTasks: "detach"` (their subtrees are unlinked in
   the same statement and recorded as a detach group, decision 9). Both reasons
   are `details.reason` values of the existing `conflict` code, never new error
   codes.
   **Counted set and detached set.** The check counts the open live **root**
   tasks linked to the epic (status category neither completed nor cancelled),
   the roots progress counts as `notStarted` or `started` (decision 7);
   `details.openCount` is that number. `detach` works on whole live root
   subtrees, never on single tasks: for each counted root it clears `epicId`
   on the root and on every live task of its subtree, open or closed, so the
   subtree invariant of decision 6 holds. Completed and cancelled roots stay
   linked with their subtrees.
   **Authorization of the open-task check.** The transition itself needs
   `epic:write`. The count, `details.openCount` and the `dryRun` list cover
   only the counted roots the principal may read (PRD §9.4); `detach` unlinks
   a subtree only when the principal may update every task in it (a subtree
   lives in one project, PRD §6.3, so this is the root's update permission),
   and every other counted root stays linked with its subtree, as with
   `keep`. A `dryRun` lists every task the call would change, each subtree task
   included, and the readable roots it keeps. A token limited to some projects
   therefore never learns about, nor changes, tasks in the projects it cannot
   reach.
6. **Task link.** `task.epicId` is nullable; a task has at most one epic. It is
   writable only on a root task (`parentId` null): a subtask carries the epic of
   its root, and a write of `epicId` on a subtask returns 400 `validation`.
   Changing a root's epic rewrites the live subtree in the same statement, and
   reparenting a task under another root gives its subtree that root's epic
   (null when that root has none); a subtask promoted to a root keeps the epic
   it carried. Each affected task gets its own audit event and version, as
   label detaching does (ADR-0005, m1-07). An explicit `epicId` write needs a
   live epic in the same workspace; writing the id of a `completed` or
   `cancelled` epic returns 409 `conflict` with `details.reason:
   "epic_closed"`. Inheritance is not such a write: creating a subtask under,
   or reparenting a task under, a root whose epic is closed gives the subtree
   that epic, because the root stays a member (with `openTasks: "keep"`) and
   progress counts root tasks only. Unlinking is always allowed. `POST /tasks`,
   `PATCH /tasks/{id}` and the `POST /tasks/bulk` operations accept `epicId`.
   Setting it when creating a task needs only the create permission
   (`tasks:create`, which already covers every field set at creation);
   changing it on an existing task needs `tasks:update`; each bulk operation
   follows the rule of its own kind.
7. **Progress is a read model, never stored.** Epic reads (single and list)
   carry `progress {total, notStarted, started, completed, cancelled, percent,
   points}` over live **root** tasks linked to the epic, so a parent with five
   subtasks counts once. `percent = floor(100 × completed / (total − cancelled))`;
   cancelled work leaves the denominator, as in the sprint scope formula (PRD
   §7.4), and `percent` is null when the denominator is 0. `points` is
   `{total, completed, unestimated}` over root tasks in projects whose
   `estimateScheme` is `points`, or null when there are none; minutes and points
   are never summed together; `estimateScheme: minutes` projects stay outside
   `points`. Trashed tasks are excluded. Progress counts only
   tasks the principal may read (authorization is applied before aggregation,
   PRD §9.4), so a restricted token sees a smaller, never a leaked, total.
8. **Versions stay narrow.** `version` and the ETag of an epic cover its own
   fields. Linking, unlinking or completing a task bumps the task's version, not
   the epic's, so agents moving tasks never invalidate an editor's `If-Match`
   on the epic description. Following ADR-0015: single-epic reads and the
   persisted responses of create, `PATCH`, `DELETE` and the intent
   sub-resources carry a strong ETag; `PATCH`, `DELETE` and the intent
   sub-resources (start, complete, cancel, reopen, restore) accept `If-Match`,
   create does not (there is no version yet), and lists and `dryRun` responses
   carry no ETag. `Idempotency-Key` and `dryRun` apply to every epic write
   (ADR-0006, PRD §8.1 rule 11); a `dryRun` of `openTasks: "detach"` lists every
   task it would change (decision 5), and a `dryRun` of `restore` every task it
   would re-attach.
9. **Trash and detach groups.** `DELETE /epics/{id}` soft-deletes the epic and
   detaches every **live** task linked to it in one write. Trashed tasks keep
   their `epicId`: they are invisible and outside progress, and a task restore
   resolves the link (below). Detached task ids are stored in a table of their
   own, `epic_detachments (workspace_id, epic_id, group_id, task_id, link_seq)`,
   with one `group_id` per detaching write and one row per task whose `epicId`
   the write cleared, subtree tasks included; the same table records the group
   of a `complete` or `cancel` with `openTasks: "detach"`. The table never
   reuses `tasks.deletion_id`, which stays the task trash group key of
   ADR-0005 (m1-09). `link_seq` is the `seq` of that task's detach event.
   Every task carries a server-set `tasks.epic_link_seq`, the `seq` of the
   last audit event that changed its `epicId` (an explicit write, a subtree
   rewrite, a reparent, a detach, a re-attach, or a task restore that changes
   it); it is never on the wire. The `epic.delete`, `epic.completed` and
   `epic.cancelled` events name their `group_id`; purging the epic deletes
   its groups, and `tasks.epic_id` references `epics` with `ON DELETE SET
   NULL`, so a trashed task that still points at a purged epic loses the
   link.
   **Re-attach rule** (used by `POST /epics/{id}/restore` and by the revert of
   a detaching close): it is decided per root subtree, never task by task. For
   each recorded task that is now a live root with `epicId` null and whose
   `epic_link_seq` still equals the recorded `link_seq` (no write has changed
   its link since the detach), the epic is set on the root and rewritten over
   its live subtree in the same statement; a recorded task that is now a
   subtask is skipped (it carries its root's epic), and so is one that is
   trashed or whose link changed in the meantime, even when a later write
   unlinked it again. Each detach and re-attach is a `task.update` event.
   **Task restore** (`planTaskRestore`) keeps the invariant: every restored
   subtask takes the epic of its live root at restore time, and a restored root
   keeps its stored `epicId` only while that epic is live (any state), otherwise
   it is cleared in the same restore event.
   `GET /trash?entityType=epic` lists trashed epics; the purge job removes them
   after 30 days.
   **Authorization of detach and re-attach.** Beside
   `epic:write`, `DELETE` needs update permission on every live task linked to
   the epic, and `restore` and the revert of a detaching close need it on
   every task the re-attach rule would change: the live subtree of each root
   it would re-attach, computed at call time (after a delete no live task is
   linked, so the tasks still linked are never the measure). When the
   principal lacks it on any of them the call returns 403 `forbidden`, writes
   nothing and discloses no count. The revert checks the reverting principal
   and its current scope, never the scope of the original close. An agent
   actor deleting an epic gets 403 `proposal_required` (PRD §23, Q12 ★A),
   because the delete fans out across projects.
10. **Audit and undo.** Entity type `epic`; actions `epic.create`,
    `epic.update`, `epic.delete` and `epic.restore` follow the task names, and
    the transitions get their own `epic.started`, `epic.completed`,
    `epic.cancelled` and `epic.reopened` (a task transition stays a
    `task.update` event). Every write takes the next per-workspace `seq`.
    `POST /audit/{id}/revert` covers epic events under the existing
    stale-revert rule, checked on the epic's own version. Reverting
    `epic.delete` is the restore above. Reverting `epic.completed` or
    `epic.cancelled` (the Undo toast, PRD §6.17) reopens the epic and, when the
    event names a detach group, applies the re-attach rule to that group in the
    same write, authorized as in decision 9; tasks whose link changed since
    keep their current link, and the response lists the tasks it re-attached.
    **Cascade events are not reverted alone.** The per-task `task.update`
    events of a detach, a re-attach or a subtree rewrite (decision 6) belong to
    the write that caused them: every event of that write other than the
    epic's own event and the event of the root task the write targeted. Their
    revert returns 409 `conflict` with `details.reason: "revert_unsupported"`
    (the existing reason of ADR-0005) and `details.revertEventId`, the event
    that owns the operation (the epic event, or the same write's event on the
    targeted task whose subtree holds this task, found through the
    `requestId` the events of one write share); reverting that event undoes
    the operation as a whole. A task revert never writes `epicId` field by
    field: a reverted task that ends as a subtask takes its live root's epic,
    and a reverted root whose event changed `epicId` takes the event's
    `before` epic over its live subtree in the same write, under the rules of
    an explicit write (a trashed or purged epic gives `stale_revert`, a closed
    one `conflict` with `epic_closed`).
11. **API** (all under `/api/v1`): `GET /epics` (`?state=`, cursor),
    `POST /epics`, `GET /epics/{id|ref}`, `PATCH /epics/{id}` (fields plus
    `before`/`after` rank anchors), `DELETE /epics/{id}`,
    `POST /epics/{id}/start`, `/complete`, `/cancel`, `/reopen`, `/restore`,
    and `GET /tasks?epicId=epc_…`. Capabilities `epic:read` and `epic:write`
    (owner, admin, member, like labels); in M4 the scopes `epics:read` and
    `epics:write` join the `labels:*` row of PRD §9.3.
12. **CLI** (PRD §24.6): `epic list [--state] | get (show) | create (add) |
    update (edit) | start | complete (close) | cancel | reopen | delete |
    restore`, with `--open-tasks keep|detach` on `complete` and `cancel`;
    `task add --epic`, `task update --epic <id|ref|null>` (`null` clears it, as
    `--parent`, `--section` and `--assignee` already do), a new `edit` alias of
    `task update`, `task list --epic`, and `trash list --type epic`. Every
    command and alias gets a golden.
13. **TQL** (US-054, M5): fields `epic` (ref, id or name resolved to an id at
    save time, `epic IS EMPTY`) and `epic.state`. Until then `GET /tasks`
    filters by `epicId`.
14. **Web**: a sidebar entry **Epics** between Filters & Labels and Agents (PRD
    §16.2); an epics index grouped
    by state (active, planned, then collapsed completed and cancelled) with a
    progress bar and target-date chip per row; an epic page with header (ref,
    name, state, owner, dates), a segmented progress bar (completed, started,
    not started; cancelled shown as a count), the description and the linked
    root tasks grouped by status category with their project chip; an epic chip
    on list rows, board cards and the task-detail metadata grid with a picker.
    A target date in the past on a non-terminal epic is red, within 7 days
    amber. Board swimlanes and saved-view grouping by epic land with saved
    views (US-055, M5).

## Amendments (m2-03a, 2026-11-29)

The backend and CLI half of US-092 settled three edge cases the design review
left open (A–C), one the review of this half found (D), and fixed a few choices
the text above did not make precise.

- **A. Cascade events are marked at write time (decision 10).** A write cannot
  tell cascade-only events apart after the fact: a bulk write folds every op on
  one task into one event, so the same event of a subtask may carry a direct
  title change and an inherited `epicId`. Each cascade-only event therefore
  names its owner in `causeEventId` (column `audit_events.cause_event_id`, also
  on the audit wire): the epic's own event for a detach or re-attach, and the
  targeted task's event for a subtree rewrite, also when that targeted task is a
  subtask being reparented. An event of a task that any op of the write targeted
  directly carries no `causeEventId` and reverts normally, with `epicId` taken
  from the tree, never field by field. Reverting an event with a `causeEventId`
  returns 409 `conflict` with `revert_unsupported` and
  `details.revertEventId: causeEventId`, before any stale check. When several
  ops of one bulk rewrite the same descendant, the last of them owns its event,
  because that op set the `epicId` the task ends with.
- **B. Re-attach is qualified per task over the whole subtree (decisions 9,
  10).** `tasks.epic_link_seq` is the audit `seq` of the event that last changed
  the task's `epicId` or its `parentId`, computed in the same statement as the
  change, so a task moved under an unlinked root counts as a link change even
  though its `epicId` stays null. A task restore that keeps the task's parent
  leaves `epic_link_seq` as it was: the epic it takes from its root, or the
  link it loses to a trashed epic, follows the invariant and is no link change
  (this narrows the list in decision 9). The exception covers the restore
  alone: when a bulk write folds a restore together with an op that changes
  the same task's `epicId` or `parentId` (directly or as the cascade of its
  root's change), the task's one stored row counts as a link change. So does
  the row of any task whose link one op of a bulk changes, even when a later op
  of the same bulk changes it back and the stored row ends with the link it
  started with: the bulk tells the storage so per row. Each
  `epic_detachments.link_seq` is the `seq` of that task's detach event. A
  recorded root is re-attached only when it is still a live, unlinked root with
  its recorded `link_seq` **and** no live task of its current subtree has an
  `epic_link_seq` above the group's detach `seq`. A subtask relinked elsewhere
  and back, or a task moved into the subtree since, keeps the whole subtree on
  its current link, so the subtask-inherits-root invariant holds. A task created
  later under an unlinked root has no `epic_link_seq` and does not block, and
  neither does a subtask trashed before the detach and restored since. A
  recorded subtask promoted to a root since the detach has a moved
  `epic_link_seq` and stays unlinked.
- **C. Restore and Undo respond only with what the caller may read (PRD §9.3,
  §9.4).** The `tasks` list of every epic write response and of an epic revert
  holds only the changed tasks the principal may read; a `dryRun` omits the
  changes of unreadable tasks and names each readable open root a detaching
  close keeps as a warning. Progress counts readable root tasks only. The
  per-task check combines the capability, the token scope (`tasks:read`,
  `tasks:update`) and the project access of the principal; until M4 tokens
  exist, sessions carry neither and see every project.
- **D. Roots in trashed projects (decisions 5, 7, 9).** Deleting a project does
  not trash its tasks, so a live task can sit in a trashed project. The counted
  set of decision 5 is exactly the set progress counts: live roots linked to the
  epic, in a live project, readable by the principal; a root in a trashed
  project is neither counted, nor in `openCount`, nor detached by `detach`, and
  it stays linked. `DELETE /epics/{id}` still detaches every live linked task,
  also in a trashed project, so a later project restore never brings back a
  task that points at a trashed epic; epic restore re-attaches it under the
  rule of decision 9.
- **Precise choices.** Epic writes return `{epic, tasks}`, the epic with its
  progress and the tasks the write changed; `GET /epics/{id|ref}` returns the
  epic. Every epic path accepts the id or the `E-n` ref. An invalid transition
  is `conflict` with `details.reason: "invalid_transition"`. `GET /epics` pages
  in rank order. `points.total` and `points.completed` leave cancelled roots out,
  as the percentage does. The revert of `epic.create` is a delete (an agent gets
  `proposal_required`), the revert of `epic.delete` is a restore, and the revert
  of `epic.completed` or `epic.cancelled` restores the earlier state fields and
  re-attaches the group the event names in its `detachGroupId` change. The purge
  job reports purged epics beside tasks, projects and labels. Any `epicId` in
  the body of a subtask create (`POST /tasks` or a bulk `create`), `null`
  included, is the subtask write of decision 6 and returns 400 `validation`;
  leaving the field out lets the subtask inherit its root's epic.

## Alternatives considered

- **Epic as a task type or a "parent task across projects"**: rejected by
  decision 1; it would also inherit the `open_subtasks` completion block.
- **Per-project epics**: rejected; the motivating case is work that spans
  repositories, and a per-project epic is already a parent task or a section.
- **Ref `EPC-n` or `EPIC-n`**: both are valid project keys, so a workspace that
  already has a project keyed `EPC` would get ambiguous refs, and reserving the
  key would need a migration check on existing data. `E-n` avoids both.
- **Subtasks with an independent epic**: a subtask in a different epic from its
  parent has no meaning and would double-count progress.
- **Keep task links when an epic is trashed**: restore would be free, but every
  task would then point at a hidden epic whose chip disappears without a version
  change, which breaks the ETag contract of ADR-0015. Detach plus re-attach on
  restore keeps every visible change versioned and audited.
- **Cascading completion to tasks**: rejected; it would complete work in
  projects the caller may not be allowed to touch and hide descoped work.

## Not portfolio management

PRD §5.4 keeps "portfolio management" a non-goal, and this ADR does not change
that. Epics are one flat level inside one workspace: no epic of epics, no
initiative or program layer, no roll-up of roll-ups, no capacity or resource
levelling, no dependency graph between epics, no Gantt critical path and no
budget fields. Portfolio management manages many teams' plans against each
other; an epic answers one question about one outcome for one owner.

## Relation to sprints and Plans

- **Sprints** (PRD §6.9, US-059–060, M5) answer *when*: a timebox with
  capacity. Epics answer *what outcome*. A task may be in one sprint and one
  epic at the same time; neither membership implies the other. Sprint reports
  may later break completed effort down by epic, reading the same task fields.
- **Plans** (PRD §6.16, US-047, M4) accept `entityType: "epic"` operations
  (`create`, `update`, `transition`, `delete`, `restore`) and task operations
  that set `epicId`. Creating and editing an epic is not destructive, so an
  agent with `epics:write` does it directly; deleting one goes through a Plan
  (decision 9).

## Enterprise features already planned

| Feature | PRD | Milestone |
|---|---|---|
| Append-only audit log with 7-day revert, backup and restore drill | US-018, US-022 | M1 (merged) |
| Scoped, expiring PATs; OAuth 2.1 with device login | US-043–046, US-053 | M4 |
| Plans: agent proposals, partial approval, approval binding | US-047, US-084 | M4 |
| Signed webhooks, per-token rate limits | US-052, US-051 | M4 |
| Sensitive projects with field encryption at rest | US-050 | M4 |
| Sprints with burndown and frozen velocity | US-059, US-060 | M5 |
| Custom fields and saved views over TQL | US-054–057 | M5 |

Pulled forward (one): **task relations, FR-16** (`blocks`, `blocked_by`,
`relates_to`, `duplicate_of`). FR-16 was in v1 scope but no user story
implemented it, so it landed in no milestone. Epics surface exactly the
cross-project ordering it solves ("the pricing page is blocked by the billing
API"); it needs only the M1 write pipeline, so it follows US-092 in M2 as its
own story, US-093, with its contract in PRD §6.19, without waiting for tokens,
TQL or sprints. Task relations are not an epic feature and need no divergence
of their own.

## Consequences

- Two new tables, `epics` (tenant cascade, partial unique index on
  `(workspace_id, ref_number) WHERE deleted_at IS NULL`) and
  `epic_detachments` (tenant and epic cascade, primary key
  `(group_id, task_id)`, a `link_seq` per row), a nullable `tasks.epic_id`
  (`ON DELETE SET NULL`) with an index on `(workspace_id, epic_id) WHERE
  deleted_at IS NULL`, a nullable `tasks.epic_link_seq`, and
  `workspaces.next_epic_number`; the migration is expand-only.
- The revert contract grows: `REVERTIBLE_ENTITY_TYPES` in `packages/contract`
  gains `epic`, and a task revert recomputes
  `epicId` from the tree (decision 10).
- The trash contract grows: `TRASH_ENTITY_TYPES` in `packages/contract` gains
  `epic`, the trash item id pattern gains the `epc` prefix, and
  `trash list --type` accepts `epic`.
- The soft-delete probe (`config-regression/soft-delete.test.ts`) adds `epics`
  to its list of aggregates.
- Progress costs one grouped aggregate per epic page; list reads compute it for
  the page in one query, never one query per epic.
- The resource walks the 12-step chain from the scaffolder
  (`pnpm run new:resource -- epic --prefix epc`).

## Enforcement

| Milestone | Enforcer |
|---|---|
| M2 hygiene | ADR lint requires this indexed ADR, its Status and its Amends link into the foundation. |
| M2 (US-092) | Domain tests: the epic transition table, `targetOn ≥ startOn`, and the progress function (root tasks only, cancelled outside the denominator, null percent on an empty denominator, points null without a points project). Contract tests: CRUD and intents with ETag (none on `dryRun`), stale `If-Match` → 412, replay with `Idempotent-Replayed: true`, `dryRun` writes nothing, `conflict` with `open_epic_tasks` and `epic_closed`, `epicId` on a subtask → `validation`, a detaching complete unlinks whole root subtrees (a closed subtask of an open root included) and its `dryRun` lists every one of those tasks, delete detaches live tasks and restore re-attaches per root subtree, a restored subtask takes its root's epic, Undo of a detaching complete re-attaches its group but skips a root relinked and unlinked since, restore and Undo return 403 when a subtree they would re-attach is outside the principal's update permission, the revert of a cascade task event returns `revert_unsupported` with `revertEventId`, one audit event per entity. The soft-delete probe covers `epics`. CLI goldens for every epic command and alias, `task add|update|list --epic`, the `task edit` alias and `trash list --type epic`. Playwright `epics.spec.ts`: create an epic, link tasks from two projects, complete one and see the progress bar and the board chip update. |
| M4 | The generated scope test covers `epics:read` and `epics:write`; progress counts, `openCount` and `detach` under a listed-project token exclude other projects; restore and the Undo of a detaching close under a listed-project token return 403 when a subtree they would re-attach lies in another project. |
| M5 | TQL corpus includes `epic` and `epic.state`; saved views group by epic. |
