# ADR-0010: A pnpm workspace whose package boundary is the license boundary (D10)

Status: Accepted 2026-11-18, M0; the application license is amended by
[ADR-0021](0021-fsl-1-1-alv2-license.md).

Amends: the foundation's single package with Node subpath imports and its
non-goal "No monorepo tooling (pnpm workspaces, Turborepo) and no package
publishing" —
[foundation PRD §6 Non-Goals](../foundation/prd-agentproofarch-foundation.md#6-non-goals-out-of-scope)
and [foundation PRD §3.1 Directory layout](../foundation/prd-agentproofarch-foundation.md#31-directory-layout).

Divergence: D10 of [PRD §11.2](../PRD.md) · Relies on: Q6 ★A, Q15 ★A

## Context and why

Q6 ★A originally put the server, web SPA, relay and ops under AGPL-3.0-only,
and the domain, contract, client, CLI, MCP, fixtures and Apple packages under
Apache-2.0. The original AGPL choice kept hosted forks reciprocal; Apache clients are
the simplest App Store posture and let third parties build on the contract
[R06 Recommendation A](../research/06-open-core-business-and-byo.md),
[R06b §3](../research/06b-hosting-byo-appstore-billing.md).

A single package carries one `license` field and cannot publish its Apache parts
separately, and a subpath import such as `#core/*` crosses the license boundary
without anything noticing. The foundation anticipated this: its non-goal already
says a future SDK would "deliberately amend this non-goal".

The license boundary must be mechanical, not a review habit: dependencies flow
`server → shared` and `apps → shared`, never `apps → server` (PRD §13.1).

## Decision

1. The repository is a pnpm workspace (`pnpm-workspace.yaml`). Apache-2.0:
   `packages/{domain,contract,client,auth-client,cli}`. Application code: `server/`,
   `web/`, `ops/` and the root (originally AGPL-3.0-only, now FSL-1.1-ALv2
   under [ADR-0021](0021-fsl-1-1-alv2-license.md)). CC-BY-4.0: `docs/`. Each has
   its own `LICENSE`.
2. Packages import each other by name (`@taskoid/domain`, …). Inside `server/`,
   its own `package.json` keeps the `#core/*` and `#adapters/*` subpath imports.
3. The Better Auth client adapter moved into the Apache `packages/auth-client`,
   so neither the CLI nor the web app imports `server/`.
4. An Apache package's whole dependency closure must be on a license allow-list;
   an SPDX `WITH` exception passes only when both the license and the exception
   are allow-listed (fail-closed).
5. Contributions use DCO, not a CLA (Q15 ★A). The DCO does not grant
   relicensing rights.
6. `packages/mcp`, `packages/fixtures`, `apple/` and `relay/` join the workspace
   with the stories that create them, under the licenses of PRD §11.1
   (`apple/` stays outside the workspace; amended by ADR-0020).

FOUNDATION.md ("License-split workspace") records every foundation-owned file
this changed.

## Consequences

- Workspace builds install per package (`--filter "@taskoid/server..."` in the
  Docker image), and the root `api/index.ts` stays where Vercel requires it.
- Upstream fixes to foundation-owned paths are applied by path mapping
  (FOUNDATION.md §Pulling upstream fixes).

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 (now) | depcruise rules `apache-packages-never-import-agpl` (a file under `packages/` imports only `packages/` and installed npm modules; all other local paths are barred), `apache-packages-declare-their-dependencies` (production source under `packages/` imports only npm modules its own `package.json` declares as dependencies, optional or peer — never one that only the root declares or a devDependency — so license-check's manifest walk sees every shipped import; test files are exempt because they run on the root dev toolchain and never enter the published closure), `auth-client-never-imports-apps` and `not-to-unresolvable` in `.dependency-cruiser.cjs`; the ESLint `boundaries/external` ban on `@taskoid/server` and `@taskoid/web` for Apache and web elements, `boundaries/element-types` default-deny and `boundaries/no-unknown` for `packages/**` (an unclassified root file such as `scripts/` or the root `package.json`) in `eslint.config.js`; `pnpm run license-check` (`scripts/license-check.ts`, `scripts/license-policy.ts`) inside `check`; the probes `config-regression/license-boundary.test.ts`, `config-regression/package-dependencies.test.ts` and `config-regression/license-allow-list.test.ts`. The boundary probe plants imports of `server/` (by path and by name), `scripts/` and the root `package.json` into every Apache package and requires both enforcers red. doc-lint's promised-enforcer manifest pins the three depcruise rules and `boundaries/no-unknown` to this ADR, so removing one fails `check`. |
| M3 (US-035) | `packages/mcp` joins the Apache list in the license probe and gets a pure-API-client rule like `cli-is-a-pure-api-client` (PRD §11.1). |
| M4 | `apple/` joins the license check through `apple:license-check` ([ADR-0020](0020-native-clients.md)). |
| M5–M6 | `packages/fixtures` joins the license check when it lands. |
| Before v1.0 | A DCO sign-off check on pull requests from outside contributors. |
