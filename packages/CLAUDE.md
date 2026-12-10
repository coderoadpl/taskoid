# packages/ — rules for agents

The full doctrine lives in [`../CLAUDE.md`](../CLAUDE.md) and
[`../docs/foundation/architecture.md`](../docs/foundation/architecture.md#layers) (§Layers is
normative). This file is the one-screen distillation for anyone editing
`packages/`.

## What this directory is

The Apache-2.0 half of the workspace (PRD §11.1, §13.1): each directory is a
separately licensed package with its own `LICENSE` and `package.json`.

- `domain` (`@taskoid/domain`, layer core/domain) — the domain model, `Result`,
  errors, transition tables. Pure TypeScript.
- `contract` (`@taskoid/contract`, core/contract) — the wire contract, the
  single bridge between server and clients.
- `client` (`@taskoid/client`, core/client) — the typed HTTP client and query
  descriptors; the only place any client talks HTTP.
- `auth-client` (`@taskoid/auth-client`) — the Better Auth *client* adapter
  behind `AuthClientPort`, shared by the web SPA and the CLI.
- `cli` (`@taskoid/cli`) — the `taskoid` binary, a pure API client.
- `mcp` (`@taskoid/mcp`) — the MCP server (JSON-RPC engine, tools, stdio
  transport), served by `taskoid mcp` and the server's `POST /mcp`.

## What it may import

- `domain` → **zod only** (nothing else, not even other packages).
- `contract` → `domain` only.
- `client` → `contract` + `domain`.
- `auth-client` → `client` + `contract` + `domain`, plus the Better Auth client
  SDK (the only package here that may name it).
- `cli` → `client` + `contract` + `domain` + `auth-client` + `mcp`.
- `mcp` → `client` + `contract` + `domain`, plus zod.
- Nothing outside `packages/` except installed npm modules: `server/`, `web/`
  and every root path (`scripts/`, `e2e/`, `ops/`, root configs, the root
  `package.json`) are covered by FSL, so they are banned by path and by package name —
  the license boundary is the package boundary. Never `hono`, `react`, `drizzle`, `pg`,
  `@vercel/*`, `@neondatabase/*`.
- Production source imports only npm modules its own `package.json` declares
  in `dependencies` (or optional/peer), never one that only the root declares
  (`apache-packages-declare-their-dependencies`); tests may use the root dev
  toolchain (vitest, msw, Testing Library).
- A new production dependency must keep the package's whole dependency closure
  on the license allow-list (`pnpm run license-check`; the list lives in
  `scripts/license-policy.ts`).

## What may import it

- `server/` implements `server/core` ports against `domain` + `contract`.
- `web/` and `cli` consume `client` + `contract` + `domain` + `auth-client`.
- `cli` and `server/app/mcp.ts` consume `mcp`.

## Hard rules

- No `any`. No `as` (except `as const`). Parse with zod at every boundary.
- New error kinds → `ERROR_CODES` in `domain/src/errors.ts` **and** an HTTP
  status + exit code in `contract/src/http-status.ts` (exhaustive).
- Verify features through the CLI first (`pnpm --silent run cli --json …`).

## Verify you didn't break this directory

```bash
pnpm run depcruise && pnpm run license-check
```
