# ADR-0011: StoragePort and JobsPort are built, Docker-first (D11)

Status: Accepted 2026-11-18, M0

Amends: the foundation's built port set, in which `StoragePort` and `JobsPort`
are designed but deferred until their triggers fire, and their Vercel-first
executor and storage choices —
[architecture.md §Ports (complete list)](../foundation/architecture.md#ports-complete-list),
[architecture.md §Storage and email ports](../foundation/architecture.md#storage-and-email-ports)
and [architecture.md §Background jobs and webhooks](../foundation/architecture.md#background-jobs-and-webhooks).

Divergence: D11 of [PRD §11.2](../PRD.md) · Relies on: Q3 ★A

## Context and why

The foundation's rule is "no port before its trigger", and both triggers fire in
Taskoid:

- **Storage**: attachments persist caller-supplied files (US-042), and exports
  outlive one request (US-063).
- **Jobs**: the trash purge after 30 days (ADR-0005), reminders within ±60 s,
  recurrence materialization, outbound webhook delivery with retries, export and
  import jobs, push relay calls and stalled-WorkLog detection (PRD §11.3).

What Taskoid changes is the executor and the defaults. The foundation wakes jobs
on Vercel with an external scheduler and treats the self-host worker as the
escape hatch. Taskoid's primary target is a resident container (ADR-0012),
hosted on Fly with R2 storage under Q3 ★A, so the self-host path is the main path.

## Decision

1. Both ports keep the foundation's shapes and rules: called only from
   use-cases, instantiated only in the composition root, keyed by tenant first.
   The tenant prefix is `workspaces/<workspaceId>/`.
2. `StoragePort` adds a presigned upload URL (60 s) next to `put`,
   `getSignedUrl` and `remove`. Adapters: local disk (the self-host default,
   PRD §12.4), any S3-compatible endpoint (MinIO, R2, B2) and an in-memory fake
   in tests. Sensitive downloads are proxied, never presigned (PRD §9.4).
3. `JobsPort` (`enqueue`, `schedule`) is backed by a Postgres outbox written in
   the same atomic statement as the domain change, and a pg-boss-style worker
   runs in the same image under `ROLE=web|worker|all` (`all` for minimal
   installs, the foundation's `WORKER_MODE=inline` idea).
4. The Vercel demo (ADR-0012) runs no jobs and stores no files.

## Consequences

- Every vendor SDK stays confined to one adapter. The foundation's
  `smtp-sdk-only-in-adapters-email` rule bans every `@aws-sdk/*` package outside
  the email adapter, so the S3 adapter needs that rule narrowed to the SES
  package and a storage rule added for the S3 package: each SDK is still
  confined to exactly one adapter, nothing is loosened.
- The architecture port list grows by two; Taskoid's architecture docs, not the
  foundation copy, record the built set.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: neither port exists, and no rule is loosened. |
| M1 (US-019, first deferred job), m1-09 | `JobsPort` (`enqueue`, `schedule`) lands in `server/core/ports.ts`. `config-regression/must-atomic.test.ts` proves the outbox insert (`enqueueJobsSql`) rides the single write-pipeline statement; `trash-revert-bulk.integration.test.ts` proves a failed audit insert rolls the job back with the delete. Depcruise `queue-library-only-in-adapters-jobs` and `jobs-adapter-only-from-composition` confine queue code to `server/adapters/jobs`, proven by `config-regression/jobs-boundary.test.ts`. `queue.integration.test.ts`: `two workers never run one job twice`, `a job whose lease expired runs again on another worker and the stale holder can no longer settle it`, `a duplicate trash purge running beside the first is harmless`, `a failed job retries then lands in dead state`; `trash-revert-bulk.integration.test.ts`: `purge removes only >30-day trash and keeps audit events`. |
| v2 (US-042, deferred per PRD v0.3) | `StoragePort` lands when attachments are scheduled; `smtp-sdk-only-in-adapters-email` narrows to the SES package while a new storage rule confines the S3 SDK to `server/adapters/storage`, both with probes; a fake-adapter test asserts the workspace prefix and rejects `..` and absolute keys. |
| v2 (US-052, US-061, deferred per PRD v0.3) | Webhook delivery (US-052) and reminders and recurrence (US-061) run on `JobsPort` if scheduled in v2, with integration tests on the worker. |

## JobsPort in M1 (m1-09)

The queue uses the `jobs` table (migration 0019) and adds no dependency. A worker
claims one job at a time with `FOR UPDATE SKIP LOCKED` and a fixed 15-minute
lease. It waits for that job to finish before claiming another. Delivery is
at least once: if a lease expires because of a crash, a lost connection, or a
handler that outlasts the lease, another worker runs the job even if the first
worker is still running it. **Every handler must be idempotent.** Both current
jobs are idempotent by design because they only remove rows older than a cutoff,
so running the same job twice concurrently is harmless. Workers neither renew
leases nor fence side effects by attempt number. Completion and failure require
the lease's attempt number, so a late worker cannot change the state once
another worker has reclaimed the job. A failed job retries with exponential
backoff (30 s, 60 s, … up to 1 h) and is marked `dead` after `max_attempts`
(default 5).

Trash purge locks the affected tenant rows and increments `catalog_version`
in the same statement, so a restore planned before the purge retries rather
than reinserting a purged row. The statement does not touch `jobs`, so no job
update waits on that lock. A `dedupe_key` (`<nazwa>:<data>`, meaning name and
date) coalesces daily runs. The process chooses its role through
`ROLE=web|worker|all` (default `all`). The first jobs are `trash.purge` (trash
older than 30 days) and `idempotency.purge` (`purge_idempotency_records()` from
ADR-0006). Both are scheduled daily at 00:05 UTC. Deleting a task also schedules
purge in the same statement for the day the 30-day period ends.

Each job schedules its successor for the next day before running, so a dead job
does not break the chain. Every six hours, before claiming jobs, the worker
cleans the queue and reschedules both jobs. Scheduling (`ON CONFLICT DO NOTHING`
on `dedupe_key`) waits on at most one concurrent insert of the same key. Cleanup
skips locked rows (`SKIP LOCKED`), and a scheduling failure is retried on the
next loop iteration, so queued jobs are not held up. Completed and dead jobs
are removed after 30 days. The Vercel demo (ADR-0012) does not run a worker.

### Decisions

- Use at-least-once delivery with idempotent handlers instead of lease renewal
  and attempt-number fencing for side effects.
- Use a built-in outbox instead of pg-boss to avoid a new dependency and its
  release cooldown. If a queue library is needed later, the depcruise rule
  confines it to the adapter.
