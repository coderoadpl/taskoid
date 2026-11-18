# Development

This repository is a copy of the agentproofarch `demo/` walking skeleton; the
architecture it obeys is
[foundation/architecture.md](foundation/architecture.md), distilled from
[foundation/prd-agentproofarch-foundation.md](foundation/prd-agentproofarch-foundation.md).
The skeleton ships auth, foundation-owned tenants (flat `owner`/`admin` grants),
tenant resolution by domain, one tasks subdomain — todos plus the two exemplar
boards (personal + team) — flowing through every layer, a full CLI and a web SPA.
The agent rules are in [../CLAUDE.md](../CLAUDE.md).

New here? Read [foundation/first-feature.md](foundation/first-feature.md) — it
adds a real resource end-to-end in 30 minutes.

## Quickstart

```bash
corepack enable && corepack prepare --activate
pnpm install --frozen-lockfile
pnpm run db:up        # Postgres 16 in Docker on port 47542
pnpm run db:migrate
pnpm run db:seed      # demo user + two tenants + todos
pnpm run dev:web      # frontend: Vite + hot reload on 47180 — the canonical dev path
```

`dev:web` is where **all frontend work** happens. For a prod-like page (the
server serving a built bundle instead of the Vite dev server):

```bash
pnpm run build:web
pnpm run dev:server   # API + built SPA on http://acme.localhost:47100
```

Open **http://acme.localhost:47100** and **http://globex.localhost:47100** —
sign in as `demo@agentproofarch.dev` / `demo-agentproof-1234`. Each tenant domain
shows its own isolated todos (and its own accent color). On `localhost` browsers
reject cross-subdomain cookies, so you sign in per tenant domain; on a real base
domain one session spans all tenant subdomains. `dev:server` serves whatever
`dist/web` holds (a gitignored build) — after a contract change an old bundle
fails every page, so rebuild or use `dev:web`.

The health endpoint reports the release identity of the running build:

<!--release-version-->
```json
{ "ok": true, "data": { "status": "ok", "version": "1.4.0" } }
```
<!--/release-version-->

## CLI — the agent feedback loop

```bash
pnpm --silent run cli register --name Demo --email demo@agentproofarch.dev --password demo-agentproof-1234
pnpm --silent run cli login --email demo@agentproofarch.dev --password demo-agentproof-1234
pnpm --silent run cli tenant list
pnpm --silent run cli tenant switch acme
pnpm --silent run cli todo list
pnpm --silent run cli --tenant globex todo add Something for Globex
pnpm --silent run cli card list --board team
pnpm --silent run cli card add Ship it --board team --column todo
pnpm --silent run cli card move <id> --board team --to in-dev
pnpm --silent run cli --json whoami
pnpm --silent run cli logout
```

Full command set: `health`, `register`, `login`, `account change-password`,
`logout`, `whoami`, `tenant list|create|switch`, `todo list|add`,
`card list|add|move`.

Every command supports `--json` and exits with a code mapped from the error
taxonomy (`validation`=2, `unauthorized`=3, `forbidden`=4, `not_found`=5,
`conflict`=6, `tenant_not_found`=7, `internal`=10).

Release preparation runs `pnpm run release -- <major|minor|patch>` on a
`release/vX.Y.Z` branch; it bumps the manifest and inserts the changelog marker
without committing, tagging or pushing.

## The two gates

```bash
pnpm run check   # static gate: typecheck + lint + lock-lint + depcruise + knip + doc-lint + coverage
pnpm run smoke   # runtime gate: real server boots, CLI drives the full flow
```

- **`check`** runs typecheck, ESLint (layer boundaries), `lock-lint`,
  dependency-cruiser, `knip`, `doc-lint` (docs ↔ enforcer config, injected
  counts, release-version regions, env schema ↔ `.env.example`, dead links) and
  vitest with coverage across
  **<!--count:test-files-->107<!--/count--> test files**; coverage thresholds are
  a ratchet floor, so a regression fails the gate.
- **`smoke`** recreates an isolated `agentproofarch_smoke` database, boots the
  real server (`entry.node.ts`) and drives health → sign-in → todos →
  unauthorized through the CLI, asserting taxonomy exit codes. **Done =
  `check` green AND `smoke` green.**

Two more levels run outside `check` (browser + Postgres) —
<!--count:integration-tests-->59<!--/count--> integration tests against a real
Postgres and <!--count:e2e-tests-->17<!--/count--> Playwright tests across
<!--count:e2e-specs-->7<!--/count--> spec files:

```bash
pnpm run test:integration   # repositories, against a real Postgres
pnpm run e2e                # real Chromium over the real stack
```

<!--count:config-regression-->57<!--/count--> config-regression probes guard the
boundary, island-core and migration rules — most feed a violating fixture and
assert the gate still goes red
([ADR-0004](foundation/decisions/0004-no-exceptions-enforcement.md)).

## Adding a resource

```bash
pnpm run new:resource -- <singular-name>    # e.g. note, blog-post
pnpm run new:island -- <name>               # e.g. personal-board
```

The resource scaffolder generates the files a resource owns and prints an
ordered checklist for the shared files you wire by hand; the island scaffolder
creates a rung-1 island core
([ADR-0005](foundation/decisions/0005-client-application-state.md)). Full
walkthrough: [foundation/first-feature.md](foundation/first-feature.md).

## Tenant resolution

Per request: (1) exact custom-domain match in `tenant_domains`, (2) subdomain of
`APP_BASE_DOMAIN` (subdomain = tenant slug), (3) `X-Tenant` header (CLI).
Membership is verified in every case.

## Self-host with Docker

```bash
cp .env.example .env     # set BETTER_AUTH_SECRET; for real TLS also set APP_BASE_URL
                         # (https), APP_BASE_DOMAIN and SECURE_COOKIES=true
docker compose -f docker-compose.prod.yml up -d --build
#  -> postgres + app; the entrypoint migrates on startup, then serves API + SPA
#     on http://localhost:47100. Add SEED_ON_START=true to .env for demo data.
docker compose -f docker-compose.prod.yml --profile edge up -d --build   # + Caddy on-demand TLS
```

Backup and restore for this target live in [`ops/backup/`](../ops/backup/README.md).
