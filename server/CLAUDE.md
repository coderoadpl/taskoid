# server/ — rules for agents

The full doctrine lives in [`../CLAUDE.md`](../CLAUDE.md) and
[`../docs/foundation/architecture.md`](../docs/foundation/architecture.md#layers) (§Layers is
normative). This file is the one-screen distillation for anyone editing
`server/`.

## What this package is

`@taskoid/server`, `FSL-1.1-ALv2` ([ADR-0021](../docs/decisions/0021-fsl-1-1-alv2-license.md)): the use-cases and ports
(`core/`, layer core/server), their implementations (`adapters/`: `db/`,
`auth/`, `email/`, `domain-provisioning/`, `jobs/`), the Hono composition and routes
(`app/`), and the migrations (`drizzle/`). Inside the package `#core/*` and
`#adapters/*` are subpath imports; the Apache packages come in by name
(`@taskoid/domain`, `@taskoid/contract`).

## What it may import

- `core/` → `@taskoid/domain` + `@taskoid/contract` + its own ports. No
  framework, driver or adapter.
- `adapters/` → `@taskoid/domain`, `core/` ports. Infrastructure libraries
  (`drizzle`, `pg`, `better-auth`, `@vercel/*`, `@neondatabase/*`, the email
  SDKs) live **only** here and in the platform entry `../api/index.ts`. Never
  `app/`.
- `app/` → `core/`, `adapters/`, `@taskoid/contract`, `@taskoid/domain`, and
  `@taskoid/mcp` for the `POST /mcp` route; it is the composition root.

## What may import it

- Only `server/` itself and the Vercel platform entry `../api/index.ts`. The
  Apache packages and `web/` never import it (`apache-packages-never-import-agpl`, which bans every local path outside `packages/`,
  `web-never-server-side`).
- `adapters/jobs/` (the JobsPort outbox and worker loop, ADR-0011) is reached
  only from `app/composition.ts` and the write pipeline
  (`jobs-adapter-only-from-composition`); a queue library may live only there.
- `app/composition.ts` is the only place a server adapter is instantiated;
  `adapters/db/migrate.ts` and `adapters/db/seed.ts` read
  `DB_DRIVER`/`DATABASE_URL`/`VERCEL` themselves as composition points outside
  the server root (both run in the platform build via `vercel-build`).
  `adapters/db/link-owner.ts` (`pnpm run db:link-owner`, ADR-0022) is a third,
  run by the owner only: it reads `DB_DRIVER`/`DATABASE_URL`, `APP_BASE_URL`
  and the `TOGETHER_OIDC_*` block.

## Hard rules

- Use-cases return `Result<T, AppError>`; they never catch infra rejections —
  a thrown port promise is normalized once at the composition edge
  (`app.onError`).
- Every tenant-scoped use-case takes `ctx: { identity }` first and authorizes
  FIRST (`authorize`/`authorizeTenant`, default-deny; see
  [architecture §Authorization](../docs/foundation/architecture.md#authorization))
  before any repository access.
- Routes are thin: parse the request against the contract, call one use-case,
  map the `Result` to a response.
- New tables: `timestamptz` + `uuid` primary keys; add cursor pagination when a
  list can grow (see [architecture §Data conventions](../docs/foundation/architecture.md#data-conventions)).
- No `any`. No `as` (except `as const`).

## Verify you didn't break this package

```bash
pnpm run depcruise
```
