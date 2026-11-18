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
| `demo/<path>` | `<path>` (repository root) |
| `demo/README.md` | not copied; its developer content lives in [docs/development.md](docs/development.md) |
| `docs/<path>` (except `docs/assets/`) | `docs/foundation/<path>` |
| `.gitignore` | `.gitignore` |
| `LICENSE` | `docs/foundation/LICENSE` |
| `.github/workflows/` | not copied yet; US-005 brings them to `.github/workflows/` |
| `website/`, `README.md`, `CHANGELOG.md`, `SECURITY.md`, `.coderabbit.yaml`, `renovate.json` | not copied; Taskoid has its own `README.md` and `CHANGELOG.md` |

`docs/decisions/` is Taskoid's own ADR series; the foundation's ADR-0001..0014
live in `docs/foundation/decisions/`.

## Foundation-owned paths

The portable artifact (research 09 "How a new APP graduates"), at its Taskoid
location. Change these only to apply an upstream fix or a recorded Taskoid
divergence (PRD §11.2, Taskoid ADRs), and say which in the commit.

- `eslint.config.js` and `eslint-plugin-agentproofarch/`
- `.dependency-cruiser.cjs`
- `tsconfig.json` strictness and `tsconfig.islands.json`
- `scripts/doc-lint.ts`, `scripts/link-lint.ts`, `scripts/migration-lint.ts`
- `scripts/smoke.ts`, `scripts/smoke-cli.ts`, `scripts/smoke-remote.ts`, `scripts/server-harness.ts`
- the `check`, `smoke` and `lock-lint` scripts in `package.json`, and the
  supply-chain policy in `pnpm-workspace.yaml` (`onlyBuiltDependencies`, `minimumReleaseAge`)
- `config-regression/`
- `docs/foundation/` (read-only copies of the upstream docs)
- the CI workflows, once US-005 copies them into `.github/workflows/`

Everything else — `core/`, `adapters/`, `apps/`, `drizzle/`, `e2e/`, `visual/`,
the remaining `scripts/`, themes, routes, CLI commands, per-app thresholds — is
Taskoid's to change freely. Leaving the foundation (a client importing
`core/server`, a framework inside `core/**`, dissolving `core/contract`,
throwing across a boundary instead of `Result`, re-enabling `any`/`as`) is not
a divergence but a fork of the architecture; it needs an owner decision.

## Changed on purpose at the fork

- **Rename rule.** Names that identify the product became Taskoid: package
  `taskoid` at `0.1.0` with a `taskoid` bin (`apps/cli/bin/taskoid.js`), CLI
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
  and 47980. The e2e harness port 47990 and the ephemeral smoke ports are
  unchanged.
- **Native `db:up`.** `scripts/dev-stack.ts` keeps the Docker Compose path
  (preflight included) when a daemon answers and otherwise starts a per-user
  Postgres and Mailpit; `db:down` is new. See
  [docs/development.md](docs/development.md) §Native dev stack.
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
  reads `.github/workflows/approve-visuals.yml` and `ci.yml` and returns with
  them in US-005.
- **Visual baselines.** `visual/__screenshots__/` still shows the agentproofarch
  brand; per ADR-0008 only the linux CI runner renders baselines, so they are
  regenerated through the `visual-baselines` workflow once US-005 lands, not on a
  dev host.

## Pulling upstream fixes

1. Fetch upstream and pick the target commit `<upstream>`.
2. List what changed in the foundation-owned paths:
   `git -C <agentproofarch> diff --stat 19d31b1..<upstream> -- demo/eslint.config.js demo/eslint-plugin-agentproofarch demo/.dependency-cruiser.cjs demo/tsconfig.json demo/tsconfig.islands.json demo/scripts demo/config-regression demo/package.json demo/pnpm-workspace.yaml docs .github/workflows`
3. Apply each hunk at its Taskoid location (table above), re-applying the
   rename rule and the ports; skip hunks for paths Taskoid retired and note them.
4. Run `pnpm run check` and `pnpm run smoke` (plus `pnpm run test:integration`
   and `pnpm run e2e` when the hunks touch them).
5. Replace the forked commit in this file with `<upstream>` and the date, and
   commit with the upstream range in the message.
