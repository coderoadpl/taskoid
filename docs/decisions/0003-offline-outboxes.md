# ADR-0003: Offline outboxes for native apps and hooks; the web stays online-first (D3)

Status: Accepted 2026-11-18, M0

Amends: the foundation rule that client state never survives a reload ("local
state is state that must die on reload — anything 'save progress' is server
state", with persistence banned in island cores) and that offline persistence is
out of scope —
[ADR-0005 §Decision](../foundation/decisions/0005-client-application-state.md#decision),
[architecture.md §Client application state](../foundation/architecture.md#client-application-state-island-cores)
and [architecture.md §HTTP caching](../foundation/architecture.md#http-caching)
(service-worker and offline HTTP-cache persistence out of scope).

Divergence: D3 of [PRD §11.2](../PRD.md) · Relies on: Q4 ★A

## Context and why

Two Taskoid clients cannot assume the network. The owner captures tasks on an
iPhone and a Mac that lose connectivity (pain 21 in
[R00](../research/00-owner-pain-points.md)), and agent hooks run on machines
where the Taskoid server may be down; a hook that fails or blocks costs an extra
model turn, which principle P7 forbids.

The foundation's ban exists for a good reason: a client copy of server state
that outlives a reload silently diverges. Taskoid keeps that reason and changes
only what is persisted: pending commands, not a second source of truth. R05's
sync v1 is server-authoritative with durable outboxes and idempotent commands
[R05 §3](../research/05-shared-core-and-sync.md); local-first engines and CRDTs
are rejected for v1 because every agent write must pass server-side
authorization, sensitive-content policy and audit (PRD §10.1, §10.6).

Q4 ★A decides that the TypeScript core is not executed inside the Apple apps,
so an offline capture keeps its raw text and gets its dates parsed on sync.

## Decision

1. The server stays the only authority; clients reconcile from `/changes`
   (ADR-0002).
2. **Web**: online-first in v1, unchanged from the foundation. Optimistic writes
   survive at most 30 s of lost connectivity, then the UI shows "offline —
   changes paused". No IndexedDB outbox in v1; it is a v1.x item because the Mac
   app covers offline desktop use (PRD §10.4).
3. **macOS and iOS**: GRDB in the App Group holds a projection, an outbox and the
   change cursor, written in one transaction; an entry leaves the outbox only
   after the server answers; revocation purges the cache on reconnect.
4. **CLI hooks**: hook writes queue in `~/.local/state/taskoid/outbox` and flush
   on the next hook or `taskoid sync`; every other command fails fast with exit
   code 8 (`unavailable`).
5. Every outbox entry is a command carrying its `Idempotency-Key` (ADR-0006), so
   a replay after an unknown outcome never duplicates.

## Consequences

- ADR-0005 still governs every web island: the amendment covers the native apps
  and the CLI hook path, which persist pending commands, never a copy of server
  data.
- Offline copies on a lost device cannot be recalled; sensitive bodies reach the
  native cache only with `sensitive:read` (PRD §10.4, R05 risks 4–5).

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing is loosened. The `localStorage`/`sessionStorage` ban in `eslint.config.js` and the island persistence bans stay, with their probes. |
| M2 (US-083) | Randomized disconnect tests on the web and server side; the web storage ban stays. |
| M3 (US-033) | Golden tests: `taskoid hook claude-code Stop` exits 0 within 1500 ms with Taskoid unreachable and never emits a block decision (P7); a queued write lands exactly once after the flush (P3). |
| M4 (US-064) | Swift store tests in `apple/`: outbox, cursor and projection commit atomically for both macOS and iOS; a revoked token purges the cache (PRD v0.4 moves the shared SwiftUI macOS + iOS app directly into M4, ahead of web polish and full auth). |
