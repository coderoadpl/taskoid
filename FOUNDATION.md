# Foundation

Taskoid is built on the agentproofarch foundation and consumes it the way the
foundation prescribes ([docs/foundation/architecture.md](docs/foundation/architecture.md)
§Foundation evolution): a one-time copy of `demo/` with no inherited git history,
plus this file. Taskoid owns everything it copied; the paths listed under
"Foundation-owned paths" stay in sync with upstream on purpose.

| | |
|---|---|
| Upstream | <https://github.com/chomamateusz/agentproofarch> |
| Forked commit | [`19d31b1`](https://github.com/chomamateusz/agentproofarch/tree/19d31b1) (2026-08-05, "Merge pull request #130 from chomamateusz/chore/codeowners") |
| Fork date | 2026-11-18 |
| Upstream license | MIT, kept in [docs/foundation/LICENSE](docs/foundation/LICENSE) |

## Path mapping

| Upstream | Taskoid |
|---|---|
| `demo/core/domain/<path>` | `packages/domain/src/<path>` (`@taskoid/domain`) |
| `demo/core/contract/<path>` | `packages/contract/src/<path>` (`@taskoid/contract`) |
| `demo/core/client/<path>` | `packages/client/src/<path>` (`@taskoid/client`) |
| `demo/adapters/auth/client-adapter.ts` (+ test) | `packages/auth-client/src/index.ts` (+ `index.test.ts`, `@taskoid/auth-client`) |
| `demo/apps/cli/<path>` | `packages/cli/<path>` (`@taskoid/cli`, `taskoid` bin) |
| `demo/core/server/<path>` | `server/core/<path>` (`@taskoid/server`) |
| `demo/adapters/<path>` (the rest) | `server/adapters/<path>` |
| `demo/apps/server/src/<path>` | `server/app/<path>` |
| `demo/drizzle/<path>` | `server/drizzle/<path>` |
| `demo/apps/web/<path>` | `web/<path>` (`@taskoid/web`) |
| `demo/core/CLAUDE.md`, `demo/adapters/CLAUDE.md`, `demo/apps/CLAUDE.md` | `packages/CLAUDE.md`, `server/CLAUDE.md`, `web/CLAUDE.md` (rewritten per package) |
| `demo/<path>` (everything else) | `<path>` (repository root) |
| `demo/README.md` | not copied; its developer content lives in [docs/development.md](docs/development.md) |
| `docs/<path>` (except `docs/assets/`) | `docs/foundation/<path>` |
| `.gitignore` | `.gitignore` |
| `LICENSE` | `docs/foundation/LICENSE` |
| `.github/workflows/{ci,selfhost}.yml` | `.github/workflows/{ci,selfhost}.yml` (US-005; baseline jobs only) |
| `website/`, `README.md`, `CHANGELOG.md`, `SECURITY.md`, `.coderabbit.yaml`, `renovate.json` | not copied; Taskoid has its own `README.md` and `CHANGELOG.md` |

`docs/decisions/` is Taskoid's own ADR series; the foundation's ADR-0001..0014
live in `docs/foundation/decisions/`.

## Foundation-owned paths

The portable artifact (research 09 "How a new APP graduates"), at its Taskoid
location. Change these only to apply an upstream fix or a recorded Taskoid
divergence (PRD §11.2, [Taskoid ADRs](docs/decisions/README.md)), and say which in the commit.

- `eslint.config.js` and `eslint-plugin-agentproofarch/`
- `.dependency-cruiser.cjs`
- `tsconfig.json` strictness and `tsconfig.islands.json`
- `knip.jsonc`, `vitest.config.ts` coverage floors and projects
- `scripts/doc-lint.ts`, `scripts/link-lint.ts`, `scripts/migration-lint.ts`
- `scripts/smoke.ts`, `scripts/smoke-cli.ts`, `scripts/smoke-remote.ts`, `scripts/server-harness.ts`
- the `check`, `smoke` and `lock-lint` scripts in `package.json`, and the
  supply-chain policy in `pnpm-workspace.yaml` (`onlyBuiltDependencies`, `minimumReleaseAge`)
- `scripts/license-check.ts` and `scripts/license-policy.ts` (Taskoid's own,
  kept beside the foundation gates because `check` runs them)
- `config-regression/`
- `docs/foundation/` (read-only copies of the upstream docs)
- `.github/workflows/ci.yml` and `.github/workflows/selfhost.yml`

Everything else — `packages/*/src`, `packages/cli`, `server/`, `web/`, `e2e/`, `visual/`,
the remaining `scripts/`, themes, routes, CLI commands, per-app thresholds — is
Taskoid's to change freely. Leaving the foundation (a client importing
`core/server`, a framework inside `core/**`, dissolving `core/contract`,
throwing across a boundary instead of `Result`, re-enabling `any`/`as`, an
Apache package under `packages/` importing `server/` or `web/`) is not
a divergence but a fork of the architecture; it needs an owner decision.

## Changed on purpose at the fork

- **Rename rule.** Names that identify the product became Taskoid: package
  `taskoid` at `0.1.0` with a `taskoid` bin (then `apps/cli/bin/taskoid.js`,
  now `packages/cli/bin/taskoid.js` in `@taskoid/cli`), CLI
  program name, config dir `~/.config/taskoid`, CLI overrides
  `TASKOID_API_URL`/`TASKOID_TENANT` (were `APP_CLI_API_URL`/`APP_CLI_TENANT`),
  databases and users (`taskoid`, `taskoid_smoke`, `taskoid_e2e`, credentials
  `taskoid`/`taskoid`), compose projects (`taskoid-dev`, `taskoid`), OTEL service
  name `taskoid-server`, email subjects, UI brand strings, the demo account
  `demo@taskoid.test` / `demo-taskoid-1234`, the backup CronJob names and the
  docs/changelog links. Names that identify the foundation kept theirs:
  `eslint-plugin-agentproofarch` and its `agentproofarch/*` rule namespace, the
  foundation PRD and ADRs, upstream links, and the `__aparch_*` probe prefixes.
  Server env vars that are not product-named (`APP_BASE_URL`, `DATABASE_URL`, …)
  are unchanged.
- **Ports.** API 46317, internal domain-check 46318, Vite 46381, Postgres 46354,
  Mailpit SMTP 46325 and HTTP 46380 replace 47100, 47101, 47180, 47542, 47925
  and 47980, and the e2e harness moves from 47990 to 46390 (29390 since #68) so Taskoid and
  foundation e2e runs can share a host. The ephemeral smoke ports are
  unchanged.
- **Native `db:up`.** `scripts/dev-stack.ts` keeps the Docker Compose path
  (preflight included) when a daemon answers and otherwise starts a per-user
  Postgres and Mailpit; `db:down` is new. See
  [docs/development.md](docs/development.md) §Native dev stack.
- **No header comment on scaffolded pages.** Taskoid allows a code comment
  only for a non-obvious why (PRD §19), so the `new:resource` page template
  and `web/src/features/tasks/TasksPage.tsx` drop the rung-0/rung-1 note that
  foundation ADR-0005 places on the generated page. The `new:resource`
  checklist still names the `new:island` graduation path.
- **Docs move.** `scripts/doc-lint.ts`, the must-atomic probe and the
  `CLAUDE.md` links read `docs/foundation/`; links from the foundation copies to
  files Taskoid does not carry point at the upstream tree at `19d31b1`. The
  count and release-version surface is `docs/development.md`.
- **Checks retired because their target does not exist here:** the website
  count pages (`website/docs/guides/testing-doctrine.md`,
  `website/docs/start/landing.md`), the website release-version pages
  (`website/docs/start/quickstart.md`,
  `website/docs/operations/health-and-attestation.md`,
  `website/docs/guides/cli-reference.md`, `website/docs/guides/cli-walkthrough.md`),
  the `website/versioned_docs/` exemption, the generated
  `website/docs/changelog.md` link target, the Docusaurus static dir for
  site-absolute links (with no site every site-absolute link is now an error,
  proven by a `link-lint` probe), the major-release docs snapshot in
  `scripts/release.ts`, and `config-regression/visual-approval.test.ts`, which
  reads the deferred `approve-visuals` workflow and `visual-report` job and returns
  when the visual review loop is adopted.
- **Visual baselines.** `visual/__screenshots__/` still shows the agentproofarch
  brand; per ADR-0008 only the linux CI runner renders baselines, so they are
  regenerated through the deferred `visual-baselines` workflow when the visual
  review loop is adopted, not on a dev host.
- **CI baseline (US-005).** Only the owner changes `.github/workflows/`: the
  agent token has no `workflow` scope, so agents propose workflow edits under
  `.github/workflows-staged/` and the owner moves them into place.
  `ci.yml` keeps `check`, `smoke` (integration tests,
  runtime smoke and the quickstart probe) and `e2e`; `selfhost.yml` keeps
  `docker-smoke`. Both run from the repository root, guard on
  `coderoadpl/taskoid`, retain upstream action SHAs and image digests, and use the
  Taskoid credentials and ports. The owner must require the exact check names
  `check`, `smoke`, `e2e`, `docker-smoke` in an enforced PR ruleset with no bypass,
  then prove that a PR with a failing unit test cannot merge. Workflow files alone
  do not enforce that acceptance criterion; private-repository ruleset enforcement
  also depends on the GitHub plan.
  - Deferred: `visual` and `visual-report` jobs, `approve-visuals.yml` and
    `visual-baselines.yml` until the Taskoid visual baseline and owner-approval
    loop are adopted (the reporter also needs write scopes and an optional model
    secret).
  - Deferred: `ai-review.yml` until review credentials and its required-check
    ruleset are configured; `codeql.yml` and `scorecard.yml` until the private
    repository's security features, permissions and policy are configured.
  - Deferred: `docs-ci.yml`, `docs-deploy.yml` and `lhci.yml` because Taskoid has
    no documentation website.
  - Written in M1 (US-022), pending its first run: `dr-acceptance.yml` is
    written for the compose self-host target and staged at
    `.github/workflows-staged/dr-acceptance.yml` until the owner moves it into
    `.github/workflows/`; it backs up a seeded stack with the compose `backup`
    service, restores into a fresh stack with `ops/backup/restore.sh` and
    smokes it (runbook: `ops/backup/README.md`). The item closes with its first
    green run.
  - Deferred: `post-deploy-smoke.yml` until a deployment target and its credentials exist;
    `tag-release.yml` until the release branch, ruleset and tag-write policy are
    adopted.

- **License-split workspace (PRD §11.2 D10, US-002).** The single package
  became a pnpm workspace (`pnpm-workspace.yaml` `packages:`) whose package
  boundary is the license boundary: Apache-2.0 `packages/{domain,contract,client,auth-client,cli}`,
  FSL-1.1-ALv2 `server/`, `web/`, `ops/` and the root (replacing AGPL-3.0-only
  in [ADR-0021](docs/decisions/0021-fsl-1-1-alv2-license.md)), and CC-BY-4.0
  `docs/`, each with its own `LICENSE`. The rest of this entry is what moved
  in the foundation-owned paths:
  - Imports: the root `#core/*` / `#adapters/*` map is gone. Workspace
    packages import each other by name (`#core/domain/index.js` →
    `@taskoid/domain`, `#core/client/index.js` → `@taskoid/client`,
    `#adapters/auth/client-adapter.js` → `@taskoid/auth-client`); inside
    `server/` its own `package.json` keeps `#core/*` (→ `server/core`) and
    `#adapters/*`, so `#core/server/index.js` became `#core/index.js`. Package
    `exports` carry a `types` condition (the `.ts` source, for TypeScript and
    dependency-cruiser) and a `default` `./src/*.js` target (tsx, Vite and the
    compiled Docker image).
  - The Better Auth client adapter left `adapters/auth` for the Apache
    `packages/auth-client`, so the CLI and the web never import `server/`.
  - `eslint.config.js`: every boundaries element moved to its new path; new
    elements `adapter-auth-client`, `adapter-email` (previously unclassified)
    and a `server-other` catch-all so no server file is ever unclassified;
    server adapters may no longer import `core-client` (they never did after
    the move); a `boundaries/external` ban on `@taskoid/server` / `@taskoid/web`
    for Apache and web elements; `boundaries/no-unknown` for `packages/**`, so
    an import of an unclassified root file is an error; `CLIENT_CONSTRUCTION_BANS`, `VI_MOCK_BAN` and
    the `AUTH_API_LITERAL_BAN` carve-out follow the new names.
  - `eslint-plugin-agentproofarch/rules/query-descriptors-only.js` accepts
    `@taskoid/client` (was `#core/client/`) and the `web/src/...` paths.
  - `.dependency-cruiser.cjs`: rules ported path for path, with trailing `/`
    anchors (`^packages/cli` would otherwise match `packages/client`); new
    `apache-packages-never-import-agpl` (an Apache package imports no local
    path outside `packages/`), `apache-packages-declare-their-dependencies`
    (non-test source imports only modules its own manifest declares),
    `auth-client-never-imports-apps` and
    `not-to-unresolvable`; `enhancedResolveOptions` now resolves package
    `exports` (upstream disables them), which made `better-auth/api` in
    `server/app/auth-network.test.ts` visible to
    `auth-provider-sdk-only-in-adapters-auth` — that one test file is a named
    exemption. Vendor bans also match the bare name of a package the importer
    does not declare, because pnpm's strict layout leaves it unresolved.
  - `tsconfig.json` includes `packages`, `server`, `web` and excludes
    `**/node_modules`; `tsconfig.docker.json` compiles `packages/domain/src`,
    `packages/contract/src` and `server`; `knip.jsonc` uses workspaces;
    `vitest.config.ts` globs follow the move (floors unchanged) and exclude
    `**/node_modules/**`; `scripts/doc-lint.ts` counts tests under the new roots.
  - `check` runs the new `license-check` after `depcruise`.
  - `config-regression/`: every probe path follows the move; new
    `license-boundary.test.ts`, `package-dependencies.test.ts` and
    `license-allow-list.test.ts`.
  - Dockerfile/entrypoint: manifests of every workspace package are copied
    before `pnpm install`, the prod stage installs `--filter "@taskoid/server..."`,
    the runtime overlays the compiled tree on the installed workspace, and
    migrations live in `server/drizzle`.
  - Kept at the root on purpose: `api/index.ts` (Vercel only builds functions
    from the project root's `api/`), `drizzle.config.ts` and the compose files.

- **Resource scaffolder workspace compatibility (D10).** The checklist uses
  `#adapters/db` imports, the required `Ctx.tenantCreationMode` and the existing
  authenticated `/app/` route layout; generated use-case tests supply the same
  context. Self-tests cover these wiring conventions. `pnpm run cli` runs the
  CLI sources through `tsx`; the published `taskoid` bin runs the bundle
  (m1-10, ADR-0017). `db:generate` runs the
  stable `drizzle-kit@0.31.8` compatible with `drizzle-orm@0.45.2` through `tsx`,
  which resolves the workspace's `.js` imports to TypeScript sources. The copied
  kit 1.0 release candidate required ORM internals absent from 0.45.2; running the
  stable kit without `tsx` could not resolve `schema.ts`'s `.js` re-exports.
  `scripts/db-generate.test.ts` proves the command generates the workspace schema
  into an isolated directory. No lint, coverage or migration gate is relaxed.

- **Taskoid error contract (D13, US-006).** `scripts/smoke-cli.ts` now parses
  the shared RFC 9457 problem schema instead of the foundation's nested error
  envelope, checks unauthorized HTTP status/content type/request id/no-store,
  and retains every CLI exit-code assertion. The unknown-workspace code is
  `workspace_not_found`. No gate, coverage floor or probe is relaxed;
  `docs/foundation/` stays unchanged.

- **Generated OpenAPI drift gate (D1, US-020).** The foundation-owned
  `check` script in `package.json` adds `openapi:check`; the new
  `config-regression/openapi-drift.test.ts` probes the real checker against a
  stale temporary copy and an absent temporary file, and verifies regeneration. `config-regression/compiler-probes.ts`
  includes that subprocess probe in the existing serialized pool. No existing gate, lint rule,
  coverage floor or probe is relaxed. Root dev-only Ajv and ajv-formats validate
  schemas in tests; the contract runtime dependency boundary is unchanged.

- **Shared v1 write pipeline (D5/D6, US-016/018/023).**
  `config-regression/must-atomic.test.ts` adds the Taskoid-only
  `ProjectCatalog.apply` invariant: domain rows, audit events and completed
  receipts share one execute. The upstream architecture copy remains unchanged.
  `scripts/smoke-cli.ts` retries one CLI task key, checks the replay flag,
  unchanged task count and exactly one `cli` task-create audit event. Audit
  verification uses `audit list --all`, traversing cursors on persistent remote
  tenants; CLI tests cover more than 50 events and continuation hints.
  No lint, coverage floor, migration rule or existing probe is weakened.
  The write-pipeline follow-up extends `config-regression/scaffolder-templates.test.ts`
  to compile the generated public-id contract with a registered prefix and clean
  it up alongside the other generated files; its minimum file count rises to seven.

- **Personal workspace (D8/D16, US-007).** `scripts/smoke-cli.ts` checks public
  ids in `me`, writing and reading the locale, and a single audit entry
  attributed to the actor. Existing gates and thresholds are unchanged.
  [ADR-0016](docs/decisions/0016-personal-workspace-provisioning.md) describes
  the extension to text-based tenant identity, the sign-up hook, and atomic
  bootstrap.

- **Tasks and labels (US-011/015, m1-07).** Extending the existing task table and
  backfilling Inbox/INB-n does not remove M0 columns. The shared
  `ProjectCatalog.apply` now covers task creation, soft-deleting a label while
  detaching it from tasks, and replacing a status that is in use. The MUST-ATOMIC
  probe checks the same single-execute requirement for the new port without
  changing the upstream list. Integration tests cover concurrent ref allocation,
  natural-key upsert, workspace isolation, and DateSpec with different server
  and CLI process time zones. Smoke checks title-only Inbox creation, reading by
  ref, and creating, attaching, and renaming a label. Task PATCH, transitions,
  moves, subtasks, and ETags are in m1-08; TQL is in M5. See
  [D5](docs/decisions/0005-soft-delete-and-audit-log.md) and
  [D6](docs/decisions/0006-idempotency-keys.md). Gate thresholds are unchanged.

- **Native clients (D20, M4-01).** [ADR-0020](docs/decisions/0020-native-clients.md)
  adds the Apache-2.0 Swift tree `apple/` at the root, outside the pnpm
  workspace. `eslint.config.js` and `knip.jsonc` ignore `apple/**`; the
  foundation-owned `check` script in `package.json` runs the new
  `apple:license-check` (`scripts/apple-license-check.ts`) after
  `license-check`. No lint rule, coverage floor or probe is relaxed.

## Pulling upstream fixes

1. Fetch upstream and pick the target commit `<upstream>`.
2. List what changed in the foundation-owned paths:
   `git -C <agentproofarch> diff --stat 19d31b1..<upstream> -- demo/eslint.config.js demo/eslint-plugin-agentproofarch demo/.dependency-cruiser.cjs demo/tsconfig.json demo/tsconfig.islands.json demo/scripts demo/config-regression demo/package.json demo/pnpm-workspace.yaml docs .github/workflows`
3. Apply each hunk at its Taskoid location (table above), re-applying the
   rename rule, the ports and the workspace import names (`#core/domain/…` →
   `@taskoid/domain`, `#core/server/…` → `#core/…` inside `server/`); skip
   hunks for paths Taskoid retired and note them.
4. Run `pnpm run check` and `pnpm run smoke` (plus `pnpm run test:integration`
   and `pnpm run e2e` when the hunks touch them).
5. Replace the forked commit in this file with `<upstream>` and the date, and
   commit with the upstream range in the message.

## Project catalog (m1-06, D5/D6/D7/D9)

`projects` and the existing Inbox remain the same entities; statuses and
sections extend the shared plan/apply flow. Default statuses are created
atomically with the project, including at sign-up; the migration backfills
existing projects. Deferred constraint triggers require exactly one active
default, a completed status, and a non-terminal status. `scripts/smoke-cli.ts`
checks the project, all six statuses, renaming, archiving, and a single audit
event per entity. The gates, thresholds, and existing probes are unchanged.

Assumptions: PRD §23 Q9 ★A (six statuses) and Q12 ★A (agents propose creation
or archiving). Status-usage checks go through a repository port. m1-07 adds
atomic task reassignment and its audit when tasks get `statusId`. Until then,
the adapter safely rejects replacement if it finds references. m1-08 will test
moves between sections without a status change once `sectionId` is added; this
change introduces neither a UI nor status semantics within a section. Tree
validation reads the catalog from a consistent workspace snapshot. Public lists
retain pagination and workspace isolation.

The m1-05 `INSERT tenants` compatibility path still creates the Inbox through a
deferred trigger. m1-06 also backfills its statuses and those of projects created
directly by existing DB tools. It does not repair a deleted or partial status
set. The normal API does not use this fallback: it supplies all six rows and
six audit entries in the ChangeSet.

- **Atomic task updates (m1-08, D7/D15).** `scripts/smoke-cli.ts` extends smoke
  with a parent and subtask, rejected completion with exit code 6, cascaded
  completion, reopen, a move between sections without a status change, and
  stale If-Match with exit code 6. Existing assertions are unchanged; no
  threshold or probe was weakened. ADR-0007 records scope and status mapping
  decisions; ADR-0015 covers version headers.

- **CLI golden tests and single-file binary (m1-10, D17, US-021).** Changes to
  foundation files: `scripts/smoke.ts` adds one final phase (`assertCliBinary`
  from the new `scripts/smoke-binary.ts`). It builds the Node SEA binary, checks
  `--version`, `health --json`, and authenticated `task list --json`, and compares
  the median of five cold starts with NFR-6 × 3. `scripts/server-harness.ts`
  accepts an optional `env` for `bootServer` (golden tests and benchmarks turn
  off the login rate limiter). `eslint.config.js` ignores `packages/*/dist/**`
  (the generated CLI bundle), just as it already ignores `dist/**`. In
  `package.json`, `check`, `smoke`, and `lock-lint` are unchanged; `cli` runs the
  source through `tsx`, and the new `build:cli`, `build:cli-binary`, `cli:bench`,
  and `cli:goldens:update` scripts are Taskoid-specific. The root package no
  longer depends on `@taskoid/cli`. No coverage floor, probe, or lint rule was
  weakened.
