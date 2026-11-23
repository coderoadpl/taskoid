# taskoid — run state

Repo bootstrapped 2026-11-10 from the PRD topic (claude-tmp/taskoid-prd). Service integrity class: SIL-0 while there is no hosted production (private repo coderoadpl/taskoid until the owner opens it); the hosted plan becomes a separate SIL-3 system per PRD §13.6.

## Phases (PRD §20.2)
- [x] M0 Bootstrap from agentproofarch (US-001–005): copy `demo/` of chomamateusz/agentproofarch, rename, FOUNDATION.md, ADRs D1–D14, new ports (API 47100 → pick free random high ports, never 3000/8080/8000/5000/4200/5173/3001), `check` + `smoke` green, empty `task` resource through the `new:resource` path. Demo: `taskoid task add "Pierwsze zadanie" --json` returns `ok:true` on local Docker.
  - M0 progress (2026-11-18, thread on elitedesk-800-g5, session 5ed78474-fda7-4106-a596-6c67dbca9e9f): worktree `~/repositories/taskoid--wt-m0`, branch `feat/m0-bootstrap`; foundation fork from chomamateusz/agentproofarch at `19d31b1`. Workflow run `wf_46d11f3e-698` (U1 fork+rename+ports+native db:up → U2 workspace split → U3 ADRs → U4 task resource + demo → U5 CI). Resume with `resumeFromRunId`.
  - Dev ports (Taskoid, chosen 2026-11-18, checked free): API 46317, internal domain-check 46318, Vite web 46381, Postgres 46354, Mailpit SMTP 46325, Mailpit HTTP 46380, e2e harness 46390 (moved from 47990 on 2026-11-22). The foundation's 47100/47101/47180/47542/47925/47980/47990 are replaced everywhere.
  - Deviation from PRD §20.2 "local Docker": on elitedesk-800-g5 `db:up` runs a native rootless Postgres 16 (`@embedded-postgres/linux-x64@16.15.0-beta.19`, data `~/.local/share/taskoid-pg`, superuser taskoid/taskoid, scram-sha-256, port 46354) and a native Mailpit v1.21.8 (`~/.local/share/taskoid-mailpit/bin/mailpit`); the Docker Compose path is kept and proven by CI (`docker-smoke`).
  - M0 done locally (2026-11-19): fork (US-001), workspace split `packages/{domain,contract,client,auth-client,cli}` Apache + `server/`, `web/`, `ops/` AGPL (US-002), ports + native `db:up`/`db:down` (US-003), ADRs `docs/decisions/0001–0014` gated by `scripts/adr-lint.ts` (US-004), `task` resource via `new:resource` (migration 0009), CI `ci.yml` (check, smoke, e2e) + `selfhost.yml` (docker-smoke) (US-005). Locally green on 2026-11-22 after the review fixes: check (119 files, 1157 tests; coverage 87.18/91.49/86.3), test:integration (63), smoke, e2e (17/17). Not runnable here: quickstart:probe and docker-smoke (no Docker) — CI proves them. Demo `taskoid task add "Pierwsze zadanie" --json` → ok:true on the native dev stack.
  - PR review (2026-11-22): Opus finder 11 + gpt-6.1-sol finder 5 findings, all verified real; fixed in workflow `wf_6da72d5d-b71` (Opus fix wave, then a gpt-6.1-sol delta review of `73e681c..8684a25`). The delta review's 3 leftovers were fixed in the orchestrator thread: ESLint license boundary now also covers `.js` in packages, `DATABASE_URL` query-parameter credentials are redacted and `?host=`/`?port=` count for the native target check, and the web Tasks page pages forward/back over `nextCursor`. Tasks API is `/api/v1/tasks` with cursor pagination (`?cursor=&limit=`, default 50, max 200, `{items,nextCursor}`); `tasks` table uses a uuid PK and timestamptz `created_at` (migration `0009_tasks`); `pnpm dev` runs db:up + dev:server + dev:web.
  - Decided for the owner (revert phrase in quotes): CI staged at `.github/workflows-staged/` ("cofnij staged CI"); opaque base64url cursor over (created_at, id) ("cofnij kursor base64url"); CLI `task list` one page by default with `--cursor/--limit/--all` ("cofnij task list --all"); web Tasks page previous/next pager instead of infinite scroll until M2 ("cofnij pager zadań"); `scripts/dev.ts` outside coverage like `dev-stack.ts` ("cofnij wykluczenie dev.ts z coverage"); `pnpm dev` children in their own process groups, Vite shortcuts off ("cofnij detached w pnpm dev"); Mailpit pid trusted only when `/proc/<pid>/cmdline` argv[0] is the configured binary ("cofnij weryfikację /proc"); the page template JSDoc removal recorded in FOUNDATION.md ("cofnij usunięcie komentarza strony"); ADR-0009 edited in place while unmerged ("cofnij zmianę ADR-0009").
  - CI green on PR #1 at `2112b3e` (2026-11-22): check, smoke, e2e (run 45046507750) and docker-smoke (run 45046507771). The owner moved the CI files to `.github/workflows/` in `2112b3e` (owner choice 2026-11-22: the agent token gets no `workflow` scope, so CI files are changed only by the owner).
  - M0 merged 2026-11-22: PR #1 → `main` as merge commit `7e06616` (all four CI jobs green on `8bf356a`; owner gave the agent merge authority for this PR).
  - Still open from M0: owner ruleset with required checks check, smoke, e2e, docker-smoke — not possible today: the rulesets API answers 403 "Upgrade to GitHub Pro or make this repository public" (checked 2026-11-22), and the agent token has no admin rights. It needs GitHub Pro/Team or a public repo (owner decision); until then the four checks are a convention, not an enforced gate.
  - Deferred with reasons in FOUNDATION.md: visual/visual-report jobs + `config-regression/visual-approval.test.ts` (baselines still show the old brand; re-render via CI), ai-review, approve-visuals, visual-baselines, dr-acceptance (M1), codeql, scorecard, docs-*, lhci, post-deploy-smoke, tag-release; `packages/mcp` and `packages/fixtures` (no code until M1/M3); compose files into `ops/`.
  - Found for M1: PRD §8.1 rule 6 (ETag/If-Match) contradicts the foundation's "no ETag on the JSON API" and has no D-number — needs ADR-0015 before US-017. Upstream drizzle-kit 1.0.0-rc.4 did not work with drizzle-orm 0.45.2; pinned drizzle-kit 0.31.8. The `taskoid` bin loads tsx at runtime (dev only until the M1 single-file binary). PRD US-003/§20.2 text still names the old ports and Docker (owner text, not edited). The scaffolder still generates unprefixed `/api/<plural>` routes and unpaginated lists (contradicts ADR-0009; the M1 registry-wide v1 test will catch it). A `pnpm run check` run under host load ~25 failed on 3 vitest worker RPC timeouts with all tests passing (flake, filed as P1 https://github.com/coderoadpl/taskoid/issues/2). CLAUDE.md's "three spec files (9 tests)" e2e text is stale (17 tests run).
- [ ] M1 Core domain, API, CLI, migrations, backups (US-006–023) — started 2026-11-23 ("zacznij M1"), T3 thread `mcp:launch:8d5f95cc92eb92394b4cc164bf126baad418e9332381ee8308bd9d630fee45fc`, Claude session f47d7c73-6d05-4e1d-8fd2-c09cfa1d1de4, worktree `~/.t3/worktrees/taskoid/feat-m1-core-7bd1f024983358f1`. Plan: one story-sized PR to `main` per row, each green on its own, merged with a merge commit after review (Opus + gpt-6.2-sol finders; gpt-6.2-astra added for security/concurrency rows), then branch cleanup.
  - [ ] PR m1-01 `feat/m1-01-hygiene`: P1 flake #2 (async probes), scaffolder emits `/api/v1/<plural>` + cursor-paginated lists, registry-wide v1 path test (ADR-0009 M1), CLAUDE.md e2e count, ADR-0015 ETag/If-Match on the JSON API.
  - [ ] PR m1-02 US-006: public id codec (UUIDv7 + `<prefix>_<crockford32>`), error taxonomy of PRD §8.1, RFC 9457 problem details at the response seam, client/CLI parse it, smoke asserts the unauthorized problem with exit 3.
  - [ ] PR m1-03 US-020: OpenAPI 3.1 builder in `packages/contract`, committed `openapi.json`, drift check in `check` + config-regression probe, served at `/api/v1/openapi.json`, contract tests over the registry.
  - [ ] PR m1-04 write pipeline (US-016, US-018, dry-run core of US-023): ChangeSet plan/apply, `audit_events` with per-workspace `seq` (append-only), `idempotency_keys` + receipts, `?dryRun=true`, `POST /api/v1/audit/{id}/revert`; first adopter = task create. Security/concurrency review adds gpt-6.2-astra.
  - [ ] PR m1-05 US-007: workspace settings (timezone, weekStart, locale), actors, personal workspace + Inbox + human actor on sign-up, `GET /api/v1/me`, transliterated slugs (ADR-0008 M1).
  - [ ] PR m1-06 US-008/009/010: projects (key, depth ≤ 3, archive, soft delete, agent → `proposal_required`), statuses with categories + default set, sections.
  - [ ] PR m1-07 US-011/015: full task model (refs `KEY-n`, DateSpec, priority, labels), labels CRUD.
  - [ ] PR m1-08 US-012/013/014/017: single-call PATCH, transition table + complete/reopen/cancel, fractional ordering (`task_orders`), subtasks + `open_subtasks`/cascade, ETag/If-Match. Concurrency review adds gpt-6.2-astra.
  - [ ] PR m1-09 US-019/023: trash + restore + purge job on `JobsPort` (ADR-0011 M1), soft-delete probe (ADR-0005 M1), `POST /api/v1/tasks/bulk` (atomic / partial / dryRun).
  - [ ] PR m1-10 US-021: CLI core command golden tests (exit codes 0, 2, 3, 4, 5, 6), single-file binary measured (NFR-6).
  - [ ] PR m1-11 US-022 + M1 demo: encrypted backup + verified restore, `dr-acceptance` (staged CI), timed drill < 30 min, demo script (create, move, complete, revert via CLI; restore into a fresh stack). Security review adds gpt-6.2-astra.
  - Decided for the owner (M1): implementation units of design-bearing PRs run on gpt-6-astra @high instead of Opus because the Claude weekly bar read 77 % used on 2026-11-23 (reset 2026-11-29) while GPT read 10 %; Opus stays the Claude-side review finder ("cofnij Astra jako implementer M1"). New Taskoid tables keep the foundation's `tenants` table and a `tenant_id` column; the API and UI say workspace / `workspaceId` (PRD §6: renamed in the UI only) ("cofnij tenant_id w schemacie").
- [ ] M2 Web shell, list, board, task detail, live updates, Overview (US-024–031, US-083)
- [ ] M3 WorkLog, hooks, `.taskoid.json`, MCP stdio + remote, Claude Code/Codex/T3, importer, attachments
- [ ] M4 Tokens, scopes, device login, Plans, guardrails, sweep, sensitive, rate limits, webhooks
- [ ] M5 TQL, saved views, table, custom fields, calendar, sprints, recurrence, templates, export
- [ ] M6 macOS app (needs a Mac: mac-pro-m1) · M7 iOS app · M8 hosted beta

## Owner facts
- 2026-11-22: the agent token never gets the GitHub `workflow` scope, so nothing under `.github/workflows/` is pushed by an agent. Proposed CI goes to `.github/workflows-staged/`; the owner moves it into place on their machine from a fresh clone of the branch.
- 2026-11-22: the owner gave the agent full control to merge M1 PRs when the agent judges them OK (green CI + passed review, merge commit, then cleanup).
- A `main` ruleset is impossible on a private free-plan repo (rulesets API 403); the four checks check, smoke, e2e, docker-smoke are a convention the agent honors.

## Owner decisions (PRD §23)
Unanswered as of 2026-11-10; work proceeds on the ★ recommendations. Every ★ assumption used in code is listed here with its question number when it first matters.
- Q1 ★A: no product domain owned yet, so demo/test addresses use the reserved `.test` TLD (demo@taskoid.test) and docs links point at github.com/coderoadpl/taskoid (M0 rename).
- Q3 ★A (Fly FRA + Neon + R2): ADR-0002, ADR-0011, ADR-0012.
- Q4 ★A (one TS core, generated Swift client): ADR-0001, ADR-0003.
- Q6 ★A (AGPL-3.0-only server + web, Apache-2.0 packages, docs CC-BY-4.0): M0 US-002 license-split workspace, license-check gate, ADR-0010.
- Q12 ★A (agent destructive ops via Plan): ADR-0004, ADR-0005, ADR-0013.
- Q15 ★A (DCO, no CLA): ADR-0010.
- Q16 ★B (PAT default 90 days, self-host operator may raise to 365): ADR-0004, ADR-0014.

## Hosts
- Linux executor: elitedesk-800-g5 (HP). Known risk: silent hardware freezes 2026-10-25 and 2026-11-05; commit and push often.
- Apple builds: mac-pro-m1.
- Owner decision 2026-11-18: build and test the whole web product (M0–M5) on elitedesk-800-g5 first; the macOS and iOS apps start on mac-pro-m1 only after that.
- elitedesk-800-g5 (checked 2026-11-18): Node 24.22, pnpm 10.34, gh as chomamateusz-agent; no Docker and no passwordless sudo, so local Postgres runs rootless in user space and CI proves the Docker Compose path.

## survive-limits run
thread: mcp:launch:8d5f95cc92eb92394b4cc164bf126baad418e9332381ee8308bd9d630fee45fc (only a turn of this thread acts for the run)
stop boundary: 1 (before any launch, resume or pending step: survive-limits Stop check)
paused: yes
orchestrator family: claude
tasks active:
tasks deleted: scheduled-task:aac4b5a5-84bb-4f1b-9f75-9646a63951a5, scheduled-task:906be6c0-2fcd-409c-ab8a-7d376cee091c, scheduled-task:c99df0f5-8add-4630-8170-e6466ca5f85d, scheduled-task:e65aca4f-8fe5-4320-bf3c-94ed01ad3f30, scheduled-task:958ce5b4-2eea-4cff-a705-f4900ebc89b5, scheduled-task:6d7bb7b3-789e-4b5b-8a9f-364e3a5bf841, scheduled-task:c14aff64-d526-468c-b836-382718f5e096, scheduled-task:2cebd91c-f506-40cd-bf34-7d682baf16d2, scheduled-task:b70fdebe-62f9-48b8-927c-af7b8fb2ff91 (deleted 2026-11-23 on the owner's reboot notice: resume only when the owner or the launching thread says so)
stopped:
re-arm pending: no
pending step: [waiting for the owner] after the elitedesk-800-g5 reboot, on the owner's or launching thread's go: re-arm survive-limits (section 8), `pnpm run db:up`, then resume PR m1-01 with Workflow({scriptPath: <m1-01 script below>, resumeFromRunId: 'wf_7897e7cb-555', args: <same m1-01 args>}) — the implement unit had not finished and left no commits, so the resume reruns it from the start; then verify, push, open PR, CI, merge, and continue with m1-02
units:
- m1-01 | held (stopped on purpose for the host reboot, 2026-11-23) | model gpt-6-astra (impl) + opus/gpt-6.2-sol (review) | wf wf_7897e7cb-555 | script /home/chomamateusz-agent--dev/.claude/projects/-home-chomamateusz-agent--dev--t3-worktrees-taskoid-feat-m1-core-7bd1f024983358f1/f47d7c73-6d05-4e1d-8fd2-c09cfa1d1de4/workflows/scripts/taskoid-m1-story-pr-wf_7897e7cb-555.js | subagent node:provider:claudeAgent:native-item:task%3Awe8yyl3cg | position 58
