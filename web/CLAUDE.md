# web/ — rules for agents

The full doctrine lives in [`../CLAUDE.md`](../CLAUDE.md) and
[`../docs/foundation/architecture.md`](../docs/foundation/architecture.md#layers) (§Layers and
§Frontend are normative). This file is the one-screen distillation for anyone
editing `web/`.

## What this package is

`@taskoid/web`, `FSL-1.1-ALv2` ([ADR-0021](../docs/decisions/0021-fsl-1-1-alv2-license.md)): the React SPA. It ships from the
same commit as the server, so it shares the server's license; it imports only
Apache packages, so the license boundary stays the package boundary.

## What it may import

- `@taskoid/client`, `@taskoid/contract`, `@taskoid/domain`, plus the auth
  *client* adapter `@taskoid/auth-client` (constructed only in
  `src/api.ts`). **Never** `server/` or `@taskoid/server`.

## What may import it

- Nothing. `web/` is the top of the graph.

## Hard rules

- Web features are islands — a feature's `core/` is pure TS (events in,
  selectors out); UI is presentational; the client is constructed only in
  `src/api.ts` (see [architecture §Frontend](../docs/foundation/architecture.md#frontend-appsweb)).
- Adding a resource walks the 12-step chain; start with
  `pnpm run new:resource -- <singular-name> --prefix <registered-prefix>` and finish every checklist item
  (missing CLI command / web route / server route still typecheck — the
  checklist, not the compiler, guarantees they are wired).
- New islands start with `pnpm run new:island -- <name>`.

## Verify you didn't break this package

```bash
pnpm run depcruise
```
