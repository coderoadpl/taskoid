# ADR-0002: One sanctioned Server-Sent Events stream for live updates (D2)

Status: Accepted 2026-11-18, M0

Amends: the foundation non-goal "No realtime/websockets — polling via TanStack
Query is sufficient" —
[foundation PRD §6 Non-Goals](../foundation/prd-agentproofarch-foundation.md#6-non-goals-out-of-scope),
[server-state.md §Freshness and polling](../foundation/server-state.md#freshness-and-polling)
(polling is the sanctioned realtime mechanism) and
[server-state.md §Not in this architecture](../foundation/server-state.md#not-in-this-architecture),
together with the web ESLint ban on `EventSource` and `WebSocket`.

Divergence: D2 of [PRD §11.2](../PRD.md) · Relies on: Q3 ★A

## Context and why

Taskoid's promise is that the human watches agents work: principle P8 says an
agent write appears on an open board without a reload, and NFR-4 sets the bar at
under 2 s p95. Polling at a 2 s interval on every open board, Overview and agent
feed would multiply load by the number of open tabs and devices and still miss
the bar under jitter.

The foundation already says what a push channel must respect if one is ever
added: events invalidate descriptor scopes, and full cache writes happen only
for complete, zod-parsed payloads (server-state.md). R05 recommends exactly that
shape: the server stays authoritative, the change feed is the replay source and
the push channel is only a signal [R05 §3–§4](../research/05-shared-core-and-sync.md).

Server-Sent Events fit that shape better than WebSockets: one direction, plain
HTTP semantics through Caddy and Fly, resumable with `Last-Event-ID`, and
consumable by URLSession streaming in the Apple apps. architecture.md §Layers
names Effect as the vocabulary for "realtime push sync"; Taskoid does not need
it, because SSE here is an invalidation signal into the existing TanStack
model, not a client-side sync engine.

## Decision

1. `GET /api/v1/events/stream?since=<seq>` streams events with `id: <seq>`,
   resumes from `Last-Event-ID`, and sends a heartbeat comment every 25 s
   (PRD §8.1 rule 13). Replay always comes from `GET /api/v1/changes`; a client
   that missed events reloads from the feed, never from the stream.
2. Exactly one module opens an `EventSource`: `packages/client/src/live.ts`. The
   web app consumes it through the actions bound in `web/src/api.ts`, never
   directly. WebSockets stay banned.
3. Events invalidate TanStack Query scopes; a cache patch is allowed only with a
   complete, zod-parsed payload (the foundation's own rule).
4. Stream auth is the same-origin session cookie or a 60-second ticket from
   `POST /api/v1/events/tickets` on the web, and headers on native clients; no
   long-lived token ever appears in a URL. Revoking a token or narrowing its
   projects closes the affected streams (PRD §10.3).
5. The stream needs a resident process, so it runs only on the Docker target
   (ADR-0012); hosting on containers (Q3 ★A) keeps that true in production.
   Polling `/changes` every 15 s is the fallback wherever the stream is absent.

## Consequences

- `LISTEN/NOTIFY` only wakes the broadcaster; correctness never depends on it,
  so BYO Postgres stays plain (PRD §10.5).
- The broadcaster filters every event by the subject's scopes and project access
  (ADR-0004), so the stream is part of the authorization surface and of the
  NFR-32 test list.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing is loosened. The `no-restricted-globals` ban on `EventSource` and `WebSocket` for `web/**` in `eslint.config.js` stays as is, and no code opens a stream. |
| M2 (US-028) | `live.ts` lands in `packages/client`; the `EventSource` ban extends to `packages/**` with a single file override for `packages/client/src/live.ts`, and the web ban stays without exception. A config-regression probe plants `EventSource` in `web/src` and in `packages/client/src` outside `live.ts` and requires both to fail. An e2e test shows a CLI write on an open board within 2 s (P8). |
| M2 (US-083) | Randomized disconnect tests prove that the stream plus `/changes` never lose or duplicate an event. |
| M4 (US-085) | NFR-32 cases: a revoke during a stream and a project narrowed during a stream both close it. |
