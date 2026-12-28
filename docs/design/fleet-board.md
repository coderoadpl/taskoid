# Fleet Board Design — Replacing `.claude/state.md` with Taskoid

Status: proposed design (no code changes in this PR). Product contract: [PRD](../PRD.md).
Related ADRs: [ADR-0002](../decisions/0002-sse-live-updates.md), [ADR-0003](../decisions/0003-offline-outboxes.md), [ADR-0004](../decisions/0004-scoped-api-tokens.md), [ADR-0006](../decisions/0006-idempotency-keys.md), [ADR-0015](../decisions/0015-etag-if-match-concurrency.md), [ADR-0018](../decisions/0018-epics.md), [ADR-0019](../decisions/0019-tailscale-single-owner.md).

## 1. Problem and current `.claude/state.md` taxonomy

Each repository in the fleet tracks operational state in a git-committed `.claude/state.md` plus per-story shards under `.claude/state/*.md`. In this repo alone, `.claude/state.md` has grown to ~59 KiB alongside ten 2–4.5 KiB shards, multiple agents edit it concurrently, and there is no cross-repo view.

| Entry kind | Writers | Readers | Target home |
|---|---|---|---|
| Repo header (integrity class, freeze) | Lead agent / owner | Every agent on start, owner | Git (`CLAUDE.md`) |
| Phases & milestone checklist | Orchestrator, worker agents | All agents, owner | Taskoid (`Epics` + `Tasks`) |
| Active PR/story work & follow-ups | Worker agents, reviewers | Orchestrator, next agents, owner | Taskoid (`Tasks` + `externalRefs`) |
| Items waiting for owner / blockers | Worker agents | Owner, agents avoiding re-work | Taskoid (`Tasks` + `question` comments / `Review` status) |
| Autonomous decisions + revert phrases | Worker agents (per PR/round) | Owner (to reverse), later agents | Taskoid (see gaps in §2) |
| Verification logs, test counts, artifacts | Worker agents, reviewers | Orchestrator, reviewers | Taskoid (`WorkLogs` + events + `Open thread`) |
| Owner facts / standing repo rules | Agents after owner ruling | Every agent (injected as rules) | **Git only** (`CLAUDE.md`) |
| Host / toolchain quirks | Agents after hitting quirks | Agents on that host | Git runbooks / skills |
| Orchestrator runtime loop state | Orchestrator loop | Orchestrator on resume | Local orchestrator state (not git, not Taskoid) |

## 2. Capability mapping against current Taskoid code

### What works today

- **Projects & repo routing**: `projectFieldsSchema` (`packages/domain/src/project.ts:7-13`, 32 KiB description, depth ≤ 3 at `:36`, `sensitivity: 'normal' | 'sensitive'`). `.taskoid.json` binds a repo to one project or a shared candidate list (`packages/domain/src/repo-config.ts:24-40`), resolved offline by `taskoid repo resolve` (`packages/cli/src/program.ts:2259`).
- **Epics (phases/milestones)**: `planned | active | completed | cancelled`, `startOn`/`targetOn`, automatic `epicProgress` over root tasks (`packages/domain/src/epic.ts:9-91`), surfaced in `GET /api/v1/overview` and Gantt `GET /api/v1/portfolio` (`packages/cli/src/program.ts:1948-1992`).
- **Tasks, statuses & relations**: Tasks carry `blocked`, `blockedReason` (280 chars), `priority`, `due`/`deadline`, subtasks, and up to 100 unique `(source, id)` `externalRefs` (`packages/domain/src/task.ts:15-40`, deduped on create in `server/core/usecases/tasks.ts:51-62,135-146`). Default statuses include `Review` (`packages/domain/src/status.ts:25-29`). Cycle-checked `blocks`/`blocked_by`/`relates_to`/`duplicate_of` relations (`packages/domain/src/task-relation.ts:7-48`) feed `Overview.blocked` (`server/adapters/db/overview-repository.ts:124-135`).
- **Comments**: `note | question | answer` up to 15,000 chars (`packages/domain/src/comment.ts:3-23`). Agent `question` comments and agent-moved `Review` tasks feed `Overview.needsDecision` (`packages/contract/src/overview.ts:24`).
- **WorkLogs & Open thread links**: Session state, `artifacts` (`pr | commit | branch | file | url`), 4 KiB `summary`, idempotent events via `sourceEventId` with 16 KiB JSON `data`, and `localSequence` monotonicity (`packages/domain/src/work-log.ts:4-110`, `server/core/usecases/work-logs.ts:378-380,547`). `deriveWorkLogOpen` resolves T3 Code URLs via `t3_host_mappings`, CLI resume argv, or copyable IDs (`packages/domain/src/work-log-open.ts:52-97`). Replaces unbounded verification logs in `state.md` and `.claude/state/*.md`.
- **Cross-repo views & audit**: `GET /api/v1/overview` aggregates projects, epics, `blocked`, `needsDecision`, `activeWorkLogs`, and `unroutedWorkLogs` (`packages/contract/src/overview.ts:15-36`); `GET /api/v1/agent-feed` merges WorkLogs and agent audit events (`packages/contract/src/agent-feed.ts:20-40`). `audit_events` is append-only with monotonic `seq` (`server/adapters/db/write-schema.ts:12-27`), readable by `owner`/`admin` (`packages/domain/src/authorization.ts:154`, `server/core/usecases/audit.ts:24-31`), with 7-day entity revert (`server/core/usecases/audit-revert.ts:23`).
- **Live stream, hooks & MCP**: `GET /api/v1/changes` polls by `seq` (`server/app/live-routes.ts:38-45`) and `GET /api/v1/events/stream` pushes SSE (`live-routes.ts:48-181`). Non-blocking hooks for Claude Code, Codex, and Antigravity enqueue WorkLog updates offline and always exit 0 (`packages/cli/src/program.ts:2402`, `packages/cli/src/hook-outbox.ts:14-243`). MCP runs over stdio (`taskoid mcp`) and `POST /mcp` (`server/app/mcp.ts:121-190`), renaming user-text fields to `untrusted*` within a 28,000-char budget (`packages/mcp/src/shape.ts:5-31`).

### Concrete gaps in current code

1. **`needsDecision` never clears on answer**: `question_candidates` in `server/adapters/db/overview-repository.ts:137-143` matches any open task with a non-deleted agent `question` comment and ignores subsequent `answer` comments. Only closing the task or deleting the question clears it.
2. **No project-scoped overview or session-start brief**: `GET /api/v1/overview` takes no `projectId` filter (`server/app/overview-route.ts:9-13`, `server/core/usecases/overview.ts:9`), and `taskoid overview` has no `--project` flag (`packages/cli/src/program.ts:1948-1952`). `SessionStart` hook output is capped at 12 lines × 240 chars (`packages/domain/src/hook.ts:19-21`) and prints only WorkLog id, route, and outbox count (`hook.ts:593-623`). MCP `get_context` (`packages/mcp/src/tools.ts:238-277`) loads workspace-wide projects/labels/epics plus only the 10 oldest-created open tasks (`server/adapters/db/tasks-repository.ts:66`) and omits `blocked`, `needsDecision`, and `activeWorkLogs`.
3. **No structured decision / revert-phrase record**: Comments have only `note | question | answer | system` (`packages/domain/src/comment.ts:3,12`), and `audit_events` reverts Taskoid field edits rather than code/design choices (`server/core/usecases/audit-revert.ts:25-394`). Autonomous decisions with revert phrases have no queryable type or resolved/reverted state.
4. **Epics have no home project**: `epicFieldsSchema` has no `projectId` (`packages/domain/src/epic.ts:15-19`), and `listEpics` cannot filter by project (`server/core/usecases/epics.ts:52-64`, `packages/mcp/src/tools.ts:518-522`).
5. **Query, CLI, and MCP surface gaps**:
   - `GET /api/v1/tasks` cannot filter by `blocked`, `externalRef`, or text query (`packages/contract/src/task.ts:20-25`); MCP `find_tasks` filters `title` client-side within one page (`packages/mcp/src/tools.ts:294-295`); `taskListItemSchema` omits `description` (`packages/contract/src/task.ts:32`); `GET /api/v1/tasks/:id` omits comments and linked WorkLogs (`server/core/usecases/tasks.ts:43-50`).
   - CLI `task list` omits `--open` (`packages/cli/src/program.ts:1284-1299`); `task add` omits `--description` and `--blocked` (`program.ts:1377-1384`); `project update` omits `--if-match` (`program.ts:1158-1163`); neither `taskoid changes` nor the ADR-0003 `taskoid sync` command is registered in `packages/cli/src/program.ts`.
   - MCP exposes 13 tools (`packages/mcp/src/tools.ts:593-596`): no `overview`, `portfolio`, `agent_feed`, `list_comments`, `upsert_worklog`/`get_worklog`, or task relations; `getWorkLog` caps returned events at 200 (`server/core/usecases/work-logs.ts:29`).
6. **Live stream & Tailscale asymmetry**: SSE `GET /api/v1/events/stream` returns 503 in `tailscale-single-owner` mode (`server/app/live-routes.ts:49`), requiring polling of `GET /api/v1/changes`.
7. **Content scanning only covers sensitive WorkLogs**: `detectSensitiveContent` (`packages/domain/src/sensitive-content.ts:83-104`) detects financial/Polish PII only (no credentials, tokens, or private IPs) and runs only on agent WorkLog writes in `sensitive` projects (`server/core/usecases/work-logs.ts:76-80`), never on tasks or comments.

## 3. Hard design constraints

### Concurrent writes from many agents

The write pipeline (`server/adapters/db/write-pipeline.ts:14-77`) enforces atomic CTE execution, per-key `pg_try_advisory_xact_lock` (`:28`), `request_hash` replay matching (`server/app/write-request.ts:38`, 24 h response replay + 31 d key retention in `server/drizzle/0010_chemical_wilson_fisk.sql:62-66`), and strong `ETag` / `If-Match` returning 412 `precondition_failed` with `details.current` (`server/core/usecases/task-update.ts:106-110`). Without `If-Match`, `PATCH` is field-level last-writer-wins ([ADR-0015](../decisions/0015-etag-if-match-concurrency.md)).

Rules for fleet writes:
- **Prefer append-only records over mutable blobs.** Never recreate `state.md` inside one task or project `description`. Session evidence goes to WorkLog events (deduped by `sourceEventId`); questions and decisions go to immutable comments (guarded by `Idempotency-Key`).
- **Require `If-Match` on shared mutable fields** (`task update`, `epic update`, `comment edit`) with read-merge-retry on 412. Wire `--if-match` on `project update` before any agent edits project descriptions.
- **Dedupe task creation via `externalRefs`** (e.g., `source: "github-pr"`, `id: "<org>/<repo>#<n>"`) so parallel agents converge on one task (`server/core/usecases/tasks.ts:51-62`).
- **Include actor/session entropy in `Idempotency-Key`.** While WorkLogs append `:actor:` to `principal` (`server/core/usecases/work-logs.ts:138`), task/comment writes in `tailscale-single-owner` mode share `principal = "user:<ownerId>"` (`server/app/write-request.ts:36`), so two agents reusing a naive key like `"pr-123"` would collide (`idempotency_key_reused`).

### Behaviour when Taskoid is down or unreachable

Hooks already degrade safely: `taskoid hook` writes to `$XDG_STATE_HOME/taskoid/outbox` (cap 1000 entries, exponential backoff to 5 min, per-WorkLog lock, exit 0 — `packages/cli/src/hook-outbox.ts:14-243`, `packages/cli/src/hook.ts:16-23,205-238`). `taskoid status` probes with a 2 s timeout and never fails offline (`packages/cli/src/diagnostics.ts:207-220`), and MCP `resilientFetch` returns 503 `unavailable` (`packages/mcp/src/fetch.ts:7-34`).

Non-hook CLI writes (`task add`, `comment add`) fail fast with no local queue (`packages/client/src/http.ts:154`, ADR-0003 §Decision 4). Degraded-mode contract:
- Session start never blocks on Taskoid; if unreachable (exit 8 / 503), the agent prints a one-line offline notice and continues from git + user prompt.
- Agents never fall back to editing `.claude/state.md` as a shadow write store. Pending task/decision updates are noted in the session summary or PR body with deterministic keys and replayed once `taskoid status` is ready (or flushed once `taskoid sync` / a general CLI outbox is added in a later slice).

### Session-start read shape and size budget

Instead of loading a 59 KiB rolling log, an agent reads one **project-scoped brief** at session start, budgeted at **≤ 4 KiB (~1k tokens)** (hard cap 8 KiB), scaling with *active* work rather than repo history:
1. Project header + active epics with `%` progress (≤ 10).
2. `needsDecision` (unanswered owner questions + agent reviews) and `blocked` tasks in this project (≤ 15).
3. Active/stalled WorkLogs in this project (≤ 10, showing agent, host, branch/title, last activity so parallel agents avoid collisions).
4. Top open tasks in this project ordered by started/review priority (≤ 15, titles + refs + status, no descriptions).

Full task descriptions, comment threads, closed WorkLogs, and audit history are fetched on demand (`task get`, `task comment list`, `worklog get`). All user/agent text returned to an LLM remains tagged/fenced as untrusted data (`packages/mcp/src/shape.ts:7-31`).

### What must stay in git (trust boundary)

**Git holds trusted instructions; Taskoid holds untrusted operational data.** Any entry that constrains agent behavior—`Owner facts` / standing repo rulings (merge authority, token-scope limits, check conventions, SIL class, freeze notices), architecture rules (`CLAUDE.md`), host build recipes, and `.taskoid.json`—must stay in git under PR review. An agent or prompt-injected tool must never be able to alter its own operating rules via the Taskoid API. Transient orchestrator loop state (quota-reset timers, subagent handles) stays local to the orchestrator runtime.

### Agent token permissions

In `better-auth` mode, mint one scoped `agent` PAT per `(host, agent-kind)` with 90-day expiry (`packages/domain/src/api-token.ts:29,88`, `server/core/usecases/api-tokens.ts:138-153`, `packages/cli/src/program.ts:803-813`). Server guards already return `proposal_required` for agent actors on project create/archive (`projects.ts:48-53`), task/epic/label/status/comment deletes (`task-trash.ts:16`, `epics.ts:145`, `comments.ts:93`), and bulk > 25 or cross-project bulk moves (`task-bulk.ts:109,138`), while `workspace:update`, `token:manage`, `project delete/sensitivity`, and `auditRevert` stay human-session-only (`authorization.ts:199-204`, `projects.ts:65`, `scopes.ts:62`).

- **Repo worker PAT** (`--project <REPO_KEY>` listed access): `profile:read`, `workspace:read`, `projects:read`, `tasks:read`, `tasks:create`, `tasks:update`, `tasks:complete`, `comments:read`, `comments:create`, `labels:read`, `epics:read`, `worklogs:read`, `worklogs:write`, `changes:read`. Excluded: all `*:delete`, `projects:create|update|archive`, `epics:write`, `sensitive:read`, `audit:read`, `import:run`, `export:run`.
- **Cross-repo orchestrator PAT** (`all_including_future` or explicit fleet project list): same plus `epics:write` and optional `audit:read`; still excludes `*:delete` and `sensitive:read`.
- **Tailscale caveat**: `tailscale-single-owner` (`server/app/tailscale-owner.ts:87-109`) authenticates tagged nodes as the owner without per-project or scope narrowing; migrating to scoped PATs is required once multiple repos/sensitivity tiers coexist on one instance.

### Sensitive entries

- Never store credentials, tokens, `.env` dumps, raw command environments, or private network addresses/IPs in Taskoid. Use short logical host labels only.
- Fleet repos run as `normal` projects so agents can collaborate without `sensitive:read`; consequently, `sensitive`-project redaction (`server/core/sensitive.ts:6-10`, `comments.ts:28,41`, `work-logs.ts:55`) and `detectSensitiveContent` (`work-logs.ts:78`) do **not** run on normal fleet boards. Extending a secret/IP denylist check to all task, comment, and WorkLog writes is a prerequisite before any public-repo cutover.

### Migrating without two sources of truth

Never dual-write `.claude/state.md` and Taskoid for the same entry kind. Cut over by category, one repo at a time:
1. **Prove reads first (Slice 1)**: `.claude/state.md` remains sole truth while agents verify Taskoid brief + question/answer flows against local or staging data.
2. **Split rules from run state**: Move standing `Owner facts` into `CLAUDE.md` (git-owned permanently); freeze `.claude/state/*.md` shards as read-only archive.
3. **Single-repo pilot cutover**: Import open phases, tasks, and owner-waiting items once; replace `.claude/state.md` with a 5-line pointer stub naming the Taskoid project key and `CLAUDE.md` so no agent appends to it. Reversibility: render open items back to Markdown and restore `.claude/state.md` in one commit.
4. **Fleet rollout**: Repeat repo-by-repo after a 2-week pilot; cross-repo `Overview` and `Portfolio` activate immediately across migrated repos.

## 4. Proposed first slice (one PR, zero migrations, reversible)

**Scope: Project-scoped session-start brief and working owner-question resolution.**
Delivers the read-side foundation for replacing `.claude/state.md` on local or staging data without touching production, `.claude/state.md`, or the database schema.

### User-visible behaviour

1. **Answering clears `needsDecision`**: Posting a human `comment` with `kind: 'answer'` after an agent `kind: 'question'` removes the task from `Overview.needsDecision` (`agentQuestion`); a newer agent `question` re-opens it.
2. **Project-scoped overview**: `GET /api/v1/overview?projectId=<prj_…>` (and `taskoid overview --project <KEY|prj_>`) filters projects, epics, `blocked`, `needsDecision`, and `activeWorkLogs` to one project (omitting `unroutedWorkLogs`), intersecting with token `projectAccess`.
3. **Bounded `taskoid brief` CLI command**: `taskoid brief [--project <KEY|prj_>] [--json]` resolves `.taskoid.json` automatically when `--project` is omitted, fetches the scoped overview plus up to 15 open tasks, prints a compact ≤ 4 KiB brief (epics, waiting-for-owner, blocked, active WorkLogs, top open tasks) with untrusted-data framing, and exits with standard code 8 (`unavailable`) when offline.
4. **MCP `get_context` overview summary**: Adds `'overview'` to `get_context`'s `include` parts (`packages/mcp/src/tools.ts:183,238`) so MCP agents receive scoped `blocked`, `needsDecision`, and `activeWorkLogs` on session start within the existing 28,000-char `untrusted*` budget.

### Files touched

- `packages/contract/src/overview.ts`, `packages/contract/src/routes.ts`, `packages/contract/openapi.json` (regenerated): add `overviewQuerySchema` (`projectId?: prj_…`).
- `server/core/overview-port.ts`, `server/core/usecases/overview.ts`, `server/app/overview-route.ts`: accept and authorize `projectId`, intersecting with `projectAccess` (404 when outside token scope).
- `server/adapters/db/overview-repository.ts`: pass scoped `projectId` into the existing `projectScope` CTE; update `question_candidates` so a newer human `answer` clears `agentQuestion`.
- `packages/client/src/http.ts`: accept optional `{ projectId }` in `overview()`.
- `packages/cli/src/program.ts`, `packages/cli/src/schema-command.ts`, `packages/cli/goldens/*`, `server/app/cli-goldens.integration.test.ts`: add `--project` to `overview` and add `taskoid brief`.
- `packages/mcp/src/tools.ts`, `packages/mcp/src/tool-access.ts`: add `'overview'` part to `get_context`.

### Tests and acceptance checks

- **Unit & integration tests**: `overview-repository` integration test proving `agentQuestion` appears on agent `question`, clears on newer human `answer`, and reappears on a later agent `question`; `overview` use-case + route tests for `?projectId=…`, listed-token isolation, and `sensitive` project exclusion; CLI unit + golden tests for `taskoid overview --project` and `taskoid brief` (normal, unmapped, offline exit 8); MCP unit test for `get_context` with `overview` part and `untrusted*` marking.
- **Gates**: `pnpm run check` (including OpenAPI drift, doc-lint, coverage floor), `pnpm run test:integration`, and `pnpm run smoke` all green on local dev Postgres; manual check of `taskoid brief` against seeded local or staging workspace (`<= 4 KiB` output).
- **Reversibility**: Pure additive read surface + bug fix with zero DB migrations; reverting the single PR leaves storage and existing clients untouched.

### Rejected alternatives

1. **Adding a new `decisions` / `project_notes` resource in Slice 1**: Rejected because it requires schema migrations, full 12-step resource wiring, and owner approval on decision lifecycle before proving basic board reads at session start.
2. **Dual-writing `.claude/state.md` and Taskoid via a sync hook**: Rejected because two mutable sources of truth silently diverge across concurrent agents and double token overhead instead of enabling a clean cutover.
3. **Injecting full board state inside the `SessionStart` hook**: Rejected because `SessionStart` is hard-capped at 12 lines × 240 chars (`packages/domain/src/hook.ts:19-21`) and must stay offline-first, whereas `taskoid brief` and MCP `get_context` deliver structured, bounded, on-demand context.

## 5. Open questions for the owner

1. **Decision / revert-phrase representation**: Should autonomous decisions with revert phrases become a new comment `kind: 'decision'` (with optional `revertPhrase` / `revertedAt` metadata) or a dedicated `Decision` resource, or start as a tagged comment convention until real dogfooding settles the schema?
2. **Auth mode for fleet rollout**: Should fleet agents talk to Taskoid via per-`(host, agent-kind)` scoped PATs (requiring `better-auth` + `TOKEN_PEPPERS`, enabling per-project isolation) or stay on `tailscale-single-owner` tagged nodes initially?
3. **First pilot repository & secret-linting bar**: Which single non-production repo should pilot the `.claude/state.md` cutover first, and must a secret/private-IP write guard land across `normal` projects before that pilot starts?
4. **Epics across repos vs per-repo**: Should epics gain an optional `projectId` (home project) so per-repo briefs and `list_epics` filter cleanly without relying on attached tasks?
