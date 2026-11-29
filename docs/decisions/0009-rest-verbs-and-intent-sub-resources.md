# ADR-0009: REST verbs with intent sub-resources under `/api/v1` (D9)

Status: Accepted 2026-11-18, M0

Amends: the foundation's route shape — reads are `GET`, writes are `POST` to
verb-ish subpaths (`/api/cards/move`, `/api/members/update`) under an
unprefixed `/api/*` — as described by the CQRS partition in
[server-state.md §Descriptors](../foundation/server-state.md#descriptors) and
the "unprefixed `/api/*` is v1" rule in
[architecture.md §API versioning and contract evolution](../foundation/architecture.md#api-versioning-and-contract-evolution).

Divergence: D9 of [PRD §11.2](../PRD.md)

## Context and why

The foundation's `POST /api/<resource>/<verb>` style works for consumers
compiled from the same registry. Taskoid publishes an OpenAPI document
(ADR-0001) for consumers that are not: the generated Swift client, third-party
agents and MCP clients. For them, resource paths with HTTP verbs carry meaning
the document can describe: `PATCH` merges fields, `DELETE` soft-deletes
(ADR-0005), `If-Match` and `Idempotency-Key` (ADR-0006) apply per verb.

Some operations are not field edits. Completion is one transition (P4), and
approving a Plan is a decision with its own authorization. Those stay explicit
intents rather than hidden `PATCH` side effects.

Native and third-party clients are external consumers from day one, which is the
foundation's own trigger for URL versioning (ADR-0014 of the foundation; PRD
§8.1 rule 1).

## Decision

1. The base path is `/api/v1`. v1 is additive-only; a breaking change ships as
   `/api/v2` alongside v1 with at least 12 months of overlap and `Deprecation`/
   `Sunset` headers (NFR-31).
2. Resources are plural nouns with `camelCase` JSON; the methods are `GET`,
   `POST`, `PATCH`, `PUT` and `DELETE`.
3. A non-CRUD intent is a `POST` to a sub-resource from a closed list
   (`/tasks/{id}/complete`, `/reopen`, `/cancel`, `/restore`,
   `/projects/{id}/archive`, `/plans/{id}/decide`, …), as listed in PRD §8.2.
4. The CQRS partition stays: `GET` is a query; every other method is a command.
   The read/write brand the foundation derives from the HTTP method keeps
   working, because `PATCH`, `PUT` and `DELETE` are all writes.

## Consequences

- The demo routes (`/api/todos`, `/api/cards/move`, …) stay unprefixed in the
  foundation style until the demo aggregates are removed; new Taskoid routes
  exist only under `/api/v1`.
- The CLI keeps verb-shaped commands (`taskoid task complete`); only the HTTP
  surface changes.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | The first v1 routes, `GET` and `POST /api/v1/tasks`, ship with the `task` resource; the list follows the cursor grammar of [architecture.md §Data conventions](../foundation/architecture.md#data-conventions) (`?cursor=&limit=`, default 50, max 200, `{items, nextCursor}`). Contract tests pin both paths (`packages/contract/src/routes.test.ts`) and the shared page schema (`pagination.test.ts`); the registry-wide v1 path test is M1. |
| M1 (US-006, US-011) | A contract-registry test: a v1 path matches `/api/v1/<plural>[/{id}[/<sub-resource>]]` unless a closed exception below applies. It uses one of the five methods, and a `POST` to a sub-resource names an intent from the closed list unless it has an exact exception. The explicit closed GET-only non-collection list in `route-policy.test.ts` contains exactly `/api/v1/openapi.json` (US-020); later singleton routes, including `/api/v1/me`, must append to this list rather than weaken the plural-path grammar. The client read/write tags must match the methods. The OpenAPI drift check (ADR-0001) makes every shape change visible. |

US-006 uses the existing registry-wide policy tests in
`packages/contract/src/route-policy.test.ts`. The v1 task id is converted by
`packages/contract/src/task.ts`, while both the v1 and grandfathered routes
share the [ADR-0013 error contract](0013-rfc-9457-problem-details.md).

US-007 adds `GET /api/v1/me` and `GET /api/v1/workspaces/current` to the closed
singleton list. Only the latter also allows `PATCH`. The exception is recorded
as an exact path and method in `route-policy.test.ts`, without broadening the
collection grammar or the frozen legacy list.

US-008–010 (m1-06): statuses and sections are top-level collections,
`/api/v1/statuses?projectId=…` and `/api/v1/sections?projectId=…`. Creation takes
`projectId` in JSON. Reordering uses `PATCH /{id}` with `{before?, after?}`
anchors, without adding an intent, position, or index. `before` names the
predecessor (lower bound), and `after` names the successor (upper bound). On a
collision, the server reads the neighbors again. Archive a status with
`PATCH {archived: true}`. Per ADR-0005, project `DELETE` is a soft delete, while
`DELETE` physically removes status and section rows. Archiving retains the row.
Deletion, audit, and the receipt are atomic. `packages/contract/src/scopes.ts`
records scope names; token issuance and enforcement remain in M4. Deleting a
project or changing sensitivity already requires an active human session.

The CLI accepts `--parent-id none` and `--icon none` to explicitly clear nullable
fields. `--all` lists every page while preserving filters. `status update`
accepts `--archived` and `--no-archived`; omitting both leaves the archive state
unchanged.

### Decisions

- Set ordering anchors through PATCH and archive statuses through `archived`.
- Return a conflict rather than cascading when deleting a project with live
  subprojects. Move or delete those subprojects first.
- Disallow transferring an existing status to another project with the migration
  0016 trigger; the API provides no status transfer operation.

## Trash, revert, and bulk (m1-09)

`GET /api/v1/trash` joins the closed GET singleton list, and
`POST /api/v1/audit/{id}/revert` adds an exact method-and-path pair outside
the plural-path grammar (PRD §8.2 names the collection `audit`). Both lists
are maintained in `route-policy.test.ts` and may grow only through deliberate
additions; `restore`, `revert`, and `bulk` come from the existing closed intent
lists.

## Task relation deletion (US-093, m2-04)

Task relations are hard-deleted and addressed through a task, not through a
standalone collection. Only `DELETE /api/v1/tasks/{id}/relations/{relationId}`
may include one nested child id. The exact method and path are recorded in
`NESTED_V1_ITEM_ROUTES` in `route-policy.test.ts`; the grammar stays closed for
all other nested paths and methods.
