# ADR-0006: Idempotency-Key on every write, plus natural-key upserts (D6)

Status: Accepted 2026-11-18, M0

Amends: the foundation practice of idempotency by natural key only, with the
processed-events table reserved for inbound webhooks —
[architecture.md §Background jobs and webhooks](../foundation/architecture.md#background-jobs-and-webhooks)
and [architecture.md §Transactions](../foundation/architecture.md#transactions).

Divergence: D6 of [PRD §11.2](../PRD.md)

## Context and why

The foundation has no generic idempotency mechanism. Use-cases are idempotent
where a natural key exists (`ensureMember`, re-granting an admin), and inbound
webhooks dedupe through a processed-events table
([R09 "Pagination, idempotency, concurrency"](../research/09-agentproofarch-foundation.md)).
A plain `POST` that creates a task has no natural key, so a retry creates a
duplicate.

Agents retry on timeouts, and hooks replay their outbox after an unknown outcome
(ADR-0003). Duplicate tasks from agent retries was pain 5 in
[R00](../research/00-owner-pain-points.md), and P3 says that retries never
duplicate. R03 recommends a stored key per request with receipts that outlive the
replay cache [R03 Recommendation](../research/03-agent-native-integration.md).

## Decision

1. Every `POST`, `PATCH`, `PUT` and `DELETE` under `/api/v1` accepts an
   `Idempotency-Key` header (1–255 characters). The CLI, MCP and the native
   outboxes always send one.
2. The server stores `(workspaceId, tokenId or session user, key) → request hash,
   status, response` for 24 h. The record commits in the same atomic statement
   as the domain change (the foundation's MUST-ATOMIC idiom), so a crash can
   never leave a change without its record.
3. Same key and same body: the original response, with `Idempotent-Replayed:
   true`. Same key and a different body: 422 `idempotency_key_reused`. A
   duplicate still in flight: 409 `idempotency_in_progress`.
4. Receipts (key, hash, resulting ids) outlive the 24 h cache by 30 days, so a
   late replay never duplicates.
5. Natural keys still work without a header: `POST /tasks` with an `externalRef`
   is an upsert unique on `(workspace_id, source, id)`, which keeps importers
   idempotent.

## Consequences

- The processed-events pattern the foundation uses for inbound webhooks becomes
  the general write path; inbound webhooks keep their own table.
- Offline-created ids survive replay because the replayed response carries the
  original ids (PRD §10.2).
- Not decided here: `ETag`/`If-Match` (PRD §8.1 rule 6, US-017) conflicts with
  architecture.md §HTTP caching ("No `ETag`/`Last-Modified`/304 on the JSON
  API") and is not in the divergence register. It needs its own ADR before
  US-017 starts.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: no `/api/v1` write exists yet. |
| M1 (US-016) | A contract test generated over the route registry replays every write three times with one key and asserts one resource and identical responses (P3); it also covers key reuse with a different body (422) and a concurrent duplicate (409). The must-atomic probe extends to the idempotency record. |
| M3 (US-033, US-039) | Golden tests: a replayed hook outbox and a re-run Todoist import both produce zero duplicates. |
